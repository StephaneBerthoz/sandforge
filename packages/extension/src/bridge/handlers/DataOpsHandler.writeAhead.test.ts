import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BaseMessage, ForgeTargetAutomation } from '@sandforge/shared';
import { DataOpsHandler } from './DataOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { BackupRecordStore, nodeBackupFiles } from '../../modules/dataops/BackupRecordStore.js';
import { AnonymizationTemplateStore } from '../../modules/dataops/AnonymizationTemplateStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { readRefusal, realColumns, writeRefusal } from '../../test/realDescribes.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/*
 * A masking run killed outright, then a handler of a new process over the
 * same store: the run's journal, written ahead of each call, is adopted, and
 * the resume reads back by Id the rows of the call no answer came for before
 * it masks the rest. A killed run is an update that never answers — an
 * exception would run the `finally` that a SIGKILL skips — and a handler
 * made afresh on the same folder and the same configuration.
 *
 * The org refuses what the real one refuses of Contact: a column it does not
 * have, a field a user may not update (`realDescribes`, in `refuse`).
 */

/** The fields of a contact the GDPR template masks, as the org lists them. */
const FIELDS = realColumns('Contact', [
  'Id',
  'FirstName',
  'LastName',
  'Email',
  'Phone',
  'MailingStreet',
  'MailingCity',
  'MailingPostalCode',
]);

/** The `n`-th contact, ordered by the org as by its number. */
function idOf(n: number): string {
  return `003${String(n).padStart(12, '0')}AAA`;
}

/** How many contacts still hold the address they were made with. */
function unmasked(rows: ReadonlyArray<Record<string, unknown>>): number {
  return rows.filter((row, i) => row.Email === `person${i + 1}@example.com`).length;
}

/** What the org runs on Contact as it is updated: nothing. */
const NOTHING_RUNS: ForgeTargetAutomation = {
  objectsRead: ['Contact'],
  objects: [],
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 0,
  requests: 0,
};

/** The fields a statement selects, and the Ids its WHERE keeps it to. */
function readOf(soql: string): { select: string[]; after?: string; ids?: Set<string> } {
  const select = (/^SELECT (.+?) FROM /.exec(soql)?.[1] ?? '').split(',').map((f) => f.trim());
  const after = /\bId > '(\w+)'/.exec(soql)?.[1];
  const inList = /\bId IN \(([^)]*)\)/.exec(soql)?.[1];
  return {
    select,
    ...(after !== undefined ? { after } : {}),
    ...(inList !== undefined
      ? { ids: new Set(inList.split(',').map((id) => id.trim().replace(/'/g, ''))) }
      : {}),
  };
}

/** An error as jsforce throws the org's refusal of a whole call. */
function orgError(errorCode: string, message: string): Error {
  return Object.assign(new Error(message), { name: errorCode, errorCode });
}

/**
 * An org of `count` contacts, then `empty` ones with neither an email nor a
 * phone. The update numbered `hangOn` (from 1) is taken whole by the org and
 * never answered, and so is a read of the rows past the one
 * {@link hangReadAfter} names: the process that sent it is killed while it waits.
 */
function contactsOrg(count: number, hangOn?: number, empty = 0) {
  const rows = Array.from({ length: count + empty }, (_, i) => ({
    Id: idOf(i + 1),
    FirstName: `First${i + 1}`,
    LastName: `Last${i + 1}`,
    Email: i < count ? `person${i + 1}@example.com` : null,
    Phone: i < count ? `+33 1 00 00 ${String((i + 1) % 100).padStart(2, '0')}` : null,
    MailingStreet: `${i + 1} rue Example`,
    MailingCity: 'Example City',
    MailingPostalCode: '75000',
  })) as Array<Record<string, unknown> & { Id: string }>;
  const updates: string[][] = [];
  const reads: string[] = [];
  let sentOff: () => void = () => undefined;
  const armed = (): Promise<void> =>
    new Promise<void>((resolve) => {
      sentOff = resolve;
    });
  /**
   * What never answers: an update by its number, taken by the org or never
   * reaching it, and the read past a row. The rows a validation rule refuses.
   */
  const hangs: {
    update?: number;
    lands: boolean;
    readAfter?: string;
    /** The read by Id, counted from 1 since it was armed, that never answers. */
    byId?: number;
    byIdReads: number;
    hung: Promise<void>;
    refuses: (n: number) => boolean;
  } = {
    ...(hangOn !== undefined ? { update: hangOn } : {}),
    lands: true,
    byIdReads: 0,
    hung: armed(),
    refuses: () => false,
  };
  const query = async (soql: string) => {
    reads.push(soql);
    const read = readOf(soql);
    if (
      !soql.startsWith('SELECT COUNT() ') &&
      read.after !== undefined &&
      read.after === hangs.readAfter
    ) {
      sentOff();
      return new Promise<never>(() => undefined);
    }
    if (!soql.startsWith('SELECT COUNT() ') && read.ids !== undefined) {
      hangs.byIdReads += 1;
      if (hangs.byIdReads === hangs.byId) {
        sentOff();
        return new Promise<never>(() => undefined);
      }
    }
    if (!soql.startsWith('SELECT COUNT() ')) {
      const refused = readRefusal({ object: 'Contact', select: read.select }, {});
      if (refused) throw orgError(refused.errorCode, refused.message);
    }
    const kept = rows.filter(
      (row) =>
        (read.after === undefined || row.Id > read.after) &&
        (read.ids === undefined || read.ids.has(row.Id)),
    );
    if (soql.startsWith('SELECT COUNT() '))
      return { totalSize: kept.length, records: [], done: true };
    const limit = Number(/\bLIMIT (\d+)/.exec(soql)?.[1] ?? kept.length);
    const records = kept.slice(0, limit).map((row) => {
      const answer: Record<string, unknown> = {};
      for (const field of read.select) answer[field] = row[field];
      return answer;
    });
    return { totalSize: records.length, records, done: true };
  };
  const update = async (batch: Array<Record<string, unknown>>) => {
    updates.push(batch.map((sent) => String(sent.Id)));
    if (updates.length === hangs.update && !hangs.lands) {
      sentOff();
      return new Promise<never>(() => undefined);
    }
    const answers = batch.map((sent) => {
      const refused = writeRefusal('Contact', 'update', sent);
      if (refused)
        return {
          success: false,
          errors: [{ statusCode: refused.errorCode, message: refused.message }],
        };
      if (hangs.refuses(Number(String(sent.Id).slice(3, 15)))) {
        return {
          success: false,
          errors: [
            { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: 'This contact is locked.' },
          ],
        };
      }
      Object.assign(rows.find((row) => row.Id === sent.Id) ?? {}, sent);
      return { success: true, id: sent.Id };
    });
    if (updates.length === hangs.update) {
      sentOff();
      return new Promise<never>(() => undefined);
    }
    return answers;
  };
  const connection = {
    query,
    queryMore: async () => ({ totalSize: 0, records: [], done: true }),
    describe: async () => ({
      name: 'Contact',
      label: 'Contact',
      createable: true,
      updateable: true,
      deletable: true,
      queryable: true,
      fields: FIELDS.map((name) => ({
        name,
        label: name,
        type: name === 'Id' ? 'id' : 'string',
        createable: name !== 'Id',
        updateable: name !== 'Id',
      })),
      recordTypeInfos: [],
      childRelationships: [],
    }),
    sobject: () => ({ update }),
  };
  return {
    rows,
    updates,
    reads,
    connection,
    /** Settles once the call that never answers is sent. */
    get hung(): Promise<void> {
      return hangs.hung;
    },
    /** From now on, the read past `id` never answers, and no update hangs. */
    hangReadAfter(id: string): Promise<void> {
      delete hangs.update;
      hangs.readAfter = id;
      hangs.hung = armed();
      return hangs.hung;
    },
    /** From now on, the update numbered `n` never answers: taken by the org, or never reaching it. */
    hangUpdate(n: number, lands: boolean): Promise<void> {
      delete hangs.readAfter;
      hangs.update = n;
      hangs.lands = lands;
      hangs.hung = armed();
      return hangs.hung;
    },
    /** From now on, the `n`-th read by Id never answers, and no other call hangs. */
    hangReadById(n: number): Promise<void> {
      delete hangs.update;
      delete hangs.readAfter;
      hangs.byIdReads = 0;
      hangs.byId = n;
      hangs.hung = armed();
      return hangs.hung;
    },
    /** From now on, the org refuses the update of the rows `rule` says, by their number. */
    refuse(rule: (n: number) => boolean): void {
      hangs.refuses = rule;
    },
    /** From now on, every call answers. */
    answerAll(): void {
      delete hangs.update;
      delete hangs.readAfter;
      delete hangs.byId;
    },
  };
}

type Posted = BaseMessage & { payload: Record<string, unknown> };

describe('DataOpsHandler — a masking run killed outright, resumed by a new process', () => {
  let folder: string;
  let config: ConfigStore;

  /** A handler of a process of its own over the test's store, and what it posted. */
  function processOver() {
    let ids = 0;
    const posted: Posted[] = [];
    const deps = {
      log: vi.fn(),
      broker: { postToWebview: (message: Posted) => posted.push(message) },
      stateSync: {},
      orgManager: { getOrg: () => ({ alias: 'ORG', orgType: 'Sandbox' }) },
      orgRegistry: {},
      configStore: config,
      secretVault: {},
      authProvider: {},
      sfdxBridge: {},
      services: { getSandforgeSetting: (_key: string, fallback: unknown) => fallback },
      infraServices: { productionGuard: new ProductionGuard() },
      nextId: () => `msg-${++ids}`,
    } as unknown as HandlerDeps;
    const handler = new DataOpsHandler(deps);
    handler.setBackupRecordStore(new BackupRecordStore(nodeBackupFiles(folder)));
    handler.setTargetAutomation({ read: async () => NOTHING_RUNS });
    handler.setDuplicatesSettle(0);
    const send = (type: string, payload: Record<string, unknown>, id = type) =>
      handler.handle(inboundRequest({ id, type, timestamp: Date.now(), payload } as BaseMessage));
    const last = (type: string): Posted | undefined => posted.filter((m) => m.type === type).at(-1);
    return { handler, deps, send, last };
  }

  const MASK = { orgId: 'org-1', templateId: 'tpl-gdpr-standard', objects: ['Contact'] };
  /** A template the user saved: a contact's email and phone, which a contact may not have. */
  const POINTS = { orgId: 'org-1', templateId: 'tpl-contact-points', objects: ['Contact'] };

  /** Save the template of {@link POINTS}. */
  function saveContactPoints(): void {
    new AnonymizationTemplateStore(config).save({
      id: 'tpl-contact-points',
      name: 'Contact points',
      description: '',
      complianceFramework: 'custom',
      rules: [
        { fieldPattern: 'Contact.Email', ruleType: 'fake', description: '' },
        {
          fieldPattern: 'Contact.Phone',
          ruleType: 'mask',
          description: '',
          config: { maskKeepLast: 2 },
        },
      ],
      saved: true,
      createdAt: '2026-12-01T10:00:00.000Z',
    });
  }

  /** The checkpoint a coverage offers to resume, as `by` asks it. */
  async function offeredBy(
    by: ReturnType<typeof processOver>,
    scope: Record<string, unknown>,
    id: string,
  ): Promise<{ id: string } | undefined> {
    await by.send('dataops:anonymize:coverage', scope, id);
    return by.last('dataops:anonymize:coverage:response')?.payload.checkpoint as
      { id: string } | undefined;
  }

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'sandforge-masking-kill-'));
    config = new ConfigStore(new InMemoryConfigStoreBackend());
    config.initialize();
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
    vi.mocked(getJsforceConnection).mockReset();
  });

  /** The journals left in the store's folder. */
  function journals(): string[] {
    const dir = path.join(folder, 'masking-journal');
    return existsSync(dir) ? readdirSync(dir) : [];
  }

  it('offers the resume of a run killed during its second update, which reads that update back and masks the rest once', async () => {
    const org = contactsOrg(600, 2);
    vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
    const killed = processOver();
    void killed.send('dataops:anonymize', MASK, 'run-1');
    await org.hung;
    // The org took the second update whole: 400 contacts masked, 200 not.
    expect(unmasked(org.rows)).toBe(200);
    const landed = org.rows.slice(200, 400).map((row) => ({ ...row }));

    const next = processOver();
    await next.send('dataops:anonymize:coverage', MASK);
    const offered = next.last('dataops:anonymize:coverage:response')?.payload.checkpoint as
      { id: string; savedAt: string; objects: Array<Record<string, unknown>> } | undefined;
    expect(offered?.id).toBe('run-1');
    // Read back by Id as the dry run is asked: the 200 hold what the call sent.
    expect(offered?.objects).toEqual([
      {
        objectApiName: 'Contact',
        done: false,
        toReadBack: 200,
        alreadyMasked: 200,
        toRetry: 0,
        toRead: 200,
      },
    ]);
    expect(journals()).toEqual([]);

    const updatesBefore = org.updates.length;
    const readsBefore = org.reads.length;
    await next.send('dataops:anonymize', { ...MASK, resumeFrom: offered?.id }, 'run-2');

    // Done with 400, of which the 200 read back held what the call had sent:
    // the same number the dry run said.
    expect(next.last('dataops:anonymize:response')?.payload).toMatchObject({
      status: 'success',
      recordsNotMasked: 0,
      recordsProcessed: 400,
      alreadyMasked: 200,
      objects: [{ objectApiName: 'Contact', total: 400, processed: 400, alreadyMasked: 200 }],
      message:
        'Anonymization completed: 400 records processed. 200 of the 200 record(s) read back by ' +
        'Id already held what the call had sent, and were not written again.',
    });
    // Read back by Id first: the 200 of the update no answer came for.
    const readBack = org.reads.slice(readsBefore).find((soql) => soql.includes(' WHERE Id IN ('));
    expect(readOf(readBack ?? '').ids).toEqual(new Set(org.rows.slice(200, 400).map((r) => r.Id)));
    // None of them sent again; the 200 after them sent once.
    const sentNow = org.updates.slice(updatesBefore).flat();
    expect(sentNow).toEqual(org.rows.slice(400).map((row) => row.Id));
    expect(org.rows.slice(200, 400)).toEqual(landed);
    expect(unmasked(org.rows)).toBe(0);
    expect(journals()).toEqual([]);
    await next.send('dataops:anonymize:coverage', MASK, 'coverage-after');
    expect(next.last('dataops:anonymize:coverage:response')?.payload.checkpoint).toBeUndefined();
  });

  it('says, before and after the resume, that none of the rows read back held what a call that never reached the org had sent', async () => {
    const org = contactsOrg(600);
    vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
    const hung = org.hangUpdate(2, false);
    void processOver().send('dataops:anonymize', MASK, 'run-1');
    await hung;
    expect(unmasked(org.rows)).toBe(400);
    org.answerAll();

    const next = processOver();
    const offered = (await offeredBy(next, MASK, 'coverage')) as
      { id: string; objects: Array<Record<string, unknown>> } | undefined;
    expect(offered?.objects).toEqual([
      {
        objectApiName: 'Contact',
        done: false,
        toReadBack: 200,
        alreadyMasked: 0,
        toRetry: 0,
        toRead: 200,
      },
    ]);
    const updatesBefore = org.updates.length;
    await next.send('dataops:anonymize', { ...MASK, resumeFrom: offered?.id }, 'run-2');

    expect(next.last('dataops:anonymize:response')?.payload).toMatchObject({
      status: 'success',
      recordsNotMasked: 0,
      recordsProcessed: 400,
      alreadyMasked: 0,
      objects: [{ objectApiName: 'Contact', total: 400, processed: 400, alreadyMasked: 0 }],
      message:
        'Anonymization completed: 400 records processed. None of the 200 record(s) read back by ' +
        'Id held what the call had sent.',
    });
    // The 200 the call never brought to the org go again, then the 200 past them.
    expect(org.updates.slice(updatesBefore).flat()).toEqual(
      org.rows.slice(200).map((row) => row.Id),
    );
    expect(unmasked(org.rows)).toBe(0);
  });

  it('says nothing of rows read back for a run that had no call in flight', async () => {
    const org = contactsOrg(300);
    vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
    const one = processOver();

    await one.send('dataops:anonymize', MASK, 'run-1');

    const answer = one.last('dataops:anonymize:response')?.payload;
    expect(answer).toMatchObject({
      status: 'success',
      message: 'Anonymization completed: 300 records processed.',
    });
    expect(answer).not.toHaveProperty('alreadyMasked');
    expect(answer?.objects).toEqual([
      { objectApiName: 'Contact', total: 300, processed: 300, failed: 0, notMasked: 0 },
    ]);
  });

  it('offers the resume of a run killed as it read the page after one with nothing to mask, and the resume sends nothing it masked', async () => {
    saveContactPoints();
    // 2,000 contacts with an email and a phone, then 4,000 with neither: the
    // second page holds nothing to mask, and its head is written with no
    // call after it before the third page is read.
    const org = contactsOrg(2000, undefined, 4000);
    vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
    const hung = org.hangReadAfter(idOf(4000));
    void processOver().send('dataops:anonymize', POINTS, 'run-1');
    await hung;
    expect(org.updates).toHaveLength(10);
    expect(unmasked(org.rows.slice(0, 2000))).toBe(0);
    org.answerAll();

    const next = processOver();
    const offered = await offeredBy(next, POINTS, 'coverage');
    expect(offered?.id).toBe('run-1');
    const updatesBefore = org.updates.length;
    await next.send('dataops:anonymize', { ...POINTS, resumeFrom: offered?.id }, 'run-2');

    expect(next.last('dataops:anonymize:response')?.payload).toMatchObject({
      status: 'success',
      recordsNotMasked: 0,
    });
    expect(org.updates.slice(updatesBefore).flat()).toEqual([]);
    expect(journals()).toEqual([]);
  });

  it('keeps where a resume killed the same way got, and the next resume masks none of its rows again', async () => {
    saveContactPoints();
    const org = contactsOrg(2000, 2, 4000);
    vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
    void processOver().send('dataops:anonymize', POINTS, 'run-1');
    await org.hung;
    const second = processOver();
    const first = await offeredBy(second, POINTS, 'coverage-1');
    expect(first?.id).toBe('run-1');
    // The resume reads back the 200 of the call in flight, masks 401 to
    // 2,000, then 2,000 rows with nothing to mask, and is killed as it reads
    // past them.
    const hung = org.hangReadAfter(idOf(4400));
    void second.send('dataops:anonymize', { ...POINTS, resumeFrom: first?.id }, 'run-2');
    await hung;
    expect(unmasked(org.rows.slice(0, 2000))).toBe(0);
    const masked = org.rows.slice(400, 2000).map((row) => ({ ...row }));
    org.answerAll();

    const third = processOver();
    const offered = await offeredBy(third, POINTS, 'coverage-2');
    expect(offered?.id).toBe('run-1');
    const updatesBefore = org.updates.length;
    await third.send('dataops:anonymize', { ...POINTS, resumeFrom: offered?.id }, 'run-3');

    expect(third.last('dataops:anonymize:response')?.payload).toMatchObject({
      status: 'success',
      recordsNotMasked: 0,
    });
    expect(org.updates.slice(updatesBefore).flat()).toEqual([]);
    expect(org.rows.slice(400, 2000)).toEqual(masked);
  });

  it('keeps where a resume killed after retrying 2,000 refused rows and 200 read back got: those it tries again count only once refused again', async () => {
    saveContactPoints();
    const org = contactsOrg(6000);
    vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
    // A validation rule refuses the first 2,000; the 11th update never reaches the org.
    org.refuse((n) => n <= 2000);
    const first = org.hangUpdate(11, false);
    void processOver().send('dataops:anonymize', POINTS, 'run-1');
    await first;
    const second = processOver();
    expect((await offeredBy(second, POINTS, 'coverage-1'))?.id).toBe('run-1');
    // The rule lifted, the resume reads back the 200 of the call in flight,
    // tries again the 2,200 rows still holding their values, masks to row
    // 4,200, and is killed as it reads past it.
    org.refuse(() => false);
    const hung = org.hangReadAfter(idOf(4200));
    void second.send('dataops:anonymize', { ...POINTS, resumeFrom: 'run-1' }, 'run-2');
    await hung;
    expect(unmasked(org.rows.slice(0, 4200))).toBe(0);
    const masked = org.rows.slice(0, 4200).map((row) => ({ ...row }));
    org.answerAll();

    const third = processOver();
    const offered = await offeredBy(third, POINTS, 'coverage-2');
    expect(offered?.id).toBe('run-1');
    const updatesBefore = org.updates.length;
    await third.send('dataops:anonymize', { ...POINTS, resumeFrom: offered?.id }, 'run-3');

    expect(third.last('dataops:anonymize:response')?.payload).toMatchObject({
      status: 'success',
      recordsNotMasked: 0,
    });
    expect(org.updates.slice(updatesBefore).flat()).toEqual(
      org.rows.slice(4200).map((row) => row.Id),
    );
    expect(org.rows.slice(0, 4200)).toEqual(masked);
  });

  it('keeps where a resume killed as it tries again the refused rows got: the rows it read back go first', async () => {
    saveContactPoints();
    const org = contactsOrg(6000);
    vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
    // Rows 1 to 2,000 masked, 2,001 to 4,000 refused by a rule that stays,
    // and the 21st update, rows 4,001 to 4,200, never reaches the org.
    org.refuse((n) => n > 2000 && n <= 4000);
    const first = org.hangUpdate(21, false);
    void processOver().send('dataops:anonymize', POINTS, 'run-1');
    await first;
    const second = processOver();
    expect((await offeredBy(second, POINTS, 'coverage-1'))?.id).toBe('run-1');
    // The resume reads the 200 back, tries them again, and is killed as it
    // reads the first of the 2,000 refused rows to try again.
    const hung = org.hangReadById(3);
    void second.send('dataops:anonymize', { ...POINTS, resumeFrom: 'run-1' }, 'run-2');
    await hung;
    const masked = org.rows.map((row) => ({ ...row }));
    org.answerAll();

    const third = processOver();
    const offered = await offeredBy(third, POINTS, 'coverage-2');
    expect(offered?.id).toBe('run-1');
    // The 200 read back, tried again first, are masked.
    expect(
      masked.slice(4000, 4200).every((row, i) => row.Email !== `person${4001 + i}@example.com`),
    ).toBe(true);
    const updatesBefore = org.updates.length;
    await third.send('dataops:anonymize', { ...POINTS, resumeFrom: offered?.id }, 'run-3');

    expect(third.last('dataops:anonymize:response')?.payload).toMatchObject({
      status: 'partial',
      recordsNotMasked: 2000,
    });
    // The refused rows tried again, the rows past where it stopped masked:
    // none the two runs masked sent again.
    const sentNow = new Set(org.updates.slice(updatesBefore).flat());
    expect(sentNow).toEqual(
      new Set([...org.rows.slice(2000, 4000), ...org.rows.slice(4200)].map((row) => row.Id)),
    );
    expect(org.rows.slice(0, 2000)).toEqual(masked.slice(0, 2000));
    expect(org.rows.slice(4000, 4200)).toEqual(masked.slice(4000, 4200));
  });

  it('leaves no journal once a run ended', async () => {
    const org = contactsOrg(300);
    vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
    const one = processOver();

    await one.send('dataops:anonymize', MASK, 'run-1');

    expect(one.last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });
    expect(existsSync(path.join(folder, 'masking-journal'))).toBe(true);
    expect(journals()).toEqual([]);
  });
});

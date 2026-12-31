import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BaseMessage, ForgeTargetAutomation } from '@sandforge/shared';
import { DataOpsHandler } from './DataOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { forgetRefusedSessions, noteRefusedSession } from '../../core/connection/refusedSession.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { BackupRecordStore, nodeBackupFiles } from '../../modules/dataops/BackupRecordStore.js';
import { AnonymizationTemplateStore } from '../../modules/dataops/AnonymizationTemplateStore.js';
import { MaskingCheckpointStore } from '../../modules/dataops/MaskingCheckpointStore.js';
import { askedOfMasking } from '../../modules/dataops/maskingLine.js';
import type { MaskingJournals } from '../../modules/dataops/maskingWriteAhead.js';
import { RunsPutBack } from '../../modules/dataops/restoredRuns.js';
import { BackupSetStore } from '../../modules/dataops/slices/backupSet.js';
import { dataChangesOfOrg } from '../../modules/checkpoint/dataChangeMarks.js';
import { defaultCheckpointStoreRoot } from '../../modules/checkpoint/OrgCheckpointStore.js';
import { storageWrittenDirOf } from '../../modules/forge/storageWritten.js';
import { callsOutIn } from '../../modules/sync/callsOut.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { openMasking } from '../../test/openMasking.js';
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
  'CreatedDate',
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
    // Long before any run.
    CreatedDate: '2026-01-05T09:00:00.000+0000',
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
    /** What a rule says of the values it does not take. */
    rule?: (sent: Record<string, unknown>) => string | undefined;
  } = {
    ...(hangOn !== undefined ? { update: hangOn } : {}),
    lands: true,
    byIdReads: 0,
    hung: armed(),
    refuses: () => false,
  };
  const query = async (soql: string) => {
    reads.push(soql);
    if (!/ FROM Contact\b/.test(soql)) return { totalSize: 0, records: [], done: true };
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
    const since = /\bCreatedDate >= (\S+)/.exec(soql)?.[1];
    const kept = rows.filter(
      (row) =>
        (since === undefined || Date.parse(String(row.CreatedDate)) >= Date.parse(since)) &&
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
      const ruled = hangs.rule?.(sent);
      if (ruled !== undefined) {
        return {
          success: false,
          errors: [{ statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: ruled }],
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
        type:
          name === 'Id'
            ? 'id'
            : name === 'CreatedDate'
              ? 'datetime'
              : hangs.rule && name === 'Phone'
                ? 'phone'
                : 'string',
        nillable: name !== 'Id' && name !== 'LastName',
        createable: name !== 'Id' && name !== 'CreatedDate',
        updateable: name !== 'Id' && name !== 'CreatedDate',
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
    /** From now on, a validation rule refuses the values `rule` has words for. */
    holdTo(rule: (sent: Record<string, unknown>) => string | undefined): void {
      hangs.rule = rule;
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

  /**
   * A handler of a process of its own over the test's store, and what it
   * posted; with `store: false`, a host that keeps no backups on its disk,
   * and so writes no journal.
   */
  function processOver(options: { store?: boolean; orgId?: string } = {}) {
    let ids = 0;
    const posted: Posted[] = [];
    const deps = {
      log: vi.fn(),
      broker: { postToWebview: (message: Posted) => posted.push(message) },
      stateSync: {},
      orgManager: {
        getOrg: () => ({
          alias: 'ORG',
          orgType: 'Sandbox',
          ...(options.orgId ? { orgId: options.orgId } : {}),
        }),
      },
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
    if (options.store !== false) {
      handler.setBackupRecordStore(new BackupRecordStore(nodeBackupFiles(folder)));
    }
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
  ): Promise<{ id: string; savedAt: string } | undefined> {
    await by.send('dataops:anonymize:coverage', scope, id);
    return by.last('dataops:anonymize:coverage:response')?.payload.checkpoint as
      | { id: string; savedAt: string }
      | undefined;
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

  /** The file of the addresses a masking gave (`maskingDraws.ts`). */
  const ADDRESSES = /\.addresses$/;

  /** The journals left in the store's folder. */
  function journals(): string[] {
    const dir = path.join(folder, 'masking-journal');
    return existsSync(dir) ? readdirSync(dir).filter((name) => !ADDRESSES.test(name)) : [];
  }

  /** The addresses kept for a resume to give again: those of each masking left. */
  function addressesKept(): string[] {
    const dir = path.join(folder, 'masking-journal');
    return existsSync(dir) ? readdirSync(dir).filter((name) => ADDRESSES.test(name)) : [];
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
      | { id: string; savedAt: string; objects: Array<Record<string, unknown>> }
      | undefined;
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
    // Listed with what it had left, by its journal: the call no answer came for, and the rest.
    expect(next.handler.waiting.saidOn('org-1')).toMatchObject([{ id: 'run-1', left: 400 }]);
    expect(journals()).toEqual([]);
    // What it gave as addresses stays for the resume, which gives them again.
    expect(addressesKept()).toEqual(['run-1.addresses']);

    const updatesBefore = org.updates.length;
    const readsBefore = org.reads.length;
    expect(callsOutIn('org-1')).toHaveLength(1);
    await next.send('dataops:anonymize', { ...MASK, resumeFrom: offered?.id }, 'run-2');
    // Read back as run whole: a rewind of the org waits for that call no more.
    expect(callsOutIn('org-1')).toEqual([]);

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
    expect(addressesKept()).toEqual([]);
    await next.send('dataops:anonymize:coverage', MASK, 'coverage-after');
    expect(next.last('dataops:anonymize:coverage:response')?.payload.checkpoint).toBeUndefined();
  });

  describe('one record of which keeps a value the org takes no other of', () => {
    /** The name of the second contact, held as it is by a rule of the org. */
    const LOCKED = 'LastName of this contact is locked';

    /** An org of `count` contacts, killed in the first call `at` answers for, which it takes. */
    async function killedAt(count: number, at: (sent: Record<string, unknown>) => boolean) {
      const org = contactsOrg(count);
      let hung: Promise<void> | undefined;
      org.holdTo((sent) => {
        if (hung === undefined && at(sent)) hung = org.hangUpdate(org.updates.length, true);
        return sent.Id === idOf(2) && 'LastName' in sent ? LOCKED : undefined;
      });
      vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
      void processOver().send('dataops:anonymize', MASK, 'run-1');
      await vi.waitFor(() => expect(hung).toBeDefined());
      await hung;
      org.answerAll();
      return org;
    }

    it.each([
      ['a call of the page after it', (sent: Record<string, unknown>) => sent.Id === idOf(201)],
      [
        'the call that writes it without that field',
        (sent: Record<string, unknown>) => sent.Id === idOf(2) && !('LastName' in sent),
      ],
    ])('says it as the resume ends, killed in %s, and writes it once', async (_what, at) => {
      const org = await killedAt(600, at);
      const stood = { ...org.rows[1] };
      expect(stood).toMatchObject({ LastName: 'Last2' });
      expect(stood.Email).not.toBe('person2@example.com');

      const next = processOver();
      const offered = await offeredBy(next, MASK, 'coverage');
      const updatesBefore = org.updates.length;
      await next.send('dataops:anonymize', { ...MASK, resumeFrom: offered?.id }, 'run-2');

      const payload = next.last('dataops:anonymize:response')?.payload;
      expect(payload).toMatchObject({
        status: 'partial',
        recordsFailed: 0,
        recordsNotMasked: 1,
        objects: [
          {
            objectApiName: 'Contact',
            notMasked: 1,
            keepAValue: 1,
            keepAValueIds: [idOf(2)],
            values: [{ field: 'LastName', kept: 1, madeUp: 0, emptied: 0 }],
          },
        ],
      });
      expect(String(payload?.message)).toContain(` Still holding a value: Contact ${idOf(2)}.`);
      expect(org.updates.slice(updatesBefore).flat()).not.toContain(idOf(2));
      expect(org.rows[1]).toEqual(stood);
      expect(org.rows.filter((row, i) => row.LastName === `Last${i + 1}`)).toHaveLength(1);
      expect(journals()).toEqual([]);
      expect(await offeredBy(next, MASK, 'coverage-after')).toBeUndefined();
    });
  });

  it('masks once the rows of a run killed as it sent again those a rule refused: the ones taken before it, and the ones it sent', async () => {
    const org = contactsOrg(4, 2);
    org.holdTo(({ Id, Phone }) =>
      Id === idOf(1) || /^\+33 \d( \d\d){4}$/.test(String(Phone))
        ? undefined
        : 'Phone must be written +33 X XX XX XX XX',
    );
    for (const [i, row] of org.rows.entries()) row.Phone = `+33 1 00 00 00 ${10 + i}`;
    vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
    const killed = processOver();
    void killed.send('dataops:anonymize', MASK, 'run-1');
    await org.hung;
    // The first row went at the first call, the three others at the second.
    expect(org.updates.map((ids) => ids.length)).toEqual([4, 3]);
    expect(unmasked(org.rows)).toBe(0);
    const landed = org.rows.map((row) => ({ ...row }));
    org.answerAll();

    const next = processOver();
    const offered = await offeredBy(next, MASK, 'coverage');
    await next.send('dataops:anonymize', { ...MASK, resumeFrom: offered?.id }, 'run-2');

    expect(next.last('dataops:anonymize:response')?.payload).toMatchObject({
      status: 'success',
      recordsNotMasked: 0,
      alreadyMasked: 4,
    });
    expect(org.updates).toHaveLength(2);
    expect(org.rows).toEqual(landed);
  });

  it('leaves beside the org’s checkpoints no masking without an end once a resume of the run killed, or a run of every record, went through', async () => {
    const orgId = '00D000000000001AAA';
    const unfinished = async (): Promise<string[]> =>
      (await dataChangesOfOrg(orgId)).flatMap((mark) =>
        mark.kind === 'masked' && mark.unfinished ? mark.fields : [],
      );
    for (const resumes of [true, false]) {
      rmSync(defaultCheckpointStoreRoot(), { recursive: true, force: true });
      const org = contactsOrg(600, 2);
      vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
      const killed = processOver({ orgId });
      void killed.send('dataops:anonymize', MASK, `run-1-${resumes}`);
      await org.hung;
      expect(await unfinished()).toContain('Contact.Email');

      const next = processOver({ orgId });
      const offered = await offeredBy(next, MASK, 'coverage');
      const resumed = resumes ? { resumeFrom: offered?.id } : {};
      const began = Date.now();
      await next.send('dataops:anonymize', { ...MASK, ...resumed }, `run-2-${resumes}`);

      expect(next.last('dataops:anonymize:response')?.payload.status).toBe('success');
      expect(await unfinished()).toEqual([]);
      const marks = await dataChangesOfOrg(orgId);
      expect(marks.length).toBeGreaterThan(1);
      for (const { at } of marks) expect(Date.parse(at)).toBeGreaterThanOrEqual(began);
    }
  });

  it('leaves the run killed without an end when the run after it masked a part of the records alone', async () => {
    const orgId = '00D000000000001AAA';
    rmSync(defaultCheckpointStoreRoot(), { recursive: true, force: true });
    const org = contactsOrg(600, 2);
    vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
    void processOver({ orgId }).send('dataops:anonymize', MASK, 'run-1');
    await org.hung;

    const next = processOver({ orgId });
    await next.send('dataops:anonymize', { ...MASK, where: "MailingCity = 'Paris'" }, 'run-2');

    expect(next.last('dataops:anonymize:response')?.payload.status).toBe('success');
    const marks = await dataChangesOfOrg(orgId);
    expect(marks.filter((mark) => mark.kind === 'masked' && mark.unfinished)).toHaveLength(1);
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
      | { id: string; objects: Array<Record<string, unknown>> }
      | undefined;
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

  it('names, in the resume of a run killed before it could, the contact that run left as its snapshot holds no copy of it', async () => {
    // Kept with the snapshot, or in the journal alone: a window killed may
    // not have written its own state.
    for (const stateLost of [false, true]) {
      const run = `run-${stateLost}`;
      const org = contactsOrg(600, 2);
      const [late] = org.rows.splice(99, 1);
      const { query } = org.connection;
      org.connection.query = async (soql: string) => {
        if (soql.includes(' ORDER BY Id LIMIT ') && !org.rows.includes(late)) {
          org.rows.splice(99, 0, late);
        }
        return query(soql);
      };
      vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
      void processOver().send('dataops:anonymize', { ...MASK, snapshot: true }, run);
      await org.hung;
      const key = `backup:${run}-snapshot`;
      if (stateLost) {
        const kept = config.get<{ masking: Record<string, unknown> }>(key)!;
        const masking = { ...kept.masking };
        delete masking.notInSnapshot;
        config.set(key, { ...kept, masking }, 'backups');
      }

      const next = processOver();
      const offered = await offeredBy(next, MASK, 'coverage');
      expect(offered?.id).toBe(run);
      await next.send('dataops:anonymize', { ...MASK, resumeFrom: run }, `${run}-2`);

      expect(next.last('dataops:anonymize:response')?.payload).toMatchObject({
        status: 'partial',
        recordsNotMasked: 1,
        recordsNotInSnapshot: 1,
        objects: [{ objectApiName: 'Contact', notInSnapshot: 1, notInSnapshotIds: [idOf(100)] }],
      });
      expect(org.rows.filter((r) => /^person/.test(String(r.Email)))).toEqual([late]);
      expect(config.get(key)).toMatchObject({
        masking: { notInSnapshot: [{ objectApiName: 'Contact', records: 1, ids: [idOf(100)] }] },
      });
    }
  });

  it('leaves no journal once a run ended', async () => {
    const org = contactsOrg(300);
    vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
    const one = processOver();

    await one.send('dataops:anonymize', MASK, 'run-1');

    expect(one.last('dataops:anonymize:response')?.payload).toMatchObject({ status: 'success' });
    expect(existsSync(path.join(folder, 'masking-journal'))).toBe(true);
    expect(journals()).toEqual([]);
    expect(addressesKept()).toEqual([]);
  });
  describe('a resume carries on the last run of its template on its org, and no other', () => {
    /** The org's rows as they are now, to tell what a call wrote since. */
    const heldNow = (org: ReturnType<typeof contactsOrg>) => org.rows.map((row) => ({ ...row }));

    /**
     * Run 1 leaves the rows 501 to 600 refused, and where it stopped kept;
     * run 2, a new run of the same template, then masks the rows from the
     * first, the rule lifted, and is killed on its third update, which the
     * org takes. `beforeUpdate` is told each update of run 2, by its number.
     */
    async function runTwoKilled(
      store: boolean,
      beforeUpdate: (n: number) => void = () => undefined,
    ): Promise<ReturnType<typeof contactsOrg>> {
      saveContactPoints();
      const org = contactsOrg(1000);
      vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
      org.refuse((n) => n > 500 && n <= 600);
      const first = processOver({ store });
      await first.send('dataops:anonymize', POINTS, 'run-1');
      expect(first.last('dataops:anonymize:response')?.payload).toMatchObject({
        status: 'partial',
        recordsNotMasked: 100,
      });
      org.refuse(() => false);
      const inner = org.connection.sobject;
      const before = org.updates.length;
      org.connection.sobject = () => ({
        update: async (batch: Array<Record<string, unknown>>) => {
          beforeUpdate(org.updates.length - before + 1);
          return inner().update(batch);
        },
      });
      const hung = org.hangUpdate(before + 3, true);
      void processOver({ store }).send('dataops:anonymize', POINTS, 'run-2');
      await hung;
      org.answerAll();
      org.connection.sobject = inner;
      return org;
    }

    /** The journal file of the template of POINTS on its org. */
    function journalFile(): string {
      const [name] = journals();
      return path.join(folder, 'masking-journal', name);
    }

    /**
     * A resume of `runId`, whose place was made again: said so, and read on
     * from `from` rows, nothing readable left after it, nor anything to resume.
     */
    async function resumedFrom(
      next: ReturnType<typeof processOver>,
      org: ReturnType<typeof contactsOrg>,
      runId: string,
      from: number,
    ): Promise<void> {
      await next.send('dataops:anonymize:coverage', POINTS, 'coverage');
      const covered = next.last('dataops:anonymize:coverage:response')?.payload;
      expect(covered?.resumeRefused).toBeUndefined();
      expect(covered?.checkpoint).toMatchObject({
        id: runId,
        rebuilt: true,
        objects: [{ objectApiName: 'Contact', done: false, toRead: org.rows.length - from }],
      });
      const updatesBefore = org.updates.length;
      await next.send('dataops:anonymize', { ...POINTS, resumeFrom: runId }, `${runId}-resumed`);

      expect(next.last('dataops:anonymize:response')?.payload).toMatchObject({
        status: 'success',
        recordsNotMasked: 0,
      });
      expect(org.updates.slice(updatesBefore).flat()).toEqual(
        org.rows.slice(from).map((row) => row.Id),
      );
      expect(unmasked(org.rows)).toBe(0);
      expect(journals()).toEqual([]);
      await next.send('dataops:anonymize:coverage', POINTS, 'coverage-after');
      const after = next.last('dataops:anonymize:coverage:response')?.payload;
      expect(after?.resumeRefused).toBeUndefined();
      expect(after?.checkpoint).toBeUndefined();
    }

    it('resumes from its first record a run killed on a host that keeps no journal, and not the run before it', async () => {
      const org = await runTwoKilled(false);
      const killedAt = heldNow(org);
      const next = processOver({ store: false });
      await next.send('dataops:anonymize', { ...POINTS, resumeFrom: 'run-1' }, 'run-3');

      // Where run 1 stopped is not where the org stands.
      expect(next.last('dataops:error')?.payload.code).toBe('NOTHING_TO_RESUME');
      expect(org.rows).toEqual(killedAt);

      await resumedFrom(next, org, 'run-2', 0);
    });

    it('resumes from its first record a run whose journal was given up on an error and removed', async () => {
      const org = await runTwoKilled(true, (n) => {
        // The journal can no longer be written from the first update on.
        if (n !== 1) return;
        const file = journalFile();
        rmSync(file);
        mkdirSync(file);
      });
      // Its removal, which the system refused here, went through.
      rmSync(path.join(folder, 'masking-journal'), { recursive: true, force: true });

      await resumedFrom(processOver(), org, 'run-2', 0);
    });

    it('resumes from its first record a run whose journal does not read from its first line on', async () => {
      const org = await runTwoKilled(true);
      writeFileSync(journalFile(), '{"kind":"head"\nnot a line\n');

      await resumedFrom(processOver(), org, 'run-2', 0);
    });

    it('resumes a run from the last line of its journal that reads', async () => {
      const org = await runTwoKilled(true);
      // The answer of its second update, cut: the rows it sent are read back, and hold what it sent.
      const lines = readFileSync(journalFile(), 'utf8').split('\n');
      expect(lines.map((line) => line && (JSON.parse(line) as { kind: string }).kind)).toEqual([
        'head',
        'sent',
        'state',
        'sent',
        'state',
        'sent',
        '',
      ]);
      lines[4] = lines[4].slice(0, -9);
      writeFileSync(journalFile(), lines.join('\n'));

      await resumedFrom(processOver(), org, 'run-2', 400);
    });

    it('resumes a run whose journal was given up on an error from where that journal stopped', async () => {
      let stale = '';
      const org = await runTwoKilled(true, (n) => {
        if (n !== 2) return;
        // What the journal held as the second update went, then given up.
        const file = journalFile();
        stale = readFileSync(file, 'utf8');
        rmSync(file);
        mkdirSync(file);
      });
      // The directory gone, a journal that stopped at the second update is
      // left where it was: the run went on to row 600.
      const file = journalFile();
      rmSync(file, { recursive: true });
      writeFileSync(file, stale);
      expect(stale.split('\n').filter((line) => line !== '').length).toBeGreaterThan(1);

      await resumedFrom(processOver(), org, 'run-2', 400);
    });

    it('holds a resume to the snapshot of its first run, whose journal and note do not read, and keeps the values that one kept', async () => {
      saveContactPoints();
      const org = contactsOrg(600);
      vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
      const hung = org.hangUpdate(2, true);
      void processOver().send('dataops:anonymize', { ...POINTS, snapshot: true }, 'run-1');
      await hung;
      org.answerAll();
      writeFileSync(journalFile(), 'cut\n');
      const key = 'anonymization:writing-line:org-1:tpl-contact-points:run-1';
      expect(config.has(key)).toBe(true);
      config.set(key, { v: 2 }, 'anonymizationCheckpoints');
      // Created since: no snapshot holds it.
      org.rows.push({ ...org.rows[0], Id: idOf(601), Email: 'person601@example.com' });

      const next = processOver();
      const offered = await offeredBy(next, POINTS, 'coverage');
      expect(offered).toMatchObject({ id: 'run-1', rebuilt: true });
      await next.send('dataops:anonymize', { ...POINTS, resumeFrom: 'run-1' }, 'run-2');

      expect(next.last('dataops:anonymize:response')?.payload).toMatchObject({
        status: 'partial',
        recordsNotMasked: 1,
        recordsNotInSnapshot: 1,
      });
      expect(org.rows.filter((row) => /^person/.test(String(row.Email))).map((r) => r.Id)).toEqual([
        idOf(601),
      ]);
      // No second snapshot, which would keep masked values as those to give back.
      expect(config.getKeysByPrefix('backup:').filter((k) => k.endsWith('-snapshot'))).toEqual([
        'backup:run-1-snapshot',
      ]);
    });

    it('masks again, once resumed, the records a restore put back while the journal of the run did not read', async () => {
      const org = await runTwoKilled(true);
      const lines = readFileSync(journalFile(), 'utf8').split('\n');
      lines[4] = 'cut';
      writeFileSync(journalFile(), lines.join('\n'));
      const next = processOver();
      const checkpoints = new MaskingCheckpointStore(config);
      const journalsOfIt = (next.handler as unknown as { journals: MaskingJournals }).journals;
      const back = new RunsPutBack({
        orgId: 'org-1',
        checkpoints,
        journals: journalsOfIt,
        sets: { list: () => [], get: () => undefined, save: () => undefined },
      });

      // The tenth contact, masked by the first update of the run.
      await back.before('Contact', [{ id: idOf(10) }]);

      // Its place is forgotten, as that of a run whose journal reads: the next run masks all.
      expect(checkpoints.stopped('org-1', 'tpl-contact-points')).toBeUndefined();
      expect(journals()).toEqual([]);
      expect(await offeredBy(next, POINTS, 'coverage')).toBeUndefined();
      expect(org.rows).toHaveLength(1000);
    });

    it('leaves the place of a masking in slices left open, whatever the journal of a run beside it says', async () => {
      await runTwoKilled(true);
      const lines = readFileSync(journalFile(), 'utf8').split('\n');
      lines[4] = 'cut';
      writeFileSync(journalFile(), lines.join('\n'));
      const { set } = openMasking(config, folder, {
        orgId: 'org-1',
        objectApiName: 'Contact',
        field: 'Email',
        lastId: idOf(9),
        lastActivityAt: '2026-12-01T10:00:00.000Z',
      });
      new BackupSetStore(config).save({ ...set(), templateId: 'tpl-contact-points' });
      const checkpoints = new MaskingCheckpointStore(config);
      checkpoints.save({
        id: 'run-of-set',
        setId: 'set-1',
        orgId: 'org-1',
        templateId: 'tpl-contact-points',
        fingerprint: 'a'.repeat(64),
        savedAt: '2026-12-01T10:00:00.000Z',
        objects: [{ objectApiName: 'Contact', done: false, refused: [] }],
        // Of the same objects as the run beside it, so kept in its place.
        asked: askedOfMasking(POINTS, POINTS.objects),
      });
      const { journals: journalsOfIt } = processOver().handler as unknown as {
        journals: MaskingJournals;
      };

      expect(journalsOfIt.reading('org-1', 'tpl-contact-points').refusal).toContain(
        'does not read (line 5 is not JSON)',
      );

      expect(checkpoints.stopped('org-1', 'tpl-contact-points')).toMatchObject({ setId: 'set-1' });
    });

    it('resumes no run that another program still writes, its note and its journal not reading', async () => {
      await runTwoKilled(true);
      writeFileSync(journalFile(), 'cut\n');
      const [note, ...others] = config.getKeysByPrefix('anonymization:writing');
      expect(note).toContain(':run-2');
      expect(others).toEqual([]);
      config.set(note, { v: 2 }, 'anonymizationCheckpoints');
      // What a masking notes for the other programs of the machine as it begins, in the process that started this one.
      const orgId = '00D000000000001AAA';
      mkdirSync(storageWrittenDirOf(), { recursive: true });
      const begun = {
        at: new Date().toISOString(),
        begunMB: 0,
        run: 'run-2',
        pid: process.ppid,
        host: hostname(),
        action: 'anonymize_execute',
        side: 'terminal',
      };
      appendFileSync(
        path.join(storageWrittenDirOf(), `${orgId.slice(0, 15)}.ndjson`),
        `${JSON.stringify(begun)}\n`,
      );

      const next = processOver({ orgId });
      await next.send('dataops:anonymize:coverage', POINTS, 'coverage');

      const covered = next.last('dataops:anonymize:coverage:response')?.payload;
      expect(covered?.checkpoint).toBeUndefined();
      expect(covered?.resumeRefused).toContain(
        `run run-2 began writing at ${begun.at}, in process ${process.ppid}, alive`,
      );
      expect(config.has(note)).toBe(true);
    });

    it('offers the resume once where the run stopped can be kept from its journal', async () => {
      const org = await runTwoKilled(true);
      const set = config.set.bind(config);
      let refuse = true;
      config.set = ((key: string, value: unknown, category?: string) => {
        if (refuse && key.startsWith('anonymization:checkpoint:')) throw new Error('disk full');
        set(key, value, category);
      }) as typeof config.set;

      const next = processOver();
      await next.send('dataops:anonymize:coverage', POINTS, 'coverage');
      const covered = next.last('dataops:anonymize:coverage:response')?.payload;
      expect(covered?.checkpoint).toBeUndefined();
      expect(covered?.resumeRefused).toBe(
        'No resume carries on the last masking run of tpl-contact-points on org-1 yet: where run ' +
          'run-2 stopped, read from its journal, could not be kept (disk full). Its journal ' +
          'stays, and the next resume reads it again. The resume masked nothing.',
      );
      expect(journals()).toHaveLength(1);

      refuse = false;
      const offered = await offeredBy(next, POINTS, 'coverage-2');
      expect(offered?.id).toBe('run-2');
      const updatesBefore = org.updates.length;
      await next.send('dataops:anonymize', { ...POINTS, resumeFrom: 'run-2' }, 'run-3');
      expect(next.last('dataops:anonymize:response')?.payload).toMatchObject({
        status: 'success',
        recordsNotMasked: 0,
      });
      // The 200 of the third update read back, the 400 after them masked once.
      expect(org.updates.slice(updatesBefore).flat()).toEqual(
        org.rows.slice(600).map((row) => row.Id),
      );
    });

    it('writes nothing when that the run writes cannot be noted before its first write', async () => {
      saveContactPoints();
      const org = contactsOrg(300);
      vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
      const set = config.set.bind(config);
      config.set = ((key: string, value: unknown, category?: string) => {
        if (key.startsWith('anonymization:writing')) throw new Error('disk full');
        set(key, value, category);
      }) as typeof config.set;
      const one = processOver();

      await one.send('dataops:anonymize', POINTS, 'run-1');

      expect(org.updates).toEqual([]);
      expect(unmasked(org.rows)).toBe(300);
      // Then, as every failure of a run that counted its rows, what it left.
      expect(String(one.last('dataops:error')?.payload.message)).toBe(
        'Masking run run-1 wrote nothing: that it writes org-1 could not be noted before its ' +
          'first write (disk full), and without it a resume could carry on a run before it over ' +
          'what this one masks. Nothing was masked. — 0 masked before it stopped; 300 still hold ' +
          'their original values (Contact 300).',
      );
    });

    /**
     * A journal left on its disk: 5,000 contacts, the rows 4,501 to 4,600 refused;
     * from the third update of the first page on, the journal's folder takes
     * no new file — the head of the next page cannot be written, nor the
     * journal removed — and the run ends by itself, partial. With `clockBack`,
     * the clock is set back ten minutes as the journal is given up: decided
     * by dates, where the run said it got came before its journal began.
     */
    async function givenUpAndEnded(clockBack: boolean): Promise<void> {
      saveContactPoints();
      const org = contactsOrg(5000);
      vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
      org.refuse((n) => n > 4500 && n <= 4600);
      const dir = path.join(folder, 'masking-journal');
      const inner = org.connection.sobject;
      if (clockBack) vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
      org.connection.sobject = () => ({
        update: async (batch: Array<Record<string, unknown>>) => {
          if (org.updates.length === 2) {
            chmodSync(dir, 0o500);
            if (clockBack) vi.setSystemTime(Date.now() - 10 * 60_000);
          }
          return inner().update(batch);
        },
      });
      const first = processOver();
      try {
        await first.send('dataops:anonymize', POINTS, 'run-1');
      } finally {
        chmodSync(dir, 0o700);
        vi.useRealTimers();
      }
      org.connection.sobject = inner;
      expect(first.last('dataops:anonymize:response')?.payload).toMatchObject({
        status: 'partial',
        recordsNotMasked: 100,
      });
      // Given up at row 2,000, and left on the disk.
      expect(journals()).toHaveLength(1);
      org.refuse(() => false);

      const next = processOver();
      const offered = (await offeredBy(next, POINTS, 'coverage')) as
        | { id: string; objects: Array<Record<string, unknown>> }
        | undefined;
      // Where the run said it got as it ended, not where its journal stopped.
      expect(offered?.objects).toEqual([
        {
          objectApiName: 'Contact',
          done: true,
          toReadBack: 0,
          toRetry: 100,
          refusedToStay: 100,
        },
      ]);
      expect(journals()).toEqual([]);
      const updatesBefore = org.updates.length;
      await next.send('dataops:anonymize', { ...POINTS, resumeFrom: offered?.id }, 'run-2');
      expect(next.last('dataops:anonymize:response')?.payload).toMatchObject({
        status: 'success',
        recordsNotMasked: 0,
      });
      expect(org.updates.slice(updatesBefore).flat()).toEqual(
        org.rows.slice(4500, 4600).map((row) => row.Id),
      );
    }

    // A folder that takes no new file but keeps what it holds: Windows has no such mode, and root ignores it.
    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
      'takes no journal its run gave up on an error and left, once that run ended by itself and said where it got',
      () => givenUpAndEnded(false),
    );

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
      'takes no such journal either when the clock was set back as the run went',
      () => givenUpAndEnded(true),
    );

    it('takes no journal begun before a run that said where it got since, on a host that keeps none', async () => {
      saveContactPoints();
      const org = contactsOrg(1000);
      vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
      // Run 1, on a host that keeps a journal, killed on its third update.
      const hung = org.hangUpdate(3, true);
      void processOver().send('dataops:anonymize', POINTS, 'run-1');
      await hung;
      org.answerAll();
      // Run 2, of every record, on a host that keeps no journal and never
      // reads that one: the rows 501 to 600 refused, it ends partial.
      org.refuse((n) => n > 500 && n <= 600);
      const second = processOver({ store: false });
      await second.send('dataops:anonymize', POINTS, 'run-2');
      expect(second.last('dataops:anonymize:response')?.payload).toMatchObject({
        status: 'partial',
        recordsNotMasked: 100,
      });
      org.refuse(() => false);
      expect(journals()).toHaveLength(1);

      const next = processOver();
      const offered = await offeredBy(next, POINTS, 'coverage');
      expect(offered?.id).toBe('run-2');
      expect(journals()).toEqual([]);
      const updatesBefore = org.updates.length;
      await next.send('dataops:anonymize', { ...POINTS, resumeFrom: 'run-2' }, 'run-3');
      expect(next.last('dataops:anonymize:response')?.payload).toMatchObject({
        status: 'success',
        recordsNotMasked: 0,
      });
      // None of what run 2 masked, read back as if run 1 had sent it.
      expect(org.updates.slice(updatesBefore).flat()).toEqual(
        org.rows.slice(500, 600).map((row) => row.Id),
      );
    });

    // A note that does not read: a folder that keeps what it holds but takes no new file.
    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
      'resumes from where its journal stopped a run whose journal stops short and whose note does not read',
      async () => {
        saveContactPoints();
        const org = contactsOrg(5000);
        vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
        const dir = path.join(folder, 'masking-journal');
        const inner = org.connection.sobject;
        org.connection.sobject = () => ({
          update: async (batch: Array<Record<string, unknown>>) => {
            if (org.updates.length === 2) chmodSync(dir, 0o500);
            return inner().update(batch);
          },
        });
        // Its journal given up at row 2,000, the run killed at row 3,000.
        const hung = org.hangUpdate(15, true);
        void processOver().send('dataops:anonymize', POINTS, 'run-1');
        await hung;
        chmodSync(dir, 0o700);
        org.connection.sobject = inner;
        org.answerAll();
        // Its note, as another version could have kept it.
        const key = 'anonymization:writing-line:org-1:tpl-contact-points:run-1';
        expect(config.has(key)).toBe(true);
        config.set(key, { run: 'run-1', journal: 'none', v: 2 }, 'anonymizationCheckpoints');

        await resumedFrom(processOver(), org, 'run-1', 2000);
        expect(config.has(key)).toBe(false);
      },
    );

    it('offers the resume of a run of every record that stopped short, once a run before it died with no journal', async () => {
      saveContactPoints();
      const org = contactsOrg(2000);
      vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
      // Run 1, on a host that keeps no journal, killed on its second update.
      const hung = org.hangUpdate(2, true);
      void processOver({ store: false }).send('dataops:anonymize', POINTS, 'run-1');
      await hung;
      org.answerAll();
      // Run 2, of every record, stopped by the org on its fifth update.
      const inner = org.connection.sobject;
      const from = org.updates.length;
      org.connection.sobject = () => ({
        update: async (batch: Array<Record<string, unknown>>) => {
          if (org.updates.length === from + 4) {
            throw orgError('REQUEST_LIMIT_EXCEEDED', 'TotalRequests Limit exceeded.');
          }
          return inner().update(batch);
        },
      });
      await processOver().send('dataops:anonymize', POINTS, 'run-2');
      org.connection.sobject = inner;
      expect(unmasked(org.rows)).toBe(1200);

      const next = processOver();
      const offered = await offeredBy(next, POINTS, 'coverage');
      expect(offered?.id).toBe('run-2');
      const updatesBefore = org.updates.length;
      await next.send('dataops:anonymize', { ...POINTS, resumeFrom: 'run-2' }, 'run-3');

      expect(next.last('dataops:anonymize:response')?.payload).toMatchObject({
        status: 'success',
        recordsNotMasked: 0,
      });
      expect(org.updates.slice(updatesBefore).flat()).toEqual(
        org.rows.slice(800).map((row) => row.Id),
      );
      expect(unmasked(org.rows)).toBe(0);
    });

    it('takes back the note a dead run left once a run of every record read to its end, even one that wrote nothing', async () => {
      new AnonymizationTemplateStore(config).save({
        id: 'tpl-nulls',
        name: 'Nulls',
        description: '',
        complianceFramework: 'custom',
        rules: [
          { fieldPattern: 'Contact.Email', ruleType: 'nullify', description: '' },
          { fieldPattern: 'Contact.Phone', ruleType: 'nullify', description: '' },
        ],
        saved: true,
        createdAt: '2026-12-01T10:00:00.000Z',
      });
      const NULLS = { orgId: 'org-1', templateId: 'tpl-nulls', objects: ['Contact'] };
      const org = contactsOrg(400);
      vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
      // Killed on its second and last update, which the org takes, on a host that keeps no journal.
      const hung = org.hangUpdate(2, true);
      void processOver({ store: false }).send('dataops:anonymize', NULLS, 'run-1');
      await hung;
      org.answerAll();
      const next = processOver({ store: false });
      await next.send('dataops:anonymize:coverage', NULLS, 'coverage');
      expect(next.last('dataops:anonymize:coverage:response')?.payload.checkpoint).toMatchObject({
        id: 'run-1',
        rebuilt: true,
      });

      // Not resumed, but run again: every record has nothing left to mask.
      const updatesBefore = org.updates.length;
      await next.send('dataops:anonymize', NULLS, 'run-2');
      expect(next.last('dataops:anonymize:response')?.payload).toMatchObject({
        status: 'success',
        recordsProcessed: 400,
      });
      expect(org.updates.length).toBe(updatesBefore);

      await next.send('dataops:anonymize:coverage', NULLS, 'coverage-after');
      expect(
        next.last('dataops:anonymize:coverage:response')?.payload.resumeRefused,
      ).toBeUndefined();
      expect(config.getKeysByPrefix('anonymization:writing')).toEqual([]);
    });

    it('says, as a resume fails once it read rows back, how many held what the call had sent, and counts them not as masked', async () => {
      const org = contactsOrg(600, 2);
      vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
      void processOver().send('dataops:anonymize', MASK, 'run-1');
      await org.hung;
      org.answerAll();
      const next = processOver();
      const offered = await offeredBy(next, MASK, 'coverage');
      const inner = org.connection.sobject;
      org.connection.sobject = () => ({
        update: async () => {
          throw orgError('INVALID_SESSION_ID', 'Session expired or invalid');
        },
      });
      const updatesBefore = org.updates.length;
      await next.send('dataops:anonymize', { ...MASK, resumeFrom: offered?.id }, 'run-2');
      org.connection.sobject = inner;

      expect(org.updates.length).toBe(updatesBefore);
      expect(next.last('dataops:error')?.payload).toMatchObject({
        recordsProcessed: 200,
        recordsNotMasked: 200,
        alreadyMasked: 200,
        message:
          'INVALID_SESSION_ID: Session expired or invalid — 0 masked before it stopped; 200 ' +
          'still hold their original values (Contact 200). 200 of the 200 record(s) read back ' +
          'by Id already held what the call had sent, and were not written again.',
      });
    });

    it('says, as the org ends its session part way, how many records still hold their values, then whose session it was', async () => {
      const org = contactsOrg(600);
      vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
      const inner = org.connection.sobject;
      let calls = 0;
      org.connection.sobject = () => ({
        update: async (batch) => {
          calls += 1;
          if (calls === 1) return inner().update(batch);
          // Heard on the connection before the call fails, as the pool's is.
          noteRefusedSession({ org: 'org-1', alias: 'ORG', renewal: 'Reconnect it.' });
          throw orgError('INVALID_SESSION_ID', 'Session expired or invalid');
        },
      });
      const run = processOver();
      try {
        await run.send('dataops:anonymize', MASK, 'run-1');
      } finally {
        forgetRefusedSessions();
      }

      expect(unmasked(org.rows)).toBe(400);
      expect(run.last('dataops:error')?.payload).toMatchObject({
        recordsNotMasked: 400,
        orgId: 'org-1',
        sessionEnded: true,
        message:
          'INVALID_SESSION_ID: Session expired or invalid — 200 masked before it stopped; 400 ' +
          'still hold their original values (Contact 400). The session with "ORG" expired while ' +
          'it was used. Reconnect it.',
      });
      // A code the panel has words of its own for would hide what the run did.
      expect(run.last('dataops:error')?.payload.code).toBe('UNKNOWN');
    });

    it('says for the page why a masking stopped, what it did and what carries it on, and opens the next page on its template', async () => {
      saveContactPoints();
      const org = contactsOrg(600);
      // Read with the first records: it holds nothing the template masks.
      Object.assign(org.rows[0], { Email: null, Phone: null });
      vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
      const inner = org.connection.sobject;
      let calls = 0;
      org.connection.sobject = () => ({
        update: async (batch) => {
          calls += 1;
          if (calls === 1) return inner().update(batch);
          // As the client throws it when a proxy answers for the org.
          throw orgError(
            'ERROR_HTTP_401',
            '[{"message":"Session expired or invalid","errorCode":"INVALID_SESSION_ID"}]',
          );
        },
      });
      const run = processOver();
      await run.send('dataops:anonymize', POINTS, 'run-1');

      const masked = org.updates[0].length;
      const said = run.last('dataops:error')?.payload;
      expect(said).toMatchObject({
        recordsProcessed: masked + 1,
        recordsNothingToMask: 1,
        recordsNotMasked: 599 - masked,
        maskingStopped: {
          org: 'ORG',
          cause: 'session',
          masked,
          nothingToMask: 1,
          left: [{ objectApiName: 'Contact', records: 599 - masked }],
          resume: { id: 'run-1', savedAt: expect.any(String) },
        },
      });
      expect(String(said?.message)).toBe(
        `INVALID_SESSION_ID: Session expired or invalid — ${masked} masked (1 more held nothing ` +
          `to mask) before it stopped; ${599 - masked} still hold their original values ` +
          `(Contact ${599 - masked}).`,
      );

      const next = processOver();
      await next.send('dataops:anonymization-templates', { orgId: 'org-1' });
      const listed = next.last('dataops:anonymization-templates:response')?.payload;
      const offered = await offeredBy(next, POINTS, 'coverage');
      expect(offered?.id).toBe('run-1');
      expect(listed?.stoppedShort).toEqual({
        orgId: 'org-1',
        templateId: 'tpl-contact-points',
        at: offered?.savedAt,
      });

      // Carried on to its end, it is offered no more; another org has none.
      org.connection.sobject = inner;
      await next.send('dataops:anonymize', { ...POINTS, resumeFrom: 'run-1' }, 'run-2');
      for (const orgId of ['org-1', 'org-2']) {
        await next.send('dataops:anonymization-templates', { orgId });
        expect(next.last('dataops:anonymization-templates:response')?.payload).not.toHaveProperty(
          'stoppedShort',
        );
      }
    });

    it('opens the next page on the template of a masking its window was closed on', async () => {
      const org = contactsOrg(600, 2);
      vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
      void processOver().send('dataops:anonymize', MASK, 'run-1');
      await org.hung;

      const next = processOver();
      await next.send('dataops:anonymization-templates', { orgId: 'org-1' });
      expect(next.last('dataops:anonymization-templates:response')?.payload.stoppedShort).toEqual({
        orgId: 'org-1',
        templateId: MASK.templateId,
        at: expect.any(String),
      });
    });

    it('tells the notification of a masking that left records what it did, for the panel to say', async () => {
      saveContactPoints();
      const org = contactsOrg(300);
      Object.assign(org.rows[0], { Email: null, Phone: null });
      vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
      org.refuse((n) => n === 10);
      const run = processOver();
      await run.send('dataops:anonymize', POINTS, 'run-1');

      expect(run.last('notification')?.payload).toMatchObject({
        level: 'warning',
        maskingEnded: {
          why: 'ended',
          org: 'ORG',
          masked: 298,
          nothingToMask: 1,
          left: [{ objectApiName: 'Contact', records: 1 }],
          refusal: { objectApiName: 'Contact', said: expect.any(String) },
        },
      });
      expect(run.last('dataops:anonymize:response')?.payload).toMatchObject({
        recordsProcessed: 299,
        recordsNothingToMask: 1,
        message: expect.stringContaining('298 masked (1 more held nothing to mask), 1 rejected'),
      });
    });

    it('leaves the run before resumable when the run after it sent no call', async () => {
      saveContactPoints();
      const org = contactsOrg(1000);
      vi.mocked(getJsforceConnection).mockResolvedValue(org.connection as never);
      org.refuse((n) => n > 500 && n <= 600);
      await processOver().send('dataops:anonymize', POINTS, 'run-1');
      org.refuse(() => false);
      // Run 2 is killed as it reads its first page: no call went.
      const reads = org.reads.length;
      const query = org.connection.query;
      let killed: () => void = () => undefined;
      const hung = new Promise<void>((resolve) => {
        killed = resolve;
      });
      org.connection.query = async (soql: string) => {
        if (org.reads.length >= reads + 1 && !soql.startsWith('SELECT COUNT() ')) {
          killed();
          return new Promise<never>(() => undefined);
        }
        return query(soql);
      };
      void processOver().send('dataops:anonymize', POINTS, 'run-2');
      await hung;
      org.connection.query = query;

      const next = processOver();
      const offered = await offeredBy(next, POINTS, 'coverage');
      expect(offered?.id).toBe('run-1');
      await next.send('dataops:anonymize', { ...POINTS, resumeFrom: 'run-1' }, 'run-3');
      expect(next.last('dataops:anonymize:response')?.payload).toMatchObject({
        status: 'success',
        recordsNotMasked: 0,
      });
      expect(unmasked(org.rows)).toBe(0);
    });
  });
});

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BaseMessage, DataOpsAnonymizeResponse } from '@sandforge/shared';
import { DataOpsHandler } from './DataOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { BackupRecordStore, nodeBackupFiles } from '../../modules/dataops/BackupRecordStore.js';
import { SlicedOrg, type SlicedOrgOptions, type SlicedRow } from '../../test/slicedOrg.js';
import { noFieldClassified } from '../../test/noFieldClassified.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/*
 * A masking of contacts whose identity number is a field the org holds
 * unique. One value written over every number had the first contact take it
 * and every other refused whole: they kept their names, emails and phones.
 */

const AUTOMATIC = 'tpl-auto-personal';

/** The contacts one update holds. */
const CONTACTS = 200;

function contact(n: number): SlicedRow {
  return {
    Id: `003${String(n).padStart(12, '0')}AAA`,
    FirstName: `First${n}`,
    LastName: `Quist ${n}`,
    Email: `person${n}@acme.example`,
    Passport__c: `PP75W${String(n).padStart(4, '0')}`,
    CreatedDate: '2020-01-01T00:00:00.000Z',
  };
}

type Facts = NonNullable<SlicedOrgOptions['facts']>;

/** The passport number as the org describes it: 20 characters, no two contacts with the same. */
const UNIQUE: Facts = {
  Passport__c: { length: 20, unique: true, nillable: true, label: 'Passport' },
};

const REQUIRED: Facts = { Passport__c: { ...UNIQUE.Passport__c, nillable: false } };

/** What the org says of its day once a run is to stop: past the line, one call more is not sent. */
const AT_THE_LINE = { apiUsage: { used: 96, limit: 100 } };

type Result = DataOpsAnonymizeResponse['payload'];

describe('a masking of a field the org holds unique', () => {
  let dir: string;
  let deps: HandlerDeps;
  let handler: DataOpsHandler;
  let org: SlicedOrg;

  function connectTo(
    facts: Facts,
    options: Partial<SlicedOrgOptions> = {},
    count = CONTACTS,
  ): void {
    const rows = Array.from({ length: count }, (_, i) => contact(i + 1));
    org = new SlicedOrg(rows, { types: { Email: 'email' }, facts, ...options });
    // What the org says of its day is read live, as jsforce's is.
    vi.mocked(getJsforceConnection).mockResolvedValue(
      Object.defineProperty(
        { ...org.connection, tooling: { query: async (soql: string) => noFieldClassified(soql) } },
        'limitInfo',
        { get: () => org.limitInfo },
      ) as never,
    );
  }

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'sandforge-unique-fields-'));
    const config = new ConfigStore(new InMemoryConfigStoreBackend());
    config.initialize();
    let ids = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      stateSync: {},
      orgManager: { getOrg: vi.fn(() => ({ alias: 'ORG', orgType: 'Sandbox' })) },
      orgRegistry: {},
      configStore: config,
      secretVault: {},
      authProvider: {},
      sfdxBridge: {},
      services: { getSandforgeSetting: (_key: string, fallback: unknown) => fallback },
      infraServices: {
        productionGuard: new ProductionGuard({ requestConfirmation: vi.fn(async () => false) }),
        backgroundRegistry: new BackgroundOperationRegistry(),
      },
      nextId: () => String(++ids),
    } as unknown as HandlerDeps;
    handler = new DataOpsHandler(deps);
    handler.setBackupRecordStore(new BackupRecordStore(nodeBackupFiles(dir)));
    handler.setDuplicatesSettle(0);
    handler.setTargetAutomation({
      read: async () => ({
        objectsRead: ['Contact'],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 0,
      }),
    });
    handler.setOnCommandLine(true);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  async function send(
    type: string,
    payload: Record<string, unknown>,
    id: string,
  ): Promise<Record<string, unknown>> {
    await handler.handle(
      inboundRequest({ id, type, timestamp: Date.now(), payload } as unknown as BaseMessage),
    );
    const answer = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => c[0] as { type: string; payload: Record<string, unknown> })
      .filter((m) => m.type === `${type}:response` || m.type === 'dataops:error')
      .at(-1);
    if (!answer) throw new Error(`${type} was not answered`);
    return answer.payload;
  }

  /** Mask every contact with a template, the automatic one unless told another. */
  async function mask(templateId = AUTOMATIC, more: Record<string, unknown> = {}): Promise<Result> {
    return (await send(
      'dataops:anonymize',
      { orgId: 'org-1', templateId, objects: ['Contact'], snapshot: true, ...more },
      `run-${String(Math.random()).slice(2)}`,
    )) as unknown as Result;
  }

  /** What the page asks before a run: what a resume would do is with it. */
  const coverage = (): Promise<Record<string, unknown>> =>
    send(
      'dataops:anonymize:coverage',
      { orgId: 'org-1', templateId: AUTOMATIC, objects: ['Contact'] },
      'cover',
    );

  /** A template of one rule more than the name's: the passport's. */
  async function template(ruleType: string, config?: Record<string, unknown>): Promise<string> {
    const saved = await send(
      'dataops:anonymization-template:save',
      {
        name: `passport ${ruleType}`,
        rules: [
          { fieldPattern: 'Contact.LastName', ruleType: 'fake' },
          { fieldPattern: 'Contact.Passport__c', ruleType, ...(config ? { config } : {}) },
        ],
      },
      'save',
    );
    return (saved.template as { id: string }).id;
  }

  const passports = (): unknown[] => org.rows.map((row) => row.Passport__c ?? null);

  const updates = (): number => org.journal.filter(({ kind }) => kind === 'update').length;

  /** What the org held of each contact before, still in it. */
  function left(): string[] {
    return org.rows.flatMap((row, i) =>
      Object.entries(contact(i + 1))
        .filter(([field, value]) => !['Id', 'CreatedDate'].includes(field) && row[field] === value)
        .map(([field]) => `${row.Id}.${field}`),
    );
  }

  it('masks every contact of a call when it masks everything, the number emptied', async () => {
    connectTo(UNIQUE);

    const result = await mask();

    expect(result).toMatchObject({ status: 'success', recordsProcessed: CONTACTS });
    expect(left()).toEqual([]);
    expect(new Set(passports())).toEqual(new Set([null]));
    expect(updates()).toBe(1);
  });

  it('gives each contact a number of its own where the org requires one', async () => {
    connectTo(REQUIRED);

    const result = await mask();

    expect(result).toMatchObject({ status: 'success', recordsProcessed: CONTACTS });
    expect(left()).toEqual([]);
    const written = passports().map(String);
    expect(new Set(written.map((value) => value.toLowerCase())).size).toBe(CONTACTS);
    expect(written.every((value) => value.length > 0 && value.length <= 20)).toBe(true);
    expect(updates()).toBe(1);
  });

  it.each([
    ['mask', undefined],
    ['constant', { constantValue: 'REDACTED' }],
    ['preserve_format', undefined],
    ['truncate', { truncateLength: 1, truncateKeep: 'first' }],
    ['hash', undefined],
  ] as const)(
    'masks every contact of a call with a rule that writes %s over the number',
    async (ruleType, config) => {
      connectTo(UNIQUE);

      const result = await mask(await template(ruleType, config));

      expect(result).toMatchObject({ status: 'success', recordsProcessed: CONTACTS });
      expect(org.rows.filter((row) => String(row.LastName).startsWith('Quist'))).toEqual([]);
      expect(new Set(passports()).size).toBe(CONTACTS);
      expect(updates()).toBe(1);
    },
  );

  describe('said before the run', () => {
    /** What the page and the dry run ask of a template before it runs. */
    const ahead = async (templateId: string): Promise<unknown> => {
      const asked = { orgId: 'org-1', templateId, objects: ['Contact'] };
      const answer = await send('dataops:anonymize:coverage', asked, `cover-${templateId}`);
      return (answer.objects as Array<{ otherValues?: unknown }>)[0].otherValues;
    };

    it.each([
      ['constant', { constantValue: 'REDACTED' }, UNIQUE, ['nullify', 'fake']],
      ['mask', undefined, UNIQUE, ['nullify', 'fake']],
      ['constant', { constantValue: 'REDACTED' }, REQUIRED, ['fake']],
    ] as const)(
      'names %s over the unique number, and a method the org takes on every contact',
      async (ruleType, config, facts, methods) => {
        connectTo(facts);

        expect(await ahead(await template(ruleType, config))).toEqual([
          { field: 'Passport__c', method: ruleType, by: 'repeats', methods },
        ]);

        // The way out it names, played: nothing is said of it, and the org takes it all.
        for (const method of methods) {
          connectTo(facts);
          const other = await template(method);
          expect(await ahead(other)).toBeUndefined();
          const result = await mask(other);
          expect(result).toMatchObject({ status: 'success', recordsProcessed: CONTACTS });
          expect(result.objects[0].values).toBeUndefined();
          expect(updates()).toBe(1);
        }
      },
    );

    it('names nothing of the rules the org gives a masking of everything', async () => {
      connectTo(REQUIRED);
      expect(await ahead(AUTOMATIC)).toBeUndefined();
    });
  });

  describe('and the values the org refuses all the same', () => {
    /** A contact of nobody's masking that holds what the rule writes. */
    const ON_THE_NUMBER = {
      field: 'Passport__c',
      method: 'mask',
      emptied: 0,
      kept: 0,
      // A digest is longer than its twenty characters.
      methods: ['nullify', 'fake'],
    };
    const HOLDER: SlicedRow = { ...contact(9_000), LastName: 'Zeller', Passport__c: '*********' };

    it('sends a record refused for its number again with a number of its own, and names the rule to change', async () => {
      connectTo(UNIQUE, {}, 3);
      org.insert(HOLDER);

      const result = await mask(await template('mask'), { where: "LastName LIKE 'Quist%'" });

      expect(result).toMatchObject({ status: 'success', recordsProcessed: 3, recordsNotMasked: 0 });
      expect(
        left()
          .filter((of) => !of.includes(HOLDER.Id))
          .some((of) => /LastName|Passport/.test(of)),
      ).toBe(false);
      expect(updates()).toBe(2);
      expect(result.objects[0].values).toEqual([
        { ...ON_THE_NUMBER, by: 'duplicate', madeUp: 1 },
        { ...ON_THE_NUMBER, by: 'repeats', madeUp: 2 },
      ]);
      expect(result.message).toContain(
        ' Contact.Passport__c: another record holds what Mask writes, and the org takes each value ' +
          'once, so 1 record(s) hold a made-up value there. Give the field Nullify or Fake in a ' +
          'template.',
      );
      expect(result.message).not.toMatch(/[Rr]esume/);
    });

    it('keeps the layout of a number a rule of the org asks for, where it may not be empty', async () => {
      connectTo(REQUIRED, {
        refuses: ({ Passport__c: value }) =>
          value === undefined || /^[A-Z]{2}\d{2}[A-Z]\d{4}$/.test(String(value))
            ? undefined
            : {
                message: 'Two letters, two digits, a letter, four digits.',
                fields: ['Passport__c'],
              },
      });

      const result = await mask();

      expect(result).toMatchObject({ status: 'success', recordsProcessed: CONTACTS });
      expect(left()).toEqual([]);
      expect(new Set(passports()).size).toBe(CONTACTS);
      expect(result.objects[0].values).toMatchObject([
        { field: 'Passport__c', by: 'rule', madeUp: CONTACTS, emptied: 0, kept: 0 },
      ]);
    });

    it('masks the rest of a record whose number the org takes no other value of, and names it', async () => {
      connectTo(
        REQUIRED,
        {
          refuses: ({ Id, Passport__c: value }) =>
            Id === contact(2).Id && value !== undefined
              ? { message: 'The passport of this contact is locked.', fields: ['Passport__c'] }
              : undefined,
        },
        3,
      );

      const result = await mask();

      expect(result).toMatchObject({
        status: 'partial',
        recordsProcessed: 2,
        recordsFailed: 0,
        recordsNotMasked: 1,
      });
      expect(left()).toEqual([`${contact(2).Id}.Passport__c`]);
      expect(result.objects[0]).toMatchObject({
        total: 3,
        processed: 2,
        failed: 0,
        notMasked: 1,
        keepAValue: 1,
        keepAValueIds: [contact(2).Id],
        values: [
          {
            field: 'Passport__c',
            by: 'rule',
            kept: 1,
            said: 'The passport of this contact is locked.',
          },
        ],
      });
      expect(result.message).toContain(
        'refused what Fake writes: "The passport of this contact is locked", so 1 record(s) keep ' +
          'what they held there, the rest of them masked. No method writes a value the org takes ' +
          'there for 1 record(s): change in the org what refuses them, then mask these records again. Still ' +
          `holding a value: Contact ${contact(2).Id}.`,
      );
      // Masked again, its name and its email would be made up a second time: no resume is offered.
      expect(result.message).not.toMatch(/[Rr]esume/);
      expect(await coverage()).not.toHaveProperty('checkpoint');
    });

    describe('a rule on the layout of a number that changes', () => {
      /** What the rule asks of a number, once it changes: a record that keeps its own is taken. */
      const LAYOUT = /^[A-Z]{2}\d{2}[A-Z]\d{4}$/;

      /** Contacts of three calls, the numbers `old` answers for in a layout the rule takes no more. */
      const withOld = (old: (n: number) => boolean): void => {
        connectTo(
          REQUIRED,
          {
            refuses: ({ Id, Passport__c: value }) =>
              value === undefined ||
              value === org.row(String(Id))?.Passport__c ||
              LAYOUT.test(String(value))
                ? undefined
                : {
                    message: 'Two letters, two digits, a letter, four digits.',
                    fields: ['Passport__c'],
                  },
          },
          600,
        );
        org.rows.forEach((row, i) => {
          if (old(i + 1)) row.Passport__c = `OLD-${String(i + 1).padStart(4, '0')}`;
        });
      };

      it.each([
        ['one old number among the first', (n: number) => n === 2, 1],
        ['the old numbers all first', (n: number) => n <= CONTACTS, CONTACTS],
        ['the old numbers all last', (n: number) => n > 2 * CONTACTS, CONTACTS],
      ])('leaves %s alone with theirs', async (_what, old, kept) => {
        withOld(old);
        const before = new Map(org.rows.map((row) => [row.Id, row.Passport__c]));

        const result = await mask();

        const still = org.rows.filter((row) => row.Passport__c === before.get(row.Id));
        expect(still).toHaveLength(kept);
        expect(still.every((row) => /^OLD-/.test(String(row.Passport__c)))).toBe(true);
        expect(result).toMatchObject({ status: 'partial', recordsProcessed: 600 - kept });
        expect(result.objects[0]).toMatchObject({
          keepAValue: kept,
          values: [{ field: 'Passport__c', by: 'rule', madeUp: 600 - kept, kept }],
        });
        expect(result.message).toContain(
          `No method writes a value the org takes there for ${kept} record(s)`,
        );
        expect(org.rows.some((row) => String(row.LastName).startsWith('Quist'))).toBe(false);
      });
    });

    it('ends partial when it masked every record but for its number, one apart the org refused whole', async () => {
      connectTo(
        REQUIRED,
        {
          refuses: ({ Id, Passport__c: value }) => {
            if (Id === contact(3).Id) return { message: 'A contact of ward 3 is not changed.' };
            return value === undefined
              ? undefined
              : { message: 'No passport is changed here.', fields: ['Passport__c'] };
          },
        },
        3,
      );

      const result = await mask();

      expect(result).toMatchObject({
        status: 'partial',
        recordsProcessed: 0,
        recordsFailed: 1,
        recordsNotMasked: 3,
      });
      expect(result.objects[0]).toMatchObject({ keepAValue: 2, failed: 1 });
      expect(result.message).toContain(
        'Anonymization partial: 2 masked in part (Contact: Passport__c kept), 1 rejected by the ' +
          'org — those rejected still hold their original values.',
      );
      expect(result.maskedInPart).toEqual([
        {
          objectApiName: 'Contact',
          records: 2,
          fields: [{ field: 'Passport__c', records: 2 }],
        },
      ]);
      expect(org.rows.map((row) => String(row.LastName).startsWith('Quist'))).toEqual([
        false,
        false,
        true,
      ]);
    });

    it('still says, once a run stopped was resumed, the record the first part left with its number', async () => {
      const locked = contact(2);
      let resumed = false;
      connectTo(
        REQUIRED,
        {
          refuses: ({ Id, Passport__c: value }) =>
            Id === locked.Id && value !== undefined
              ? { message: 'The passport of this contact is locked.', fields: ['Passport__c'] }
              : undefined,
          afterUpdate: () => {
            // Once the record was taken without its number, the org's day passes its line.
            const taken = org.row(locked.Id)?.LastName !== locked.LastName;
            if (taken && !resumed) org.limitInfo = AT_THE_LINE;
          },
        },
        600,
      );

      const first = await mask();
      expect(first).toMatchObject({ status: 'partial', stoppedAtApiLimit: true });
      expect(first.objects[0]).toMatchObject({ keepAValue: 1, keepAValueIds: [locked.Id] });
      const masked = org.row(locked.Id);
      const stood = { ...masked };
      const { id, objects } = (await coverage()).checkpoint as { id: string; objects: unknown[] };
      // Said by the page and by a dry run of the resume, before it goes.
      expect(objects).toMatchObject([{ toRead: 400, toRetry: 0, keepAValue: 1 }]);

      org.limitInfo = undefined;
      resumed = true;
      const sentBefore = updates();
      const last = await mask(AUTOMATIC, { snapshot: undefined, resumeFrom: id });

      expect(last).toMatchObject({
        status: 'partial',
        recordsProcessed: 400,
        recordsFailed: 0,
        recordsNotMasked: 1,
      });
      expect(last.objects[0]).toMatchObject({
        total: 400,
        processed: 400,
        notMasked: 1,
        keepAValue: 1,
        keepAValueIds: [locked.Id],
        values: [{ field: 'Passport__c', by: 'rule', kept: 1 }],
      });
      expect(last.message).toContain(
        ' Contact.Passport__c: the org refused what Fake writes, so 1 record(s) keep what they ' +
          `held there, the rest of them masked.`,
      );
      expect(last.message).toContain(` Still holding a value: Contact ${locked.Id}.`);
      // Two calls for the 400 left: the record is not masked a second time.
      expect(updates() - sentBefore).toBe(2);
      expect(org.row(locked.Id)).toEqual(stood);
      expect(left()).toEqual([`${locked.Id}.Passport__c`]);
      expect(await coverage()).not.toHaveProperty('checkpoint');
    });

    it('says of a record whose answer was lost, and changed since, that it may be masked, and masks it as it resumes', async () => {
      let changed = true;
      connectTo(
        UNIQUE,
        {
          refuses: ({ Id }) =>
            changed && Id === contact(2).Id
              ? {
                  statusCode: 'MAY_BE_WRITTEN_THEN_CHANGED',
                  message: 'The answer to the update of this record was lost.',
                  fields: [],
                }
              : undefined,
        },
        3,
      );

      const first = await mask();
      expect(first).toMatchObject({ status: 'partial', recordsProcessed: 2, recordsNotMasked: 1 });
      expect(first.objects[0]).toMatchObject({ mayBeMasked: 1, mayBeMaskedIds: [contact(2).Id] });
      expect(first.objects[0]).not.toHaveProperty('failedToStay');
      expect(first.message).toContain(`1 may be masked or not (Contact ${contact(2).Id})`);
      expect(first.message).not.toContain('still hold their original values');

      const { id } = (await coverage()).checkpoint as { id: string };
      changed = false;
      const last = await mask(AUTOMATIC, { snapshot: undefined, resumeFrom: id });
      expect(last).toMatchObject({ status: 'success', recordsProcessed: 1 });
      expect(left()).toEqual([]);
    });

    it('says of a record someone changed while its update waited that they did, not that the org rejected it, and masks it as it resumes', async () => {
      let changed = true;
      connectTo(
        UNIQUE,
        {
          refuses: ({ Id }) =>
            changed && Id === contact(2).Id
              ? {
                  statusCode: 'CHANGED_SINCE_SENT',
                  message: 'This record was changed in the org before its call could go again.',
                  fields: [],
                }
              : undefined,
        },
        3,
      );

      const first = await mask();
      expect(first).toMatchObject({
        status: 'partial',
        recordsProcessed: 2,
        recordsFailed: 1,
        recordsNotMasked: 1,
        recordsChangedMeanwhile: 1,
      });
      expect(first.objects[0]).toMatchObject({
        failed: 1,
        changedMeanwhile: 1,
        changedMeanwhileIds: [contact(2).Id],
      });
      expect(first.message).toContain(
        'Anonymization partial: 2 masked. 1 left as someone changed it while its update waited ' +
          `to go again (Contact ${contact(2).Id}): the org refused nothing of it, and a resume ` +
          'masks what was typed then.',
      );
      expect(first.message).not.toMatch(/rejected by the org|Refused:|original values/);

      const { id } = (await coverage()).checkpoint as { id: string };
      changed = false;
      const last = await mask(AUTOMATIC, { snapshot: undefined, resumeFrom: id });
      expect(last).toMatchObject({ status: 'success', recordsProcessed: 1 });
      expect(last).not.toHaveProperty('recordsChangedMeanwhile');
      expect(left()).toEqual([]);
    });

    it('says a resume would be refused again, instead of offering itself, and masks once the org takes it', async () => {
      let ward = true;
      connectTo(
        UNIQUE,
        {
          refuses: ({ Id }) =>
            ward && Id === contact(2).Id
              ? { message: 'A contact of ward 2 is not changed.', fields: [] }
              : undefined,
        },
        3,
      );

      const first = await mask();
      expect(first).toMatchObject({ status: 'partial', recordsProcessed: 2, recordsFailed: 1 });
      expect(first.objects[0]).toMatchObject({ failedIds: [contact(2).Id], failedToStay: 1 });
      const said = `Refused: Contact ${contact(2).Id}.`;
      expect(first.message).toContain(said);
      expect(first.message).toContain(
        'A resume does not help yet: the 1 record(s) it would mask would be refused again for the ' +
          'same reason: change in the org what refuses them, then resume, or mask them with a ' +
          'rule the org takes.',
      );
      expect(first.message).not.toContain('Resume masks only what this run left.');

      const { id, objects } = (await coverage()).checkpoint as {
        id: string;
        objects: unknown[];
      };
      // Said by the page and by a dry run of the resume, before it goes.
      expect(objects).toMatchObject([{ toRetry: 1, refusedToStay: 1 }]);
      const again = await mask(AUTOMATIC, { snapshot: undefined, resumeFrom: id });
      expect(again).toMatchObject({ recordsProcessed: 0, recordsFailed: 1 });
      expect(again.message).toContain('A resume does not help yet');

      // The way out it names, played.
      ward = false;
      const last = await mask(AUTOMATIC, { snapshot: undefined, resumeFrom: id });
      expect(last).toMatchObject({ status: 'success', recordsProcessed: 1 });
      expect(left()).toEqual([]);
    });

    it('offers Resume as before for a record the org could not lock', async () => {
      connectTo(
        UNIQUE,
        {
          refuses: ({ Id }) =>
            Id === contact(2).Id
              ? { statusCode: 'UNABLE_TO_LOCK_ROW', message: 'unable to obtain exclusive access' }
              : undefined,
        },
        3,
      );

      const result = await mask();

      expect(result).toMatchObject({ status: 'partial', recordsFailed: 1 });
      expect(result.objects[0]).not.toHaveProperty('failedToStay');
      expect(result.message).toContain(' Resume masks only what this run left.');
      expect(updates()).toBe(1);
    });
  });
});

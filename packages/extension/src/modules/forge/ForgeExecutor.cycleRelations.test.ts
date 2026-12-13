import { describe, it, expect, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import { forgeGapId } from '@sandforge/shared';
import { ForgeExecutor } from './ForgeExecutor.js';
import { afterTheRelationsReason, outsideTheCloneReason } from './privateContacts.js';
import { ForgeRunStore, memoryRunFile } from './ForgeRunStore.js';
import type {
  ExecuteOptions,
  ExecutionSummary,
  FieldInfo,
  ForgeExecutorDeps,
  ForgeProgressEvent,
  InsertResult,
} from './ForgeExecutor.js';
import type { FakeRow } from '../../test/fakeSoql.js';
import { namedIn, parseSoql, selectFrom } from '../../test/memorySoql.js';
import { asTheOrg, readRefusal, writeAsTheOrg } from '../../test/realDescribes.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** A fake id: the object's prefix, then a counter. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const field = (name: string, overrides: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: name !== 'Id',
  isReference: false,
  ...overrides,
});

function node(objectApiName: string, level: number): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 3,
    fieldCount: 4,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 3,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
  };
}

const FIRST = id('001', 1);
const SECOND = id('001', 2);
const THIRD = id('001', 3);
const KEY = id('003', 1);
const OTHER = id('003', 2);

/**
 * The account's lookup at one of its contacts, which the contact's own
 * `AccountId` closes into a cycle: the custom field a real org held, on
 * Account at Contact.
 */
const PRIMARY = 'Primary_Contact__c';

const FIELDS: Record<string, FieldInfo[]> = {
  Account: [
    field('Id'),
    field('Name', { type: 'string', length: 255 }),
    field(PRIMARY, { isReference: true, referenceTo: ['Contact'], nillable: true }),
  ],
  Contact: [
    field('Id'),
    field('LastName', { type: 'string', length: 80 }),
    field('AccountId', { isReference: true, referenceTo: ['Account'], nillable: true }),
  ],
  AccountContactRelation: [
    field('Id'),
    field('AccountId', { isReference: true, referenceTo: ['Account'], nillable: false }),
    field('ContactId', { isReference: true, referenceTo: ['Contact'], nillable: false }),
    field('IsDirect', { type: 'boolean', createable: false }),
  ],
};

/** Account ↔ Contact in a cycle, and the relations between them. */
const CYCLE: ForgeGraph = {
  nodes: [node('Contact', 0), node('Account', 0), node('AccountContactRelation', 1)],
  edges: [
    {
      sourceObject: 'Account',
      targetObject: 'Contact',
      relationshipName: 'Contacts',
      type: 'lookup',
    },
    {
      sourceObject: 'Contact',
      targetObject: 'Account',
      relationshipName: 'Primary_Accounts__r',
      type: 'lookup',
    },
    {
      sourceObject: 'Account',
      targetObject: 'AccountContactRelation',
      relationshipName: 'AccountContactRelations',
      type: 'lookup',
      required: true,
    },
    {
      sourceObject: 'Contact',
      targetObject: 'AccountContactRelation',
      relationshipName: 'AccountContactRelations',
      type: 'lookup',
      required: true,
    },
  ],
  totalRecords: 8,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

/**
 * Three accounts, the first naming its own contact in its lookup at Contact;
 * the direct relations the platform wrote with the two contacts, and one
 * relation of the first account's contact to the third account.
 */
function source(): Record<string, FakeRow[]> {
  return {
    Account: [
      { Id: FIRST, Name: 'First', [PRIMARY]: KEY },
      { Id: SECOND, Name: 'Second', [PRIMARY]: null },
      { Id: THIRD, Name: 'Third', [PRIMARY]: null },
    ],
    Contact: [
      { Id: KEY, LastName: 'Key', AccountId: FIRST },
      { Id: OTHER, LastName: 'Other', AccountId: SECOND },
    ],
    AccountContactRelation: [
      { Id: id('07k', 1), AccountId: FIRST, ContactId: KEY, IsDirect: true },
      { Id: id('07k', 2), AccountId: SECOND, ContactId: OTHER, IsDirect: true },
      { Id: id('07k', 3), AccountId: THIRD, ContactId: KEY, IsDirect: false },
    ],
  };
}

/** What the target answered to the relation of a contact without an account. */
const PRIVATE_REFUSAL =
  "INVALID_CROSS_REFERENCE_KEY: You can't associate a private contact with an account. [ContactId]";

/**
 * A source holding `tables`, and a target that writes and refuses as
 * Salesforce does: a field its describe will not let a user write
 * (`writeAsTheOrg`, in `refuse`), the relation of a contact it holds without
 * an account, and a relation a contact already has. A contact given its
 * account, at its insert or by an update, gets its direct relation from it.
 */
function cycleOrgs(
  tables: Record<string, FakeRow[]>,
  target: Record<string, FakeRow[]> = { Account: [], Contact: [], AccountContactRelation: [] },
  options: {
    /** Ids the target gave before these orgs: a part of a run taken up goes on from them. */
    givenBefore?: number;
    /** A read of the source that never answers: the process is killed as it waits. */
    hangsOn?: (soql: string) => boolean;
  } = {},
) {
  const sent: Record<string, Array<Record<string, unknown>>> = {};
  let next = options.givenBefore ?? 0;
  const prefix: Record<string, string> = {
    Account: '001',
    Contact: '003',
    AccountContactRelation: '07k',
  };
  /** The direct relation the platform writes with a contact given its account. */
  const directOf = (contact: string, account: string): void => {
    target['AccountContactRelation'].push({
      Id: id('07k', 500 + ++next),
      AccountId: account,
      ContactId: contact,
      IsDirect: true,
    });
  };
  const refused = (statusCode: string, message: string): InsertResult => ({
    id: '',
    success: false,
    errors: [`${statusCode}: ${message}`],
  });
  const deps = {
    describeFields: vi.fn(async (_org: string, object: string) => FIELDS[object] ?? [field('Id')]),
    queryRecords: vi.fn(async (org: string, soql: string) => {
      if (org === 'src' && options.hangsOn?.(soql)) return new Promise<never>(() => {});
      const statement = parseSoql(soql);
      const refusal = asTheOrg(
        readRefusal(namedIn(statement)),
        { mode: 'refuse' },
        { fake: 'cycle' },
      );
      if (refusal) throw refusal;
      const rows = (org === 'src' ? tables : target)[statement.object] ?? [];
      return selectFrom(rows, statement).map((row) => ({ ...row }));
    }),
    insertRecords: vi.fn(
      async (
        _org: string,
        object: string,
        rows: Record<string, unknown>[],
      ): Promise<InsertResult[]> =>
        rows.map((row) => {
          (sent[object] ??= []).push(row);
          const refusal = writeAsTheOrg(
            object,
            'create',
            row,
            { mode: 'refuse' },
            { fake: 'cycle' },
          );
          if (refusal) return refused(refusal.statusCode, refusal.message);
          if (object === 'AccountContactRelation') {
            const contact = target['Contact'].find((held) => held['Id'] === row['ContactId']);
            if (typeof contact?.['AccountId'] !== 'string') {
              return { id: '', success: false, errors: [PRIVATE_REFUSAL] };
            }
            const twice = target['AccountContactRelation'].some(
              (held) =>
                held['AccountId'] === row['AccountId'] && held['ContactId'] === row['ContactId'],
            );
            if (twice) {
              return refused(
                'DUPLICATE_VALUE',
                'This contact already has a relationship with this account.',
              );
            }
          }
          const created = id(prefix[object] ?? 'a00', 100 + ++next);
          target[object].push({ ...(row as FakeRow), Id: created });
          const account = row['AccountId'];
          if (object === 'Contact' && typeof account === 'string') directOf(created, account);
          return { id: created, success: true, errors: [] };
        }),
    ),
    updateRecords: vi.fn(async (_org: string, object: string, rows: Record<string, unknown>[]) =>
      rows.map((row) => {
        (sent[`${object} update`] ??= []).push(row);
        const refusal = writeAsTheOrg(object, 'update', row, { mode: 'refuse' }, { fake: 'cycle' });
        if (refusal) {
          return {
            id: String(row['Id']),
            success: false,
            errors: [`${refusal.statusCode}: ${refusal.message}`],
          };
        }
        const held = target[object]?.find((record) => record['Id'] === row['Id']);
        if (!held)
          return {
            id: String(row['Id']),
            success: false,
            errors: ['ENTITY_IS_DELETED: entity is deleted'],
          };
        const hadAccount = typeof held['AccountId'] === 'string';
        Object.assign(held, row);
        const account = row['AccountId'];
        if (object === 'Contact' && !hadAccount && typeof account === 'string') {
          directOf(String(held['Id']), account);
        }
        return { id: String(row['Id']), success: true, errors: [] };
      }),
    ),
  } satisfies ForgeExecutorDeps;
  return { deps, sent, target };
}

/** A clone of the three accounts and what they reach: of whole tables, or from their records. */
async function clone(dryRun: boolean, more: ExecuteOptions = {}) {
  const orgs = cycleOrgs(source());
  const events: ForgeProgressEvent[] = [];
  const summary = await new ForgeExecutor(orgs.deps).execute(
    CYCLE,
    'src',
    'tgt',
    (event) => events.push(event),
    { dryRun, ...more },
  );
  return { ...orgs, summary, events };
}

const relationErrors = (summary: ExecutionSummary) =>
  summary.errors.filter((error) => error.objectApiName === 'AccountContactRelation');
const lineOf = (events: readonly ForgeProgressEvent[]) =>
  events.filter((event) => event.objectName === 'AccountContactRelation').at(-1)?.message;

/** The words the dry run and the run hold back such a relation with. */
const AFTER_THEM = [`Not written: ${afterTheRelationsReason(new Set([FIRST, SECOND, THIRD]))}`];

/** The gap a simulation counts for relations of contacts without an account. */
const privateGap = (summary: ExecutionSummary) =>
  summary.gaps?.find(
    (gap) => gap.id === forgeGapId('private_contact', 'AccountContactRelation', 'ContactId'),
  );

/** The ways a clone of whole tables goes: each table read whole, or page by page (the command line's). */
const WHOLE_TABLES: Array<[string, ExecuteOptions]> = [
  ['read whole', {}],
  ['read page by page', { stream: {} }],
];

describe('ForgeExecutor, the relations of a contact in a cycle with its account', () => {
  it.each(WHOLE_TABLES)(
    'holds back, in the dry run as in a clone of whole tables %s, the relations of contacts it gives their account only after them',
    async (_, wholeTables) => {
      // A clone of whole tables writes each object as it reads it, the
      // contacts first here, and gives a contact the account it went without
      // once every object is written. Its dry run said "3 would be inserted,
      // 0 failed"; its run had every relation refused, the contacts still
      // private, "INVALID_CROSS_REFERENCE_KEY: You can't associate a private
      // contact with an account".
      const dry = await clone(true, wholeTables);
      const real = await clone(false, wholeTables);

      // The same count of failed, the dry run's and the run's.
      expect([dry.summary.failedCount, real.summary.failedCount]).toEqual([3, 3]);
      expect(real.deps.insertRecords.mock.calls.map(([, object]) => object)).toEqual([
        'Contact',
        'Account',
      ]);
      expect(real.sent['AccountContactRelation'] ?? []).toEqual([]);
      for (const { summary, events } of [dry, real]) {
        expect(summary.failedCount).toBe(3);
        expect(relationErrors(summary)).toEqual([
          expect.objectContaining({
            stage: 'scope',
            failedCount: 3,
            attemptedCount: 0,
            samples: [{ recordSummary: 'ContactId → Contact (3 records)', messages: AFTER_THEM }],
          }),
        ]);
        expect(lineOf(events)).toBe(
          'Held back AccountContactRelation, nothing written, 3 failed: every record is a ' +
            'relation of a contact without an account in the target, which refuses it. ' +
            'Objects that cannot be written without it will be skipped.',
        );
      }
      // The same rows, with the same words: no refusal of the target's among the run's.
      expect(relationErrors(real.summary)).toEqual(relationErrors(dry.summary));
      expect(lineOf(real.events)).toBe(lineOf(dry.events));
      expect(privateGap(dry.summary)).toMatchObject({ severity: 'blocking', rows: 3 });
      expect(privateGap(dry.summary)).not.toHaveProperty('detail');
      // The contacts still get their account, once every object is written.
      expect(real.target['Contact'].map((contact) => typeof contact['AccountId'])).toEqual([
        'string',
        'string',
      ]);
    },
  );

  it('writes them as its dry run says in a clone of the accounts the words name, from their records', async () => {
    // The way the words give: read whole before it writes, the clone gives
    // each contact its account once the account is written, before the
    // relations, which go.
    const fromRecords: ExecuteOptions = {
      roots: { objectApiName: 'Account', ids: [FIRST, SECOND, THIRD], cap: 10 },
    };
    const dry = await clone(true, fromRecords);
    const real = await clone(false, fromRecords);

    for (const { summary } of [dry, real]) {
      expect(summary.failedCount).toBe(0);
      expect(relationErrors(summary)).toEqual([]);
    }
    expect(privateGap(dry.summary)).toBeUndefined();
    expect(real.sent['Contact update']).toHaveLength(2);
    expect(real.target['AccountContactRelation']).toHaveLength(3);
    expect(lineOf(real.events)).toBe(
      'Completed AccountContactRelation: 1 succeeded, 2 written by the platform with their ' +
        'contact, 0 failed',
    );
  });

  describe('of a run taken up', () => {
    /**
     * Two accounts, the clone holding the first by a filter: the second's
     * contact goes in without its account, and its relation to the first is
     * one the target refuses.
     */
    const TAKEN_UP: ForgeGraph = {
      ...CYCLE,
      nodes: [node('Account', 0), node('Contact', 1), node('AccountContactRelation', 2)],
      edges: CYCLE.edges.filter((edge) => edge.relationshipName !== 'Primary_Accounts__r'),
    };
    const tables = (): Record<string, FakeRow[]> => ({
      Account: [
        { Id: FIRST, Name: 'First', [PRIMARY]: null },
        { Id: SECOND, Name: 'Second', [PRIMARY]: null },
      ],
      Contact: [
        { Id: KEY, LastName: 'Key', AccountId: FIRST },
        { Id: OTHER, LastName: 'Other', AccountId: SECOND },
      ],
      AccountContactRelation: [
        { Id: id('07k', 1), AccountId: FIRST, ContactId: KEY, IsDirect: true },
        { Id: id('07k', 2), AccountId: FIRST, ContactId: OTHER, IsDirect: false },
      ],
    });
    const OF_THE_FIRST: ExecuteOptions = { objectSoqlFilters: { Account: "Name = 'First'" } };

    it('holds back the relation of a contact an earlier part sent without its account, as one part would, read again from the journal', async () => {
      const whole = await (async () => {
        const orgs = cycleOrgs(tables());
        const events: ForgeProgressEvent[] = [];
        const summary = await new ForgeExecutor(orgs.deps).execute(
          TAKEN_UP,
          'src',
          'tgt',
          (event) => events.push(event),
          { ...OF_THE_FIRST, stream: { store: ForgeRunStore.open(memoryRunFile()) } },
        );
        return { summary, events };
      })();

      // The first part: killed once its contacts are in, as it waits for the
      // read of the relations, which never answers.
      const disk = memoryRunFile();
      const target = { Account: [], Contact: [], AccountContactRelation: [] };
      let waiting: () => void = () => {};
      const killed = new Promise<void>((resolve) => (waiting = resolve));
      const first = cycleOrgs(tables(), target, {
        hangsOn: (soql) => {
          const hangs = soql.includes('FROM AccountContactRelation');
          if (hangs) waiting();
          return hangs;
        },
      });
      void new ForgeExecutor(first.deps).execute(TAKEN_UP, 'src', 'tgt', () => {}, {
        ...OF_THE_FIRST,
        stream: { store: ForgeRunStore.open(disk) },
      });
      await killed;
      // What the part owed the contact sent without its account is on the disk.
      await vi.waitFor(() => expect(disk.text()).toContain(`"${OTHER}","AccountId","${SECOND}"`));
      expect(target.Contact).toHaveLength(2);

      // Taken up by a new process, on what the disk holds.
      const second = cycleOrgs(tables(), target, { givenBefore: 50 });
      const events: ForgeProgressEvent[] = [];
      const resumed = await new ForgeExecutor(second.deps).execute(
        TAKEN_UP,
        'src',
        'tgt',
        (event) => events.push(event),
        { ...OF_THE_FIRST, stream: { store: ForgeRunStore.open(memoryRunFile(disk.text())) } },
      );

      expect(second.sent['Contact'] ?? []).toEqual([]);
      // The relation of the other contact is held back, never sent for the target to refuse.
      expect(second.sent['AccountContactRelation'] ?? []).toEqual([]);
      expect(relationErrors(resumed)).toEqual(relationErrors(whole.summary));
      expect(relationErrors(resumed)).toEqual([
        expect.objectContaining({
          stage: 'scope',
          failedCount: 1,
          samples: [
            {
              recordSummary: 'ContactId → Contact (1 record)',
              messages: [`Not written: ${outsideTheCloneReason(new Set([SECOND]))}`],
            },
          ],
        }),
      ]);
      expect(lineOf(events)).toBe(lineOf(whole.events));
    });

    it('fails the page whose read of the journal fails, and holds back the relation on the next, never sending it', async () => {
      // Taken for read, the memory a failed read left empty let the next page
      // send the relation of the other contact, which the target refused.
      const disk = memoryRunFile();
      const target = { Account: [], Contact: [], AccountContactRelation: [] };
      let waiting: () => void = () => {};
      const killed = new Promise<void>((resolve) => (waiting = resolve));
      const first = cycleOrgs(tables(), target, {
        hangsOn: (soql) => {
          const hangs = soql.includes('FROM AccountContactRelation');
          if (hangs) waiting();
          return hangs;
        },
      });
      void new ForgeExecutor(first.deps).execute(TAKEN_UP, 'src', 'tgt', () => {}, {
        ...OF_THE_FIRST,
        stream: { store: ForgeRunStore.open(disk) },
      });
      await killed;
      await vi.waitFor(() => expect(disk.text()).toContain(`"${OTHER}","AccountId","${SECOND}"`));

      const store = ForgeRunStore.open(memoryRunFile(disk.text()));
      vi.spyOn(store, 'owedPages').mockImplementationOnce(() => {
        throw new Error('EIO: i/o error, read');
      });
      const second = cycleOrgs(tables(), target, { givenBefore: 50 });
      const resumed = await new ForgeExecutor(second.deps).execute(
        TAKEN_UP,
        'src',
        'tgt',
        () => {},
        { ...OF_THE_FIRST, stream: { pageSize: 1, store } },
      );

      // The first page failed on the read; the relation of the second page is held back.
      expect(second.sent['AccountContactRelation'] ?? []).toEqual([]);
      const messages = relationErrors(resumed).flatMap((error) =>
        error.samples.flatMap((sample) => sample.messages),
      );
      expect(messages).toContain(`Not written: ${outsideTheCloneReason(new Set([SECOND]))}`);
      expect(messages.join(' ')).toContain('EIO: i/o error, read');
      expect(messages.join(' ')).not.toContain('private contact with an account. [ContactId]');
    });
  });
});

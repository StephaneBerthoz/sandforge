import { describe, it, expect, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import { forgeGapId } from '@sandforge/shared';
import { ForgeExecutor } from './ForgeExecutor.js';
import {
  afterTheRelationsReason,
  neverGivenReason,
  outsideTheCloneReason,
} from './privateContacts.js';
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

/** An object whose one lookup is at Account, which the order of the cycle must not pass over. */
const FOO = 'Foo__c';

const FIELDS: Record<string, FieldInfo[]> = {
  [FOO]: [
    field('Id'),
    field('Name', { type: 'string', length: 80 }),
    field('Account__c', { isReference: true, referenceTo: ['Account'], nillable: true }),
  ],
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
    /** The describes of both orgs, when not `FIELDS`. */
    fields?: Record<string, FieldInfo[]>;
    /** The target's own describes, which its inserts are held to: a field it requires, left empty, refuses the row. */
    targetFields?: Record<string, FieldInfo[]>;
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
    describeFields: vi.fn(
      async (org: string, object: string) =>
        (org === 'tgt' ? options.targetFields : undefined)?.[object] ??
        (options.fields ?? FIELDS)[object] ?? [field('Id')],
    ),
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
          const wanted = (options.targetFields?.[object] ?? [])
            .filter((f) => f.createable && f.nillable === false && !row[f.name])
            .map((f) => f.name);
          if (wanted.length > 0) {
            return refused(
              'REQUIRED_FIELD_MISSING',
              `Required fields are missing: [${wanted.join(', ')}]`,
            );
          }
          if (object === 'Order' && !row['AccountId'] && !row['ContractId']) {
            return refused('REQUIRED_FIELD_MISSING', 'Select an account.');
          }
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
async function clone(
  dryRun: boolean,
  more: ExecuteOptions = {},
  orgsOf: () => ReturnType<typeof cycleOrgs> = () => cycleOrgs(source()),
) {
  const orgs = orgsOf();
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
const linesOf = (events: readonly ForgeProgressEvent[]) =>
  events
    .filter((event) => event.objectName === 'AccountContactRelation' && event.status === 'done')
    .map((event) => event.message);
const lineOf = (events: readonly ForgeProgressEvent[]) =>
  events.filter((event) => event.objectName === 'AccountContactRelation').at(-1)?.message;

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

/** The cycle with prices in the graph: a run that carries them orders its nodes by their fields. */
const WITH_PRICES: ForgeGraph = {
  ...CYCLE,
  nodes: [...CYCLE.nodes, node('PricebookEntry', 2)],
};

/**
 * The account's lookup at its contact made one it may not leave empty: the
 * account cannot go before the contacts, and every account names one.
 */
const REQUIRED_PRIMARY: Record<string, FieldInfo[]> = {
  ...FIELDS,
  Account: FIELDS['Account'].map((f) => (f.name === PRIMARY ? { ...f, nillable: false } : f)),
};
const allNamingOne = (): Record<string, FakeRow[]> => {
  const tables = source();
  tables['Account'] = [
    { Id: FIRST, Name: 'First', [PRIMARY]: KEY },
    { Id: SECOND, Name: 'Second', [PRIMARY]: OTHER },
    { Id: THIRD, Name: 'Third', [PRIMARY]: KEY },
  ];
  return tables;
};
const accountsAfter = () => cycleOrgs(allNamingOne(), undefined, { fields: REQUIRED_PRIMARY });

const message = 'An account is given with its contact.';
/** Those orgs, a rule of the target refusing the update that gives a contact its account. */
const ruled = () => {
  const orgs = accountsAfter();
  const { updateRecords } = orgs.deps;
  const deps = {
    ...orgs.deps,
    secondPassRules: async (_org: string, object: string) => ({
      rules:
        object === 'Contact'
          ? [{ name: 'With_Its_Account', message, formula: 'ISCHANGED(AccountId)' }]
          : [],
    }),
    updateRecords: vi.fn(async (org: string, object: string, rows: Record<string, unknown>[]) => {
      if (object !== 'Contact') return updateRecords(org, object, rows);
      return rows.map((row) => ({
        id: String(row['Id']),
        success: false,
        errors: [`FIELD_CUSTOM_VALIDATION_EXCEPTION: ${message}`],
      }));
    }),
  };
  return { ...orgs, deps };
};

describe('ForgeExecutor, the relations of a contact in a cycle with its account', () => {
  it.each(WHOLE_TABLES)(
    'writes, as its dry run says, the relations of a clone of whole tables %s named from Contact: the accounts first, each contact with its account',
    async (_, wholeTables) => {
      // A clone of whole tables writes each object as it reads it, the
      // contacts first in the graph's order, and gives a contact the account
      // it went without once every object is written. Its dry run said "3
      // would be inserted, 0 failed"; its run had every relation refused,
      // "INVALID_CROSS_REFERENCE_KEY: You can't associate a private contact
      // with an account". Run for real, the accounts first, the same rows
      // went in: "2 written by the platform with their contact".
      const dry = await clone(true, wholeTables);
      const real = await clone(false, wholeTables);

      expect(real.deps.insertRecords.mock.calls.map(([, object]) => object)).toEqual([
        'Account',
        'Contact',
        'AccountContactRelation',
      ]);
      expect([dry.summary.failedCount, real.summary.failedCount]).toEqual([0, 0]);
      // The same counts, the dry run's in its own tense: the platform writes
      // the direct relations with their contact, the run links them.
      expect(lineOf(dry.events)).toBe(
        'Simulated AccountContactRelation: 1 would be inserted, 2 would be written by the ' +
          'platform with their contact, 0 failed',
      );
      expect(dry.summary.wouldInsertCount).toBe(real.summary.successCount);
      expect(dry.summary.linkedCount).toBe(real.summary.linkedCount);
      expect(relationErrors(dry.summary)).toEqual([]);
      expect(relationErrors(real.summary)).toEqual([]);
      expect(privateGap(dry.summary)).toBeUndefined();
      // Each contact went in with its account; the account's lookup at its
      // contact is the one the second pass filled in.
      expect(real.sent['Contact']?.every((row) => typeof row['AccountId'] === 'string')).toBe(true);
      expect(real.sent['Contact update'] ?? []).toEqual([]);
      expect(real.sent['Account update']).toHaveLength(1);
      expect(real.sent['AccountContactRelation']).toHaveLength(1);
      expect(real.target['AccountContactRelation']).toHaveLength(3);
      expect(lineOf(real.events)).toBe(
        'Completed AccountContactRelation: 1 succeeded, 2 written by the platform with their ' +
          'contact, 0 failed',
      );
    },
  );

  it.each(WHOLE_TABLES)(
    'holds back alike, where the account cannot go first, in a clone of whole tables %s, only the relation of a contact to another account, and links the direct ones once the platform made them',
    async (_, wholeTables) => {
      // The account may not go without its contact: the contacts go first,
      // without their account, which the run gives them once every object is
      // written. The platform writes the direct relation as it takes the
      // account, and the run links it then; the other relation goes nowhere.
      const dry = await clone(true, wholeTables, accountsAfter);
      const real = await clone(false, wholeTables, accountsAfter);

      expect(real.deps.insertRecords.mock.calls.map(([, object]) => object)).toEqual([
        'Contact',
        'Account',
      ]);
      expect([dry.summary.failedCount, real.summary.failedCount]).toEqual([1, 1]);
      for (const { summary, events } of [dry, real]) {
        expect(relationErrors(summary)).toEqual([
          expect.objectContaining({
            stage: 'scope',
            failedCount: 1,
            attemptedCount: 0,
            samples: [
              {
                recordSummary: 'ContactId → Contact (1 record)',
                messages: [`Not written: ${afterTheRelationsReason(new Set([FIRST, THIRD]))}`],
              },
            ],
          }),
        ]);
        expect(linesOf(events)[0]).toContain(
          ", 2 direct relations left out: the platform writes them itself, from the contact's " +
            'AccountId, which the second pass fills in once every object is written',
        );
        expect(linesOf(events).at(-1)).toMatch(
          /2 (would be )?written by the platform with their contact, 0 failed$/,
        );
      }
      expect(relationErrors(real.summary)).toEqual(relationErrors(dry.summary));
      expect(lineOf(real.events)?.replace(/^\w+/, '')).toBe(
        lineOf(dry.events)
          ?.replace(/^\w+/, '')
          .replace('would be inserted', 'succeeded')
          .replace('would be written', 'written'),
      );
      expect(privateGap(dry.summary)).toMatchObject({ severity: 'blocking', rows: 1 });
      expect(real.sent['AccountContactRelation'] ?? []).toEqual([]);
      // The second pass gave each contact its account, and the platform its direct relation.
      expect(real.sent['Contact update']).toHaveLength(2);
      expect(real.target['AccountContactRelation'].map((relation) => relation['IsDirect'])).toEqual(
        [true, true],
      );
      expect(afterTheRelationsReason(new Set([FIRST]))).toContain(
        'delete what this run wrote, if it ran, then clone from their records the accounts of ' +
          'the relations and of their contacts, 2,000 at most a run',
      );
    },
  );

  it('writes them, as its dry run says, in a clone from the records of the accounts the words name', async () => {
    // The way the words give: read whole before it writes, the clone gives
    // each contact its account once the account is written, before the
    // relations, which go.
    const fromRecords: ExecuteOptions = {
      roots: { objectApiName: 'Account', ids: [FIRST, THIRD], cap: 10 },
    };
    const dry = await clone(true, fromRecords, accountsAfter);
    const real = await clone(false, fromRecords, accountsAfter);

    for (const { summary } of [dry, real]) {
      expect(summary.failedCount).toBe(0);
      expect(relationErrors(summary)).toEqual([]);
    }
    expect(privateGap(dry.summary)).toBeUndefined();
    expect(real.sent['AccountContactRelation']).toEqual([
      expect.objectContaining({ ContactId: expect.any(String) }),
    ]);
    expect(lineOf(real.events)).toBe(
      'Completed AccountContactRelation: 1 succeeded, 1 written by the platform with their ' +
        'contact, 0 failed',
    );
  });

  it('holds back alike, in a clone from records, the relation of a contact whose account the target refuses to the update that gives it', async () => {
    // Its dry run held the relation back, with why; its run sent it, for the
    // target to refuse as one of a private contact.
    const fromRecords: ExecuteOptions = {
      roots: { objectApiName: 'Account', ids: [FIRST, THIRD], cap: 10 },
    };
    const dry = await clone(true, fromRecords, ruled);
    const real = await clone(false, fromRecords, ruled);

    expect(real.sent['AccountContactRelation'] ?? []).toEqual([]);
    expect(real.summary.failedCount).toBe(dry.summary.failedCount);
    const [ofTheRun, ofItsDryRun] = [real, dry].map(({ summary }) => relationErrors(summary));
    expect(ofTheRun).toEqual([
      expect.objectContaining({
        stage: 'scope',
        failedCount: ofItsDryRun?.[0]?.failedCount,
        samples: [
          expect.objectContaining({
            messages: [`Not written: ${neverGivenReason(new Set([FIRST]), 'refusedByTheOrg')}`],
          }),
        ],
      }),
    ]);
    expect(ofItsDryRun?.[0]?.samples?.[0]?.messages).toEqual([
      `Not written: ${neverGivenReason(new Set([FIRST]), 'refused')}`,
    ]);
  });

  it.each<[string, ExecuteOptions, ExecuteOptions]>([
    ['read whole', {}, {}],
    ['read page by page', { stream: {} }, { stream: {} }],
    [
      'kept in a journal',
      { stream: { store: ForgeRunStore.open(memoryRunFile()) } },
      { stream: {} },
    ],
  ])(
    'holds back alike, in a clone of whole tables %s, the direct relations of a contact whose account the target refuses to the update that gives it',
    async (_, asRun, asItsDryRun) => {
      // Left to the platform until then, and read again once the second pass
      // is through: the platform made none, and the target refuses each.
      const real = await clone(false, asRun, ruled);
      const dry = await clone(true, asItsDryRun, ruled);

      expect(real.sent['AccountContactRelation'] ?? []).toEqual([]);
      expect(real.summary.failedCount).toBe(dry.summary.failedCount);
      for (const [{ summary }, how] of [
        [real, 'refusedByTheOrg'],
        [dry, 'refused'],
      ] as const) {
        expect(relationErrors(summary).at(-1)).toMatchObject({
          stage: 'scope',
          failedCount: 2,
          samples: [
            { messages: [`Not written: ${neverGivenReason(new Set([FIRST, SECOND]), how)}`] },
          ],
        });
      }
    },
  );

  it('writes the accounts first in a clone of whole tables that carries prices, which orders its nodes by their fields', async () => {
    // The order of a run with prices in its graph is settled from the fields
    // of every node, a branch of its own.
    const withPrices = async (dryRun: boolean) => {
      const orgs = cycleOrgs(source());
      const events: ForgeProgressEvent[] = [];
      const summary = await new ForgeExecutor(orgs.deps).execute(
        WITH_PRICES,
        'src',
        'tgt',
        (event) => events.push(event),
        { dryRun },
      );
      return { ...orgs, summary, events };
    };
    const dry = await withPrices(true);
    const real = await withPrices(false);

    expect(real.deps.insertRecords.mock.calls.map(([, object]) => object)).toEqual([
      'Account',
      'Contact',
      'AccountContactRelation',
    ]);
    expect([dry.summary.failedCount, real.summary.failedCount]).toEqual([0, 0]);
    expect(lineOf(real.events)).toBe(
      'Completed AccountContactRelation: 1 succeeded, 2 written by the platform with their ' +
        'contact, 0 failed',
    );
  });

  it.each(WHOLE_TABLES)(
    'writes an object whose one parent is the account with its account, named between Contact and Account, in a clone of whole tables %s',
    async (_, wholeTables) => {
      // Contact, counted among the account's parents though it goes after it,
      // kept the account level with Foo__c, which the graph's order then
      // wrote first, without its account.
      const graph: ForgeGraph = {
        ...CYCLE,
        nodes: [
          node('Contact', 0),
          node(FOO, 0),
          node('Account', 0),
          node('AccountContactRelation', 1),
        ],
        edges: [
          ...CYCLE.edges,
          {
            sourceObject: 'Account',
            targetObject: FOO,
            relationshipName: 'Foos__r',
            type: 'lookup',
          },
        ],
      };
      const tables = source();
      tables[FOO] = [
        { Id: id('a00', 1), Name: 'F1', Account__c: FIRST },
        { Id: id('a00', 2), Name: 'F2', Account__c: SECOND },
      ];
      const orgs = cycleOrgs(tables, {
        Account: [],
        Contact: [],
        AccountContactRelation: [],
        [FOO]: [],
      });
      await new ForgeExecutor(orgs.deps).execute(graph, 'src', 'tgt', () => {}, wholeTables);

      expect(orgs.sent[FOO]?.map((row) => typeof row['Account__c'])).toEqual(['string', 'string']);
      expect(orgs.sent[`${FOO} update`] ?? []).toEqual([]);
    },
  );

  it.each<[string, ExecuteOptions]>([
    ['left out of the run', { fieldExclusions: { Contact: ['AccountId'] } }],
    ['written under another name', { fieldMappings: { Contact: { AccountId: 'Firm__c' } } }],
  ])(
    'holds back alike, never leaving to the platform, the relations of contacts whose AccountId is %s, which the run never gives them',
    async (_, more) => {
      // Taken for given, the relations were left to the platform and said "to
      // be written" of contacts that never got their account; on master the
      // target refused them, "private contact".
      const dry = await clone(true, more);
      const real = await clone(false, more);

      expect(real.sent['Contact']?.some((row) => typeof row['AccountId'] === 'string')).toBe(false);
      expect(real.sent['Contact update'] ?? []).toEqual([]);
      expect(real.sent['AccountContactRelation'] ?? []).toEqual([]);
      for (const { summary, events } of [dry, real]) {
        expect(summary.failedCount).toBe(3);
        expect(relationErrors(summary)).toEqual([
          expect.objectContaining({
            stage: 'scope',
            failedCount: 3,
            samples: [
              {
                recordSummary: 'ContactId → Contact (3 records)',
                messages: [`Not written: ${neverGivenReason(new Set([FIRST, SECOND]))}`],
              },
            ],
          }),
        ]);
        expect(lineOf(events)).toBe(
          'Held back AccountContactRelation, nothing written, 3 failed: every record is a ' +
            'relation of a contact without an account in the target, which refuses it. Objects ' +
            'that cannot be written without it will be skipped.',
        );
      }
    },
  );

  it('names the right to give, not the run, where the target lets nobody it writes as set AccountId', async () => {
    // Told to let the run write AccountId, which it was asked to write
    // already, a user had nothing left to change in it.
    const closed = {
      ...FIELDS,
      Contact: FIELDS['Contact'].map((read) =>
        read.name === 'AccountId' ? { ...read, createable: false, updateable: false } : read,
      ),
    };
    const { summary, sent } = await clone(false, {}, () =>
      cycleOrgs(source(), undefined, { fields: closed }),
    );

    expect(sent['AccountContactRelation'] ?? []).toEqual([]);
    expect(relationErrors(summary)[0]?.samples?.[0]?.messages).toEqual([
      `Not written: ${neverGivenReason(new Set([FIRST, SECOND]), 'notSettable')}`,
    ]);
  });

  it.each([
    ['with the direct relations left to the platform', true],
    ['with none left to it', false],
  ])(
    'ends an object read page by page whose every row is held back as a failure, skipping what cannot go without it, %s',
    async (_, direct) => {
      // Once a direct relation was left to the platform, an object read after
      // it whose every row wanted a parent ended "0 succeeded, 2 failed", and
      // its children were read and sent without it.
      const fields: Record<string, FieldInfo[]> = {
        ...REQUIRED_PRIMARY,
        Foo__c: [
          field('Id'),
          field('Name', { type: 'string', length: 80 }),
          field('Account__c', { isReference: true, referenceTo: ['Account'], nillable: true }),
          field('Out__c', { isReference: true, referenceTo: ['Out__c'], nillable: false }),
        ],
        Bar__c: [
          field('Id'),
          field('Name', { type: 'string', length: 80 }),
          field('Foo__c', { isReference: true, referenceTo: ['Foo__c'], nillable: false }),
        ],
      };
      const graph: ForgeGraph = {
        ...CYCLE,
        nodes: [...CYCLE.nodes, node('Foo__c', 3), node('Bar__c', 4)],
        edges: [
          ...CYCLE.edges,
          {
            sourceObject: 'Account',
            targetObject: 'Foo__c',
            relationshipName: 'Foos__r',
            type: 'lookup',
          },
          {
            sourceObject: 'Foo__c',
            targetObject: 'Bar__c',
            relationshipName: 'Bars__r',
            type: 'lookup',
            required: true,
          },
        ],
      };
      const tables = allNamingOne();
      if (!direct) {
        tables['AccountContactRelation'] = tables['AccountContactRelation'].filter(
          (row) => row['IsDirect'] !== true,
        );
      }
      // Every Foo names, in a lookup it may not leave empty, a record of an
      // object outside the run, which the target holds none of.
      tables['Foo__c'] = [
        { Id: id('a00', 1), Name: 'F1', Account__c: FIRST, Out__c: id('a02', 1) },
        { Id: id('a00', 2), Name: 'F2', Account__c: SECOND, Out__c: id('a02', 2) },
      ];
      tables['Bar__c'] = [{ Id: id('a01', 1), Name: 'B1', Foo__c: id('a00', 1) }];
      const orgs = cycleOrgs(
        tables,
        { Account: [], Contact: [], AccountContactRelation: [], Foo__c: [], Bar__c: [] },
        { fields },
      );
      const events: ForgeProgressEvent[] = [];
      await new ForgeExecutor(orgs.deps).execute(
        graph,
        'src',
        'tgt',
        (event) => events.push(event),
        { stream: {} },
      );

      const of = (object: string) => events.filter((event) => event.objectName === object);
      expect(of('Foo__c').at(-1)).toMatchObject({
        status: 'error',
        message: expect.stringMatching(/^Held back Foo__c, nothing written, 2 failed: /),
      });
      expect(of('Bar__c').at(-1)?.message).toMatch(/^Skipped Bar__c/);
      expect(orgs.sent['Bar__c'] ?? []).toEqual([]);
      expect(
        orgs.deps.queryRecords.mock.calls.some(
          ([org, soql]) => org === 'src' && / FROM Bar__c/.test(soql),
        ),
      ).toBe(false);
    },
  );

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

    it('holds back the relations of contacts an earlier part sent without an AccountId left out of the run, whose journal owes them nothing', async () => {
      // Nothing owed, nothing was known of them: the part taken up sent their
      // relations, and the target refused each, "private contact".
      const left: ExecuteOptions = { fieldExclusions: { Contact: ['AccountId'] } };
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
        ...left,
        stream: { store: ForgeRunStore.open(disk) },
      });
      await killed;
      await vi.waitFor(() => expect(disk.text()).toContain(OTHER));
      expect(target.Contact).toHaveLength(2);

      const second = cycleOrgs(tables(), target, { givenBefore: 50 });
      const resumed = await new ForgeExecutor(second.deps).execute(
        TAKEN_UP,
        'src',
        'tgt',
        () => {},
        { ...left, stream: { store: ForgeRunStore.open(memoryRunFile(disk.text())) } },
      );

      expect(second.sent['AccountContactRelation'] ?? []).toEqual([]);
      expect(relationErrors(resumed)).toEqual([
        expect.objectContaining({
          stage: 'scope',
          failedCount: 2,
          samples: [
            {
              recordSummary: 'ContactId → Contact (2 records)',
              // The direct relation names its contact's account; the other names
              // the contact, its own account being another one's.
              messages: [`Not written: ${neverGivenReason(new Set([FIRST, OTHER]))}`],
            },
          ],
        }),
      ]);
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

describe('ForgeExecutor, a lookup only the target requires, in a cycle', () => {
  const ORDER = id('801', 1);
  const optional = (name: string, parent: string): FieldInfo =>
    field(name, { isReference: true, referenceTo: [parent], nillable: true });
  /** The source's describes: every lookup of the cycle optional, as the account of an order is said to be. */
  const inTheSource: Record<string, FieldInfo[]> = {
    ...FIELDS,
    Order: [field('Id'), optional('AccountId', 'Account'), optional('ContractId', 'Contract')],
    OrderItem: [
      field('Id'),
      field('OrderId', { isReference: true, referenceTo: ['Order'], nillable: false }),
    ],
  };
  const requiring = (object: string, name: string): Record<string, FieldInfo[]> => ({
    ...inTheSource,
    [object]: inTheSource[object].map((f) => (f.name === name ? { ...f, nillable: false } : f)),
  });
  /** The account may not go without its contact, in the target alone. */
  const inTheTarget = requiring('Account', PRIMARY);
  const graph: ForgeGraph = {
    ...CYCLE,
    nodes: [
      node('Account', 0),
      node('Contact', 1),
      node('AccountContactRelation', 2),
      node('Order', 1),
      node('OrderItem', 2),
    ],
    edges: [
      ...CYCLE.edges,
      {
        sourceObject: 'Account',
        targetObject: 'Order',
        relationshipName: 'Orders',
        type: 'lookup',
      },
      {
        sourceObject: 'Order',
        targetObject: 'OrderItem',
        relationshipName: 'OrderItems',
        type: 'lookup',
        required: true,
      },
    ],
  };
  const tables = (): Record<string, FakeRow[]> => ({
    ...allNamingOne(),
    Order: [{ Id: ORDER, AccountId: FIRST, ContractId: null }],
    OrderItem: [{ Id: id('802', 1), OrderId: ORDER }],
  });
  const FROM_RECORDS: ExecuteOptions = {
    roots: { objectApiName: 'Account', ids: [FIRST, SECOND, THIRD], cap: 10 },
  };
  const cloned = async (
    dryRun: boolean,
    more: ExecuteOptions,
    targetFields: Record<string, FieldInfo[]> = inTheTarget,
    rows = tables(),
    of: ForgeGraph = graph,
  ) => {
    const orgs = cycleOrgs(
      rows,
      { Account: [], Contact: [], AccountContactRelation: [], Order: [], OrderItem: [] },
      { fields: inTheSource, targetFields },
    );
    const summary = await new ForgeExecutor(orgs.deps).execute(of, 'src', 'tgt', () => {}, {
      dryRun,
      ...more,
    });
    return { ...orgs, summary };
  };
  const written = ({ deps }: { deps: ReturnType<typeof cycleOrgs>['deps'] }) =>
    deps.insertRecords.mock.calls.map(([, object]) => object);

  it('writes the contacts first in a clone from records, then the account with its contact, then each contact its account', async () => {
    const dry = await cloned(true, FROM_RECORDS);
    const real = await cloned(false, FROM_RECORDS);

    expect(written(real).slice(0, 2)).toEqual(['Contact', 'Account']);
    expect(written(real).indexOf('Order')).toBeGreaterThan(1);
    expect(real.sent['Account']?.every((row) => typeof row[PRIMARY] === 'string')).toBe(true);
    expect(real.target['Contact']?.every((row) => typeof row['AccountId'] === 'string')).toBe(true);
    expect([dry.summary.failedCount, real.summary.failedCount]).toEqual([0, 0]);
    expect([dry.summary.errors, real.summary.errors]).toEqual([[], []]);
    expect(dry.summary.wouldInsertCount).toBe(real.summary.successCount);
    for (const object of ['Account', 'Contact', 'AccountContactRelation', 'Order', 'OrderItem']) {
      expect(real.target[object]).toHaveLength(tables()[object].length);
    }
    expect(dry.summary.gaps ?? []).toEqual([]);
  });

  it.each(WHOLE_TABLES)(
    'writes the contacts first in a clone of whole tables %s, where the relations would have the accounts first',
    async (_, wholeTables) => {
      const real = await cloned(false, wholeTables);

      expect(written(real).slice(0, 2)).toEqual(['Contact', 'Account']);
      expect(real.target['Account']).toHaveLength(3);
      expect(real.target['Order']).toHaveLength(1);
      expect(real.target['Contact']?.every((row) => typeof row['AccountId'] === 'string')).toBe(
        true,
      );
    },
  );

  it('writes them so in a clone of whole tables that carries prices', async () => {
    const priced = { ...graph, nodes: [...graph.nodes, node('PricebookEntry', 2)] };
    const real = await cloned(false, {}, inTheTarget, tables(), priced);

    expect(written(real).slice(0, 2)).toEqual(['Contact', 'Account']);
    expect(real.target['Account']).toHaveLength(3);
  });

  it('says a lookup a field map renames required under the name the run writes it', async () => {
    const renamed: Record<string, FieldInfo[]> = {
      ...inTheSource,
      Account: [
        ...inTheSource['Account'].filter((f) => f.name !== PRIMARY),
        field('Main_Contact__c', {
          isReference: true,
          referenceTo: ['Contact'],
          nillable: false,
        }),
      ],
    };
    const real = await cloned(
      false,
      { ...FROM_RECORDS, fieldMappings: { Account: { [PRIMARY]: 'Main_Contact__c' } } },
      renamed,
    );

    expect(written(real).slice(0, 2)).toEqual(['Contact', 'Account']);
    expect(real.target['Account']).toHaveLength(3);
  });

  it('finds, in its dry run, the lookup no order fills in, where the target requires both ways, and a value given settles it', async () => {
    const both = {
      ...inTheTarget,
      Contact: requiring('Contact', 'AccountId')['Contact'],
    };
    const dry = await cloned(true, FROM_RECORDS, both);

    expect(dry.summary.gaps).toContainEqual(
      expect.objectContaining({
        id: forgeGapId('required_field_missing', 'Account', PRIMARY),
        severity: 'blocking',
        rows: 3,
      }),
    );
    // The value is a record of the target; the second pass then gives each
    // account the contact it had.
    const given = await cloned(
      false,
      {
        ...FROM_RECORDS,
        decisions: {
          defaultValues: [{ object: 'Account', field: PRIMARY, value: id('003', 900) }],
        },
      },
      both,
    );
    expect(given.summary.failedCount).toBe(0);
    expect(given.target['Account']).toHaveLength(3);
    expect(given.target['Contact']).toHaveLength(2);
  });

  it('counts refused, in its dry run as in the run, the orders of an account the target refuses, and their items', async () => {
    // The first account names no contact: the target takes no order without
    // an account, though its describe calls the field optional.
    const rows = tables();
    rows['Account'] = rows['Account'].map((row) =>
      row['Id'] === FIRST ? { ...row, [PRIMARY]: null } : row,
    );
    const dry = await cloned(true, FROM_RECORDS, inTheTarget, rows);
    const real = await cloned(false, FROM_RECORDS, inTheTarget, rows);

    const failed = (summary: ExecutionSummary, object: string): number =>
      summary.errors
        .filter((error) => error.objectApiName === object)
        .reduce((sum, error) => sum + error.failedCount, 0);
    for (const object of ['Account', 'Order', 'OrderItem', 'AccountContactRelation']) {
      expect([object, failed(dry.summary, object)]).toEqual([object, failed(real.summary, object)]);
    }
    expect([failed(real.summary, 'Order'), failed(real.summary, 'OrderItem')]).toEqual([1, 1]);
    expect(dry.summary.wouldInsertCount).toBe(real.summary.successCount);
    expect(dry.summary.gaps).toContainEqual(
      expect.objectContaining({
        id: forgeGapId('required_field_missing', 'Order', 'AccountId'),
        severity: 'blocking',
        rows: 1,
      }),
    );
  });
});

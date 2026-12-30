import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import { runAnonymization } from './ForgeAnonymizer.js';
import { ForgeExecutor } from './ForgeExecutor.js';
import type {
  ExecuteOptions,
  FieldInfo,
  ForgeExecutorDeps,
  ForgeProgressEvent,
} from './ForgeExecutor.js';
import { ForgeRunStore, memoryRunFile } from './ForgeRunStore.js';
import { relationFilledOf, RelationsFilledRead, relationsGivenShortOf } from './journalRecords.js';
import { leftOutLines, writePlanOf } from './ForgeRunGate.js';
import { finishedRunStatus } from './runResult.js';
import { whatTheLineLeft } from './runRetried.js';
import { forgeDirectRelationsWords } from './stages/DirectRelations.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The relation the platform makes of a contact with its own account, in an
 * org with Contacts to Multiple Accounts: active and with no role, whatever
 * the source holds of the two. A clone links the source's relation to it and
 * gives it what it lacks.
 */

type Row = Record<string, unknown>;

const RELATION = 'AccountContactRelation';
const id = (prefix: string, org: 'S' | 'T', n: number): string =>
  `${prefix}${org}${String(n).padStart(11, '0')}AAA`;

const field = (name: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: name !== 'Id',
  updateable: name !== 'Id',
  isReference: false,
  nillable: true,
  type: 'string',
  ...more,
});
const lookup = (name: string, target: string, more: Partial<FieldInfo> = {}): FieldInfo =>
  field(name, { isReference: true, referenceTo: [target], type: 'reference', ...more });

const FIELDS: Record<string, FieldInfo[]> = {
  Account: [field('Id'), field('Name'), field('Ext__c', { externalId: true, unique: true })],
  Contact: [
    field('Id'),
    field('LastName'),
    field('Ext__c', { externalId: true, unique: true }),
    lookup('AccountId', 'Account'),
  ],
  [RELATION]: [
    field('Id'),
    lookup('AccountId', 'Account', { nillable: false }),
    lookup('ContactId', 'Contact', { nillable: false }),
    field('Roles', { type: 'multipicklist' }),
    field('IsActive', { type: 'boolean' }),
    field('Assistant_Email__c', { type: 'email', length: 80 }),
    field('IsDirect', { type: 'boolean', createable: false, updateable: false }),
  ],
};

function node(objectApiName: string, level: number): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 4,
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
    batchStrategy: 'rest',
  };
}

const edge = (sourceObject: string, targetObject: string, required: boolean) => ({
  sourceObject,
  targetObject,
  relationshipName: `${targetObject}s`,
  type: 'lookup' as const,
  required,
});
const GRAPH: ForgeGraph = {
  nodes: [node('Account', 0), node('Contact', 1), node(RELATION, 2)],
  edges: [
    edge('Account', 'Contact', false),
    edge('Account', RELATION, true),
    edge('Contact', RELATION, true),
  ],
  totalRecords: 11,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

const [ACME, GLOBEX] = [id('001', 'S', 1), id('001', 'S', 2)];
const [BUYER, LEFT, PLAIN, DECIDER] = [1, 2, 3, 4].map((n) => id('003', 'S', n));

/** Two accounts and four contacts; one more relation, of a contact with the account that is not its own. */
function source(): Record<string, Row[]> {
  const relation = (n: number, account: string, contact: string, more: Row): Row => ({
    Id: id('07k', 'S', n),
    AccountId: account,
    ContactId: contact,
    IsDirect: true,
    IsActive: true,
    Roles: null,
    Assistant_Email__c: null,
    ...more,
  });
  return {
    Account: [
      { Id: ACME, Name: 'Acme', Ext__c: 'acme' },
      { Id: GLOBEX, Name: 'Globex', Ext__c: 'globex' },
    ],
    Contact: [
      { Id: BUYER, LastName: 'Buyer', Ext__c: 'buyer', AccountId: ACME },
      { Id: LEFT, LastName: 'Left', Ext__c: 'left', AccountId: ACME },
      { Id: PLAIN, LastName: 'Plain', Ext__c: 'plain', AccountId: ACME },
      { Id: DECIDER, LastName: 'Decider', Ext__c: 'decider', AccountId: GLOBEX },
    ],
    [RELATION]: [
      relation(1, ACME, BUYER, { Roles: 'Economic Buyer' }),
      relation(2, ACME, LEFT, { IsActive: false }),
      relation(3, ACME, PLAIN, {}),
      relation(4, GLOBEX, DECIDER, { Roles: 'Decision Maker' }),
      relation(5, GLOBEX, BUYER, { IsDirect: false, Roles: 'Influencer' }),
    ],
  };
}

/** The user a run writes to the target as. */
const RUN_USER = id('005', 'T', 1);

/**
 * A source holding `source()`, and a target that keeps what it is sent from
 * one run to the next, dates what it takes, and makes the direct relation of
 * a contact it takes with its account.
 */
function twoOrgs(
  options: {
    source?: Record<string, Row[]>;
    /** The describes of both orgs, when not `FIELDS`. */
    fields?: Record<string, FieldInfo[]>;
    /** The currency of the user the run writes as, in an org that holds several. */
    currency?: string;
    /** The words the target refuses an update of a relation with, and the fields it names. */
    refuse?: (sent: Row) => { words: string; fields: string[]; code?: string } | undefined;
  } = {},
) {
  const tables = options.source ?? source();
  const target: Record<string, Row[]> = { Account: [], Contact: [], [RELATION]: [] };
  if (options.currency) {
    target['User'] = [{ Id: RUN_USER, DefaultCurrencyIsoCode: options.currency }];
  }
  const inserted: Record<string, Row[]> = {};
  const updated: Record<string, Row[]> = {};
  /** The object of each query sent, to either org. */
  const asked: string[] = [];
  const rules = { refuse: options.refuse };
  let next = 0;
  let seconds = 0;
  /** What the target says of a write it takes: each a second after the one before. */
  const written = (): Row => ({
    LastModifiedDate: `2026-01-05T09:${String(Math.floor(++seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}.000+0000`,
    LastModifiedById: RUN_USER,
  });
  const directOf = (contact: string, account: unknown): void => {
    if (typeof account !== 'string') return;
    const made = written();
    target[RELATION].push({
      Id: id('07k', 'T', ++next),
      AccountId: account,
      ContactId: contact,
      IsDirect: true,
      IsActive: true,
      Roles: null,
      Assistant_Email__c: null,
      // The currency of the user who writes, whatever the contact's.
      ...(options.currency ? { CurrencyIsoCode: options.currency } : {}),
      CreatedDate: made['LastModifiedDate'],
      ...made,
    });
  };
  const PREFIX: Record<string, string> = { Account: '001', Contact: '003', [RELATION]: '07k' };
  const insert = (object: string, row: Row): string => {
    const created = id(PREFIX[object] ?? 'a0X', 'T', ++next);
    (target[object] ??= []).push({
      ...row,
      Id: created,
      // Of a contact and its own account, the platform's alone is there.
      ...(object === RELATION ? { IsDirect: false } : {}),
    });
    if (object === 'Contact') directOf(created, row['AccountId']);
    return created;
  };
  /** What someone writes on a relation, by hand. */
  const edit = (relation: Row | undefined, by: string, values: Row): void => {
    Object.assign(relation ?? {}, values, written(), { LastModifiedById: by });
  };
  const deps: ForgeExecutorDeps = {
    describeFields: async (_org, object) => (options.fields ?? FIELDS)[object] ?? [field('Id')],
    queryRecords: async (org, soql) => {
      const statement = parseSoql(soql);
      asked.push(statement.object);
      const rows = (org === 'src' ? tables : target)[statement.object] ?? [];
      return selectFrom(rows, statement).map((row) => ({ ...row }));
    },
    insertRecords: async (_org, object, rows) =>
      rows.map((row) => {
        (inserted[object] ??= []).push(row);
        const twice =
          object === RELATION &&
          target[RELATION].some(
            (held) =>
              held['AccountId'] === row['AccountId'] && held['ContactId'] === row['ContactId'],
          );
        if (twice) {
          const words =
            'DUPLICATE_VALUE: This contact already has a relationship with this account.';
          return { id: '', success: false, errors: [words] };
        }
        return { id: insert(object, row), success: true, errors: [] };
      }),
    upsertRecords: async (_org, object, key, rows) =>
      rows.map((row) => {
        const held = target[object].find((record) => record[key] === row[key]);
        if (!held) return { id: insert(object, row), success: true, created: true, errors: [] };
        Object.assign(held, row);
        return { id: String(held['Id']), success: true, created: false, errors: [] };
      }),
    updateRecords: async (_org, object, rows) =>
      rows.map((row) => {
        (updated[object] ??= []).push(row);
        const refusal = object === RELATION ? rules.refuse?.(row) : undefined;
        if (refusal) {
          return {
            id: String(row['Id']),
            success: false,
            errors: [refusal.words],
            errorDetails: [
              {
                statusCode: refusal.code ?? 'CUSTOM',
                message: refusal.words,
                fields: refusal.fields,
              },
            ],
          };
        }
        const held = target[object].find((record) => record['Id'] === row['Id']);
        if (!held) return { id: String(row['Id']), success: false, errors: ['gone'] };
        const had = typeof held['AccountId'] === 'string';
        Object.assign(held, row, written());
        if (object === 'Contact' && !had) directOf(String(held['Id']), row['AccountId']);
        return { id: String(row['Id']), success: true, errors: [] };
      }),
    isObjectCreatable: async () => true,
    ...(options.currency ? { runningUser: async () => RUN_USER } : {}),
  };
  const clone = async (more: ExecuteOptions = {}, graph: ForgeGraph = GRAPH) => {
    const events: ForgeProgressEvent[] = [];
    const summary = await new ForgeExecutor(deps).execute(
      graph,
      'src',
      'tgt',
      (event) => events.push(event),
      more,
    );
    const line = events.filter((event) => event.objectName === RELATION).at(-1)?.message;
    return { summary, events, line };
  };
  /** The target's relation of a contact, by the last name of the contact. */
  const relationOf = (lastName: string, direct = true): Row | undefined => {
    const contact = target['Contact'].find((held) => held['LastName'] === lastName);
    return target[RELATION].find(
      (held) => held['ContactId'] === contact?.['Id'] && (held['IsDirect'] === true) === direct,
    );
  };
  return { deps, clone, target, inserted, updated, asked, relationOf, rules, edit };
}

/** The ways a clone goes: read whole, page by page, and from the records of its accounts. */
const WAYS: Array<[string, ExecuteOptions]> = [
  ['of whole tables, read whole', {}],
  ['of whole tables, read page by page', { stream: {} }],
  [
    'from the records of its accounts',
    { roots: { objectApiName: 'Account', ids: [ACME, GLOBEX], cap: 10 } },
  ],
];

describe('ForgeExecutor, the relation the platform makes of a contact with its own account', () => {
  it.each(WAYS)(
    'takes the role and the inactivity the source holds, in a clone %s',
    async (_, way) => {
      const orgs = twoOrgs();

      const { summary, line } = await orgs.clone(way);

      expect(orgs.relationOf('Buyer')).toMatchObject({ Roles: 'Economic Buyer', IsActive: true });
      expect(orgs.relationOf('Left')).toMatchObject({ Roles: null, IsActive: false });
      expect(orgs.relationOf('Plain')).toMatchObject({ Roles: null, IsActive: true });
      expect(orgs.relationOf('Decider')).toMatchObject({ Roles: 'Decision Maker' });
      // The relation with another account is the one the run writes, whole.
      expect(orgs.inserted[RELATION]).toHaveLength(1);
      expect(orgs.relationOf('Buyer', false)).toMatchObject({ Roles: 'Influencer' });
      expect(summary.directRelations).toEqual({ records: 4, given: 3 });
      expect(finishedRunStatus(summary)).toBe('success');
      expect(line).toBe(
        `Completed ${RELATION}: 1 succeeded, 4 written by the platform with their contact, ` +
          "0 failed, 3 of the relations linked given the source's fields they lacked",
      );
      expect(forgeDirectRelationsWords(summary.directRelations).join('\n')).toContain(
        '4 record(s) linked to the relation the platform makes of their contact with its ' +
          "account, not written; 3 given the source's fields they lacked.",
      );
    },
  );

  it.each(WAYS)('says so in the dry run, which writes nothing, of a clone %s', async (_, way) => {
    const orgs = twoOrgs();

    const { summary, line } = await orgs.clone({ ...way, dryRun: true });

    expect([orgs.inserted, orgs.updated]).toEqual([{}, {}]);
    expect(summary.directRelations).toEqual({
      records: 4,
      given: 0,
      wouldGive: { records: 3, fields: ['IsActive', 'Roles'] },
    });
    expect(line).toBe(
      `Simulated ${RELATION}: 1 would be inserted, 4 would be written by the platform with ` +
        "their contact, 0 failed, 3 of the relations linked would be given the source's fields " +
        'they lack (IsActive, Roles)',
    );
    expect(forgeDirectRelationsWords(summary.directRelations).join('\n')).toContain(
      "3 would be given the source's fields they lack (IsActive, Roles).",
    );
  });

  it.each(WAYS)(
    'counts in the dry run the relations the run gives a field, and no currency it finds there, in a clone %s',
    async (_, way) => {
      // The platform makes a relation in the currency of the user who writes
      // it: read on a real org, those of contacts in euros and in pounds were
      // all in the user's dollars.
      const currency = field('CurrencyIsoCode', { type: 'picklist', nillable: false });
      const fields = Object.fromEntries(
        Object.entries(FIELDS).map(([object, described]) => [object, [...described, currency]]),
      );
      const inUse = { [BUYER]: 'EUR', [LEFT]: 'USD', [PLAIN]: 'GBP', [DECIDER]: 'USD' };
      const tables = source();
      tables['Account'] = tables['Account'].map((row) => ({ ...row, CurrencyIsoCode: 'EUR' }));
      tables['Contact'] = tables['Contact'].map((row) => ({
        ...row,
        CurrencyIsoCode: inUse[String(row['Id'])],
      }));
      // Two of them hold what the platform makes: the plain one, and that of
      // the contact in pounds; one is in another currency, and nothing else.
      tables[RELATION] = tables[RELATION].map((row) => ({
        ...row,
        IsActive: true,
        Roles: row['ContactId'] === DECIDER ? 'Decision Maker' : null,
        CurrencyIsoCode: row['ContactId'] === LEFT ? 'EUR' : 'USD',
      }));
      const orgs = twoOrgs({ source: tables, fields, currency: 'USD' });

      const dry = await orgs.clone({ ...way, dryRun: true });
      const askedOfTheUser = orgs.asked.filter((object) => object === 'User');
      const { summary } = await orgs.clone(way);

      expect(dry.summary.directRelations).toEqual({
        records: 4,
        given: 0,
        wouldGive: { records: 2, fields: ['CurrencyIsoCode', 'Roles'] },
      });
      expect(askedOfTheUser).toHaveLength(1);
      expect(summary.directRelations).toEqual({ records: 4, given: 2 });
      expect(orgs.relationOf('Left')).toMatchObject({ CurrencyIsoCode: 'EUR' });
      expect(orgs.relationOf('Buyer')).toMatchObject({ CurrencyIsoCode: 'USD', Roles: null });
    },
  );

  it.each([
    ['read whole', {}],
    ['read page by page', { stream: {} }],
  ])(
    'takes them too where the contacts go before their account, which the run gives them last, in a clone %s',
    async (_, way: ExecuteOptions) => {
      // The account may not be written without the contact it names: the
      // contacts go first, and the platform makes the relation once the
      // second pass gives them their account.
      const named = 'Primary_Contact__c';
      const fields = {
        ...FIELDS,
        Account: [...FIELDS['Account'], lookup(named, 'Contact', { nillable: false })],
      };
      const tables = source();
      tables['Account'] = tables['Account'].map((account) => ({
        ...account,
        [named]: account['Id'] === ACME ? BUYER : DECIDER,
      }));
      tables[RELATION] = tables[RELATION].filter(({ IsDirect }) => IsDirect === true);
      const graph: ForgeGraph = {
        ...GRAPH,
        nodes: [node('Contact', 0), node('Account', 0), node(RELATION, 1)],
        edges: [...GRAPH.edges, edge('Contact', 'Account', true)],
      };
      const orgs = twoOrgs({ source: tables, fields });

      const dry = await orgs.clone({ ...way, dryRun: true }, graph);
      const { summary, line } = await orgs.clone(way, graph);

      expect(orgs.relationOf('Buyer')).toMatchObject({ Roles: 'Economic Buyer' });
      expect(orgs.relationOf('Left')).toMatchObject({ IsActive: false });
      expect(orgs.relationOf('Decider')).toMatchObject({ Roles: 'Decision Maker' });
      expect(summary.directRelations).toEqual({ records: 4, given: 3 });
      expect(dry.summary.directRelations?.wouldGive).toEqual({
        records: 3,
        fields: ['IsActive', 'Roles'],
      });
      expect(orgs.inserted[RELATION]).toBeUndefined();
      expect(finishedRunStatus(summary)).toBe('success');
      expect(line).toBe(
        `Completed ${RELATION} once their contact has its account: 0 succeeded, 4 written by ` +
          'the platform with their contact, 0 failed, 3 of the relations linked given the ' +
          "source's fields they lacked",
      );
    },
  );

  it('is given at the end a lookup at a record written after it, and the run says one it could not fill', async () => {
    // Each visit names the relation it is of, so it goes after the relations,
    // and a relation names its last visit.
    const VISIT = 'Visit__c';
    const fields = {
      ...FIELDS,
      [RELATION]: [...FIELDS[RELATION], lookup('Last_Visit__c', VISIT)],
      [VISIT]: [field('Id'), field('Name'), lookup('Relation__c', RELATION, { nillable: false })],
    };
    const visit = (n: number): string => id('a0X', 'S', n);
    const tables = source();
    tables[RELATION] = tables[RELATION].map((relation, at) => ({
      ...relation,
      Last_Visit__c: at < 2 ? visit(at + 1) : null,
    }));
    tables[VISIT] = [1, 2].map((n) => ({
      Id: visit(n),
      Name: n === 1 ? 'Taken' : 'Refused',
      Relation__c: id('07k', 'S', n),
    }));
    const graph: ForgeGraph = {
      ...GRAPH,
      nodes: [...GRAPH.nodes, node(VISIT, 3)],
      edges: [...GRAPH.edges, edge(RELATION, VISIT, true), edge(VISIT, RELATION, false)],
    };
    const orgs = twoOrgs({ source: tables, fields });
    const insert = orgs.deps.insertRecords;
    orgs.deps.insertRecords = async (org, object, rows, ...rest) =>
      object === VISIT
        ? Promise.all(
            rows.map(async (row) =>
              row['Name'] === 'Refused'
                ? { id: '', success: false, errors: ['CUSTOM: no'] }
                : (await insert(org, object, [row], ...rest))[0],
            ),
          )
        : insert(org, object, rows, ...rest);

    const { summary } = await orgs.clone({}, graph);

    const [taken] = orgs.target[VISIT];
    expect(orgs.relationOf('Buyer')).toMatchObject({
      Roles: 'Economic Buyer',
      Last_Visit__c: taken['Id'],
    });
    expect(orgs.relationOf('Left')?.['Last_Visit__c'] ?? null).toBeNull();
    expect(JSON.stringify(summary)).toContain('Last_Visit__c');
  });

  it('is linked and left alone where the source holds nothing it lacks', async () => {
    const tables = source();
    tables[RELATION] = tables[RELATION].filter(({ ContactId }) => ContactId === PLAIN);
    const orgs = twoOrgs({ source: tables });

    const { summary } = await orgs.clone();

    expect(orgs.updated).toEqual({});
    expect(summary.directRelations).toEqual({ records: 1, given: 0 });
    expect(forgeDirectRelationsWords(summary.directRelations)).toEqual([]);
  });

  it('ends the run partial, and names the field, where the target refuses one; the retry of it gives what it now takes', async () => {
    const orgs = twoOrgs({
      refuse: (sent) =>
        'Roles' in sent
          ? { words: 'FIELD_INTEGRITY_EXCEPTION: bad value for Roles', fields: ['Roles'] }
          : undefined,
    });

    const first = await orgs.clone();

    expect(finishedRunStatus(first.summary)).toBe('partial');
    expect(first.summary.failedCount).toBe(0);
    expect(first.line).toContain('the others left as the target holds them (');
    expect(first.line).toContain('bad value for Roles');
    expect(orgs.relationOf('Left')).toMatchObject({ IsActive: false });

    // The target takes the role by now; the run retried hands over what it wrote.
    orgs.rules.refuse = undefined;
    const again = await orgs.clone({ writtenBefore: first.summary.remapTable });

    expect(orgs.relationOf('Buyer')).toMatchObject({ Roles: 'Economic Buyer' });
    expect(orgs.relationOf('Decider')).toMatchObject({ Roles: 'Decision Maker' });
    expect(orgs.target[RELATION]).toHaveLength(5);
    expect(orgs.inserted[RELATION]).toHaveLength(1);
    expect(again.summary.directRelations).toMatchObject({ records: 4, given: 2 });
    expect(again.summary.failedCount).toBe(0);
    expect(finishedRunStatus(again.summary)).toBe('success');
  });

  it('says a field lost that the target takes only as a relation is created', async () => {
    const orgs = twoOrgs();
    const describe = orgs.deps.describeFields;
    orgs.deps.describeFields = async (org, object) =>
      (await describe(org, object)).map((f) =>
        f.name === 'Roles' ? { ...f, updateable: false } : f,
      );

    const { summary } = await orgs.clone();

    expect(orgs.relationOf('Left')).toMatchObject({ IsActive: false });
    expect(summary.directRelations).toMatchObject({
      given: 1,
      without: { records: 2, fields: ['Roles'] },
    });
    expect(finishedRunStatus(summary)).toBe('partial');
  });

  it('keeps the link the run retried made of a contact given another account since, and writes nothing over it', async () => {
    const orgs = twoOrgs();
    const first = await orgs.clone();
    // Someone gave the contact another account: the platform's relation went with it.
    const held = orgs.relationOf('Decider');
    orgs.target[RELATION] = orgs.target[RELATION].filter((relation) => relation !== held);
    const before = structuredClone(orgs.target[RELATION]);

    const again = await orgs.clone({ writtenBefore: first.summary.remapTable });

    expect(orgs.target[RELATION]).toEqual(before);
    expect(again.summary.failedCount).toBe(0);
    expect(again.summary.remapTable).toEqual(first.summary.remapTable);
    const dry = await orgs.clone({ writtenBefore: first.summary.remapTable, dryRun: true });
    expect(dry.summary.wouldInsertCount).toBe(0);
  });

  it('is given a personal field as anonymized as the relations the run writes', async () => {
    const tables = source();
    for (const relation of tables[RELATION]) relation['Assistant_Email__c'] = 'pat@acme.com';
    const orgs = twoOrgs({ source: tables });
    const graph: ForgeGraph = {
      ...GRAPH,
      nodes: GRAPH.nodes.map((n) =>
        n.objectApiName === RELATION
          ? { ...n, piiFields: ['Assistant_Email__c'], anonymizeFields: ['Assistant_Email__c'] }
          : n,
      ),
    };

    await orgs.clone({ anonymization: runAnonymization(true, graph) }, graph);

    const emails = orgs.target[RELATION].map((relation) => String(relation['Assistant_Email__c']));
    expect(emails).toHaveLength(5);
    for (const email of emails) expect(email).toContain('@');
    expect(JSON.stringify(orgs.updated)).not.toContain('acme.com');
    expect(JSON.stringify(orgs.inserted[RELATION])).not.toContain('acme.com');
  });

  it('is given an email no one can be reached at, counted with those the run wrote once the target took it', async () => {
    const tables = source();
    for (const relation of tables[RELATION]) relation['Assistant_Email__c'] = 'pat@acme.com';
    const orgs = twoOrgs({ source: tables });

    const dry = await orgs.clone({ dryRun: true });
    const { summary } = await orgs.clone();

    const emails = orgs.target[RELATION].map((relation) => relation['Assistant_Email__c']);
    expect(emails).toEqual(Array.from({ length: 5 }, () => 'pat@acme.com.invalid'));
    for (const { contactPoints } of [dry.summary, summary]) {
      expect(contactPoints).toMatchObject({ neutralized: true, values: 5 });
    }

    const refusing = twoOrgs({
      source: tables,
      refuse: () => ({ words: 'CUSTOM: no address here', fields: ['Assistant_Email__c'] }),
    });
    // The one it inserts, alone: the four others go without theirs.
    expect((await refusing.clone()).summary.contactPoints).toMatchObject({ values: 1 });
  });

  it('gives a retry nothing over what someone wrote on the relation meanwhile', async () => {
    const orgs = twoOrgs();
    const first = await orgs.clone();
    Object.assign(orgs.relationOf('Buyer') ?? {}, {
      Roles: 'Evaluator',
      LastModifiedDate: '2026-01-06T09:00:00.000+0000',
    });

    const again = await orgs.clone({ writtenBefore: first.summary.remapTable });

    expect(orgs.relationOf('Buyer')).toMatchObject({ Roles: 'Evaluator' });
    expect(again.summary.directRelations?.kept).toEqual({ records: 1, fields: ['Roles'] });
  });
});

describe('ForgeExecutor, what its gate counts of the relations of contacts', () => {
  /** A clone, with what it showed before its first write and the lines that leave rows out. */
  async function gated(orgs: ReturnType<typeof twoOrgs>, more: ExecuteOptions) {
    let plan: ReturnType<typeof writePlanOf> | undefined;
    orgs.deps.countRecords = async (org, soql) => (await orgs.deps.queryRecords(org, soql)).length;
    const ran = await orgs.clone({
      ...more,
      beforeWrite: async ({ objects }) => {
        plan = writePlanOf(objects);
      },
    });
    return { ...ran, plan, said: leftOutLines(plan?.leftOut) };
  }
  const sentTo = ({ inserted }: ReturnType<typeof twoOrgs>): number =>
    Object.values(inserted).reduce((sum, rows) => sum + rows.length, 0);

  it.each(WAYS)(
    'leaves out those the platform writes, as the run and its simulation do, in a clone %s',
    async (_, way) => {
      const orgs = twoOrgs();
      const dry = await gated(orgs, { ...way, dryRun: true });
      const run = await gated(orgs, way);

      // Two accounts, four contacts, and the relation with another account.
      expect(sentTo(orgs)).toBe(7);
      expect([dry.plan?.totalRows, run.plan?.totalRows]).toEqual([7, 7]);
      expect(dry.summary.wouldInsertCount).toBe(7);
      const apart =
        `  not counted: ${RELATION}, 4 record(s) written by the platform with their contact, ` +
        'which the run links to and does not send';
      expect([dry.said, run.said]).toEqual([[apart], [apart]]);
    },
  );

  it('leaves out, of a run gone on with, those of the contacts it wrote before', async () => {
    const orgs = twoOrgs();
    const { deps } = orgs;
    const insert = deps.insertRecords;
    deps.insertRecords = async (org, object, rows, ...rest) =>
      object === RELATION
        ? rows.map(() => ({ id: '', success: false, errors: ['CUSTOM: not now'] }))
        : insert(org, object, rows, ...rest);
    const first = await orgs.clone(WAYS[2][1]);
    deps.insertRecords = insert;
    const writtenBefore = Object.fromEntries(
      Object.entries(first.summary.remapTable).filter(([sourceId]) => !sourceId.startsWith('07k')),
    );

    const again = await gated(orgs, { ...WAYS[2][1], writtenBefore });

    expect(again.plan?.totalRows).toBe(1);
    expect(again.summary.successCount).toBe(1);
  });

  it('counts what it sends: the relation of a contact whose account it leaves out', async () => {
    const orgs = twoOrgs();
    const from = { roots: { objectApiName: 'Contact', ids: [BUYER], cap: 10 } };
    const { plan } = await gated(orgs, { ...from, fieldExclusions: { Contact: ['AccountId'] } });

    expect(plan?.leftOut?.byThePlatform).toBeUndefined();
  });
});

describe('ForgeExecutor, a relation the target could not lock a record for', () => {
  const LOCKED = 'UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record';
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout'] }));
  afterEach(() => void vi.useRealTimers());

  /** A clone of the relation of one contact, whose update the target refuses for a lock `times` times. */
  async function lockedFor(times: number) {
    const tables = source();
    tables[RELATION] = tables[RELATION]
      .filter(({ ContactId }) => ContactId === LEFT)
      .map((relation) => ({ ...relation, Roles: 'Evaluator' }));
    let left = times;
    const orgs = twoOrgs({
      source: tables,
      refuse: () =>
        left-- > 0 ? { words: LOCKED, fields: [], code: 'UNABLE_TO_LOCK_ROW' } : undefined,
    });
    const cloned = orgs.clone();
    await vi.runAllTimersAsync();
    return { ...orgs, ...(await cloned) };
  }

  it('is sent again whole, and ends with every field of the source’s', async () => {
    const orgs = await lockedFor(1);

    expect(orgs.relationOf('Left')).toMatchObject({ Roles: 'Evaluator', IsActive: false });
    expect(orgs.updated[RELATION]).toHaveLength(2);
    expect(orgs.updated[RELATION][1]).toEqual(orgs.updated[RELATION][0]);
    expect(orgs.summary.directRelations).toEqual({ records: 1, given: 1 });
    expect(finishedRunStatus(orgs.summary)).toBe('success');
    expect(orgs.summary.sentAgainForALock).toEqual([
      { objectApiName: RELATION, write: 'update', rows: 1, written: 1, stillLocked: 0, tries: 1 },
    ]);
  });

  it('keeps none of them once refused so to the end, and is said refused for the lock', async () => {
    const orgs = await lockedFor(Number.POSITIVE_INFINITY);

    // Once, then three times again: never without a field, which the lock did not refuse.
    expect(orgs.updated[RELATION]).toHaveLength(4);
    for (const sent of orgs.updated[RELATION]) expect(sent).toMatchObject({ IsActive: false });
    expect(orgs.relationOf('Left')).toMatchObject({ Roles: null, IsActive: true });
    expect(orgs.summary.directRelations).toMatchObject({ records: 1, given: 0 });
    expect(orgs.summary.directRelations?.refusal).toContain('UNABLE_TO_LOCK_ROW');
    expect(orgs.summary.directRelations?.refusal).toContain('sent again 3 times');
    expect(orgs.summary.directRelations).not.toHaveProperty('without');
    expect(finishedRunStatus(orgs.summary)).toBe('partial');
  });
});

describe('ForgeExecutor, a relation the target took without a field it refused', () => {
  const REFUSED = 'CUSTOM_EXCEPTION: this relation stays active';

  /** Relations that lack both a role and their inactivity, the latter refused by a first run. */
  async function firstRun(way: ExecuteOptions = {}) {
    const tables = source();
    tables[RELATION] = tables[RELATION]
      .filter(({ IsDirect }) => IsDirect === true)
      .map((relation) => ({ ...relation, Roles: 'Evaluator', IsActive: false }));
    const orgs = twoOrgs({
      source: tables,
      refuse: (sent) => ('IsActive' in sent ? { words: REFUSED, fields: ['IsActive'] } : undefined),
    });
    const { summary } = await orgs.clone(way);
    /** The retry of what `runs` left, the last of them first. */
    const retry = (...runs: Array<typeof summary>) =>
      orgs.clone({
        writtenBefore: runs[0].remapTable,
        retried: whatTheLineLeft(
          runs.map(({ remapTable, directRelations }) => ({
            status: 'partial' as const,
            idRemapTable: remapTable,
            ...(directRelations ? { directRelations } : {}),
          })),
        ),
      });
    return { ...orgs, summary, retry };
  }

  it('takes that field at the retry, once the target takes it', async () => {
    const orgs = await firstRun();
    expect(orgs.relationOf('Buyer')).toMatchObject({ Roles: 'Evaluator', IsActive: true });
    expect(finishedRunStatus(orgs.summary)).toBe('partial');
    expect(orgs.summary.directRelations?.without).toMatchObject({ records: 4 });

    orgs.rules.refuse = undefined;
    const again = await orgs.retry(orgs.summary);

    for (const name of ['Buyer', 'Left', 'Plain', 'Decider']) {
      expect(orgs.relationOf(name)).toMatchObject({ Roles: 'Evaluator', IsActive: false });
    }
    expect(again.summary.directRelations).toEqual({ records: 4, given: 4 });
    expect(finishedRunStatus(again.summary)).toBe('success');
  });

  it('is told in the journal by when the target dated it, for the retry of a run killed later', async () => {
    const file = memoryRunFile();

    const { summary } = await firstRun({ stream: { store: ForgeRunStore.open(file) } });

    const said = file
      .text()
      .split('\n')
      .flatMap((line) => relationsGivenShortOf(line) ?? []);
    expect(said).toEqual([summary.directRelations?.givenShort]);
  });

  it('is said to lack it still, by a retry the target refuses it to again, and takes it at the next', async () => {
    const orgs = await firstRun();

    const second = await orgs.retry(orgs.summary);

    expect(finishedRunStatus(second.summary)).toBe('partial');
    expect(second.summary.directRelations?.refusal).toContain(REFUSED);

    orgs.rules.refuse = undefined;
    const third = await orgs.retry(second.summary, orgs.summary);

    expect(orgs.relationOf('Buyer')).toMatchObject({ Roles: 'Evaluator', IsActive: false });
    expect(finishedRunStatus(third.summary)).toBe('success');
  });

  it('keeps what someone wrote on it since, the user the run wrote as included', async () => {
    const orgs = await firstRun();
    const someone = id('005', 'T', 2);
    orgs.edit(orgs.relationOf('Buyer'), someone, { Roles: 'Influencer' });
    orgs.edit(orgs.relationOf('Left'), RUN_USER, { Roles: 'Influencer' });

    orgs.rules.refuse = undefined;
    const again = await orgs.retry(orgs.summary);

    expect(orgs.relationOf('Buyer')).toMatchObject({ Roles: 'Influencer', IsActive: true });
    expect(orgs.relationOf('Left')).toMatchObject({ Roles: 'Influencer', IsActive: true });
    expect(orgs.relationOf('Decider')).toMatchObject({ Roles: 'Evaluator', IsActive: false });
    expect(again.summary.directRelations).toMatchObject({
      given: 2,
      kept: { records: 2, fields: ['IsActive', 'Roles'] },
    });
  });
});

describe('ForgeExecutor, the relation the target held of a contact before the run', () => {
  /** A target the first clone filled, someone having worked on it since. */
  async function heldBefore() {
    const tables = source();
    tables[RELATION] = tables[RELATION].filter(({ IsDirect }) => IsDirect === true);
    const orgs = twoOrgs({ source: tables });
    await orgs.clone({ upsertMode: 'auto' });
    for (const relation of orgs.target[RELATION]) {
      if (relation['IsDirect'] === true) relation['Roles'] = null;
    }
    Object.assign(orgs.relationOf('Buyer') ?? {}, { Roles: 'Evaluator' });
    Object.assign(orgs.relationOf('Left') ?? {}, { IsActive: true });
    orgs.updated[RELATION] = [];
    return orgs;
  }

  it.each(WAYS)(
    'takes only the fields it holds empty, says what it keeps, and tells the journal what it filled, in a clone %s',
    async (_, way) => {
      const orgs = await heldBefore();
      const file = memoryRunFile();
      const decider = orgs.relationOf('Decider');
      const filled = {
        id: decider?.['Id'],
        fields: ['Roles'],
        // How it was found: what tells, taken up, whether someone wrote to it since.
        found: { at: decider?.['LastModifiedDate'], by: decider?.['LastModifiedById'] },
      };

      const dry = await orgs.clone({ ...way, upsertMode: 'auto', dryRun: true });
      const real = await orgs.clone({
        ...way,
        upsertMode: 'auto',
        ...(way.stream ? { stream: { store: ForgeRunStore.open(file) } } : {}),
      });

      expect(orgs.relationOf('Buyer')).toMatchObject({ Roles: 'Evaluator' });
      expect(orgs.relationOf('Left')).toMatchObject({ IsActive: true });
      expect(orgs.relationOf('Decider')).toMatchObject({ Roles: 'Decision Maker' });
      expect(real.summary.directRelations).toEqual({
        records: 4,
        given: 1,
        kept: { records: 2, fields: ['IsActive', 'Roles'] },
        filled: { records: 1, relations: [filled] },
      });
      expect(dry.summary.directRelations).toEqual({
        records: 4,
        given: 0,
        kept: { records: 2, fields: ['IsActive', 'Roles'] },
        wouldGive: { records: 1, fields: ['Roles'] },
      });
      if (way.stream) {
        const lines = file.text().split('\n');
        expect(lines.flatMap((line) => relationFilledOf(line)?.relation ?? [])).toEqual([filled]);
      }
      expect(finishedRunStatus(real.summary)).toBe('success');
      expect(forgeDirectRelationsWords(real.summary.directRelations).join('\n')).toContain(
        '2 of them keep their own value of IsActive, Roles',
      );
    },
  );

  it.each(WAYS)(
    'is linked, and left as it is, when it is one with another account, in a clone %s',
    async (_, way) => {
      // Sent again, it came back refused as a duplicate the refusal does not
      // name: a failure, and a partial run, each time the clone was replayed.
      const orgs = twoOrgs();
      await orgs.clone({ upsertMode: 'auto' });
      Object.assign(orgs.relationOf('Buyer', false) ?? {}, { Roles: 'Evaluator' });
      orgs.inserted[RELATION] = [];
      orgs.updated[RELATION] = [];

      const dry = await orgs.clone({ ...way, upsertMode: 'auto', dryRun: true });
      const { summary, line } = await orgs.clone({ ...way, upsertMode: 'auto' });

      expect(dry.line).toContain(
        'Simulated AccountContactRelation: 0 would be inserted, 5 linked to records ' +
          'already in the target, 0 failed',
      );
      expect(dry.summary.directRelations).toEqual({ records: 4, given: 0 });
      expect(orgs.inserted[RELATION]).toEqual([]);
      expect(orgs.updated[RELATION]).toEqual([]);
      expect(orgs.relationOf('Buyer', false)).toMatchObject({ Roles: 'Evaluator' });
      expect(finishedRunStatus(summary)).toBe('success');
      expect(line).toContain('0 succeeded, 5 linked to records already in the target, 0 failed');
      // Those of the contacts with their own accounts, and no other.
      expect(summary.directRelations).toEqual({ records: 4, given: 0 });
    },
  );

  it('is counted by the dry run as the run finds it: linked where the target holds it of that account, inserted where it does not', async () => {
    // The second account is one the target no longer holds by its key: the
    // clone writes it anew, and with it the relation it joins the buyer by.
    const tables = source();
    tables['Contact'] = tables['Contact'].filter(({ Id }) => Id !== DECIDER);
    tables[RELATION] = tables[RELATION].filter(({ ContactId }) => ContactId !== DECIDER);
    const orgs = twoOrgs({ source: tables });
    await orgs.clone({ upsertMode: 'auto' });
    const globex = orgs.target['Account'].find(({ Name }) => Name === 'Globex');
    Object.assign(globex ?? {}, { Ext__c: 'another' });

    const dry = await orgs.clone({ upsertMode: 'auto', dryRun: true });
    const { line } = await orgs.clone({ upsertMode: 'auto' });

    expect(dry.line).toContain('1 would be inserted, 3 linked to records already in the target');
    expect(line).toContain('1 succeeded, 3 linked to records already in the target');
  });

  it('is not among those the run filled, in its summary nor its journal, when the target refuses the update', async () => {
    const orgs = await heldBefore();
    orgs.rules.refuse = () => ({ words: 'FIELD_INTEGRITY_EXCEPTION: no', fields: ['Roles'] });
    const file = memoryRunFile();

    const { summary } = await orgs.clone({
      upsertMode: 'auto',
      stream: { store: ForgeRunStore.open(file) },
    });

    expect(orgs.relationOf('Decider')).toMatchObject({ Roles: null });
    expect(summary.directRelations).toMatchObject({ given: 0, refusal: expect.any(String) });
    expect(summary.directRelations).not.toHaveProperty('filled');
    const read = new RelationsFilledRead();
    const told = file
      .text()
      .split('\n')
      .filter((line) => read.take(line));
    expect(told).toHaveLength(2);
    expect(read.relations).toEqual([]);
  });

  it('is given nothing once the disk refuses the line that names what it fills, and the run stops', async () => {
    const orgs = await heldBefore();
    const file = memoryRunFile();
    const append = (added: string | Buffer): void => {
      if (String(added).includes('["filled",')) throw new Error('ENOSPC: no space left on device');
      file.append(added);
    };

    const stopped = await orgs
      .clone({
        upsertMode: 'auto',
        stream: { store: ForgeRunStore.open({ ...file, append }) },
      })
      .catch((err: unknown) => err);

    expect(stopped).toMatchObject({ code: 'RUN_FILE_UNWRITTEN' });
    expect(orgs.updated[RELATION]).toEqual([]);
    expect(orgs.relationOf('Decider')).toMatchObject({ Roles: null });
  });
});

import { describe, it, expect, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphEdge, ForgeGraphNode } from '@sandforge/shared';
import { canonicalRecordId } from '../../core/common/existingRecordMatch.js';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import { ForgeExecutor } from './ForgeExecutor.js';
import type {
  ExecuteOptions,
  FieldInfo,
  ForgeExecutorDeps,
  ForgeProgressEvent,
} from './ForgeExecutor.js';
import { ForgeRunStore, memoryRunFile } from './ForgeRunStore.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A clone run a second time with `--upsert`, on a target that keeps what the
 * first run wrote and answers a write as Salesforce does: an upsert creates a
 * record for a key it holds none under, and writes over the one it holds,
 * which refuses a field only an insert sets.
 */

type Row = Record<string, unknown>;

const idField: FieldInfo = {
  name: 'Id',
  queryable: true,
  createable: false,
  updateable: false,
  isReference: false,
};
const text = (name: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  updateable: true,
  isReference: false,
  nillable: true,
  type: 'string',
  ...more,
});
const lookup = (name: string, target: string, more: Partial<FieldInfo> = {}): FieldInfo =>
  text(name, { isReference: true, referenceTo: [target], type: 'reference', ...more });

const KEY_PREFIX: Record<string, string> = {
  Account: '001',
  Contract: '800',
  Lot__c: 'a02',
  Opportunity: '006',
  Site__c: 'a01',
};

/** The `n`-th id of `object`, in the source (`S`) or the target (`T`). */
function idOf(object: string, org: 'S' | 'T', n: number): string {
  const id = canonicalRecordId(`${KEY_PREFIX[object]}${org}${String(n).padStart(11, '0')}`);
  if (!id) throw new Error('no id');
  return id;
}

function node(objectApiName: string, level = 0): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 1,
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

function graphOf(nodes: ForgeGraphNode[], edges: ForgeGraphEdge[] = []): ForgeGraph {
  return { nodes, edges, totalRecords: 0, estimatedSizeMB: 0, estimatedDurationSeconds: 0 };
}

/** `child` cannot be written without its `parent`. */
const under = (parent: string, child: string): ForgeGraphEdge => ({
  sourceObject: parent,
  targetObject: child,
  relationshipName: `${child}s`,
  type: 'master-detail',
  required: true,
});

interface Rules {
  /** The words the target refuses an update of `held` with; none, it takes it. */
  refuseUpdate?: (object: string, sent: Row, held: Row) => string | undefined;
  /** Statements the target refuses. */
  refuseRead?: (soql: string) => boolean;
}

/**
 * A source holding `source`, and a target that keeps from one run to the next
 * what it is sent, both described by `fields`.
 */
function twoOrgs(
  fields: Record<string, FieldInfo[]>,
  source: Record<string, Row[]>,
  rules: Rules = {},
) {
  const target = new Map<string, Row[]>();
  const heldIn = (object: string): Row[] => {
    const rows = target.get(object) ?? [];
    target.set(object, rows);
    return rows;
  };
  /** What the target was asked, and each row of an upsert as it was sent. */
  const asked: string[] = [];
  const upserted: Array<{ object: string; field: string; rows: Row[] }> = [];
  const insert = (object: string, row: Row): string => {
    const rows = heldIn(object);
    const id = idOf(object, 'T', rows.length + 1);
    rows.push({ ...row, Id: id });
    return id;
  };
  const update = (object: string, held: Row, sent: Row): string | undefined => {
    const createOnly = Object.keys(sent).filter((name) =>
      (fields[object] ?? []).some((f) => f.name === name && f.updateable === false),
    );
    if (createOnly.length > 0) {
      return `INVALID_FIELD_FOR_INSERT_UPDATE: Unable to create/update fields: ${createOnly.join(', ')}.`;
    }
    const refusal = rules.refuseUpdate?.(object, sent, held);
    if (refusal === undefined) Object.assign(held, sent);
    return refusal;
  };
  const deps: ForgeExecutorDeps = {
    describeFields: async (_org, object) => fields[object] ?? [idField],
    queryRecords: async (org, soql) => {
      if (org === 'tgt') {
        asked.push(soql);
        if (rules.refuseRead?.(soql)) throw new Error('QUERY_TIMEOUT: the query ran too long');
        if (soql === 'SELECT ApiName, StatusCode FROM ContractStatus') {
          return [
            { ApiName: 'Draft', StatusCode: 'Draft' },
            { ApiName: 'Activated', StatusCode: 'Activated' },
            { ApiName: 'Expired', StatusCode: 'Expired' },
          ];
        }
      }
      const statement = parseSoql(soql);
      const rows = org === 'tgt' ? heldIn(statement.object) : (source[statement.object] ?? []);
      return selectFrom(rows, statement).map((row) =>
        Object.fromEntries((statement.columns ?? []).map((name) => [name, row[name] ?? null])),
      );
    },
    insertRecords: async (_org, object, rows) =>
      rows.map((row) => ({ id: insert(object, row), success: true, errors: [] })),
    upsertRecords: async (_org, object, field, rows) => {
      upserted.push({ object, field, rows: rows.map((row) => ({ ...row })) });
      return rows.map((row) => {
        const held = heldIn(object).find((record) => record[field] === row[field]);
        if (!held) return { id: insert(object, row), success: true, created: true, errors: [] };
        const refusal = update(object, held, row);
        return refusal === undefined
          ? { id: String(held['Id']), success: true, created: false, errors: [] }
          : { id: '', success: false, errors: [refusal] };
      });
    },
    updateRecords: async (_org, object, rows) =>
      rows.map(({ Id, ...sent }) => {
        const held = heldIn(object).find((record) => record['Id'] === Id);
        const refusal = held ? update(object, held, sent) : 'ENTITY_IS_DELETED: gone';
        return {
          id: String(Id),
          success: refusal === undefined,
          errors: refusal === undefined ? [] : [refusal],
        };
      }),
    isObjectCreatable: async () => true,
  };
  /** Clone `graph` with `--upsert`: what it came to, and each line it said. */
  const clone = async (graph: ForgeGraph, options: ExecuteOptions = {}) => {
    const events: ForgeProgressEvent[] = [];
    const summary = await new ForgeExecutor(deps).execute(
      graph,
      'src',
      'tgt',
      (event) => events.push(event),
      { upsertMode: 'auto', ...options },
    );
    return { summary, lines: events.map((event) => event.message) };
  };
  return { deps, clone, asked, upserted, held: (object: string) => heldIn(object) };
}

const key = (type = 'string'): FieldInfo => text('Ext__c', { externalId: true, type });

describe('ForgeExecutor, run again with --upsert, on a Number External ID', () => {
  const accounts = [
    { Id: idOf('Account', 'S', 1), Name: 'Acme', Ext__c: 1001 },
    { Id: idOf('Account', 'S', 2), Name: 'Globex', Ext__c: 1002 },
  ];

  it('writes over the records the first run wrote, and inserts none beside them', async () => {
    const { clone, held, upserted } = twoOrgs(
      { Account: [idField, text('Name'), key('double')] },
      { Account: accounts },
    );
    const graph = graphOf([node('Account')]);

    await clone(graph);
    const { summary } = await clone(graph);

    expect(upserted.map(({ field, rows }) => [field, rows.length])).toEqual([
      ['Ext__c', 2],
      ['Ext__c', 2],
    ]);
    expect(summary.updatedCount).toBe(2);
    expect(held('Account')).toHaveLength(2);
  });

  it('does so read page by page, its values judged over the whole table', async () => {
    const { clone, held } = twoOrgs(
      { Account: [idField, text('Name'), key('double')] },
      { Account: accounts },
    );
    const graph = graphOf([node('Account')]);
    const byPages = { stream: { pageSize: 1 } };

    await clone(graph, byPages);
    const { summary } = await clone(graph, byPages);

    expect(summary.updatedCount).toBe(2);
    expect(held('Account')).toHaveLength(2);
  });
});

describe('ForgeExecutor, run with --upsert, on an object of a Number and a text External ID', () => {
  // The Number comes first by name; the target's records hold the text alone.
  const fields = {
    Account: [idField, text('Name'), text('A_No__c', { externalId: true, type: 'double' }), key()],
  };
  const accounts = [
    { Id: idOf('Account', 'S', 1), Name: 'Acme', A_No__c: 1001, Ext__c: 'A-1' },
    { Id: idOf('Account', 'S', 2), Name: 'Globex', A_No__c: 1002, Ext__c: 'A-2' },
  ];

  it.each([
    ['written whole', {}],
    ['read page by page', { stream: { pageSize: 1 } }],
  ])(
    'goes by the text one as before, and writes over what the target holds (%s)',
    async (_, by) => {
      const { clone, held, upserted } = twoOrgs(fields, { Account: accounts });
      held('Account').push({ Id: idOf('Account', 'T', 1), Name: 'Acme', Ext__c: 'A-1' });

      const { summary } = await clone(graphOf([node('Account')]), by);

      expect([...new Set(upserted.map(({ field }) => field))]).toEqual(['Ext__c']);
      expect(summary).toMatchObject({ successCount: 1, updatedCount: 1 });
      expect(held('Account')).toHaveLength(2);
    },
  );

  it('goes by the Number where a row has no text one', async () => {
    const { clone, upserted } = twoOrgs(fields, {
      Account: [accounts[0], { ...accounts[1], Ext__c: null }],
    });

    await clone(graphOf([node('Account')]));

    expect(upserted.map(({ field }) => field)).toEqual(['A_No__c']);
  });
});

describe('ForgeExecutor, run again with --upsert, over records that hold a field only an insert sets', () => {
  const createOnly = { updateable: false };
  const fields = {
    Site__c: [idField, text('Name'), key()],
    Lot__c: [
      idField,
      key(),
      text('Area__c'),
      lookup('Site__c', 'Site__c', { nillable: false, ...createOnly }),
    ],
  };
  const site = idOf('Site__c', 'S', 1);
  const lot = (n: number, area: string): Row => ({
    Id: idOf('Lot__c', 'S', n),
    Ext__c: `L-${n}`,
    Area__c: area,
    Site__c: site,
  });
  const graph = graphOf([node('Site__c'), node('Lot__c', 1)], [under('Site__c', 'Lot__c')]);
  const rooted = { rootRecordId: site, rootObjectApiName: 'Site__c' };
  const source = (): Record<string, Row[]> => ({
    Site__c: [{ Id: site, Name: 'North', Ext__c: 'S-1' }],
    Lot__c: [lot(1, '10'), lot(2, '20')],
  });

  it('writes over the children of a master record without their master, and creates a new one with it', async () => {
    const tables = source();
    const { clone, held, upserted } = twoOrgs(fields, tables);
    await clone(graph, rooted);
    tables['Lot__c'] = [lot(1, '11'), lot(2, '21'), lot(3, '30')];

    const { summary } = await clone(graph, rooted);

    expect(summary.errors).toEqual([]);
    expect(summary).toMatchObject({ successCount: 1, updatedCount: 3 });
    const master = held('Site__c')[0]['Id'];
    expect(upserted.at(-1)?.rows).toEqual([
      { Ext__c: 'L-1', Area__c: '11' },
      { Ext__c: 'L-2', Area__c: '21' },
      { Ext__c: 'L-3', Area__c: '30', Site__c: master },
    ]);
    expect(held('Lot__c').map((row) => [row['Area__c'], row['Site__c']])).toEqual([
      ['11', master],
      ['21', master],
      ['30', master],
    ]);
  });

  it('leaves the audit dates it set on the first run out of the second', async () => {
    const { clone, held } = twoOrgs(
      { Account: [idField, text('Name'), key(), text('CreatedDate', createOnly)] },
      {
        Account: [
          {
            Id: idOf('Account', 'S', 1),
            Name: 'Acme',
            Ext__c: 'A-1',
            CreatedDate: '2020-01-01T00:00:00.000+0000',
          },
        ],
      },
    );
    const accounts = graphOf([node('Account')]);
    await clone(accounts);

    const { summary } = await clone(accounts);

    expect(summary).toMatchObject({ updatedCount: 1, failedCount: 0 });
    expect(held('Account')[0]['CreatedDate']).toBe('2020-01-01T00:00:00.000+0000');
  });

  it('sends the rows as read when the target will not say what it holds, and reports what it refuses', async () => {
    const { clone } = twoOrgs(fields, source(), {
      refuseRead: (soql) => soql.includes('FROM Lot__c WHERE Ext__c IN'),
    });
    await clone(graph, rooted);

    const { summary, lines } = await clone(graph, rooted);

    expect(summary).toMatchObject({ updatedCount: 1, failedCount: 2 });
    expect(lines).toContainEqual(
      expect.stringMatching(/^Which Lot__c records the target already holds could not be read/),
    );
    const samples = summary.errors.flatMap((error) => error.samples);
    expect(samples).toHaveLength(2);
    for (const { messages } of samples) {
      expect(messages).toEqual([
        expect.stringContaining('INVALID_FIELD_FOR_INSERT_UPDATE'),
        expect.stringMatching(/QUERY_TIMEOUT.*Run the clone again once the target answers/),
      ]);
    }
  });

  it('finds the children of a master by a Number key past 2,147,483,647, and refuses none', async () => {
    const numbered = {
      ...fields,
      Lot__c: [
        idField,
        key('double'),
        text('Area__c'),
        lookup('Site__c', 'Site__c', { nillable: false, ...createOnly }),
      ],
    };
    const tables = source();
    tables['Lot__c'] = [1, 2].map((n) => ({ ...lot(n, `${n}0`), Ext__c: 900000000000 + n }));
    const { clone, asked } = twoOrgs(numbered, tables);
    await clone(graph, rooted);

    const { summary } = await clone(graph, rooted);

    expect(summary).toMatchObject({ updatedCount: 3, failedCount: 0, errors: [] });
    expect(asked).toContain(
      'SELECT Id, Ext__c FROM Lot__c WHERE Ext__c IN (900000000001.0, 900000000002.0)',
    );
  });

  it('asks the target nothing of an object whose every field an update sets', async () => {
    const { clone, asked } = twoOrgs(fields, source());
    await clone(graph, rooted);
    await clone(graph, rooted);

    const byKey = asked.filter((soql) => soql.includes('WHERE Ext__c IN'));
    expect(byKey).toEqual([
      "SELECT Id, Ext__c FROM Lot__c WHERE Ext__c IN ('L-1', 'L-2')",
      "SELECT Id, Ext__c FROM Lot__c WHERE Ext__c IN ('L-1', 'L-2')",
    ]);
  });

  it('says, where it counts the rows it wrote over, which values they keep', async () => {
    const tables = {
      Account: [{ Id: idOf('Account', 'S', 1), Name: 'Acme', Ext__c: 'A-1', Note__c: 'old' }],
    } as Record<string, Row[]>;
    const { clone, held } = twoOrgs(
      { Account: [idField, text('Name'), key(), text('Note__c')] },
      tables,
    );
    const accounts = graphOf([node('Account')]);
    await clone(accounts);
    tables['Account'][0]['Note__c'] = null;

    const whole = await clone(accounts);
    const paged = await clone(accounts, { stream: { pageSize: 1 } });

    // Emptied in the source since: a person may have typed it in the target.
    expect(held('Account')[0]['Note__c']).toBe('old');
    const said =
      'Completed Account: 0 succeeded, 1 updated through their external id (a field empty in ' +
      "the source, or that only an insert sets, keeps the target's value), 0 failed";
    expect(whole.lines).toContain(said);
    expect(paged.lines.some((line) => line.startsWith(said))).toBe(true);
  });
});

describe('ForgeExecutor, run again with --upsert, over an activated contract', () => {
  const account = idOf('Account', 'S', 1);
  const fields = {
    Account: [idField, text('Name'), key()],
    Contract: [
      idField,
      key(),
      lookup('AccountId', 'Account', { nillable: false }),
      text('Status', { nillable: false }),
      text('Description'),
    ],
  };
  const contract = (n: number, status: string, description: string): Row => ({
    Id: idOf('Contract', 'S', n),
    Ext__c: `C-${n}`,
    AccountId: account,
    Status: status,
    Description: description,
  });
  const graph = graphOf([node('Account'), node('Contract', 1)], [under('Account', 'Contract')]);
  const rooted = { rootRecordId: account, rootObjectApiName: 'Account' };
  /** As a sandbox answered: an activated contract is never a draft again. */
  const neverADraftAgain: Rules = {
    refuseUpdate: (object, sent, held) =>
      object === 'Contract' && sent['Status'] === 'Draft' && held['Status'] !== 'Draft'
        ? 'FAILED_ACTIVATION: Choose a valid contract status and save your changes.'
        : undefined,
  };

  it('writes over it as it stands, and still brings a new one in as a draft it then activates', async () => {
    const tables: Record<string, Row[]> = {
      Account: [{ Id: account, Name: 'Acme', Ext__c: 'A-1' }],
      Contract: [contract(1, 'Activated', 'one')],
    };
    const { clone, held, upserted } = twoOrgs(fields, tables, neverADraftAgain);
    await clone(graph, rooted);
    expect(held('Contract')[0]).toMatchObject({ Status: 'Activated', Description: 'one' });
    tables['Contract'] = [contract(1, 'Activated', 'two'), contract(2, 'Activated', 'new')];

    const { summary } = await clone(graph, rooted);

    expect(summary.errors).toEqual([]);
    expect(upserted.at(-1)?.rows.map((row) => row['Status'])).toEqual([undefined, 'Draft']);
    expect(held('Contract')).toMatchObject([
      { Status: 'Activated', Description: 'two' },
      { Status: 'Activated', Description: 'new' },
    ]);
  });

  it('gives it the status the source moved it to since, past Draft as well', async () => {
    const tables: Record<string, Row[]> = {
      Account: [{ Id: account, Name: 'Acme', Ext__c: 'A-1' }],
      Contract: [contract(1, 'Activated', 'one')],
    };
    const { clone, held } = twoOrgs(fields, tables, neverADraftAgain);
    await clone(graph, rooted);
    tables['Contract'] = [contract(1, 'Expired', 'one')];

    const { summary } = await clone(graph, rooted);

    expect(summary.errors).toEqual([]);
    expect(held('Contract')).toMatchObject([{ Status: 'Expired' }]);
  });

  it('activates one an earlier run left a draft', async () => {
    const tables: Record<string, Row[]> = {
      Account: [{ Id: account, Name: 'Acme', Ext__c: 'A-1' }],
      Contract: [contract(1, 'Activated', 'one')],
    };
    const { clone, held } = twoOrgs(fields, tables, neverADraftAgain);
    await clone(graph, rooted);
    held('Contract')[0]['Status'] = 'Draft';

    await clone(graph, rooted);

    expect(held('Contract')).toMatchObject([{ Status: 'Activated' }]);
  });
});

describe('ForgeExecutor, run with --upsert, on a value the list of the target does not hold', () => {
  const RETIRED = 'Qualified out';
  const stage = text('StageName', {
    type: 'picklist',
    restrictedPicklist: false,
    nillable: false,
    picklistValues: ['Prospecting', 'Qualification', 'Closed Won'],
  });
  const fields = {
    Opportunity: [idField, text('Name'), key(), stage, text('Region__c')],
  };
  const deal = (n: number, more: Row = {}): Row => ({
    Id: idOf('Opportunity', 'S', n),
    Name: `Deal ${n}`,
    Ext__c: `D-${n}`,
    StageName: RETIRED,
    ...more,
  });
  const graph = graphOf([node('Opportunity')]);
  /** A source of two deals on a retired stage, the first of which the target holds as `won`. */
  const oneHeld = (won: Row, rules: Rules = {}) => {
    const orgs = twoOrgs(fields, { Opportunity: [deal(1), deal(2)] }, rules);
    orgs.held('Opportunity').push({
      Id: idOf('Opportunity', 'T', 1),
      Name: 'Old',
      Ext__c: 'D-1',
      ...won,
    });
    return orgs;
  };
  const stagesOf = (rows: readonly Row[]) => rows.map((row) => [row['Ext__c'], row['StageName']]);
  const refused = {
    objectApiName: 'Opportunity',
    field: 'StageName',
    reason: 'not-in-target',
    values: [RETIRED],
    rows: 1,
  };

  it.each<[string, ExecuteOptions, { replacedBy: string; replacement: 'first' | 'decision' }]>([
    ['the first of the list', {}, { replacedBy: 'Prospecting', replacement: 'first' }],
    [
      'the default chosen',
      {
        decisions: {
          defaultValues: [{ object: 'Opportunity', field: 'StageName', value: 'Qualification' }],
        },
      },
      { replacedBy: 'Qualification', replacement: 'decision' },
    ],
  ])(
    'gives %s to the record it creates, and leaves the one the target holds its own, as its dry run says',
    async (_, options, instead) => {
      const { clone, held, upserted } = oneHeld({ StageName: 'Closed Won' });

      const dryRun = await clone(graph, { ...options, dryRun: true });
      const { summary, lines } = await clone(graph, options);

      expect(upserted.flatMap(({ rows }) => rows)).toEqual([
        { Name: 'Deal 1', Ext__c: 'D-1' },
        { Name: 'Deal 2', Ext__c: 'D-2', StageName: instead.replacedBy },
      ]);
      expect(stagesOf(held('Opportunity'))).toEqual([
        ['D-1', 'Closed Won'],
        ['D-2', instead.replacedBy],
      ]);
      expect(summary).toMatchObject({ successCount: 1, updatedCount: 1, failedCount: 0 });
      const said = [
        { ...refused, keptInTarget: true },
        { ...refused, ...instead },
      ];
      expect(summary.picklistValuesChanged).toEqual(said);
      expect(dryRun.summary.picklistValuesChanged).toEqual(said);
      expect(summary.decisionsApplied).toEqual(dryRun.summary.decisionsApplied);
      expect(summary.decisionsApplied?.map(({ rows }) => rows)).toEqual(
        instead.replacement === 'decision' ? [1] : undefined,
      );
      expect(lines.at(-1)).toContain(
        `StageName on 1 row: "${RETIRED}" not a value of the field in the target, the field left ` +
          'as the target holds it',
      );
    },
  );

  it('gives the value to a record the target holds without one', async () => {
    const { clone, held } = oneHeld({ StageName: null });

    await clone(graph);

    expect(stagesOf(held('Opportunity'))).toEqual([
      ['D-1', 'Prospecting'],
      ['D-2', 'Prospecting'],
    ]);
  });

  it('gives the default set for a field the source leaves empty to the records without a value alone', async () => {
    const { clone, held } = twoOrgs(fields, {
      Opportunity: [1, 2, 3].map((n) => deal(n, { StageName: 'Qualification', Region__c: null })),
    });
    held('Opportunity').push(
      { Id: idOf('Opportunity', 'T', 1), Ext__c: 'D-1', Region__c: 'APAC' },
      { Id: idOf('Opportunity', 'T', 2), Ext__c: 'D-2', Region__c: null },
    );
    const decisions = {
      defaultValues: [{ object: 'Opportunity', field: 'Region__c', value: 'EMEA' }],
    };

    const dryRun = await clone(graph, { decisions, dryRun: true });
    const { summary } = await clone(graph, { decisions });

    expect(held('Opportunity').map((row) => row['Region__c'])).toEqual(['APAC', 'EMEA', 'EMEA']);
    const given = {
      kind: 'set_default',
      objectApiName: 'Opportunity',
      field: 'Region__c',
      to: 'EMEA',
      rows: 2,
    };
    expect(summary.decisionsApplied).toEqual([given]);
    expect(dryRun.summary.decisionsApplied).toEqual([given]);
  });

  it('writes over no value when the target will not say which it holds, and says what to do of those it creates', async () => {
    const { clone, deps, held } = oneHeld(
      { StageName: 'Closed Won' },
      { refuseRead: (soql) => soql.includes('WHERE Ext__c IN') },
    );
    const { upsertRecords } = deps;
    deps.upsertRecords = async (org, object, field, rows) => {
      const isHeld = (row: Row) => held(object).some((one) => one[field] === row[field]);
      const sent = rows.filter((row) => row['StageName'] !== undefined || isHeld(row));
      const answers = (await upsertRecords?.(org, object, field, sent)) ?? [];
      return rows.map(
        (row) =>
          answers[sent.indexOf(row)] ?? {
            id: '',
            success: false,
            errors: ['REQUIRED_FIELD_MISSING: Required fields are missing: [StageName]'],
          },
      );
    };

    const { summary, lines } = await clone(graph);

    expect(stagesOf(held('Opportunity'))).toEqual([['D-1', 'Closed Won']]);
    expect(summary).toMatchObject({ updatedCount: 1, failedCount: 1 });
    expect(lines).toContainEqual(
      expect.stringMatching(
        /^Which Opportunity records the target already holds could not be read/,
      ),
    );
    expect(
      summary.errors.flatMap(({ samples }) => samples.map(({ messages }) => messages)),
    ).toEqual([
      [
        expect.stringContaining('REQUIRED_FIELD_MISSING'),
        expect.stringMatching(/QUERY_TIMEOUT.*Run the clone again once the target answers/),
      ],
    ]);
  });
});

describe('ForgeExecutor, with --upsert, cut once it wrote over a record and taken up', () => {
  const fields = {
    Account: [idField, text('Name'), text('Phone'), key()],
    Contract: [idField, text('Description'), key(), lookup('AccountId', 'Account')],
  };
  const account = idOf('Account', 'S', 1);
  const source = {
    Account: [{ Id: account, Name: 'Acme', Phone: '1', Ext__c: 'A-1' }],
    Contract: [
      { Id: idOf('Contract', 'S', 1), Description: 'c', Ext__c: 'C-1', AccountId: account },
    ],
  };
  const graph = graphOf([node('Account'), node('Contract', 1)], [under('Account', 'Contract')]);

  it.each<[string, ExecuteOptions]>([
    ['from a record', { rootRecordId: account, rootObjectApiName: 'Account' }],
    ['of whole tables', {}],
  ])('leaves what someone typed on it in between, read %s', async (_, options) => {
    const { deps, clone, held, upserted } = twoOrgs(fields, source);
    // The target holds the account before the run, which writes over it.
    await deps.upsertRecords?.('tgt', 'Account', 'Ext__c', [
      { Name: 'Old', Phone: '0', Ext__c: 'A-1' },
    ]);
    const { upsertRecords } = deps;
    deps.upsertRecords = async (org, object, field, rows) => {
      if (object === 'Contract')
        throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
      return (await upsertRecords?.(org, object, field, rows)) ?? [];
    };
    const file = memoryRunFile();
    await clone(graph, { ...options, stream: { store: ForgeRunStore.open(file) } });
    expect(held('Account')).toMatchObject([{ Name: 'Acme', Phone: '1' }]);

    held('Account')[0]['Phone'] = 'typed';
    deps.upsertRecords = upsertRecords;
    upserted.length = 0;
    const store = ForgeRunStore.open(file);
    store.beginPart(new Date());
    await clone(graph, { ...options, stream: { store } });

    expect(upserted.map(({ object }) => object)).toEqual(['Contract']);
    expect(held('Account')).toMatchObject([{ Name: 'Acme', Phone: 'typed' }]);
    expect(held('Contract')).toMatchObject([
      { Description: 'c', AccountId: held('Account')[0]['Id'] },
    ]);
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FieldInfo } from '../ForgeExecutor.js';
import { heldValueReadsOf, leaveWhatIsHeld, type GivenToHeld } from './heldValues.js';
import type { CleanedRecord } from './RecordCleaner.js';
import { DecisionTally } from './RunDecisions.js';

vi.mock('../../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type Row = Record<string, unknown>;

const field = (name: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  isReference: false,
  type: 'string',
  ...more,
});
const FIELDS = [
  field('Ext__c', { externalId: true }),
  field('StageName', {
    type: 'picklist',
    nillable: false,
    restrictedPicklist: false,
    picklistValues: ['Prospecting', 'Closed Won'],
  }),
  field('Region__c'),
];

/** A record whose retired stage was given the first of the list. */
const onARetiredStage = (key: string): CleanedRecord => ({
  cleaned: { Ext__c: key, StageName: 'Prospecting' },
  nullifiedFks: [],
  source: { StageName: 'Retired' },
  picklistChanges: [
    {
      field: 'StageName',
      reason: 'not-in-target',
      values: ['Retired'],
      recordType: 'Retail',
      replacedBy: 'Prospecting',
      replacement: 'first',
    },
  ],
});
/** One whose empty region was given the default set for it. */
const inARegion = (key: string): CleanedRecord => ({
  cleaned: { Ext__c: key, Region__c: 'EMEA' },
  nullifiedFks: [],
  source: {},
  defaultsGiven: [{ field: 'Region__c', to: 'EMEA' }],
});

/** Leave what a target holding `held` holds, of the rows built. */
async function leave(built: CleanedRecord[], held: Row[], more: Partial<GivenToHeld> = {}) {
  const asked: string[] = [];
  const decisions = new DecisionTally();
  for (const { defaultsGiven = [] } of built) {
    for (const given of defaultsGiven) {
      decisions.add({ kind: 'set_default', objectApiName: 'Opportunity', ...given });
    }
  }
  const rows = built.map(({ cleaned }) => ({ ...cleaned }));
  const answer = await leaveWhatIsHeld({
    objectApiName: 'Opportunity',
    key: 'Ext__c',
    rows,
    built,
    fields: FIELDS,
    writtenByTheRun: new Set(),
    decisions,
    query: async (soql) => {
      asked.push(soql);
      return held;
    },
    ...more,
  });
  return { ...answer, rows, asked, given: decisions.list() };
}

beforeEach(() => vi.clearAllMocks());

describe('leaveWhatIsHeld', () => {
  it('takes a value given out of the row of a record that holds one, and says it was kept', async () => {
    const built = [onARetiredStage('D-1'), onARetiredStage('D-2'), onARetiredStage('D-3')];
    const { rows, asked, unread } = await leave(built, [
      { Id: '006T1', Ext__c: 'd-1', StageName: 'Closed Won' },
      { Id: '006T2', Ext__c: 'D-2', StageName: null },
    ]);

    expect(asked).toEqual([
      "SELECT Id, Ext__c, StageName FROM Opportunity WHERE Ext__c IN ('D-1', 'D-2', 'D-3')",
    ]);
    expect(unread).toBeUndefined();
    expect(rows).toEqual([
      { Ext__c: 'D-1' },
      { Ext__c: 'D-2', StageName: 'Prospecting' },
      { Ext__c: 'D-3', StageName: 'Prospecting' },
    ]);
    expect(built[0]).toMatchObject({ cleaned: { Ext__c: 'D-1' }, keptInTarget: ['StageName'] });
    expect(built[0].picklistChanges).toEqual([
      {
        field: 'StageName',
        reason: 'not-in-target',
        values: ['Retired'],
        recordType: 'Retail',
        keptInTarget: true,
      },
    ]);
    expect(built[1].picklistChanges?.[0]).toMatchObject({ replacedBy: 'Prospecting' });
  });

  it('counts a default left out as given to one record less', async () => {
    const held = [{ Id: '006T1', Ext__c: 'D-1', Region__c: 'APAC' }];

    const some = await leave([inARegion('D-1'), inARegion('D-2')], held);
    expect(some.rows).toEqual([{ Ext__c: 'D-1' }, { Ext__c: 'D-2', Region__c: 'EMEA' }]);
    expect(some.given).toMatchObject([{ field: 'Region__c', to: 'EMEA', rows: 1 }]);

    expect((await leave([inARegion('D-1')], held)).given).toEqual([]);
  });

  it('asks nothing of rows given nothing, inserted, or of an object the target would not describe', async () => {
    const cleaned = { Ext__c: 'D-1', StageName: 'Prospecting' };
    const plain: CleanedRecord = { cleaned, source: {}, nullifiedFks: [] };
    const leftOut: CleanedRecord = {
      cleaned: { Ext__c: 'D-1' },
      source: {},
      nullifiedFks: [],
      picklistChanges: [{ field: 'StageName', reason: 'not-in-target', values: ['Retired'] }],
    };
    const given = [onARetiredStage('D-1')];

    expect((await leave([plain, leftOut], [])).asked).toEqual([]);
    expect((await leave(given, [], { key: undefined })).asked).toEqual([]);
    expect((await leave(given, [], { fields: undefined })).asked).toEqual([]);
  });

  it('leaves alone a field whose value the run writes itself, and the key', async () => {
    const written = await leave([onARetiredStage('D-1')], [], {
      writtenByTheRun: new Set(['StageName']),
    });
    expect(written.asked).toEqual([]);
    expect(written.rows).toEqual([{ Ext__c: 'D-1', StageName: 'Prospecting' }]);
    expect((await leave([onARetiredStage('D-1')], [], { key: 'StageName' })).asked).toEqual([]);
  });

  it('sends none of the values given when the target will not say, and says why', async () => {
    const built = [onARetiredStage('D-1'), inARegion('D-2')];
    const { rows, unread, given } = await leave(built, [], {
      query: async () => Promise.reject(new Error('QUERY_TIMEOUT')),
    });

    expect(unread).toBe('QUERY_TIMEOUT');
    expect(rows).toEqual([{ Ext__c: 'D-1' }, { Ext__c: 'D-2' }]);
    expect(given).toEqual([]);
    expect(built[0].keptInTarget).toBeUndefined();
    expect(built[0].picklistChanges).toEqual([
      { field: 'StageName', reason: 'not-in-target', values: ['Retired'], recordType: 'Retail' },
    ]);
  });
});

describe('heldValueReadsOf', () => {
  const reads = (rows: Row[], more: Partial<Parameters<typeof heldValueReadsOf>[0]> = {}) =>
    heldValueReadsOf({
      objectApiName: 'Opportunity',
      rows,
      source: FIELDS,
      target: FIELDS,
      defaultOf: () => undefined,
      ...more,
    });
  const times = (count: number, row: Row) => Array.from({ length: count }, () => row);

  it('counts a read per 180 rows a value may be given in', () => {
    expect(reads(times(181, { StageName: 'Retired' }))).toBe(2);
    expect(reads([{ StageName: 'closed won' }, { StageName: '' }, {}])).toBe(0);
    const defaultOf = (name: string) => (name === 'Region__c' ? 'EMEA' : undefined);
    expect(reads(times(3, { StageName: 'Prospecting' }), { defaultOf })).toBe(1);
    expect(reads([{ Region__c: 'APAC' }], { defaultOf })).toBe(0);
  });

  it('counts every row of an object counted and not read, where a value may be given in it', () => {
    expect(reads([], { counted: 200 })).toBe(2);
    const [key, , region] = FIELDS;
    expect(reads([], { counted: 200, target: [key, region] })).toBe(0);
  });

  it('counts none where the object has no external id both orgs write', () => {
    const [, stage] = FIELDS;
    expect(reads([{ StageName: 'Retired' }], { source: [stage] })).toBe(0);
    expect(reads([{ StageName: 'Retired' }], { target: [stage] })).toBe(0);
  });
});

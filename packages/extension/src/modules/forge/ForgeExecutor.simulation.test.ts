import { describe, it, expect, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphEdge, ForgeGraphNode } from '@sandforge/shared';
import {
  forgeGapId,
  ignoredGapEntry,
  picklistMappingEntry,
  skippedRowsEntry,
} from '@sandforge/shared';
import { ForgeExecutor } from './ForgeExecutor.js';
import type {
  ExecuteOptions,
  ExecutionSummary,
  FieldInfo,
  ForgeExecutorDeps,
  ForgeProgressEvent,
  ForgeWriteBoundary,
  InsertResult,
  TargetObjectInfo,
} from './ForgeExecutor.js';
import { leftOutLines, writePlanOf, type WritePlan } from './ForgeRunGate.js';
import type {
  RecordTypePicklist,
  RecordTypePicklists,
} from '../../core/metadata/recordTypePicklists.js';
import type { RecordTypeAvailability } from '../../core/metadata/recordTypeAvailability.js';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import { writeAsTheOrg } from '../../test/realDescribes.js';
import { CURRENCY_TYPES_SOQL } from '../../core/common/recordCurrencies.js';
import { RECORD_TYPE_NAMES_SOQL } from '../../core/metadata/recordTypeNames.js';
import { RecordTypeMapper } from '../sync/RecordTypeMapper.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** A fake id: the object's prefix, then a counter. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ACCOUNT = id('001', 1);
const SOURCE_RETAIL = id('012', 1);
const SOURCE_TRADE = id('012', 2);
const TARGET_RETAIL = id('012', 101);
const TARGET_TRADE = id('012', 102);
const TARGET_WHOLESALE = id('012', 103);

const field = (name: string, overrides: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: name !== 'Id',
  isReference: false,
  ...overrides,
});

/** The order's fields both orgs have. */
const SHARED_FIELDS: FieldInfo[] = [
  field('Id'),
  field('Name', { type: 'string', length: 80 }),
  field('Account__c', { isReference: true, referenceTo: ['Account'], nillable: false }),
  field('RecordTypeId', { isReference: true, referenceTo: ['RecordType'] }),
  field('Status__c', {
    type: 'picklist',
    restrictedPicklist: true,
    picklistValues: ['New', 'Open', 'Old'],
  }),
  field('Amount__c', { type: 'currency', precision: 18, scale: 2 }),
  field('Code__c', { type: 'string', length: 20 }),
  field('CurrencyIsoCode', { type: 'picklist', picklistValues: ['EUR', 'USD'] }),
];

/**
 * The target's describe of the order: a region it requires that the source
 * does not have, a name of 5 characters, an amount of 5 digits with 2 after
 * the point, and a code it holds unique.
 */
const TARGET_ORDER_FIELDS: FieldInfo[] = SHARED_FIELDS.map((f): FieldInfo => {
  if (f.name === 'Name') return { ...f, length: 5 };
  if (f.name === 'Amount__c') return { ...f, precision: 5, scale: 2 };
  if (f.name === 'Code__c') return { ...f, unique: true };
  return f;
}).concat([field('Region__c', { type: 'string', length: 40, nillable: false })]);

const ACCOUNT_FIELDS: FieldInfo[] = [field('Id'), field('Name', { type: 'string', length: 255 })];

function node(objectApiName: string, level: number): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 3,
    fieldCount: 6,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 5,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
  };
}

const ORDERS: ForgeGraphEdge = {
  sourceObject: 'Account',
  targetObject: 'Order__c',
  relationshipName: 'Orders__r',
  type: 'lookup',
};

const GRAPH: ForgeGraph = {
  nodes: [node('Account', 0), node('Order__c', 1)],
  edges: [ORDERS],
  totalRecords: 4,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

/** An order of the account. */
function order(
  n: number,
  recordType: string,
  status: string,
  extra: Partial<Record<string, string>> = {},
): FakeRow {
  return {
    Id: id('a01', n),
    Name: `O${n}`,
    Account__c: ACCOUNT,
    RecordTypeId: recordType,
    Status__c: status,
    Amount__c: '10',
    Code__c: `C-${n}`,
    CurrencyIsoCode: 'EUR',
    ...extra,
  };
}

const SOURCE: Record<string, FakeRow[]> = {
  Account: [{ Id: ACCOUNT, Name: 'Acme' }],
  Order__c: [
    // "Old" is active in the target, and Retail there does not keep it.
    order(1, SOURCE_RETAIL, 'Old', { Name: 'Longer than five' }),
    order(2, SOURCE_RETAIL, 'Open', { Amount__c: '12345.5' }),
    order(3, SOURCE_TRADE, 'Old', { Code__c: 'TAKEN', CurrencyIsoCode: 'USD' }),
  ],
};

/** What the target holds of the order: the code one row holds. */
const TARGET: Record<string, FakeRow[]> = {
  Order__c: [{ Id: id('a01', 500), Code__c: 'TAKEN' }],
};

const keeps = (values: string[], defaultValue: string | null = null): RecordTypePicklist => ({
  values,
  defaultValue,
});

const TARGET_RECORD_TYPE_VALUES: Record<string, RecordTypePicklists> = {
  [TARGET_RETAIL]: new Map([['Status__c', keeps(['New', 'Open'], 'New')]]),
  [TARGET_TRADE]: new Map([['Status__c', keeps(['New', 'Old'])]]),
  [TARGET_WHOLESALE]: new Map([['Status__c', keeps(['New', 'Open', 'Old'])]]),
};

const recordType = (
  recordTypeId: string,
  developerName: string,
  available = true,
): RecordTypeAvailability => ({
  recordTypeId,
  developerName,
  name: developerName,
  available,
  active: true,
  master: false,
  defaultRecordTypeMapping: false,
});

const OPTIONS: ExecuteOptions = {
  rootRecordId: ACCOUNT,
  rootObjectApiName: 'Account',
  recordTypeMappings: [
    { sourceId: SOURCE_RETAIL, targetId: TARGET_RETAIL, developerName: 'Retail' },
    { sourceId: SOURCE_TRADE, targetId: TARGET_TRADE, developerName: 'Trade' },
  ],
};

/**
 * A source holding the rows above, and a target with the describe above that
 * takes every record it is sent — with Trade closed to the user the run writes
 * as when `tradeClosed`.
 */
function fakeOrgs({ tradeClosed = false }: { tradeClosed?: boolean } = {}) {
  const sent: Array<{ object: string; row: Record<string, unknown> }> = [];
  const targetQueries: string[] = [];
  let next = 0;
  const deps = {
    describeFields: vi.fn(async (org: string, object: string) => {
      if (object === 'Account') return ACCOUNT_FIELDS;
      return org === 'tgt' ? TARGET_ORDER_FIELDS : SHARED_FIELDS;
    }),
    queryRecords: vi.fn(async (org: string, soql: string) => {
      // The source holds euros, its corporate currency, and dollars at 1.25
      // to the euro; the target euros alone.
      if (org === 'src') {
        if (soql === CURRENCY_TYPES_SOQL) {
          return [
            { IsoCode: 'EUR', ConversionRate: 1, IsActive: true, IsCorporate: true },
            { IsoCode: 'USD', ConversionRate: 1.25, IsActive: true, IsCorporate: false },
          ];
        }
        return selectRows(SOURCE, soql);
      }
      targetQueries.push(soql);
      if (soql === CURRENCY_TYPES_SOQL) {
        return [{ IsoCode: 'EUR', ConversionRate: 1, IsActive: true, IsCorporate: true }];
      }
      return soql.includes(' WHERE ') ? selectRows(TARGET, soql) : [];
    }),
    insertRecords: vi.fn(
      async (
        _org: string,
        object: string,
        rows: Record<string, unknown>[],
      ): Promise<InsertResult[]> => {
        for (const row of rows) sent.push({ object, row });
        return rows.map(() => ({ id: id('a99', ++next), success: true, errors: [] }));
      },
    ),
    updateRecords: vi.fn(async () => []),
    upsertRecords: vi.fn(async () => []),
    describeObject: vi.fn(async (org: string, object: string): Promise<TargetObjectInfo> => {
      if (object !== 'Order__c') return { keyPrefix: '001', recordTypes: [] };
      return org === 'tgt'
        ? {
            keyPrefix: 'a01',
            recordTypes: [
              recordType(TARGET_RETAIL, 'Retail'),
              recordType(TARGET_TRADE, 'Trade', !tradeClosed),
              recordType(TARGET_WHOLESALE, 'Wholesale'),
            ],
          }
        : {
            keyPrefix: 'a01',
            recordTypes: [recordType(SOURCE_RETAIL, 'Retail'), recordType(SOURCE_TRADE, 'Trade')],
          };
    }),
    recordTypePicklists: vi.fn(
      async (_org: string, _object: string, rt: string) => TARGET_RECORD_TYPE_VALUES[rt],
    ),
  } satisfies ForgeExecutorDeps;
  return { deps, sent, targetQueries };
}

async function run(deps: ForgeExecutorDeps, options: ExecuteOptions) {
  const events: ForgeProgressEvent[] = [];
  const summary = await new ForgeExecutor(deps).execute(
    GRAPH,
    'src',
    'tgt',
    (event) => events.push(event),
    options,
  );
  return { summary, events };
}

const gapOf = (summary: ExecutionSummary, gapId: string) =>
  summary.gaps?.find((gap) => gap.id === gapId);

/** The region the target requires of an order, given each row by a decision. */
const REGION_GIVEN: NonNullable<ExecuteOptions['decisions']> = {
  defaultValues: [{ object: 'Order__c', field: 'Region__c', value: 'North' }],
};

describe('ForgeExecutor, a simulation through the write stage', () => {
  it('writes nothing, and gives back none of the ids it used in place of the target’s', async () => {
    const { deps } = fakeOrgs();

    // The region the target requires given, as a real run would have to.
    const { summary } = await run(deps, { ...OPTIONS, dryRun: true, decisions: REGION_GIVEN });

    expect(deps.insertRecords).not.toHaveBeenCalled();
    expect(deps.updateRecords).not.toHaveBeenCalled();
    expect(deps.upsertRecords).not.toHaveBeenCalled();
    expect(summary.dryRun).toBe(true);
    // The account and its three orders, none held back for want of the
    // account it would have written first: two orders inserted, the one
    // holding a code the target holds linked to its record.
    expect(summary.wouldInsertCount).toBe(3);
    expect(summary.linkedCount).toBe(1);
    expect(summary.successCount).toBe(0);
    expect(summary.remapTable).toEqual({});
    expect(summary.remapCount).toBe(0);
    expect(summary.createdByObject).toEqual([]);
    expect(summary.remapByObject).toEqual([]);
  });

  it('counts as failed, not as would be inserted, the rows a real run holds back at the write', async () => {
    // Trade is closed to the user the run writes as: a real run holds the
    // order object back whole before its first call. Stopped before the
    // write stage, a dry run said all four would be inserted.
    const { deps } = fakeOrgs({ tradeClosed: true });

    const { summary } = await run(deps, { ...OPTIONS, dryRun: true });

    expect(summary.wouldInsertCount).toBe(1);
    expect(summary.failedCount).toBe(3);
    expect(
      gapOf(summary, forgeGapId('record_type_unavailable', 'Order__c', 'RecordTypeId', 'Trade')),
    ).toMatchObject({
      kind: 'record_type_unavailable',
      severity: 'blocking',
      source: 'simulation',
      rows: 1,
      detail: { mapTo: ['Retail', 'Wholesale'] },
    });
  });

  it('ends each object on what its write would have done', async () => {
    const { deps } = fakeOrgs();

    const { events } = await run(deps, { ...OPTIONS, dryRun: true, decisions: REGION_GIVEN });

    const last = events.filter((e) => e.objectName === 'Order__c').at(-1);
    expect(last?.status).toBe('done');
    expect(last?.message).toMatch(
      /^Simulated Order__c: 2 would be inserted, 1 linked to records already in the target, 0 failed/,
    );
  });

  it('ends an object whose every row leaves a field the target requires empty on its refusal', async () => {
    const { deps } = fakeOrgs();

    const { summary, events } = await run(deps, { ...OPTIONS, dryRun: true });

    const last = events.filter((e) => e.objectName === 'Order__c').at(-1);
    expect(last?.status).toBe('error');
    expect(summary.wouldInsertCount).toBe(1);
    expect(summary.failedCount).toBe(3);
    expect(
      summary.errors.find((error) => error.objectApiName === 'Order__c')?.samples[0]?.messages,
    ).toEqual(['REQUIRED_FIELD_MISSING: Required fields are missing: [Region__c]']);
  });

  it('finds the picklist values a record type refuses, with what a real run writes instead', async () => {
    const { deps } = fakeOrgs();

    const { summary } = await run(deps, { ...OPTIONS, dryRun: true });

    expect(
      gapOf(
        summary,
        forgeGapId('picklist_value_refused', 'Order__c', 'Status__c', 'Retail', 'Old'),
      ),
    ).toEqual({
      id: forgeGapId('picklist_value_refused', 'Order__c', 'Status__c', 'Retail', 'Old'),
      kind: 'picklist_value_refused',
      severity: 'warning',
      source: 'simulation',
      objectApiName: 'Order__c',
      field: 'Status__c',
      recordType: 'Retail',
      value: 'Old',
      rows: 1,
      detail: { reason: 'record-type', allowed: ['New', 'Open'], replacement: 'New' },
      decisions: ['map_value', 'leave_empty', 'skip_rows', 'exclude_object', 'ignore'],
      defaultDecision: 'map_value',
    });
  });

  it('finds a field only the target requires, a text longer than its field and a number past its digits', async () => {
    const { deps } = fakeOrgs();

    const { summary } = await run(deps, { ...OPTIONS, dryRun: true });

    expect(
      gapOf(summary, forgeGapId('required_field_missing', 'Order__c', 'Region__c')),
    ).toMatchObject({
      severity: 'blocking',
      rows: 3,
      decisions: ['set_default', 'exclude_object', 'ignore'],
    });
    // The lengths, never the text.
    expect(gapOf(summary, forgeGapId('value_too_long', 'Order__c', 'Name'))).toMatchObject({
      rows: 1,
      detail: { length: 5, longest: 16 },
    });
    expect(
      gapOf(summary, forgeGapId('number_out_of_range', 'Order__c', 'Amount__c')),
    ).toMatchObject({
      rows: 1,
      detail: { precision: 5, scale: 2 },
    });
    // The account fits.
    expect(summary.gaps?.some((gap) => gap.objectApiName === 'Account')).toBe(false);
  });

  it('asks the target for the unique values the rows hold and counts those it holds already, never keeping one', async () => {
    const { deps, targetQueries } = fakeOrgs();

    const { summary } = await run(deps, { ...OPTIONS, dryRun: true });

    expect(targetQueries).toContain(
      "SELECT Code__c FROM Order__c WHERE Code__c IN ('C-1', 'C-2', 'TAKEN')",
    );
    const gap = gapOf(summary, forgeGapId('unique_value_collision', 'Order__c', 'Code__c'));
    expect(gap).toMatchObject({ rows: 1, detail: { colliding: 1 } });
    expect(JSON.stringify(summary.gaps)).not.toContain('TAKEN');
  });

  it('offers to leave out a unique field the target lets a record leave empty, and a dry run that leaves it out finds the value no more', async () => {
    const { deps, targetQueries } = fakeOrgs();
    const optional = TARGET_ORDER_FIELDS.map((f) =>
      f.name === 'Code__c' ? { ...f, nillable: true } : f,
    );
    deps.describeFields.mockImplementation(async (org: string, object: string) => {
      if (object === 'Account') return ACCOUNT_FIELDS;
      return org === 'tgt' ? optional : SHARED_FIELDS;
    });
    const collision = forgeGapId('unique_value_collision', 'Order__c', 'Code__c');

    const { summary } = await run(deps, { ...OPTIONS, dryRun: true });
    const asked = targetQueries.length;
    const { summary: leftOut } = await run(deps, {
      ...OPTIONS,
      dryRun: true,
      fieldExclusions: { Order__c: ['Code__c'] },
    });

    expect(gapOf(summary, collision)?.decisions).toEqual([
      'leave_empty',
      'exclude_object',
      'ignore',
    ]);
    expect(gapOf(leftOut, collision)).toBeUndefined();
    expect(targetQueries.slice(asked).some((soql) => soql.includes('Code__c IN'))).toBe(false);
  });

  it('counts a row whose unique value the target holds as linked, as the run that links it to the record its refusal names', async () => {
    // A real target refuses the row "DUPLICATE_VALUE: duplicate value found:
    // Code__c duplicates value on record with id: <its id>", and the run
    // links it. Run on a Developer Edition, the dry run of a contact's clone
    // said 3 to insert and 0 linked, and the run inserted 2 and linked 1.
    const held = id('a01', 500);
    const { deps } = fakeOrgs();
    const real = fakeOrgs();
    const inserting = real.deps.insertRecords.getMockImplementation();
    real.deps.insertRecords.mockImplementation(async (org, object, rows) => {
      const answers = (await inserting?.(org, object, rows)) ?? [];
      return answers.map((answer, at) =>
        rows[at]?.['Code__c'] === 'TAKEN'
          ? {
              id: '',
              success: false,
              errors: [
                `DUPLICATE_VALUE: duplicate value found: Code__c duplicates value on record with id: ${held}`,
              ],
            }
          : answer,
      );
    });

    const { summary, events } = await run(deps, {
      ...OPTIONS,
      dryRun: true,
      decisions: REGION_GIVEN,
    });
    const { summary: written } = await run(real.deps, { ...OPTIONS, decisions: REGION_GIVEN });

    expect(written).toMatchObject({ successCount: 3, linkedCount: 1 });
    expect(written.existingRecords).toEqual([
      { objectApiName: 'Order__c', linked: 1, unidentified: 0 },
    ]);
    expect(summary).toMatchObject({ wouldInsertCount: 3, linkedCount: 1, failedCount: 0 });
    expect(summary.existingRecords).toEqual([
      { objectApiName: 'Order__c', linked: 1, unidentified: 0 },
    ]);
    expect(events.filter((e) => e.objectName === 'Order__c').at(-1)?.message).toMatch(
      /^Simulated Order__c: 2 would be inserted, 1 linked to records already in the target, 0 failed/,
    );
    // Said as the rehearsal says the target's refusal of it: the run links it.
    expect(
      gapOf(summary, forgeGapId('unique_value_collision', 'Order__c', 'Code__c')),
    ).toMatchObject({
      severity: 'warning',
      rows: 1,
      detail: { colliding: 1, linkedToTheRecordItNames: true },
      defaultDecision: 'ignore',
    });
    // Its id is the simulation's own, never given back.
    expect(summary.remapTable).toEqual({});
    expect(summary.existingSourceIds).toEqual([]);
  });

  it('counts a row whose unique text holds a number the run drew, which the target holds, refused in its gap as in its samples', async () => {
    // An earlier clone drew the same fictional number: the writer refuses
    // the row, and the gap said each row would be linked.
    const { deps } = fakeOrgs();
    const mobile = field('Mobile__c', { type: 'string', length: 20 });
    deps.describeFields.mockImplementation(async (org: string, object: string) => {
      if (object === 'Account') return ACCOUNT_FIELDS;
      return org === 'tgt'
        ? [...TARGET_ORDER_FIELDS, { ...mobile, unique: true }]
        : [...SHARED_FIELDS, mobile];
    });
    const queried: ForgeExecutorDeps = {
      ...deps,
      queryRecords: async (org, soql) => {
        // The target holds whatever number the run asks it of.
        const asked = /Mobile__c IN \('([^']*)'/.exec(soql)?.[1];
        if (org === 'tgt' && asked !== undefined) return [{ Mobile__c: asked }];
        const rows: Record<string, unknown>[] = await deps.queryRecords(org, soql);
        return org === 'src'
          ? rows.map((row) =>
              row['Id'] === id('a01', 2) ? { ...row, Mobile__c: '06 12 34 56 78' } : row,
            )
          : rows;
      },
    };

    const { summary } = await run(queried, { ...OPTIONS, dryRun: true, decisions: REGION_GIVEN });

    const gap = gapOf(summary, forgeGapId('unique_value_collision', 'Order__c', 'Mobile__c'));
    expect(gap).toMatchObject({
      severity: 'blocking',
      rows: 1,
      detail: { colliding: 1, notLinked: true, contactPointDrawn: true },
    });
    expect(gap?.detail?.['linkedToTheRecordItNames']).toBeUndefined();
    expect(gap?.defaultDecision).toBeUndefined();
    // The third order is linked by the code the target holds, as read.
    expect(summary).toMatchObject({ linkedCount: 1, failedCount: 1 });
    expect(
      summary.errors.find((error) => error.objectApiName === 'Order__c')?.samples[0]?.messages[0],
    ).toMatch(/^DUPLICATE_VALUE: the contact point the run drew in Mobile__c meets one/);
  });

  describe('the write gate of a row the target holds by its unique value', () => {
    /** A run's gate, kept by the name of the run: what it was shown, counted as the command line counts it. */
    function gates() {
      const shown = new Map<string, WritePlan>();
      return {
        shown,
        of: (name: string) => async (boundary: ForgeWriteBoundary) => {
          shown.set(name, writePlanOf(boundary.objects));
        },
      };
    }

    /** A target that refuses the order holding a code it holds, naming its record, as a real one does. */
    function refusingTheCode() {
      const real = fakeOrgs();
      const inserting = real.deps.insertRecords.getMockImplementation();
      real.deps.insertRecords.mockImplementation(async (org, object, rows) => {
        const answers = (await inserting?.(org, object, rows)) ?? [];
        return answers.map((answer, at) =>
          rows[at]?.['Code__c'] === 'TAKEN'
            ? {
                id: '',
                success: false,
                errors: [
                  `DUPLICATE_VALUE: duplicate value found: Code__c duplicates value on record with id: ${id('a01', 500)}`,
                ],
              }
            : answer,
        );
      });
      return real;
    }

    it('leaves it out of the gate of the dry run and of the run alike, said linked, as many as the simulation inserts and the run creates', async () => {
      // Run on a Developer Edition, the dry run of a contact's clone said
      // "write gate: 3 record(s)", then that its simulation linked one of
      // them, and the run inserted 2. An environment holds a run to its dry
      // run's gate: both gates count alike.
      const gate = gates();
      const real = refusingTheCode();

      const { summary } = await run(fakeOrgs().deps, {
        ...OPTIONS,
        dryRun: true,
        decisions: REGION_GIVEN,
        beforeWrite: gate.of('dry run'),
      });
      const { summary: written } = await run(real.deps, {
        ...OPTIONS,
        decisions: REGION_GIVEN,
        beforeWrite: gate.of('run'),
      });

      for (const name of ['dry run', 'run']) {
        const plan = gate.shown.get(name);
        expect(plan?.objects.map(({ objectApiName, rows }) => [objectApiName, rows])).toEqual([
          ['Order__c', 2],
          ['Account', 1],
        ]);
        expect(plan?.leftOut?.linkedByValue).toEqual([
          { objectApiName: 'Order__c', rows: 1, fields: ['Code__c'] },
        ]);
      }
      expect(summary).toMatchObject({ wouldInsertCount: 3, linkedCount: 1 });
      expect(gate.shown.get('dry run')?.totalRows).toBe(summary.wouldInsertCount);
      expect(written).toMatchObject({ successCount: 3, linkedCount: 1 });
      expect(gate.shown.get('run')?.totalRows).toBe(written.successCount);
      // The row still goes in the run's call, which the target refuses.
      expect(real.sent.filter(({ row }) => row['Code__c'] === 'TAKEN')).toHaveLength(1);
    });

    it('counts it where the value sent is not the value read: a field the write leaves out, or cuts', async () => {
      for (const changed of [
        { fieldExclusions: { Order__c: ['Code__c'] } },
        {
          decisions: {
            ...REGION_GIVEN,
            truncateFields: [{ object: 'Order__c', field: 'Code__c' }],
          },
        },
      ] satisfies ExecuteOptions[]) {
        const gate = gates();

        await run(fakeOrgs().deps, {
          ...OPTIONS,
          decisions: REGION_GIVEN,
          ...changed,
          dryRun: true,
          beforeWrite: gate.of('dry run'),
        });

        expect(gate.shown.get('dry run')?.totalRows).toBe(4);
        expect(gate.shown.get('dry run')?.leftOut?.linkedByValue).toBeUndefined();
      }
    });

    /**
     * A target holding the code `taken`, the field described as telling case
     * apart or not (`caseSensitive`, absent when the describe does not say),
     * answering a statement of codes as an org compares them: in any case for
     * a unique field that ignores case, as written for one that tells case
     * apart. The row holds `TAKEN`.
     */
    function holdingInAnotherCase(caseSensitive: boolean | undefined) {
      const orgs = fakeOrgs();
      const fields = TARGET_ORDER_FIELDS.map((f) =>
        f.name === 'Code__c' && caseSensitive !== undefined ? { ...f, caseSensitive } : f,
      );
      const describe = orgs.deps.describeFields.getMockImplementation();
      orgs.deps.describeFields.mockImplementation(async (org, object) =>
        org === 'tgt' && object === 'Order__c' ? fields : ((await describe?.(org, object)) ?? []),
      );
      const answer = orgs.deps.queryRecords.getMockImplementation();
      orgs.deps.queryRecords.mockImplementation(async (org, soql) => {
        if (org !== 'tgt' || !soql.startsWith('SELECT Code__c FROM Order__c WHERE Code__c IN (')) {
          return (await answer?.(org, soql)) ?? [];
        }
        const asked = [...soql.matchAll(/'([^']*)'/g)].map(([, value]) => value ?? '');
        const held = asked.some((value) =>
          caseSensitive === true ? value === 'taken' : value.toLowerCase() === 'taken',
        );
        return held ? [{ Code__c: 'taken' }] : [];
      });
      return orgs;
    }

    it('links a value the target holds in another case where its describe says the field ignores case, the gate and the simulation alike', async () => {
      const gate = gates();

      const { summary } = await run(holdingInAnotherCase(false).deps, {
        ...OPTIONS,
        dryRun: true,
        decisions: REGION_GIVEN,
        beforeWrite: gate.of('dry run'),
      });

      // The target refuses `TAKEN` as a duplicate of `taken`, and the run links it.
      expect(summary).toMatchObject({ wouldInsertCount: 3, linkedCount: 1 });
      expect(gate.shown.get('dry run')?.totalRows).toBe(summary.wouldInsertCount);
      expect(gate.shown.get('dry run')?.leftOut?.linkedByValue).toEqual([
        { objectApiName: 'Order__c', rows: 1, fields: ['Code__c'] },
      ]);
    });

    it('counts it written where the field tells case apart, or its describe does not say, the gate and the simulation alike', async () => {
      // Compared in lower case by the simulation and as written by the gate,
      // a dry run said 3 to insert and 1 linked under a gate of 4.
      for (const caseSensitive of [true, undefined]) {
        const gate = gates();

        const { summary } = await run(holdingInAnotherCase(caseSensitive).deps, {
          ...OPTIONS,
          dryRun: true,
          decisions: REGION_GIVEN,
          beforeWrite: gate.of('dry run'),
        });

        expect(summary).toMatchObject({ wouldInsertCount: 4, linkedCount: 0 });
        expect(gate.shown.get('dry run')?.totalRows).toBe(4);
        expect(
          gapOf(summary, forgeGapId('unique_value_collision', 'Order__c', 'Code__c')),
        ).toBeUndefined();
      }
    });

    it('counts a value the target holds in another case, and every row when the target will not say what it holds', async () => {
      const otherCase = fakeOrgs();
      const answer = otherCase.deps.queryRecords.getMockImplementation();
      otherCase.deps.queryRecords.mockImplementation(async (org, soql) =>
        org === 'tgt' && soql.startsWith('SELECT Code__c FROM Order__c')
          ? [{ Code__c: 'taken' }]
          : ((await answer?.(org, soql)) ?? []),
      );
      const refusing = fakeOrgs();
      const read = refusing.deps.queryRecords.getMockImplementation();
      refusing.deps.queryRecords.mockImplementation(async (org, soql) => {
        if (org === 'tgt' && soql.startsWith('SELECT Code__c FROM Order__c')) {
          throw new Error('INVALID_FIELD');
        }
        return (await read?.(org, soql)) ?? [];
      });

      for (const deps of [otherCase.deps, refusing.deps]) {
        const gate = gates();
        await run(deps, {
          ...OPTIONS,
          dryRun: true,
          decisions: REGION_GIVEN,
          beforeWrite: gate.of('dry run'),
        });
        expect(gate.shown.get('dry run')?.totalRows).toBe(4);
      }
    });
  });

  it('says on its dry-run lines one fewer to insert for a row linked by its unique value, as its Simulated line and summary count it', async () => {
    // Run on a Developer Edition, the dry run of a contact's clone said
    // "[dry-run] Account: 2 record(s) would be inserted" where its Simulated
    // line and its summary said 1 inserted and 1 linked, as the run did.
    const { deps } = fakeOrgs();

    const { summary, events } = await run(deps, {
      ...OPTIONS,
      dryRun: true,
      decisions: REGION_GIVEN,
    });

    const lines = events
      .filter((e) => e.objectName === 'Order__c' && e.message.startsWith('[dry-run] '))
      .map((e) => e.message);
    // What the lines come to, as one reads them down: the rows the read
    // brings, more as more are read, fewer as fewer go.
    const said = lines.reduce((sum, line) => {
      const more = /^\[dry-run\] Order__c: (\d+) (?:more )?record\(s\) would be inserted/.exec(
        line,
      );
      const fewer = /^\[dry-run\] Order__c: (\d+) fewer would be inserted/.exec(line);
      return sum + (more ? Number(more[1]) : 0) - (fewer ? Number(fewer[1]) : 0);
    }, 0);
    expect(said).toBe(2);
    expect(lines).toContain(
      '[dry-run] Order__c: 1 fewer would be inserted, linked to the record the target holds ' +
        'under the same Code__c, which its refusal of the row names',
    );
    expect(events.filter((e) => e.objectName === 'Order__c').at(-1)?.message).toMatch(
      /^Simulated Order__c: 2 would be inserted, 1 linked to records already in the target, 0 failed/,
    );
    expect(summary).toMatchObject({ linkedCount: 1 });
  });

  describe('a unique value the source repeats', () => {
    /** The orders of {@link SOURCE}, the second holding the code of the first. */
    const REPEATED: Record<string, FakeRow[]> = {
      ...SOURCE,
      Order__c: SOURCE['Order__c'].map((row) =>
        row['Id'] === id('a01', 2) ? { ...row, Code__c: 'C-1' } : row,
      ),
    };

    /**
     * The orgs of {@link fakeOrgs} over `source`, the target refusing, as a
     * real one does, a row whose code it holds, naming its record: the one it
     * held before the run, or the one the run has just written.
     */
    function repeatingTheCode(source: Record<string, FakeRow[]> = REPEATED) {
      const orgs = fakeOrgs();
      const reading = orgs.deps.queryRecords.getMockImplementation();
      orgs.deps.queryRecords.mockImplementation(async (org, soql) =>
        org === 'src' && soql.includes(' FROM Order__c')
          ? selectRows(source, soql)
          : ((await reading?.(org, soql)) ?? []),
      );
      const held = new Map<string, string>([['TAKEN', id('a01', 500)]]);
      let created = 600;
      const inserting = orgs.deps.insertRecords.getMockImplementation();
      orgs.deps.insertRecords.mockImplementation(async (org, object, rows) => {
        const answers = (await inserting?.(org, object, rows)) ?? [];
        return answers.map((answer, at): InsertResult => {
          const code = rows[at]?.['Code__c'];
          if (object !== 'Order__c' || typeof code !== 'string') return answer;
          const holder = held.get(code);
          if (holder === undefined) {
            // Under the order's own prefix, as the target names it.
            const order = id('a01', ++created);
            held.set(code, order);
            return { ...answer, id: order };
          }
          return {
            id: '',
            success: false,
            errors: [
              `DUPLICATE_VALUE: duplicate value found: Code__c duplicates value on record with id: ${holder.slice(0, 15)}`,
            ],
          };
        });
      });
      return orgs;
    }

    it('counts the copy linked to the record the run creates, as the run links it, and says so on its lines', async () => {
      // Run on a whole org, the dry run counted 41 records to insert where
      // the run created 28 and linked 13: the source repeated values the
      // target keeps unique, which it refused each copy of after the first,
      // naming the record the run had just written.
      const { summary, events } = await run(repeatingTheCode().deps, {
        ...OPTIONS,
        dryRun: true,
        decisions: REGION_GIVEN,
      });
      const { summary: written } = await run(repeatingTheCode().deps, {
        ...OPTIONS,
        decisions: REGION_GIVEN,
      });

      expect(written).toMatchObject({ successCount: 2, linkedCount: 2, linkedToCreatedCount: 1 });
      expect(summary).toMatchObject({
        wouldInsertCount: written.successCount,
        linkedCount: written.linkedCount,
        linkedToCreatedCount: written.linkedToCreatedCount,
        failedCount: 0,
      });
      expect(summary.existingRecords).toEqual(written.existingRecords);
      const lines = events.filter((e) => e.objectName === 'Order__c').map((e) => e.message);
      expect(lines).toContain(
        '[dry-run] Order__c: 1 fewer would be inserted, linked to the record the run creates ' +
          'under the same Code__c, which its refusal of the row names',
      );
      expect(lines.at(-1)).toMatch(
        /^Simulated Order__c: 1 would be inserted, 1 linked to records already in the target, 1 linked to records the run would create \(the target would refuse them as copies of those\), 0 failed/,
      );
      // Its ids are the simulation's own, never given back.
      expect(summary.remapTable).toEqual({});
      expect(summary.existingSourceIds).toEqual([]);
    });

    it('counts the copy inserted when the row holding the value first goes no further', async () => {
      // The first order of the code leaves the region the target requires
      // empty, and is refused: the copy is then the first to hold the code.
      const orgs = repeatingTheCode({
        ...REPEATED,
        Order__c: REPEATED['Order__c'].map((row) =>
          row['Id'] === id('a01', 2) ? { ...row, Region__c: 'South' } : row,
        ),
      });
      const regionRead = orgs.deps.describeFields.getMockImplementation();
      orgs.deps.describeFields.mockImplementation(async (org, object) => {
        const fields = (await regionRead?.(org, object)) ?? [];
        return org === 'src' && object === 'Order__c'
          ? [...fields, field('Region__c', { type: 'string', length: 40 })]
          : fields;
      });

      const { summary } = await run(orgs.deps, { ...OPTIONS, dryRun: true });

      // The first order and the third refused for the region; the second
      // inserted, the code held by none before it.
      expect(summary).toMatchObject({ wouldInsertCount: 2, linkedCount: 0, failedCount: 2 });
      expect(summary.linkedToCreatedCount).toBeUndefined();
    });
  });

  it('says a currency the target does not hold active, read once, with the currency its rows go in and the amounts converted', async () => {
    const { deps, targetQueries } = fakeOrgs();

    const { summary } = await run(deps, { ...OPTIONS, dryRun: true });

    expect(
      gapOf(
        summary,
        forgeGapId('currency_inactive', 'Order__c', 'CurrencyIsoCode', undefined, 'USD'),
      ),
    ).toMatchObject({
      severity: 'warning',
      rows: 1,
      detail: { replacement: 'EUR', amountsConverted: ['Amount__c'] },
      defaultDecision: 'map_value',
    });
    expect(targetQueries.filter((q) => q.includes('FROM CurrencyType'))).toHaveLength(1);
    expect(summary.currenciesReplaced).toEqual([
      {
        objectApiName: 'Order__c',
        from: 'USD',
        to: 'EUR',
        chosenBy: 'corporate',
        rows: 1,
        fields: ['Amount__c'],
      },
    ]);
  });

  it("writes a row in a currency the target does not hold active in its corporate currency, its amounts converted at the source's rates, and says so", async () => {
    const { deps, sent } = fakeOrgs();

    const { summary, events } = await run(deps, OPTIONS);

    // 10 USD at 1.25 to the euro: 8 EUR. The euro rows go as read.
    const orders = sent.filter((s) => s.object === 'Order__c').map((s) => s.row);
    expect(orders.map((row) => [row['Name'], row['CurrencyIsoCode'], row['Amount__c']])).toEqual([
      ['Longer than five', 'EUR', '10'],
      ['O2', 'EUR', '12345.5'],
      ['O3', 'EUR', 8],
    ]);
    expect(summary.currenciesReplaced).toEqual([
      expect.objectContaining({ from: 'USD', to: 'EUR', rows: 1, fields: ['Amount__c'] }),
    ]);
    expect(events.map((e) => e.message).join('\n')).toContain(
      "written in another currency: 1 row(s) in USD written in EUR, the target's corporate " +
        "currency, USD not being active there: amounts converted at the source's rates (Amount__c)",
    );
    expect(summary.picklistValuesChanged ?? []).not.toContainEqual(
      expect.objectContaining({ field: 'CurrencyIsoCode' }),
    );
  });

  it('names a record type the target has no counterpart of by its name in the source', async () => {
    const { deps } = fakeOrgs();

    const { summary } = await run(deps, {
      ...OPTIONS,
      dryRun: true,
      recordTypeMappings: [OPTIONS.recordTypeMappings![0]],
    });

    expect(
      gapOf(
        summary,
        forgeGapId('record_type_unmapped', 'Order__c', 'RecordTypeId', undefined, 'Trade'),
      ),
    ).toMatchObject({
      severity: 'blocking',
      rows: 1,
      detail: { mapTo: ['Retail', 'Trade', 'Wholesale'] },
      decisions: ['map_record_type', 'exclude_object', 'ignore'],
    });
  });

  it('still reports a gap the user chose to ignore, marked so', async () => {
    const { deps } = fakeOrgs();
    const ignored = forgeGapId('required_field_missing', 'Order__c', 'Region__c');

    const { summary } = await run(deps, {
      ...OPTIONS,
      dryRun: true,
      decisions: { ignoredGaps: [ignored] },
    });

    expect(gapOf(summary, ignored)?.detail).toMatchObject({ ignored: true });
  });

  it('reports no gap on a real run', async () => {
    const { deps } = fakeOrgs();

    const { summary } = await run(deps, OPTIONS);

    expect(summary.gaps).toBeUndefined();
    expect(summary.dryRun).toBeUndefined();
  });
});

describe('ForgeExecutor, the user’s decisions about the rows', () => {
  it('writes a picklist value as the user mapped it, for the record type the mapping names', async () => {
    const { deps, sent } = fakeOrgs();

    const { summary } = await run(deps, {
      ...OPTIONS,
      decisions: {
        picklistValueMappings: [
          { object: 'Order__c', field: 'Status__c', recordType: 'Retail', from: 'Old', to: 'Open' },
        ],
      },
    });

    const orders = sent.filter((s) => s.object === 'Order__c').map((s) => s.row['Status__c']);
    // Retail's "Old" goes as "Open"; Trade keeps "Old", which it allows.
    expect(orders).toEqual(['Open', 'Open', 'Old']);
    expect(summary.picklistValuesChanged).toBeUndefined();
    expect(summary.decisionsApplied).toEqual([
      {
        kind: 'map_value',
        objectApiName: 'Order__c',
        field: 'Status__c',
        recordType: 'Retail',
        from: 'Old',
        to: 'Open',
        rows: 1,
      },
    ]);
  });

  it('leaves a value out when the user mapped it to nothing', async () => {
    const { deps, sent } = fakeOrgs();

    const { summary } = await run(deps, {
      ...OPTIONS,
      decisions: {
        picklistValueMappings: [{ object: 'Order__c', field: 'Status__c', from: 'Old', to: null }],
      },
    });

    const orders = sent.filter((s) => s.object === 'Order__c').map((s) => 'Status__c' in s.row);
    expect(orders).toEqual([false, true, false]);
    expect(summary.decisionsApplied).toEqual([
      expect.objectContaining({ kind: 'leave_empty', field: 'Status__c', from: 'Old', rows: 2 }),
    ]);
  });

  it('gives a default to a field the rows leave empty, and cuts a text to the target’s length', async () => {
    const { deps, sent } = fakeOrgs();

    const { summary } = await run(deps, {
      ...OPTIONS,
      decisions: {
        defaultValues: [{ object: 'Order__c', field: 'Region__c', value: 'North' }],
        truncateFields: [{ object: 'Order__c', field: 'Name' }],
      },
    });

    const orders = sent.filter((s) => s.object === 'Order__c').map((s) => s.row);
    expect(orders.map((row) => row['Region__c'])).toEqual(['North', 'North', 'North']);
    expect(orders.map((row) => row['Name'])).toEqual(['Longe', 'O2', 'O3']);
    expect(summary.decisionsApplied).toEqual([
      { kind: 'set_default', objectApiName: 'Order__c', field: 'Region__c', to: 'North', rows: 3 },
      { kind: 'truncate', objectApiName: 'Order__c', field: 'Name', rows: 1 },
    ]);
  });

  it('applies the decisions in a simulation too, and finds no gap they settle', async () => {
    const { deps } = fakeOrgs();

    const { summary } = await run(deps, {
      ...OPTIONS,
      dryRun: true,
      decisions: {
        defaultValues: [{ object: 'Order__c', field: 'Region__c', value: 'North' }],
        truncateFields: [{ object: 'Order__c', field: 'Name' }],
      },
    });

    expect(deps.insertRecords).not.toHaveBeenCalled();
    expect(
      gapOf(summary, forgeGapId('required_field_missing', 'Order__c', 'Region__c')),
    ).toBeUndefined();
    expect(gapOf(summary, forgeGapId('value_too_long', 'Order__c', 'Name'))).toBeUndefined();
    expect(summary.decisionsApplied?.map((d) => d.kind)).toEqual(['set_default', 'truncate']);
  });

  it('writes a source record type as the target one the user chose, and as the default when told', async () => {
    const { deps, sent } = fakeOrgs();

    const { summary } = await run(deps, {
      ...OPTIONS,
      decisions: {
        recordTypeMappings: [
          { object: 'Order__c', from: 'Retail', to: 'Wholesale' },
          { object: 'Order__c', from: 'Trade', to: null },
        ],
      },
    });

    const orders = sent.filter((s) => s.object === 'Order__c').map((s) => s.row);
    expect(orders.map((row) => row['RecordTypeId'])).toEqual([
      TARGET_WHOLESALE,
      TARGET_WHOLESALE,
      undefined,
    ]);
    // Wholesale keeps "Old": no value of the Retail rows is changed.
    expect(orders.map((row) => row['Status__c'])).toEqual(['Old', 'Open', 'Old']);
    expect(summary.decisionsApplied).toEqual([
      {
        kind: 'map_record_type',
        objectApiName: 'Order__c',
        from: 'Retail',
        to: 'Wholesale',
        rows: 2,
      },
      { kind: 'map_record_type', objectApiName: 'Order__c', from: 'Trade', rows: 1 },
    ]);
  });

  it('says a record type decision the orgs cannot back, and applies none of it', async () => {
    const { deps, sent } = fakeOrgs();

    const { summary } = await run(deps, {
      ...OPTIONS,
      decisions: { recordTypeMappings: [{ object: 'Order__c', from: 'Retail', to: 'Missing' }] },
    });

    expect(sent.filter((s) => s.object === 'Order__c')[0]?.row['RecordTypeId']).toBe(TARGET_RETAIL);
    expect(summary.errors).toContainEqual(
      expect.objectContaining({
        objectApiName: 'Order__c',
        failedCount: 0,
        samples: [
          {
            recordSummary: '(record type Retail → Missing)',
            messages: [
              'The decision was not applied: the target has no Order__c record type named Missing.',
            ],
          },
        ],
      }),
    );
  });
});

describe('ForgeExecutor, the rows the user chose to hold back', () => {
  const RETAIL_OLD = forgeGapId('picklist_value_refused', 'Order__c', 'Status__c', 'Retail', 'Old');
  const USD = forgeGapId('currency_inactive', 'Order__c', 'CurrencyIsoCode', undefined, 'USD');

  it('holds back the rows holding the value, for the record type the gap names, and writes the others', async () => {
    const { deps, sent } = fakeOrgs();

    const { summary, events } = await run(deps, {
      ...OPTIONS,
      decisions: { skippedRows: [{ object: 'Order__c', gapId: RETAIL_OLD }] },
    });

    // The Retail order holding "Old" stays out; the Trade one holding it,
    // which Trade allows, goes as read.
    const orders = sent.filter((s) => s.object === 'Order__c').map((s) => s.row['Name']);
    expect(orders).toEqual(['O2', 'O3']);
    expect(summary.failedCount).toBe(0);
    expect(summary.decisionsApplied).toEqual([
      {
        kind: 'skip_rows',
        objectApiName: 'Order__c',
        field: 'Status__c',
        recordType: 'Retail',
        from: 'Old',
        rows: 1,
      },
    ]);
    expect(events.map((e) => e.message)).toContain(
      'Order__c: 1 record held back, as decided on the gaps',
    );
  });

  it('holds back the rows of a currency the target does not hold active', async () => {
    const { deps, sent } = fakeOrgs();

    const { summary } = await run(deps, {
      ...OPTIONS,
      decisions: { skippedRows: [{ object: 'Order__c', gapId: USD }] },
    });

    expect(sent.filter((s) => s.object === 'Order__c').map((s) => s.row['Name'])).toEqual([
      'Longer than five',
      'O2',
    ]);
    expect(summary.decisionsApplied).toEqual([
      expect.objectContaining({
        kind: 'skip_rows',
        field: 'CurrencyIsoCode',
        from: 'USD',
        rows: 1,
      }),
    ]);
  });

  it('holds them back in a simulation too, where the gap they settle is found no more', async () => {
    const { deps } = fakeOrgs();

    const { summary } = await run(deps, {
      ...OPTIONS,
      dryRun: true,
      decisions: { ...REGION_GIVEN, skippedRows: [{ object: 'Order__c', gapId: RETAIL_OLD }] },
    });

    // The account and one order: the order holding a code the target holds is
    // linked to its record.
    expect(summary.wouldInsertCount).toBe(2);
    expect(summary.linkedCount).toBe(1);
    expect(gapOf(summary, RETAIL_OLD)).toBeUndefined();
  });

  it('holds back nothing for a gap whose rows are not exactly those holding its value', async () => {
    // A dependent value goes in on the rows whose controlling value allows
    // it, and a rehearsal's refusal judged a sample: neither names the rows.
    const { deps, sent } = fakeOrgs();

    const { summary } = await run(deps, {
      ...OPTIONS,
      decisions: {
        skippedRows: [
          {
            object: 'Order__c',
            gapId: forgeGapId('dependent_value_invalid', 'Order__c', 'Status__c', undefined, 'Old'),
          },
          {
            object: 'Order__c',
            gapId: forgeGapId('rehearsal_refusal', 'Order__c', undefined, undefined, 'X'),
          },
        ],
      },
    });

    expect(sent.filter((s) => s.object === 'Order__c')).toHaveLength(3);
    expect(summary.decisionsApplied).toBeUndefined();
  });

  it('writes nothing of an object whose every row is held back, and fails none of them', async () => {
    const { deps, sent } = fakeOrgs();

    const { summary } = await run(deps, {
      ...OPTIONS,
      decisions: {
        skippedRows: [
          { object: 'Order__c', gapId: RETAIL_OLD },
          {
            object: 'Order__c',
            gapId: forgeGapId('picklist_value_absent', 'Order__c', 'Status__c', undefined, 'Open'),
          },
          { object: 'Order__c', gapId: USD },
        ],
      },
    });

    expect(sent.filter((s) => s.object === 'Order__c')).toEqual([]);
    expect(summary.failedCount).toBe(0);
    expect(summary.successCount).toBe(1);
    expect(summary.decisionsApplied?.reduce((sum, d) => sum + d.rows, 0)).toBe(3);
  });
});

describe('ForgeExecutor, rows a call may have written', () => {
  it('keeps, per object, the rows of a call whose answer never came back', async () => {
    const { deps } = fakeOrgs();
    deps.insertRecords.mockImplementation(async (_org, object, rows) => {
      if (object === 'Order__c') {
        throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
      }
      return rows.map(() => ({ id: id('001', 900), success: true, errors: [] }));
    });

    const { summary } = await run(deps, OPTIONS);

    expect(summary.mayHaveBeenWritten).toEqual([
      { objectApiName: 'Order__c', sourceIds: [id('a01', 1), id('a01', 2), id('a01', 3)] },
    ]);
    // Failed, and none of them among what the run created.
    expect(summary.failedCount).toBe(3);
    expect(summary.createdByObject).toEqual([{ objectApiName: 'Account', sourceIds: [ACCOUNT] }]);
  });

  it('keeps none when every call was answered', async () => {
    const { deps } = fakeOrgs();

    const { summary } = await run(deps, OPTIONS);

    expect(summary.mayHaveBeenWritten).toBeUndefined();
  });
});

describe('ForgeExecutor, a package’s record type beside the org’s own of the same DeveloperName', () => {
  // The source's Trade orders go in, here, with a record type package `ns`
  // installed, which carries the DeveloperName of the org's own Retail. The
  // describe calls both "Retail": only the RecordType rows, by id, say which
  // is the package's.
  const PACKAGED = SOURCE_TRADE;
  const TARGET_PACKAGED = TARGET_TRADE;
  const row = (Id: string, DeveloperName: string, NamespacePrefix: string | null) => ({
    Id,
    SobjectType: 'Order__c',
    DeveloperName,
    NamespacePrefix,
  });
  const SOURCE_ROWS = [row(SOURCE_RETAIL, 'Retail', null), row(PACKAGED, 'Retail', 'ns')];

  /**
   * The orgs of {@link fakeOrgs}, the source with both record types, the
   * target with the org's own Retail and Wholesale — and the package's when
   * `packageInTarget` — and the mapping built from both orgs' rows as a run
   * is handed it.
   */
  function namespacedOrgs({ packageInTarget }: { packageInTarget: boolean }) {
    const orgs = fakeOrgs();
    const targetRows = [
      row(TARGET_RETAIL, 'Retail', null),
      row(TARGET_WHOLESALE, 'Wholesale', null),
      ...(packageInTarget ? [row(TARGET_PACKAGED, 'Retail', 'ns')] : []),
    ];
    const answer = orgs.deps.queryRecords.getMockImplementation()!;
    orgs.deps.queryRecords.mockImplementation(async (org: string, soql: string) => {
      if (soql === RECORD_TYPE_NAMES_SOQL) return org === 'tgt' ? targetRows : SOURCE_ROWS;
      return answer(org, soql);
    });
    orgs.deps.describeObject.mockImplementation(async (org: string, object: string) => {
      if (object !== 'Order__c') return { keyPrefix: '001', recordTypes: [] };
      return org === 'tgt'
        ? {
            keyPrefix: 'a01',
            recordTypes: [
              recordType(TARGET_RETAIL, 'Retail'),
              recordType(TARGET_WHOLESALE, 'Wholesale'),
              ...(packageInTarget ? [recordType(TARGET_PACKAGED, 'Retail')] : []),
            ],
          }
        : {
            keyPrefix: 'a01',
            recordTypes: [recordType(SOURCE_RETAIL, 'Retail'), recordType(PACKAGED, 'Retail')],
          };
    });
    const info = (r: ReturnType<typeof row>) => ({
      id: r.Id,
      name: r.DeveloperName,
      developerName: r.DeveloperName,
      namespacePrefix: r.NamespacePrefix,
      sobjectType: r.SobjectType,
    });
    const recordTypeMappings = new RecordTypeMapper().buildMapping(
      SOURCE_ROWS.map(info),
      targetRows.map(info),
    );
    return { ...orgs, options: { ...OPTIONS, recordTypeMappings } };
  }

  const sentTypes = (sent: Array<{ object: string; row: Record<string, unknown> }>) =>
    sent.filter((s) => s.object === 'Order__c').map((s) => s.row['RecordTypeId']);

  it('writes each with its own counterpart when both orgs have both', async () => {
    const { deps, sent, options } = namespacedOrgs({ packageInTarget: true });

    await run(deps, options);

    expect(sentTypes(sent)).toEqual([TARGET_RETAIL, TARGET_RETAIL, TARGET_PACKAGED]);
  });

  it('never writes the package’s with the org’s own, holds the object back for it, and offers its gap under its namespaced name', async () => {
    const { deps, sent, options } = namespacedOrgs({ packageInTarget: false });

    const { summary } = await run(deps, { ...options, dryRun: true });
    const real = await run(deps, options);

    expect(
      gapOf(
        summary,
        forgeGapId('record_type_unmapped', 'Order__c', 'RecordTypeId', undefined, 'ns__Retail'),
      ),
    ).toMatchObject({
      severity: 'blocking',
      rows: 1,
      detail: { mapTo: ['Retail', 'Wholesale'] },
      decisions: ['map_record_type', 'exclude_object', 'ignore'],
    });
    // Unmapped, the package's order would go with the source's id, which no
    // record type of the target carries and the target refuses: the object is
    // held back whole before any of it is sent, as for a record type closed
    // to the user, with the change to make.
    expect(sentTypes(sent)).toEqual([]);
    expect(real.summary.errors).toContainEqual(
      expect.objectContaining({
        objectApiName: 'Order__c',
        stage: 'scope',
        failedCount: 3,
        samples: [
          {
            recordSummary: 'RecordType=ns__Retail (1 record)',
            messages: [
              expect.stringMatching(
                /^RECORD_TYPE_UNMAPPED: 1 Order__c record uses record type ns__Retail \(Retail\), which has no active Order__c record type of that API name in the target org\./,
              ),
            ],
          },
        ],
      }),
    );
  });

  it('counts the object held back at its gate, for a record type the target has none of', async () => {
    const { deps, sent, options } = namespacedOrgs({ packageInTarget: false });
    const gates: ForgeWriteBoundary[] = [];

    await run(deps, { ...options, beforeWrite: async (boundary) => void gates.push(boundary) });

    const plan = writePlanOf(gates[0]?.objects ?? []);
    expect(plan.objects.map(({ objectApiName }) => objectApiName)).not.toContain('Order__c');
    expect(plan.leftOut?.recordTypeNotInTarget).toEqual([{ objectApiName: 'Order__c', rows: 3 }]);
    expect(plan.leftOut?.heldBack).toEqual([]);
    expect(sentTypes(sent)).toEqual([]);
  });

  it('writes the package’s record type where a decision naming it `ns__Retail` says', async () => {
    const { deps, sent, options } = namespacedOrgs({ packageInTarget: false });

    const { summary } = await run(deps, {
      ...options,
      decisions: {
        recordTypeMappings: [{ object: 'Order__c', from: 'ns__Retail', to: 'Wholesale' }],
      },
    });

    expect(sentTypes(sent)).toEqual([TARGET_RETAIL, TARGET_RETAIL, TARGET_WHOLESALE]);
    expect(summary.decisionsApplied).toEqual([
      {
        kind: 'map_record_type',
        objectApiName: 'Order__c',
        from: 'ns__Retail',
        to: 'Wholesale',
        rows: 1,
      },
    ]);
  });

  it('applies a decision naming a bare Retail both record types carry to the org’s own', async () => {
    const { deps, sent, options } = namespacedOrgs({ packageInTarget: true });

    const { summary } = await run(deps, {
      ...options,
      decisions: { recordTypeMappings: [{ object: 'Order__c', from: 'Retail', to: 'Wholesale' }] },
    });

    // The org's own Retail goes where the decision says; the package's keeps its own.
    expect(sentTypes(sent)).toEqual([TARGET_WHOLESALE, TARGET_WHOLESALE, TARGET_PACKAGED]);
    expect(JSON.stringify(summary.errors)).not.toContain('was not applied');
  });

  it('maps and holds back by a decision taken on the org’s own Retail its rows alone, the package’s going as read', async () => {
    // The org's own Retail refuses Old, which the package's Retail keeps:
    // Review offers the gap of the first, under its bare name. A real run
    // took the decision for the package's rows too, and wrote its order with
    // New, or held it back, while nobody had decided anything of them.
    const ownRefusesOld = forgeGapId(
      'picklist_value_refused',
      'Order__c',
      'Status__c',
      'Retail',
      'Old',
    );
    const decided: Array<NonNullable<ExecuteOptions['decisions']>> = [
      {
        ...REGION_GIVEN,
        picklistValueMappings: [
          { object: 'Order__c', field: 'Status__c', recordType: 'Retail', from: 'Old', to: 'New' },
        ],
      },
      { ...REGION_GIVEN, skippedRows: [{ object: 'Order__c', gapId: ownRefusesOld }] },
    ];
    const statuses: unknown[][] = [];
    for (const decisions of decided) {
      const { deps, sent, options } = namespacedOrgs({ packageInTarget: true });
      await run(deps, { ...options, decisions });
      statuses.push(
        sent
          .filter((s) => s.object === 'Order__c')
          .map((s) => [s.row['RecordTypeId'], s.row['Status__c']]),
      );
    }

    expect(statuses).toEqual([
      [
        [TARGET_RETAIL, 'New'],
        [TARGET_RETAIL, 'Open'],
        [TARGET_PACKAGED, 'Old'],
      ],
      [
        [TARGET_RETAIL, 'Open'],
        [TARGET_PACKAGED, 'Old'],
      ],
    ]);
  });

  it('leaves the package’s unmapped Retail undecided by an ignore kept under the bare name the org’s own carries', async () => {
    // The source's own Retail goes in as the target's own, and has no gap:
    // the read holds the package's alone. An ignore kept before namespaces,
    // under the bare name, is the org's own's as the run names it, and said
    // the package's "left as it is", which nobody had decided.
    const { deps, options } = namespacedOrgs({ packageInTarget: false });
    const unmapped = (name: string) =>
      forgeGapId('record_type_unmapped', 'Order__c', 'RecordTypeId', undefined, name);

    const { summary } = await run(deps, {
      ...options,
      dryRun: true,
      decisions: { ...REGION_GIVEN, ignoredGaps: [unmapped('Retail')] },
    });

    const ids = (summary.gaps ?? []).map((gap) => gap.id);
    const packaged = gapOf(summary, unmapped('ns__Retail'));
    expect(ids).not.toContain(unmapped('Retail'));
    expect(packaged).toMatchObject({ severity: 'blocking', rows: 1 });
    expect(packaged?.detail).toMatchObject({ sameDeveloperName: ['Retail'] });
    expect(packaged?.detail?.['ignored']).toBeUndefined();
    expect(packaged && ignoredGapEntry([unmapped('Retail')], packaged, ids)).toBeUndefined();
  });

  it('leaves the package’s refused value undecided by a decision kept under the bare name of the org’s own Retail, which takes the value', async () => {
    // The target's own Retail takes Open, which the package's refuses: the
    // read holds the package's gap of Open alone. Held back or mapped under
    // the bare name, as a template kept it before namespaces, the run applies
    // it to the org's own rows alone and sends the package's order with
    // Open; Review read the decision as the package's gap's, and said it
    // decided.
    const ownOpen = forgeGapId('picklist_value_refused', 'Order__c', 'Status__c', 'Retail', 'Open');
    const packagedOpen = forgeGapId(
      'picklist_value_refused',
      'Order__c',
      'Status__c',
      'ns__Retail',
      'Open',
    );
    const mapping = {
      object: 'Order__c',
      field: 'Status__c',
      recordType: 'Retail',
      from: 'Open',
      to: 'New',
    };
    const skipped = { object: 'Order__c', gapId: ownOpen };
    const decided: Array<NonNullable<ExecuteOptions['decisions']>> = [
      { ...REGION_GIVEN, skippedRows: [skipped] },
      { ...REGION_GIVEN, picklistValueMappings: [mapping] },
    ];
    const found: Array<{ ids: string[]; gap: ExecutionSummary['gaps'] }> = [];
    for (const decisions of decided) {
      const { deps, options } = namespacedOrgs({ packageInTarget: true });
      const answer = deps.queryRecords.getMockImplementation()!;
      deps.queryRecords.mockImplementation(async (org: string, soql: string) =>
        org === 'src' && soql.includes(' FROM Order__c')
          ? selectRows({ Order__c: [...SOURCE.Order__c, order(4, PACKAGED, 'Open')] }, soql)
          : answer(org, soql),
      );
      const { summary } = await run(deps, { ...options, dryRun: true, decisions });
      const ids = (summary.gaps ?? []).map((gap) => gap.id);
      found.push({ ids, gap: summary.gaps?.filter((gap) => gap.id === packagedOpen) });
    }

    for (const { ids, gap } of found) {
      expect(ids).not.toContain(ownOpen);
      expect(gap).toEqual([
        expect.objectContaining({
          recordType: 'ns__Retail',
          rows: 1,
          detail: expect.objectContaining({ sameDeveloperName: ['Retail'] }),
        }),
      ]);
    }
    const [held, mapped] = found;
    expect(skippedRowsEntry([skipped], held.gap![0], held.ids)).toBeUndefined();
    expect(picklistMappingEntry([mapping], mapped.gap![0], mapped.ids)).toBeUndefined();
  });
});

describe('ForgeExecutor, a simulation of the rows the target refuses for a field it requires', () => {
  const OPPORTUNITY = id('006', 1);
  const MEMBER = id('00q', 1);
  const SOURCE_OWNER = id('005', 1);

  const opportunityFields: FieldInfo[] = [field('Id'), field('Name', { type: 'string' })];
  /**
   * An opportunity team member, as both orgs describe it: its user is
   * required, and a user is never copied, so the lookup goes empty.
   */
  const memberFields: FieldInfo[] = [
    field('Id'),
    field('OpportunityId', { isReference: true, referenceTo: ['Opportunity'], nillable: false }),
    field('UserId', { isReference: true, referenceTo: ['User'], nillable: false }),
    field('TeamMemberRole', { type: 'picklist' }),
  ];
  const graph: ForgeGraph = {
    nodes: [node('Opportunity', 0), node('OpportunityTeamMember', 1)],
    edges: [
      {
        sourceObject: 'Opportunity',
        targetObject: 'OpportunityTeamMember',
        relationshipName: 'OpportunityTeamMembers',
        type: 'lookup',
      },
    ],
    totalRecords: 2,
    estimatedSizeMB: 0,
    estimatedDurationSeconds: 0,
  };
  const source: Record<string, FakeRow[]> = {
    Opportunity: [{ Id: OPPORTUNITY, Name: 'Deal 05' }],
    OpportunityTeamMember: [
      {
        Id: MEMBER,
        OpportunityId: OPPORTUNITY,
        UserId: SOURCE_OWNER,
        TeamMemberRole: 'Opportunity Owner',
      },
    ],
  };

  /** Both orgs, the target refusing a member without its user as a real org refused it. */
  function teamOrgs() {
    let next = 0;
    const deps = {
      describeFields: vi.fn(async (_org: string, object: string) =>
        object === 'Opportunity' ? opportunityFields : memberFields,
      ),
      queryRecords: vi.fn(async (org: string, soql: string) =>
        org === 'src' ? selectRows(source, soql) : [],
      ),
      insertRecords: vi.fn(async (_org: string, object: string, rows: Record<string, unknown>[]) =>
        rows.map((row): InsertResult => {
          if (object === 'OpportunityTeamMember' && !row['UserId']) {
            return {
              id: '',
              success: false,
              errors: ['REQUIRED_FIELD_MISSING: Required fields are missing: [UserId]'],
            };
          }
          next++;
          return { id: id('006', 100 + next), success: true, errors: [] };
        }),
      ),
      updateRecords: vi.fn(async () => []),
      upsertRecords: vi.fn(async () => []),
      describeObject: vi.fn(async (_org: string, object: string): Promise<TargetObjectInfo> => ({
        keyPrefix: object === 'Opportunity' ? '006' : '00q',
        recordTypes: [],
      })),
    } satisfies ForgeExecutorDeps;
    return deps;
  }

  const options: ExecuteOptions = {
    rootRecordId: OPPORTUNITY,
    rootObjectApiName: 'Opportunity',
  };
  const execute = (deps: ForgeExecutorDeps, more: Partial<ExecuteOptions>) =>
    new ForgeExecutor(deps).execute(graph, 'src', 'tgt', () => {}, { ...options, ...more });
  const refused = (summary: ExecutionSummary) =>
    summary.errors.find((error) => error.objectApiName === 'OpportunityTeamMember');

  it('holds back, in a dry run as in the real run, a member whose user the target has no counterpart of, where it said all would be inserted', async () => {
    // Run for real with Team Selling on, the clone of an opportunity had its
    // team member refused, REQUIRED_FIELD_MISSING [UserId], and its dry run
    // had said it would be inserted, nothing refused. The user is none the
    // target has — not the opportunity's owner, which the source does not
    // say here, nor one a mapping gives — so neither sends it.
    const real = await execute(teamOrgs(), {});
    const dry = await execute(teamOrgs(), { dryRun: true });

    const why = [
      "Not written: UserId names a user the target has no counterpart of: a team member and a split go in for the opportunity's owner, which is the owner of its copy in the target, for a user an owner mapping gives, or for a user of the same id the target holds active.",
    ];
    expect(real.successCount).toBe(1);
    expect(real.failedCount).toBe(1);
    expect(refused(real)).toMatchObject({ failedCount: 1, attemptedCount: 0 });
    expect(refused(real)?.samples[0]?.messages).toEqual(why);
    expect(dry.wouldInsertCount).toBe(1);
    expect(dry.failedCount).toBe(1);
    expect(refused(dry)).toMatchObject({ failedCount: 1, attemptedCount: 0 });
    expect(refused(dry)?.samples[0]?.messages).toEqual(why);
    // The gap a decision can close, as for any field the target requires.
    expect(
      gapOf(dry, forgeGapId('required_field_missing', 'OpportunityTeamMember', 'UserId')),
    ).toMatchObject({ severity: 'blocking', rows: 1 });
  });

  it('counts the row as would be inserted once a decision gives the field a value', async () => {
    const dry = await execute(teamOrgs(), {
      dryRun: true,
      decisions: {
        defaultValues: [{ object: 'OpportunityTeamMember', field: 'UserId', value: id('005', 9) }],
      },
    });

    expect(dry.wouldInsertCount).toBe(2);
    expect(dry.failedCount).toBe(0);
  });
});

describe('ForgeExecutor, a relation of a contact the run sends without its account', () => {
  const ROOT = id('001', 11);
  const ELSEWHERE = id('001', 12);
  const KEY = id('003', 11);
  const FAR = id('003', 12);
  const DIRECT = id('07k', 11);
  const INDIRECT = id('07k', 12);

  /** What the target answered to the relation of a contact without an account, at the gate. */
  const PRIVATE_REFUSAL =
    "INVALID_CROSS_REFERENCE_KEY: You can't associate a private contact with an account. [ContactId]";

  const FIELDS: Record<string, FieldInfo[]> = {
    Account: [field('Id'), field('Name', { type: 'string', length: 255 })],
    Contact: [
      field('Id'),
      field('LastName', { type: 'string', length: 80 }),
      field('AccountId', { isReference: true, referenceTo: ['Account'], nillable: true }),
      field('Ext__c', { type: 'string', length: 20, unique: true, externalId: true }),
      field('Badge__c', { type: 'string', length: 20, unique: true }),
    ],
    AccountContactRelation: [
      field('Id'),
      field('AccountId', { isReference: true, referenceTo: ['Account'], nillable: false }),
      field('ContactId', { isReference: true, referenceTo: ['Contact'], nillable: false }),
      field('IsDirect', { type: 'boolean', createable: false }),
    ],
  };

  const RELATIONS: ForgeGraph = {
    nodes: [node('Account', 0), node('Contact', 1), node('AccountContactRelation', 2)],
    edges: [
      {
        sourceObject: 'Account',
        targetObject: 'Contact',
        relationshipName: 'Contacts',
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
    totalRecords: 5,
    estimatedSizeMB: 0,
    estimatedDurationSeconds: 0,
  };

  /**
   * The source of a clone of the account `ROOT`: a relation of it to a
   * contact whose account is another, outside the clone — and, when
   * `direct`, a contact of its own with the direct relation the platform
   * wrote with it.
   */
  function source(direct: boolean): Record<string, FakeRow[]> {
    return {
      Account: [
        { Id: ROOT, Name: 'Root' },
        { Id: ELSEWHERE, Name: 'Elsewhere' },
      ],
      Contact: [
        ...(direct ? [{ Id: KEY, LastName: 'Key', AccountId: ROOT }] : []),
        { Id: FAR, LastName: 'Far', AccountId: ELSEWHERE },
      ],
      AccountContactRelation: [
        ...(direct ? [{ Id: DIRECT, AccountId: ROOT, ContactId: KEY, IsDirect: true }] : []),
        { Id: INDIRECT, AccountId: ROOT, ContactId: FAR, IsDirect: false },
      ],
    };
  }

  /**
   * A source holding `tables`, and a target that refuses as Salesforce does:
   * a field its describe will not let a user write, and the relation of a
   * contact it holds without an account, in the words the org answered. A
   * contact it takes with its account gets its direct relation from it.
   */
  function relationOrgs(tables: Record<string, FakeRow[]>, target: Record<string, FakeRow[]>) {
    const sent: Record<string, Array<Record<string, unknown>>> = {};
    let next = Object.values(target).reduce((count, rows) => count + rows.length, 0);
    const prefix: Record<string, string> = {
      Account: '001',
      Contact: '003',
      AccountContactRelation: '07k',
    };
    /** The refusal of a row holding a unique value a record of the target, not `self`, holds. */
    const duplicateOf = (
      object: string,
      row: Record<string, unknown>,
      self?: FakeRow,
    ): InsertResult | undefined => {
      for (const unique of (FIELDS[object] ?? []).filter((f) => f.unique === true)) {
        const value = row[unique.name];
        if (typeof value !== 'string' || value === '') continue;
        const holder = (target[object] ?? []).find(
          (held) => held !== self && held[unique.name] === value,
        );
        if (!holder) continue;
        return {
          id: '',
          success: false,
          errors: [
            `DUPLICATE_VALUE: duplicate value found: ${unique.name} duplicates value on record with id: ${String(holder['Id'])}`,
          ],
        };
      }
      return undefined;
    };
    const deps = {
      describeFields: vi.fn(
        async (_org: string, object: string) => FIELDS[object] ?? [field('Id')],
      ),
      queryRecords: vi.fn(async (org: string, soql: string) => {
        // A table read whole: every row of it; page by page, in the order of its ids.
        const whole = /^SELECT .+ FROM (\w+)$/.exec(soql);
        if (org === 'src' && / ORDER BY /.test(soql)) {
          const statement = parseSoql(soql);
          return selectFrom(tables[statement.object] ?? [], statement);
        }
        if (org === 'src') return whole ? [...(tables[whole[1]] ?? [])] : selectRows(tables, soql);
        return soql.includes(' WHERE ') ? selectRows(target, soql) : [];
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
              { fake: 'contacts' },
            );
            if (refusal) {
              return {
                id: '',
                success: false,
                errors: [`${refusal.statusCode}: ${refusal.message}`],
              };
            }
            if (object === 'AccountContactRelation') {
              const contact = target['Contact'].find((held) => held['Id'] === row['ContactId']);
              if (typeof contact?.['AccountId'] !== 'string') {
                return { id: '', success: false, errors: [PRIVATE_REFUSAL] };
              }
            }
            const duplicate = duplicateOf(object, row);
            if (duplicate) return duplicate;
            const created = id(prefix[object] ?? 'a00', 100 + ++next);
            (target[object] ??= []).push({ ...(row as FakeRow), Id: created });
            const account = row['AccountId'];
            if (object === 'Contact' && typeof account === 'string') {
              target['AccountContactRelation'].push({
                Id: id('07k', 100 + ++next),
                AccountId: account,
                ContactId: created,
                IsDirect: true,
              });
            }
            return { id: created, success: true, errors: [] };
          }),
      ),
      updateRecords: vi.fn(async (_org: string, _object: string, rows: Record<string, unknown>[]) =>
        rows.map((row) => ({ id: String(row['Id']), success: true, errors: [] })),
      ),
      // An upsert writes over the record its key matches, which keeps what
      // the row does not send — its account among them —, or creates one.
      upsertRecords: vi.fn(
        async (
          _org: string,
          object: string,
          key: string,
          rows: Record<string, unknown>[],
        ): Promise<InsertResult[]> =>
          rows.map((row) => {
            (sent[`${object} upsert`] ??= []).push(row);
            const held = (target[object] ??= []).find((record) => record[key] === row[key]);
            // A unique value another record holds refuses the upsert as it
            // refuses an insert, naming that record.
            const duplicate = duplicateOf(object, row, held);
            if (duplicate) return duplicate;
            if (held) {
              Object.assign(held, row);
              return { id: String(held['Id']), success: true, created: false, errors: [] };
            }
            const created = id(prefix[object] ?? 'a00', 100 + ++next);
            target[object].push({ ...(row as FakeRow), Id: created });
            return { id: created, success: true, created: true, errors: [] };
          }),
      ),
    } satisfies ForgeExecutorDeps;
    return { deps, sent, target };
  }

  /** A target that holds nothing yet. */
  function emptyTarget(): Record<string, FakeRow[]> {
    return { Account: [], Contact: [], AccountContactRelation: [] };
  }

  /**
   * A clone of the account `ROOT` and what it reaches; of whole tables, the
   * accounts held to it by a filter, when `wholeTables`.
   */
  async function cloneRoot(
    tables: Record<string, FakeRow[]>,
    dryRun: boolean,
    wholeTables = false,
    target: Record<string, FakeRow[]> = emptyTarget(),
    more: ExecuteOptions = {},
  ) {
    const orgs = relationOrgs(tables, target);
    const events: ForgeProgressEvent[] = [];
    const summary = await new ForgeExecutor(orgs.deps).execute(
      RELATIONS,
      'src',
      'tgt',
      (event) => events.push(event),
      wholeTables
        ? { objectSoqlFilters: { Account: "Name = 'Root'" }, dryRun, ...more }
        : { rootRecordId: ROOT, rootObjectApiName: 'Account', dryRun, ...more },
    );
    return { ...orgs, summary, events };
  }

  const relationErrors = (summary: ExecutionSummary) =>
    summary.errors.filter((error) => error.objectApiName === 'AccountContactRelation');
  const lineOf = (events: readonly ForgeProgressEvent[]) =>
    events.filter((event) => event.objectName === 'AccountContactRelation').at(-1)?.message;

  /** The words the dry run and the run hold such a relation back with. */
  const HELD = [
    `Not written: its contact goes in without its account, outside the clone, and the target refuses the relation of a contact without an account (INVALID_CROSS_REFERENCE_KEY: You can't associate a private contact with an account). Add its Account to the clone: ${ELSEWHERE}.`,
  ];

  it('is written of a contact a filter left out and the run brought along, which goes in with the account the run wrote, in the dry run as in the run', async () => {
    // Brought along with none of its lookups, the contact went in without the
    // account just cloned, and the target refused its relation.
    const tables = source(true);
    tables['AccountContactRelation'] = tables['AccountContactRelation'].slice(0, 1);
    const more: ExecuteOptions = {
      objectSoqlFilters: { Contact: "LastName = 'Nobody'" },
      expandOrphanParents: true,
    };
    const dry = await cloneRoot(tables, true, false, undefined, more);
    const real = await cloneRoot(tables, false, false, undefined, more);

    expect(real.sent['Contact']).toEqual([
      { LastName: 'Key', AccountId: real.target['Account'][0]['Id'] },
    ]);
    expect(real.target['AccountContactRelation']).toHaveLength(1);
    for (const { summary } of [dry, real]) {
      expect(relationErrors(summary)).toEqual([]);
      expect(summary.failedCount).toBe(0);
    }
    expect(lineOf(real.events)).toContain('1 written by the platform with their contact');
    expect(lineOf(dry.events)).toContain('1 would be written by the platform with their contact');
  });

  it('is held back, in the dry run as in the run, of a contact the run brought along whose own account is outside the clone', async () => {
    // Asked before the contact was brought along, the relation was said to be
    // inserted, and the target refused it.
    const brought: ExecuteOptions = {
      objectSoqlFilters: { Contact: "LastName = 'Nobody'" },
      expandOrphanParents: true,
    };
    const dry = await cloneRoot(source(false), true, false, undefined, brought);
    const real = await cloneRoot(source(false), false, false, undefined, brought);

    expect(real.sent['Contact']).toEqual([{ LastName: 'Far' }]);
    expect(real.sent['AccountContactRelation'] ?? []).toEqual([]);
    for (const { summary, events } of [dry, real]) {
      expect(summary.failedCount).toBe(1);
      expect(relationErrors(summary)).toEqual([
        expect.objectContaining({
          stage: 'scope',
          failedCount: 1,
          samples: [{ recordSummary: 'ContactId → Contact (1 record)', messages: HELD }],
        }),
      ]);
      expect(lineOf(events)).toContain(
        'Held back AccountContactRelation, nothing written, 1 failed: every record is a relation',
      );
    }
    expect(
      gapOf(dry.summary, forgeGapId('private_contact', 'AccountContactRelation', 'ContactId')),
    ).toMatchObject({ rows: 1, detail: { accountsToAdd: 1 } });
  });

  it('is held back beside the relation of another brought along with its account, which the platform writes, in a run of whole tables', async () => {
    const brought: ExecuteOptions = {
      objectSoqlFilters: { Account: "Name = 'Root'", Contact: "LastName = 'Nobody'" },
      expandOrphanParents: true,
    };
    const dry = await cloneRoot(source(true), true, true, undefined, brought);
    const real = await cloneRoot(source(true), false, true, undefined, brought);

    expect(real.sent['AccountContactRelation'] ?? []).toEqual([]);
    expect(real.target['AccountContactRelation']).toHaveLength(1);
    for (const { summary, events } of [dry, real]) {
      expect(summary.failedCount).toBe(1);
      expect(relationErrors(summary)[0]?.samples).toEqual([
        { recordSummary: 'ContactId → Contact (1 record)', messages: HELD },
      ]);
      expect(lineOf(events)).toContain(
        ', 1 failed, 1 of them held back, their contact without an account in the target',
      );
    }
  });

  it('is counted refused by the dry run, with why and a gap, where it said the relation would be inserted', async () => {
    // Run for real, the dry run said "Simulated AccountContactRelation: 1
    // would be inserted, 0 failed" and "gaps: none found"; the run wrote the
    // contact without its account, then the target refused the relation.
    const dry = await cloneRoot(source(false), true);

    expect(dry.deps.insertRecords).not.toHaveBeenCalled();
    expect(dry.summary.wouldInsertCount).toBe(2);
    expect(dry.summary.failedCount).toBe(1);
    expect(lineOf(dry.events)).toBe(
      'Held back AccountContactRelation, nothing written, 1 failed: every record is a relation ' +
        'of a contact without an account in the target, which refuses it. Objects that cannot ' +
        'be written without it will be skipped.',
    );
    expect(relationErrors(dry.summary)).toEqual([
      expect.objectContaining({
        stage: 'scope',
        failedCount: 1,
        attemptedCount: 0,
        samples: [{ recordSummary: 'ContactId → Contact (1 record)', messages: HELD }],
      }),
    ]);
    expect(
      gapOf(dry.summary, forgeGapId('private_contact', 'AccountContactRelation', 'ContactId')),
    ).toMatchObject({
      severity: 'blocking',
      source: 'simulation',
      rows: 1,
      detail: { accountsToAdd: 1 },
      decisions: ['exclude_object', 'ignore'],
    });
  });

  it('is held back by the run with the dry run’s words, never sent for the target to refuse', async () => {
    const dry = await cloneRoot(source(false), true);
    const real = await cloneRoot(source(false), false);

    // The contact goes in, without its account; its relation goes nowhere.
    expect(real.sent['Contact']).toEqual([{ LastName: 'Far' }]);
    expect(real.sent['AccountContactRelation'] ?? []).toEqual([]);
    // No refusal of the target's among them: what the run says is the dry run's.
    expect(relationErrors(real.summary).map((error) => error.stage)).toEqual(['scope']);
    expect(real.summary.successCount).toBe(2);
    expect(real.summary.failedCount).toBe(1);
    expect(relationErrors(real.summary)).toEqual(relationErrors(dry.summary));
    expect(lineOf(real.events)).toBe(lineOf(dry.events));
  });

  it('is left out of what the gate counts, and said beside it, in the dry run as in the run, which writes as many records', async () => {
    // Counted, it held the run to --max-total and to the target's storage for
    // a row it never sent: "3 record(s)" where the run wrote 2.
    for (const dryRun of [true, false]) {
      let shown: ForgeWriteBoundary | undefined;
      const { summary } = await cloneRoot(source(false), dryRun, false, undefined, {
        beforeWrite: async (boundary) => {
          shown = boundary;
        },
      });

      const plan = writePlanOf(shown?.objects ?? []);
      expect(plan.totalRows).toBe(2);
      expect(dryRun ? summary.wouldInsertCount : summary.successCount).toBe(2);
      expect(leftOutLines(plan.leftOut)).toEqual([
        '  not counted: AccountContactRelation, 1 record(s) held back: their contact goes in ' +
          'without its account, outside the clone, and the target refuses the relation of a ' +
          'contact without an account',
      ]);
    }
  });

  it('says it held back beside the relations it writes, in the dry run as in a run of whole tables', async () => {
    // A clone of whole tables, the accounts held to one by a filter: the
    // direct relation of that account's own contact goes in with it; the
    // other is held back, and the line counts it apart. A scoped clone of an
    // account with contacts reads no relation of another account's contact.
    const dry = await cloneRoot(source(true), true, true);
    const real = await cloneRoot(source(true), false, true);

    for (const { summary, events } of [dry, real]) {
      expect(summary.failedCount).toBe(1);
      expect(lineOf(events)).toContain(
        ', 1 failed, 1 of them held back, their contact without an account in the target',
      );
      expect(relationErrors(summary)[0]?.samples).toEqual([
        { recordSummary: 'ContactId → Contact (1 record)', messages: HELD },
      ]);
    }
    expect(real.sent['AccountContactRelation'] ?? []).toEqual([]);
  });

  it('holds back, in the dry run as in the run, the relation of a contact linked to the copy without an account a run before left', async () => {
    // Run twice, the second clone linked its contact to the first's copy by a
    // unique value written as read: the dry run said the relation would be
    // inserted, and the target refused it, the contact it held having no
    // account. Given an account in the target, the relation goes.
    const tables = source(false);
    tables['Contact'] = [{ Id: FAR, LastName: 'Far', AccountId: ELSEWHERE, Ext__c: 'X-1' }];
    const target = emptyTarget();
    const first = await cloneRoot(tables, false, false, target);
    const copy = String(target['Contact'][0]?.['Id']);

    const dry = await cloneRoot(tables, true, false, target);
    const second = await cloneRoot(tables, false, false, target);

    const linked = [
      `Not written: its contact is one the target held already without an account, and the target refuses the relation of a contact without an account (INVALID_CROSS_REFERENCE_KEY: You can't associate a private contact with an account). Give the target's contact an account first: ${copy}.`,
    ];
    expect(first.summary.failedCount).toBe(1);
    for (const { summary } of [dry, second]) {
      expect(summary.linkedCount).toBe(1);
      expect(summary.failedCount).toBe(1);
      expect(relationErrors(summary)).toEqual([
        expect.objectContaining({
          stage: 'scope',
          samples: [{ recordSummary: 'ContactId → Contact (1 record)', messages: linked }],
        }),
      ]);
    }
    expect(second.sent['AccountContactRelation'] ?? []).toEqual([]);
    expect(lineOf(second.events)).toBe(lineOf(dry.events));
    expect(
      gapOf(dry.summary, forgeGapId('private_contact', 'AccountContactRelation', 'ContactId'))
        ?.detail,
    ).toEqual({ targetContactsWithoutAccount: 1 });

    // The issue the words give: the target's contact given an account.
    const held = target['Contact'][0];
    if (held) held['AccountId'] = String(target['Account'][0]?.['Id']);
    const third = await cloneRoot(tables, false, false, target);

    expect(third.summary.failedCount).toBe(0);
    expect(third.sent['AccountContactRelation']).toHaveLength(1);
  });

  it('lets go, in the dry run as in the run, the relation of a contact an upsert writes over in a target that holds it with an account', async () => {
    // Upserted into a sandbox copied from the source, the contact is the
    // target's, which keeps its account: the run sends the relation. Counted
    // created, the dry run had held it back, partial for a run that ended clean.
    const tables = source(false);
    tables['Contact'] = [{ Id: FAR, LastName: 'Far', AccountId: ELSEWHERE, Ext__c: 'X-1' }];
    const sandbox = (): Record<string, FakeRow[]> => ({
      ...emptyTarget(),
      Account: [{ Id: id('001', 900), Name: 'Elsewhere' }],
      Contact: [{ Id: id('003', 900), LastName: 'Far', AccountId: id('001', 900), Ext__c: 'X-1' }],
    });

    const dry = await cloneRoot(tables, true, false, sandbox(), { upsertMode: 'auto' });
    const real = await cloneRoot(tables, false, false, sandbox(), { upsertMode: 'auto' });

    expect(dry.summary.failedCount).toBe(0);
    expect(
      gapOf(dry.summary, forgeGapId('private_contact', 'AccountContactRelation', 'ContactId')),
    ).toBeUndefined();
    expect(real.sent['Contact upsert']).toHaveLength(1);
    expect(real.summary.failedCount).toBe(0);
    expect(real.sent['AccountContactRelation']).toHaveLength(1);
  });

  it.each<[string, boolean, ExecuteOptions]>([
    ['a clone from a record, the contact read for its relation', false, {}],
    ['a clone of whole tables read whole', true, {}],
    ['a clone of whole tables read page by page', true, { stream: {} }],
  ])(
    'says, in %s that upserts, that the contacts would be upserted on their key, never inserted',
    async (_, wholeTables, more) => {
      // Run for real against a target holding the contact under its key, the
      // dry run said "Contact: 1 more record(s) would be inserted", and the
      // run "0 succeeded, 1 updated through their external id".
      const tables = source(false);
      tables['Contact'] = [{ Id: FAR, LastName: 'Far', AccountId: ELSEWHERE, Ext__c: 'X-1' }];
      const sandbox = (): Record<string, FakeRow[]> => ({
        ...emptyTarget(),
        Contact: [{ Id: id('003', 900), LastName: 'Far', Ext__c: 'X-1' }],
      });

      const dry = await cloneRoot(tables, true, wholeTables, sandbox(), {
        upsertMode: 'auto',
        ...more,
      });

      const said = dry.events
        .filter((event) => event.objectName === 'Contact')
        .map((event) => event.message ?? '');
      const upserted =
        '1 more record(s) would be upserted on Ext__c (inserted, or updated where the target holds the value)';
      expect(
        said.filter((line) => /[1-9]\d* (more )?record\(s\) would be inserted/.test(line)),
      ).toEqual([]);
      expect(
        said.some((line) => line.includes(wholeTables ? upserted.replace('more ', '') : upserted)),
      ).toBe(true);
      expect(said.at(-1)).toBe(
        'Simulated Contact: 1 would be upserted on Ext__c (inserted, or updated where the ' +
          'target holds the value), 0 failed',
      );
      // Of all it counts, the contact alone goes by a key.
      expect(dry.summary.wouldUpsertCount).toBe(1);
      expect(dry.summary.wouldInsertCount).toBeGreaterThan(1);
    },
  );

  it('says, of the contacts it reads by id for relations no node of them holds, that they would be upserted on their key', async () => {
    // Contact is no node of the graph: the contact of the relation is read by
    // id, as a record the relation cannot be written without.
    const tables = source(false);
    tables['Contact'] = [{ Id: FAR, LastName: 'Far', AccountId: ELSEWHERE, Ext__c: 'X-1' }];
    const withoutContacts: ForgeGraph = {
      ...RELATIONS,
      nodes: RELATIONS.nodes.filter((n) => n.objectApiName !== 'Contact'),
      edges: RELATIONS.edges.filter(
        (e) => e.sourceObject !== 'Contact' && e.targetObject !== 'Contact',
      ),
    };
    const orgs = relationOrgs(tables, emptyTarget());
    const events: ForgeProgressEvent[] = [];
    await new ForgeExecutor(orgs.deps).execute(
      withoutContacts,
      'src',
      'tgt',
      (event) => events.push(event),
      { rootRecordId: ROOT, rootObjectApiName: 'Account', dryRun: true, upsertMode: 'auto' },
    );

    const said = events
      .filter((event) => event.objectName === 'Contact')
      .map((event) => event.message ?? '');
    expect(said[0]).toBe(
      '[dry-run] Contact: 1 record(s) would be upserted on Ext__c (inserted, or updated where ' +
        'the target holds the value), which the AccountContactRelation records cannot be written ' +
        'without: read by id, nothing read under them',
    );
  });

  it('holds back, in the dry run as in the run that upserts, the relation of a contact linked by a unique value to a target contact without an account', async () => {
    // Upserted by its External ID, which the target holds no contact under,
    // the contact is refused for a unique badge the target holds, and linked
    // to that contact, which has no account. Asked by the upsert's key, the
    // dry run found nothing and promised the relation the run held back.
    const tables = source(false);
    tables['Contact'] = [
      { Id: FAR, LastName: 'Far', AccountId: ELSEWHERE, Ext__c: 'X-1', Badge__c: 'B-1' },
    ];
    const badged = (): Record<string, FakeRow[]> => ({
      ...emptyTarget(),
      Contact: [{ Id: id('003', 900), LastName: 'Far', Badge__c: 'B-1' }],
    });

    const dry = await cloneRoot(tables, true, false, badged(), { upsertMode: 'auto' });
    const real = await cloneRoot(tables, false, false, badged(), { upsertMode: 'auto' });

    const linked = [
      `Not written: its contact is one the target held already without an account, and the target refuses the relation of a contact without an account (INVALID_CROSS_REFERENCE_KEY: You can't associate a private contact with an account). Give the target's contact an account first: ${id('003', 900)}.`,
    ];
    expect(real.sent['Contact upsert']).toHaveLength(1);
    expect(real.sent['AccountContactRelation'] ?? []).toEqual([]);
    for (const { summary } of [dry, real]) {
      expect(summary.linkedCount).toBe(1);
      expect(summary.failedCount).toBe(1);
      expect(relationErrors(summary)[0]?.samples).toEqual([
        { recordSummary: 'ContactId → Contact (1 record)', messages: linked },
      ]);
    }
  });
});

describe('ForgeExecutor, the dry run of a table read page by page that upserts', () => {
  const KEYED: Record<string, FieldInfo[]> = {
    Contact: [
      field('Id'),
      field('LastName', { type: 'string', length: 80 }),
      // An External ID that is not unique: Salesforce lets one be so.
      field('Key__c', { type: 'string', length: 20, externalId: true }),
    ],
  };
  const CONTACTS: ForgeGraph = {
    nodes: [node('Contact', 0)],
    edges: [],
    totalRecords: 2,
    estimatedSizeMB: 0,
    estimatedDurationSeconds: 0,
  };

  /** A source of `contacts`, and a target holding one under the key `K-1`, which upserts and inserts. */
  function keyedOrgs(contacts: FakeRow[]) {
    const target: FakeRow[] = [{ Id: id('003', 900), LastName: 'Held', Key__c: 'K-1' }];
    const sent: Record<string, number> = {};
    let next = 0;
    const deps = {
      describeFields: vi.fn(async (_org: string, object: string) => KEYED[object] ?? [field('Id')]),
      queryRecords: vi.fn(async (org: string, soql: string) => {
        const statement = parseSoql(soql);
        return selectFrom(org === 'src' ? contacts : target, statement).map((row) => ({ ...row }));
      }),
      insertRecords: vi.fn(async (_org: string, _object: string, rows: Record<string, unknown>[]) =>
        rows.map((row) => {
          sent['insert'] = (sent['insert'] ?? 0) + 1;
          const created = id('003', 100 + ++next);
          target.push({ ...(row as FakeRow), Id: created });
          return { id: created, success: true, errors: [] };
        }),
      ),
      upsertRecords: vi.fn(
        async (_org: string, _object: string, key: string, rows: Record<string, unknown>[]) =>
          rows.map((row): InsertResult => {
            sent['upsert'] = (sent['upsert'] ?? 0) + 1;
            const held = target.find((record) => record[key] === row[key]);
            if (held) {
              Object.assign(held, row);
              return { id: String(held['Id']), success: true, created: false, errors: [] };
            }
            const created = id('003', 100 + ++next);
            target.push({ ...(row as FakeRow), Id: created });
            return { id: created, success: true, created: true, errors: [] };
          }),
      ),
    } satisfies ForgeExecutorDeps;
    return { deps, sent, target };
  }

  async function run(contacts: FakeRow[], dryRun: boolean) {
    const orgs = keyedOrgs(contacts.map((row) => ({ ...row })));
    const events: ForgeProgressEvent[] = [];
    await new ForgeExecutor(orgs.deps).execute(
      CONTACTS,
      'src',
      'tgt',
      (event) => events.push(event),
      { dryRun, upsertMode: 'auto', stream: { pageSize: 1 } },
    );
    const said = events.filter((e) => e.objectName === 'Contact').map((e) => e.message ?? '');
    return { ...orgs, said };
  }

  const ONE = { Id: id('003', 1), LastName: 'One', Key__c: 'K-1' };

  it.each<[string, FakeRow]>([
    ['empty on a row of its second page', { Id: id('003', 2), LastName: 'Two', Key__c: null }],
    ['the same on two pages', { Id: id('003', 2), LastName: 'Two', Key__c: 'K-1' }],
  ])(
    'says its rows would be inserted, as its run inserts them, when the key is %s',
    async (_, second) => {
      // Judged on each page alone, the dry run said "2 would be upserted on
      // Key__c"; its run judged the key on the whole table, inserted both
      // rows, and the target held its record twice.
      const dry = await run([ONE, second], true);
      const real = await run([ONE, second], false);

      expect(real.sent).toEqual({ insert: 2 });
      expect(dry.said.filter((line) => line.includes('upserted'))).toEqual([]);
      expect(dry.said.at(-1)).toBe('Simulated Contact: 2 would be inserted, 0 failed');
    },
  );

  it('says its rows would be upserted on the key, as its run upserts them, when the key is unique over the table', async () => {
    const two = { Id: id('003', 2), LastName: 'Two', Key__c: 'K-2' };
    const dry = await run([ONE, two], true);
    const real = await run([ONE, two], false);

    expect(real.sent).toEqual({ upsert: 2 });
    expect(dry.said.at(-1)).toBe(
      'Simulated Contact: 2 would be upserted on Key__c (inserted, or updated where the target ' +
        'holds the value), 0 failed',
    );
  });
});

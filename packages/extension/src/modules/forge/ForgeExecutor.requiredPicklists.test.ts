/**
 * A clone of records whose value a list the target requires does not hold: an
 * opportunity whose stage was taken off the list since.
 *
 * Run between two scratch orgs, the clone took the stage out itself, the
 * target refused the opportunity for want of one (`REQUIRED_FIELD_MISSING:
 * Required fields are missing: [StageName]`), and what hung from it was lost.
 */

import { describe, it, expect, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import { ForgeExecutor } from './ForgeExecutor.js';
import type {
  ExecuteOptions,
  FieldInfo,
  ForgeExecutorDeps,
  ForgeProgressEvent,
  InsertResult,
  TargetObjectInfo,
} from './ForgeExecutor.js';
import type { RecordTypePicklists } from '../../core/metadata/recordTypePicklists.js';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** A fake id: the object's prefix, then a counter. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const DEAL = id('006', 1);
const RETIRED = 'Qualified out';
const STAGES = ['Prospecting', 'Qualification', 'Closed Won'];
/** A record type of opportunities in the source, and the target's of its name. */
const SOURCE_RETAIL = id('012', 1);
const TARGET_RETAIL = id('012', 101);

const field = (name: string, overrides: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: name !== 'Id',
  isReference: false,
  ...overrides,
});

const FIELDS_OF: Record<string, FieldInfo[]> = {
  Opportunity: [
    field('Id'),
    field('Name', { nillable: false }),
    // As an org describes it: any value is taken, and one is required.
    field('StageName', {
      type: 'picklist',
      restrictedPicklist: false,
      nillable: false,
      picklistValues: STAGES,
    }),
  ],
  Visit__c: [
    field('Id'),
    field('Name'),
    field('Deal__c', { isReference: true, referenceTo: ['Opportunity'], nillable: false }),
  ],
};
const RECORD_TYPE = field('RecordTypeId', { isReference: true, referenceTo: ['RecordType'] });

const node = (objectApiName: string, level: number): ForgeGraphNode => ({
  objectApiName,
  recordCount: 1,
  fieldCount: 3,
  status: 'idle',
  progress: 0,
  included: true,
  piiFields: [],
  anonymizeFields: [],
  level,
  successCount: 0,
  failureCount: 0,
  errors: [],
  createableFieldCount: 2,
  estimatedSizeMB: 0,
  estimatedApiCalls: 1,
  batchStrategy: 'auto',
});

const GRAPH: ForgeGraph = {
  nodes: [node('Opportunity', 0), node('Visit__c', 1)],
  edges: [
    {
      sourceObject: 'Opportunity',
      targetObject: 'Visit__c',
      relationshipName: 'Visits__r',
      type: 'lookup',
    },
  ],
  totalRecords: 2,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

/** What the target refuses a record with, `undefined` for one it takes. */
function refusalOf(object: string, row: Record<string, unknown>): string | undefined {
  const missing = FIELDS_OF[object]
    .filter(({ name, nillable }) => nillable === false && !row[name])
    .map(({ name }) => name);
  return missing.length > 0
    ? `REQUIRED_FIELD_MISSING: Required fields are missing: [${missing.join(', ')}]`
    : undefined;
}

/**
 * A source that holds an opportunity on `stage` with a visit under it, and a
 * target that refuses, as Salesforce does, a record without a field it
 * requires — with record types of opportunities when `keeps` says the stages
 * the one of this one keeps.
 */
function fakeOrgs(stage: string, keeps?: readonly string[]) {
  const deal: FakeRow = { Id: DEAL, Name: 'Fleet renewal', StageName: stage };
  if (keeps) deal['RecordTypeId'] = SOURCE_RETAIL;
  const source: Record<string, FakeRow[]> = {
    Opportunity: [deal],
    Visit__c: [{ Id: id('a01', 1), Name: 'V-1', Deal__c: DEAL }],
  };
  const sent: Array<Record<string, unknown>> = [];
  const deps = {
    describeFields: vi.fn(async (_org: string, object: string) => [
      ...(FIELDS_OF[object] ?? []),
      ...(keeps && object === 'Opportunity' ? [RECORD_TYPE] : []),
    ]),
    queryRecords: vi.fn(async (org: string, soql: string) =>
      org === 'src' ? selectRows(source, soql) : [],
    ),
    describeObject: vi.fn(async (_org: string, object: string): Promise<TargetObjectInfo> => ({
      keyPrefix: object === 'Opportunity' ? '006' : 'a01',
      recordTypes: [],
    })),
    recordTypePicklists: vi.fn(
      async (): Promise<RecordTypePicklists> =>
        new Map([['StageName', { values: keeps ?? [], defaultValue: null }]]),
    ),
    insertRecords: vi.fn(
      async (
        _org: string,
        object: string,
        rows: Record<string, unknown>[],
      ): Promise<InsertResult[]> =>
        rows.map((row) => {
          sent.push(row);
          const refusal = refusalOf(object, row);
          return refusal
            ? { id: '', success: false, errors: [refusal] }
            : { id: id(object === 'Opportunity' ? '006' : 'a01', 900), success: true, errors: [] };
        }),
    ),
  } satisfies ForgeExecutorDeps;
  return { deps, sent };
}

const OPTIONS: ExecuteOptions = {
  rootRecordId: DEAL,
  rootObjectApiName: 'Opportunity',
  recordTypeMappings: [
    { sourceId: SOURCE_RETAIL, targetId: TARGET_RETAIL, developerName: 'Retail' },
  ],
};

/**
 * The same orgs, the target's list one that refuses a stage off it, and the
 * record type it gives an opportunity that names none taking `takes` alone,
 * which only its refusal tells.
 */
function refusingOffItsType(stage: string, takes: readonly string[]) {
  const orgs = fakeOrgs(stage);
  const { describeFields, insertRecords } = orgs.deps;
  const errorOf = (statusCode: string, message: string): InsertResult => ({
    id: '',
    success: false,
    errors: [`${statusCode}: ${message}`],
    errorDetails: [{ statusCode, message, fields: ['StageName'] }],
  });
  const given = {
    recordTypeId: TARGET_RETAIL,
    developerName: 'Retail',
    name: 'Retail',
    available: true,
    active: true,
    master: false,
    defaultRecordTypeMapping: true,
  };
  const deps = {
    ...orgs.deps,
    describeFields: vi.fn(async (org: string, object: string) => [
      ...(await describeFields(org, object)).map((each) =>
        each.name === 'StageName' ? { ...each, restrictedPicklist: true } : each,
      ),
      ...(org === 'tgt' && object === 'Opportunity' ? [RECORD_TYPE] : []),
    ]),
    describeObject: vi.fn(async (_org: string, object: string): Promise<TargetObjectInfo> => ({
      keyPrefix: object === 'Opportunity' ? '006' : 'a01',
      recordTypes: object === 'Opportunity' ? [given] : [],
    })),
    recordTypePicklists: vi.fn(
      async (): Promise<RecordTypePicklists> =>
        new Map([['StageName', { values: ['Qualification', 'Closed Won'], defaultValue: null }]]),
    ),
    insertRecords: vi.fn(async (org: string, object: string, rows: Record<string, unknown>[]) => {
      const answers = await insertRecords(org, object, rows);
      return rows.map((row, i): InsertResult => {
        if (object !== 'Opportunity') return answers[i];
        const { StageName } = row;
        if (StageName === undefined) {
          return errorOf('REQUIRED_FIELD_MISSING', 'Required fields are missing: [StageName]');
        }
        return takes.includes(String(StageName))
          ? answers[i]
          : errorOf(
              'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
              `bad value for restricted picklist field: ${String(StageName)}`,
            );
      });
    }),
  } satisfies ForgeExecutorDeps;
  return { deps, sent: orgs.sent };
}

async function run(deps: ForgeExecutorDeps, options: ExecuteOptions = {}) {
  const events: ForgeProgressEvent[] = [];
  const summary = await new ForgeExecutor(deps).execute(
    GRAPH,
    'src',
    'tgt',
    (event) => events.push(event),
    { ...OPTIONS, ...options },
  );
  const line = events.filter((e) => e.objectName === 'Opportunity').at(-1)?.message ?? '';
  return { summary, line };
}

const CHANGED = {
  objectApiName: 'Opportunity',
  field: 'StageName',
  reason: 'not-in-target',
  values: [RETIRED],
  rows: 1,
  replacedBy: 'Prospecting',
  replacement: 'first',
};

describe('ForgeExecutor, a value a list the target requires does not hold', () => {
  it('writes the record with the first value of the list, says so, and writes what hangs from it', async () => {
    const { deps, sent } = fakeOrgs(RETIRED);

    const { summary, line } = await run(deps);

    expect(sent[0]).toEqual({ Name: 'Fleet renewal', StageName: 'Prospecting' });
    expect(sent[1]).toMatchObject({ Name: 'V-1', Deal__c: id('006', 900) });
    expect(summary).toMatchObject({ successCount: 2, failedCount: 0, errors: [] });
    expect(summary.picklistValuesChanged).toEqual([CHANGED]);
    expect(line).toBe(
      'Completed Opportunity: 1 succeeded, 0 failed, picklist values not written as read: ' +
        `StageName on 1 row: "${RETIRED}" not a value of the field in the target, replaced by ` +
        '"Prospecting", the first value of its list: the field is required and has no default there',
    );
  });

  it('takes the first value its record type keeps, read once and only for a value the list does not hold', async () => {
    const retired = fakeOrgs(RETIRED, ['Qualification', 'Closed Won']);
    const { summary } = await run(retired.deps);

    expect(retired.sent[0]).toEqual({
      Name: 'Fleet renewal',
      StageName: 'Qualification',
      RecordTypeId: TARGET_RETAIL,
    });
    expect(summary.picklistValuesChanged).toEqual([
      { ...CHANGED, recordType: 'Retail', replacedBy: 'Qualification' },
    ]);
    expect(retired.deps.recordTypePicklists.mock.calls).toEqual([
      ['tgt', 'Opportunity', TARGET_RETAIL],
    ]);

    // A stage the target lists goes as read, whatever its record type keeps.
    const listed = fakeOrgs('Closed Won', ['Qualification']);
    const asRead = await run(listed.deps);
    expect(listed.sent[0]).toMatchObject({ StageName: 'Closed Won' });
    expect(asRead.summary.picklistValuesChanged).toBeUndefined();
    expect(listed.deps.recordTypePicklists).not.toHaveBeenCalled();
  });

  it('takes the default the user chose for the field over the first of the list, and counts it given', async () => {
    const { deps, sent } = fakeOrgs(RETIRED);

    const { summary } = await run(deps, {
      decisions: {
        defaultValues: [{ object: 'Opportunity', field: 'StageName', value: 'Closed Won' }],
      },
    });

    expect(sent[0]).toEqual({ Name: 'Fleet renewal', StageName: 'Closed Won' });
    expect(summary.picklistValuesChanged).toEqual([
      { ...CHANGED, replacedBy: 'Closed Won', replacement: 'decision' },
    ]);
    expect(summary.decisionsApplied).toEqual([
      {
        kind: 'set_default',
        objectApiName: 'Opportunity',
        field: 'StageName',
        to: 'Closed Won',
        rows: 1,
      },
    ]);
  });

  it.each([
    ['a dry run', true],
    ['a run', false],
  ])(
    'takes, of a record that names no type, the first value the type the target gives it takes: %s',
    async (_what, dryRun) => {
      // The list begins with a value that type refuses.
      const { deps, sent } = refusingOffItsType(RETIRED, ['Qualification', 'Closed Won']);

      const { summary } = await run(deps, { dryRun });

      expect(summary.picklistValuesChanged).toEqual([
        { ...CHANGED, replacedBy: 'Qualification', firstOf: 'record-type' },
      ]);
      expect(summary.writtenWithoutFields).toBeUndefined();
      expect(summary).toMatchObject({
        [dryRun ? 'wouldInsertCount' : 'successCount']: 2,
        failedCount: 0,
        errors: [],
      });
      expect(sent.map((row) => row['StageName'])).toEqual(
        dryRun ? [] : ['Qualification', undefined],
      );
      expect(deps.recordTypePicklists.mock.calls).toEqual([['tgt', 'Opportunity', TARGET_RETAIL]]);
    },
  );

  it('writes the record again with the first value its record type takes when the target alone tells its own is not one', async () => {
    const { deps, sent } = refusingOffItsType('Prospecting', ['Qualification', 'Closed Won']);

    const { summary } = await run(deps);

    expect(sent.map((row) => row['StageName'])).toEqual([
      'Prospecting',
      undefined,
      'Qualification',
      undefined,
    ]);
    expect(sent.at(-1)).toMatchObject({ Name: 'V-1', Deal__c: id('006', 900) });
    expect(summary).toMatchObject({ successCount: 2, failedCount: 0, errors: [] });
    expect(summary.writtenWithoutFields).toEqual([
      {
        objectApiName: 'Opportunity',
        rows: 1,
        fields: [
          {
            field: 'StageName',
            refusedBy: 'restricted-picklist',
            reason:
              'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Prospecting',
            rows: 1,
            replacedWith: 'Qualification',
            firstOf: 'record-type',
          },
        ],
      },
    ]);
  });

  it('leaves the record refused, and says each way it went, when that value is refused too', async () => {
    const { deps, sent } = refusingOffItsType('Prospecting', []);

    const { summary } = await run(deps);

    expect(sent.filter((row) => row['Name'] === 'Fleet renewal')).toHaveLength(3);
    expect(summary).toMatchObject({ successCount: 0, failedCount: 2 });
    expect(summary.writtenWithoutFields).toBeUndefined();
    const refusal =
      'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field:';
    expect(summary.errors[0]?.samples[0].messages).toEqual([
      `${refusal} Qualification`,
      `Sent again without StageName after the first refusal: ${refusal} Prospecting`,
      'Sent again with StageName set to "Qualification" after the second refusal: ' +
        'REQUIRED_FIELD_MISSING: Required fields are missing: [StageName]',
    ]);
  });

  it('counts it written in a simulation too, and offers no decision that would leave the field empty', async () => {
    const { deps } = fakeOrgs(RETIRED);

    const { summary } = await run(deps, { dryRun: true });

    expect(deps.insertRecords).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ wouldInsertCount: 2, failedCount: 0 });
    expect(summary.picklistValuesChanged).toEqual([CHANGED]);
    expect(summary.gaps).toEqual([
      expect.objectContaining({
        kind: 'picklist_value_refused',
        severity: 'warning',
        objectApiName: 'Opportunity',
        field: 'StageName',
        value: RETIRED,
        detail: {
          reason: 'not-in-target',
          allowed: [...STAGES].sort(),
          replacement: 'Prospecting',
        },
        decisions: ['map_value', 'skip_rows', 'exclude_object', 'ignore'],
        defaultDecision: 'map_value',
      }),
    ]);
  });
});

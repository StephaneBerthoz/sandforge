import { describe, expect, it, vi } from 'vitest';
import type { ObjectDescribeResult } from './SchemaScanner.js';
import type { DescribedTargetField } from './autopilotPicklists.js';
import { picklistReadsOf, planPicklistLines, readPlanPicklists } from './planPicklists.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const TYPE = { source: '012000000000001AAA', target: '012000000000002AAA' };

const picklist = (
  name: string,
  values: string[],
  more: Partial<DescribedTargetField> = {},
): DescribedTargetField => ({
  name,
  type: 'picklist',
  createable: true,
  nillable: true,
  restrictedPicklist: true,
  picklistValues: values.map((value) => ({ value, active: true })),
  ...more,
});

const sourceOf = (...names: string[]) => ({
  objectDescribes: new Map(
    ['Case', 'EmailMessage'].map((object) => [
      object,
      { fields: names.map((name) => ({ name })) } as unknown as ObjectDescribeResult,
    ]),
  ),
});

const CASES = [
  { Id: '500000000000001AAA', Level__c: 'Urgent', Reason__c: 'Gone' },
  { Id: '500000000000002AAA', Level__c: 'Low', Reason__c: null },
];

/** Reads the picklists of `rows` into a target that describes `fields`. */
const read = (
  fields: DescribedTargetField[],
  rows: Record<string, unknown>[] | Error = CASES,
  more: Partial<Parameters<typeof readPlanPicklists>[2]> &
    Parameters<typeof readPlanPicklists>[0] = {},
) => {
  const { recordTypeMappings, recordTypePicklists, describeRecordTypes, ...of } = more;
  const rowsOf = vi.fn(async () => {
    if (rows instanceof Error) throw rows;
    return rows.map((row) => ({ ...row }));
  });
  return readPlanPicklists(
    {
      ...(recordTypeMappings ? { recordTypeMappings } : {}),
      ...(recordTypePicklists ? { recordTypePicklists } : {}),
      ...(describeRecordTypes ? { describeRecordTypes } : {}),
    },
    { rowsOf },
    {
      objects: ['Case'],
      targetFields: async () => fields,
      scan: sourceOf('Level__c', 'Reason__c', 'RecordTypeId'),
      rules: [],
      ...of,
    },
  ).then((said) => ({ ...said, rowsOf }));
};

describe('readPlanPicklists', () => {
  it('counts per field the values the target does not take, and the records it refuses for one', async () => {
    const { list, refused, rowsOf } = await read(
      [
        picklist('Level__c', [], { nillable: false }),
        picklist('Reason__c', ['Late']),
        picklist('Target_Only__c', []),
      ],
      [CASES[0], { ...CASES[1], Level__c: null }],
    );

    expect(rowsOf).toHaveBeenCalledExactlyOnceWith('Case', ['Level__c', 'Reason__c']);
    expect(list).toEqual({
      changes: [
        {
          objectApiName: 'Case',
          field: 'Level__c',
          reason: 'not-in-target',
          values: ['Urgent'],
          rows: 1,
        },
        {
          objectApiName: 'Case',
          field: 'Reason__c',
          reason: 'not-in-target',
          values: ['Gone'],
          rows: 1,
        },
      ],
    });
    expect(refused.get('Case')).toEqual({
      ids: new Set(['500000000000001']),
      fields: [
        {
          objectApiName: 'Case',
          field: 'Level__c',
          type: 'picklist',
          reason: 'valueNotInTarget',
          records: 1,
        },
      ],
    });
    expect(planPicklistLines(list, 'TGT')).toEqual([
      'picklist values TGT does not take, which the run does not write as read:',
      '  Case.Level__c on 1 row: "Urgent" not a value of the field in the target, left out',
      '  Case.Reason__c on 1 row: "Gone" not a value of the field in the target, left out',
    ]);
  });

  it('says the first value of the list a required field with no default goes in with, and refuses no record for it', async () => {
    const { list, refused } = await read([
      picklist('Level__c', ['High', 'Low'], { nillable: false }),
      picklist('Reason__c', ['Late', 'Gone']),
    ]);

    expect(list.changes).toEqual([
      {
        objectApiName: 'Case',
        field: 'Level__c',
        reason: 'not-in-target',
        values: ['Urgent'],
        rows: 1,
        replacedBy: 'High',
        replacement: 'first',
      },
    ]);
    expect(refused.size).toBe(0);
    expect(planPicklistLines(list, 'TGT')).toContain(
      '  Case.Level__c on 1 row: "Urgent" not a value of the field in the target, replaced by ' +
        '"High", the first value of its list: the field is required and has no default there',
    );
  });

  it('reads no record for a list the target does not restrict, a field a rule rewrites or the source lacks', async () => {
    const { list, rowsOf } = await read(
      [
        picklist('Level__c', ['High'], { restrictedPicklist: false }),
        picklist('Reason__c', ['Late']),
        picklist('Target_Only__c', ['Any']),
      ],
      CASES,
      { rules: [{ objectApiName: 'Case', fieldApiName: 'Reason__c' }] },
    );

    expect(rowsOf).not.toHaveBeenCalled();
    expect(list).toEqual({ changes: [] });
    expect(planPicklistLines(list, 'TGT')).toEqual([]);
  });

  it('reads and says nothing of the second sender of an email, which Salesforce writes itself', async () => {
    const { list, refused, rowsOf } = await read(
      [picklist('ValidatedFromAddress', ['hello@new.example.com'])],
      [{ Id: '02s000000000001AAA', ValidatedFromAddress: 'help@example.com' }],
      { objects: ['EmailMessage'], scan: sourceOf('ValidatedFromAddress') },
    );

    expect(rowsOf).not.toHaveBeenCalled();
    expect(list).toEqual({ changes: [] });
    expect(refused.size).toBe(0);
  });

  it('says a value the record type of the target does not take, and its default', async () => {
    const recordTypePicklists = vi.fn(
      async () => new Map([['Level__c', { values: ['Low'], defaultValue: 'Low' }]]),
    );
    const { list, refused } = await read(
      [
        picklist('Level__c', ['Urgent', 'Low'], { nillable: false }),
        { name: 'RecordTypeId', type: 'reference', createable: true },
      ],
      CASES.map((row) => ({ ...row, RecordTypeId: TYPE.source })),
      {
        recordTypePicklists,
        recordTypeMappings: async () => [
          { sourceId: TYPE.source, targetId: TYPE.target, developerName: 'Support' } as never,
        ],
      },
    );

    expect(recordTypePicklists).toHaveBeenCalledExactlyOnceWith('Case', TYPE.target);
    expect(list.changes).toMatchObject([
      { recordType: 'Support', values: ['Urgent'], replacedBy: 'Low', rows: 1 },
    ]);
    expect(refused.size).toBe(0);
  });

  it('says the first value of the type the target gives a record that names none, as the run writes it', async () => {
    const recordTypePicklists = vi.fn(
      async () => new Map([['Level__c', { values: ['Low', 'High'], defaultValue: null }]]),
    );
    const { list } = await read(
      [
        picklist('Level__c', ['High', 'Low'], { nillable: false }),
        { name: 'RecordTypeId', type: 'reference', createable: true },
      ],
      CASES,
      {
        recordTypePicklists,
        describeRecordTypes: async () => [
          {
            recordTypeId: TYPE.target,
            developerName: 'Support',
            name: 'Support',
            available: true,
            active: true,
            master: false,
            defaultRecordTypeMapping: true,
          },
        ],
      },
    );

    expect(recordTypePicklists).toHaveBeenCalledExactlyOnceWith('Case', TYPE.target);
    expect(planPicklistLines(list, 'TGT')).toContain(
      '  Case.Level__c on 1 row: "Urgent" not a value of the field in the target, replaced by ' +
        '"Low", the first value record type Support allows: the field is required and has no default there',
    );
  });

  it('says of which object nothing is told, and why', async () => {
    const { list } = await read([picklist('Level__c', [])], new Error('QUERY_TIMEOUT'));

    expect(list).toEqual({
      changes: [],
      notRead: [{ objectApiName: 'Case', why: 'QUERY_TIMEOUT' }],
    });
    expect(planPicklistLines(list, 'TGT')).toEqual([
      'picklist values of Case: not told, the run checks each record as it goes (QUERY_TIMEOUT)',
    ]);
  });
});

describe('picklistReadsOf', () => {
  it('counts a request a record type of an object with a restricted list, and the master’s for a dependent one and for one the target requires', async () => {
    const restricted = picklist('Level__c', ['High']);
    const typed = { name: 'RecordTypeId', type: 'reference', createable: true };
    const said: Record<string, { fields: DescribedTargetField[]; recordTypes: number }> = {
      Case: { fields: [restricted, typed], recordTypes: 3 },
      Lead: {
        fields: [picklist('Level__c', [], { restrictedPicklist: false }), typed],
        recordTypes: 2,
      },
      Asset__c: { fields: [restricted], recordTypes: 0 },
      Part__c: { fields: [{ ...restricted, controllerName: 'Kind__c' }], recordTypes: 0 },
      Must__c: { fields: [{ ...restricted, nillable: false }], recordTypes: 0 },
      Typed__c: { fields: [{ ...restricted, nillable: false }, typed], recordTypes: 2 },
      Empty__c: { fields: [restricted, typed], recordTypes: 9 },
    };

    const reads = await picklistReadsOf(
      [...Object.keys(said), 'Refused__c'].map((objectApiName) => ({
        objectApiName,
        rows: objectApiName === 'Empty__c' ? 0 : 5,
      })),
      async (name) => {
        if (!said[name]) throw new Error('INSUFFICIENT_ACCESS');
        return said[name];
      },
    );

    // Three for Case, one for Part__c, one for Must__c, three for Typed__c.
    expect(reads).toBe(8);
  });
});

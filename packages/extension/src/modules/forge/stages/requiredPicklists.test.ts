import { describe, expect, it } from 'vitest';

import type { RecordTypePicklist } from '../../../core/metadata/recordTypePicklists.js';
import type { FieldInfo } from '../ForgeExecutor.js';
import type { PicklistChange, RecordTypeValues } from './RecordTypePicklists.js';
import {
  changesOnceAnonymized,
  GivenInEmptied,
  requiredChoices,
  requiredChoicesOf,
} from './requiredPicklists.js';

const picklist = (name: string, values: string[], over: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  type: 'picklist',
  queryable: true,
  createable: true,
  isReference: false,
  nillable: false,
  restrictedPicklist: true,
  picklistValues: values,
  ...over,
});

const PATIENT = '012000000000001AAA';
const DOCTOR = '012000000000002AAA';

const recordTypes = (
  byType: Record<string, Record<string, RecordTypePicklist>>,
): Map<string, RecordTypeValues> =>
  new Map(
    Object.entries(byType).map(([id, picklists]) => [
      id,
      { recordType: id, picklists: new Map(Object.entries(picklists)) },
    ]),
  );

describe('requiredChoices', () => {
  it('gives every row the first active value of the list, whatever each held', () => {
    const choose = requiredChoices([picklist('Gender__c', ['X', 'F', 'M'])], [{}, {}]);

    expect(choose(0, 'Gender__c', { Gender__c: null })).toBe('X');
    expect(choose(1, 'Gender__c', { Gender__c: null })).toBe('X');
  });

  it('keeps to what the record type of the row allows, its default first', () => {
    const choose = requiredChoices(
      [picklist('Gender__c', ['X', 'F', 'M'])],
      [{ RecordTypeId: PATIENT }, { RecordTypeId: DOCTOR }],
      recordTypes({
        [PATIENT]: { Gender__c: { values: ['F', 'M'], defaultValue: null } },
        [DOCTOR]: { Gender__c: { values: ['F', 'M'], defaultValue: 'M' } },
      }),
    );

    expect(choose(0, 'Gender__c', { Gender__c: null })).toBe('F');
    expect(choose(1, 'Gender__c', { Gender__c: null })).toBe('M');
  });

  it('gives a dependent picklist a value its controlling field allows, emptied with it or not', () => {
    const state: RecordTypePicklist = {
      values: ['CA', 'BC', 'QC'],
      defaultValue: 'CA',
      allowedByControllingValue: new Map([
        ['US', new Set(['CA'])],
        ['CN', new Set(['BC', 'QC'])],
      ]),
    };
    const choose = requiredChoices(
      [
        picklist('State__c', ['CA', 'BC', 'QC'], { controllerName: 'Country__c' }),
        picklist('Country__c', ['CN', 'US']),
      ],
      [{ RecordTypeId: PATIENT }],
      recordTypes({
        [PATIENT]: {
          State__c: state,
          Country__c: { values: ['CN', 'US'], defaultValue: null },
        },
      }),
    );

    // Read as it is written, and before it is: the same country, a state of it.
    expect(choose(0, 'State__c', { State__c: null, Country__c: null })).toBe('BC');
    expect(choose(0, 'Country__c', { State__c: 'BC', Country__c: null })).toBe('CN');
    expect(choose(0, 'State__c', { State__c: null, Country__c: 'US' })).toBe('CA');
  });

  it('gives nothing where no value of the field is known', () => {
    const choose = requiredChoices([picklist('Gender__c', [])], [{}]);

    expect(choose(0, 'Gender__c', { Gender__c: null })).toBeUndefined();
    expect(choose(0, 'Elsewhere__c', { Elsewhere__c: null })).toBeUndefined();
  });

  it('ends on two picklists each said to depend on the other', () => {
    const choose = requiredChoices(
      [
        picklist('A__c', ['a'], { controllerName: 'B__c' }),
        picklist('B__c', ['b'], { controllerName: 'A__c' }),
      ],
      [{}],
    );

    expect(choose(0, 'A__c', { A__c: null, B__c: null })).toBe('a');
  });

  it('keeps what each row was given, with what the value is the first or the default of, and no value read', () => {
    const given = new GivenInEmptied();
    const choose = requiredChoicesOf(
      {
        targetFields: [
          picklist('Gender__c', ['X', 'F', 'M']),
          picklist('Country__c', ['CN', 'US'], { restrictedPicklist: false }),
          picklist('None__c', []),
        ],
        recordTypes: recordTypes({
          [PATIENT]: { Gender__c: { values: ['F', 'M'], defaultValue: null } },
          [DOCTOR]: { Gender__c: { values: ['F', 'M'], defaultValue: 'M' } },
        }),
        given,
      },
      [],
      [{ RecordTypeId: PATIENT, Gender__c: 'M' }, { RecordTypeId: DOCTOR }, {}],
    );
    for (const [row, field] of [
      [0, 'Gender__c'],
      [0, 'Country__c'],
      [1, 'Gender__c'],
      [2, 'None__c'],
    ] as const) {
      choose(row, field, { [field]: null });
    }

    const emptied = { reason: 'anonymized', values: [] };
    expect([...given]).toEqual([
      [
        0,
        [
          {
            ...emptied,
            field: 'Gender__c',
            replacedBy: 'F',
            replacement: 'first',
            recordType: PATIENT,
          },
          { ...emptied, field: 'Country__c', replacedBy: 'CN', replacement: 'first' },
        ],
      ],
      [
        1,
        [
          {
            ...emptied,
            field: 'Gender__c',
            replacedBy: 'M',
            replacement: 'default',
            recordType: DOCTOR,
          },
        ],
      ],
    ]);
  });
});

describe('changesOnceAnonymized', () => {
  const change = (field: string, replacedBy?: string): PicklistChange => ({
    field,
    reason: 'record-type',
    values: ['Old'],
    ...(replacedBy === undefined ? {} : { replacedBy, replacement: 'default' as const }),
  });
  const gender: PicklistChange = {
    field: 'Gender__c',
    reason: 'anonymized',
    values: [],
    replacedBy: 'F',
    replacement: 'first',
  };

  it('says of a field anonymized the value given last, and none of those read, replaced or left out', () => {
    expect(
      changesOnceAnonymized(
        [change('Gender__c', 'F'), change('Faith__c'), change('Status__c', 'New')],
        new Set(['Gender__c', 'Faith__c']),
        [gender],
      ),
    ).toEqual([change('Status__c', 'New'), gender]);
  });

  it('leaves what was changed of a row nothing anonymized, a value left out among it', () => {
    const changes = [change('Status__c', 'New'), change('Kind__c')];

    expect(changesOnceAnonymized(changes, new Set())).toEqual(changes);
  });

  it('keeps on each row of a page what is said of it, by the place it was anonymized at', () => {
    const rows = [
      { picklistChanges: [change('Gender__c', 'F'), change('Status__c', 'New')] },
      { picklistChanges: undefined },
    ];

    const said = [...new GivenInEmptied([[1, [gender]]]).keptOn(rows, new Set(['Gender__c']))];

    expect(said).toEqual([[change('Status__c', 'New')], [gender]]);
    expect(rows.map((row) => row.picklistChanges)).toEqual(said);
  });
});

import { describe, it, expect } from 'vitest';
import {
  mapCloneRecordTypes,
  mayHoldRowsBack,
  recordTypesRead,
  recordTypesWritten,
  rowsHeldBackByRecordType,
  typesHeldBack,
} from './cloneRecordTypes.js';
import type { RecordTypeAvailability } from '../../core/metadata/recordTypeAvailability.js';

const type = (
  recordTypeId: string,
  developerName: string,
  said: Partial<RecordTypeAvailability> = {},
): RecordTypeAvailability => ({
  recordTypeId,
  developerName,
  name: developerName,
  available: true,
  active: true,
  master: false,
  defaultRecordTypeMapping: false,
  ...said,
});

const SOURCE = '012S00000000001AAA';
const TARGET = '012T00000000001AAA';
const OTHER = '012T00000000002AAA';

describe('mapCloneRecordTypes', () => {
  it("gives a record the target's record type of the same API name", () => {
    const payloads = [{ RecordTypeId: SOURCE }, { RecordTypeId: SOURCE.slice(0, 15) }];

    const why = mapCloneRecordTypes(
      'Case',
      payloads,
      [type(SOURCE, 'Support')],
      [type(OTHER, 'Billing'), type(TARGET, 'Support')],
    );

    expect(payloads).toEqual([{ RecordTypeId: TARGET }, { RecordTypeId: TARGET }]);
    expect(why).toEqual([undefined, undefined]);
  });

  it('keeps an id the target knows, whatever each org names it', () => {
    const payloads = [{ RecordTypeId: SOURCE }];

    mapCloneRecordTypes(
      'Case',
      payloads,
      [type(SOURCE, 'Support')],
      [type(SOURCE, 'Renamed'), type(TARGET, 'Support')],
    );

    expect(payloads).toEqual([{ RecordTypeId: SOURCE }]);
  });

  it('sends a record on the master type without one', () => {
    const payloads = [
      { Subject: 'a', RecordTypeId: null },
      { Subject: 'b', RecordTypeId: '012000000000000AAA' },
      { Subject: 'c' },
    ];

    expect(mapCloneRecordTypes('Case', payloads, [], [type(TARGET, 'Support')])).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(payloads).toEqual([{ Subject: 'a' }, { Subject: 'b' }, { Subject: 'c' }]);
  });

  it('says why a record cannot go in: no active type of the name in the target', () => {
    const payloads = [{ RecordTypeId: SOURCE }];

    const [why] = mapCloneRecordTypes(
      'Case',
      payloads,
      [type(SOURCE, 'Support')],
      [type(TARGET, 'Support', { active: false, available: false })],
    );

    expect(why).toMatch(/^RECORD_TYPE_UNMAPPED: 1 Case record uses record type Support, /);
  });

  it('chooses none of two record types of one name', () => {
    const payloads = [{ RecordTypeId: SOURCE }];

    const [why] = mapCloneRecordTypes(
      'Case',
      payloads,
      [type(SOURCE, 'Support')],
      [type(TARGET, 'Support'), type(OTHER, 'Support')],
    );

    expect(payloads).toEqual([{ RecordTypeId: SOURCE }]);
    expect(why).toContain('RECORD_TYPE_UNMAPPED');
  });

  it('sends the ids as read to a target whose describe lists no record type', () => {
    const payloads = [{ RecordTypeId: SOURCE }];

    expect(mapCloneRecordTypes('Case', payloads, [type(SOURCE, 'Support')], [])).toEqual([
      undefined,
    ]);
    expect(payloads).toEqual([{ RecordTypeId: SOURCE }]);
  });
});

describe('rowsHeldBackByRecordType', () => {
  const held = (
    counts: Array<[string, number]>,
    source: RecordTypeAvailability[],
    target: RecordTypeAvailability[],
  ) => rowsHeldBackByRecordType('Case', new Map(counts), 10, source, target);

  it('counts the records of a type the target lacks, and names it', () => {
    expect(
      held(
        [
          [SOURCE, 7],
          ['012S00000000002AAA', 3],
        ],
        [type(SOURCE, 'Support'), type('012S00000000002AAA', 'Billing')],
        [type(TARGET, 'Support')],
      ),
    ).toEqual({
      records: 3,
      why: [
        '3 Case records use record type Billing, which has no active Case record type of that ' +
          'API name in the target org. Create or activate record type Billing on Case in the ' +
          'target org.',
      ],
    });
  });

  it('holds back every record of an object one of whose types the user cannot use there', () => {
    const closed = held(
      [[SOURCE, 7]],
      [type(SOURCE, 'Support')],
      [type(TARGET, 'Support', { available: false })],
    );
    expect(closed).toMatchObject({ records: 10, wholeObject: true });
    expect(closed?.why).toHaveLength(1);
    expect(closed?.why[0]).toContain('which the running user cannot use');
  });

  it('holds back none of types the target has, by id or by name, nor of the master type', () => {
    expect(
      held(
        [
          [SOURCE, 7],
          ['012000000000000AAA', 3],
        ],
        [type(SOURCE, 'Support')],
        [type(TARGET, 'Support')],
      ),
    ).toBeUndefined();
  });
});

describe('mayHoldRowsBack', () => {
  it('is false between two orgs of the same types, for which nothing is counted', () => {
    const same = [type(SOURCE, 'Support'), type('012000000000000AAA', 'Master', { master: true })];
    expect(mayHoldRowsBack('Case', same, same)).toBe(false);
    expect(mayHoldRowsBack('Case', [], same)).toBe(false);
  });

  it('is true once a type of the source has none in the target', () => {
    expect(mayHoldRowsBack('Case', [type(SOURCE, 'Support')], [type(OTHER, 'Billing')])).toBe(true);
  });
});

describe('recordTypesRead', () => {
  const infos = [{ ...type(SOURCE, 'Support') }];

  it('lists those of one whose records are read with the field, createable or not, and none without it', () => {
    expect(
      recordTypesRead({
        fields: [{ name: 'RecordTypeId', createable: false }],
        recordTypeInfos: infos,
      }),
    ).toMatchObject([{ recordTypeId: SOURCE, developerName: 'Support' }]);
    expect(recordTypesRead({ fields: [{ name: 'Name' }], recordTypeInfos: infos })).toEqual([]);
    expect(recordTypesRead(undefined)).toEqual([]);
  });
});

describe('recordTypesWritten', () => {
  const infos = [{ ...type(SOURCE, 'Support') }];

  it('lists none of an object no record goes in with one', () => {
    expect(recordTypesWritten(undefined)).toEqual([]);
    expect(recordTypesWritten({ fields: [{ name: 'Name' }], recordTypeInfos: infos })).toEqual([]);
    expect(
      recordTypesWritten({
        fields: [{ name: 'RecordTypeId', createable: false }],
        recordTypeInfos: infos,
      }),
    ).toEqual([]);
  });

  it('lists those of one that has the field', () => {
    expect(
      recordTypesWritten({
        fields: [{ name: 'RecordTypeId', createable: true }],
        recordTypeInfos: infos,
      }),
    ).toMatchObject([{ recordTypeId: SOURCE, developerName: 'Support' }]);
  });
});

describe('typesHeldBack', () => {
  const described = (...types: RecordTypeAvailability[]) => ({
    fields: [{ name: 'RecordTypeId', createable: true }],
    recordTypeInfos: types,
  });

  it('holds back the records of a type the target lacks, and none of one it has under any id', () => {
    const lacking = '012S00000000009AAA';
    const holdsBack = typesHeldBack(
      'Case',
      described(type(SOURCE, 'Support'), type(lacking, 'Retired')),
      described(type(TARGET, 'Support')),
    );

    expect([SOURCE, lacking, lacking].map(holdsBack)).toEqual([false, true, true]);
  });
});

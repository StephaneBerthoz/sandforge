import { describe, it, expect } from 'vitest';
import { mapCloneRecordTypes } from './cloneRecordTypes.js';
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

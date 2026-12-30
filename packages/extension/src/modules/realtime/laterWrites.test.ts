import { describe, it, expect } from 'vitest';
import { heldAfter, LaterWrites } from './laterWrites';
import type { HeldChange } from './RealtimeApplier';

const RECORD = 'Lead:00Q000000000001AA';

const held: HeldChange = {
  conflictId: `${RECORD}:3`,
  objectApiName: 'Lead',
  recordId: '00Q000000000001AA',
  replayId: 3,
  changeType: 'UPDATE',
  kind: 'upsert',
  record: { Title: 'Buyer', Company: 'Acme', Ext__c: 'K1' },
  targetId: '00QTARGET0000001AA',
  targetValues: { Title: 'Old', Company: 'Old Co' },
  targetLastModified: '2026-09-23T11:00:00.000Z',
};

describe('heldAfter', () => {
  const at = Date.parse('2026-09-23T12:00:00.000Z');
  const left = { targetId: held.targetId, values: { Title: 'Written' }, at, editedAt: 0 };

  it('holds of a field the decision wrote what the target holds since, and the date of that write', () => {
    expect(heldAfter(held, left)).toEqual({
      ...held,
      targetValues: { Title: 'Written', Company: 'Old Co' },
      targetLastModified: '2026-09-23T12:00:00.000Z',
    });
    // One the change does not write is none of its concern.
    expect(heldAfter(held, { ...left, values: { Phone: '1' } }).targetValues).toEqual(
      held.targetValues,
    );
  });

  it('keeps the date the change was shown with where someone edited the record before that write', () => {
    const edited = Date.parse('2026-09-23T11:30:00.000Z');

    expect(heldAfter(held, { ...left, editedAt: edited }).targetLastModified).toBe(
      held.targetLastModified,
    );
    expect(heldAfter(held, { targetId: left.targetId, values: {}, editedAt: 0 })).toEqual(held);
  });

  it('has a change that restores a record deleted since make it again, until one did', () => {
    const deleted = { deleted: true, targetId: held.targetId, values: {}, editedAt: 0 } as const;
    const restoring = { ...held, changeType: 'UNDELETE' };

    const gone = heldAfter(restoring, deleted);
    expect(gone).toEqual({
      ...restoring,
      targetValues: { Title: null, Company: null },
      targetDeleted: true,
    });
    expect(heldAfter(gone, { ...left, targetId: '00QTARGET0000009AA' })).toEqual({
      ...restoring,
      targetId: '00QTARGET0000009AA',
      targetValues: { Title: 'Written', Company: null },
      targetLastModified: '2026-09-23T12:00:00.000Z',
    });
    // An update carries one field of it: the org says the record is deleted.
    expect(heldAfter(held, deleted)).toBe(held);
  });
});

describe('LaterWrites', () => {
  it('lets a held change go whole over an earlier write, or a write of another record', () => {
    const writes = new LaterWrites();
    writes.note(RECORD, { replayId: 2, fields: ['Title'] });
    writes.note('Lead:00Q000000000002AA', { replayId: 9, fields: ['Title'] });

    expect(writes.stillToWrite(RECORD, held, 'source_wins')).toEqual({
      refused: false,
      change: held,
      overtaken: [],
    });
  });

  it('keeps, per field, the latest change that wrote it, whatever order they are noted in', () => {
    const writes = new LaterWrites();
    writes.note(RECORD, { replayId: 5, fields: ['Title'] });
    writes.note(RECORD, { replayId: 2, fields: ['Title', 'Company'] });

    const still = writes.stillToWrite(RECORD, held, 'source_wins');

    expect(still).toMatchObject({ refused: false, overtaken: ['Title'] });
    expect(still.refused ? undefined : still.change.record).toEqual({
      Company: 'Acme',
      Ext__c: 'K1',
    });
  });

  it('counts a field left out by merging as not asked for', () => {
    const writes = new LaterWrites();
    writes.note(RECORD, { replayId: 5, fields: ['Company'] });
    const cleared = { ...held, record: { ...held.record, Company: null } };

    expect(writes.stillToWrite(RECORD, cleared, 'merge')).toMatchObject({ overtaken: [] });
    expect(writes.stillToWrite(RECORD, cleared, 'source_wins')).toMatchObject({
      overtaken: ['Company'],
    });
  });

  it('counts a field picked from the target as not asked for: it is left as the target holds it', () => {
    const writes = new LaterWrites();
    writes.note(RECORD, { replayId: 5, fields: ['Title'] });
    const fromTarget = { value: 'Old', source: 'target' } as const;

    expect(
      writes.stillToWrite(RECORD, held, 'manual', {
        Title: fromTarget,
        Company: { value: 'Acme', source: 'source' },
      }),
    ).toEqual({ refused: false, change: held, overtaken: [] });
    // Refused, a decision to keep the target was told to keep the target.
    writes.note(RECORD, { replayId: 6 });
    expect(
      writes.stillToWrite(RECORD, held, 'manual', { Title: fromTarget, Company: fromTarget }),
    ).toEqual({ refused: false, change: held, overtaken: [] });
  });

  it('refuses to have the source win over a deletion though the target has no field of the change', () => {
    const writes = new LaterWrites();
    const nothingShown = { ...held, record: { Ext__c: 'K1' }, targetValues: {} };
    writes.note(RECORD, { replayId: 4, fields: ['Title'] });
    expect(writes.stillToWrite(RECORD, nothingShown, 'source_wins')).toEqual({
      refused: false,
      change: nothingShown,
      overtaken: [],
    });

    writes.note(RECORD, { replayId: 5 });

    // The record's key is written all the same, which would create it again, empty.
    expect(writes.stillToWrite(RECORD, nothingShown, 'source_wins')).toEqual({ refused: true });
    // These write nothing, over a deletion too.
    for (const decision of ['merge', 'manual'] as const) {
      expect(writes.stillToWrite(RECORD, nothingShown, decision)).toMatchObject({ refused: false });
    }
  });

  it('refuses once every field asked for was written, and once the record was deleted', () => {
    const writes = new LaterWrites();
    writes.note(RECORD, { replayId: 5, fields: ['Title', 'Company', 'Phone'] });
    expect(writes.stillToWrite(RECORD, held, 'source_wins')).toEqual({ refused: true });

    writes.clear();
    writes.note(RECORD, { replayId: 5 });
    expect(writes.stillToWrite(RECORD, held, 'source_wins')).toEqual({ refused: true });
  });
});

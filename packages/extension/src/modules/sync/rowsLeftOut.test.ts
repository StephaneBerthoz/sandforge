import { describe, expect, it } from 'vitest';
import type { SyncObjectConfig } from '@sandforge/shared';
import { leavesRowsOut, rowsLeftOutOf } from './rowsLeftOut.js';

const synced = (
  objectApiName: string,
  operation: SyncObjectConfig['operation'],
): SyncObjectConfig => ({
  objectApiName,
  operation,
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder: 0,
});
const COPY = { Id: '1', IsChild: true };
const SERIES = { Id: '2', IsRecurrence: true };

describe('leavesRowsOut', () => {
  it('is what creates records, and the update of events', () => {
    expect(leavesRowsOut(synced('FeedItem', 'insert'))).toBe(true);
    expect(leavesRowsOut(synced('FeedItem', 'upsert'))).toBe(true);
    expect(leavesRowsOut(synced('Event', 'update'))).toBe(true);
    expect(leavesRowsOut(synced('FeedItem', 'update'))).toBe(false);
    expect(leavesRowsOut(synced('Event', 'delete'))).toBe(false);
  });
});

describe('rowsLeftOutOf', () => {
  it('leaves a copy and a series out of what an upsert writes, and the relations of the series', () => {
    const left = rowsLeftOutOf([synced('Event', 'upsert'), synced('EventRelation', 'upsert')]);

    expect(left.keep('Event', [COPY, SERIES, { Id: '3' }])).toEqual([{ Id: '3' }]);
    expect(left.keep('EventRelation', [{ Id: '4', EventId: '2' }])).toEqual([]);
  });

  it('leaves a copy alone out of an update, whose event carries what changes', () => {
    const left = rowsLeftOutOf([synced('Event', 'update')]);

    expect(left.keep('Event', [COPY, SERIES])).toEqual([SERIES]);
  });
});

import { describe, expect, it } from 'vitest';
import type { ConflictRecord } from '@sandforge/shared';
import { conflictsOnWritten, conflictsSettledBy, withConflictsSettled } from './syncConflicts.js';

const conflict = (recordId: string, ...conflictFields: string[]): ConflictRecord => ({
  objectApiName: '',
  recordId,
  sourceValues: {},
  targetValues: {},
  conflictFields,
});

const WRITABLE = new Set(['Key__c', 'Name', 'Phone', 'Status__c']);

describe('conflictsOnWritten', () => {
  it('counts the records that differ on a field the write sends, and names the most frequent first', () => {
    const found = conflictsOnWritten({
      conflicts: [
        conflict('K1', 'Id', 'attributes', 'LastModifiedDate', 'Phone', 'Name'),
        conflict('K2', 'Name'),
        conflict('K3', 'LastModifiedDate'),
        conflict('K4', 'Status__c'),
      ],
      unsettled: [
        { Key__c: 'K1', Name: 'A', Phone: '1', LastModifiedDate: 'x' },
        { Key__c: 'K2', Name: 'B' },
        { Key__c: 'K3', LastModifiedDate: 'x' },
        { Key__c: 'K4', Name: 'D' },
      ],
      matchField: 'Key__c',
      writable: WRITABLE,
    });

    expect([...found.byKey.keys()]).toEqual(['K1', 'K2']);
    expect(found.fields).toEqual(['Name', 'Phone']);
  });

  it('takes every field for writable where the target could not say', () => {
    const found = conflictsOnWritten({
      conflicts: [conflict('K1', 'Custom__c')],
      unsettled: [{ Key__c: 'K1', Custom__c: 1 }],
      matchField: 'Key__c',
      writable: null,
    });

    expect(found.fields).toEqual(['Custom__c']);
  });
});

describe('conflictsSettledBy', () => {
  const input = {
    conflicts: [conflict('K1', 'Name', 'Phone'), conflict('K2', 'Name'), conflict('K3', 'Name')],
    unsettled: [
      { Key__c: 'K1', Name: 'A', Phone: '1' },
      { Key__c: 'K2', Name: 'B' },
      { Key__c: 'K3', Name: 'C' },
    ],
    matchField: 'Key__c',
    writable: WRITABLE,
  };

  it('counts those the target took, and of them those left a value of the target’s', () => {
    // K1 keeps the target's name, K2 is written over, K3 was refused.
    expect(
      conflictsSettledBy('merge', {
        ...input,
        written: [
          { Key__c: 'K1', Phone: '1' },
          { Key__c: 'K2', Name: 'B' },
        ],
      }),
    ).toEqual({ records: 2, kept: 1, fields: ['Name', 'Phone'], strategy: 'merge' });
  });

  it('says nothing when no record in conflict was written', () => {
    expect(conflictsSettledBy('merge', { ...input, written: [] })).toBeUndefined();
    expect(
      conflictsSettledBy('merge', { ...input, conflicts: [], written: input.unsettled }),
    ).toBeUndefined();
  });
});

describe('withConflictsSettled', () => {
  const result = {
    objectApiName: 'Account',
    operation: 'upsert' as const,
    processed: 2,
    success: 2,
    failed: 0,
    skipped: 0,
    conflictCount: 0,
    errors: [],
  };

  it('counts them on the result, which stays as it is without any', () => {
    const settled = { records: 2, kept: 1, fields: ['Name'], strategy: 'merge' as const };

    expect(withConflictsSettled(result, settled)).toEqual({
      ...result,
      conflictCount: 2,
      conflictsSettled: settled,
    });
    expect(withConflictsSettled(result, undefined)).toBe(result);
  });
});

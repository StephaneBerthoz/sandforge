import { describe, expect, it } from 'vitest';
import { frozenAuditObjects, loadedRecords } from './frozenLoadCounts.js';

type Loaded = Parameters<typeof loadedRecords>[0];

/** A load that wrote 2 accounts, linked 3, was refused a contact, made an owner and removed a case. */
const LOADED = {
  perObject: [
    { objectApiName: 'Account', inserted: 2, reused: 3, skippedDuplicates: [], failed: [] },
    {
      objectApiName: 'Contact',
      inserted: 0,
      reused: 0,
      notInserted: 4,
      skippedDuplicates: [],
      failed: [{ objectApiName: 'Contact', referenceId: 'C1', errors: ['REFUSED'] }],
    },
  ],
  placeholders: [{ placeholderObjectApiName: 'Account' }],
  purge: { deleted: { Case: 1 }, deactivated: {}, failures: [] },
} as unknown as Loaded;

describe('frozenAuditObjects', () => {
  it('counts per object what a load created, removed and had refused, and what it never sent', () => {
    expect(frozenAuditObjects(LOADED)).toEqual([
      expect.objectContaining({ objectApiName: 'Account', created: 3, failed: 0 }),
      expect.objectContaining({ objectApiName: 'Contact', created: 0, failed: 1, notSent: 4 }),
      expect.objectContaining({ objectApiName: 'Case', deleted: 1 }),
    ]);
  });
});

describe('loadedRecords', () => {
  it('counts every record a load went through, those it found and kept with the others, and none it never sent', () => {
    expect(loadedRecords(LOADED)).toEqual({ records: 8 });
  });
});

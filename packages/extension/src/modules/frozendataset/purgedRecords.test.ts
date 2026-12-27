import { describe, expect, it } from 'vitest';

import type { PurgeReport } from './loadTypes.js';
import { alreadyGoneNote, countPurged, type ReadBeforePurge } from './purgedRecords.js';

const purge = (): PurgeReport => ({ deleted: {}, deactivated: {}, failures: [] });
const before = (inSight: string[], unread: string[] = []): ReadBeforePurge => ({
  inSight: new Set(inSight),
  unread: new Set(unread),
});
const GONE = { success: false };

describe('countPurged', () => {
  it('counts as deleted what the target deleted, and what a parent took along since it was read', () => {
    const report = purge();

    countPurged(report, 'Contact', 'c1', { success: true }, before([]));
    countPurged(report, 'Contact', 'c2', GONE, before(['c2']));

    expect(report).toEqual({ ...purge(), deleted: { Contact: 2 } });
  });

  it('counts apart what was gone before the purge, per object', () => {
    const report = purge();

    countPurged(report, 'Product2', 'p1', GONE, before(['p2']));
    countPurged(report, 'Product2', 'p3', GONE, before(['p2']));
    countPurged(report, 'Account', 'a1', GONE, before([]));

    expect(report.deleted).toEqual({});
    expect(report.alreadyGone).toEqual({ Product2: 2, Account: 1 });
  });

  it('never says a record gone before the purge when its object could not be read', () => {
    const report = purge();

    countPurged(report, 'Contact', 'c1', GONE, before([], ['Contact']));

    expect(report).toEqual({ ...purge(), deleted: { Contact: 1 } });
  });
});

describe('alreadyGoneNote', () => {
  it('ends the purge’s line on them, and on nothing when none was', () => {
    expect(alreadyGoneNote({ alreadyGone: { Product2: 2, Account: 1 } })).toBe(', 3 already gone');
    expect(alreadyGoneNote({})).toBe('');
    expect(alreadyGoneNote({ alreadyGone: {} })).toBe('');
  });
});

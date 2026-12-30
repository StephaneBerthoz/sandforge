import { describe, expect, it } from 'vitest';
import type { ForgeVerificationObject } from '@sandforge/shared';
import { leavesPartial, moreByTypeSaid, PARTIAL_REASONS } from './partialReasons.js';

/** An object read back whole. */
const WHOLE: ForgeVerificationObject = {
  objectApiName: 'Contact',
  expected: 2,
  present: 2,
  deleted: 0,
  notVisible: 0,
  changed: 1,
  changedRecords: [],
  deletedIds: [],
  notVisibleIds: [],
  linksChecked: 2,
  linksBroken: 0,
  brokenLinks: [],
};

describe('leavesPartial', () => {
  it.each([
    ['a record not there', { deleted: 1 }],
    ['a record not there', { notVisible: 1 }],
    ['a lookup that does not hold', { linksBroken: 1 }],
    ['a part that could not be checked', { error: 'not read' }],
    ['a part that could not be checked', { linksUnchecked: 'the source is gone' }],
    ['a part that could not be checked', { createdUnread: 'socket hang up' }],
    [
      "more records created by the run's user during the run than the run wrote",
      { moreInTheWindow: 2 },
    ],
  ])('holds for %s (%o)', (said, found) => {
    const object = { ...WHOLE, ...found };
    expect(leavesPartial(object)).toBe(true);
    expect(PARTIAL_REASONS.filter((reason) => reason.holds(object)).map((r) => r.said)).toEqual([
      said,
    ]);
  });

  it('does not for an object read whole, a record of it changed since the run', () => {
    expect(leavesPartial(WHOLE)).toBe(false);
    expect(leavesPartial({ ...WHOLE, recycleBinUnread: 'no right', linksSetByAutomation: 1 })).toBe(
      false,
    );
  });
});

describe('moreByTypeSaid', () => {
  it('says each type with its count, and nothing where the target said none', () => {
    expect(moreByTypeSaid({ moreInTheWindowByType: { CallLogPost: 1, TextPost: 2 } })).toBe(
      ' (1 CallLogPost, 2 TextPost)',
    );
    expect(moreByTypeSaid({})).toBe('');
  });
});

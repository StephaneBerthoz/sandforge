import { describe, expect, it } from 'vitest';
import type { ForgeOwnersReport } from '@sandforge/shared';
import { ownerLines } from './ownerLines.js';

describe('what a clone says of whose its records went in as', () => {
  const SAME: ForgeOwnersReport = {
    choice: 'same',
    kept: 4,
    byUsername: 1,
    toRunningUser: 3,
    reasons: { notInTarget: 1, inactive: 1, queueMissing: 1 },
    userLookups: { kept: 2, leftEmpty: 1 },
  };

  it('counts the owners kept and those given to the user it writes as, each reason said', () => {
    expect(ownerLines(SAME, false)).toEqual([
      'owners (--owners same): 4 kept (1 found by username), 3 to the user the clone writes as — ' +
        '1 whose user the target does not hold; 1 whose user it holds inactive, or not as a ' +
        'standard user; 1 whose queue it holds none of by that name taking the object',
      '  other lookups at a user: 2 kept for the same user, 1 left empty, the target holding no ' +
        'such active user',
    ]);
  });

  it('names under me the choice that keeps them, and says a dry run wrote nothing', () => {
    const me: ForgeOwnersReport = {
      choice: 'me',
      kept: 0,
      byUsername: 0,
      toRunningUser: 2,
      reasons: { notInTarget: 0, inactive: 0, queueMissing: 0 },
    };
    expect(ownerLines(me, true)).toEqual([
      'owners (--owners me; --owners same keeps the owners the target holds the same of): ' +
        '0 kept, 2 to the user the clone writes as (dry run, nothing written)',
    ]);
  });

  it('names the owners mapped that no record of the clone had, five at most', () => {
    const ids = Array.from({ length: 7 }, (_, at) => `00500000000000${at + 1}AAA`);
    const said = (mappedNotMet: string[]) =>
      ownerLines({ ...SAME, userLookups: undefined, mappedNotMet }, false).slice(1);
    expect(said(ids.slice(0, 1))).toEqual([
      `  --owner-map: no record of this clone is owned by ${ids[0]}: check those ids if you ` +
        'expected one',
    ]);
    expect(said(ids)).toEqual([
      `  --owner-map: no record of this clone is owned by ${ids.slice(0, 5).join(', ')} and 2 ` +
        'more: check those ids if you expected one',
    ]);
  });

  it('says under me how many other lookups at a user are left empty, and what fills them in', () => {
    const me: ForgeOwnersReport = {
      choice: 'me',
      kept: 0,
      byUsername: 0,
      toRunningUser: 2,
      reasons: { notInTarget: 0, inactive: 0, queueMissing: 0 },
      userLookups: { kept: 0, leftEmpty: 3 },
    };
    expect(ownerLines(me, false)[1]).toBe(
      '  other lookups at a user: 3 left empty; --owners same fills in those whose user the ' +
        'target holds',
    );
  });
});

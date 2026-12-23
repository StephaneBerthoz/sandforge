import { describe, expect, it } from 'vitest';
import { namedFields, waysOut } from './refusalWaysOut.js';

const optional = (field: string): boolean => field !== 'Name';

describe('waysOut', () => {
  it('names a renamed field to --exclude by its source name, the one the command reads', () => {
    expect(
      waysOut('Account', ['Fax__c', 'Site'], {
        byRule: true,
        mayBeLeftOut: optional,
        renamed: { Old_Fax__c: 'Fax__c' },
      }),
    ).toBe(
      "To have it linked, leave each of them out of Account's fields (--exclude " +
        "Account.Old_Fax__c --exclude Account.Site); or turn the target's duplicate rule off " +
        'while the run writes, and it is written as a new record.',
    );
  });

  it('offers to turn a rule off for a rule’s refusal alone', () => {
    const drawn = new Set(['Phone']);

    expect(waysOut('Account', ['Phone'], { byRule: false, drawn, mayBeLeftOut: optional })).toBe(
      "To have it linked, leave Phone out of Account's fields (--exclude Account.Phone), or keep " +
        'its contact points as read (--keep-contact-points).',
    );
    expect(waysOut('Account', ['Name'], { byRule: true, mayBeLeftOut: optional })).toBe(
      'The target requires Name, which a row cannot go without. To have it written as a new ' +
        "record, turn the target's duplicate rule off while the run writes.",
    );
  });

  it('says to write as read what the target requires, no rule being there to turn off', () => {
    expect(waysOut('Account', ['Name', 'Site'], { byRule: false, mayBeLeftOut: optional })).toBe(
      'The target requires Name, which a row cannot go without. To have it linked, have the run ' +
        'write Name, Site as read.',
    );
  });

  it('offers no field to leave out when the target could not say which it requires', () => {
    expect(waysOut('Account', ['Site'], { byRule: true })).not.toContain('--exclude');
  });
});

describe('namedFields', () => {
  it('names five and counts the rest', () => {
    expect(namedFields(['A', 'B', 'C', 'D', 'E'])).toBe('A, B, C, D, E');
    expect(namedFields(['A', 'B', 'C', 'D', 'E', 'F'])).toBe('A, B, C, D, E and 1 more');
  });
});

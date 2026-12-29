import { describe, expect, it } from 'vitest';
import { namedFields, waysOut, waysToWriteApart } from './refusalWaysOut.js';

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

  it('names the source’s own field too when another is mapped over it, which would go in its place', () => {
    const facts = {
      byRule: false,
      mayBeLeftOut: optional,
      renamed: { Old_Fax__c: 'Fax' },
      sourceFields: new Set(['name', 'old_fax__c', 'fax', 'site']),
    };
    expect(waysOut('Account', ['Fax'], facts)).toBe(
      "To have it linked, leave Fax out of Account's fields (--exclude Account.Old_Fax__c " +
        '--exclude Account.Fax).',
    );
    // Mapped away itself, it goes under another name; a field no --map names goes by its own.
    expect(
      waysOut('Account', ['Fax', 'Site'], {
        ...facts,
        renamed: { Old_Fax__c: 'Fax', Fax: 'Site_Fax__c' },
      }),
    ).toContain('(--exclude Account.Old_Fax__c --exclude Account.Site)');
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

describe('waysToWriteApart', () => {
  it('offers another number in the source, the field left out where it may be, and the rule off for a rule’s refusal', () => {
    const facts = { mayBeLeftOut: optional, renamed: { Mobile__c: 'Phone' } };
    expect(waysToWriteApart('Contact', ['Phone'], { byRule: true, ...facts })).toBe(
      'To have it written as a new record, give it another number in the source, or leave Phone ' +
        "out of Contact's fields (--exclude Contact.Mobile__c), or turn the target's duplicate " +
        'rule off while the run writes.',
    );
    expect(waysToWriteApart('Contact', ['Name'], { byRule: false, ...facts })).toBe(
      'To have it written as a new record, give it another number in the source.',
    );
  });

  it('says how to clone it again when the run replaces its name, as nothing tells the copy of an earlier clone', () => {
    const facts = { byRule: false, mayBeLeftOut: optional };
    expect(waysToWriteApart('Contact', ['Name'], { ...facts, nameReplaced: true })).toBe(
      'To have it written as a new record, give it another number in the source. If that record ' +
        'is the copy an earlier clone made of it, delete what that clone created first, or match ' +
        'the records by an External ID (--upsert).',
    );
    expect(waysToWriteApart('Contact', ['Name'], facts)).not.toContain('--upsert');
  });
});

describe('namedFields', () => {
  it('names five and counts the rest', () => {
    expect(namedFields(['A', 'B', 'C', 'D', 'E'])).toBe('A, B, C, D, E');
    expect(namedFields(['A', 'B', 'C', 'D', 'E', 'F'])).toBe('A, B, C, D, E and 1 more');
  });
});

import { describe, it, expect } from 'vitest';
import {
  anonymizedOfTheRow,
  fieldsMatchedOn,
  matchedOnTheRunsOwn,
  matchedOnTheRunsOwnNote,
  refusedByADuplicateRule,
  uncheckedRuleMatchNote,
} from './duplicateRuleMatch.js';

describe('refusedByADuplicateRule', () => {
  it("tells a duplicate rule's refusal from a unique index's", () => {
    expect(refusedByADuplicateRule(['DUPLICATES_DETECTED: Use one of these records?'])).toBe(true);
    expect(refusedByADuplicateRule(['DUPLICATE_VALUE: duplicate value found: Key__c'])).toBe(false);
  });
});

describe('fieldsMatchedOn', () => {
  it('reads the fields the answer lists first', () => {
    expect(fieldsMatchedOn({ fields: ['LastName'], rules: ['R'] }, () => ['Email'])).toEqual([
      'LastName',
    ]);
  });

  it('reads the items of every rule the answer names when it lists no field', () => {
    const items: Record<string, string[]> = { A: ['LastName'], B: ['Email', 'LastName'] };
    expect(fieldsMatchedOn({ fields: [], rules: ['A', 'B'] }, (rule) => items[rule])).toEqual([
      'LastName',
      'Email',
    ]);
  });

  it('knows nothing when a rule has no items, none is named, or a field is of another record', () => {
    // A standard rule has no items to read; a contact rule compares its account's name.
    expect(fieldsMatchedOn({ fields: [], rules: ['Standard_Contact_Match_Rule_v1_1'] })).toBe(
      undefined,
    );
    expect(
      fieldsMatchedOn({ fields: [], rules: ['A', 'B'] }, (r) => (r === 'A' ? ['X'] : [])),
    ).toBe(undefined);
    expect(fieldsMatchedOn(undefined)).toBe(undefined);
    expect(fieldsMatchedOn({ fields: ['LastName', 'Account.Name'], rules: [] })).toBe(undefined);
  });
});

describe('matchedOnTheRunsOwn', () => {
  const read = { LastName: 'Martinez', Email: 'jane@acme.com', Phone: '0612345678' };

  it('names a field the run writes itself, whatever it holds, and a value not the one read', () => {
    const sent = { LastName: 'Martinez', Email: 'x@example.invalid', Phone: '0612345678' };

    expect(matchedOnTheRunsOwn(['LastName', 'Email'], sent, read, new Set())).toEqual(['Email']);
    // A pseudonym that fell on the value read is the run's all the same.
    expect(matchedOnTheRunsOwn(['LastName'], sent, read, new Set(['LastName']))).toEqual([
      'LastName',
    ]);
  });

  it('names a field the run left empty where a value was read, never one empty both ways', () => {
    const sent = { LastName: 'Martinez' };

    expect(matchedOnTheRunsOwn(['Email', 'Title'], sent, read, new Set(['Title']))).toEqual([
      'Email',
    ]);
  });

  it('matches a field whatever the case the rule names it in', () => {
    expect(
      matchedOnTheRunsOwn(['lastname'], { LastName: 'Lane' }, read, new Set(['LastName'])),
    ).toEqual(['LastName']);
  });

  it('names none when every field the rule compared was written as read', () => {
    expect(matchedOnTheRunsOwn(['LastName', 'Phone'], read, read, new Set(['Email']))).toEqual([]);
  });
});

describe('anonymizedOfTheRow', () => {
  it('names the fields the run writes itself that the row was sent or read with', () => {
    expect(
      anonymizedOfTheRow(
        new Set(['LastName', 'Birthdate', 'Title']),
        { LastName: 'Lane' },
        { LastName: 'Martinez', Birthdate: '1980-01-01' },
      ),
    ).toEqual(['LastName', 'Birthdate']);
  });
});

describe('the notes of a row a duplicate rule matched', () => {
  it('says what the rule matched it on and the ways to have it linked or written', () => {
    expect(matchedOnTheRunsOwnNote('Contact', ['LastName'])).toBe(
      "Not linked to the record the target names: the target's duplicate rule matched the row " +
        'on LastName, which the run wrote itself, a value of its own or none, so that record ' +
        "may be another person's; a row is linked only by fields written as read. To have it " +
        "linked, leave LastName out of Contact's fields (--exclude Contact.LastName); or turn " +
        "the target's duplicate rule off while the run writes, and it is written as a new record.",
    );
  });

  it('offers to keep the contact points as read when the run drew every field named', () => {
    const drawn = new Set(['Phone', 'Email']);

    expect(matchedOnTheRunsOwnNote('Contact', ['Phone', 'Email'], drawn)).toContain(
      '(--exclude Contact.Phone --exclude Contact.Email), keep its contact points as read ' +
        '(--keep-contact-points);',
    );
    expect(matchedOnTheRunsOwnNote('Contact', ['Phone', 'LastName'], drawn)).not.toContain(
      '--keep-contact-points',
    );
  });

  it('counts the fields past five', () => {
    const fields = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];

    expect(matchedOnTheRunsOwnNote('Contact', fields)).toContain(
      'on A, B, C, D, E and 2 more, which',
    );
    expect(matchedOnTheRunsOwnNote('Contact', fields)).toContain(
      '(--exclude Contact.<Field> for each)',
    );
  });

  it('says when the rule did not say which fields it matched', () => {
    expect(uncheckedRuleMatchNote('Contact', ['LastName'])).toMatch(
      /^Not linked to the record the target names: the target's duplicate rule did not say which fields it matched the row on, and the run anonymized or cut LastName, /,
    );
  });
});

import { describe, it, expect } from 'vitest';
import {
  anonymizedOfTheRow,
  fieldsMatchedOn,
  matchedOnTheRunsOwn,
  matchedOnTheRunsOwnNote,
  mayBeLeftOutOf,
  refusedByADuplicateRule,
  uncheckedRuleMatchNote,
  type MatchedField,
} from './duplicateRuleMatch.js';

describe('refusedByADuplicateRule', () => {
  it("tells a duplicate rule's refusal from a unique index's", () => {
    expect(refusedByADuplicateRule(['DUPLICATES_DETECTED: Use one of these records?'])).toBe(true);
    expect(refusedByADuplicateRule(['DUPLICATE_VALUE: duplicate value found: Key__c'])).toBe(false);
  });
});

describe('fieldsMatchedOn', () => {
  it('reads the fields the answer lists first, with how it found each', () => {
    expect(
      fieldsMatchedOn(
        { fields: ['LastName', 'Phone'], differing: ['Phone'], rules: ['R'] },
        () => ['Email'],
      ),
    ).toEqual([
      { name: 'LastName', compared: 'same' },
      { name: 'Phone', compared: 'other' },
    ]);
  });

  it('reads the items of every rule the answer names when it lists no field', () => {
    const items: Record<string, string[]> = { A: ['LastName'], B: ['Email', 'LastName'] };
    expect(fieldsMatchedOn({ fields: [], rules: ['A', 'B'] }, (rule) => items[rule])).toEqual([
      { name: 'LastName', compared: 'unsaid' },
      { name: 'Email', compared: 'unsaid' },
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

/** Fields the answer said the record holds as the row does. */
const same = (...names: string[]): MatchedField[] =>
  names.map((name) => ({ name, compared: 'same' }));

describe('matchedOnTheRunsOwn', () => {
  const read = { LastName: 'Martinez', Email: 'jane@acme.com', Phone: '0612345678' };
  const none = new Set<string>();

  it('names a field the run writes itself, whatever it holds, and a value not the one read', () => {
    const sent = { LastName: 'Martinez', Email: 'x@example.invalid', Phone: '0612345678' };

    expect(
      matchedOnTheRunsOwn(same('LastName', 'Email'), {
        payload: sent,
        read,
        written: none,
        drawn: none,
      }),
    ).toEqual(['Email']);
    // A pseudonym that fell on the value read is the run's all the same.
    expect(
      matchedOnTheRunsOwn(same('LastName'), {
        payload: sent,
        read,
        written: new Set(['LastName']),
        drawn: none,
      }),
    ).toEqual(['LastName']);
  });

  it('names a field the run anonymized even where the rule found its value otherwise', () => {
    // A fuzzy method matches a pseudonym near the name the record holds.
    expect(
      matchedOnTheRunsOwn([{ name: 'LastName', compared: 'other' }], {
        payload: { LastName: 'Martines' },
        read,
        written: new Set(['LastName']),
        drawn: none,
      }),
    ).toEqual(['LastName']);
  });

  it('names a number the run drew only when the rule found the record holds it', () => {
    const drew = { ...read, Phone: '0639981234' };
    const row = { payload: drew, read: drew, written: none, drawn: new Set(['Phone']) };

    expect(matchedOnTheRunsOwn(same('LastName', 'Phone'), row)).toEqual(['Phone']);
    expect(
      matchedOnTheRunsOwn([...same('LastName'), { name: 'Phone', compared: 'other' }], row),
    ).toEqual([]);
  });

  it("names a number drawn that the rule's items name only when no other holds a value as read", () => {
    // The items do not say whether the rule needs them all or one of them.
    const drew = { ...read, Phone: '0639981234' };
    const row = { payload: drew, read: drew, written: none, drawn: new Set(['Phone']) };
    const unsaid = (...names: string[]): MatchedField[] =>
      names.map((name) => ({ name, compared: 'unsaid' }));

    expect(matchedOnTheRunsOwn(unsaid('LastName', 'Phone'), row)).toEqual([]);
    expect(matchedOnTheRunsOwn(unsaid('Phone'), row)).toEqual(['Phone']);
    expect(
      matchedOnTheRunsOwn(unsaid('Title', 'Phone'), { ...row, payload: { Phone: '0639981234' } }),
    ).toEqual(['Phone']);
  });

  it('names a field the run left empty where a value was read, never one empty both ways', () => {
    const sent = { LastName: 'Martinez' };

    expect(
      matchedOnTheRunsOwn(same('Email', 'Title'), {
        payload: sent,
        read,
        written: new Set(['Title']),
        drawn: none,
      }),
    ).toEqual(['Email']);
  });

  it('matches a field whatever the case the rule names it in', () => {
    expect(
      matchedOnTheRunsOwn(same('lastname'), {
        payload: { LastName: 'Lane' },
        read,
        written: new Set(['LastName']),
        drawn: none,
      }),
    ).toEqual(['LastName']);
  });

  it('knows nothing of a name the object has no field of, nor of one the row went without that the source holds', () => {
    // A rule on an account's name, of a person account sent by its first and last names.
    const row = {
      payload: { LastName: 'Lane' },
      read: { LastName: 'Martinez' },
      written: new Set(['LastName']),
      drawn: none,
      described: new Set(['id', 'name', 'lastname']),
    };

    expect(matchedOnTheRunsOwn(same('Nickname__c'), row)).toBe(undefined);
    expect(
      matchedOnTheRunsOwn(same('Name'), { ...row, source: { Name: 'Jane Martinez' } }),
    ).toBe(undefined);
  });

  it('takes a field of the object the source holds empty, and the row too, as written as read', () => {
    expect(
      matchedOnTheRunsOwn(same('LastName', 'Title'), {
        payload: read,
        read,
        written: none,
        drawn: none,
        source: { ...read, Title: null },
        described: new Set(['lastname', 'title', 'email', 'phone']),
      }),
    ).toEqual([]);
  });

  it('names none when every field the rule compared was written as read', () => {
    expect(
      matchedOnTheRunsOwn(same('LastName', 'Phone'), {
        payload: read,
        read,
        written: new Set(['Email']),
        drawn: none,
      }),
    ).toEqual([]);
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
  /** A target that lets a row go without its phone, email and title, and requires the rest. */
  const optional = mayBeLeftOutOf([
    { name: 'LastName', nillable: false },
    { name: 'Phone', nillable: true },
    { name: 'Email', nillable: true },
    { name: 'Title', nillable: true },
    { name: 'HasOptedOutOfEmail', nillable: false, defaultedOnCreate: true },
  ]);

  it('says what the rule matched it on and the ways to have it linked or written', () => {
    expect(matchedOnTheRunsOwnNote('Contact', ['Title'], new Set(), optional)).toBe(
      "Not linked to the record the target names: the target's duplicate rule matched the row " +
        'on Title, which the run wrote itself, a value of its own or none, so that record ' +
        "may be another person's; a row is linked only by fields written as read. To have it " +
        "linked, leave Title out of Contact's fields (--exclude Contact.Title); or turn " +
        "the target's duplicate rule off while the run writes, and it is written as a new record.",
    );
  });

  it('never offers to leave out a field the target requires, only to turn the rule off', () => {
    // Left out, a contact's last name has the row refused for want of it.
    const note = matchedOnTheRunsOwnNote('Contact', ['LastName', 'Phone'], new Set(), optional);

    expect(note).not.toContain('--exclude');
    expect(note).toMatch(
      /The target requires LastName, which a row cannot go without\. To have it written as a new record, turn the target's duplicate rule off while the run writes\.$/,
    );
    expect(uncheckedRuleMatchNote('Contact', ['LastName'], optional)).not.toContain('--exclude');
  });

  it('offers no field to leave out when the target could not say which it requires', () => {
    expect(matchedOnTheRunsOwnNote('Contact', ['Title'])).toMatch(
      /To have it written as a new record, turn the target's duplicate rule off while the run writes\.$/,
    );
  });

  it('offers to leave out a field the target gives a default to', () => {
    expect(
      matchedOnTheRunsOwnNote('Contact', ['HasOptedOutOfEmail'], new Set(), optional),
    ).toContain('(--exclude Contact.HasOptedOutOfEmail)');
  });

  it('offers to keep the contact points as read when the run drew every field named', () => {
    const drawn = new Set(['Phone', 'Email']);

    expect(matchedOnTheRunsOwnNote('Contact', ['Phone', 'Email'], drawn, optional)).toContain(
      '(--exclude Contact.Phone --exclude Contact.Email), keep its contact points as read ' +
        '(--keep-contact-points);',
    );
    expect(matchedOnTheRunsOwnNote('Contact', ['Phone', 'Email'], drawn)).toContain(
      'To have it linked, keep its contact points as read (--keep-contact-points); or turn',
    );
    expect(matchedOnTheRunsOwnNote('Contact', ['Phone', 'LastName'], drawn, optional)).not.toContain(
      '--keep-contact-points',
    );
  });

  it('counts the fields past five', () => {
    const fields = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];

    expect(matchedOnTheRunsOwnNote('Contact', fields)).toContain(
      'on A, B, C, D, E and 2 more, which',
    );
    expect(matchedOnTheRunsOwnNote('Contact', fields, new Set(), () => true)).toContain(
      '(--exclude Contact.<Field> for each)',
    );
  });

  it('says when the rule did not say which fields it matched', () => {
    expect(uncheckedRuleMatchNote('Contact', ['LastName'])).toMatch(
      /^Not linked to the record the target names: the target's duplicate rule did not say which fields it matched the row on, and the run anonymized or cut LastName, /,
    );
  });
});

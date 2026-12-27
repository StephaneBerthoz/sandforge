import { describe, it, expect } from 'vitest';
import {
  anonymizedOfTheRow,
  fieldsMatchedOn,
  holdsNoneOf,
  matchedOnTheRunsOwn,
  refusedByADuplicateRule,
  type MatchedField,
} from './ruleMatchedFields.js';

describe('refusedByADuplicateRule', () => {
  it("tells a duplicate rule's refusal from a unique index's", () => {
    expect(refusedByADuplicateRule(['DUPLICATES_DETECTED: Use one of these records?'])).toBe(true);
    expect(refusedByADuplicateRule(['DUPLICATE_VALUE: duplicate value found: Key__c'])).toBe(false);
  });
});

describe('fieldsMatchedOn', () => {
  it('reads the fields the answer lists first, with how it found each', () => {
    expect(
      fieldsMatchedOn({ fields: ['LastName', 'Phone'], differing: ['Phone'], rules: ['R'] }, () => [
        'Email',
      ]),
    ).toEqual([
      { name: 'LastName', compared: 'same' },
      { name: 'Phone', compared: 'other' },
    ]);
  });

  it('tells a value a fuzzy method finds alike from another one', () => {
    expect(
      fieldsMatchedOn({
        fields: ['LastName', 'Phone'],
        differing: ['LastName', 'Phone'],
        near: ['LastName'],
        rules: ['R'],
      }),
    ).toEqual([
      { name: 'LastName', compared: 'near' },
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
    expect(matchedOnTheRunsOwn(same('Name'), { ...row, source: { Name: 'Jane Martinez' } })).toBe(
      undefined,
    );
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

  it('takes a lookup the row went without for blank, and tells nothing of it beside a value the rule may have matched', () => {
    // A contact copied without its account, which the source holds: a rule
    // that matches blank fields finds whoever has none.
    const contact = { LastName: 'Martinez' };
    const row = {
      payload: contact,
      read: contact,
      written: none,
      drawn: none,
      source: { ...contact, AccountId: '001000000000001AAA', Email: null },
      described: new Set(['lastname', 'accountid', 'email']),
      lookups: new Set(['accountid']),
    };

    expect(matchedOnTheRunsOwn(same('AccountId', 'Email'), row)).toEqual(['AccountId', 'Email']);
    expect(holdsNoneOf(['AccountId', 'Email'], row)).toBe(true);
    expect(matchedOnTheRunsOwn(same('LastName', 'AccountId'), row)).toBeUndefined();
    // A field that is no lookup may be derived by the target from what it was sent.
    expect(
      matchedOnTheRunsOwn(same('AccountId', 'Email'), { ...row, lookups: none }),
    ).toBeUndefined();
  });

  it('names the fields it was matched on when the row holds a value in none of them', () => {
    // A rule that matches blank fields finds whoever holds none, a stranger.
    const row = {
      payload: { LastName: 'Martinez', Phone: '0612345678' },
      read: { LastName: 'Martinez', Phone: '0612345678' },
      written: none,
      drawn: none,
      source: { LastName: 'Martinez', Phone: '0612345678', Email: null, Fax: null },
      described: new Set(['lastname', 'phone', 'email', 'fax']),
    };
    const blank = matchedOnTheRunsOwn(same('Email', 'Fax'), row);

    expect(blank).toEqual(['Email', 'Fax']);
    expect(holdsNoneOf(blank ?? [], row)).toBe(true);
    // Said by the rule's items alone, as well.
    expect(matchedOnTheRunsOwn([{ name: 'Email', compared: 'unsaid' }], row)).toEqual(['Email']);
    // The one value the row holds is not the record's: the empty field is
    // what matched, which the answer says `Null` of.
    expect(
      matchedOnTheRunsOwn(
        [
          { name: 'Phone', compared: 'other' },
          { name: 'Email', compared: 'other' },
        ],
        row,
      ),
    ).toEqual(['Email']);
    // A name a fuzzy method finds alike is a value the rule matched.
    expect(
      matchedOnTheRunsOwn(
        [
          { name: 'LastName', compared: 'near' },
          { name: 'Email', compared: 'other' },
        ],
        row,
      ),
    ).toEqual([]);
    // One field empty, another holding the value read: linked, as it was.
    expect(matchedOnTheRunsOwn(same('Email', 'LastName'), row)).toEqual([]);
    expect(
      matchedOnTheRunsOwn(
        [
          { name: 'Email', compared: 'unsaid' },
          { name: 'LastName', compared: 'unsaid' },
        ],
        row,
      ),
    ).toEqual([]);
  });

  it('tells a field emptied by the run from one the source holds empty', () => {
    expect(holdsNoneOf(['Email'], { payload: {}, read })).toBe(false);
    expect(holdsNoneOf(['Email'], { payload: { Email: '' }, read: { Email: null } })).toBe(true);
    expect(holdsNoneOf([], { payload: {}, read: {} })).toBe(false);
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

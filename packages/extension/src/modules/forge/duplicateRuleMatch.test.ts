import { describe, it, expect } from 'vitest';
import {
  matchedOnTheRunsOwnNote,
  mayBeLeftOutOf,
  uncheckedRuleMatchNote,
} from './duplicateRuleMatch.js';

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

  it('says a rule that matched on empty fields alone, and offers what has the row written', () => {
    const note = matchedOnTheRunsOwnNote(
      'Contact',
      ['Email', 'Phone'],
      new Set(),
      optional,
      {},
      {
        payload: { LastName: 'Martinez' },
        read: { LastName: 'Martinez', Email: null },
      },
    );

    expect(note).toBe(
      "Not linked to the record the target names: the target's duplicate rule matched the row " +
        'on Email, Phone, which it holds no value in, so that record may be any other that holds ' +
        "none. To have it written as a new record, turn the target's duplicate rule off while " +
        'the run writes, or have its matching rule match no blank field.',
    );
    // Emptied by the run, the field is the run's own, and may be left out.
    expect(
      matchedOnTheRunsOwnNote(
        'Contact',
        ['Email'],
        new Set(),
        optional,
        {},
        {
          payload: {},
          read: { Email: 'jane@acme.com' },
        },
      ),
    ).toContain('--exclude Contact.Email');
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
    expect(
      matchedOnTheRunsOwnNote('Contact', ['Phone', 'LastName'], drawn, optional),
    ).not.toContain('--keep-contact-points');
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

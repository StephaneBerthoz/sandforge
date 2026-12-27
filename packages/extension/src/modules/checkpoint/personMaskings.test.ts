import { describe, expect, it } from 'vitest';

import type { DataChangeMark } from './dataChangeMarks.js';
import {
  hasPersonAccounts,
  maskedOnBoth,
  maskedOnTheAccount,
  onTheAccount,
} from './personMaskings.js';

/*
 * A person account is one record under two objects: what a masking of one
 * wrote, by the name the other holds it under.
 */

const AT = '2026-11-20T10:00:00.000Z';
const masked = (...fields: string[]): DataChangeMark => ({ kind: 'masked', at: AT, fields });
const WITH_PERSONS = [
  { fields: ['Id', 'Name', 'IsPersonAccount'] },
  { fields: ['Id', 'Email', 'IsPersonAccount'] },
];
const WITHOUT = [{ fields: ['Id', 'Name'] }, { fields: ['Id', 'Email'] }];

describe('hasPersonAccounts', () => {
  it('is told by the flag of the accounts or the contacts a checkpoint holds, whichever it holds', () => {
    expect(hasPersonAccounts(WITH_PERSONS)).toBe(true);
    expect(hasPersonAccounts(WITH_PERSONS.slice(1))).toBe(true);
    expect(hasPersonAccounts(WITHOUT)).toBe(false);
    expect(hasPersonAccounts([])).toBe(false);
  });
});

describe('onTheAccount', () => {
  it.each([
    ['Contact.Email', 'Account.PersonEmail'],
    ['contact.MailingStreet', 'Account.PersonMailingStreet'],
    ['Contact.LastName', 'Account.LastName'],
    ['Contact.Phone', 'Account.Phone'],
    ['Contact.Nickname__c', 'Account.Nickname__pc'],
    ['Contact.Home__Street__s', 'Account.Home__Street__ps'],
    ['Lead.Email', 'Lead.Email'],
    ['Account.PersonEmail', 'Account.PersonEmail'],
  ])('names %s as %s', (field, expected) => {
    expect(onTheAccount(field)).toBe(expected);
  });
});

describe('what a masking wrote of a person account', () => {
  const erased: DataChangeMark = { kind: 'erased', at: AT, objects: ['Contact'] };

  it('counts for the account too when it was written to the contact, as a rewind and its undo read it', () => {
    expect(
      maskedOnTheAccount(
        [masked('Contact.Email', 'Lead.Email'), masked('Account.PersonEmail'), erased],
        WITH_PERSONS,
      ),
    ).toEqual([
      masked('Contact.Email', 'Account.PersonEmail', 'Lead.Email'),
      // The emails of the contacts of business accounts were not masked.
      masked('Account.PersonEmail'),
      erased,
    ]);
  });

  it('counts for both whichever it was written to, as a replay reads it, and a field of the account alone for none', () => {
    expect(
      maskedOnBoth(
        [masked('Account.PersonEmail', 'Account.Nickname__pc', 'Account.Fax', 'Account.Industry')],
        WITH_PERSONS,
      ),
    ).toEqual([
      masked(
        'Account.PersonEmail',
        'Contact.Email',
        'Account.Nickname__pc',
        'Contact.Nickname__c',
        'Account.Fax',
        'Contact.Fax',
        'Account.Industry',
      ),
    ]);
    expect(maskedOnBoth([masked('Contact.Phone')], WITH_PERSONS)).toEqual([
      masked('Contact.Phone', 'Account.Phone'),
    ]);
  });

  it('is left as it is in an org without person accounts, where a contact and its account share nothing', () => {
    const marks = [masked('Contact.Phone', 'Account.Fax'), erased];
    expect(maskedOnTheAccount(marks, WITHOUT)).toEqual(marks);
    expect(maskedOnBoth(marks, WITHOUT)).toEqual(marks);
  });
});

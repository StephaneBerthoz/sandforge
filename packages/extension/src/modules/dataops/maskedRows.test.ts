import type { AnonymizationTemplateRule } from '@sandforge/shared';
import { describe, expect, it } from 'vitest';

import {
  filterOf,
  neverChangedOfObject,
  personRowsOnly,
  rulesOfObject,
  sameObject,
  whereOfObject,
} from './maskedRows.js';

const rule = (fieldPattern: string): AnonymizationTemplateRule => ({
  fieldPattern: fieldPattern as AnonymizationTemplateRule['fieldPattern'],
  ruleType: 'fake',
  description: '',
});

const PEOPLE = { rules: [rule('Contact.Email'), rule('Lead.Email')] };
const WITH_ACCOUNT = { rules: [...PEOPLE.rules, rule('Account.Phone')] };

describe('the rows of an object a masking holds to', () => {
  it('are the person accounts of Account when the run planned it for them alone', () => {
    expect(whereOfObject({}, PEOPLE, 'Account')).toBe('IsPersonAccount = true');
    expect(personRowsOnly({}, PEOPLE, 'account')).toBe(true);
    expect(whereOfObject({}, PEOPLE, 'Contact')).toBeUndefined();
  });

  it('are every account when the request names Account, or a rule of the template does', () => {
    expect(whereOfObject({ objects: ['Account'] }, PEOPLE, 'Account')).toBeUndefined();
    expect(whereOfObject({}, WITH_ACCOUNT, 'Account')).toBeUndefined();
    // No rule of its own reaches a person account.
    expect(whereOfObject({}, { rules: [rule('Lead.Email')] }, 'Account')).toBeUndefined();
  });

  it('are those of the filter of the request, a blank one being none', () => {
    const where = "Type = 'A'";
    expect(whereOfObject({ objects: ['Account'], where: ` ${where} ` }, PEOPLE, 'Account')).toBe(
      where,
    );
    expect(filterOf({ where: '  ' })).toBeUndefined();
    expect(filterOf({})).toBeUndefined();
  });
});

describe('of the emails, the rows a masking holds to', () => {
  const ON_EMAILS = { rules: [rule('EmailMessage.FromName'), rule('Contact.Email')] };

  it('are the drafts, under its filter: the others are told apart, for no one may change them', () => {
    const asked = { objects: ['EmailMessage'], where: "Subject LIKE 'A%'" };
    expect(whereOfObject(asked, ON_EMAILS, 'EmailMessage')).toBe(
      "(Subject LIKE 'A%') AND Status = '5'",
    );
    expect(neverChangedOfObject(asked, ON_EMAILS, 'EmailMessage')).toBe(
      "(Subject LIKE 'A%') AND Status != '5'",
    );
    expect(whereOfObject({}, ON_EMAILS, 'emailmessage')).toBe("Status = '5'");
    expect(neverChangedOfObject({}, ON_EMAILS, 'Contact')).toBeUndefined();
  });
});

describe('the rules a template applies to an object', () => {
  it('are those naming it, whatever the case, and a wildcard', () => {
    const wildcard = rule('*');
    const template = { rules: [...WITH_ACCOUNT.rules, wildcard] };
    expect(rulesOfObject(template, 'contact')).toEqual([rule('Contact.Email'), wildcard]);
    expect(rulesOfObject(PEOPLE, 'Account')).toEqual([]);
    expect(sameObject('Contact', 'CONTACT')).toBe(true);
    expect(sameObject('Contact', 'ContactPointEmail')).toBe(false);
  });
});

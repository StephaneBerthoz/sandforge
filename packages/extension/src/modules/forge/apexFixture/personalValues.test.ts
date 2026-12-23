import { describe, expect, it } from 'vitest';
import { PersonalValues } from './personalValues.js';

/** The values of one contact and its account, as an org holds them. */
function known(): PersonalValues {
  const values = new PersonalValues();
  values.add('Account', { name: 'Name', type: 'string' }, 'Garnier Plomberie');
  values.add('Contact', { name: 'FirstName', type: 'string' }, 'Amélie');
  values.add('Contact', { name: 'LastName', type: 'string' }, 'Ng');
  values.add('Contact', { name: 'Email', type: 'email' }, 'a.ng42@example.com');
  values.add('Contact', { name: 'MobilePhone', type: 'phone' }, '+33 6 12 34 56 78');
  values.add('Contact', { name: 'Birthdate', type: 'date' }, '1984-02-09');
  values.add('Contact', { name: 'MailingStreet', type: 'textarea' }, 'Apt 4\n12 rue des Lilas');
  values.add('Contact', { name: 'MailingCountry', type: 'string' }, 'France');
  return values;
}

describe('the personal values of the records a clone read', () => {
  it.each([
    ['a name in another case, without its accent', 'Call AMELIE back'],
    ['one word of a company name', 'Garnier - renewal'],
    ['a name run into a code', 'REFGARNIER2024'],
    ['a name of two letters standing alone', 'Mrs Ng called'],
    ['an email address', 'From: A.Ng42@example.com'],
    ['the part of an address before its @', 'login a.ng42'],
    ['a phone in another layout', 'tel 06.12.34.56.78'],
    ['a birthdate written day first', 'born 09/02/1984'],
    ['one line of a street', 'At 12 Rue des Lilas, 2nd floor'],
  ])('finds %s', (_what, text) => {
    expect(known().foundIn(text)).toBe(true);
  });

  it.each([
    ['a text that names nobody', 'Water heater leaking'],
    ['two letters of a longer word', 'Heating stopped'],
    ['a country, which names nobody', 'Installation in France'],
    ['another number', 'Order 0612345'],
  ])('leaves %s', (_what, text) => {
    expect(known().foundIn(text)).toBe(false);
  });

  it('finds a name in a script that parts no words', () => {
    const values = new PersonalValues();
    values.add('Contact', { name: 'LastName', type: 'string' }, '田中');
    expect(values.foundIn('田中様からの電話')).toBe(true);
  });

  it('tells a value of its own from a text that holds one', () => {
    expect(known().is('garnier plomberie')).toBe(true);
    expect(known().is('1984-02-09')).toBe(true);
    expect(known().is('Garnier Plomberie, Lyon')).toBe(false);
    expect(known().is('New')).toBe(false);
  });

  it('keeps nothing of a value that is no text', () => {
    const values = new PersonalValues();
    values.add('Contact', { name: 'LastName', type: 'string' }, null);
    values.add('Contact', { name: 'Children__c', type: 'double' }, 3);
    expect(values.foundIn('3 null')).toBe(false);
  });
});

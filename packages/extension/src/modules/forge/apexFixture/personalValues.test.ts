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
    ['a street with a comma the org does not hold', 'Leak at 12, rue des Lilas'],
    ['a name parted by a dash', 'garnier-plomberie: renewal'],
    ['a name parted from its initial by a dot', 'Login A_Ng42'],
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

  it.each([
    ['without its extension', '04 78 22 11 90 ext. 12', 'Call back on 04 78 22 11 90'],
    ['without its country code', '+33 4 78 22 11 90 poste 12', 'Call back on 04.78.22.11.90'],
    ['of seven digits, a dash added', '5550143', 'Call back on 555-0143'],
    ['of seven digits, its dash left out', '555-0143', 'Call back on 5550143'],
    ['written as a date is', '0478-22-11-90', 'Call back on +33 4 78 22 11 90'],
    ['of two held in one field', '04 78 22 11 90 / 06 12 34 56 78', 'Call 04 78 22 11 90'],
    ['with a slash after its area, and an extension', '089/123456 App. 12', 'Ruf 089 123456'],
    ['without its area code', '(415) 555-0143 x12', 'Call back on 555 0143'],
  ])('finds a phone number %s', (_what, held, text) => {
    const values = new PersonalValues();
    values.add('Account', { name: 'Phone', type: 'phone' }, held);
    expect(values.foundIn(text)).toBe(true);
    expect(values.foundIn('Order 2026-0041, 3 visits')).toBe(false);
  });

  it('finds a phone typed in the digits of another script, and one of the org typed so', () => {
    expect(known().foundIn('هاتف ٠٦ ١٢ ٣٤ ٥٦ ٧٨')).toBe(true);
    expect(known().foundIn('طلب ٠٦١٢٣٤٥')).toBe(false);
    const typed = new PersonalValues();
    typed.add('Contact', { name: 'Phone', type: 'phone' }, '٠٥٠ ١٢٣ ٤٥٦٧');
    expect(typed.foundIn('tel 050-123-4567')).toBe(true);
    expect(typed.inNumber(501234567)).toBe(true);
    expect(typed.foundIn('tel 050-123-4568')).toBe(false);
  });

  it('takes no number for another that starts as it does', () => {
    const values = new PersonalValues();
    values.add('Contact', { name: 'MobilePhone', type: 'phone' }, '+33 6 39 98 11 22');
    expect(values.foundIn('+33 6 39 98 33 44')).toBe(false);
  });

  it.each([
    ['Contact', 'Pet_Name__c'],
    ['Account', 'Pet_Name__pc'],
  ])('finds one word of a name kept in %s.%s', (objectApiName, name) => {
    const values = new PersonalValues();
    values.add(objectApiName, { name, type: 'string' }, 'Biscotte Vandermeulen');
    expect(values.foundIn('Biscotte came with her')).toBe(true);
    expect(values.foundIn('Biscuits were served')).toBe(false);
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

  it('finds a phone number held as a number, in a text or in another number', () => {
    const values = new PersonalValues();
    values.add('Contact', { name: 'Mobile_Digits__c', type: 'double' }, 33612345678);
    expect(values.foundIn('Call back on 06 12 34 56 78')).toBe(true);
    expect(values.foundIn('612345678')).toBe(true);
    expect(values.foundIn('612345')).toBe(false);
  });

  it('finds in a number a phone, a birthdate and a postal code, their first zero lost or not, and leaves an amount a postal code starts', () => {
    const values = known();
    values.add('Contact', { name: 'MailingPostalCode', type: 'string' }, '50000');
    values.add('Account', { name: 'BillingPostalCode', type: 'string' }, '06000');
    for (const held of [33612345678, 612345678, 9021984, 19840209, 50000, 6000]) {
      expect([held, values.inNumber(held)]).toEqual([held, true]);
    }
    for (const amount of [500000, 1500000, 60000, 6000.5, 42, 0]) {
      expect([amount, values.inNumber(amount)]).toEqual([amount, false]);
    }
  });

  it('keeps nothing of a value that is no text, nor a number long enough to name anyone', () => {
    const values = new PersonalValues();
    values.add('Contact', { name: 'LastName', type: 'string' }, null);
    values.add('Contact', { name: 'Children__c', type: 'double' }, 3);
    expect(values.foundIn('3 null')).toBe(false);
  });
});

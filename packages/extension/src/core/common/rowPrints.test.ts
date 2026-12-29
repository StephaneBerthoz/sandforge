import { describe, expect, it } from 'vitest';

import {
  fieldsOfShape,
  newPrintKey,
  printOfRecord,
  printedValue,
  printsOf,
  type PrintedRow,
} from './rowPrints';

const KEY = newPrintKey();

/** Whether a record read back over the fields a row sent gives that row's print. */
function recognized(sent: PrintedRow, read: PrintedRow): boolean {
  const prints = printsOf(KEY, 'Account', [sent]);
  if (!prints) return false;
  const [shape] = prints.shapes;
  return printOfRecord(KEY, 'Account', read, fieldsOfShape(prints, shape)) === shape.prints[0];
}

describe('the print of a row', () => {
  it('keeps no value, and prints another under another key', () => {
    const row = { Name: 'Northwind Trading', Phone: '0102030405' };
    const prints = printsOf(KEY, 'Account', [row]);
    expect(JSON.stringify(prints)).not.toMatch(/northwind|0102030405/i);
    expect(prints?.fields).toEqual(['Name', 'Phone']);
    expect(prints?.shapes[0].prints[0]).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(printsOf(newPrintKey(), 'Account', [row])?.shapes[0].prints).not.toEqual(
      prints?.shapes[0].prints,
    );
    expect(printsOf(KEY, 'Lead', [row])?.shapes[0].prints).not.toEqual(prints?.shapes[0].prints);
  });

  it.each([
    ['blanks at the ends and between words', '  Acme   Corp ', 'Acme Corp'],
    ['the case of an address', 'Jane.Doe@Example.Test', 'jane.doe@example.test'],
    ['a whole number written with decimals', '1200.00', 1200],
    ['a number read back as one', '42', 42],
    ['a tick', 'TRUE', true],
    [
      'a date and time in another zone',
      '2026-03-01T09:30:00+01:00',
      '2026-03-01T08:30:00.000+0000',
    ],
    ['the milliseconds the org drops', '2026-03-01T08:30:00.734Z', '2026-03-01T08:30:00.000+0000'],
    ['the order of a list', 'West;East', 'East;West'],
    ['an id in its longer form', '012000000000001AAA', '012000000000001'],
    ['the written form of a rich text', "Smith & Sons' shop", 'Smith &amp; Sons&#39; shop'],
  ])('is the same whatever the org makes of %s', (_what, sent, read) => {
    expect(recognized({ Name: 'Acme', Field__c: sent }, { Name: 'Acme', Field__c: read })).toBe(
      true,
    );
  });

  it.each([
    ['another word', 'Acme Corp', 'Acme Corporation'],
    ['another number', 12, 13],
    ['a zero in front, of a code', '007', '7'],
    ['another second', '2026-03-01T08:30:00Z', '2026-03-01T08:30:01.000+0000'],
    ['an id whose letters differ by their case alone', '012000000000abc', '012000000000ABC'],
    ['a value the org holds none of', 'Acme Corp', null],
  ])('differs for %s', (_what, sent, read) => {
    expect(recognized({ Name: 'Acme', Field__c: sent }, { Name: 'Acme', Field__c: read })).toBe(
      false,
    );
  });

  it('leaves out what the org keeps otherwise than it was sent', () => {
    for (const value of [
      12.345,
      '12.345',
      '1.2e3',
      '',
      '   ',
      null,
      undefined,
      Number.NaN,
      'two\nlines',
      '<p>rich</p>',
      'x'.repeat(256),
      '10:30',
      '2026-03-01T08:30:00',
      { attributes: { type: 'Account' } },
      ['a'],
    ]) {
      expect(printedValue(value)).toBeUndefined();
    }
    const prints = printsOf(KEY, 'Contact', [
      {
        Id: '003000000000001AAA',
        LastName: 'Doe',
        OwnerId: '005000000000001AAA',
        CreatedDate: '2026-03-01T08:30:00Z',
        MailingState: 'California',
        OtherCountryCode: 'US',
        PersonMailingCountry: 'France',
        Home__CountryCode__s: 'FR',
        Billing_Country__c: 'France',
        'Account.Name': 'Acme',
      },
    ]);
    expect(prints?.fields).toEqual(['Billing_Country__c', 'LastName']);
  });

  it('is one of the whole row: a row with a field more is of another shape', () => {
    const prints = printsOf(KEY, 'Account', [
      { Name: 'Acme', Phone: '01' },
      { Name: 'Globex', Phone: '' },
      { Name: 'Initech', Phone: '02' },
      { Name: null },
    ]);
    expect(prints?.shapes).toEqual([
      { of: [0, 1], prints: [expect.any(String), expect.any(String)] },
      { of: [0], prints: [expect.any(String)] },
    ]);
    expect(printsOf(KEY, 'Account', [{ Name: ' ' }, {}])).toBeUndefined();
  });

  it('gives two rows of the same values the same print', () => {
    const [shape] = printsOf(KEY, 'Account', [{ Name: 'Acme' }, { Name: 'ACME ' }])?.shapes ?? [];
    expect(shape.prints[0]).toBe(shape.prints[1]);
  });
});

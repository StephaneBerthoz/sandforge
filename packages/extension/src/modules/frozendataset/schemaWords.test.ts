import { describe, expect, it } from 'vitest';

import {
  holdsSchemaWords,
  lacksItsWords,
  reachesSomeone,
  wordKey,
  wordsOfPicklist,
} from './schemaWords.js';

describe('holdsSchemaWords', () => {
  it('names a picklist the org restricts, and one no record goes without', () => {
    expect(holdsSchemaWords({ type: 'picklist', restrictedPicklist: true })).toBe(true);
    expect(holdsSchemaWords({ type: 'picklist', nillable: false })).toBe(true);
    // A describe read from an org says "no compound field" with a null.
    expect(
      holdsSchemaWords({ type: 'picklist', restrictedPicklist: true, compoundFieldName: null }),
    ).toBe(true);
  });

  it('names neither one that takes any value, nor a part of an address, nor another type', () => {
    expect(holdsSchemaWords({ type: 'picklist', nillable: true })).toBe(false);
    expect(
      holdsSchemaWords({
        type: 'picklist',
        restrictedPicklist: true,
        compoundFieldName: 'BillingAddress',
      }),
    ).toBe(false);
    expect(holdsSchemaWords({ type: 'multipicklist', restrictedPicklist: true })).toBe(false);
    expect(holdsSchemaWords({ type: 'string', nillable: false })).toBe(false);
  });
});

describe('reachesSomeone', () => {
  it.each([
    'jane.doe@customer.example',
    'Jane.Doe@Customer.Example',
    '"Jane Doe" <jane.doe@customer.example>',
    'Desk (desk@acme.example)',
    // One made up beside one that is not.
    'c1a2@example.invalid; jane.doe@customer.example',
  ])('finds the address in %s', (value) => {
    expect(reachesSomeone(value)).toBe('email');
  });

  it.each([
    '+33 1 23 45 67 89',
    '01 23 45 67 89',
    '01.23.45.67.89',
    '(415) 555-0100',
    '415-555-0100',
    'Desk +33 1 23 45 67 89',
    'هاتف ٠٥٠ ١٢٣ ٤٥٦٧',
    '（０３）１２３４－５６７８',
  ])('finds the number to dial in %s', (value) => {
    expect(reachesSomeone(value)).toBe('phone');
  });

  it.each([
    'c1a2@example.invalid',
    'C1A2@Example.Invalid',
    'c1a2@example.invalid; d3e4@example.invalid',
    '+33 6 39 98 12 34',
    '+33639981234',
  ])('leaves what a run made up: %s', (value) => {
    expect(reachesSomeone(value)).toBeUndefined();
  });

  it.each([
    'New',
    'In Progress',
    '24/7',
    '20',
    '5.5',
    '2024-2025',
    '٢٠٢٤-٢٠٢٥',
    '2026-12-29',
    '00012345',
    '0123456789',
    '750 000 000',
    '0-50 000 000',
    '+10 000 000',
    '1 000 000 - 5 000 000',
    'Europe/Paris',
    'https://acme.example/plan',
    'v1.2.3.4',
    '@home',
  ])('leaves a word of a list: %s', (value) => {
    expect(reachesSomeone(value)).toBeUndefined();
  });
});

describe('wordsOfPicklist', () => {
  it('holds the values the describe lists, whatever their case, but for one that reaches someone', () => {
    const words = wordsOfPicklist({
      type: 'picklist',
      picklistValues: ['Gold', 'Closed Won', 'desk@acme.example', '+33 1 23 45 67 89'],
    });

    expect([...words]).toEqual(['gold', 'closed won']);
    expect(words.has(wordKey('GOLD'))).toBe(true);
  });

  const kept = (value: string): boolean =>
    wordsOfPicklist({ type: 'picklist', picklistValues: [value] }).size === 1;

  it.each([
    // Opening hours.
    '0800-1700',
    '09.00-17.30 24/7',
    '0800-1200 24/7',
    // Ranges of amounts, of postal codes, of months.
    '0-9 999 999',
    '0-1 499 999 EUR',
    '050 000-100 000',
    '01000-19999',
    '01/2024-12/2025',
    // Series.
    '0 12 24 36 48',
    '0-12-24-36-48',
    '01-02-03-04',
    '05-10-15-20-25',
    '100-200-3000',
    '250-500-1000',
    '+10 000 000',
  ])('holds the hours, the range or the series a describe lists: %s', (value) => {
    expect(kept(value)).toBe(true);
  });

  it.each([
    '+33 1 23 45 67 89',
    '0033 1 23 45 67 89',
    '01 23 45 67 89',
    '01-23-45-67-89',
    'Desk 01.23.45.67.89',
    '06 06 06 06 06',
    '0 800 123 456',
    '0800 100 200',
    '020 7946 0958',
    '01632 960 001',
    '030/12345678',
    '02/123.45.67 88',
    '0221-1234 567',
    '(415) 555-0100',
    '415-555-0100',
    'desk@acme.example',
  ])('holds no value that is written to reach someone, listed or not: %s', (value) => {
    expect(kept(value)).toBe(false);
  });

  it('holds none when the describe lists none', () => {
    expect(wordsOfPicklist({ type: 'picklist' }).size).toBe(0);
  });
});

describe('lacksItsWords', () => {
  const stage = { type: 'picklist', nillable: false };

  it('is true of a describe that names such a picklist and not its values', () => {
    expect(lacksItsWords({ fields: [{ type: 'string' }, stage] })).toBe(true);
  });

  it('is false of one that lists them, even none, and of one with no such picklist', () => {
    expect(lacksItsWords({ fields: [{ ...stage, picklistValues: [] }] })).toBe(false);
    expect(lacksItsWords({ fields: [{ type: 'picklist', nillable: true }] })).toBe(false);
  });
});

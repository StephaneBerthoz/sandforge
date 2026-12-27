import { describe, expect, it } from 'vitest';

import type { ForgeAnonymizationCategory } from '@sandforge/shared';

import { redactShortTexts, valuesOfTheRow, type MaskedRow } from './valuesOfTheRow.js';

interface Field {
  name: string;
  category: ForgeAnonymizationCategory;
}

const FIELDS: Field[] = [
  { name: 'FirstName', category: 'name' },
  { name: 'LastName', category: 'name' },
  { name: 'Email', category: 'email' },
  { name: 'MailingCity', category: 'address' },
  { name: 'Website__c', category: 'other' },
];

const ORIGINAL = {
  Id: '003000000000001AAA',
  FirstName: 'Marie',
  LastName: 'Dupont',
  Email: 'marie@corp.example',
  MailingCity: 'Nice',
  Website__c: 'https://marie.example',
  Title: 'Nice to meet Marie Dupont, marie@corp.example, see https://marie.example',
};

const WRITTEN = {
  Id: '003000000000001AAA',
  FirstName: 'Alex',
  LastName: 'Ashton',
  Email: 'alex@example.invalid',
  MailingCity: 'Salem',
  Website__c: null,
  Title: ORIGINAL.Title,
};

const rowOf = (over: Partial<MaskedRow<Field>> = {}): MaskedRow<Field> => ({
  original: ORIGINAL,
  written: WRITTEN,
  fields: FIELDS,
  texts: new Set(['Title']),
  emptied: new Set(['Website__c']),
  categoryOf: (field) => field.category,
  ...over,
});

const digest = (input: string): string => `${input.length}`.padStart(64, 'a');

describe('valuesOfTheRow', () => {
  it('reads a one-line text for a name, an email or a phone, never for a part of the address', () => {
    const values = valuesOfTheRow(rowOf());

    expect(values.known.map(({ field }) => field)).toEqual([
      'FirstName',
      'LastName',
      'Email',
      'MailingCity',
      'Website__c',
    ]);
    expect(values.knownToShort).toEqual([
      { original: 'Marie', masked: 'Alex', field: 'FirstName' },
      { original: 'Dupont', masked: 'Ashton', field: 'LastName' },
      { original: 'marie@corp.example', masked: 'alex@example.invalid', field: 'Email' },
    ]);
    expect(values.addresses).toEqual([
      { original: 'https://marie.example', masked: null, field: 'Website__c' },
    ]);
  });

  it('looks for what the source held beside what a stage before wrote, and never for a text', () => {
    const values = valuesOfTheRow(
      rowOf({
        texts: new Set(['Title', 'LastName']),
        asRead: (field) => (field === 'FirstName' ? ['Maria', 'Marie'] : []),
      }),
    );

    expect(values.knownToShort.map(({ original }) => original)).toEqual([
      'Maria',
      'Marie',
      'marie@corp.example',
    ]);
  });
});

describe('redactShortTexts', () => {
  it('replaces what the record holds of its own, and leaves the city and the rest as read', () => {
    const written: Record<string, unknown> = { ...WRITTEN };

    redactShortTexts([{ name: 'Title', length: 255 }], ORIGINAL, written, {
      values: valuesOfTheRow(rowOf()),
      names: undefined,
      digest,
    });

    expect(written['Title']).toMatch(/^Nice to meet Alex Ashton, /);
    expect(written['Title']).not.toMatch(/Marie|Dupont|corp\.example|marie\.example/);
  });

  it('writes no text the record does not hold, and none that is empty', () => {
    const written: Record<string, unknown> = { Id: '1', Subject: null };

    redactShortTexts(
      [{ name: 'Subject' }, { name: 'Missing__c' }],
      { Id: '1', Subject: null },
      written,
      { values: { knownToShort: [], addresses: [] }, names: undefined, digest },
    );

    expect(written).toEqual({ Id: '1', Subject: null });
  });
});

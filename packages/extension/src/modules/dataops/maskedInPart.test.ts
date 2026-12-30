import { describe, expect, it } from 'vitest';
import { stepPieces, type MaskedInPart } from '@sandforge/shared';

import {
  inPartWords,
  keptFieldsWords,
  leftByTheStep,
  maskedInPartOf,
  recordsInPart,
} from './maskedInPart.js';

/** The tally of leads a validation rule kept fields of: `kept` records by field. */
const leads = (keep: number, ...fields: Array<[string, number]>) => ({
  objectApiName: 'Lead',
  values: { keep, fields: fields.map(([field, kept]) => ({ field, kept })) },
});

const LEADS: MaskedInPart = {
  objectApiName: 'Lead',
  records: 8,
  fields: [
    { field: 'Description', records: 8 },
    { field: 'LastName', records: 8 },
    { field: 'Email', records: 3 },
  ],
};

describe('the records masked in part', () => {
  it('are those of each object that keep a value, with their fields, the most kept first', () => {
    expect(
      maskedInPartOf([
        leads(8, ['Email', 3], ['LastName', 8], ['Description', 8], ['Phone', 0]),
        { objectApiName: 'Contact' },
        { objectApiName: 'Account', values: { keep: 0, fields: [{ field: 'Name', kept: 0 }] } },
      ]),
    ).toEqual([LEADS]);
  });

  it('count once a field the org refused for one reason on some records, for another on others', () => {
    expect(maskedInPartOf([leads(3, ['Email', 1], ['Email', 2])])).toEqual([
      { objectApiName: 'Lead', records: 3, fields: [{ field: 'Email', records: 3 }] },
    ]);
  });

  it('are said with the fields they keep, and how many keep one that some alone do', () => {
    expect(keptFieldsWords(LEADS)).toBe('Description, LastName and Email (3) kept');
    expect(inPartWords([LEADS])).toBe(
      '8 masked in part (Lead: Description, LastName and Email (3) kept)',
    );
    const contacts = {
      objectApiName: 'Contact',
      records: 2,
      fields: [{ field: 'Email', records: 2 }],
    };
    expect(recordsInPart([LEADS, contacts])).toBe(10);
    expect(inPartWords([LEADS, contacts], 'records masked in part')).toBe(
      '10 records masked in part (Lead: Description, LastName and Email (3) kept; Contact: ' +
        'Email kept)',
    );
    expect(inPartWords([])).toBe('');
  });

  it('name eight fields and count the others', () => {
    const fields = Array.from({ length: 11 }, (_, n) => ({ field: `F${n}__c`, records: 1 }));
    expect(keptFieldsWords({ objectApiName: 'Lead', records: 1, fields })).toBe(
      'F0__c, F1__c, F2__c, F3__c, F4__c, F5__c, F6__c, F7__c and 3 more kept',
    );
    expect(keptFieldsWords({ objectApiName: 'Lead', records: 1, fields: [] })).toBe('a value kept');
  });

  it('are told by a step from the records left whole', () => {
    const lead = { objectApiName: 'Lead', notMasked: 10, keepAValue: 8 };
    expect(leftByTheStep([lead, { objectApiName: 'Contact', notMasked: 5 }], [LEADS])).toBe(
      '2 of Lead, 5 of Contact still hold their values; 8 masked in part (Lead: Description, ' +
        'LastName and Email (3) kept)',
    );
    expect(leftByTheStep([{ ...lead, notMasked: 8 }], [LEADS])).toBe(
      '8 masked in part (Lead: Description, LastName and Email (3) kept)',
    );
    expect(leftByTheStep([{ objectApiName: 'Contact', notMasked: 2 }], [])).toBe(
      '2 of Contact still hold their values',
    );
  });

  it('are told by a step in words its page says in its own language', () => {
    const unnamed = { objectApiName: 'Contact', records: 2, fields: [] };
    const said = leftByTheStep([{ objectApiName: 'Case', notMasked: 2 }], [LEADS, unnamed]);
    expect(stepPieces(said).pieces.map((piece) => piece.said)).toEqual([
      [expect.objectContaining({ key: 'stepWords.mask.left' })],
      [
        {
          key: 'stepWords.mask.inPart',
          params: {
            number: '10',
            parts: [
              {
                key: 'stepWords.mask.fieldsKept',
                params: { apiName: 'Lead', fieldsKept: 'Description, LastName and Email (3)' },
              },
              { key: 'stepWords.mask.aValueKept', params: { apiName: 'Contact' } },
            ],
          },
        },
      ],
    ]);
  });
});

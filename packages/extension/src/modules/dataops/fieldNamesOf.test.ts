import { describe, expect, it } from 'vitest';

import { fieldNamesOf } from './fieldNamesOf.js';

describe('fieldNamesOf', () => {
  it('names each field once, in the order the records first hold it', () => {
    expect(
      fieldNamesOf([
        { Id: '1', Ort__c: 'Hagen' },
        { Id: '2', PLZ__c: null },
        {},
        { Ort__c: 'Ulm' },
      ]),
    ).toEqual(['Id', 'Ort__c', 'PLZ__c']);
    expect(fieldNamesOf([])).toEqual([]);
  });

  it('reads 200,000 records', () => {
    const record = { Id: '1', Name: 'Acme' };
    expect(fieldNamesOf(Array.from({ length: 200_000 }, () => record))).toEqual(['Id', 'Name']);
  });
});

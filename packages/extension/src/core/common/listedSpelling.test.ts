import { describe, expect, it } from 'vitest';

import { asListed, spellAsListed } from './listedSpelling.js';

describe('asListed', () => {
  const zones = new Set(['North', 'East', 'EAST side']);

  it('gives a value back as the list spells it, whatever its case', () => {
    expect(asListed('North', zones)).toBe('North');
    expect(asListed('north', zones)).toBe('North');
    expect(asListed('East Side', zones)).toBe('EAST side');
  });

  it('gives nothing for a value the list does not hold', () => {
    expect(asListed('South', zones)).toBeUndefined();
    expect(asListed('Nor', zones)).toBeUndefined();
    expect(asListed('', new Set())).toBeUndefined();
  });

  it('keeps apart two values of a list that differ by case alone, and takes the first for a third', () => {
    const both = new Set(['EUR', 'eur']);

    expect(asListed('eur', both)).toBe('eur');
    expect(asListed('Eur', both)).toBe('EUR');
  });
});

describe('spellAsListed', () => {
  it('writes each value of the rows as its list spells it, one it lacks as read, and leaves the fields matched on', () => {
    const rows = [
      { Name: 'a', Zone__c: 'EAST', Tags__c: 'red;Pink', Key__c: 'k1' },
      { Name: 'b', Zone__c: null, Tags__c: 'Red' },
      { Name: 'c', Zone__c: 'South' },
    ];

    spellAsListed(
      rows,
      new Map([
        ['Zone__c', new Set(['North', 'East'])],
        ['Tags__c', new Set(['Red', 'Blue'])],
        ['Key__c', new Set(['K1'])],
      ]),
      ['Key__c'],
    );

    expect(rows).toEqual([
      { Name: 'a', Zone__c: 'East', Tags__c: 'Red;Pink', Key__c: 'k1' },
      { Name: 'b', Zone__c: null, Tags__c: 'Red' },
      { Name: 'c', Zone__c: 'South' },
    ]);
  });
});

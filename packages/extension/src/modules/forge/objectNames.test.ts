import { describe, expect, it } from 'vitest';
import { entryOf, spelledAmong, withObjectsSpelled } from './objectNames.js';

describe('entryOf', () => {
  it('finds what is kept under a name typed in another case, the exact name first', () => {
    expect(entryOf({ account: 'a' }, 'Account')).toBe('a');
    expect(entryOf({ account: 'a', Account: 'b' }, 'Account')).toBe('b');
    expect(entryOf({ contact: 'a' }, 'Account')).toBeUndefined();
    expect(entryOf(undefined, 'Account')).toBeUndefined();
  });
});

describe('spelledAmong', () => {
  it('spells a name as the org does, and nothing for one it does not hold', () => {
    const spelled = spelledAmong(['Account', 'Region__c']);
    expect(spelled('account')).toBe('Account');
    expect(spelled('REGION__C')).toBe('Region__c');
    expect(spelled('Accounts')).toBeUndefined();
  });
});

describe('withObjectsSpelled', () => {
  it('names each object of the choices as the org spells it, one it does not hold as typed', () => {
    expect(
      withObjectsSpelled(
        {
          depth: 'full',
          excludedObjects: ['contact', 'Contact', 'Nope__c'],
          objectSoqlFilters: { account: 'A', Account: 'B', nope__c: 'C' },
          fieldMappings: { account: { A__c: 'B__c' }, ACCOUNT: { C__c: 'D__c' } },
        },
        ['Account', 'Contact'],
      ),
    ).toEqual({
      depth: 'full',
      excludedObjects: ['Contact', 'Nope__c'],
      objectSoqlFilters: { Account: 'B', nope__c: 'C' },
      fieldMappings: { Account: { A__c: 'B__c', C__c: 'D__c' } },
    });
  });

  it('adds no choice the run was not given', () => {
    const choices = { excludedObjects: ['case'] };
    expect(withObjectsSpelled(choices, ['Case'])).toEqual({ excludedObjects: ['Case'] });
    const none = {};
    expect(withObjectsSpelled(none, ['Case'])).toBe(none);
  });
});

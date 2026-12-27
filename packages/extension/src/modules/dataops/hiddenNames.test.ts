import { describe, expect, it } from 'vitest';
import { hiddenNamesOf, NAME_HIDDEN } from './hiddenNames.js';

describe('hiddenNamesOf', () => {
  it.each(['Contact', 'Lead', 'Individual', 'contact'])(
    'gives the first or the last name of a %s its user does not see',
    (object) => {
      expect(hiddenNamesOf(object, ['Id', 'LastName'])).toEqual(['FirstName']);
      expect(hiddenNamesOf(object, ['Id', 'firstname'])).toEqual(['LastName']);
      expect(hiddenNamesOf(object, ['Id', 'Name'])).toEqual(['FirstName', 'LastName']);
      expect(hiddenNamesOf(object, ['Id', 'FirstName', 'LastName'])).toEqual([]);
    },
  );

  it('gives those of an account only where the org has person accounts', () => {
    expect(hiddenNamesOf('Account', ['Id', 'Name'])).toEqual([]);
    expect(hiddenNamesOf('Account', ['Id', 'Name', 'IsPersonAccount', 'LastName'])).toEqual([
      'FirstName',
    ]);
  });

  it('gives none of an object whose records are no people', () => {
    expect(hiddenNamesOf('Case', ['Id', 'Subject'])).toEqual([]);
    expect(hiddenNamesOf('Reference__c', ['Id', 'LastName'])).toEqual([]);
  });

  it('takes the code of an org refusing a column it does not show', () => {
    expect(NAME_HIDDEN).toBe('INVALID_FIELD');
  });
});

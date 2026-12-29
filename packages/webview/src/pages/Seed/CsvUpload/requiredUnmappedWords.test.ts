import { describe, expect, it } from 'vitest';
import i18n from '../../../i18n/index';
import { requiredUnmappedWords } from './requiredUnmappedWords';

describe('requiredUnmappedWords', () => {
  const words = (missing: Parameters<typeof requiredUnmappedWords>[1]): string =>
    requiredUnmappedWords(i18n.t, missing);

  it('says the last name a person account is asked for beside the name of an account', () => {
    expect(
      words([
        {
          field: 'Name',
          label: 'Account Name',
          forPersonAccounts: { field: 'LastName', label: 'Last Name' },
        },
      ]),
    ).toBe(
      'Every new record needs this field, and no column of the file goes to it: Account Name (Name) or, for a person account, Last Name (LastName). Map a column to it, or add the missing column to the file.',
    );
  });

  it('names any other by its label and its API name', () => {
    expect(
      words([
        { field: 'Name', label: 'Account Name' },
        { field: 'Region__c', label: 'Region' },
      ]),
    ).toBe(
      'Every new record needs these fields, and no column of the file goes to them: Account Name (Name), Region (Region__c). Map a column to each, or add the missing columns to the file.',
    );
  });
});

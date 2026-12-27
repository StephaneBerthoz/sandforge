import { describe, expect, it } from 'vitest';
import { fieldQuotedIn, namesTheField, uniqueFieldsNamed } from './uniqueRefusal.js';

const ON = 'duplicates value on record with id: 003';

describe('namesTheField', () => {
  it('reads the field where the sentence names it, whatever its case and language', () => {
    const names = (sentence: string, field: string): boolean =>
      namesTheField([`DUPLICATE_VALUE: ${sentence}`], field);

    expect(names(`duplicate value found: badge__c ${ON}`, 'Badge__c')).toBe(true);
    expect(names('valeur en double trouvée : Badge__c duplique une valeur', 'Badge__c')).toBe(true);
    // A word of the sentence around it is no field.
    expect(names(`duplicate value found: Badge__c ${ON}`, 'Value')).toBe(false);
    expect(names(`duplicate value found: Badge__c ${ON}`, 'Badge')).toBe(false);
    expect(names(`duplicate value found: Badge__c ${ON}`, 'Badge__c|.*')).toBe(false);
  });

  it('reads whole a sentence a trigger relays', () => {
    expect(
      namesTheField(
        [`CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: T: first error: DUPLICATE_VALUE, Badge__c ${ON}`],
        'Badge__c',
      ),
    ).toBe(true);
  });
});

describe('uniqueFieldsNamed', () => {
  it('names the fields of a refusal as a duplicate, and none of another', () => {
    const fields = ['Badge__c', 'Phone', 'LastName'];

    expect(
      uniqueFieldsNamed([`DUPLICATE_VALUE: duplicate value found: Badge__c, Phone ${ON}`], fields),
    ).toEqual(['Badge__c', 'Phone']);
    expect(uniqueFieldsNamed(['STRING_TOO_LONG: Phone: too long'], fields)).toEqual([]);
  });
});

describe('fieldQuotedIn', () => {
  it("names the one field of the row a refusal's message quotes, whatever its language", () => {
    const fields = ['LastName', 'Badge__c', 'Email'];

    expect(
      fieldQuotedIn(
        'duplicate value found: Badge__c duplicates value on record with id: 003',
        fields,
      ),
    ).toBe('Badge__c');
    expect(
      fieldQuotedIn(
        "valeur en double trouvée : badge__c duplique la valeur de l'enregistrement",
        fields,
      ),
    ).toBe('Badge__c');
    expect(fieldQuotedIn('duplicate value found: <unknown>', fields)).toBe(undefined);
    expect(fieldQuotedIn('Badge__c and Email duplicate values', fields)).toBe(undefined);
  });
});

import { describe, expect, it } from 'vitest';

import { COMPUTED_NUMBERS, LOOK_ALIKES, PERSONAL_NUMBERS } from '../../test/numberFields.js';
import { realDescribe } from '../../test/realDescribes.js';
import { previewPersonalFields } from './previewPersonalFields.js';

/** An object's fields as a real org describes them. */
function fieldsOf(name: string) {
  const real = realDescribe(name);
  if (!real) throw new Error(`no describe of ${name}`);
  return Object.entries(real.fields).map(([field, [type, ...flags]]) => ({
    name: field,
    type,
    createable: flags.includes('create'),
    updateable: flags.includes('update'),
  }));
}

describe('previewPersonalFields', () => {
  it('marks the fields a clone replaces in the mode everything alone, a city and an account name among them', () => {
    const account = previewPersonalFields('Account', fieldsOf('Account'));

    expect(account).toContainEqual({ name: 'Phone' });
    expect(account).toContainEqual({ name: 'BillingStreet' });
    expect(account).toContainEqual({ name: 'Name', everythingOnly: true });
    expect(account).toContainEqual({ name: 'BillingCity', everythingOnly: true });
    expect(account.map(({ name }) => name)).not.toContain('Industry');
  });

  it('names a last name and a birthdate, which the words of the page left unmarked or read otherwise', () => {
    const contact = previewPersonalFields('Contact', fieldsOf('Contact'));

    for (const name of ['LastName', 'FirstName', 'Email', 'Birthdate']) {
      expect(contact, name).toContainEqual({ name });
    }
  });

  it('marks a mobile held as a number, which the mode everything alone replaces, and nothing that counts', () => {
    const fields = [...PERSONAL_NUMBERS, ...LOOK_ALIKES, ...COMPUTED_NUMBERS];

    const named = previewPersonalFields('Patient__c', fields);

    expect(named.map(({ name }) => name)).toEqual(PERSONAL_NUMBERS.map(({ name }) => name));
    expect(named).toContainEqual({ name: 'Mobile__c', everythingOnly: true });
  });

  it('names a field an admin added by its words, and nothing of an object that holds none', () => {
    const text = { type: 'string', createable: true, updateable: true };

    expect(
      previewPersonalFields('Visit__c', [
        { ...text, name: 'Room_Code__c' },
        { ...text, name: 'Geburtsdatum__c', type: 'date' },
      ]),
    ).toEqual([{ name: 'Geburtsdatum__c', everythingOnly: true }]);
    expect(previewPersonalFields('Visit__c', [{ ...text, name: 'Room_Code__c' }])).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';

import { ANYTHING_ELSE, NAME, PEOPLE_BY_THEIR_FIELDS } from '../../test/personObjects.js';
import { fieldsBeside } from './everyPersonalField.js';
import {
  isCalledAPerson,
  isPersonObject,
  mayBePeople,
  namesOfThePerson,
  wholeNamesOfThePerson,
} from './personObjects.js';

describe('isPersonObject', () => {
  it.each(PEOPLE_BY_THEIR_FIELDS.map((o) => [o.object, o.fields] as const))(
    'takes the records of %s for people',
    (object, fields) => {
      expect(isPersonObject(object, [NAME, ...fields])).toBe(true);
      expect(fieldsBeside(object, [NAME, ...fields]).person).toBe(true);
    },
  );

  it.each(ANYTHING_ELSE.map((o) => [o.object, o.fields] as const))(
    'takes those of %s for none',
    (object, fields) => {
      expect(isPersonObject(object, [NAME, ...fields])).toBe(false);
    },
  );

  it('reads the objects an admin added alone: a contact has its name in parts', () => {
    const fields = [{ name: 'LastName' }, { name: 'Birthdate', type: 'date' }];
    expect(['Contact', 'Lead', 'Account', 'User'].map((o) => isPersonObject(o, fields))).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });

  it('goes by what people write: a birthdate the org computes is shown there from another record', () => {
    const birthdate = { name: 'Birthdate__c', type: 'date' };
    expect(isPersonObject('Member__c', [birthdate])).toBe(true);
    expect(isPersonObject('Member__c', [{ ...birthdate, calculated: true }])).toBe(false);
    expect(isPersonObject('Member__c', [{ ...birthdate, createable: false }])).toBe(true);
    expect(
      isPersonObject('Member__c', [{ ...birthdate, createable: false, updateable: false }]),
    ).toBe(false);
  });

  it('asks for more than the name of the object: a Patient__c with a status alone may hold numbers', () => {
    expect(isPersonObject('Patient__c', [NAME, { name: 'Status__c', type: 'picklist' }])).toBe(
      false,
    );
  });

  it('reads the names alone where no type is told', () => {
    expect(isPersonObject('Patient__c', [{ name: 'Birthdate__c' }])).toBe(true);
    expect(isPersonObject('Patient__c', [{ name: 'DOB__c' }])).toBe(true);
    expect(isPersonObject('Product__c', [{ name: 'Birthdate__c' }])).toBe(false);
  });

  it('takes no list of values for a name', () => {
    expect(isPersonObject('Survey__c', [{ name: 'Last_Name__c', type: 'picklist' }])).toBe(false);
    expect(isPersonObject('Member__c', [{ name: 'Last_Name__c', type: 'picklist' }])).toBe(false);
  });
});

describe('the names of the person a record is', () => {
  const fields = [
    'First_Name__c',
    'Middle_Name__c',
    'Last_Name__c',
    'Full_Name__c',
    'Spouse_First_Name__c',
    'Doctor_Name__c',
    'Team_Name__c',
  ].map((name) => ({ name, type: 'string' }));

  it('are those that say no one else', () => {
    expect(namesOfThePerson('Patient__c', fields)).toEqual([
      'First_Name__c',
      'Middle_Name__c',
      'Last_Name__c',
    ]);
    expect(wholeNamesOfThePerson('Patient__c', fields)).toEqual(['Full_Name__c']);
  });

  it('are those of the spouse too on the object of a spouse', () => {
    expect(namesOfThePerson('Spouse__c', fields)).toContain('Spouse_First_Name__c');
  });
});

describe('what an object is called', () => {
  it('says its records may be people, are called so, or are something else', () => {
    const says = (object: string) => [mayBePeople(object), isCalledAPerson(object)];
    expect(says('Patient__c')).toEqual([true, true]);
    expect(says('acme__Tenant__c')).toEqual([true, true]);
    expect(says('Widget__c')).toEqual([true, false]);
    // No visit, no invoice and no setting is anyone, nor is what the platform ships.
    for (const no of ['Visit__c', 'Invoice__c', 'Patient_Settings__c', 'Contact', 'Asset']) {
      expect(says(no), no).toEqual([false, false]);
    }
  });
});

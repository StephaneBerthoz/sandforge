import { describe, expect, it } from 'vitest';

import { namePartOf } from '../autopilot/namedPersonFields.js';
import {
  WHICH_FIRST_NAME,
  isFirstNameField,
  isMiddleNameField,
  isOtherFirstNameField,
  saysFirstName,
} from './firstNameFields.js';

describe('firstNameFields', () => {
  it.each([
    // field, a first name, a middle name, another first name of the same person, says a first name
    ['FirstName', true, false, false, true],
    ['Kunde_Vorname__c', true, false, false, true],
    ['Preferred_First_Name__c', true, false, true, true],
    ['MiddleName', false, true, false, false],
    ['Middle_Name__c', false, true, false, false],
    ['Patient_First_Name__c', false, false, false, true],
    ['Prenom_Nom__c', false, false, false, true],
    ['LastName', false, false, false, false],
    ['MailingCity', false, false, false, false],
    ['Company', false, false, false, false],
  ])('reads %s by its API name', (field, first, middle, other, says) => {
    expect(isFirstNameField(field)).toBe(first);
    expect(isMiddleNameField(field)).toBe(middle);
    expect(isOtherFirstNameField(field)).toBe(other);
    expect(saysFirstName(field)).toBe(says);
  });

  it.each([...WHICH_FIRST_NAME])(
    'reads "%s" beside a first name as one, for a text and for a made-up name alike',
    (word) => {
      for (const field of [`${word}_First_Name__c`, `First_Name_${word}__c`]) {
        expect(isFirstNameField(field), field).toBe(true);
        expect(isOtherFirstNameField(field), field).toBe(true);
        expect(namePartOf('Contact', field, 'string'), field).toBe('first');
      }
    },
  );
});

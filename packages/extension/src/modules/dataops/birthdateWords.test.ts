import { describe, expect, it } from 'vitest';

import { isBirthdate } from './birthdateWords.js';

describe('isBirthdate', () => {
  it.each([
    'Birthdate',
    'PersonBirthdate',
    'DOB__c',
    'patient_dob',
    'Birthday__c',
    'Born_On__c',
    'Date_Naissance__c',
    'Geburtsdatum__c',
    'Fecha_Nacimiento__c',
    'Data_de_Nascimento__c',
    'Data_di_nascita__c',
    'Geboortedatum__c',
    'Seinengappi__c',
    'Certificate_Birth_Date__c',
    'Date_of_Death__c',
  ])('takes the date %s', (name) => {
    expect(isBirthdate(name, 'date')).toBe(true);
  });

  it.each([
    'Hire_Date__c',
    'Company_Birthday__c',
    'Birth_Certificate_Date__c',
    'Birthday_Email_Sent__c',
    'Birthday_Card_Date__c',
    'Geburtstagskarte_Datum__c',
    'Birthdate_Verified_On__c',
    'Renacimiento__c',
    'Rinascita__c',
  ])('leaves the date %s, which is no one’s birthdate', (name) => {
    expect(isBirthdate(name, 'date')).toBe(false);
  });

  it('takes a text that is a birthdate and nothing else, and no other type', () => {
    expect(['DOB__c', 'Birthdate_Text__c'].map((name) => isBirthdate(name, 'string'))).toEqual([
      true,
      true,
    ]);
    expect(isBirthdate('Birthplace__c', 'string')).toBe(false);
    expect(isBirthdate('Birth_Year__c', 'double')).toBe(false);
    expect(isBirthdate('Birthdate__c', 'boolean')).toBe(false);
  });
});

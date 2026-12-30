import { describe, expect, it } from 'vitest';

import {
  countsOrMeasures,
  isNumberType,
  personalNumberOf,
  wholeDigitsOf,
} from './personal-numbers.js';

/** A whole number of eighteen digits, what Setup gives a Number field when nobody changes it. */
const WHOLE = { precision: 18, scale: 0 };

const kindOf = (name: string, room = WHOLE) => personalNumberOf(name, 'double', room);

describe('personalNumberOf', () => {
  it('tells a phone held as a number by the words that give a text to one', () => {
    for (const name of [
      'Mobile__c',
      'Mobile_Number__c',
      'Telephone__c',
      'Portable__c',
      'WhatsApp__c',
      'WhatsApp_Number__c',
      'Phone_Number__c',
      'HomePhone__c',
      'Numero_De_Telephone__c',
      'Telephone_Bureau__c',
      'Tel_2__c',
      'Fax__c',
      'SMS_Number__c',
      'Contact_Mobile__pc',
      'acme__Mobile__c',
      'Second_Phone__c',
    ]) {
      expect(kindOf(name), name).toBe('phone');
    }
  });

  it('tells the numbers that identify someone, and those of a card or an account', () => {
    for (const name of [
      'SSN__c',
      'SSN_Last_4__c',
      'NIR__c',
      'Social_Security_Number__c',
      'Numero_Securite_Sociale__c',
      'Num_Secu__c',
      'National_Id__c',
      'NationalID__c',
      'Passport__c',
      'Passport_Number__c',
      'Numero_Passeport__c',
      'Driver_License_Number__c',
      'Identity_Card_Number__c',
    ]) {
      expect(kindOf(name), name).toBe('identity');
    }
    for (const name of [
      'IBAN__c',
      'Card_Number__c',
      'CreditCardNumber__c',
      'Credit_Card__c',
      'Numero_Carte__c',
      'Bank_Account__c',
      'Bank_Account_Number__c',
      'Compte_Bancaire__c',
    ]) {
      expect(kindOf(name), name).toBe('account');
    }
  });

  it('leaves the counts, the amounts and the references that look like them', () => {
    for (const name of [
      'Phone_Count__c',
      'Phones__c',
      'Number_Of_Calls__c',
      'Number_Of_Phone__c',
      'Mobile_Usage__c',
      'Telephone_Minutes__c',
      'Nb_Portables__c',
      'Nb_Portable__c',
      'Mobile_Cost__c',
      'Cout_Portable__c',
      'Phone_Extension__c',
      'Phone_Country_Code__c',
      'SMS__c',
      'SMS_Sent__c',
      'Hotel__c',
      'Card_Limit__c',
      'Card_Balance__c',
      'Loyalty_Card_Number__c',
      'Credit_Card_Limit__c',
      'Passport_Fee__c',
      'Passport_Expiry_Year__c',
      'Bank_Account_Balance__c',
      'Solde_Compte_Bancaire__c',
      'Account_Balance__c',
      'Account_Number__c',
      'Order_Number__c',
      'Invoice_Number__c',
      'Contract_Number__c',
      'Case_Number__c',
      'NumberOfEmployees',
      'Amount__c',
    ]) {
      expect(kindOf(name), name).toBeUndefined();
    }
  });

  it('asks for whole numbers of eight digits where the name leaves a doubt', () => {
    expect(kindOf('Mobile__c', { precision: 16, scale: 2 })).toBeUndefined();
    expect(kindOf('Mobile__c', { precision: 5, scale: 0 })).toBeUndefined();
    expect(kindOf('Passport__c', { precision: 6, scale: 0 })).toBeUndefined();
    expect(kindOf('Passport__c', { precision: 9, scale: 0 })).toBe('identity');
    // The name says it for sure, a word for a number beside it or not.
    expect(kindOf('Mobile_Number__c', { precision: 16, scale: 2 })).toBe('phone');
    expect(kindOf('SSN_Last_4__c', { precision: 4, scale: 0 })).toBe('identity');
    // No number to dial is held in five digits, whatever the name says.
    expect(kindOf('Phone_Number__c', { precision: 5, scale: 0 })).toBeUndefined();
    expect(personalNumberOf('Mobile__c', 'int', { digits: 9 })).toBe('phone');
    expect(personalNumberOf('Mobile__c', 'int', { digits: 4 })).toBeUndefined();
  });

  it('reads the name alone where the describe gives no room', () => {
    expect(personalNumberOf('Mobile__c', 'double')).toBe('phone');
    expect(personalNumberOf('Mobile_Usage__c', 'double')).toBeUndefined();
  });

  it('reads no other type: an amount, a percentage, a text', () => {
    for (const type of ['currency', 'percent', 'string', 'phone', 'picklist', 'boolean', 'date']) {
      expect(personalNumberOf('Mobile__c', type, WHOLE), type).toBeUndefined();
    }
  });
});

describe('what is read of a field of numbers', () => {
  it('tells its type, and its digits before the decimals', () => {
    expect(['double', 'Int', 'long'].every(isNumberType)).toBe(true);
    expect(['currency', 'percent', 'string'].some(isNumberType)).toBe(false);
    expect(wholeDigitsOf({ precision: 18, scale: 2 })).toBe(16);
    expect(wholeDigitsOf({ digits: 9, precision: 0, scale: 0 })).toBe(9);
    expect(wholeDigitsOf({ precision: 0, scale: 0, digits: 0 })).toBeUndefined();
  });

  it('tells a count or a sum by the words of its name', () => {
    expect(countsOrMeasures('Phone_Count__c', 'double')).toBe(true);
    expect(countsOrMeasures('Passport_Fee__c', 'currency')).toBe(true);
    expect(countsOrMeasures('Number_Of_Phone__c', 'double')).toBe(true);
    expect(countsOrMeasures('Phone__c', 'double')).toBe(false);
    expect(countsOrMeasures('Phone_Count__c', 'string')).toBe(false);
  });
});

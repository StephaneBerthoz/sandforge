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

  it('reads whose number it is before it, whatever the words count elsewhere', () => {
    for (const name of [
      'After_Hours_Phone__c',
      'Business_Hours_Phone__c',
      'Subscription_Contact_Phone__c',
      'Users_Phone__c',
      'Brand_Manager_Phone__c',
      'Level_2_Phone__c',
      'Cost_Center_Phone__c',
      'Budget_Owner_Phone__c',
      'Bank_Account_Manager_Phone__c',
      'Phone_Number_Of_Contact__c',
    ]) {
      expect(kindOf(name), name).toBe('phone');
      expect(countsOrMeasures(name, 'double'), name).toBe(false);
    }
    for (const name of [
      'Plan_Member_SSN__c',
      'Data_Subject_SSN__c',
      'Plan_Holder_Passport__c',
      'Fee_Payer_SSN__c',
    ]) {
      expect(kindOf(name), name).toBe('identity');
      expect(countsOrMeasures(name, 'double'), name).toBe(false);
    }
    expect(kindOf('Expense_Card_Number__c')).toBe('account');
    expect(countsOrMeasures('Expense_Card_Number__c', 'double')).toBe(false);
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
      'Cout_Mensuel_Du_Portable__c',
      'Total_Phone__c',
      'Client_Nb_Telephone__c',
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

  it('leaves what is counted by the way it came, by what it is or by how it was paid', () => {
    for (const name of [
      'Orders_Mobile__c',
      'Leads_Mobile__c',
      'Visitors_Mobile__c',
      'Users_Mobile__c',
      'Visitors_New_Mobile__c',
      'Devices_Mobile__c',
      'Lignes_Mobile__c',
      'Contrats_Mobile__c',
      'Sales_Mobile__c',
      'Ventes_Portable__c',
      'Stock_Portable__c',
      'Stock_Mobile_Phone__c',
      'Battery_Cell__c',
      'Battery_Cell_Number__c',
      'Leads_WhatsApp__c',
      'Orders_Phone__c',
      'Commandes_Telephone__c',
      'Contracts_Fax__c',
      'Orders_Credit_Card__c',
      'Demandes_Passeport__c',
      'Mobile_Verified__c',
      'Headphone__c',
    ]) {
      expect(kindOf(name), name).toBeUndefined();
    }
  });

  it('takes a mobile for a number where the word before says whose it is, or which one', () => {
    for (const name of [
      'Client_Mobile__c',
      'Plan_Member_Mobile__c',
      'Orders_Contact_Mobile__c',
      'Emergency_Contact_Cell__c',
      'After_Hours_Mobile__c',
      'Level_2_Mobile__c',
      'Verified_Mobile__c',
      'Account_WhatsApp__c',
      'Mobile_Technicien__c',
      'Orders_Mobile_Number__c',
      'Sales_Phone__c',
      'Visitors_Phone__c',
    ]) {
      expect(kindOf(name), name).toBe('phone');
    }
  });

  it('asks for whole numbers of eight digits where the name leaves a doubt', () => {
    expect(kindOf('Mobile__c', { precision: 16, scale: 2 })).toBeUndefined();
    expect(kindOf('Mobile__c', { precision: 5, scale: 0 })).toBeUndefined();
    expect(kindOf('Passport__c', { precision: 6, scale: 0 })).toBeUndefined();
    expect(kindOf('Passport__c', { precision: 9, scale: 0 })).toBe('identity');
    // Decimals say an amount, whatever else the name says but a number.
    for (const name of ['Securite_Sociale__c', 'Social_Security__c', 'Telephone_2__c']) {
      expect(kindOf(name, { precision: 16, scale: 2 }), name).toBeUndefined();
    }
    for (const name of ['NIR__c', 'Num_Secu__c', 'Card_Number__c']) {
      expect(kindOf(name, { precision: 18, scale: 2 }), name).toBeDefined();
    }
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
    for (const name of [
      'Number_Of_Calls__c',
      'Nb_Portables__c',
      'Total_Phones__c',
      'Phone_Count_2__c',
      'Phone_Minutes_Used__c',
      'Phone_Cost_Per_Month__c',
      'Passport_Fee_EUR__c',
      'Card_Limit__c',
      'Credit_Card_Balance__c',
      'Solde_Compte_Bancaire__c',
      'Cout_Portable__c',
    ]) {
      expect(countsOrMeasures(name, 'double'), name).toBe(true);
    }
  });

  it('takes for a count no name that leaves a doubt, nor one that counts something else', () => {
    for (const name of [
      // What stands after the phone is no count of it.
      'Phone_Used__c',
      'Phone_Level__c',
      'Phone_Plan__c',
      'Phone_Status__c',
      'Passport_Expiry_Year__c',
      // A sum, a limit, and nothing that says of what.
      'Total__c',
      'Contact_Points__c',
      'Max_Value__c',
    ]) {
      expect(countsOrMeasures(name, 'double'), name).toBe(false);
    }
  });
});

import { describe, expect, it } from 'vitest';
import { personalFieldsFirst } from './personal-field-order.js';

describe('personalFieldsFirst', () => {
  it('names a name, an email and a phone before the parts of an address the alphabet puts first', () => {
    expect(
      personalFieldsFirst([
        'BillingCity',
        'BillingCountry',
        'Description',
        'DunsNumber',
        'Fax',
        'Name',
        'Phone',
        'Support_Email__c',
        'Website',
      ]),
    ).toEqual([
      'Name',
      'Support_Email__c',
      'Fax',
      'Phone',
      'BillingCity',
      'BillingCountry',
      'Description',
      'DunsNumber',
      'Website',
    ]);
  });

  it('begins with the name of the record, then those of the people beside it, custom ones among them', () => {
    expect(
      personalFieldsFirst([
        'AssistantName',
        'Company',
        'FirstName',
        'LastName',
        'Nom_du_conjoint__c',
        'Phone_First_Name__c',
        'Spouse_Name__c',
      ]),
    ).toEqual([
      'FirstName',
      'LastName',
      'Company',
      'AssistantName',
      'Nom_du_conjoint__c',
      'Phone_First_Name__c',
      'Spouse_Name__c',
    ]);
  });

  it('names a field that holds something before one nobody filled, and a name nobody filled after both', () => {
    expect(
      personalFieldsFirst(
        ['AssistantName', 'BillingCity', 'BillingState', 'Name', 'Phone'],
        ['AssistantName', 'BillingState', 'Phone'],
      ),
    ).toEqual(['Name', 'BillingCity', 'AssistantName', 'Phone', 'BillingState']);
  });

  it('reads the field of a path and not its object, in other languages too, and takes no word about an address for one', () => {
    expect(
      personalFieldsFirst([
        'Contact.EmailBouncedReason',
        'Email_Log__c.Body_10__c',
        'Email_Log__c.Body_2__c',
        'Contact.Courriel_perso__c',
        'Contact.Vorname__c',
        'Contact.LastName',
      ]),
    ).toEqual([
      'Contact.LastName',
      'Contact.Vorname__c',
      'Contact.Courriel_perso__c',
      'Contact.EmailBouncedReason',
      'Email_Log__c.Body_2__c',
      'Email_Log__c.Body_10__c',
    ]);
  });

  it('keeps every field once and leaves the list it was given as it was', () => {
    const fields = ['Website', 'Name'];
    expect(personalFieldsFirst(fields, ['Gone__c'])).toEqual(['Name', 'Website']);
    expect(fields).toEqual(['Website', 'Name']);
  });
});

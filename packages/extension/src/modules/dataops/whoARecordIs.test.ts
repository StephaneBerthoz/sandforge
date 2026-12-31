import { describe, expect, it } from 'vitest';

import { textField } from '../../test/textsOrg.js';
import type { DescribedField } from './DataQualityScanner.js';
import { fieldsOfWhoItIs } from './whoARecordIs.js';

const fieldsOf = (...fields: Array<ReturnType<typeof textField>>): DescribedField[] =>
  fields.map((field) => ({ label: field.name, ...field })) as unknown as DescribedField[];

const CONTACT = fieldsOf(
  textField('FirstName', 'string'),
  textField('LastName', 'string'),
  textField('Email', 'email'),
  textField('Phone', 'phone'),
  textField('MailingStreet', 'textarea'),
  textField('MailingCity', 'string'),
  textField('Fax_du_bureau__c', 'phone'),
  textField('Title', 'string'),
  textField('Department', 'string'),
  textField('Description', 'textarea'),
  textField('Notes__c', 'textarea'),
);

/** The fields that say who a record is, by name. */
const saying = (objectApiName: string, fields: readonly DescribedField[]): string[] =>
  fields.filter(fieldsOfWhoItIs(objectApiName, fields)).map(({ name }) => name);

describe('fieldsOfWhoItIs', () => {
  it('names the names, the addresses and the numbers of a person, and none of what is written about them', () => {
    expect(saying('Contact', CONTACT)).toEqual([
      'FirstName',
      'LastName',
      'Email',
      'Phone',
      'MailingStreet',
      'MailingCity',
      'Fax_du_bureau__c',
    ]);
    expect(saying('Lead', CONTACT)).toEqual(saying('Contact', CONTACT));
  });

  it('names what an account is called, where it is and how it is reached', () => {
    const account = fieldsOf(
      textField('Name', 'string'),
      textField('Phone', 'phone'),
      textField('BillingStreet', 'textarea'),
      textField('PersonEmail', 'email'),
      textField('Site', 'string'),
      textField('Description', 'textarea'),
    );
    expect(saying('Account', account)).toEqual(['Name', 'Phone', 'BillingStreet', 'PersonEmail']);
  });

  it('reads an object an admin added whose records are people as a contact, and no other', () => {
    const patient = fieldsOf(
      textField('Name', 'string'),
      textField('First_Name__c', 'string'),
      textField('Last_Name__c', 'string'),
      textField('Notes__c', 'textarea'),
    );
    expect(saying('Patient__c', patient)).toEqual(['Name', 'First_Name__c', 'Last_Name__c']);
    // An invoice, a case or an opportunity is no one: what it says of the person is about them.
    expect(saying('Invoice__c', patient)).toEqual([]);
    expect(
      saying(
        'Case',
        fieldsOf(textField('SuppliedName', 'string'), textField('SuppliedEmail', 'email')),
      ),
    ).toEqual([]);
    expect(saying('Opportunity', fieldsOf(textField('Name', 'string')))).toEqual([]);
  });
});

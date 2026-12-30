import { describe, expect, it } from 'vitest';
import {
  VALIDATED_SENDER,
  contactPointOf,
  holdsRecipients,
  isNumberOfPhoneField,
  isReservedEmailDomain,
  isShortOfAPhone,
  isWholePhone,
  isWrittenPhone,
  namesAPhone,
  takesText,
} from './contact-points.js';

describe('holdsRecipients', () => {
  it('names the fields of an email that take addresses alone, and no text named for one', () => {
    expect(['ToAddress', 'CcAddress', 'BccAddress', 'RelationAddress'].every(holdsRecipients)).toBe(
      true,
    );
    expect(holdsRecipients('Notification_Email__c')).toBe(false);
  });
});

describe('contactPointOf', () => {
  it('tells an email or a phone field by its type, whatever its name', () => {
    expect(contactPointOf('Backup__c', 'email')).toBe('email');
    expect(contactPointOf('Direct_Line__c', 'phone')).toBe('phone');
  });

  it('tells a text by the words of its name', () => {
    expect(contactPointOf('Courriel__c', 'string')).toBe('email');
    expect(contactPointOf('Tel__c', 'string')).toBe('phone');
    expect(contactPointOf('SMS_Number__c', 'string')).toBe('phone');
    for (const name of ['WhatsApp__c', 'WhatsApp_Number__c', 'ContactWhatsApp__c', 'Whatsapp__c']) {
      expect(contactPointOf(name, 'string'), name).toBe('phone');
    }
    expect(contactPointOf('ToAddress', 'textarea')).toBe('email');
    expect(contactPointOf('RelationAddress', 'string')).toBe('email');
  });

  it("tells the copy of an email's sender, which an org describes as a restricted picklist", () => {
    expect(contactPointOf(VALIDATED_SENDER, 'picklist')).toBe('email');
    expect(contactPointOf('ValidatedFromAddress', 'PICKLIST')).toBe('email');
    // An org's own field of that name is another field.
    expect(contactPointOf('ValidatedFromAddress__c', 'picklist')).toBeUndefined();
  });

  it('leaves a flag, a choice, and a name that only holds the letters of one', () => {
    expect(contactPointOf('Email_Opt_Out__c', 'boolean')).toBeUndefined();
    expect(contactPointOf('Phone_Type__c', 'picklist')).toBeUndefined();
    expect(contactPointOf('Hotel_Name__c', 'string')).toBeUndefined();
    expect(contactPointOf('Mailbox_Size__c', 'string')).toBeUndefined();
  });
});

describe('isNumberOfPhoneField', () => {
  it('takes any number of a phone field, and one long enough of a text named for one', () => {
    expect(isNumberOfPhoneField('Direct_Line__c', 'phone', '1234')).toBe(true);
    expect(isNumberOfPhoneField('SMS_Number__c', 'string', '4158675309')).toBe(true);
    expect(isNumberOfPhoneField('Phone_Extension__c', 'string', '1234')).toBe(false);
    expect(isNumberOfPhoneField('AccountNumber', 'string', '4158675309')).toBe(false);
    expect(isNumberOfPhoneField('Direct_Line__c', 'phone', 'ask for Jane')).toBe(false);
  });
});

describe('the values that hold one', () => {
  it('tells a number written to be dialled from a date and a short code', () => {
    expect(isWholePhone('+33 6 12 34 56 78')).toBe(true);
    expect(isWholePhone('after six')).toBe(false);
    expect(isWrittenPhone('06 12 34 56 78')).toBe(true);
    expect(isWrittenPhone('01/02/2026')).toBe(false);
    expect(isShortOfAPhone('ext. 1234')).toBe(true);
    expect(isShortOfAPhone('612 34 56')).toBe(false);
  });

  it('tells the domains no mailbox is at', () => {
    expect(isReservedEmailDomain('mail.example.com')).toBe(true);
    expect(isReservedEmailDomain('acme.invalid')).toBe(true);
    expect(isReservedEmailDomain('example.acme.com')).toBe(false);
  });
});

describe('the fields read by their name or type alone', () => {
  it('tells a phone by its name without its suffix, and the types that take no text', () => {
    expect(['MobilePhone', 'Telefono__c', 'Tel__c', 'Fax__pc'].every(namesAPhone)).toBe(true);
    expect(['Hotel__c', 'Telling__c', 'Email'].some(namesAPhone)).toBe(false);
    expect(['string', 'phone', 'picklist', 'url'].every(takesText)).toBe(true);
    expect(['double', 'date', 'Boolean', 'currency'].some(takesText)).toBe(false);
  });
});

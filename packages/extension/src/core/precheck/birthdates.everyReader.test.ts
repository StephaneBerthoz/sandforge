import { describe, expect, it } from 'vitest';

import {
  READERS_OF_EVERYTHING,
  READERS_OF_STANDARD,
  type ReadField,
  type Reader,
} from '../../test/everyReader.js';
import { PIIDetector } from './PIIDetector.js';

/**
 * A birthdate under a short English name, `DOB__c`, went as the source held it
 * in a run in the mode standard, while `Fecha_Nacimiento__c` was replaced. Each
 * way of naming one is read by every module, and what is done on a birthday,
 * or of a date of birth, keeps its value.
 */

/** Written `Name__c:type`, a text without. */
const field = (written: string): ReadField => {
  const [name = '', type = 'string'] = written.split(':');
  return { name, type, ...(type === 'string' && { length: 80 }) };
};

const BIRTHDATES = [
  'DOB__c:date',
  'DOB_Text__c',
  'Spouse_DOB__c:date',
  'PatientDOB__c:datetime',
  'Insured_DOB__c',
  'DOB_Date__c:date',
  'Birthday__c:date',
  'Child_Birthday__c:date',
  'Member_Birthday__c',
  'Birthday_Date__c:datetime',
  'Birth_Day__c:date',
  'Birth_Date__c:date',
  'BirthDate2__c:date',
  'Employee_Birth_Date__c',
  'Date_Of_Birth__c:date',
  'Date_Naissance__c:date',
  'Date_de_naissance_conjoint__c:date',
  'Geburtsdatum__c:date',
];

const LOOK_ALIKES = [
  'Birthday_Email_Sent_Date__c:date',
  'Last_Birthday_Card_Sent__c:date',
  'Birthday_Voucher_Expiry__c:date',
  'Birthday_Reminder_Date__c:date',
  'Birthday_Party_Date__c:date',
  'Company_Birthday__c:date',
  'Birthday_Card__c',
  'Birthday_Message__c',
  'Birthday_Offer_Code__c',
  'Birthday_Party_Venue__c',
  'Birthday_Month__c:picklist',
  'Birthday_Discount__c:percent',
  'Birthday_Club__c:boolean',
  'Is_Birthday__c:boolean',
  'DOB_Verified__c:boolean',
  'DOB_Format__c',
  'DOB_Permit__c',
  'DOB_Number__c',
];

const READERS = [
  ...Object.entries(READERS_OF_STANDARD).map(([name, read]) => [`${name}, standard`, read]),
  ...Object.entries(READERS_OF_EVERYTHING).map(([name, read]) => [`${name}, everything`, read]),
] as Array<[string, Reader]>;

describe('a birthdate, whatever its name', () => {
  it.each(READERS)('is taken by %s, and what is done on a birthday is not', async (_, read) => {
    const names = await read('Contact', [...BIRTHDATES, ...LOOK_ALIKES].map(field), true);
    expect([...names].sort()).toEqual(BIRTHDATES.map((written) => field(written).name).sort());
  });

  it('is read by its label where its API name says nothing', () => {
    const { piiFields } = new PIIDetector().detectPII('Contact', [
      { apiName: 'Field_1__c', label: 'DOB', type: 'date' },
      { apiName: 'Field_2__c', label: 'D.O.B.', type: 'string' },
      { apiName: 'Field_3__c', label: 'Birthday', type: 'date' },
      { apiName: 'Field_4__c', label: 'Birth Date', type: 'date' },
      { apiName: 'Field_5__c', label: 'Date of Birth', type: 'date' },
      { apiName: 'Field_6__c', label: 'Birthday card sent on', type: 'date' },
      { apiName: 'Field_7__c', label: 'DOB verified', type: 'boolean' },
      { apiName: 'Field_8__c', label: 'Birthday offer', type: 'string' },
    ]);
    expect(piiFields.map(({ fieldApiName }) => fieldApiName).sort()).toEqual([
      'Field_1__c',
      'Field_2__c',
      'Field_3__c',
      'Field_4__c',
      'Field_5__c',
    ]);
  });

  it('is never read by a short name on a key a write may match on', () => {
    const { piiFields } = new PIIDetector().detectPII('Contact', [
      { apiName: 'DOB__c', label: 'DOB', type: 'string', externalId: true },
      { apiName: 'Birthday__c', label: 'Birthday', type: 'string', unique: true },
    ]);
    expect(piiFields).toEqual([]);
  });
});

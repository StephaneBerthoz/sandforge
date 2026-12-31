import { describe, expect, it } from 'vitest';

import {
  READERS_OF_EVERYTHING,
  READERS_OF_STANDARD,
  type ReadField,
  type Reader,
} from '../../test/everyReader.js';
import { PIIDetector } from './PIIDetector.js';

/**
 * The country, the type, the dates and the status of a passport were replaced
 * as its number in English, where they kept their value in the other
 * languages. A name that says the number, that holds the paper alone or that
 * joins it to what is said of it, "license and state", is replaced; one that
 * says something of it is not.
 */

/** Written `Name__c:type`, a text without. */
const field = (written: string): ReadField => {
  const [name = '', type = 'string'] = written.split(':');
  return { name, type, ...(type === 'string' && { length: 40 }) };
};

const NUMBERS = [
  'Passport__c',
  'Passport_Number__c',
  'PassportNo__c',
  'Second_Passport__c',
  'Spouse_Passport_Number__c',
  'Country_Manager_Passport__c',
  'Passport_Type_And_Number__c',
  'Valid_Passport_Number__c',
  'Drivers_License__c',
  'Driver_License_Number__c',
  'State_Drivers_License__c',
  'Driving_Licence__c',
  'Driving_License_Number__c',
  'National_ID__c',
  'NationalId__c',
  'SSN__c',
  'Employee_SSN__c',
  'Social_Security_Number__c',
  'Numero_Passeport__c',
  'Pasaporte__c',
  // The number and what is said of it, in one field.
  'Drivers_License_Number_and_State__c',
  'Driver_s_License_Number_and_State__c',
  'Driver_License_and_State__c',
  'Drivers_License_with_State__c',
  'DriversLicense_State_or_Number__c',
  'SSN_and_State__c',
  'SSN_and_Birth_Date__c',
  'Passport_and_Expiry__c',
  'Passport_and_Country__c',
  'Passport_Number_and_Country__c',
  'Country_and_Passport__c',
  'National_ID_and_Type__c',
  'Passeport_et_Pays__c',
  'Pasaporte_y_Pais__c',
  'Passaporto_e_Stato__c',
  'Passaporte_com_Validade__c',
  'Reisepass_und_Land__c',
  'Paspoort_en_Land__c',
  'DNI_y_Pais__c',
];

const OF_THEM = [
  'Passport_Country__c',
  'Passport_Country_Code__c',
  'Passport_Type__c',
  'Passport_Status__c',
  'Passport_Issuing_Country__c',
  'Passport_Issuing_Authority__c',
  'Passport_Expiry_Text__c',
  'Passport_Expiry__c:date',
  'Passport_Number_Status__c',
  'Country_Of_Passport__c',
  'Type_Of_Passport__c:picklist',
  'Drivers_License_State__c',
  'Drivers_License_Class__c',
  'Driving_Licence_Category__c',
  'Driving_Licence_Valid_Until__c:date',
  'Driver_License_Expiration_Date__c:date',
  'National_ID_Type__c',
  'National_ID_Country__c:picklist',
  'SSN_Status__c',
  'SSN_Verified__c:boolean',
  'Pais_Pasaporte__c',
  'Statut_Passeport__c',
  // Two things said of it, and no number.
  'Passport_Type_and_Country__c',
  'Passport_Place_and_Date_of_Issue__c',
  'Type_and_Status_of_Passport__c',
  'Drivers_License_State_and_Class__c',
  'Passport_Number_Status_and_Date__c',
  'Passport_and_Visa_Status__c',
  'E_Passport_Country__c',
  'Pays_et_Type_Passeport__c',
  'Tipo_y_Pais_Pasaporte__c',
  'Fecha_de_Emision_y_Vencimiento_Pasaporte__c',
  'Passeport_en_Cours_de_Validite__c',
];

const READERS = [
  ...Object.entries(READERS_OF_STANDARD).map(([name, read]) => [`${name}, standard`, read]),
  ...Object.entries(READERS_OF_EVERYTHING).map(([name, read]) => [`${name}, everything`, read]),
] as Array<[string, Reader]>;

describe('a passport, a licence and a national number', () => {
  it.each(READERS)(
    'have their number taken by %s, and their country, their type, their dates and their status left',
    async (_, read) => {
      const names = await read('Contact', [...NUMBERS, ...OF_THEM].map(field), true);
      expect([...names].sort()).toEqual(NUMBERS.map((written) => field(written).name).sort());
    },
  );

  it('are read by their label where the API name says nothing, and by the API name where it does', () => {
    const { piiFields } = new PIIDetector().detectPII('Contact', [
      { apiName: 'Field_1__c', label: 'Passport number', type: 'string' },
      { apiName: 'Field_2__c', label: 'Passport country', type: 'string' },
      { apiName: 'Field_3__c', label: 'Passport expiry date', type: 'date' },
      { apiName: 'Passport_Country__c', label: 'Passport', type: 'string' },
      { apiName: 'Passport__c', label: 'Passport type and number', type: 'string' },
      { apiName: 'Field_4__c', label: 'Passport and State', type: 'string' },
      { apiName: 'Field_5__c', label: 'Driving license # & State', type: 'string' },
      { apiName: 'Field_6__c', label: 'Pasaporte / País', type: 'string' },
      { apiName: 'Field_7__c', label: 'Passport type/country', type: 'string' },
      { apiName: 'Field_8__c', label: 'Passport expiry (dd/mm/yyyy)', type: 'string' },
    ]);
    expect(piiFields.map(({ fieldApiName }) => fieldApiName).sort()).toEqual([
      'Field_1__c',
      'Field_4__c',
      'Field_5__c',
      'Field_6__c',
      'Passport__c',
    ]);
  });

  it("are read by a label that says a driver's license, however it is typed", () => {
    const labelled = (labels: string[]): string[] =>
      new PIIDetector()
        .detectPII(
          'Contact',
          labels.map((label, i) => ({ apiName: `Field_${i}__c`, label, type: 'string' })),
        )
        .piiFields.map(({ fieldApiName }) => labels[Number(/\d+/.exec(fieldApiName)![0])]);
    const theirs = [
      'Driver License',
      "Driver's License",
      'Driver’s Licence Number',
      'Drivers License',
      "Drivers' License #",
      "Driver's License # & State",
      "State Driver's License",
    ];
    expect(labelled(theirs)).toEqual(theirs);
    expect(
      labelled([
        "Driver's License State",
        "Driver's License Class",
        'Drivers License Expiration Date',
        "Driver's Licence Verified",
        "Driver's Name of the Truck",
        'Drivers Licensed',
        'Number of Drivers',
        'Screwdriver License',
        'Software License',
      ]),
    ).toEqual([]);
  });
});

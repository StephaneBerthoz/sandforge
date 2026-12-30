import { describe, it, expect } from 'vitest';
import type { FieldRule } from '@sandforge/shared';
import { PREBUILT_SEED_TEMPLATES } from '@sandforge/shared';
import {
  contactPointFieldsReplaced,
  contactPointFieldsSet,
  rulesOfTheRun,
  withContactPointsKept,
} from './templateContactPoints';

const fixed = (fieldApiName: string, staticValue: string, fieldType?: string): FieldRule => ({
  fieldApiName,
  ruleType: 'static',
  config: { staticValue },
  ...(fieldType ? { fieldType } : {}),
});

const fieldsOf = (fieldRules: FieldRule[]): string[] =>
  contactPointFieldsSet([{ objectApiName: 'Contact', fieldRules }]);

describe('contactPointFieldsSet', () => {
  it('names the email and phone fields a rule sets to one someone may be reached at', () => {
    expect(
      fieldsOf([
        fixed('Email', 'jane@acme.com'),
        fixed('Reach__c', '+33 6 12 34 56 78', 'phone'),
        {
          fieldApiName: 'Backup_Email__c',
          ruleType: 'sequence',
          config: { sequencePrefix: 'user{n}@acme.com' },
        },
        {
          fieldApiName: 'MobilePhone',
          ruleType: 'regex',
          config: { regexPattern: '06########' },
        },
        {
          fieldApiName: 'Fax',
          ruleType: 'picklist_random',
          config: { picklistValues: ['01 23 45 67 89'] },
        },
      ]),
    ).toEqual([
      'Contact.Email',
      'Contact.Reach__c',
      'Contact.Backup_Email__c',
      'Contact.MobilePhone',
      'Contact.Fax',
    ]);
  });

  it('knows a field by the words the run reads it by, in French as in English', () => {
    expect(
      fieldsOf([
        fixed('Tel__c', '06 12 34 56 78'),
        fixed('Phone', '٠٥٠ ١٢٣ ٤٥٦٧'),
        fixed('SMS_Number__c', '+33 6 12 34 56 78'),
        fixed('Courriel__c', 'jane@acme.com'),
        fixed('Hotel_Name__c', 'jane@acme.com'),
      ]),
    ).toEqual(['Contact.Tel__c', 'Contact.Phone', 'Contact.SMS_Number__c', 'Contact.Courriel__c']);
  });

  it('knows a field by the type the org gives it, before its rule and its name', () => {
    const objects = [
      {
        objectApiName: 'Contact',
        fieldRules: [fixed('Direct_Line__c', '4158675309'), fixed('Email_Count__c', '12345678')],
        rows: [{ key: 'a', values: { Hotline__c: '4158675309', Mobile_Users__c: 120 } }],
      },
    ];
    expect(contactPointFieldsSet(objects)).toEqual(['Contact.Mobile_Users__c']);
    const described = [
      {
        objectApiName: 'Contact',
        fields: [
          { name: 'Direct_Line__c', type: 'phone' },
          { name: 'Email_Count__c', type: 'double' },
          { name: 'Hotline__c', type: 'phone' },
          { name: 'Mobile_Users__c', type: 'double' },
        ],
      },
    ];
    expect(contactPointFieldsSet(objects, described)).toEqual([
      'Contact.Direct_Line__c',
      'Contact.Hotline__c',
    ]);
    // Another object's fields say nothing of these.
    expect(contactPointFieldsSet(objects, [{ ...described[0], objectApiName: 'Lead' }])).toEqual([
      'Contact.Mobile_Users__c',
    ]);
  });

  it('reads the addresses and numbers written in any text of a row or a pick', () => {
    expect(
      contactPointFieldsSet([
        {
          objectApiName: 'Case',
          fieldRules: [
            {
              fieldApiName: 'Subject',
              ruleType: 'picklist_random',
              config: { picklistValues: ['Late delivery', 'Call 06 12 34 56 78'] },
            },
          ],
          rows: [
            { key: 'a', values: { Description: 'Write to jane@acme.com', Origin: 'Phone' } },
            { key: 'b', values: { Reason: 'Since 01/02/2026', Comments: '12 500 euros' } },
          ],
        },
      ]),
    ).toEqual(['Case.Subject', 'Case.Description']);
  });

  it('names no field that holds none, nor an address that reaches nobody', () => {
    expect(
      fieldsOf([
        fixed('Email', 'jane@acme.example'),
        fixed('Backup_Email__c', 'jane@mail.example.com'),
        fixed('Phone_Extension__c', '1234'),
        fixed('AccountNumber', '0012345678'),
        fixed('HasOptedOutOfEmail', 'false', 'boolean'),
        fixed('Email_Count__c', '12345678', 'double'),
        { fieldApiName: 'Phone', ruleType: 'faker', config: { fakerMethod: 'phone' } },
      ]),
    ).toEqual([]);
  });

  it('reads the rows an object carries', () => {
    expect(
      contactPointFieldsSet([
        {
          objectApiName: 'Case',
          fieldRules: [],
          rows: [
            { key: 'a', values: { SuppliedEmail: 'jane@acme.com', Subject: 'Call me' } },
            { key: 'b', values: { SuppliedEmail: 'lee@acme.com', SuppliedPhone: null } },
          ],
        },
      ]),
    ).toEqual(['Case.SuppliedEmail']);
  });

  it('finds none in the built-in templates, which draw theirs', () => {
    for (const template of PREBUILT_SEED_TEMPLATES) {
      expect(contactPointFieldsSet(template.objects)).toEqual([]);
    }
  });
});

describe('contactPointFieldsReplaced', () => {
  it('names each field of a run’s result that got one that reaches nobody', () => {
    const result = {
      objectResults: [
        { objectApiName: 'Account' },
        {
          objectApiName: 'Contact',
          contactPointsReplaced: [
            { field: 'Email', kind: 'email' },
            { field: 'Tel__c', kind: 'phone' },
          ],
        },
      ],
    } as Parameters<typeof contactPointFieldsReplaced>[0];
    expect(contactPointFieldsReplaced(result)).toEqual(['Contact.Email', 'Contact.Tel__c']);
  });
});

describe('rulesOfTheRun', () => {
  it('gives the rules of the objects chosen, with the types the org describes', () => {
    const field = {
      fieldApiName: 'Reach__c',
      type: 'phone',
      ruleType: 'static' as const,
      config: { staticValue: '+33612345678' },
    };
    const objects = rulesOfTheRun(
      [
        { objectApiName: 'Contact', fields: [field] },
        { objectApiName: 'Lead', fields: [field] },
      ],
      ['Contact'],
    );
    expect(contactPointFieldsSet(objects)).toEqual(['Contact.Reach__c']);
  });
});

describe('withContactPointsKept', () => {
  it('says the choice in the template, and takes back the one its file made', () => {
    const plain: { name: string; keepContactPoints?: boolean } = { name: 'contacts' };
    const kept = { ...plain, keepContactPoints: true };
    expect(withContactPointsKept(kept, true)).toEqual(kept);
    expect(withContactPointsKept(kept, false)).toEqual(plain);
    expect(withContactPointsKept(plain, true)).toEqual(kept);
  });
});

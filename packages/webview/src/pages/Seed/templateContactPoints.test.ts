import { describe, it, expect } from 'vitest';
import type { FieldRule } from '@sandforge/shared';
import { PREBUILT_SEED_TEMPLATES } from '@sandforge/shared';
import {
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

import { describe, it, expect } from 'vitest';
import type { FieldRule, SeedObjectConfig, SeedRow } from '@sandforge/shared';
import { FieldMapper } from './FieldMapper';
import { AIDataGenerator } from './AIDataGenerator';
import { FakerFallback } from './FakerFallback';
import { isReservedPhone } from './LocaleData';
import {
  OF_AN_ENVIRONMENT,
  pointsReplaced,
  templateContactPointsNote,
  type DescribedPointField,
  type TemplateContactPoint,
} from './templateContactPoints';

const mapper = new FieldMapper({
  aiGenerator: new AIDataGenerator(() => {
    throw new Error('no AI here');
  }),
  fakerFallback: new FakerFallback('en_US'),
});

/** The fields of a contact, as an org's describe types them. */
const CONTACT: ReadonlyMap<string, DescribedPointField> = new Map([
  ['Email', { type: 'email', length: 80 }],
  ['Backup__c', { type: 'email', length: 80 }],
  ['Phone', { type: 'phone', length: 40 }],
  ['Hotline__c', { type: 'phone', length: 40 }],
  ['Direct_Line__c', { type: 'phone', length: 40 }],
  ['SMS_Number__c', { type: 'string', length: 40 }],
  ['Mobile_Users__c', { type: 'double' }],
  ['Phone_Checked_On__c', { type: 'date' }],
  ['Mobile_Number__c', { type: 'string', length: 10 }],
  ['Phone_Extension__c', { type: 'string', length: 10 }],
  ['AccountNumber', { type: 'string', length: 40 }],
  ['Site_Reference__c', { type: 'string', length: 40 }],
  ['HasOptedOutOfEmail', { type: 'boolean' }],
  ['Email_Count__c', { type: 'double' }],
  ['LastName', { type: 'string', length: 80 }],
]);

const fixed = (fieldApiName: string, staticValue: string): FieldRule => ({
  fieldApiName,
  ruleType: 'static',
  config: { staticValue },
});

async function mapped(
  fieldRules: FieldRule[],
  options: {
    count?: number;
    keep?: boolean;
    fields?: ReadonlyMap<string, DescribedPointField>;
    rows?: SeedRow[];
  } = {},
) {
  let replaced: TemplateContactPoint[] = [];
  const object: SeedObjectConfig = {
    objectApiName: 'Contact',
    recordCount: options.rows?.length ?? options.count ?? 1,
    fieldRules,
    excludedFields: [],
    insertOrder: 0,
    batchSize: 200,
    ...(options.rows ? { rows: options.rows } : {}),
  };
  const records = await mapper.mapFields(object, new Map(), undefined, 0, undefined, {
    fields: options.fields ?? CONTACT,
    keep: options.keep === true,
    replaced: (point) => {
      replaced = pointsReplaced(replaced, point);
    },
  });
  return { records, replaced };
}

describe('the email addresses and phone numbers a template sets itself', () => {
  it('writes an email a template fixes as one that reaches nobody, and names its field', async () => {
    const { records, replaced } = await mapped(
      [fixed('Email', 'jane@acme.com'), fixed('Backup__c', 'ops@acme.com')],
      { count: 2 },
    );

    expect(records).toEqual([
      { Email: 'jane@acme.example', Backup__c: 'ops@acme.example' },
      { Email: 'jane@acme.example', Backup__c: 'ops@acme.example' },
    ]);
    expect(replaced).toEqual([
      { field: 'Email', kind: 'email' },
      { field: 'Backup__c', kind: 'email' },
    ]);
  });

  it('writes a phone number a template fixes as a fictional one, the same on every record', async () => {
    const { records, replaced } = await mapped(
      [fixed('Phone', '+33 6 12 34 56 78'), fixed('Hotline__c', '(415) 867-5309')],
      { count: 3 },
    );

    for (const record of records) {
      expect(isReservedPhone(String(record['Phone']), 'fr_FR')).toBe(true);
      expect(isReservedPhone(String(record['Hotline__c']))).toBe(true);
    }
    expect(new Set(records.map((record) => record['Phone'])).size).toBe(1);
    expect(replaced).toEqual([
      { field: 'Phone', kind: 'phone' },
      { field: 'Hotline__c', kind: 'phone' },
    ]);
  });

  it('keeps the addresses of a sequence apart, each reaching nobody', async () => {
    const { records } = await mapped(
      [
        {
          fieldApiName: 'Email',
          ruleType: 'sequence',
          config: { sequenceStart: 1, sequenceStep: 1, sequencePrefix: 'user{n}@acme.com' },
        },
      ],
      { count: 3 },
    );

    expect(records.map((record) => record['Email'])).toEqual([
      'user1@acme.example',
      'user2@acme.example',
      'user3@acme.example',
    ]);
  });

  it('replaces the numbers a digit pattern draws in a phone field', async () => {
    const { records, replaced } = await mapped(
      [{ fieldApiName: 'Phone', ruleType: 'regex', config: { regexPattern: '+3361#######' } }],
      { count: 5 },
    );

    for (const record of records) {
      expect(isReservedPhone(String(record['Phone']), 'fr_FR')).toBe(true);
    }
    expect(replaced).toEqual([{ field: 'Phone', kind: 'phone' }]);
  });

  it('writes a number no longer than the text field that holds it', async () => {
    const { records } = await mapped([fixed('Mobile_Number__c', '0612345678')]);

    const written = records[0]?.['Mobile_Number__c'];
    expect(written).not.toBe('0612345678');
    expect(written === null || String(written).length <= 10).toBe(true);
  });

  it('leaves what only looks like one, and an address that already reaches nobody', async () => {
    const lookalikes = {
      Email: 'jane@acme.example',
      Phone_Extension__c: '1234',
      AccountNumber: '0012345678',
      Site_Reference__c: '912 345 678',
      LastName: 'Phone 0612345678',
      Email_Count__c: '12',
    };
    const { records, replaced } = await mapped([
      ...Object.entries(lookalikes).map(([field, value]) => fixed(field, value)),
      { ...fixed('HasOptedOutOfEmail', 'false'), fieldType: 'boolean' },
    ]);

    expect(records).toEqual([{ ...lookalikes, HasOptedOutOfEmail: false }]);
    expect(replaced).toEqual([]);
  });

  it('knows the field by its name and its rule where the describe could not be read', async () => {
    const { records } = await mapped(
      [
        fixed('Email', 'jane@acme.com'),
        { ...fixed('Reach__c', 'lee@acme.com'), fieldType: 'email' },
        fixed('AccountNumber', '0012345678'),
      ],
      { fields: new Map() },
    );

    expect(records).toEqual([
      { Email: 'jane@acme.example', Reach__c: 'lee@acme.example', AccountNumber: '0012345678' },
    ]);
  });

  it('names the fields of a row and of a pick it replaced', async () => {
    const { replaced } = await mapped(
      [
        {
          fieldApiName: 'Backup__c',
          ruleType: 'picklist_random',
          config: { picklistValues: ['ops@acme.com'] },
        },
      ],
      { rows: [{ key: 'k1', values: { Email: 'jane@acme.com', Phone: '+33 6 12 34 56 78' } }] },
    );

    expect(replaced).toEqual([
      { field: 'Backup__c', kind: 'email' },
      { field: 'Email', kind: 'email' },
      { field: 'Phone', kind: 'phone' },
    ]);
  });

  it('knows the phone fields of a row and of a pick by the types of the org, and leaves a count or a date named for one', async () => {
    const lookalikes = {
      AccountNumber: '4158675309',
      Mobile_Users__c: 120,
      Phone_Checked_On__c: '2026-12-01',
    };
    const { records, replaced } = await mapped(
      [
        {
          fieldApiName: 'Hotline__c',
          ruleType: 'picklist_random',
          config: { picklistValues: ['4158675309'] },
        },
      ],
      {
        rows: [
          {
            key: 'k1',
            values: { Direct_Line__c: '4158675309', SMS_Number__c: 4158675309, ...lookalikes },
          },
        ],
      },
    );

    expect(records[0]).toMatchObject(lookalikes);
    for (const field of ['Hotline__c', 'Direct_Line__c', 'SMS_Number__c']) {
      expect(isReservedPhone(String(records[0]?.[field]))).toBe(true);
    }
    expect(replaced).toEqual([
      { field: 'Hotline__c', kind: 'phone' },
      { field: 'Direct_Line__c', kind: 'phone' },
      { field: 'SMS_Number__c', kind: 'phone' },
    ]);
  });

  it('writes each as the template holds it when the template keeps them', async () => {
    const { records, replaced } = await mapped(
      [
        fixed('Hotline__c', '+33 6 12 34 56 78'),
        {
          fieldApiName: 'Backup__c',
          ruleType: 'picklist_random',
          config: { picklistValues: ['ops@acme.com'] },
        },
      ],
      { keep: true, rows: [{ key: 'k1', values: { Email: 'jane@acme.com' } }] },
    );

    expect(records).toEqual([
      { Hotline__c: '+33 6 12 34 56 78', Backup__c: 'ops@acme.com', Email: 'jane@acme.com' },
    ]);
    expect(replaced).toEqual([]);
  });
});

describe('templateContactPointsNote', () => {
  it('names the fields and how to keep what the template sets, and no value', () => {
    expect(templateContactPointsNote([])).toBeUndefined();
    expect(templateContactPointsNote([{ field: 'Email', kind: 'email' }])).toBe(
      'Email: the template sets email addresses someone may be reached at; the records get ones ' +
        'that reach nobody in their place. To write them as the template holds them, run with ' +
        '--keep-contact-points, or set keepContactPoints to true in the template.',
    );
    expect(
      templateContactPointsNote([
        { field: 'Email', kind: 'email' },
        { field: 'Phone', kind: 'phone' },
      ]),
    ).toMatch(/^Email, Phone: the template sets email addresses and phone numbers someone/);
    // An environment's reader gives the seed no flag: its file has the key.
    expect(templateContactPointsNote([{ field: 'Email', kind: 'email' }], OF_AN_ENVIRONMENT)).toBe(
      'Email: the file sets email addresses someone may be reached at; the records get ones that ' +
        'reach nobody in their place. To write them as the file holds them, set ' +
        'keepContactPoints: true on the resource.',
    );
  });
});

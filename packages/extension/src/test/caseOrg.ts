/**
 * An org of one case, its account and its contact, for the tests of the Apex
 * test class of a record: what a clone of the case reads, and every personal
 * value it holds, none of which may reach the class. A read of a column the
 * real object lacks is refused as the org refuses it (`realDescribes.ts`).
 */
import { vi } from 'vitest';
import type { ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import type { FieldInfo, ForgeExecutorDeps } from '../modules/forge/ForgeExecutor.js';
import { personalFieldsOfMode } from '../modules/dataops/everyPersonalField.js';
import { PIIDetector, personalFieldsByApiName } from '../core/precheck/PIIDetector.js';
import { asTheOrg, readRefusal } from './realDescribes.js';

/** A fake id: the object's prefix and a counter, the length of a real one. */
export const id = (prefix: string, n: number): string =>
  `${prefix}${String(n).padStart(12, '0')}AAA`;
export const ACCOUNT = id('001', 1);
export const CONTACT = id('003', 1);
export const CASE = id('500', 1);
export const OWNER = id('005', 1);
export const BUSINESS_HOURS = id('01m', 1);

export const field = (name: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: name !== 'Id',
  isReference: false,
  type: 'string',
  nillable: true,
  ...more,
});
export const lookup = (name: string, to: string, more: Partial<FieldInfo> = {}): FieldInfo =>
  field(name, { type: 'reference', isReference: true, referenceTo: [to], ...more });

const FIELDS: Record<string, FieldInfo[]> = {
  Account: [
    field('Id', { type: 'id' }),
    field('Name', { nillable: false }),
    field('Phone', { type: 'phone', length: 40 }),
    field('Website', { type: 'url', length: 255 }),
    field('Site', { length: 80 }),
    field('Ledger_Key__c', { length: 40, unique: true, externalId: true }),
    field('BillingStreet', { type: 'textarea', length: 255 }),
    field('BillingCity'),
    field('BillingCountry'),
    field('CreatedDate', { type: 'datetime' }),
    lookup('OwnerId', 'User', { nillable: false, defaultedOnCreate: true }),
  ],
  Contact: [
    field('Id', { type: 'id' }),
    field('FirstName'),
    field('LastName', { nillable: false }),
    field('Email', { type: 'email', length: 80 }),
    field('MobilePhone', { type: 'phone', length: 40 }),
    field('MailingStreet', { type: 'textarea', length: 255 }),
    field('Birthdate', { type: 'date' }),
    lookup('AccountId', 'Account'),
  ],
  Case: [
    field('Id', { type: 'id' }),
    field('Subject', { length: 255 }),
    field('Reason_Given__c', { length: 255 }),
    field('Contact_Since_Birth__c', { type: 'date' }),
    field('Origin_Record__c'),
    field('Status', { type: 'picklist', picklistValues: ['New', 'Closed'] }),
    field('Description', { type: 'textarea', length: 32000 }),
    lookup('AccountId', 'Account'),
    lookup('ContactId', 'Contact'),
    lookup('Support_Hours__c', 'BusinessHours'),
  ],
};

/** The personal values the org holds: none may reach the class. */
export const PERSONAL = [
  'Garnier Plomberie',
  'Amélie',
  'Garnier',
  'amelie.garnier@example.com',
  '+33 6 12 34 56 78',
  '+33 1 23 45 67 89',
  '12 rue des Lilas',
  'Lyon',
  '1984-02-09',
  '1984, 2, 9',
  // Said otherwise than the field that holds them does.
  'AMELIE',
  'garnier-plomberie',
  'GARNIER',
  '06.12.34.56.78',
];

export const ROWS: Record<string, Record<string, unknown>> = {
  Account: {
    Id: ACCOUNT,
    Name: 'Garnier Plomberie',
    Phone: '+33 1 23 45 67 89',
    Website: 'https://www.garnier-plomberie.example',
    Site: 'Workshop 3',
    Ledger_Key__c: 'GARNIER-0042',
    CreatedDate: '2024-05-06T07:08:09.000+0000',
    BillingCountry: 'France',
    BillingStreet: '12 rue des Lilas',
    BillingCity: 'Lyon',
    OwnerId: OWNER,
  },
  Contact: {
    Id: CONTACT,
    FirstName: 'Amélie',
    LastName: 'Garnier',
    Email: 'amelie.garnier@example.com',
    MobilePhone: '+33 6 12 34 56 78',
    MailingStreet: '12 rue des Lilas',
    Birthdate: '1984-02-09',
    AccountId: ACCOUNT,
  },
  Case: {
    Id: CASE,
    Subject: 'Water heater leaking',
    Reason_Given__c: 'AMELIE called back, 06.12.34.56.78',
    Contact_Since_Birth__c: '1984-02-09',
    Origin_Record__c: CONTACT,
    Status: 'New',
    Description: 'Amélie Garnier called from 12 rue des Lilas, +33 6 12 34 56 78.',
    AccountId: ACCOUNT,
    ContactId: CONTACT,
    Support_Hours__c: BUSINESS_HOURS,
  },
};

/** The fields the extension's detector names personal, as discovery asks it. */
export const detect = (fields: ReadonlyArray<{ name: string; type?: string }>): string[] =>
  personalFieldsByApiName(
    new PIIDetector(),
    fields.map((f) => ({ ...f, type: f.type ?? 'string' })),
  );

/** A node as discovery makes it of a clone that anonymizes every personal field. */
function node(objectApiName: string, level: number): ForgeGraphNode {
  const personal = personalFieldsOfMode(
    detect,
    objectApiName,
    FIELDS[objectApiName].map((f) => ({ ...f, type: f.type ?? 'string' })),
    'everything',
  );
  return {
    objectApiName,
    recordCount: 1,
    fieldCount: FIELDS[objectApiName].length,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: personal,
    anonymizeFields: personal,
    level,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: FIELDS[objectApiName].length - 1,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'rest',
  };
}

/** The clone of the case as discovery finds it, every personal field to anonymize. */
export const CASE_GRAPH: ForgeGraph = {
  nodes: [node('Case', 0), node('Account', 1), node('Contact', 1)],
  edges: [
    { sourceObject: 'Account', targetObject: 'Case', relationshipName: 'Cases', type: 'lookup' },
    { sourceObject: 'Contact', targetObject: 'Case', relationshipName: 'Cases', type: 'lookup' },
    {
      sourceObject: 'Account',
      targetObject: 'Contact',
      relationshipName: 'Contacts',
      type: 'lookup',
    },
  ],
  totalRecords: 3,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

/** The org: it answers each read by the object after FROM, and refuses every write. */
export function caseOrg(): ForgeExecutorDeps {
  return {
    describeFields: vi.fn(async (_org: string, object: string) => FIELDS[object] ?? []),
    queryRecords: vi.fn(async (_org: string, soql: string) => {
      const [, columns = '', object = ''] = /SELECT\s+(.+?)\s+FROM\s+(\w+)/is.exec(soql) ?? [];
      const select = columns.split(',').map((column) => column.trim());
      const refused = asTheOrg(
        readRefusal({ object, select }),
        { mode: 'refuse' },
        { fake: 'case' },
      );
      if (refused) throw refused;
      const row = ROWS[object];
      return row && soql.includes(String(row['Id']).slice(0, 15)) ? [{ ...row }] : [];
    }),
    insertRecords: vi.fn(async () => {
      throw new Error('the org was written to');
    }),
    updateRecords: vi.fn(async () => {
      throw new Error('the org was written to');
    }),
    describeObject: vi.fn(async (_org: string, object: string) => ({
      keyPrefix: { Account: '001', Contact: '003', Case: '500' }[object] ?? null,
      recordTypes: [],
    })),
  };
}

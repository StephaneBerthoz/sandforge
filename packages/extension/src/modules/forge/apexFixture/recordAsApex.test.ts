import { describe, expect, it, vi } from 'vitest';
import type { ForgeConfig, ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import type { FieldInfo, ForgeExecutorDeps } from '../ForgeExecutor.js';
import type { GraphDiscoveryService } from '../GraphDiscoveryService.js';
import { ForgeRehearser } from '../rehearsal/ForgeRehearser.js';
import { personalFieldsOfMode } from '../../dataops/everyPersonalField.js';
import { PIIDetector, personalFieldsByApiName } from '../../../core/precheck/PIIDetector.js';
import { APEX_TEXT_LITERAL } from './apexTestClass.js';
import { recordAsApexClass, type RecordAsApexDeps } from './recordAsApex.js';

vi.mock('../../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const ACCOUNT = id('001', 1);
const CONTACT = id('003', 1);
const CASE = id('500', 1);
const OWNER = id('005', 1);
const BUSINESS_HOURS = id('01m', 1);

const field = (name: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: name !== 'Id',
  isReference: false,
  type: 'string',
  nillable: true,
  ...more,
});
const lookup = (name: string, to: string, more: Partial<FieldInfo> = {}): FieldInfo =>
  field(name, { type: 'reference', isReference: true, referenceTo: [to], ...more });

const FIELDS: Record<string, FieldInfo[]> = {
  Account: [
    field('Id', { type: 'id' }),
    field('Name', { nillable: false }),
    field('Phone', { type: 'phone', length: 40 }),
    field('BillingStreet', { type: 'textarea', length: 255 }),
    field('BillingCity'),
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
    field('Subject'),
    field('Status', { type: 'picklist', picklistValues: ['New', 'Closed'] }),
    field('Description', { type: 'textarea', length: 32000 }),
    lookup('AccountId', 'Account'),
    lookup('ContactId', 'Contact'),
    lookup('BusinessHoursId', 'BusinessHours'),
  ],
};

/** The personal values the org holds: none may reach the class. */
const PERSONAL = [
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
];

const ROWS: Record<string, Record<string, unknown>> = {
  Account: {
    Id: ACCOUNT,
    Name: 'Garnier Plomberie',
    Phone: '+33 1 23 45 67 89',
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
    Status: 'New',
    Description: 'Amélie Garnier called from 12 rue des Lilas, +33 6 12 34 56 78.',
    AccountId: ACCOUNT,
    ContactId: CONTACT,
    BusinessHoursId: BUSINESS_HOURS,
  },
};

/** The fields the extension's detector names personal, as discovery asks it. */
const detect = (fields: readonly FieldInfo[]): string[] =>
  personalFieldsByApiName(
    new PIIDetector(),
    fields.map((f) => ({ ...f, type: f.type ?? 'string' })),
  );

/** A node as discovery makes it of a clone that anonymizes every personal field. */
function node(objectApiName: string, level: number): ForgeGraphNode {
  const personal = personalFieldsOfMode(detect, objectApiName, FIELDS[objectApiName], 'everything');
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

const GRAPH: ForgeGraph = {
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

/** One org, both the source and the target of the clone, as the class is made. */
const CONFIG: ForgeConfig = {
  inputMode: 'record',
  recordId: CASE,
  depth: 'direct',
  sourceOrgId: 'dev',
  targetOrgId: 'dev',
  anonymizePII: true,
  anonymizationMode: 'everything',
  skipEmpty: true,
  batchSize: 'auto',
};

/** The org: it answers each read by the object after FROM, and refuses every write. */
function org(): ForgeExecutorDeps {
  return {
    describeFields: vi.fn(async (_org: string, object: string) => FIELDS[object] ?? []),
    queryRecords: vi.fn(async (_org: string, soql: string) => {
      const object = /\bFROM\s+(\w+)/i.exec(soql)?.[1] ?? '';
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

function depsOf(reads: ForgeExecutorDeps, config: ForgeConfig = CONFIG): RecordAsApexDeps {
  const rehearser = new ForgeRehearser({
    reads,
    discoveryService: { personalFields: vi.fn(detect) } as unknown as GraphDiscoveryService,
    composite: vi.fn(async () => {
      throw new Error('a composite call was sent');
    }),
    apiPath: async () => '/services/data/v62.0',
  });
  return {
    prepare: (writer) => rehearser.prepare(writer, GRAPH, config, {}),
    keyPrefixOf: async (object) => (await reads.describeObject?.('dev', object))?.keyPrefix ?? null,
    describeFields: (object) => reads.describeFields('dev', object),
    query: async () => [],
    apiVersion: '62.0',
  };
}

describe('the Apex test class of a record of an org', () => {
  it('holds no value of a personal field the org holds, and writes nothing to the org', async () => {
    const reads = org();
    const result = await recordAsApexClass(depsOf(reads), 'CaseTestSetup');
    if (!result.ok) throw new Error(`${result.code}: ${result.message}`);
    for (const value of PERSONAL) expect(result.cls).not.toContain(value);
    expect(result.cls).toContain(`Description = '${APEX_TEXT_LITERAL}'`);
    expect(result.cls).toContain("Subject = 'Water heater leaking'");
    expect(result.cls).toContain('AccountId = account1.Id');
    expect(result.cls).toContain('ContactId = contact1.Id');
    expect(result.objects.map((o) => o.objectApiName).sort()).toEqual([
      'Account',
      'Case',
      'Contact',
    ]);
    // The records of the org a test does not see: never printed.
    expect(result.cls).not.toContain(BUSINESS_HOURS);
    expect(result.cls).not.toContain(OWNER);
    expect(result.cls).not.toContain('BusinessHoursId');
    expect(reads.insertRecords).not.toHaveBeenCalled();
    expect(reads.updateRecords).not.toHaveBeenCalled();
  });

  it('refuses a clone that anonymized nothing', async () => {
    const result = await recordAsApexClass(
      depsOf(org(), { ...CONFIG, anonymizePII: false }),
      'CaseTestSetup',
    );
    expect(result).toMatchObject({ ok: false, code: 'APEX_NOT_ANONYMIZED' });
  });

  it('reads the standard price book only when a row names one the class does not create', async () => {
    const query = vi.fn(async (soql: string) =>
      soql.includes('Pricebook2') ? [{ Id: id('01s', 1) }] : [],
    );
    const deps: RecordAsApexDeps = {
      prepare: async (writer) => {
        await writer.insertRecords('dev', 'Opportunity', [
          { Name: 'Deal', Pricebook2Id: id('01s', 1) },
        ]);
        return { anonymizedAsWritten: [] };
      },
      keyPrefixOf: async () => '006',
      describeFields: async () => [field('Name'), lookup('Pricebook2Id', 'Pricebook2')],
      query,
      apiVersion: '62.0',
    };
    const result = await recordAsApexClass(deps, 'OpportunityTestSetup');
    expect(result.ok && result.cls).toContain('Pricebook2Id = Test.getStandardPricebookId()');
    expect(query).toHaveBeenCalledTimes(1);
  });
});

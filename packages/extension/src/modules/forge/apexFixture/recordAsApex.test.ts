import { describe, expect, it, vi } from 'vitest';
import type { ForgeConfig, ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import type { FieldInfo, ForgeExecutorDeps } from '../ForgeExecutor.js';
import type { GraphDiscoveryService } from '../GraphDiscoveryService.js';
import { personalFieldsOfMode } from '../../dataops/everyPersonalField.js';
import { PIIDetector, personalFieldsByApiName } from '../../../core/precheck/PIIDetector.js';
import { APEX_TEXT_LITERAL, type ApexTestClassWritten } from './apexTestClass.js';
import { planRecordAsApex, recordAsApexClass } from './recordAsApex.js';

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
  // Said otherwise than the field that holds them does.
  'AMELIE',
  'garnier-plomberie',
  'GARNIER',
  '06.12.34.56.78',
];

const ROWS: Record<string, Record<string, unknown>> = {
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

const DISCOVERY = { personalFields: vi.fn(detect) } as unknown as GraphDiscoveryService;

/** The class of the case of the org, its graph and its reads as given. */
async function classOf(
  reads: ForgeExecutorDeps,
  more: { config?: Partial<ForgeConfig>; graph?: ForgeGraph } = {},
): ReturnType<typeof recordAsApexClass> {
  return recordAsApexClass(
    { reads, discovery: DISCOVERY, apiVersion: '62.0' },
    {
      config: { ...CONFIG, ...more.config },
      graph: more.graph ?? GRAPH,
      defaultClassName: 'CaseTestSetup',
    },
    'CaseTestSetup',
  );
}

function written(result: Awaited<ReturnType<typeof classOf>>): ApexTestClassWritten {
  if (!result.ok) throw new Error(`${result.code}: ${result.message}`);
  return result;
}

describe('the Apex test class of a record of an org', () => {
  it('holds no personal value of the records read, in the field that held it or in another', async () => {
    const reads = org();
    const result = written(await classOf(reads));
    for (const value of PERSONAL) expect(result.cls).not.toContain(value);
    expect(result.cls).toContain(`Description = '${APEX_TEXT_LITERAL}'`);
    // The clone redacts a text for its own record's name: the contact's stayed in the case's.
    expect(result.cls).toContain(`Reason_Given__c = '${APEX_TEXT_LITERAL}'`);
    expect(result.cls).toContain("Website = 'https://example.invalid'");
    expect(result.cls).toContain("Ledger_Key__c = 'account1'");
    expect(result.textsReplaced).toEqual([
      'Account.BillingStreet',
      'Account.Ledger_Key__c',
      'Account.Website',
      'Case.Description',
      'Case.Reason_Given__c',
      'Contact.MailingStreet',
    ]);
    // The rest is the org's own, and the header says which to read.
    expect(result.cls).toContain("Subject = 'Water heater leaking'");
    expect(result.textsAsRead).toEqual(['Account.Site', 'Case.Subject']);
    expect(result.cls).toContain('// As the org holds them: Account.Site, Case.Subject.');
  });

  it('creates the case, its account and its contact, and writes nothing to the org', async () => {
    const reads = org();
    const result = written(await classOf(reads));
    expect(result.cls).toContain('AccountId = account1.Id');
    expect(result.cls).toContain('ContactId = contact1.Id');
    expect(result.objects).toEqual([
      { objectApiName: 'Account', records: 1 },
      { objectApiName: 'Contact', records: 1 },
      { objectApiName: 'Case', records: 1 },
    ]);
    expect(result.notCreated).toEqual([]);
    expect(reads.insertRecords).not.toHaveBeenCalled();
    expect(reads.updateRecords).not.toHaveBeenCalled();
  });

  it('names every field the record holds and the class leaves out, no Id of the org printed', async () => {
    const result = written(await classOf(org()));
    expect(result.leftOut).toEqual([
      { objectApiName: 'Account', field: 'BillingCountry', records: 1, why: 'personal' },
      { objectApiName: 'Account', field: 'OwnerId', records: 1, why: 'user' },
      { objectApiName: 'Case', field: 'BusinessHoursId', records: 1, why: 'orgRecord' },
      { objectApiName: 'Case', field: 'Contact_Since_Birth__c', records: 1, why: 'personal' },
      { objectApiName: 'Case', field: 'Origin_Record__c', records: 1, why: 'orgRecord' },
      { objectApiName: 'Contact', field: 'Birthdate', records: 1, why: 'personal' },
    ]);
    expect(result.cls).toContain(
      '//   Case.BusinessHoursId (1 record(s)): names a record of the org the class does not create.',
    );
    for (const recordId of [ACCOUNT, CONTACT, CASE, OWNER, BUSINESS_HOURS]) {
      expect(result.cls).not.toContain(recordId.slice(0, 15));
    }
    // Apex refuses a class that sets it, whatever the describe says.
    expect(result.cls).not.toContain('CreatedDate');
  });

  it('refuses a clone that anonymized nothing', async () => {
    const result = await classOf(org(), { config: { anonymizePII: false } });
    expect(result).toMatchObject({ ok: false, code: 'APEX_NOT_ANONYMIZED' });
  });

  it('refuses a class one personal field of which the clone left as read, and names it', async () => {
    const nodes = GRAPH.nodes.map((n) =>
      n.objectApiName === 'Contact'
        ? { ...n, anonymizeFields: n.anonymizeFields.filter((name) => name !== 'Email') }
        : n,
    );
    const result = await classOf(org(), { graph: { ...GRAPH, nodes } });
    expect(result).toMatchObject({ ok: false, code: 'APEX_NOT_ANONYMIZED' });
    expect(!result.ok && result.message).toContain('did not anonymize Contact.Email,');
    expect(!result.ok && result.message).toMatch(/No class was written\.$/);
  });

  it('stops when the anonymizer fails, no class made', async () => {
    const reads: ForgeExecutorDeps = {
      ...org(),
      anonymize: () => {
        throw new Error('the anonymizer failed');
      },
    };
    const outcome = await classOf(reads).catch((err: unknown) => err);
    if (outcome instanceof Error) expect(outcome.message).toContain('the anonymizer failed');
    else expect(outcome).toMatchObject({ ok: false });
  });

  it('refuses a clone that holds back the record itself, and says why', async () => {
    const reads = org();
    reads.isObjectCreatable = async (_org, object) => object !== 'Case';
    const result = await classOf(reads);
    expect(result).toMatchObject({
      ok: false,
      code: 'APEX_RECORD_NOT_CREATED',
      message: expect.stringContaining('(Object is not createable on target org)'),
    });
  });

  it('says a record that is not there makes no class', async () => {
    const reads = org();
    reads.queryRecords = async () => [];
    expect(await classOf(reads)).toMatchObject({
      ok: false,
      code: 'NO_ROOTS',
      message: expect.stringContaining('there is nothing to clone'),
    });
  });

  it('names an object the org takes no new record of, and the lookup to it', async () => {
    const reads = org();
    reads.isObjectCreatable = async (_org, object) => object !== 'Contact';
    const result = written(await classOf(reads));
    expect(result.cls).not.toContain('new Contact(');
    expect(result.notCreated).toEqual([{ objectApiName: 'Contact' }]);
    expect(result.cls).toContain('// Not created: Contact, not read, or not taken by the org.');
    expect(result.leftOut).toContainEqual({
      objectApiName: 'Case',
      field: 'ContactId',
      records: 1,
      why: 'orgRecord',
    });
    // Its name is looked for all the same.
    for (const value of PERSONAL) expect(result.cls).not.toContain(value);
  });
});

describe('the Apex test class of an opportunity of an org', () => {
  const OPPORTUNITY = id('006', 1);
  const BOOK = id('01s', 1);
  const STANDARD_BOOK = id('01s', 2);
  const RECORD_TYPE = id('012', 5);
  const fields: Record<string, FieldInfo[]> = {
    Opportunity: [
      field('Id', { type: 'id' }),
      field('Name', { nillable: false }),
      field('StageName', { type: 'picklist', nillable: false, picklistValues: ['Prospecting'] }),
      field('CloseDate', { type: 'date', nillable: false }),
      lookup('RecordTypeId', 'RecordType'),
      lookup('Pricebook2Id', 'Pricebook2'),
    ],
    OpportunityLineItem: [
      field('Id', { type: 'id' }),
      field('Quantity', { type: 'double', nillable: false }),
      field('UnitPrice', { type: 'currency' }),
      lookup('OpportunityId', 'Opportunity', { nillable: false }),
      lookup('PricebookEntryId', 'PricebookEntry'),
    ],
    Pricebook2: [
      field('Id', { type: 'id' }),
      field('Name', { nillable: false }),
      field('IsActive', { type: 'boolean' }),
      field('IsStandard', { type: 'boolean', createable: false }),
    ],
    Product2: [
      field('Id', { type: 'id' }),
      field('Name', { nillable: false }),
      field('IsActive', { type: 'boolean' }),
    ],
    PricebookEntry: [
      field('Id', { type: 'id' }),
      lookup('Pricebook2Id', 'Pricebook2', { nillable: false }),
      lookup('Product2Id', 'Product2', { nillable: false }),
      field('UnitPrice', { type: 'currency', nillable: false }),
      field('IsActive', { type: 'boolean' }),
    ],
  };
  const table: Record<string, Record<string, unknown>[]> = {
    Opportunity: [
      {
        Id: OPPORTUNITY,
        Name: 'Boiler renewal',
        StageName: 'Prospecting',
        CloseDate: '2027-01-31',
        RecordTypeId: RECORD_TYPE,
        Pricebook2Id: BOOK,
      },
    ],
    OpportunityLineItem: [1, 2].map((n) => ({
      Id: id('00k', n),
      Quantity: n,
      UnitPrice: 10,
      OpportunityId: OPPORTUNITY,
      PricebookEntryId: id('01u', 1),
    })),
    Pricebook2: [
      { Id: BOOK, Name: 'Trade', IsActive: true, IsStandard: false },
      { Id: STANDARD_BOOK, Name: 'Standard', IsActive: true, IsStandard: true },
    ],
    Product2: [{ Id: id('01t', 1), Name: 'Boiler', IsActive: true }],
    PricebookEntry: [BOOK, STANDARD_BOOK].map((book, n) => ({
      Id: id('01u', n + 1),
      Pricebook2Id: book,
      Product2Id: id('01t', 1),
      UnitPrice: 10,
      IsActive: true,
    })),
    RecordType: [
      {
        Id: RECORD_TYPE,
        SobjectType: 'Opportunity',
        DeveloperName: 'Trade_Deal',
        NamespacePrefix: null,
      },
    ],
  };

  /** The rows of the object asked that a condition of the statement names. */
  const rowsOf = (soql: string): Record<string, unknown>[] => {
    const rows = table[/\bFROM\s+(\w+)/i.exec(soql)?.[1] ?? ''] ?? [];
    if (/IsStandard = true/.test(soql)) return rows.filter((row) => row['IsStandard'] === true);
    const named = [...soql.matchAll(/(\w+) (?:IN|=) \(?((?:'[^']*'(?:, ?)?)+)/g)];
    if (named.length === 0) return rows;
    return rows.filter((row) =>
      named.some(([, name, values]) => values.includes(String(row[name] ?? '-').slice(0, 15))),
    );
  };

  it('creates the products and prices its line items name, on the price book of a test', async () => {
    const reads: ForgeExecutorDeps = {
      ...org(),
      describeFields: async (_org, object) => fields[object] ?? [],
      queryRecords: async (_org, soql) => rowsOf(soql).map((row) => ({ ...row })),
      describeObject: async (_org, object) => ({
        keyPrefix: String(table[object]?.[0]?.['Id'] ?? '').slice(0, 3) || null,
        recordTypes: [],
      }),
    };
    const nodeOf = (objectApiName: string, level: number): ForgeGraphNode => ({
      ...GRAPH.nodes[0],
      objectApiName,
      level,
      piiFields: [],
      anonymizeFields: [],
      fieldCount: fields[objectApiName].length,
    });
    const graph: ForgeGraph = {
      ...GRAPH,
      nodes: [nodeOf('Opportunity', 0), nodeOf('OpportunityLineItem', 1), nodeOf('Pricebook2', 1)],
      edges: [
        {
          sourceObject: 'Opportunity',
          targetObject: 'OpportunityLineItem',
          relationshipName: 'OpportunityLineItems',
          type: 'master-detail',
        },
        {
          sourceObject: 'Pricebook2',
          targetObject: 'Opportunity',
          relationshipName: 'Opportunities',
          type: 'lookup',
        },
      ],
    };
    const result = written(await classOf(reads, { graph, config: { recordId: OPPORTUNITY } }));
    expect(result.objects.map((o) => `${o.records} ${o.objectApiName}`)).toEqual([
      '1 Pricebook2',
      '1 Product2',
      '1 Opportunity',
      '2 PricebookEntry',
      '2 OpportunityLineItem',
    ]);
    expect(result.leftOut).toEqual([]);
    expect(result.cls).toContain("getRecordTypeInfosByDeveloperName().get('Trade_Deal')");
    // The standard price first: the platform takes no other without it.
    const standard = result.cls.indexOf('Pricebook2Id = Test.getStandardPricebookId()');
    expect(standard).toBeGreaterThan(0);
    expect(result.cls.indexOf('insert pricebookEntry1;')).toBeGreaterThan(standard);
    expect(result.cls.indexOf('PricebookEntry pricebookEntry2')).toBeGreaterThan(
      result.cls.indexOf('insert pricebookEntry1;'),
    );
    expect(result.cls).toContain('PricebookEntryId = pricebookEntry2.Id');
    for (const rows of Object.values(table)) {
      for (const row of rows) expect(result.cls).not.toContain(String(row['Id']).slice(0, 15));
    }
  });
});

describe('the clone a class is made of', () => {
  it('anonymizes every personal field, from and for the one org, and takes the fields the org classifies', async () => {
    const discover = vi.fn(async () => GRAPH);
    const readClassification = vi.fn(async () => ({
      objects: [
        {
          objectApiName: 'Case',
          fields: { Subject: { classification: 'PII', complianceGroups: ['GDPR'] } },
        },
      ],
      requests: 1,
      refused: [],
    }));
    const plan = await planRecordAsApex(
      {
        discovery: { discover, readClassification } as unknown as GraphDiscoveryService,
      },
      { orgId: 'dev', recordId: CASE, depth: 'direct', maxRecordsPerObject: 5 },
    );
    expect(plan.config).toMatchObject({
      sourceOrgId: 'dev',
      targetOrgId: 'dev',
      recordId: CASE,
      anonymizePII: true,
      anonymizationMode: 'everything',
      maxRecordsPerObject: 5,
    });
    expect(plan.defaultClassName).toBe('CaseTestSetup');
    expect(plan.graph.nodes[0].anonymizeFields).toContain('Subject');
  });
});

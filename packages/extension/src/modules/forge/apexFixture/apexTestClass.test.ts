import { describe, expect, it } from 'vitest';
import {
  placeholderId,
  type RehearsedRow,
  type RehearsedUpdate,
} from '../rehearsal/RehearsalWriter.js';
import {
  APEX_TEST_CLASS_MAX_ROWS,
  APEX_TEXT_LITERAL,
  apexCheckLine,
  apexString,
  apexTestClassOf,
  defaultApexClassName,
  isApexClassName,
  type ApexFieldFacts,
  type ApexTestClassInput,
  type ApexTestClassWritten,
} from './apexTestClass.js';
import { PersonalValues } from './personalValues.js';

const PREFIX: Record<string, string> = {
  Account: '001',
  Contact: '003',
  Case: '500',
  Opportunity: '006',
  OpportunityLineItem: '00k',
  PricebookEntry: '01u',
  Product2: '01t',
};

/** Rows as a rehearsal's writer keeps them: each with its placeholder, in order. */
function rowsOf(...rows: Array<[string, Record<string, unknown>]>): RehearsedRow[] {
  return rows.map(([objectApiName, fields], seq) => ({
    seq,
    objectApiName,
    fields,
    placeholderId: placeholderId(PREFIX[objectApiName] ?? null, seq),
  }));
}

const f = (name: string, more: Partial<ApexFieldFacts> = {}): ApexFieldFacts => ({
  name,
  createable: true,
  isReference: false,
  type: 'string',
  nillable: true,
  ...more,
});
const lookup = (name: string, to: string, more: Partial<ApexFieldFacts> = {}): ApexFieldFacts =>
  f(name, { type: 'reference', isReference: true, referenceTo: [to], ...more });

const FIELDS = new Map<string, ApexFieldFacts[]>([
  [
    'Account',
    [
      f('Name', { nillable: false }),
      f('Industry', { type: 'picklist' }),
      lookup('ParentId', 'Account'),
      lookup('OwnerId', 'User', { nillable: false, defaultedOnCreate: true }),
      lookup('RecordTypeId', 'RecordType'),
      f('AnnualRevenue', { type: 'currency' }),
    ],
  ],
  [
    'Contact',
    [
      f('LastName', { nillable: false }),
      f('Email', { type: 'email' }),
      f('Birthdate', { type: 'date' }),
      lookup('AccountId', 'Account'),
      lookup('OwnerId', 'User', { nillable: false, defaultedOnCreate: true }),
    ],
  ],
  [
    'Case',
    [
      f('Subject'),
      f('Description', { type: 'textarea', length: 32000 }),
      f('Status', { type: 'picklist' }),
      f('IsEscalated', { type: 'boolean' }),
      f('Reported_At__c', { type: 'datetime' }),
      f('Hours__c', { type: 'double' }),
      f('Visits__c', { type: 'int' }),
      lookup('AccountId', 'Account'),
      lookup('ContactId', 'Contact'),
      lookup('BusinessHoursId', 'BusinessHours'),
      lookup('OwnerId', 'Group', { nillable: false, defaultedOnCreate: true }),
    ],
  ],
  [
    'Opportunity',
    [
      f('Name', { nillable: false }),
      f('StageName', { type: 'picklist', nillable: false }),
      f('CloseDate', { type: 'date', nillable: false }),
      f('Amount', { type: 'currency' }),
      lookup('AccountId', 'Account'),
      lookup('Pricebook2Id', 'Pricebook2'),
    ],
  ],
  ['Product2', [f('Name', { nillable: false }), f('ProductCode', { externalId: true })]],
  [
    'PricebookEntry',
    [
      lookup('Pricebook2Id', 'Pricebook2', { nillable: false }),
      lookup('Product2Id', 'Product2', { nillable: false }),
      f('UnitPrice', { type: 'currency', nillable: false }),
      f('IsActive', { type: 'boolean' }),
    ],
  ],
  [
    'OpportunityLineItem',
    [
      lookup('OpportunityId', 'Opportunity', { nillable: false }),
      lookup('PricebookEntryId', 'PricebookEntry'),
      f('Quantity', { type: 'double', nillable: false }),
      f('UnitPrice', { type: 'currency' }),
    ],
  ],
]);

const STANDARD_PRICEBOOK = '01s000000000001AAA';
const ORG_USER = '005000000000001AAA';

function input(rows: RehearsedRow[], more: Partial<ApexTestClassInput> = {}): ApexTestClassInput {
  return {
    className: 'CaseTestSetup',
    apiVersion: '62.0',
    rows,
    updated: [],
    fieldsOf: FIELDS,
    recordTypes: [],
    personal: new PersonalValues(),
    ...more,
  };
}

function written(result: ReturnType<typeof apexTestClassOf>): ApexTestClassWritten {
  if (!result.ok) throw new Error(`refused: ${result.code} ${result.message}`);
  return result;
}

describe('the Apex test class of a clone of one record', () => {
  it('creates an account, its contact and the case in @TestSetup, parents first, each lookup by the variable of its record', () => {
    const rows = rowsOf(
      ['Account', { Name: 'Northwind 12', Industry: 'Energy', OwnerId: ORG_USER }],
      ['Contact', { LastName: 'Garnier', AccountId: '', OwnerId: ORG_USER }],
      ['Case', { Subject: 'Boiler down', Status: 'New', OwnerId: ORG_USER }],
    );
    rows[1].fields['AccountId'] = rows[0].placeholderId;
    rows[2].fields['AccountId'] = rows[0].placeholderId;
    rows[2].fields['ContactId'] = rows[1].placeholderId;
    const result = written(apexTestClassOf(input(rows)));
    const body = result.cls.slice(result.cls.indexOf('@IsTest'));
    expect(body).toBe(
      [
        '@IsTest',
        'global class CaseTestSetup {',
        '    @TestSetup',
        '    static void createRecords() {',
        '        Account account1 = new Account(',
        "            Name = 'Northwind 12',",
        "            Industry = 'Energy'",
        '        );',
        '        insert account1;',
        '',
        '        Contact contact1 = new Contact(',
        "            LastName = 'Garnier',",
        '            AccountId = account1.Id',
        '        );',
        '        insert contact1;',
        '',
        '        Case case1 = new Case(',
        "            Subject = 'Boiler down',",
        "            Status = 'New',",
        '            AccountId = account1.Id,',
        '            ContactId = contact1.Id',
        '        );',
        '        insert case1;',
        '    }',
        '',
        '    @IsTest',
        '    static void createsTheRecords() {',
        "        System.assert([SELECT COUNT() FROM Account] >= 1, 'The setup creates 1 Account record(s).');",
        "        System.assert([SELECT COUNT() FROM Contact] >= 1, 'The setup creates 1 Contact record(s).');",
        "        System.assert([SELECT COUNT() FROM Case] >= 1, 'The setup creates 1 Case record(s).');",
        '    }',
        '}',
        '',
      ].join('\n'),
    );
    expect(result.objects).toEqual([
      { objectApiName: 'Account', records: 1 },
      { objectApiName: 'Contact', records: 1 },
      { objectApiName: 'Case', records: 1 },
    ]);
    // The owners are the user who runs the test: dropped, and said.
    expect(result.leftOut).toEqual([
      { objectApiName: 'Account', field: 'OwnerId', records: 1, why: 'user' },
      { objectApiName: 'Case', field: 'OwnerId', records: 1, why: 'user' },
      { objectApiName: 'Contact', field: 'OwnerId', records: 1, why: 'user' },
    ]);
    expect(result.cls).not.toContain(ORG_USER);
    expect(result.cls).toContain('// Creates: 1 Account, 1 Contact, 1 Case.');
    expect(result.cls).toContain('// Find them by: Account.Name, Contact.LastName, Case.Subject.');
    expect(result.cls).toContain(
      '//   Account.OwnerId (1 record(s)): the user who runs the test owns what it creates.',
    );
    expect(result.cls).toContain(`//   ${apexCheckLine('CaseTestSetup', '<alias>')}`);
    expect(result.meta).toBe(
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata">',
        '    <apiVersion>62.0</apiVersion>',
        '    <status>Active</status>',
        '</ApexClass>',
        '',
      ].join('\n'),
    );
  });

  it('inserts the records of one object in one statement, and a record that names one of them in the next', () => {
    const rows = rowsOf(
      ['Account', { Name: 'A' }],
      ['Account', { Name: 'B' }],
      ['Account', { Name: 'C' }],
    );
    rows[2].fields['ParentId'] = rows[0].placeholderId;
    const { cls } = written(apexTestClassOf(input(rows)));
    expect(cls).toContain('        insert new List<Account>{ account1, account2 };');
    expect(cls).toContain(
      '            ParentId = account1.Id\n        );\n        insert account3;',
    );
    expect(cls.indexOf('insert new List<Account>')).toBeLessThan(cls.indexOf('ParentId'));
  });

  it('sets a lookup of a cycle once both records exist, from the update the run makes after its inserts', () => {
    const rows = rowsOf(['Account', { Name: 'Parent' }], ['Account', { Name: 'Child' }]);
    rows[1].fields['ParentId'] = rows[0].placeholderId;
    const updated: RehearsedUpdate[] = [
      {
        seq: 0,
        objectApiName: 'Account',
        recordId: rows[0].placeholderId,
        fields: { ParentId: rows[1].placeholderId },
      },
      // The run updates a record the org held: no test sees it.
      { seq: 1, objectApiName: 'Account', recordId: '001000000000009AAA', fields: { Name: 'x' } },
    ];
    const result = written(apexTestClassOf(input(rows, { updated })));
    expect(result.cls).toContain(
      [
        '        // Set once every record exists: lookups between them, values given back.',
        '        account1.ParentId = account2.Id;',
        '        update account1;',
        '    }',
      ].join('\n'),
    );
    expect(result.updates).toBe(1);
    expect(result.leftOut).toContainEqual({
      objectApiName: 'Account',
      field: 'Name',
      records: 1,
      why: 'orgRecordUpdate',
    });
    expect(result.cls).not.toContain('001000000000009AAA');
  });

  it('escapes the quotes, backslashes and line breaks of a text, and writes a fixed text in every text area', () => {
    const rows = rowsOf([
      'Case',
      {
        Subject: 'O\'Brien \\ said:\n\t"it\'s broken"\r\u2028end',
        Description: 'Mrs Garnier called about her late husband’s account.',
      },
    ]);
    const result = written(apexTestClassOf(input(rows)));
    expect(result.cls).toContain(
      `            Subject = 'O\\'Brien \\\\ said:\\n\\t"it\\'s broken"\\r end',`,
    );
    expect(result.cls).toContain(`            Description = '${APEX_TEXT_LITERAL}'`);
    expect(result.cls).not.toContain('Garnier');
    expect(result.textsReplaced).toEqual(['Case.Description']);
    expect(result.cls).toContain('// Fixed value in place of: Case.Description.');
  });

  it('cuts the fixed text to a text area shorter than it', () => {
    const fields = new Map(FIELDS);
    fields.set('Case', [f('Comments__c', { type: 'textarea', length: 4 })]);
    const rows = rowsOf(['Case', { Comments__c: 'secret' }]);
    const { cls } = written(apexTestClassOf(input(rows, { fieldsOf: fields })));
    expect(cls).toContain("Comments__c = 'Text'");
  });

  it('types dates, times of day, amounts, numbers and checkboxes as Apex reads them', () => {
    const rows = rowsOf(
      ['Contact', { LastName: 'Doe', Birthdate: '1984-02-09' }],
      [
        'Case',
        {
          IsEscalated: true,
          Reported_At__c: '2026-03-01T08:05:09.000+0000',
          Hours__c: 1.5,
          Visits__c: 3,
        },
      ],
      ['Account', { Name: 'Big', AnnualRevenue: 5000000000 }],
      [
        'Opportunity',
        { Name: 'Deal', StageName: 'Prospecting', CloseDate: '2027-01-31', Amount: '1250.50' },
      ],
    );
    const { cls } = written(apexTestClassOf(input(rows)));
    expect(cls).toContain('Birthdate = Date.newInstance(1984, 2, 9)');
    expect(cls).toContain('IsEscalated = true,');
    expect(cls).toContain('Reported_At__c = DateTime.newInstanceGmt(2026, 3, 1, 8, 5, 9),');
    expect(cls).toContain('Hours__c = 1.5,');
    expect(cls).toContain('Visits__c = 3');
    // Past an Integer's range a literal needs its point.
    expect(cls).toContain('AnnualRevenue = 5000000000.0');
    expect(cls).toContain('CloseDate = Date.newInstance(2027, 1, 31),');
    expect(cls).toContain('Amount = 1250.50');
  });

  it('names a record type by its DeveloperName, and leaves out one the org does not name', () => {
    const recordTypes = [
      { id: '012000000000011AAA', developerName: 'Partner', namespacePrefix: null },
    ];
    const rows = rowsOf(
      ['Account', { Name: 'A', RecordTypeId: '012000000000011AAA' }],
      ['Account', { Name: 'C', RecordTypeId: '012000000000013AAA' }],
      ['Account', { Name: 'D', RecordTypeId: '012000000000000AAA' }],
    );
    const result = written(apexTestClassOf(input(rows, { recordTypes })));
    expect(result.cls).toContain(
      "RecordTypeId = Schema.SObjectType.Account.getRecordTypeInfosByDeveloperName().get('Partner').getRecordTypeId()",
    );
    expect(result.cls.match(/RecordTypeId =/g)).toHaveLength(1);
    expect(result.cls).not.toContain('FROM RecordType');
    expect(result.leftOut).toEqual([
      { objectApiName: 'Account', field: 'RecordTypeId', records: 1, why: 'recordType' },
    ]);
    expect(result.cls).not.toMatch(/012000000000/);
  });

  it('reads a package’s record type once by its namespace, apart from the org’s own of the same name', () => {
    const recordTypes = [
      { id: '012000000000011AAA', developerName: 'Partner', namespacePrefix: null },
      {
        id: '012000000000012AAA',
        developerName: 'Partner',
        namespacePrefix: 'pkg',
        sobjectType: 'Account',
      },
      {
        id: '012000000000014AAA',
        developerName: 'Block',
        namespacePrefix: 'pkg',
        sobjectType: 'pkg__Location__c',
      },
    ];
    const rows = rowsOf(
      ['Account', { Name: 'A', RecordTypeId: '012000000000011AAA' }],
      ['Account', { Name: 'B', RecordTypeId: '012000000000012AAA' }],
      ['pkg__Location__c', { Name: 'L', RecordTypeId: '012000000000014AAA' }],
      ['Account', { Name: 'E', RecordTypeId: '012000000000012AAA' }],
    );
    const result = written(apexTestClassOf(input(rows, { recordTypes })));
    const lines = result.cls.split('\n').map((line) => line.trim());
    // One query a record type: a test has a hundred, and the class two hundred records.
    expect(lines.filter((line) => line.includes('FROM RecordType'))).toEqual([
      "Id recordType1Id = [SELECT Id FROM RecordType WHERE SobjectType = 'Account' AND DeveloperName = 'Partner' AND NamespacePrefix = 'pkg'].Id;",
      "Id recordType2Id = [SELECT Id FROM RecordType WHERE SobjectType = 'pkg__Location__c' AND DeveloperName = 'Block' AND NamespacePrefix = 'pkg'].Id;",
    ]);
    const setOf = (name: string): string | undefined =>
      new RegExp(`Name = '${name}',\\s+RecordTypeId = ([^\\n]+)`).exec(result.cls)?.[1];
    expect(setOf('A')).toContain(".get('Partner').getRecordTypeId()");
    expect(setOf('B')).toBe('recordType1Id');
    expect(setOf('E')).toBe('recordType1Id');
    expect(setOf('L')).toBe('recordType2Id');
    // Read before the first record that holds one.
    expect(result.cls.indexOf('Id recordType2Id =')).toBeLessThan(
      result.cls.indexOf('new Account('),
    );
    expect(result.leftOut).toEqual([]);
    expect(result.cls).not.toMatch(/012000000000/);
  });

  it('writes an opportunity with its line items on the standard price book a test reaches by Test.getStandardPricebookId()', () => {
    const rows = rowsOf(
      ['Account', { Name: 'Acme' }],
      ['Product2', { Name: 'Widget', ProductCode: 'W-1' }],
      ['PricebookEntry', { Pricebook2Id: STANDARD_PRICEBOOK, UnitPrice: 10, IsActive: true }],
      [
        'Opportunity',
        {
          Name: 'Deal',
          StageName: 'Prospecting',
          CloseDate: '2027-01-31',
          Pricebook2Id: STANDARD_PRICEBOOK,
        },
      ],
      ['OpportunityLineItem', { Quantity: 2, UnitPrice: 10 }],
      ['OpportunityLineItem', { Quantity: 1, UnitPrice: 10 }],
    );
    rows[2].fields['Product2Id'] = rows[1].placeholderId;
    rows[3].fields['AccountId'] = rows[0].placeholderId;
    for (const item of [rows[4], rows[5]]) {
      item.fields['OpportunityId'] = rows[3].placeholderId;
      item.fields['PricebookEntryId'] = rows[2].placeholderId;
    }
    const result = written(
      apexTestClassOf(
        input(rows, { className: 'OpportunityTestSetup', standardPricebookId: STANDARD_PRICEBOOK }),
      ),
    );
    expect(result.cls).toContain(
      [
        '        PricebookEntry pricebookEntry1 = new PricebookEntry(',
        '            Pricebook2Id = Test.getStandardPricebookId(),',
        '            UnitPrice = 10.0,',
        '            IsActive = true,',
        '            Product2Id = product2_1.Id',
        '        );',
      ].join('\n'),
    );
    expect(result.cls).toContain(
      '        insert new List<OpportunityLineItem>{ opportunityLineItem1, opportunityLineItem2 };',
    );
    expect(result.cls).toContain(
      '            Pricebook2Id = Test.getStandardPricebookId(),\n            AccountId',
    );
    expect(result.cls).toContain(
      'Find them by: Account.Name, Product2.ProductCode, Opportunity.Name.',
    );
    expect(result.cls).not.toContain(STANDARD_PRICEBOOK);
    expect(result.leftOut).toEqual([]);
  });

  it('leaves to the org the relation it makes of a contact with its own account, and inserts one with another account', () => {
    // Inserted as well, the org refused it and the whole setup with it: "This
    // contact already has a relationship with this account."
    const fields = new Map(FIELDS);
    fields.set('AccountContactRelation', [
      lookup('AccountId', 'Account'),
      lookup('ContactId', 'Contact'),
      f('Roles', { type: 'string', length: 255 }),
    ]);
    const rows = rowsOf(
      ['Account', { Name: 'Employer' }],
      ['Account', { Name: 'Client' }],
      ['Contact', { LastName: 'Garnier' }],
      ['AccountContactRelation', { Roles: 'Employee' }],
      ['AccountContactRelation', { Roles: 'Adviser' }],
    );
    rows[2].fields['AccountId'] = rows[0].placeholderId;
    for (const [relation, account] of [
      [rows[3], rows[0]],
      [rows[4], rows[1]],
    ]) {
      relation.fields['AccountId'] = account.placeholderId;
      relation.fields['ContactId'] = rows[2].placeholderId;
    }
    const result = written(apexTestClassOf(input(rows, { fieldsOf: fields })));
    expect(result.objects).toContainEqual({ objectApiName: 'AccountContactRelation', records: 1 });
    expect(result.cls).toContain(
      "            Roles = 'Adviser',\n            AccountId = account2.Id,",
    );
    expect(result.cls).not.toContain("'Employee'");
    expect(result.cls).toContain(
      '// Made by the org with them, so not inserted, nor given values of their own: 1 AccountContactRelation.',
    );
    expect(result.notCreated).toEqual([]);
  });

  it('leaves to the org the relations it makes of a task with its who and its what, and inserts one with another contact', () => {
    const fields = new Map(FIELDS);
    fields.set('Task', [
      f('Subject', { type: 'combobox', length: 255 }),
      lookup('WhoId', 'Contact'),
      lookup('WhatId', 'Account'),
    ]);
    fields.set('TaskRelation', [lookup('TaskId', 'Task'), lookup('RelationId', 'Contact')]);
    const rows = rowsOf(
      ['Account', { Name: 'A' }],
      ['Contact', { LastName: 'Garnier' }],
      ['Contact', { LastName: 'Ng' }],
      ['Task', { Subject: 'Call' }],
      ['TaskRelation', {}],
      ['TaskRelation', {}],
      ['TaskRelation', {}],
    );
    const [account, who, other, task, ...relations] = rows;
    Object.assign(task.fields, { WhoId: who.placeholderId, WhatId: account.placeholderId });
    [who, account, other].forEach((of, i) => {
      Object.assign(relations[i].fields, {
        TaskId: task.placeholderId,
        RelationId: of.placeholderId,
      });
    });
    const result = written(apexTestClassOf(input(rows, { fieldsOf: fields })));
    expect(result.objects).toContainEqual({ objectApiName: 'TaskRelation', records: 1 });
    expect(result.cls).toContain('            RelationId = contact2.Id\n');
    expect(result.cls).toContain('nor given values of their own: 2 TaskRelation.');
  });

  it('leaves an opportunity with products out of sync with its quote, which would take them away, and syncs one without', () => {
    // Live, the quote had no line in the class: put in sync once the products
    // were in, it left the opportunity none.
    const fields = new Map(FIELDS);
    fields.set('Opportunity', [
      ...(FIELDS.get('Opportunity') ?? []),
      lookup('SyncedQuoteId', 'Quote', { createable: false }),
    ]);
    fields.set('Quote', [f('Name', { length: 255 }), lookup('OpportunityId', 'Opportunity')]);
    const rows = rowsOf(
      ['Opportunity', { Name: 'With products' }],
      ['Opportunity', { Name: 'Without' }],
      ['Quote', { Name: 'Q1' }],
      ['Quote', { Name: 'Q2' }],
      ['OpportunityLineItem', { Quantity: 2, UnitPrice: 10 }],
    );
    rows[2].fields['OpportunityId'] = rows[0].placeholderId;
    rows[3].fields['OpportunityId'] = rows[1].placeholderId;
    rows[4].fields['OpportunityId'] = rows[0].placeholderId;
    const updated: RehearsedUpdate[] = [0, 1].map((i) => ({
      seq: i,
      objectApiName: 'Opportunity',
      recordId: rows[i].placeholderId,
      fields: { SyncedQuoteId: rows[i + 2].placeholderId },
    }));
    const result = written(apexTestClassOf(input(rows, { fieldsOf: fields, updated })));
    expect(result.cls).not.toContain('opportunity1.SyncedQuoteId');
    expect(result.cls).toContain('        opportunity2.SyncedQuoteId = quote2.Id;');
    expect(result.leftOut).toContainEqual({
      objectApiName: 'Opportunity',
      field: 'SyncedQuoteId',
      records: 1,
      why: 'quoteSync',
    });
    expect(result.cls).toContain(
      '//   Opportunity.SyncedQuoteId (1 record(s)): a quote put in sync replaces the products of its opportunity.',
    );
  });

  it('leaves out a lookup to a record of the org the class does not create, and says it', () => {
    const rows = rowsOf(['Case', { Subject: 'S', BusinessHoursId: '01m000000000001AAA' }]);
    const result = written(apexTestClassOf(input(rows)));
    expect(result.cls).not.toContain('01m000000000001AAA');
    expect(result.cls).not.toContain('BusinessHoursId =');
    expect(result.cls).toContain(
      '//   Case.BusinessHoursId (1 record(s)): names a record of the org the class does not create.',
    );
  });

  it('refuses a class whose record must name a record of the org it does not create', () => {
    const fields = new Map(FIELDS);
    fields.set('Contact', [
      f('LastName', { nillable: false }),
      lookup('AccountId', 'Account', { nillable: false }),
    ]);
    const rows = rowsOf(['Contact', { LastName: 'Doe', AccountId: '001000000000001AAA' }]);
    const result = apexTestClassOf(input(rows, { fieldsOf: fields }));
    expect(result).toEqual({
      ok: false,
      code: 'APEX_REQUIRED_RECORD',
      message: expect.stringContaining('Contact.AccountId must name a record'),
    });
    expect(!result.ok && result.message).toMatch(
      /Start from that record instead.*No class was written\.$/,
    );
  });

  /** A case and the two members of its team, or an opportunity and its split. */
  const withSetup = new Map(FIELDS)
    .set('CaseTeamMember', [
      lookup('ParentId', 'Case', { nillable: false }),
      lookup('MemberId', 'Contact', { nillable: false }),
      lookup('TeamRoleId', 'CaseTeamRole', { nillable: false }),
    ])
    .set('OpportunitySplit', [
      lookup('OpportunityId', 'Opportunity', { nillable: false }),
      lookup('SplitOwnerId', 'User', { nillable: false }),
      lookup('SplitTypeId', 'OpportunitySplitType', { nillable: false }),
      f('SplitPercentage', { type: 'percent' }),
    ]);
  const ROLE = '0B7000000000001AAA';
  const SPLIT_TYPE = '149000000000001AAA';

  it('writes the class of a case without the members of its team, whose role no class creates, and says them', () => {
    const rows = rowsOf(
      ['Contact', { LastName: 'Doe' }],
      ['Case', { Subject: 'S' }],
      ['CaseTeamMember', { TeamRoleId: ROLE }],
      ['CaseTeamMember', { TeamRoleId: ROLE }],
    );
    rows[1].fields['ContactId'] = rows[0].placeholderId;
    for (const member of rows.slice(2)) {
      member.fields['ParentId'] = rows[1].placeholderId;
      member.fields['MemberId'] = rows[0].placeholderId;
    }
    const result = written(
      apexTestClassOf(
        input(rows, {
          fieldsOf: withSetup,
          leftOutOfRows: [
            { objectApiName: 'CaseTeamMember', field: 'TeamRoleId', why: 'orgRecord' },
          ],
        }),
      ),
    );
    expect(result.objects).toEqual([
      { objectApiName: 'Contact', records: 1 },
      { objectApiName: 'Case', records: 1 },
    ]);
    expect(result.notCreated).toEqual([
      { objectApiName: 'CaseTeamMember', records: 2, why: 'setupRecord', names: 'CaseTeamRole' },
    ]);
    expect(result.cls).toContain(
      "// Not created: 2 CaseTeamMember: each must name a CaseTeamRole of the org's setup, which no class creates.",
    );
    expect(result.cls).not.toContain('new CaseTeamMember');
    expect(result.cls).not.toContain('TeamRoleId');
    expect(result.leftOut).toEqual([]);
  });

  it('writes the class of an opportunity without its split, whose type no class creates', () => {
    const rows = rowsOf(
      ['Opportunity', { Name: 'A', StageName: 'Prospecting', CloseDate: '2027-01-31' }],
      ['OpportunitySplit', { SplitOwnerId: ORG_USER, SplitPercentage: 100 }],
    );
    rows[1].fields['OpportunityId'] = rows[0].placeholderId;
    rows[1].fields['SplitTypeId'] = SPLIT_TYPE;
    const result = written(apexTestClassOf(input(rows, { fieldsOf: withSetup })));
    expect(result.cls).toContain('new Opportunity(');
    expect(result.cls).not.toContain('OpportunitySplit(');
    expect(result.notCreated).toEqual([
      {
        objectApiName: 'OpportunitySplit',
        records: 1,
        why: 'setupRecord',
        names: 'OpportunitySplitType',
      },
    ]);
  });

  it('refuses a class that would lose a record another one names, or all of its records', () => {
    const fieldsOf = new Map(withSetup).set('Note__c', [
      f('Name'),
      lookup('Member__c', 'CaseTeamMember'),
    ]);
    const member = rowsOf(['CaseTeamMember', { TeamRoleId: ROLE }], ['Note__c', { Name: 'N' }]);
    member[1].fields['Member__c'] = member[0].placeholderId;
    for (const rows of [member, member.slice(0, 1)]) {
      const refused = apexTestClassOf(input(rows, { fieldsOf }));
      expect(refused).toMatchObject({
        ok: false,
        code: 'APEX_REQUIRED_RECORD',
        noDepthHelps: true,
        message: expect.stringMatching(
          /^CaseTeamMember\.TeamRoleId must name a record of CaseTeamRole, which no clone creates.*Start from another record, such as the one it belongs to/,
        ),
      });
      expect(!refused.ok && refused.message).not.toContain('Deep');
    }
  });

  it('does not advise a deeper clone for hours, which none creates, and does for the other record', () => {
    const fieldsOf = new Map(FIELDS).set('Case', [
      f('Subject'),
      lookup('BusinessHoursId', 'BusinessHours', { nillable: false }),
      lookup('AccountId', 'Account', { nillable: false }),
    ]);
    const hours = { Subject: 'S', BusinessHoursId: '01m000000000001AAA' };
    const alone = rowsOf(['Account', { Name: 'A' }], ['Case', hours]);
    alone[1].fields['AccountId'] = alone[0].placeholderId;
    const refused = apexTestClassOf(input(alone, { fieldsOf }));
    expect(refused).toMatchObject({ code: 'APEX_REQUIRED_RECORD', noDepthHelps: true });
    expect(!refused.ok && refused.message).not.toContain('Deep');

    const both = apexTestClassOf(
      input(rowsOf(['Case', { ...hours, AccountId: '001000000000001AAA' }]), { fieldsOf }),
    );
    expect(both).not.toHaveProperty('noDepthHelps');
    expect(!both.ok && both.message).toMatch(
      /^Case\.AccountId must name a record,.*the depth Deep\. Case\.BusinessHoursId must name a record of BusinessHours/,
    );
  });

  it('refuses a class whose clone itself emptied a lookup that must be filled', () => {
    const fields = new Map(FIELDS);
    fields.set('Contact', [
      f('LastName', { nillable: false }),
      lookup('AccountId', 'Account', { nillable: false }),
    ]);
    const result = apexTestClassOf(
      input(rowsOf(['Contact', { LastName: 'Doe' }]), {
        fieldsOf: fields,
        leftOutOfRows: [{ objectApiName: 'Contact', field: 'AccountId', why: 'orgRecord' }],
      }),
    );
    expect(result).toMatchObject({
      ok: false,
      code: 'APEX_REQUIRED_RECORD',
      message: expect.stringContaining('Contact.AccountId must name a record'),
    });
  });

  it('gives a required user lookup the user who runs the test', () => {
    const fields = new Map(FIELDS);
    fields.set('Case', [f('Subject'), lookup('Reviewer__c', 'User', { nillable: false })]);
    const rows = rowsOf(['Case', { Subject: 'S', Reviewer__c: ORG_USER }]);
    const { cls } = written(apexTestClassOf(input(rows, { fieldsOf: fields })));
    expect(cls).toContain('Reviewer__c = UserInfo.getUserId()');
    expect(cls).not.toContain(ORG_USER);
  });

  /** Two members of the team of one opportunity and one of another's, as many users. */
  function salesTeams(object: string): RehearsedRow[] {
    const deal = { StageName: 'Prospecting', CloseDate: '2027-01-31' };
    const member = (n: number) => ({
      UserId: `00500000000000${n}AAA`,
      TeamMemberRole: `Role ${n}`,
    });
    const rows = rowsOf(
      ['Opportunity', { Name: 'A', ...deal }],
      ['Opportunity', { Name: 'B', ...deal }],
      [object, member(2)],
      [object, member(3)],
      [object, member(4)],
    );
    for (const row of rows.slice(2, 4)) row.fields['OpportunityId'] = rows[0].placeholderId;
    rows[4].fields['OpportunityId'] = rows[1].placeholderId;
    return rows;
  }
  const withTeam = (object: string): ApexTestClassInput['fieldsOf'] =>
    new Map(FIELDS).set(object, [
      lookup('OpportunityId', 'Opportunity', { nillable: false }),
      lookup('UserId', 'User', { nillable: false }),
      f('TeamMemberRole', { type: 'picklist' }),
    ]);

  it('creates one member of the team of an opportunity, the user of the test being them all, and says the others', () => {
    const object = 'OpportunityTeamMember';
    const result = written(
      apexTestClassOf(input(salesTeams(object), { fieldsOf: withTeam(object) })),
    );
    expect(result.objects).toContainEqual({ objectApiName: object, records: 2 });
    expect(result.cls.match(/UserId = UserInfo\.getUserId\(\)/g)).toHaveLength(2);
    expect(result.cls).toContain("TeamMemberRole = 'Role 2'");
    expect(result.cls).toContain("TeamMemberRole = 'Role 4'");
    expect(result.cls).not.toContain("TeamMemberRole = 'Role 3'");
    // What the setup checks is what a second member of one user would leave.
    expect(result.cls).toContain('[SELECT COUNT() FROM OpportunityTeamMember] >= 2,');
    expect(result.notCreated).toEqual([{ objectApiName: object, records: 1, why: 'sameUser' }]);
    expect(result.cls).toContain('// Not created: 1 OpportunityTeamMember, ');
  });

  it('creates every record of a custom object whose required field names a user', () => {
    const object = 'Visit__c';
    const result = written(
      apexTestClassOf(input(salesTeams(object), { fieldsOf: withTeam(object) })),
    );
    expect(result.objects).toContainEqual({ objectApiName: object, records: 3 });
    expect(result.notCreated).toEqual([]);
  });

  it('names the contact the platform writes with a person account by a query of its account', () => {
    const rows = rowsOf(['Account', { LastName: 'Doe' }], ['Case', { Subject: 'S' }]);
    const contactOfTheAccount = placeholderId('003', 0);
    rows[1].fields['ContactId'] = contactOfTheAccount;
    const { cls } = written(
      apexTestClassOf(
        input(rows, {
          personContactOf: (value) => (value === contactOfTheAccount ? rows[0] : undefined),
        }),
      ),
    );
    expect(cls).toContain(
      'ContactId = [SELECT PersonContactId FROM Account WHERE Id = :account1.Id].PersonContactId',
    );
  });

  it(`refuses past ${APEX_TEST_CLASS_MAX_ROWS} records, naming the depth to choose`, () => {
    const rows = rowsOf(
      ...Array.from(
        { length: APEX_TEST_CLASS_MAX_ROWS + 1 },
        (): [string, Record<string, unknown>] => ['Contact', { LastName: 'x' }],
      ),
    );
    const result = apexTestClassOf(input(rows));
    expect(result).toMatchObject({ ok: false, code: 'APEX_TOO_MANY_RECORDS' });
    expect(!result.ok && result.message).toContain('201 records');
    expect(!result.ok && result.message).toContain('Direct only');
    expect(
      written(apexTestClassOf(input(rows.slice(0, APEX_TEST_CLASS_MAX_ROWS)))).objects,
    ).toEqual([{ objectApiName: 'Contact', records: APEX_TEST_CLASS_MAX_ROWS }]);
  });

  it('refuses a clone that creates nothing', () => {
    expect(apexTestClassOf(input([]))).toMatchObject({ ok: false, code: 'APEX_NOTHING_TO_CREATE' });
  });
});

describe('the names a class is given', () => {
  it('takes the root object’s name, without its namespace or suffix', () => {
    expect(defaultApexClassName('Case')).toBe('CaseTestSetup');
    expect(defaultApexClassName('Invoice_Line__c')).toBe('InvoiceLineTestSetup');
    expect(defaultApexClassName('pkg__Thing__c')).toBe('PkgThingTestSetup');
    expect(isApexClassName(defaultApexClassName('A'.repeat(80)))).toBe(true);
  });

  it('holds a name to what Apex takes', () => {
    expect(isApexClassName('CaseTestSetup')).toBe(true);
    expect(isApexClassName('Case_Test')).toBe(true);
    expect(isApexClassName('1Case')).toBe(false);
    expect(isApexClassName('Case__Test')).toBe(false);
    expect(isApexClassName('Case_')).toBe(false);
    expect(isApexClassName('Case Test')).toBe(false);
    expect(isApexClassName('A'.repeat(41))).toBe(false);
  });

  it('quotes a text as an Apex literal', () => {
    expect(apexString("it's")).toBe("'it\\'s'");
    expect(apexString('a\\b')).toBe("'a\\\\b'");
  });
});

import { describe, it, expect } from 'vitest';
import {
  ScopedSoqlBuilder,
  countsUnderAlone,
  leftOutCounts,
  leftOutStatements,
} from './ScopedSoqlBuilder.js';
import type { LeftOutRows, ScopableField } from './ScopedSoqlBuilder.js';
import { RecordScopeCache } from './RecordScopeCache.js';
import type { ForgeGraphEdge, ForgeGraphNode } from '@sandforge/shared';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';
import { MAX_STATEMENT_URI_CHARS, uriLength, wideStatement } from '../../core/common/wideRead.js';

function makeNode(objectApiName: string, level = 0): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 0,
    fieldCount: 0,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 0,
    estimatedSizeMB: 0,
    estimatedApiCalls: 0,
    batchStrategy: 'auto',
  };
}

function lookup(name: string, target: string): ScopableField {
  return { name, type: 'reference', referenceTo: [target] };
}

function polymorphic(name: string, targets: string[]): ScopableField {
  return { name, type: 'reference', referenceTo: targets };
}

const ROOT_ID = '500XX00000000001AAA';

describe('ScopedSoqlBuilder', () => {
  describe('scopes too large for one query', () => {
    const ids = (prefix: string, count: number): string[] =>
      Array.from({ length: count }, (_, i) => `${prefix}${String(i).padStart(15, '0')}`);

    it('splits 1,300 cached ids into 3 statements that each fit a query URI', () => {
      // A scoped query travels over GET, so the whole statement has to fit
      // the request URI. A single IN list of 1,300 Ids does not; three do.
      const builder = new ScopedSoqlBuilder();
      const cache = new RecordScopeCache();
      const contactIds = ids('003', 1300);
      cache.add('Contact', contactIds);

      const result = builder.build({
        node: makeNode('Contact', 1),
        fields: [],
        selectFields: ['Id', 'LastName'],
        edges: [],
        cache,
        rootObjectApiName: 'Case',
        rootRecordId: ROOT_ID,
      });

      expect(result.scope).toBe('self-cached');
      expect(result.scopeIdCount).toBe(1300);
      expect(result.statements).toHaveLength(3);
      for (const soql of result.statements) {
        expect(soql.length).toBeLessThan(16_000);
        expect(uriLength(soql)).toBeLessThan(16_000);
        expect(soql.startsWith('SELECT Id, LastName FROM Contact WHERE Id IN (')).toBe(true);
      }
      const queried = result.statements.flatMap((soql) => soql.match(/003\d{15}/g) ?? []);
      expect(queried).toHaveLength(1300);
      expect(new Set(queried)).toEqual(new Set(contactIds));
    });

    it('never lets 3 FK fields over 600 parent ids exceed the limit', () => {
      // The parent list is repeated once per FK field. Capping the list alone
      // still built a 3 x 600 statement no org accepts.
      const builder = new ScopedSoqlBuilder();
      const cache = new RecordScopeCache();
      const accountIds = ids('001', 600);
      cache.add('Account', accountIds);
      const fkFields = ['AccountId', 'BillingAccount__c', 'ShippingAccount__c'];

      const result = builder.build({
        node: makeNode('Contact', 1),
        fields: fkFields.map((name) => lookup(name, 'Account')),
        selectFields: ['Id', ...fkFields],
        edges: [
          {
            sourceObject: 'Account',
            targetObject: 'Contact',
            relationshipName: 'Contacts',
            type: 'lookup',
          },
        ],
        cache,
        rootObjectApiName: 'Case',
        rootRecordId: ROOT_ID,
      });

      expect(result.statements.length).toBeGreaterThan(1);
      for (const soql of result.statements) {
        expect(uriLength(soql)).toBeLessThan(16_000);
      }
      // Every (field, parent id) pair is asked for exactly once.
      const pairs: string[] = [];
      for (const soql of result.statements) {
        for (const clause of soql.slice(soql.indexOf(' WHERE ') + 7).split(' OR ')) {
          const [field, list] = clause.split(' IN ');
          for (const id of list.match(/001\d{15}/g) ?? []) pairs.push(`${field}:${id}`);
        }
      }
      expect(pairs).toHaveLength(1800);
      expect(new Set(pairs).size).toBe(1800);
    });

    describe('a wide field list, where the URI fills before the Id cap', () => {
      // 200 names of 25 characters take about 6,200 URI characters before the
      // WHERE, so a statement runs out of URI well before it holds 500 Ids.
      const wideFields = Array.from(
        { length: 200 },
        (_, i) => `Custom_Field_Name_${String(i).padStart(4, '0')}__c`,
      );

      it('keeps 600 cached ids under the URI limit and asks for each once', () => {
        const builder = new ScopedSoqlBuilder();
        const cache = new RecordScopeCache();
        const contactIds = ids('003', 600);
        cache.add('Contact', contactIds);

        const result = builder.build({
          node: makeNode('Contact', 1),
          fields: [],
          selectFields: wideFields,
          edges: [],
          cache,
          rootObjectApiName: 'Case',
          rootRecordId: ROOT_ID,
        });

        expect(result.scope).toBe('self-cached');
        expect(result.statements.length).toBeGreaterThan(1);
        const perStatement = result.statements.map((soql) => soql.match(/003\d{15}/g) ?? []);
        for (const [i, soql] of result.statements.entries()) {
          expect(uriLength(soql)).toBeLessThan(16_000);
          expect(perStatement[i].length).toBeLessThan(500);
        }
        const queried = perStatement.flat();
        expect(queried).toHaveLength(600);
        expect(new Set(queried)).toEqual(new Set(contactIds));
      });

      it('keeps 3 FK fields over 600 parent ids under the URI limit and asks for each pair once', () => {
        const builder = new ScopedSoqlBuilder();
        const cache = new RecordScopeCache();
        cache.add('Account', ids('001', 600));
        const fkFields = ['AccountId', 'BillingAccount__c', 'ShippingAccount__c'];

        const result = builder.build({
          node: makeNode('Contact', 1),
          fields: fkFields.map((name) => lookup(name, 'Account')),
          selectFields: [...fkFields, ...wideFields],
          edges: [
            {
              sourceObject: 'Account',
              targetObject: 'Contact',
              relationshipName: 'Contacts',
              type: 'lookup',
            },
          ],
          cache,
          rootObjectApiName: 'Case',
          rootRecordId: ROOT_ID,
        });

        expect(result.scope).toBe('parent-fk');
        expect(result.statements.length).toBeGreaterThan(1);
        const pairs: string[] = [];
        for (const soql of result.statements) {
          expect(uriLength(soql)).toBeLessThan(16_000);
          let idsInStatement = 0;
          for (const clause of soql.slice(soql.indexOf(' WHERE ') + 7).split(' OR ')) {
            const [field, list] = clause.split(' IN ');
            for (const id of list.match(/001\d{15}/g) ?? []) {
              pairs.push(`${field}:${id}`);
              idsInStatement++;
            }
          }
          expect(idsInStatement).toBeLessThan(500);
        }
        expect(pairs).toHaveLength(1800);
        expect(new Set(pairs).size).toBe(1800);
      });
    });

    it('carries the extra filter on every statement', () => {
      const builder = new ScopedSoqlBuilder();
      const cache = new RecordScopeCache();
      cache.add('Account', ids('001', 1200));

      const result = builder.build({
        node: makeNode('Contact', 1),
        fields: [lookup('AccountId', 'Account')],
        selectFields: ['Id'],
        edges: [
          {
            sourceObject: 'Account',
            targetObject: 'Contact',
            relationshipName: 'Contacts',
            type: 'lookup',
          },
        ],
        cache,
        rootObjectApiName: 'Case',
        rootRecordId: ROOT_ID,
        extraWhere: "Status__c = 'Open'",
      });

      expect(result.statements.length).toBeGreaterThan(1);
      for (const soql of result.statements) {
        expect(soql).toMatch(/WHERE \(AccountId IN \([^)]*\)\) AND \(Status__c = 'Open'\)$/);
      }
    });

    it('reads by id an object whose field list alone fills a query URI, each statement fitting once read in column groups', () => {
      // Seven hundred names of 35 characters take some 29 000 URI characters:
      // measured against them, no id fitted, and the read was refused with
      // advice to exclude fields that changed nothing it read.
      const builder = new ScopedSoqlBuilder();
      const cache = new RecordScopeCache();
      const contactIds = ids('003', 300);
      cache.add('Contact', contactIds);
      const selectFields = [
        'Id',
        ...Array.from(
          { length: 700 },
          (_, i) => `Very_Long_Custom_Field_${String(i).padStart(4, '0')}__c`,
        ),
      ];

      const result = builder.build({
        node: makeNode('Contact', 1),
        fields: [],
        selectFields,
        edges: [],
        cache,
        rootObjectApiName: 'Case',
        rootRecordId: ROOT_ID,
      });

      const queried: string[] = [];
      for (const soql of result.statements) {
        // Every field is named; the read sends the first group with the WHERE.
        expect(soql.startsWith(`SELECT ${selectFields.join(', ')} FROM Contact WHERE `)).toBe(true);
        const sent = wideStatement(soql);
        expect(sent).toBeDefined();
        expect(uriLength(sent?.first ?? soql)).toBeLessThanOrEqual(MAX_STATEMENT_URI_CHARS);
        queried.push(...(soql.match(/003\d{15}/g) ?? []));
      }
      expect(new Set(queried)).toEqual(new Set(contactIds));
    });

    it('reads the root of a wide object by its id within a query URI', () => {
      const builder = new ScopedSoqlBuilder();
      const selectFields = [
        'Id',
        ...Array.from({ length: 900 }, (_, i) => `Customer_Field_${String(i).padStart(4, '0')}__c`),
      ];

      const result = builder.build({
        node: makeNode('Account', 0),
        fields: [],
        selectFields,
        edges: [],
        cache: new RecordScopeCache(),
        rootObjectApiName: 'Account',
        rootRecordId: '001XX00000000001AAA',
      });

      expect(result.scope).toBe('root');
      const sent = wideStatement(result.statements[0]);
      expect(sent?.first).toMatch(/ WHERE Id = '001XX00000000001AAA'$/);
      expect(uriLength(sent?.first ?? '')).toBeLessThanOrEqual(MAX_STATEMENT_URI_CHARS);
    });
  });

  describe('root', () => {
    it('emits WHERE Id = ? for the root object', () => {
      const builder = new ScopedSoqlBuilder();
      const cache = new RecordScopeCache();
      const result = builder.build({
        node: makeNode('Case'),
        fields: [],
        selectFields: ['Id', 'CaseNumber', 'AccountId'],
        edges: [],
        cache,
        rootObjectApiName: 'Case',
        rootRecordId: ROOT_ID,
      });

      expect(result.scoped).toBe(true);
      expect(result.scope).toBe('root');
      expect(result.statements[0]).toBe(
        `SELECT Id, CaseNumber, AccountId FROM Case WHERE Id = '${ROOT_ID}'`,
      );
      expect(result.scopeIdCount).toBe(1);
      expect(result.byIdCount).toBe(0);
    });

    it('escapes single quotes in the root record id', () => {
      const builder = new ScopedSoqlBuilder();
      const result = builder.build({
        node: makeNode('Case'),
        fields: [],
        selectFields: ['Id'],
        edges: [],
        cache: new RecordScopeCache(),
        rootObjectApiName: 'Case',
        rootRecordId: "1' OR Id != '",
      });

      expect(result.statements[0]).toContain("WHERE Id = '1\\' OR Id != \\''");
    });

    it('reads the root object again by the ids named since, the root among them, and under no parent', () => {
      // A clone rooted at a price book: a quote read since names another book,
      // and the book's account is a parent in scope. The second read takes the
      // two books by id, and none of the account's.
      const BOOK = '01sXX0000000001AAA';
      const OTHER_BOOK = '01sXX0000000002AAA';
      const ACCOUNT_ID = '001XX0000000001AAA';
      const cache = new RecordScopeCache();
      cache.add('Pricebook2', [BOOK, OTHER_BOOK]);
      cache.addRead('Account', [ACCOUNT_ID]);
      const input = {
        node: makeNode('Pricebook2'),
        fields: [lookup('Account__c', 'Account')],
        selectFields: ['Id', 'Name'],
        edges: [
          {
            sourceObject: 'Account',
            targetObject: 'Pricebook2',
            relationshipName: 'Books',
            type: 'lookup' as const,
          },
        ],
        cache,
        rootObjectApiName: 'Pricebook2',
        rootRecordId: BOOK,
        everyEdge: true,
      };

      const first = new ScopedSoqlBuilder().build(input);
      const again = new ScopedSoqlBuilder().build({ ...input, rootReadAgain: true });

      expect(first.statements).toEqual([`SELECT Id, Name FROM Pricebook2 WHERE Id = '${BOOK}'`]);
      expect(again.statements).toEqual([
        `SELECT Id, Name FROM Pricebook2 WHERE Id IN ('${BOOK}', '${OTHER_BOOK}')`,
      ]);
      expect(again.byIdCount).toBe(1);
    });

    it('reads the root by its id when read again with nothing cached for its object', () => {
      const result = new ScopedSoqlBuilder().build({
        node: makeNode('Pricebook2'),
        fields: [],
        selectFields: ['Id'],
        edges: [],
        cache: new RecordScopeCache(),
        rootObjectApiName: 'Pricebook2',
        rootRecordId: ROOT_ID,
        rootReadAgain: true,
      });

      expect(result.scope).toBe('root');
      expect(result.statements).toEqual([`SELECT Id FROM Pricebook2 WHERE Id = '${ROOT_ID}'`]);
    });
  });

  describe('parent-fk', () => {
    it('uses cached parent IDs to scope a child via lookup field', () => {
      const builder = new ScopedSoqlBuilder();
      const cache = new RecordScopeCache();
      cache.add('Account', ['001AAA', '001BBB']);

      const edges: ForgeGraphEdge[] = [
        {
          sourceObject: 'Account',
          targetObject: 'Contact',
          relationshipName: 'Contacts',
          type: 'lookup',
        },
      ];

      const result = builder.build({
        node: makeNode('Contact'),
        fields: [lookup('AccountId', 'Account'), { name: 'Email', type: 'email', referenceTo: [] }],
        selectFields: ['Id', 'Name', 'AccountId'],
        edges,
        cache,
        rootObjectApiName: 'Case',
        rootRecordId: ROOT_ID,
      });

      expect(result.scoped).toBe(true);
      expect(result.scope).toBe('parent-fk');
      expect(result.parentObjectsUsed).toEqual(['Account']);
      expect(result.scopeIdCount).toBe(2);
      expect(result.statements[0]).toBe(
        `SELECT Id, Name, AccountId FROM Contact WHERE AccountId IN ('001AAA', '001BBB')`,
      );
    });

    it('reverse-lookup (root → child) — scopes CaseHistory by Case IDs', () => {
      const builder = new ScopedSoqlBuilder();
      const cache = new RecordScopeCache();
      cache.add('Case', [ROOT_ID]);

      const edges: ForgeGraphEdge[] = [
        {
          sourceObject: 'Case',
          targetObject: 'CaseHistory',
          relationshipName: 'Histories',
          type: 'lookup',
        },
      ];

      const result = builder.build({
        node: makeNode('CaseHistory'),
        fields: [lookup('CaseId', 'Case')],
        selectFields: ['Id', 'CaseId', 'Field'],
        edges,
        cache,
        rootObjectApiName: 'Case',
        rootRecordId: ROOT_ID,
      });

      expect(result.scoped).toBe(true);
      expect(result.scope).toBe('parent-fk');
      expect(result.statements[0]).toBe(
        `SELECT Id, CaseId, Field FROM CaseHistory WHERE CaseId IN ('${ROOT_ID}')`,
      );
    });

    it('combines multiple parents with OR', () => {
      const builder = new ScopedSoqlBuilder();
      const cache = new RecordScopeCache();
      cache.add('Account', ['001AAA']);
      cache.add('Case', [ROOT_ID]);

      const edges: ForgeGraphEdge[] = [
        {
          sourceObject: 'Account',
          targetObject: 'Contact',
          relationshipName: 'Contacts',
          type: 'lookup',
        },
        {
          sourceObject: 'Case',
          targetObject: 'Contact',
          relationshipName: 'CaseContacts',
          type: 'lookup',
        },
      ];

      const result = builder.build({
        node: makeNode('Contact'),
        fields: [lookup('AccountId', 'Account'), lookup('Case_Source__c', 'Case')],
        selectFields: ['Id'],
        edges,
        cache,
        rootObjectApiName: 'Case',
        rootRecordId: ROOT_ID,
      });

      expect(result.scope).toBe('parent-fk');
      expect(result.parentObjectsUsed).toEqual(['Account', 'Case']);
      expect(result.statements[0]).toBe(
        `SELECT Id FROM Contact WHERE AccountId IN ('001AAA') OR Case_Source__c IN ('${ROOT_ID}')`,
      );
    });

    it('emits multiple FK clauses when one parent has several reference fields on the child', () => {
      const builder = new ScopedSoqlBuilder();
      const cache = new RecordScopeCache();
      cache.add('Account', ['001AAA']);

      const edges: ForgeGraphEdge[] = [
        {
          sourceObject: 'Account',
          targetObject: 'Contact',
          relationshipName: 'Contacts',
          type: 'lookup',
        },
      ];

      const result = builder.build({
        node: makeNode('Contact'),
        fields: [lookup('AccountId', 'Account'), lookup('PrimaryAccount__c', 'Account')],
        selectFields: ['Id'],
        edges,
        cache,
        rootObjectApiName: 'Case',
        rootRecordId: ROOT_ID,
      });

      expect(result.statements[0]).toContain('AccountId IN');
      expect(result.statements[0]).toContain('PrimaryAccount__c IN');
    });

    it('handles polymorphic lookups (e.g. WhatId → [Account, Opportunity])', () => {
      const builder = new ScopedSoqlBuilder();
      const cache = new RecordScopeCache();
      cache.add('Account', ['001AAA']);

      const edges: ForgeGraphEdge[] = [
        {
          sourceObject: 'Account',
          targetObject: 'Task',
          relationshipName: 'Tasks',
          type: 'lookup',
        },
      ];

      const result = builder.build({
        node: makeNode('Task'),
        fields: [polymorphic('WhatId', ['Account', 'Opportunity'])],
        selectFields: ['Id', 'WhatId'],
        edges,
        cache,
        rootObjectApiName: 'Case',
        rootRecordId: ROOT_ID,
      });

      expect(result.scoped).toBe(true);
      expect(result.statements[0]).toBe(`SELECT Id, WhatId FROM Task WHERE WhatId IN ('001AAA')`);
    });
  });

  describe('self-cached', () => {
    it('uses pre-cached IDs for the node itself before falling back to FK scoping', () => {
      const builder = new ScopedSoqlBuilder();
      const cache = new RecordScopeCache();
      cache.add('Account', ['001AAA', '001BBB']);

      const result = builder.build({
        node: makeNode('Account'),
        fields: [],
        selectFields: ['Id', 'Name'],
        edges: [],
        cache,
        rootObjectApiName: 'Case',
        rootRecordId: ROOT_ID,
      });

      expect(result.scope).toBe('self-cached');
      expect(result.statements[0]).toBe(
        `SELECT Id, Name FROM Account WHERE Id IN ('001AAA', '001BBB')`,
      );
      expect(result.scopeIdCount).toBe(2);
    });
  });

  describe('every edge', () => {
    const contactsOfAccount: ForgeGraphEdge = {
      sourceObject: 'Account',
      targetObject: 'Contact',
      relationshipName: 'Contacts',
      type: 'lookup',
    };

    /** A cache holding the root account and the contact its lookup names. */
    function keyContactCache(): RecordScopeCache {
      const cache = new RecordScopeCache();
      cache.addRead('Account', ['001AAA']);
      cache.add('Contact', ['003KEY']);
      return cache;
    }

    it('reads an object rows already read point at by those ids, then under its cached parents', () => {
      const result = new ScopedSoqlBuilder().build({
        node: makeNode('Contact'),
        fields: [lookup('AccountId', 'Account')],
        selectFields: ['Id', 'AccountId'],
        edges: [contactsOfAccount],
        cache: keyContactCache(),
        rootObjectApiName: 'Account',
        rootRecordId: '001AAA',
        everyEdge: true,
      });

      expect(result.scoped).toBe(true);
      expect(result.scope).toBe('self-and-parent-fk');
      expect(result.statements).toEqual([
        "SELECT Id, AccountId FROM Contact WHERE Id IN ('003KEY')",
        "SELECT Id, AccountId FROM Contact WHERE AccountId IN ('001AAA')",
      ]);
      expect(result.parentObjectsUsed).toEqual(['Account']);
      expect(result.scopeIdCount).toBe(2);
      // The first reads the contact the account names; the second, the
      // contacts under the account.
      expect(result.byIdCount).toBe(1);
    });

    it('reads nothing under a parent whose relation discovery did not follow', () => {
      // A case of another account, named by a contact of the one cloned, is
      // not of a clone one level deep.
      const cache = new RecordScopeCache();
      cache.addRead('Account', ['001AAA']);
      cache.addRead('Contact', ['003AAA']);
      const casesOf = (sourceObject: string): ForgeGraphEdge => ({
        sourceObject,
        targetObject: 'Case',
        relationshipName: 'Cases',
        type: 'lookup',
      });
      const result = new ScopedSoqlBuilder().build({
        node: makeNode('Case'),
        fields: [lookup('AccountId', 'Account'), lookup('ContactId', 'Contact')],
        selectFields: ['Id'],
        edges: [casesOf('Account'), { ...casesOf('Contact'), followed: false }],
        cache,
        rootObjectApiName: 'Account',
        rootRecordId: '001AAA',
        everyEdge: true,
      });

      expect(result.statements).toEqual(["SELECT Id FROM Case WHERE AccountId IN ('001AAA')"]);
      expect(result.parentObjectsUsed).toEqual(['Account']);
    });

    it('reads it by the cached ids alone when not asked for every edge', () => {
      const result = new ScopedSoqlBuilder().build({
        node: makeNode('Contact'),
        fields: [lookup('AccountId', 'Account')],
        selectFields: ['Id'],
        edges: [contactsOfAccount],
        cache: keyContactCache(),
        rootObjectApiName: 'Account',
        rootRecordId: '001AAA',
      });

      expect(result.scope).toBe('self-cached');
      expect(result.statements).toEqual(["SELECT Id FROM Contact WHERE Id IN ('003KEY')"]);
    });

    it('holds the rows found under a parent to the required parents in scope, not those named by id', () => {
      // The contact the account names is needed whatever its region; a
      // sibling found through `AccountId` is kept inside what was read.
      const cache = keyContactCache();
      cache.addRead('Region__c', ['a0R000000000001AAA']);

      const result = new ScopedSoqlBuilder().build({
        node: makeNode('Contact'),
        fields: [
          lookup('AccountId', 'Account'),
          { name: 'Region__c', type: 'reference', referenceTo: ['Region__c'], nillable: false },
        ],
        selectFields: ['Id'],
        edges: [contactsOfAccount],
        cache,
        rootObjectApiName: 'Account',
        rootRecordId: '001AAA',
        everyEdge: true,
        readObjects: new Set(['Account', 'Contact', 'Region__c']),
      });

      expect(result.statements).toEqual([
        "SELECT Id FROM Contact WHERE Id IN ('003KEY')",
        "SELECT Id FROM Contact WHERE (AccountId IN ('001AAA')) AND (Region__c IN ('a0R000000000001AAA'))",
      ]);
    });

    it('takes nothing from a lookup of the object to itself', () => {
      const result = new ScopedSoqlBuilder().build({
        node: makeNode('Contact'),
        fields: [lookup('ReportsToId', 'Contact')],
        selectFields: ['Id'],
        edges: [
          {
            sourceObject: 'Contact',
            targetObject: 'Contact',
            relationshipName: 'ReportsTo',
            type: 'lookup',
          },
        ],
        cache: keyContactCache(),
        rootObjectApiName: 'Account',
        rootRecordId: '001AAA',
        everyEdge: true,
      });

      expect(result.scope).toBe('self-cached');
      expect(result.statements).toEqual(["SELECT Id FROM Contact WHERE Id IN ('003KEY')"]);
    });

    it('reads a child under the ids its parent held when read, not under ids met for it since', () => {
      // The root account's `ParentId` names an account no read will fetch.
      const cache = new RecordScopeCache();
      cache.addRead('Account', ['001AAA']);
      cache.add('Account', ['001PARENT']);

      const result = new ScopedSoqlBuilder().build({
        node: makeNode('Contact'),
        fields: [lookup('AccountId', 'Account')],
        selectFields: ['Id'],
        edges: [contactsOfAccount],
        cache,
        rootObjectApiName: 'Account',
        rootRecordId: '001AAA',
        everyEdge: true,
      });

      expect(result.statements).toEqual(["SELECT Id FROM Contact WHERE AccountId IN ('001AAA')"]);
    });

    it('carries the extra filter on the reads by id and under parents alike', () => {
      const result = new ScopedSoqlBuilder().build({
        node: makeNode('Contact'),
        fields: [lookup('AccountId', 'Account')],
        selectFields: ['Id'],
        edges: [contactsOfAccount],
        cache: keyContactCache(),
        rootObjectApiName: 'Account',
        rootRecordId: '001AAA',
        extraWhere: "Status__c = 'Open'",
        everyEdge: true,
      });

      expect(result.statements).toEqual([
        "SELECT Id FROM Contact WHERE Id IN ('003KEY') AND (Status__c = 'Open')",
        "SELECT Id FROM Contact WHERE (AccountId IN ('001AAA')) AND (Status__c = 'Open')",
      ]);
    });

    it('reads under the one parent it is asked to, and neither by id nor under another parent', () => {
      // A node read at its turn is read again under a parent whose rows came
      // after it: what it holds by id, and under its other parents, is read.
      const cache = new RecordScopeCache();
      cache.addRead('Case', ['500000000000001AAA']);
      cache.addRead('Account', ['001000000000001AAA']);
      cache.add('Contact', ['003000000000001AAA']);

      const result = new ScopedSoqlBuilder().build({
        node: makeNode('Contact'),
        fields: [
          { name: 'AccountId', type: 'reference', referenceTo: ['Account'] },
          { name: 'Case__c', type: 'reference', referenceTo: ['Case'] },
        ],
        selectFields: ['Id'],
        edges: [
          {
            sourceObject: 'Account',
            targetObject: 'Contact',
            relationshipName: 'A',
            type: 'lookup',
          },
          { sourceObject: 'Case', targetObject: 'Contact', relationshipName: 'C', type: 'lookup' },
        ],
        cache,
        rootObjectApiName: 'Contact',
        rootRecordId: '003000000000001AAA',
        everyEdge: true,
        under: new Set(['Account']),
      });

      expect(result.statements).toEqual([
        "SELECT Id FROM Contact WHERE AccountId IN ('001000000000001AAA')",
      ]);
      expect(result.scope).toBe('parent-fk');
      expect(result.byIdCount).toBe(0);
    });

    it('lays both reads under the URI limit and asks for every id once', () => {
      const ids = (prefix: string, count: number): string[] =>
        Array.from({ length: count }, (_, i) => `${prefix}${String(i).padStart(15, '0')}`);
      const contactIds = ids('003', 1300);
      const accountIds = ids('001', 600);
      const cache = new RecordScopeCache();
      cache.addRead('Account', accountIds);
      cache.add('Contact', contactIds);

      const result = new ScopedSoqlBuilder().build({
        node: makeNode('Contact'),
        fields: [lookup('AccountId', 'Account')],
        selectFields: ['Id', 'AccountId'],
        edges: [contactsOfAccount],
        cache,
        rootObjectApiName: 'Case',
        rootRecordId: ROOT_ID,
        everyEdge: true,
      });

      for (const soql of result.statements) {
        expect(encodeURIComponent(soql).length).toBeLessThan(16_000);
      }
      const byId = result.statements.filter((soql) => soql.includes(' WHERE Id IN ('));
      const underParent = result.statements.filter((soql) =>
        soql.includes(' WHERE AccountId IN ('),
      );
      expect(byId.length + underParent.length).toBe(result.statements.length);
      expect(result.statements.indexOf(underParent[0])).toBe(byId.length);
      expect(result.byIdCount).toBe(byId.length);
      expect(byId.flatMap((soql) => soql.match(/003\d{15}/g) ?? [])).toEqual(contactIds);
      expect(underParent.flatMap((soql) => soql.match(/001\d{15}/g) ?? [])).toEqual(accountIds);
    });
  });

  describe('unscoped', () => {
    it('returns a zero-result query when no parent is in cache', () => {
      const builder = new ScopedSoqlBuilder();
      const cache = new RecordScopeCache();

      const result = builder.build({
        node: makeNode('Product2'),
        fields: [],
        selectFields: ['Id'],
        edges: [],
        cache,
        rootObjectApiName: 'Case',
        rootRecordId: ROOT_ID,
      });

      expect(result.scoped).toBe(false);
      expect(result.scope).toBe('unscoped');
      expect(result.statements[0]).toBe('SELECT Id FROM Product2 WHERE Id = NULL');
      expect(result.scopeIdCount).toBe(0);
    });

    it('returns unscoped when an edge exists but the parent has no cached IDs', () => {
      const builder = new ScopedSoqlBuilder();
      const cache = new RecordScopeCache();
      // Edge says Account is a parent, but cache has no Account IDs.
      const edges: ForgeGraphEdge[] = [
        {
          sourceObject: 'Account',
          targetObject: 'Contact',
          relationshipName: 'Contacts',
          type: 'lookup',
        },
      ];

      const result = builder.build({
        node: makeNode('Contact'),
        fields: [lookup('AccountId', 'Account')],
        selectFields: ['Id'],
        edges,
        cache,
        rootObjectApiName: 'Case',
        rootRecordId: ROOT_ID,
      });

      expect(result.scoped).toBe(false);
    });

    it('returns unscoped when no FK field maps to the cached parent', () => {
      const builder = new ScopedSoqlBuilder();
      const cache = new RecordScopeCache();
      cache.add('Account', ['001AAA']);

      const edges: ForgeGraphEdge[] = [
        {
          sourceObject: 'Account',
          targetObject: 'Contact',
          relationshipName: 'Contacts',
          type: 'lookup',
        },
      ];

      // Contact has no field referencing Account in the metadata supplied here.
      const result = builder.build({
        node: makeNode('Contact'),
        fields: [{ name: 'Email', type: 'email', referenceTo: [] }],
        selectFields: ['Id', 'Email'],
        edges,
        cache,
        rootObjectApiName: 'Case',
        rootRecordId: ROOT_ID,
      });

      expect(result.scoped).toBe(false);
      expect(result.scope).toBe('unscoped');
    });
  });

  describe('select clause', () => {
    it('falls back to SELECT Id when no fields are supplied', () => {
      const builder = new ScopedSoqlBuilder();
      const cache = new RecordScopeCache();
      const result = builder.build({
        node: makeNode('Case'),
        fields: [],
        selectFields: [],
        edges: [],
        cache,
        rootObjectApiName: 'Case',
        rootRecordId: ROOT_ID,
      });
      expect(result.statements[0]).toBe(`SELECT Id FROM Case WHERE Id = '${ROOT_ID}'`);
    });

    it('rejects field names that fail SOQL identifier validation', () => {
      const builder = new ScopedSoqlBuilder();
      const cache = new RecordScopeCache();
      expect(() =>
        builder.build({
          node: makeNode('Case'),
          fields: [],
          selectFields: ['Id', 'Name; DROP'],
          edges: [],
          cache,
          rootObjectApiName: 'Case',
          rootRecordId: ROOT_ID,
        }),
      ).toThrow(/Invalid Salesforce API name/);
    });
  });

  it('keeps a scoped read inside the required parents the run has read', () => {
    // A price book entry reached through its product satisfies the scope
    // while belonging to a price book nothing in this run creates. Read, it
    // travels all the way to the insert and is refused there for a required
    // Pricebook2Id pointing outside the graph.
    const cache = new RecordScopeCache();
    cache.add('Product2', ['01t1', '01t2']);
    cache.add('Pricebook2', ['01s1']);

    const result = new ScopedSoqlBuilder().build({
      node: { objectApiName: 'PricebookEntry' } as never,
      fields: [
        { name: 'Product2Id', type: 'reference', referenceTo: ['Product2'], nillable: false },
        { name: 'Pricebook2Id', type: 'reference', referenceTo: ['Pricebook2'], nillable: false },
      ],
      selectFields: ['Id'],
      edges: [
        {
          sourceObject: 'Product2',
          targetObject: 'PricebookEntry',
          relationshipName: 'PricebookEntries',
          type: 'lookup',
        },
      ],
      cache,
      rootObjectApiName: 'Opportunity',
      rootRecordId: '0061',
      readObjects: new Set(['Opportunity', 'Product2', 'Pricebook2', 'PricebookEntry']),
    });

    expect(result.scoped).toBe(true);
    const soql = result.statements.join(' | ');
    // The scope still finds the entries through the product...
    expect(soql).toContain("Product2Id IN ('01t1', '01t2')");
    // ...and they must also sit in a price book this run read.
    expect(soql).toContain("AND (Pricebook2Id IN ('01s1'))");
  });

  describe('a required lookup at an object the run does not read', () => {
    /** A contact's scope: the root account, and the users its row named. */
    function contactScope(): RecordScopeCache {
      const cache = new RecordScopeCache();
      cache.addRead('Account', ['001AAA']);
      cache.add('User', ['005FIRST']);
      return cache;
    }
    const contactsOfAccount: ForgeGraphEdge = {
      sourceObject: 'Account',
      targetObject: 'Contact',
      relationshipName: 'Contacts',
      type: 'lookup',
    };
    const requiredUser = (name: string): ScopableField => ({
      name,
      type: 'reference',
      referenceTo: ['User'],
      nillable: false,
    });

    it('does not narrow on the users the rows read before named', () => {
      // Every lookup at a User caches the id it meets, and no read ever
      // fetches a User: held to them, a contact created by anyone else was
      // left out of the clone.
      const result = new ScopedSoqlBuilder().build({
        node: makeNode('Contact'),
        fields: [
          lookup('AccountId', 'Account'),
          requiredUser('OwnerId'),
          requiredUser('CreatedById'),
          requiredUser('LastModifiedById'),
        ],
        selectFields: ['Id'],
        edges: [contactsOfAccount],
        cache: contactScope(),
        rootObjectApiName: 'Account',
        rootRecordId: '001AAA',
        readObjects: new Set(['Account', 'Contact']),
      });

      expect(result.statements).toEqual(["SELECT Id FROM Contact WHERE AccountId IN ('001AAA')"]);
      expect(result.reason).not.toContain('required parents');
    });

    describe('of a lookup that may name a contact or a user', () => {
      const relations = (options: { usersToo?: boolean; owned?: readonly string[] } = {}) => {
        const cache = contactScope();
        cache.addRead('Contact', ['003AAA']);
        for (const id of options.owned ?? []) cache.add('EventRelation', id);
        return new ScopedSoqlBuilder().build({
          node: makeNode('EventRelation'),
          fields: [
            lookup('AccountId', 'Account'),
            {
              name: 'RelationId',
              type: 'reference',
              referenceTo: ['Contact', 'User'],
              nillable: false,
            },
          ],
          selectFields: ['Id'],
          edges: [{ ...contactsOfAccount, targetObject: 'EventRelation' }],
          cache,
          rootObjectApiName: 'Account',
          rootRecordId: '001AAA',
          readObjects: new Set(['Account', 'Contact', 'EventRelation']),
          everyEdge: true,
          ...(options.usersToo === undefined ? {} : { usersToo: options.usersToo }),
        });
      };

      it('holds it to the contacts in scope, of a run that finds no user again', () => {
        // The user cannot be written; the contact must be one the run has.
        for (const usersToo of [undefined, false]) {
          const result = relations({ usersToo });

          expect(result.statements).toEqual([
            "SELECT Id FROM EventRelation WHERE (AccountId IN ('001AAA')) AND (RelationId IN ('003AAA'))",
          ]);
          expect(result).not.toHaveProperty('heldOnceRead');
          expect(result.leftOut?.held).toMatchObject([
            { field: 'RelationId', objects: ['Contact'], namesUsersToo: true },
          ]);
        }
      });

      it('reads the users with the contacts of a run that finds them again, and says what to hold the rows to', () => {
        const result = relations({ usersToo: true });

        expect(result.statements).toEqual([
          "SELECT Id FROM EventRelation WHERE AccountId IN ('001AAA')",
        ]);
        expect(result.reason).toContain('required parents in scope');
        expect(result.heldOnceRead).toEqual([{ field: 'RelationId', ids: new Set(['003AAA']) }]);
        // The contacts outside the clone are left out, and said, as before.
        expect(result.leftOut?.held).toMatchObject([{ field: 'RelationId', objects: ['Contact'] }]);
        expect(result.leftOut?.held[0]).not.toHaveProperty('namesUsersToo');
      });

      it('says it of a read by id and under a parent, too', () => {
        const result = relations({ usersToo: true, owned: ['0REAAA'] });

        expect(result.byIdCount).toBe(1);
        expect(result.statements).toHaveLength(2);
        expect(result.heldOnceRead).toEqual([{ field: 'RelationId', ids: new Set(['003AAA']) }]);
      });
    });

    it('narrows on nothing when the caller does not say which objects it reads', () => {
      const cache = contactScope();
      cache.addRead('Region__c', ['a0R000000000001AAA']);

      const result = new ScopedSoqlBuilder().build({
        node: makeNode('Contact'),
        fields: [
          lookup('AccountId', 'Account'),
          { name: 'Region__c', type: 'reference', referenceTo: ['Region__c'], nillable: false },
          requiredUser('OwnerId'),
        ],
        selectFields: ['Id'],
        edges: [contactsOfAccount],
        cache,
        rootObjectApiName: 'Account',
        rootRecordId: '001AAA',
      });

      expect(result.statements).toEqual(["SELECT Id FROM Contact WHERE AccountId IN ('001AAA')"]);
    });
  });

  it('does not restrict on a required parent the run has not read', () => {
    // Nothing cached for the target means nothing to restrict against, and an
    // empty IN list would select no rows at all.
    const cache = new RecordScopeCache();
    cache.add('Product2', ['01t1']);

    const result = new ScopedSoqlBuilder().build({
      node: { objectApiName: 'PricebookEntry' } as never,
      fields: [
        { name: 'Product2Id', type: 'reference', referenceTo: ['Product2'], nillable: false },
        { name: 'Pricebook2Id', type: 'reference', referenceTo: ['Pricebook2'], nillable: false },
      ],
      selectFields: ['Id'],
      edges: [
        {
          sourceObject: 'Product2',
          targetObject: 'PricebookEntry',
          relationshipName: 'PricebookEntries',
          type: 'lookup',
        },
      ],
      cache,
      rootObjectApiName: 'Opportunity',
      rootRecordId: '0061',
    });

    expect(result.statements.join(' | ')).not.toContain('Pricebook2Id IN ()');
    expect(result.statements.join(' | ')).not.toContain('Pricebook2Id');
  });

  describe('a required parent whose scope is too large for one query', () => {
    const ids = (prefix: string, count: number): string[] =>
      Array.from({ length: count }, (_, i) => `${prefix}${String(i).padStart(15, '0')}`);
    const required = (name: string, target: string): ScopableField => ({
      name,
      type: 'reference',
      referenceTo: [target],
      nillable: false,
    });
    const childOf = (parent: string, child: string): ForgeGraphEdge => ({
      sourceObject: parent,
      targetObject: child,
      relationshipName: `${parent}To${child}`,
      type: 'lookup',
    });
    /** The rows of `tables` every statement selects, once each. */
    const readAll = (tables: Record<string, FakeRow[]>, statements: string[]): Set<string> =>
      new Set(statements.flatMap((soql) => selectRows(tables, soql).map((row) => String(row.Id))));

    it('reads the items of 1,300 orders, and of their promotions, each statement under the URI limit', () => {
      // Every item must belong to an order the run has: the narrowing that
      // says so repeated all 1,300 order ids in every statement, and a query
      // URI holds about 500. The read threw before a single item was read.
      const orders = ids('801', 1300);
      // Named by a row read after the orders were: in the narrowing, not in
      // the orders' scope.
      const namedLater = ids('802', 5);
      const promotions = ids('a0P', 3);
      const cache = new RecordScopeCache();
      cache.addRead('Order', orders);
      cache.add('Order', namedLater);
      cache.addRead('Promotion__c', promotions);
      const item = (n: number, order: string, promotion: string | null): FakeRow => ({
        Id: `802${String(n).padStart(15, '0')}X`,
        OrderId: order,
        Promotion__c: promotion,
      });
      const tables = {
        OrderItem: [
          ...orders.map((order, n) => item(n, order, null)),
          // Under a promotion, on an order named later: in scope.
          item(5000, namedLater[0], promotions[0]),
          // Under a promotion, on an order the run does not have: out.
          item(5001, '801999999999999999', promotions[1]),
          // Under neither.
          item(5002, '801999999999999998', null),
        ],
      };

      const result = new ScopedSoqlBuilder().build({
        node: makeNode('OrderItem'),
        fields: [required('OrderId', 'Order'), lookup('Promotion__c', 'Promotion__c')],
        selectFields: ['Id', 'OrderId', 'Promotion__c'],
        edges: [childOf('Order', 'OrderItem'), childOf('Promotion__c', 'OrderItem')],
        cache,
        rootObjectApiName: 'Account',
        rootRecordId: '001000000000001AAA',
        everyEdge: true,
        readObjects: new Set(['Account', 'Order', 'Promotion__c', 'OrderItem']),
      });

      for (const soql of result.statements) {
        expect(encodeURIComponent(soql).length).toBeLessThan(16_000);
      }
      const read = readAll(tables, result.statements);
      expect(read.size).toBe(1301);
      expect(read.has(tables.OrderItem[1300].Id as string)).toBe(true);
      expect(read.has(tables.OrderItem[1301].Id as string)).toBe(false);
      expect(read.has(tables.OrderItem[1302].Id as string)).toBe(false);
    });

    it('holds rows to two large required parents at once, splitting both', () => {
      // A relation between an account and a contact, both required, found
      // under 900 accounts and 900 contacts.
      const accounts = ids('001', 900);
      const contacts = ids('003', 900);
      const cache = new RecordScopeCache();
      cache.addRead('Account', accounts);
      cache.addRead('Contact', contacts);
      const relation = (n: number, account: string, contact: string): FakeRow => ({
        Id: `07k${String(n).padStart(15, '0')}`,
        AccountId: account,
        ContactId: contact,
      });
      const tables = {
        AccountContactRelation: [
          ...accounts.map((account, n) => relation(n, account, contacts[n])),
          // Its contact outside what the run has: out.
          relation(5000, accounts[0], '003999999999999999'),
          // Its account outside what the run has: out.
          relation(5001, '001999999999999999', contacts[0]),
        ],
      };

      const result = new ScopedSoqlBuilder().build({
        node: makeNode('AccountContactRelation'),
        fields: [required('AccountId', 'Account'), required('ContactId', 'Contact')],
        selectFields: ['Id', 'AccountId', 'ContactId'],
        edges: [
          childOf('Account', 'AccountContactRelation'),
          childOf('Contact', 'AccountContactRelation'),
        ],
        cache,
        rootObjectApiName: 'Case',
        rootRecordId: ROOT_ID,
        everyEdge: true,
        readObjects: new Set(['Case', 'Account', 'Contact', 'AccountContactRelation']),
      });

      for (const soql of result.statements) {
        expect(encodeURIComponent(soql).length).toBeLessThan(16_000);
      }
      const read = readAll(tables, result.statements);
      expect(read.size).toBe(900);
      expect([...read].some((id) => id.includes('5000') || id.includes('5001'))).toBe(false);
    });

    it('reads every row under the root whose other parent is read by its id, and holds the others', () => {
      const cache = new RecordScopeCache();
      cache.addRead('Project__c', ['a0P000000000001AAA']);
      cache.addRead('Site__c', ['a0S000000000001AAA']);
      const build = (broughtBy?: ReadonlySet<string>) =>
        new ScopedSoqlBuilder().build({
          node: makeNode('Visit__c'),
          fields: [lookup('Account__c', 'Account'), required('Site__c', 'Site__c')],
          selectFields: ['Id'],
          edges: [childOf('Account', 'Visit__c'), childOf('Site__c', 'Visit__c')],
          cache,
          rootObjectApiName: 'Account',
          rootRecordId: '001000000000001AAA',
          everyEdge: true,
          readObjects: new Set(['Account', 'Site__c', 'Visit__c']),
          broughtBy,
        });
      cache.addRead('Account', ['001000000000001AAA']);

      const site = "Site__c IN ('a0S000000000001AAA')";
      const account = "Account__c IN ('001000000000001AAA')";
      expect(build().statements).toEqual([
        `SELECT Id FROM Visit__c WHERE (${account} OR ${site}) AND (${site})`,
      ]);
      // The visits of the account whatever their site, then those of a site in
      // scope, which may be another account's.
      expect(build(new Set(['Site__c'])).statements).toEqual([
        `SELECT Id FROM Visit__c WHERE ${account}`,
        `SELECT Id FROM Visit__c WHERE (${site}) AND (${site})`,
      ]);
    });

    it('reads no row held to an object whose read took none, and counts them all left out', () => {
      const A = '001000000000001AAA';
      const cache = new RecordScopeCache();
      cache.addRead('Account', [A]);
      // One the account names, and the filter on contacts keeps out.
      cache.add('Contact', ['003000000000009AAA']);
      cache.addRead('Contact', []);
      const build = (heldToTheRead?: ReadonlySet<string>) =>
        new ScopedSoqlBuilder().build({
          node: makeNode('AccountContactRelation'),
          fields: [required('AccountId', 'Account'), required('ContactId', 'Contact')],
          selectFields: ['Id'],
          edges: [
            childOf('Account', 'AccountContactRelation'),
            childOf('Contact', 'AccountContactRelation'),
          ],
          cache,
          rootObjectApiName: 'Account',
          rootRecordId: A,
          everyEdge: true,
          readObjects: new Set(['Account', 'Contact', 'AccountContactRelation']),
          heldToTheRead,
        });

      const held = build(new Set(['ContactId']));
      expect(held.statements).toEqual([
        'SELECT Id FROM AccountContactRelation WHERE ContactId = null',
      ]);
      const relations = [
        { Id: '07k1', AccountId: A, ContactId: '003000000000001AAA' },
        { Id: '07k2', AccountId: A, ContactId: '003000000000009AAA' },
        { Id: '07k3', AccountId: '001000000000002AAA', ContactId: '003000000000009AAA' },
      ];
      const tables = { AccountContactRelation: relations };
      expect(readAll(tables, held.statements).size).toBe(0);
      const counted = leftOutStatements('AccountContactRelation', held.leftOut as LeftOutRows);
      expect(counted).toEqual([
        `SELECT COUNT() FROM AccountContactRelation WHERE (AccountId IN ('${A}')) AND (ContactId != null)`,
      ]);
      expect(selectRows(tables, counted[0]).map((row) => row['Id'])).toEqual(['07k1', '07k2']);

      // Not held to that read, the rows are, and the ones it left out are none.
      expect(readAll(tables, build().statements)).toEqual(new Set(['07k2']));
    });

    it('counts every row under a lookup left out when the ids in scope of another are too many to write out', () => {
      const accounts = Array.from({ length: 900 }, (_, i) => `001${String(i).padStart(15, '0')}`);
      const under = { field: 'AccountId', ids: new Set(accounts) };
      const relations: LeftOutRows = {
        under: [under],
        held: [
          { ...under, objects: ['Account'] },
          { field: 'ContactId', ids: new Set(), objects: ['Contact'] },
        ],
        catalog: [],
      };

      const { parts, disjoint } = leftOutCounts('AccountContactRelation', relations);

      expect(disjoint).toBe(true);
      const statements = parts.flatMap(({ plus, minus }) => [...plus, ...minus]);
      expect(statements.every((soql) => soql.endsWith('AND (ContactId != null)'))).toBe(true);
      expect(statements.length).toBeGreaterThan(1);
    });

    it('tells the rows it leaves out by the lookups that hold them, the catalog’s apart', () => {
      const cache = new RecordScopeCache();
      cache.addRead('Account', ['001000000000001AAA']);
      cache.addRead('Contact', ['003000000000001AAA']);
      cache.addRead('Pricebook2', ['01s000000000001AAA']);

      const { leftOut } = new ScopedSoqlBuilder().build({
        node: makeNode('Quote__c'),
        fields: [
          required('Account__c', 'Account'),
          lookup('Contact__c', 'Contact'),
          required('Book__c', 'Pricebook2'),
        ],
        selectFields: ['Id'],
        edges: [childOf('Account', 'Quote__c'), childOf('Contact', 'Quote__c')],
        cache,
        rootObjectApiName: 'Account',
        rootRecordId: '001000000000001AAA',
        everyEdge: true,
        readObjects: new Set(['Account', 'Contact', 'Pricebook2', 'Quote__c']),
        catalog: new Set(['Pricebook2']),
      });

      expect(leftOut && leftOutStatements('Quote__c', leftOut)).toEqual([
        "SELECT COUNT() FROM Quote__c WHERE (Contact__c IN ('003000000000001AAA')) AND " +
          "(Account__c NOT IN ('001000000000001AAA')) AND (Book__c IN ('01s000000000001AAA'))",
      ]);
    });

    it('counts the rows under each lookup apart when the ids in scope are too many to write out', () => {
      const ids = (prefix: string, n: number) =>
        new Set(Array.from({ length: n }, (_, i) => `${prefix}${String(i).padStart(15, '0')}`));
      const account = ids('001', 1);
      const contacts = ids('003', 600);
      const relations: LeftOutRows = {
        under: [
          { field: 'AccountId', ids: account },
          { field: 'ContactId', ids: contacts },
        ],
        held: [
          { field: 'AccountId', ids: account, objects: ['Account'] },
          { field: 'ContactId', ids: contacts, objects: ['Contact'] },
        ],
        catalog: [],
      };

      expect(() => leftOutStatements('AccountContactRelation', relations)).toThrow(/no room/);
      const { parts, disjoint } = leftOutCounts('AccountContactRelation', relations);
      // Under the account: all its relations, less those of a contact in scope,
      // three lists of them. Under the contacts: those at another account.
      expect(parts.map(({ plus, minus }) => [plus.length, minus.length])).toEqual([
        [1, 3],
        [2, 0],
      ]);
      expect(disjoint).toBe(true);
      for (const soql of parts.flatMap(({ plus, minus }) => [...plus, ...minus])) {
        expect(uriLength(soql)).toBeLessThanOrEqual(MAX_STATEMENT_URI_CHARS);
      }

      // Under two lookups that hold nothing of each other, a row may be under both.
      const twice = leftOutCounts('Visit__c', {
        under: [
          { field: 'Contact__c', ids: ids('003', 2) },
          { field: 'Site__c', ids: ids('a0S', 2) },
        ],
        held: [{ field: 'Account__c', ids: ids('001', 600), objects: ['Account'] }],
        catalog: [],
      });
      expect(twice.parts).toHaveLength(2);
      expect(twice.disjoint).toBe(false);
    });

    it('keeps carrying a narrowing that fits in the statement it always did', () => {
      const cache = new RecordScopeCache();
      cache.addRead('Order', ['801000000000001AAA']);

      const result = new ScopedSoqlBuilder().build({
        node: makeNode('OrderItem'),
        fields: [required('OrderId', 'Order')],
        selectFields: ['Id'],
        edges: [childOf('Order', 'OrderItem')],
        cache,
        rootObjectApiName: 'Account',
        rootRecordId: '001000000000001AAA',
        everyEdge: true,
        readObjects: new Set(['Order', 'OrderItem']),
      });

      expect(result.statements).toEqual([
        "SELECT Id FROM OrderItem WHERE (OrderId IN ('801000000000001AAA')) AND (OrderId IN ('801000000000001AAA'))",
      ]);
    });
  });

  describe('rows joining two sets of records', () => {
    it('splits the long list over statements and carries the short one in each', () => {
      const products = Array.from({ length: 1300 }, (_, i) => `01t${String(i).padStart(15, '0')}`);

      const statements = new ScopedSoqlBuilder().buildJoining({
        objectApiName: 'ProductSellingModelOption',
        selectFields: ['Id', 'Product2Id'],
        split: { field: 'Product2Id', ids: new Set(products) },
        whole: { field: 'ProductSellingModelId', ids: new Set(['0jP000000000001AAA']) },
        extraWhere: 'IsDefault = true',
      });

      expect(statements.length).toBe(3);
      for (const soql of statements) {
        expect(encodeURIComponent(soql).length).toBeLessThan(16_000);
        expect(
          soql.endsWith(
            ") AND (ProductSellingModelId IN ('0jP000000000001AAA')) AND (IsDefault = true)",
          ),
        ).toBe(true);
      }
      expect(statements.flatMap((soql) => soql.match(/01t\d{15}/g) ?? [])).toEqual(products);
    });
  });

  describe('rows read by their ids', () => {
    it('lays the ids over as many statements as the field list leaves room for', () => {
      // Four hundred fields, read in column groups, leave the statement that
      // carries the WHERE room for fewer than three hundred ids: a fixed count
      // of ids is what sent a query past the URI the org takes.
      const wide = Array.from(
        { length: 420 },
        (_, i) => `Price_Attribute_${String(i).padStart(3, '0')}__c`,
      );
      const ids = Array.from({ length: 700 }, (_, i) => `01t${String(i).padStart(15, '0')}`);

      const statements = new ScopedSoqlBuilder().buildById({
        objectApiName: 'Product2',
        selectFields: ['Id', ...wide],
        ids: new Set(ids),
        extraWhere: 'CreatedDate <= 2026-08-01T00:00:00Z',
      });

      for (const soql of statements) {
        // Read in column groups, the first carrying the WHERE.
        expect(uriLength(wideStatement(soql)?.first ?? soql)).toBeLessThanOrEqual(
          MAX_STATEMENT_URI_CHARS,
        );
        expect(soql).toMatch(/ WHERE Id IN \('01t\d{15}'(, '01t\d{15}')*\) AND \(CreatedDate <= /);
        expect((soql.match(/01t\d{15}/g) ?? []).length).toBeLessThan(300);
      }
      expect(statements.flatMap((soql) => soql.match(/01t\d{15}/g) ?? [])).toEqual(ids);
    });

    it('writes no statement for no id', () => {
      expect(
        new ScopedSoqlBuilder().buildById({
          objectApiName: 'Product2',
          selectFields: ['Id'],
          ids: new Set(),
        }),
      ).toEqual([]);
    });
  });

  describe('a catalog', () => {
    const CATALOG: ReadonlySet<string> = new Set(['PricebookEntry', 'Product2', 'Pricebook2']);
    const READ = new Set(['Opportunity', 'Quote', 'QuoteLineItem', ...CATALOG]);
    const pricesOfBook: ForgeGraphEdge = {
      sourceObject: 'Pricebook2',
      targetObject: 'PricebookEntry',
      relationshipName: 'PricebookEntries',
      type: 'lookup',
    };
    const required = (name: string, target: string): ScopableField => ({
      name,
      type: 'reference',
      referenceTo: [target],
      nillable: false,
    });
    const priceFields = [
      required('Pricebook2Id', 'Pricebook2'),
      required('Product2Id', 'Product2'),
    ];
    const readPrices = (cache: RecordScopeCache, catalog?: ReadonlySet<string>) =>
      new ScopedSoqlBuilder().build({
        node: makeNode('PricebookEntry'),
        fields: priceFields,
        selectFields: ['Id'],
        edges: [pricesOfBook],
        cache,
        rootObjectApiName: 'Opportunity',
        rootRecordId: '006000000000001AAA',
        everyEdge: true,
        readObjects: READ,
        catalog,
      });

    /** The opportunity's price book, read because the opportunity names it, and the price its line uses. */
    function bookMetThroughALookup(): RecordScopeCache {
      const cache = new RecordScopeCache();
      cache.add('Pricebook2', ['01s000000000001AAA']);
      cache.addRead('Pricebook2', ['01s000000000001AAA']);
      cache.add('PricebookEntry', ['01u000000000001AAA']);
      return cache;
    }

    it('reads the prices of a book the run only met through a lookup by the ids rows name', () => {
      const result = readPrices(bookMetThroughALookup(), CATALOG);

      expect(result.scope).toBe('self-cached');
      expect(result.statements).toEqual([
        "SELECT Id FROM PricebookEntry WHERE Id IN ('01u000000000001AAA')",
      ]);
      expect(result.byIdCount).toBe(1);
    });

    it('reads the whole book as before when the caller names no catalog', () => {
      const result = readPrices(bookMetThroughALookup());

      expect(result.scope).toBe('self-and-parent-fk');
      expect(result.statements[1]).toContain("Pricebook2Id IN ('01s000000000001AAA')");
    });

    it('reads every price of a book the run reached from above', () => {
      const cache = new RecordScopeCache();
      cache.addRead('Pricebook2', ['01s000000000002AAA']);
      cache.addReached('Pricebook2', ['01s000000000002AAA']);

      const result = readPrices(cache, CATALOG);

      // The prices' products are read after them, so they hold nothing back.
      expect(result.statements).toEqual([
        'SELECT Id FROM PricebookEntry WHERE (Pricebook2Id IN (' +
          "'01s000000000002AAA')) AND (Pricebook2Id IN ('01s000000000002AAA'))",
      ]);
      expect(result.byIdCount).toBe(0);
    });

    it('holds a line to its catalog lookups only once the catalog is read', () => {
      // A quote line is read before the prices it names: they are read by
      // those names, and holding the line to the prices named so far left
      // out every line whose price no earlier line had named.
      const cache = new RecordScopeCache();
      cache.addRead('Quote', ['0Q0000000000001AAA']);
      cache.add('PricebookEntry', ['01u000000000001AAA']);
      cache.add('Product2', ['01t000000000001AAA']);
      const readLines = () =>
        new ScopedSoqlBuilder().build({
          node: makeNode('QuoteLineItem'),
          fields: [
            required('QuoteId', 'Quote'),
            required('PricebookEntryId', 'PricebookEntry'),
            required('Product2Id', 'Product2'),
          ],
          selectFields: ['Id'],
          edges: [
            {
              sourceObject: 'Quote',
              targetObject: 'QuoteLineItem',
              relationshipName: 'QuoteLineItems',
              type: 'lookup',
            },
          ],
          cache,
          rootObjectApiName: 'Opportunity',
          rootRecordId: '006000000000001AAA',
          everyEdge: true,
          readObjects: READ,
          catalog: CATALOG,
        });

      expect(readLines().statements).toEqual([
        'SELECT Id FROM QuoteLineItem WHERE (QuoteId IN (' +
          "'0Q0000000000001AAA')) AND (QuoteId IN ('0Q0000000000001AAA'))",
      ]);

      cache.addRead('PricebookEntry', ['01u000000000001AAA']);
      expect(readLines().statements[0]).toContain(
        "AND (PricebookEntryId IN ('01u000000000001AAA'))",
      );
      expect(readLines().statements[0]).not.toContain('Product2Id');
    });

    it('holds a price to the books the run took, not to a book a record named since', () => {
      // No book is read: the standard one is matched, and settled as all the
      // run has of the object. An opportunity read later names a custom book,
      // which the run never takes; held to it too, the product's price in it
      // was read, and refused at write for want of its book.
      const STANDARD_BOOK = '01s000000000001AAA';
      const PRODUCT = '01t000000000001AAA';
      const cache = new RecordScopeCache();
      cache.add('Pricebook2', [STANDARD_BOOK]);
      cache.addRead('Pricebook2', []);
      cache.addRead('Product2', [PRODUCT]);
      cache.addReached('Product2', [PRODUCT]);
      cache.add('Pricebook2', ['01s000000000002AAA']);

      const result = new ScopedSoqlBuilder().build({
        node: makeNode('PricebookEntry'),
        fields: priceFields,
        selectFields: ['Id'],
        edges: [
          {
            sourceObject: 'Product2',
            targetObject: 'PricebookEntry',
            relationshipName: 'PricebookEntries',
            type: 'lookup',
          },
        ],
        cache,
        rootObjectApiName: 'Product2',
        rootRecordId: PRODUCT,
        everyEdge: true,
        readObjects: READ,
        catalog: CATALOG,
      });

      expect(result.statements).toEqual([
        `SELECT Id FROM PricebookEntry WHERE (Product2Id IN ('${PRODUCT}')) ` +
          `AND (Pricebook2Id IN ('${STANDARD_BOOK}')) AND (Product2Id IN ('${PRODUCT}'))`,
      ]);
    });
  });
});

describe('the roots a query chose', () => {
  const ids = (count: number): string[] =>
    Array.from({ length: count }, (_, i) => `001XX${String(i).padStart(13, '0')}`);

  it('are read by their ids, reached from above, under the object’s own filter', () => {
    const roots = ids(3);
    const result = new ScopedSoqlBuilder().build({
      node: makeNode('Account'),
      fields: [],
      selectFields: ['Id', 'Name'],
      edges: [],
      cache: new RecordScopeCache(),
      rootObjectApiName: 'Account',
      rootRecordIds: new Set(roots),
      extraWhere: "Name != 'X'",
    });
    expect(result).toMatchObject({ scope: 'root', scoped: true, byIdCount: 0, scopeIdCount: 3 });
    expect(result.statements).toEqual([
      `SELECT Id, Name FROM Account WHERE Id IN (${roots.map((id) => `'${id}'`).join(', ')}) AND (Name != 'X')`,
    ]);
  });

  it('are laid over as many statements as fit a query URI, every root read once', () => {
    const roots = ids(1_200);
    const result = new ScopedSoqlBuilder().build({
      node: makeNode('Account'),
      fields: [],
      selectFields: ['Id', 'Name'],
      edges: [],
      cache: new RecordScopeCache(),
      rootObjectApiName: 'Account',
      rootRecordIds: new Set(roots),
    });
    expect(result.statements.length).toBeGreaterThanOrEqual(3);
    expect(result.byIdCount).toBe(0);
    for (const soql of result.statements) {
      expect(uriLength(soql)).toBeLessThanOrEqual(MAX_STATEMENT_URI_CHARS);
      expect(soql.match(/001XX\d{13}/g)?.length ?? 0).toBeLessThanOrEqual(500);
    }
    const read = result.statements.flatMap((soql) => soql.match(/001XX\d{13}/g) ?? []);
    expect(read).toHaveLength(1_200);
    expect(new Set(read)).toEqual(new Set(roots));
  });

  it('leave a clone of one record reading its root by its id alone, as it always did', () => {
    const result = new ScopedSoqlBuilder().build({
      node: makeNode('Case'),
      fields: [],
      selectFields: ['Id'],
      edges: [],
      cache: new RecordScopeCache(),
      rootObjectApiName: 'Case',
      rootRecordId: ROOT_ID,
    });
    expect(result.statements).toEqual([`SELECT Id FROM Case WHERE Id = '${ROOT_ID}'`]);
  });
});

describe('the rows under some records that no other lookup holds', () => {
  const ROLES: FakeRow[] = [
    { Id: '1', ContactId: '003A', OpportunityId: '006A', Role: 'Buyer' },
    { Id: '2', ContactId: '003B', OpportunityId: '006A', Role: 'Buyer' },
    { Id: '3', ContactId: '003B', OpportunityId: '006B', Role: 'User' },
    { Id: '4', ContactId: null, OpportunityId: '006B', Role: 'User' },
    { Id: '5', ContactId: '003B', OpportunityId: '006Z', Role: 'User' },
  ];
  const under = [{ field: 'OpportunityId', ids: new Set(['006A', '006B']) }];
  const beside = [{ field: 'ContactId', ids: new Set(['003A']) }];
  const counted = ({ parts }: ReturnType<typeof countsUnderAlone>, rows = ROLES): number => {
    const sum = (statements: string[]) =>
      statements.reduce(
        (n, soql) => n + selectRows({ OpportunityContactRole: rows }, soql).length,
        0,
      );
    return parts.reduce((n, { plus, minus }) => n + sum(plus) - sum(minus), 0);
  };

  it('are all of them less those the other lookup holds, a lookup left empty among them', () => {
    const counts = countsUnderAlone('OpportunityContactRole', under, beside);

    expect(counts.disjoint).toBe(true);
    expect(counted(counts)).toBe(3);
    expect(counted(countsUnderAlone('OpportunityContactRole', under, []))).toBe(4);
  });

  it('are counted within a filter', () => {
    const counts = countsUnderAlone('OpportunityContactRole', under, beside, "Role = 'User'");

    expect(counted(counts)).toBe(2);
  });

  it('are counted exactly however many ids there are, a row by one statement', () => {
    const ids = (prefix: string, n: number) =>
      Array.from({ length: n }, (_, i) => `${prefix}${i}`.padEnd(18, 'A'));
    const deals = ids('006', 3000);
    const contacts = ids('003', 3000);
    const rows: FakeRow[] = deals.map((OpportunityId, i) => ({
      Id: String(i),
      OpportunityId,
      ContactId: i % 3 === 0 ? contacts[i] : 'elsewhere',
    }));
    const counts = countsUnderAlone(
      'OpportunityContactRole',
      [{ field: 'OpportunityId', ids: new Set(deals) }],
      [{ field: 'ContactId', ids: new Set(contacts) }],
    );

    const [{ plus, minus }] = counts.parts;
    expect(plus.length).toBeGreaterThan(1);
    expect(minus.length).toBeGreaterThan(1);
    for (const soql of [...plus, ...minus]) {
      expect(uriLength(soql)).toBeLessThanOrEqual(MAX_STATEMENT_URI_CHARS);
    }
    expect(counts.disjoint).toBe(true);
    expect(counted(counts, rows)).toBe(2000);
  });

  it('are "at least" where a row may be counted under two lookups', () => {
    const ids = (prefix: string) =>
      new Set(Array.from({ length: 3000 }, (_, i) => `${prefix}${i}`.padEnd(18, 'A')));

    expect(
      countsUnderAlone(
        'AccountContactRelation',
        [
          { field: 'AccountId', ids: ids('001') },
          { field: 'ContactId', ids: ids('003') },
        ],
        [],
      ).disjoint,
    ).toBe(false);
  });
});

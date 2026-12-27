import { describe, it, expect } from 'vitest';
import { ForgeMetadataDiff } from './ForgeMetadataDiff.js';
import type { MetadataDiffDeps, DescribedField } from './ForgeMetadataDiff.js';
import type { DefinitionsReader } from '../../core/metadata/fieldDefinitions.js';

/**
 * The target's Tooling API, whose `FieldDefinition` lists `defined` of every
 * object, each statement it is sent kept in `asked`.
 */
function definedIn(defined: readonly string[]): DefinitionsReader & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    tooling: async (soql) => {
      asked.push(soql);
      const names = /QualifiedApiName IN \((.*)\)$/.exec(soql)?.[1] ?? '';
      return {
        done: true,
        records: names
          .split(', ')
          .map((quoted) => quoted.slice(1, -1))
          .filter((name) => defined.includes(name))
          .map((name) => ({ QualifiedApiName: name })),
      };
    },
  };
}

function makeDeps(schemas: Record<string, Record<string, DescribedField[]>>): MetadataDiffDeps {
  return {
    describeObject: async (orgId: string, objectApiName: string) => {
      const orgSchemas = schemas[orgId];
      const fields = orgSchemas?.[objectApiName] ?? [];
      return { fields };
    },
  };
}

describe('ForgeMetadataDiff', () => {
  describe('compare', () => {
    it('should return empty diffs for identical schemas', async () => {
      const fields: DescribedField[] = [
        { name: 'Name', type: 'string', createable: true },
        { name: 'Email', type: 'email', createable: true },
      ];
      const deps = makeDeps({
        source: { Account: fields },
        target: { Account: fields },
      });
      const diff = new ForgeMetadataDiff(deps);

      const result = await diff.compare('source', 'target', ['Account']);
      expect(result).toEqual([]);
    });

    // Run for real, the target's NOT_FOUND on one object of the graph failed
    // the whole comparison, and the Review tab showed nothing else.
    it('names an object the target lacks, and still compares the others', async () => {
      const notFound = Object.assign(new Error('The requested resource does not exist'), {
        name: 'NOT_FOUND',
        errorCode: 'NOT_FOUND',
      });
      const fields: DescribedField[] = [{ name: 'Name', type: 'string', createable: true }];
      const diff = new ForgeMetadataDiff({
        describeObject: async (orgId, objectApiName) => {
          if (orgId === 'target' && objectApiName === 'Invoice__c') throw notFound;
          if (orgId === 'target' && objectApiName === 'Account') return { fields: [] };
          return { fields };
        },
      });

      const result = await diff.compare('source', 'target', ['Invoice__c', 'Account'], {
        definitions: definedIn([]),
      });

      expect(result).toEqual([
        {
          objectApiName: 'Invoice__c',
          fieldApiName: '',
          issue: 'object_missing',
          severity: 'error',
          details:
            'Invoice__c does not exist in the target org, or the running user cannot see it: its records cannot be written there, and Execute skips it. Deploy it to the target, give that user access to it, or leave it out of the clone',
        },
        {
          objectApiName: 'Account',
          fieldApiName: 'Name',
          issue: 'missing',
          severity: 'error',
          // A standard field no deploy brings: the feature that gives it.
          details:
            'Field Name exists in source but not in target, which has no such field: the feature that gives it is off there, and Execute writes the rows without it. Turn that feature on in the target, map the field to one the target has, or leave it out',
        },
      ]);
    });

    it('names an object an org could not describe for another reason, and goes on', async () => {
      const diff = new ForgeMetadataDiff({
        describeObject: async (orgId, objectApiName) => {
          if (orgId === 'source' && objectApiName === 'Case') {
            throw Object.assign(new Error('Session expired or invalid'), {
              name: 'INVALID_SESSION_ID',
              errorCode: 'INVALID_SESSION_ID',
            });
          }
          return { fields: [{ name: 'Name', type: 'string', createable: true }] };
        },
      });

      const result = await diff.compare('source', 'target', ['Case', 'Account']);

      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        objectApiName: 'Case',
        fieldApiName: '',
        issue: 'unreadable',
        severity: 'warning',
        // Which org, and its own words, apart: the page says them in its language.
        unreadIn: 'source',
        orgError: 'INVALID_SESSION_ID: Session expired or invalid',
      });
      expect(result[0].details).toContain('the source org did not describe it');
      expect(result[0].details).toContain('Run discovery again once it answers');
    });

    it('should detect missing fields as error severity', async () => {
      const deps = makeDeps({
        source: {
          Account: [
            { name: 'Name', type: 'string', createable: true },
            { name: 'Custom__c', type: 'string', createable: true },
          ],
        },
        target: {
          Account: [{ name: 'Name', type: 'string', createable: true }],
        },
      });
      const diff = new ForgeMetadataDiff(deps);

      const result = await diff.compare('source', 'target', ['Account'], {
        definitions: definedIn(['Name']),
      });
      expect(result).toHaveLength(1);
      expect(result[0]).toEqual({
        objectApiName: 'Account',
        fieldApiName: 'Custom__c',
        issue: 'missing',
        severity: 'error',
        details:
          'Field Custom__c exists in source but not in target: Execute writes the rows without it. Deploy the field to the target, map it to a field the target has, or leave it out',
      });
    });

    it('should detect type mismatches as warning severity', async () => {
      const deps = makeDeps({
        source: {
          Contact: [{ name: 'Amount', type: 'currency', createable: true }],
        },
        target: {
          Contact: [{ name: 'Amount', type: 'number', createable: true }],
        },
      });
      const diff = new ForgeMetadataDiff(deps);

      const result = await diff.compare('source', 'target', ['Contact']);
      expect(result).toHaveLength(1);
      expect(result[0].issue).toBe('type_mismatch');
      expect(result[0].severity).toBe('warning');
      expect(result[0].details).toContain('source=currency');
      expect(result[0].details).toContain('target=number');
      // Both types apart, for the page to say them in its language.
      expect(result[0]).toMatchObject({ sourceType: 'currency', targetType: 'number' });
      expect(result[0].details).toContain('map the field to one of the same type, or leave it out');
    });

    it('names once an object the target user may not create, in place of a warning per field', async () => {
      // One English warning per field, and nothing said Execute would skip
      // the object, after its parents were written.
      const fields: DescribedField[] = [
        { name: 'Subject', type: 'string', createable: true },
        { name: 'Status', type: 'picklist', createable: true },
      ];
      const diff = new ForgeMetadataDiff({
        describeObject: async (orgId) =>
          orgId === 'target'
            ? { createable: false, fields: fields.map((f) => ({ ...f, createable: false })) }
            : { createable: true, fields },
      });

      expect(await diff.compare('source', 'target', ['Case'])).toEqual([
        {
          objectApiName: 'Case',
          fieldApiName: '',
          issue: 'object_not_createable',
          severity: 'error',
          details:
            'Case is in the target org, but the user the clone writes as may not create its ' +
            'records there: Execute skips it',
        },
      ]);
    });

    it('says who may create each object the target user may not, asking the target once for all of them', async () => {
      // The Metadata tab said of a report, which no user creates, "give that
      // user Create on it", as of every object the user could not create.
      const asked: Array<readonly string[]> = [];
      const diff = new ForgeMetadataDiff({
        describeObject: async (orgId, objectApiName) =>
          orgId === 'target' && objectApiName !== 'Account'
            ? { createable: false, fields: [] }
            : { createable: true, fields: [] },
        whyNotCreatable: async (_orgId, names) => {
          asked.push(names);
          return new Map([
            ['Report', 'setup' as const],
            ['FlowRecord', 'platform' as const],
            ['Invoice', 'feature' as const],
            ['OpportunityLineItem', 'parent' as const],
            ['Thing__c', 'user' as const],
          ]);
        },
      });

      const result = await diff.compare('source', 'target', [
        'Account',
        'Report',
        'FlowRecord',
        'Invoice',
        'OpportunityLineItem',
        'Thing__c',
      ]);

      expect(asked).toEqual([
        ['Report', 'FlowRecord', 'Invoice', 'OpportunityLineItem', 'Thing__c'],
      ]);
      expect(
        result.map(({ objectApiName, issue, severity, notCreatableBy }) => ({
          objectApiName,
          issue,
          severity,
          notCreatableBy,
        })),
      ).toEqual([
        {
          objectApiName: 'Report',
          issue: 'object_not_createable',
          severity: 'info',
          notCreatableBy: 'setup',
        },
        {
          objectApiName: 'FlowRecord',
          issue: 'object_not_createable',
          severity: 'info',
          notCreatableBy: 'platform',
        },
        {
          objectApiName: 'Invoice',
          issue: 'object_not_createable',
          severity: 'error',
          notCreatableBy: 'feature',
        },
        {
          objectApiName: 'OpportunityLineItem',
          issue: 'object_not_createable',
          severity: 'error',
          notCreatableBy: 'parent',
        },
        {
          objectApiName: 'Thing__c',
          issue: 'object_not_createable',
          severity: 'error',
          notCreatableBy: 'user',
        },
      ]);
      expect(result[0].details).toBe(
        'Report is in the target org, but no user can create its records there, not even one ' +
          'with Modify All Data: Execute skips it',
      );
      for (const entry of result.slice(0, 4)) {
        expect(entry.details, entry.objectApiName).not.toContain('give that user Create');
      }
    });

    it('tells the caller the requests its read of who may create sent, and asks nothing once stopped', async () => {
      // Review counts what its comparison sends beside the describes: the
      // target's EntityDefinition was asked and left out of the count.
      const sentEach: number[] = [];
      let asked = 0;
      const diff = new ForgeMetadataDiff({
        describeObject: async (orgId) =>
          orgId === 'target' ? { createable: false, fields: [] } : { createable: true, fields: [] },
        whyNotCreatable: async (_orgId, names, sent) => {
          asked++;
          sent?.(1);
          return new Map(names.map((name) => [name, 'setup' as const]));
        },
      });

      const [said] = await diff.compare('source', 'target', ['Report'], {
        sent: (requests) => sentEach.push(requests),
      });
      const stop = new AbortController();
      stop.abort();
      const [unsaid] = await diff.compare('source', 'target', ['Report'], {
        sent: (requests) => sentEach.push(requests),
        signal: stop.signal,
      });

      expect(said).toMatchObject({ notCreatableBy: 'setup' });
      expect(sentEach).toEqual([1]);
      expect(asked).toBe(1);
      // Stopped, the comparison's answer goes to nobody: who may create is not asked.
      expect(unsaid).toMatchObject({ issue: 'object_not_createable', severity: 'error' });
      expect(unsaid).not.toHaveProperty('notCreatableBy');
    });

    it('says an object the target user may not create as before when the target does not say who may', async () => {
      const diff = new ForgeMetadataDiff({
        describeObject: async (orgId) =>
          orgId === 'target' ? { createable: false, fields: [] } : { createable: true, fields: [] },
        whyNotCreatable: async () => {
          throw new Error('INSUFFICIENT_ACCESS: View Setup');
        },
      });

      const [entry] = await diff.compare('source', 'target', ['Report']);

      expect(entry).toMatchObject({ issue: 'object_not_createable', severity: 'error' });
      expect(entry).not.toHaveProperty('notCreatableBy');
    });

    it('should detect permission denied as warning severity', async () => {
      const deps = makeDeps({
        source: {
          Lead: [{ name: 'Status', type: 'picklist', createable: true }],
        },
        target: {
          Lead: [{ name: 'Status', type: 'picklist', createable: false }],
        },
      });
      const diff = new ForgeMetadataDiff(deps);

      const result = await diff.compare('source', 'target', ['Lead']);
      expect(result).toHaveLength(1);
      expect(result[0].issue).toBe('permission_denied');
      expect(result[0].severity).toBe('warning');
      expect(result[0].details).toContain('createable in source but not in target');
      // What Execute does with it, and what lifts it: said nothing, the value
      // was left out of every row without a word.
      expect(result[0].details).toContain('Execute writes the rows without it');
      expect(result[0].details).toContain('Edit access to it in the target');
    });

    it('should not flag permission when source is not createable', async () => {
      const deps = makeDeps({
        source: {
          Lead: [{ name: 'Id', type: 'id', createable: false }],
        },
        target: {
          Lead: [{ name: 'Id', type: 'id', createable: false }],
        },
      });
      const diff = new ForgeMetadataDiff(deps);

      const result = await diff.compare('source', 'target', ['Lead']);
      expect(result).toEqual([]);
    });

    it('should process multiple objects', async () => {
      const deps = makeDeps({
        source: {
          Account: [{ name: 'Custom__c', type: 'string', createable: true }],
          Contact: [{ name: 'Title', type: 'string', createable: true }],
        },
        target: {
          Account: [],
          Contact: [{ name: 'Title', type: 'number', createable: true }],
        },
      });
      const diff = new ForgeMetadataDiff(deps);

      const result = await diff.compare('source', 'target', ['Account', 'Contact'], {
        definitions: definedIn([]),
      });
      expect(result).toHaveLength(2);

      const accountDiff = result.find((d) => d.objectApiName === 'Account');
      expect(accountDiff?.issue).toBe('missing');

      const contactDiff = result.find((d) => d.objectApiName === 'Contact');
      expect(contactDiff?.issue).toBe('type_mismatch');
    });

    it('should handle empty object list', async () => {
      const deps = makeDeps({});
      const diff = new ForgeMetadataDiff(deps);

      const result = await diff.compare('source', 'target', []);
      expect(result).toEqual([]);
    });

    it('should detect both type mismatch and permission denied on the same field', async () => {
      const deps = makeDeps({
        source: {
          Account: [{ name: 'Status', type: 'picklist', createable: true }],
        },
        target: {
          Account: [{ name: 'Status', type: 'string', createable: false }],
        },
      });
      const diff = new ForgeMetadataDiff(deps);

      const result = await diff.compare('source', 'target', ['Account']);
      expect(result).toHaveLength(2);
      expect(result.map((d) => d.issue)).toContain('type_mismatch');
      expect(result.map((d) => d.issue)).toContain('permission_denied');
    });
  });

  describe('a field the target’s describe leaves out', () => {
    /** An account whose source has `fields`, every one createable, and whose target describes `shown`. */
    function accountOf(fields: readonly string[], shown: readonly string[]): MetadataDiffDeps {
      const of = (names: readonly string[]): DescribedField[] =>
        names.map((name) => ({ name, type: 'string', createable: true }));
      return makeDeps({ source: { Account: of(fields) }, target: { Account: of(shown) } });
    }

    // Metadata pushed to a scratch org without the permission set that grants
    // it: the field is deployed and the user does not see it. The tab said
    // "Deploy the field" to a field already there.
    it('says a field FieldDefinition lists hidden by field-level security, with Edit to give and no deploy', async () => {
      const diff = new ForgeMetadataDiff(accountOf(['Name', 'Region__c'], ['Name']));

      const [entry] = await diff.compare('source', 'target', ['Account'], {
        definitions: definedIn(['Name', 'Region__c']),
      });

      expect(entry).toEqual({
        objectApiName: 'Account',
        fieldApiName: 'Region__c',
        issue: 'hidden',
        severity: 'warning',
        details:
          'Field Region__c is in the target, but field-level security hides it from the user the clone writes as: Execute writes the rows without it. Give that user Edit on it in the target, or leave it out',
      });
      expect(entry.details).not.toContain('Deploy');
    });

    it('says Deploy of a custom field FieldDefinition does not list, and a feature of a standard one', async () => {
      const diff = new ForgeMetadataDiff(
        accountOf(['Name', 'Legacy__c', 'CurrencyIsoCode'], ['Name']),
      );

      const result = await diff.compare('source', 'target', ['Account'], {
        definitions: definedIn(['Name']),
      });

      expect(
        result.map(({ fieldApiName, issue, severity }) => [fieldApiName, issue, severity]),
      ).toEqual([
        ['Legacy__c', 'missing', 'error'],
        ['CurrencyIsoCode', 'missing', 'error'],
      ]);
      expect(result[0].details).toContain('Deploy the field to the target');
      expect(result[1].details).toContain('the feature that gives it is off there');
      expect(result[1].details).not.toContain('Deploy');
    });

    it('asks the target’s FieldDefinition once for the object, of the fields its describe leaves out', async () => {
      const definitions = definedIn(['Region__c']);
      const diff = new ForgeMetadataDiff(accountOf(['Name', 'Region__c', 'Legacy__c'], ['Name']));

      await diff.compare('source', 'target', ['Account'], { definitions });

      expect(definitions.asked).toEqual([
        "SELECT QualifiedApiName FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = 'Account' AND QualifiedApiName IN ('Region__c', 'Legacy__c')",
      ]);
    });

    it('says a field unclassified, with the org’s words, when the target refuses the read of FieldDefinition', async () => {
      const diff = new ForgeMetadataDiff(accountOf(['Name', 'Region__c'], ['Name']));

      const [entry] = await diff.compare('source', 'target', ['Account'], {
        definitions: {
          tooling: async () => {
            throw Object.assign(new Error('No such column on entity FieldDefinition'), {
              errorCode: 'INVALID_TYPE',
            });
          },
        },
      });

      expect(entry).toMatchObject({
        fieldApiName: 'Region__c',
        issue: 'unclassified',
        severity: 'warning',
        orgError: 'INVALID_TYPE: No such column on entity FieldDefinition',
      });
      expect(entry.details).toContain('hidden there by field-level security or missing');
      expect(entry.details).not.toContain('Deploy');
      expect(entry).not.toHaveProperty('orgErrorCode');
    });

    it('gives the code and the number of a reason of SandForge beside its English, for the page to say it', async () => {
      const diff = new ForgeMetadataDiff(accountOf(['Name', 'Region__c'], ['Name']));

      const [entry] = await diff.compare('source', 'target', ['Account'], {
        definitions: {
          tooling: () => Promise.reject(new Error('asked alone')),
          readAll: async (statements) => {
            for (const statement of statements) {
              statement.refused('not read within 40 s', { code: 'NOT_READ_WITHIN', limit: 40 });
            }
            return 0;
          },
        },
      });

      expect(entry).toMatchObject({
        fieldApiName: 'Region__c',
        issue: 'unclassified',
        orgError: 'not read within 40 s',
        orgErrorCode: 'NOT_READ_WITHIN',
        orgErrorLimit: 40,
      });
      expect(entry.details).toContain('(not read within 40 s)');
    });

    it('gives each field of an object past two hundred names the reason of its own statement, by its code', async () => {
      // Past the most requests for one statement and out of time for the
      // other: the two were said of every field, in English in every language.
      const many = Array.from({ length: 201 }, (_, n) => `F${String(n).padStart(3, '0')}__c`);
      const diff = new ForgeMetadataDiff(accountOf(['Name', ...many], ['Name']));

      const entries = await diff.compare('source', 'target', ['Account'], {
        definitions: {
          tooling: () => Promise.reject(new Error('asked alone')),
          readAll: async (statements) => {
            const [first, last] = statements;
            first?.refused('not read: past the 40 requests', { code: 'PAST_THE_MOST', limit: 40 });
            last?.refused('not read within 40 s', { code: 'NOT_READ_WITHIN', limit: 40 });
            return 0;
          },
        },
      });

      const codeOf = (field: string) =>
        entries.find(({ fieldApiName }) => fieldApiName === field)?.orgErrorCode;
      expect(entries).toHaveLength(201);
      expect(codeOf('F000__c')).toBe('PAST_THE_MOST');
      expect(codeOf('F200__c')).toBe('NOT_READ_WITHIN');
      expect(entries.every(({ orgError }) => orgError?.includes(';') === false)).toBe(true);
    });

    it('says a field unclassified when nothing can read the target’s FieldDefinition', async () => {
      const diff = new ForgeMetadataDiff(accountOf(['Name', 'Region__c'], ['Name']));

      const [entry] = await diff.compare('source', 'target', ['Account']);

      expect(entry).toMatchObject({ fieldApiName: 'Region__c', issue: 'unclassified' });
      expect(entry).not.toHaveProperty('orgError');
    });

    it('says a part of an address the target shows unclassified, FieldDefinition listing the address', async () => {
      // Field-level security hides an address whole: a state code missing
      // beside a street the target shows is not hidden with it.
      const diff = new ForgeMetadataDiff(
        accountOf(
          ['BillingStreet', 'BillingCity', 'BillingStateCode'],
          ['BillingStreet', 'BillingCity'],
        ),
      );

      const result = await diff.compare('source', 'target', ['Account'], {
        definitions: definedIn(['BillingAddress']),
      });

      expect(result.map(({ fieldApiName, issue }) => [fieldApiName, issue])).toEqual([
        ['BillingStateCode', 'unclassified'],
      ]);
    });

    it('names no field the source does not let the clone write: the target leaves it out of no row', async () => {
      // A formula, a roll-up or a field the source user reads only: the run
      // writes the fields both orgs let it write, and asked to deploy or grant
      // Edit on one of them, the user would change nothing it copies.
      const definitions = definedIn([]);
      const diff = new ForgeMetadataDiff(
        makeDeps({
          source: {
            Account: [
              { name: 'Name', type: 'string', createable: true },
              { name: 'Total__c', type: 'currency', createable: false },
            ],
          },
          target: { Account: [{ name: 'Name', type: 'string', createable: true }] },
        }),
      );

      expect(await diff.compare('source', 'target', ['Account'], { definitions })).toEqual([]);
      expect(definitions.asked).toEqual([]);
    });

    it('keeps each field’s entries in the order of the source’s fields', async () => {
      const diff = new ForgeMetadataDiff(
        makeDeps({
          source: {
            Account: [
              { name: 'Region__c', type: 'string', createable: true },
              { name: 'Rating', type: 'picklist', createable: true },
              { name: 'Legacy__c', type: 'string', createable: true },
            ],
          },
          target: { Account: [{ name: 'Rating', type: 'string', createable: true }] },
        }),
      );

      const result = await diff.compare('source', 'target', ['Account'], {
        definitions: definedIn(['Region__c']),
      });

      expect(result.map(({ fieldApiName, issue }) => [fieldApiName, issue])).toEqual([
        ['Region__c', 'hidden'],
        ['Rating', 'type_mismatch'],
        ['Legacy__c', 'missing'],
      ]);
    });
  });
});

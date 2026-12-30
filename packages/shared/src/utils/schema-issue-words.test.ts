import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import { scenarioPackSchema } from '../schemas/scenario.schema.js';
import { seedConfigSchema, seedKeyedRowsIssues } from '../schemas/seed-config.schema.js';
import { seedTemplateKeyIssues, syncConfigKeyIssues } from '../schemas/unread-keys.js';
import { syncMatchKeyRefusal } from './sync-match-key.js';
import { schemaIssueOf, schemaIssueWords } from './schema-issue-words.js';

/** The keys a message is said by, or the message when it is not known. */
const keysOf = (message: string): string[] =>
  schemaIssueWords(message)?.map(({ key }) => key) ?? [message];

/** What the schema answers of a value, its first message. */
const refusal = (schema: z.ZodType, value: unknown): string =>
  schema.safeParse(value).error?.issues[0]?.message ?? 'accepted';

describe('schemaIssueWords', () => {
  it.each<[string, z.ZodType, unknown, string]>([
    ['a key missing', z.object({ a: z.string() }), {}, 'missing'],
    ['a list where a text goes', z.string(), [], 'wrongType'],
    ['a whole number', z.int(), 'x', 'wrongType'],
    ['a value of its own', z.literal(1), 2, 'only'],
    ['a value of a list', z.enum(['High', 'Low']), 'None', 'oneOf'],
    ['an empty text', z.string().min(1), '', 'empty'],
    ['a short text', z.string().min(2), 'a', 'tooShort'],
    ['a long text', z.string().max(2000), 'a'.repeat(2001), 'tooLong'],
    ['an empty list', z.array(z.string()).min(1), [], 'noItem'],
    ['a short list', z.array(z.string()).min(3), [], 'tooFew'],
    ['a long list', z.array(z.string()).max(1), ['a', 'b'], 'tooMany'],
    ['a low figure', z.number().min(1), 0, 'tooLow'],
    ['a figure not above', z.number().positive(), 0, 'notAbove'],
    ['a high figure', z.number().max(1), 2, 'tooHigh'],
    ['a key unknown', z.strictObject({}), { a: 1 }, 'unknownKeys'],
    ['keys unknown', z.strictObject({}), { a: 1, b: 2 }, 'unknownKeys'],
    ['a date', z.iso.datetime(), 'yesterday', 'instant'],
    ['a key of a map', z.record(z.string().max(1), z.string()), { ab: '' }, 'badKey'],
    ['a choice of shapes', z.union([z.string(), z.number()]), null, 'unexpected'],
  ])('knows what a schema says of %s', (_what, schema, value, key) => {
    expect(keysOf(refusal(schema, value))).toEqual([`schemaIssues.${key}`]);
  });

  it('tells the bound, the values and the types apart from the sentence', () => {
    expect(schemaIssueWords(refusal(z.string().max(2000), 'a'.repeat(2001)))).toEqual([
      { key: 'schemaIssues.tooLong', params: { limit: '2000' } },
    ]);
    expect(schemaIssueWords(refusal(z.enum(['High', 'Low']), 'None'))?.[0]?.params).toEqual({
      values: '"High"|"Low"',
    });
    expect(schemaIssueWords(refusal(z.array(z.string()), 'x'))?.[0]?.params).toEqual({
      expected: [{ key: 'schemaIssues.type.list', params: {} }],
      received: [{ key: 'schemaIssues.type.text', params: {} }],
    });
  });

  it('knows each refusal of the fields a Sync object is matched on', () => {
    const object = {
      objectApiName: 'Account',
      operation: 'upsert' as const,
      fieldMappings: [],
      addOnFields: [],
    };
    const given = (more: object, direction?: 'bidirectional') =>
      keysOf(syncMatchKeyRefusal({ ...object, matchKey: ['Name'], ...more }, direction) ?? 'held');
    expect(given({ operation: 'insert' })).toEqual(['schemaIssues.keyOperation']);
    expect(given({ externalIdField: 'Key__c' })).toEqual(['schemaIssues.keyBoth']);
    expect(given({ matchKey: ['A', 'B', 'C', 'D', 'E', 'F'] })).toEqual([
      'schemaIssues.keyTooMany',
    ]);
    expect(given({ matchKey: ['Bad Name'] })).toEqual(['schemaIssues.keyNoField']);
    expect(given({ matchKey: ['Name', 'name'] })).toEqual(['schemaIssues.keyTwice']);
    expect(given({ matchKey: ['Id'] })).toEqual(['schemaIssues.keyId']);
    expect(given({}, 'bidirectional')).toEqual(['schemaIssues.keyBothWays']);
    expect(given({ addOnFields: [{ fieldApiName: 'Name', value: 'x' }] })).toEqual([
      'schemaIssues.keyOwnValue',
    ]);
  });

  it('knows what a template’s rows break', () => {
    const relation = {
      childObject: 'Contact',
      parentObject: 'Account',
      parents: { kind: 'generated' },
      distribution: { mode: 'byKey' },
    };
    const accounts = { objectApiName: 'Account', recordCount: 1, rows: [{ key: 'a' }] };
    const contacts = (rows: Array<{ key: string; parentKey?: string }>, recordCount = 1) => ({
      objectApiName: 'Contact',
      recordCount,
      rows,
    });
    const found = (template: Parameters<typeof seedKeyedRowsIssues>[0]) =>
      seedKeyedRowsIssues(template).flatMap(({ message }) => keysOf(message));

    expect(found({ objects: [{ ...accounts, recordCount: 4 }] })).toEqual([
      'schemaIssues.rowCount',
    ]);
    expect(found({ objects: [contacts([{ key: 'c', parentKey: 'a' }])] })).toEqual([
      'schemaIssues.parentKeyUnplaced',
    ]);
    expect(found({ objects: [accounts, contacts([{ key: 'c' }])], relations: [relation] })).toEqual(
      ['schemaIssues.parentKeyMissing'],
    );
    expect(
      found({
        objects: [accounts, contacts([{ key: 'c', parentKey: 'z' }])],
        relations: [relation],
      }),
    ).toEqual(['schemaIssues.parentKeyUnknown']);
    expect(
      found({
        objects: [contacts([{ key: 'c', parentKey: 'a' }])],
        relations: [{ ...relation, parents: { kind: 'existing' } }],
      }),
    ).toEqual(['schemaIssues.byKeyExisting']);
    expect(
      found({
        objects: [
          { objectApiName: 'Account', recordCount: 1 },
          { objectApiName: 'Contact', recordCount: 1 },
        ],
        relations: [relation],
      }),
    ).toEqual(['schemaIssues.byKeyNoParents', 'schemaIssues.byKeyNoChildren']);
    expect(
      found({
        objects: [accounts, accounts, contacts([{ key: 'c', parentKey: 'a' }])],
        relations: [relation],
      }),
    ).toEqual(['schemaIssues.keyInTwoEntries']);
  });

  it('knows a scenario pack’s and a template’s own rules', () => {
    const pack = scenarioPackSchema.safeParse({
      version: 1,
      id: 'Not A Key',
      language: 'french',
      topics: [],
    });
    const words = pack.error?.issues.map(({ message }) => keysOf(message)) ?? [];
    expect(words).toContainEqual(['schemaIssues.packKey']);
    expect(words).toContainEqual(['schemaIssues.packLanguage']);
    expect(words.flat().filter((key) => !key.startsWith('schemaIssues.'))).toEqual([]);
    const template = seedConfigSchema.safeParse({ name: '', strategy: 'faker', objects: [{}] });
    const said = template.error?.issues.flatMap(({ message }) => keysOf(message)) ?? [];
    expect(said.length).toBeGreaterThan(3);
    expect(said.filter((key) => !key.startsWith('schemaIssues.'))).toEqual([]);
  });

  it('knows a key of a file no run reads, and the one to write in its place', () => {
    const template = (fieldRules: object[]): object => ({
      name: 'Accounts',
      objects: [{ objectApiName: 'Account', recordCount: 1, fieldRules }],
    });
    const rule = (ruleType: string, config: object): object => ({
      fieldApiName: 'Name',
      ruleType,
      config,
    });
    const said = (issues: ReadonlyArray<{ message: string }>): unknown[] =>
      issues.map(({ message }) => schemaIssueWords(message) ?? message);
    expect(said(seedTemplateKeyIssues(template([rule('static', { value: 'Acme' })])))).toEqual([
      [
        {
          key: 'schemaIssues.unreadKeyOf',
          params: { subject: 'Account.Name', quoted: 'value', takes: 'staticValue, maxLength' },
        },
        { key: 'schemaIssues.keyMeant', params: { meant: 'staticValue' } },
      ],
    ]);
    expect(
      said(seedTemplateKeyIssues(template([rule('static', { picklistValues: ['Hot'] })]))),
    ).toContainEqual([
      {
        key: 'schemaIssues.staticRuleOf',
        params: { subject: 'Account.Name', quoted: 'picklistValues', rule: 'picklist_random' },
      },
    ]);
    const [whole, object] = said(
      syncConfigKeyIssues({
        colour: 'blue',
        objects: [{ objectApiName: 'Account', externalId: 'Ext__c' }],
      }),
    );
    expect([whole, object]).toEqual([
      [
        expect.objectContaining({ key: 'schemaIssues.unreadKey' }),
        { key: 'schemaIssues.keyAsNote', params: {} },
      ],
      [
        expect.objectContaining({ key: 'schemaIssues.unreadKeyOf' }),
        { key: 'schemaIssues.keyMeant', params: { meant: 'externalIdField' } },
      ],
    ]);
  });

  it('gives nothing of a rule it does not know', () => {
    expect(schemaIssueWords('Not a digest: sha256: and 64 hex digits')).toBeUndefined();
  });
});

describe('schemaIssueOf', () => {
  it('sets where an issue is apart from what it says', () => {
    expect(schemaIssueOf('objects.0.objectApiName: Invalid Salesforce API name')).toEqual({
      path: 'objects.0.objectApiName',
      message: 'Invalid Salesforce API name',
    });
    expect(schemaIssueOf('pack.topics[2].article.facts[0]: the fact "a: b" does not fit')).toEqual({
      path: 'pack.topics[2].article.facts[0]',
      message: 'the fact "a: b" does not fit',
    });
    expect(schemaIssueOf('the file: Invalid input').path).toBe('');
    expect(schemaIssueOf('(root): Invalid input').path).toBe('');
    expect(schemaIssueOf('The file is not JSON')).toEqual({
      path: '',
      message: 'The file is not JSON',
    });
  });
});

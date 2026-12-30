import { describe, expect, it } from 'vitest';

import { savedTemplateRuleSchema } from '../constants/saved-anonymization-templates.js';
import { PREBUILT_SEED_TEMPLATES } from '../constants/seed-templates.js';
import { syncConfigSchema } from './sync-config.schema.js';
import {
  forgeTemplateKeyIssues,
  heldKeyIssues,
  maskingRuleKeyIssues,
  seedTemplateKeyIssues,
  syncConfigKeyIssues,
} from './unread-keys.js';

/** A template of one object and one rule, as a person writes one. */
const seedFile = (rule: Record<string, unknown>): Record<string, unknown> => ({
  name: 'Three contacts',
  strategy: 'faker',
  objects: [
    {
      objectApiName: 'Contact',
      recordCount: 3,
      fieldRules: [rule],
      excludedFields: [],
      insertOrder: 0,
    },
  ],
});

const rule = (ruleType: string, config: Record<string, unknown>): Record<string, unknown> => ({
  fieldApiName: 'LastName',
  ruleType,
  config,
});

describe('the keys of a seed template no run reads', () => {
  it('names the object, the field, the key and the one that was meant', () => {
    expect(seedTemplateKeyIssues(seedFile(rule('static', { value: 'Martin' })))).toEqual([
      {
        path: ['objects', 0, 'fieldRules', 0, 'config', 'value'],
        message:
          'Contact.LastName: "value" is not a key of a static rule’s config, which takes ' +
          'staticValue, maxLength. Write staticValue in its place.',
        meant: 'staticValue',
      },
    ]);
  });

  it.each([
    ['static', 'text', 'staticValue'],
    ['random', 'min', 'minValue'],
    ['random', 'MaxValue', 'maxValue'],
    ['sequence', 'start', 'sequenceStart'],
    ['sequence', 'sequencePrefx', 'sequencePrefix'],
    ['formula', 'expression', 'formula'],
    ['reference', 'object', 'referenceObject'],
    ['picklist_random', 'values', 'picklistValues'],
    ['ai_generate', 'prompt', 'aiPrompt'],
    ['faker', 'method', 'fakerMethod'],
    ['regex', 'pattern', 'regexPattern'],
    ['from_csv', 'column', 'csvColumn'],
    ['static', 'maxlength', 'maxLength'],
  ])('a %s rule: %s is read as %s written otherwise', (ruleType, key, meant) => {
    const [issue, ...more] = seedTemplateKeyIssues(seedFile(rule(ruleType, { [key]: 1 })));
    expect(more).toEqual([]);
    expect(issue.message).toContain(`"${key}" is not a key of a ${ruleType} rule’s config`);
    expect(issue.message).toContain(`Write ${meant} in its place`);
  });

  it('says what to do with a key that resembles none', () => {
    const file = seedFile(rule('random', { minValue: 1, maxValue: 9, colour: 'red' }));
    expect(seedTemplateKeyIssues(file).map(({ message }) => message)).toEqual([
      'Contact.LastName: "colour" is not a key of a random rule’s config, which takes minValue, ' +
        'maxValue, maxLength. Take it out, or start it with _ to keep it as a note.',
    ]);
  });

  it('sends a setting written beside the config inside it', () => {
    const file = seedFile({ ...rule('static', {}), staticValue: 'Martin' });
    expect(seedTemplateKeyIssues(file).map(({ message }) => message)).toEqual([
      'Contact.LastName: "staticValue" is not a key of a field rule, which takes fieldApiName, ' +
        'fieldType, ruleType, config. Write it inside config.',
    ]);
  });

  it('refuses a static rule with no value and the setting of another rule', () => {
    const file = seedFile(rule('static', { fakerMethod: 'lastName' }));
    expect(seedTemplateKeyIssues(file)).toEqual([
      {
        path: ['objects', 0, 'fieldRules', 0, 'config', 'fakerMethod'],
        message:
          'Contact.LastName: a static rule writes its staticValue, and this one gives ' +
          '"fakerMethod", which a faker rule reads: the field would stay empty. Give ' +
          'staticValue, or write "faker" as its ruleType.',
      },
    ]);
  });

  it('takes a field left blank on purpose, as the Seed page writes one', () => {
    expect(seedTemplateKeyIssues(seedFile(rule('static', {})))).toEqual([]);
    expect(seedTemplateKeyIssues(seedFile(rule('static', { staticValue: '' })))).toEqual([]);
    expect(seedTemplateKeyIssues(seedFile(rule('static', { maxLength: 80 })))).toEqual([]);
  });

  it('takes what an earlier version saved, and a note', () => {
    const saved = {
      ...seedFile(rule('reference', { referenceObject: 'Account', referenceField: 'Id' })),
      id: 'tpl-1',
      version: 3,
      createdAt: '2026-01-05T09:00:00.000Z',
      updatedAt: '2026-01-05T09:00:00.000Z',
      _note: 'for the demo',
      $schema: 'https://example.test/seed.json',
      '//': 'three contacts',
    };
    expect(seedTemplateKeyIssues(saved)).toEqual([]);
  });

  it('names a key misspelt anywhere else in the file', () => {
    const file = {
      ...seedFile(rule('static', { staticValue: 'Martin' })),
      relation: [],
      relations: [
        {
          childObject: 'Contact',
          lookupField: 'AccountId',
          parentObject: 'Account',
          parents: { kind: 'existing', limit: 5, filter: "Name = 'x'" },
          distribution: { mode: 'perParent', count: 2, ratio: 3 },
        },
      ],
    };
    expect(
      seedTemplateKeyIssues(file).map(({ path, message }) => [path.join('.'), message]),
    ).toEqual([
      [
        'relation',
        '"relation" is not a key of a seed template, which takes name, description, strategy, ' +
          'objects, relations, aiPersona, keepContactPoints, tags. Write relations in its place.',
      ],
      [
        'relations.0.parents.filter',
        'Contact: "filter" is not a key of a relation’s parents, which takes kind, where, ' +
          'limit. Take it out, or start it with _ to keep it as a note.',
      ],
      [
        'relations.0.distribution.ratio',
        'Contact: "ratio" is not a key of a relation’s distribution, which takes mode, count. ' +
          'Take it out, or start it with _ to keep it as a note.',
      ],
    ]);
  });

  it('takes every template SandForge ships', () => {
    expect(PREBUILT_SEED_TEMPLATES.length).toBeGreaterThan(0);
    for (const template of PREBUILT_SEED_TEMPLATES) {
      expect(seedTemplateKeyIssues(template)).toEqual([]);
    }
  });

  it('leaves what is no template to its schema', () => {
    for (const file of [null, 3, [], { objects: 'none' }, { objects: [null, { fieldRules: 1 }] }]) {
      expect(seedTemplateKeyIssues(file)).toEqual([]);
    }
  });
});

describe('the keys of a Sync configuration no run reads', () => {
  const config = (object: Record<string, unknown>): Record<string, unknown> => ({
    id: 'c-1',
    name: 'Accounts',
    sourceOrgId: 'a',
    targetOrgId: 'b',
    direction: 'source_to_target',
    mode: 'full',
    conflictStrategy: 'source_wins',
    createdAt: '2026-01-05T09:00:00.000Z',
    updatedAt: '2026-01-05T09:00:00.000Z',
    objects: [
      {
        objectApiName: 'Account',
        operation: 'upsert',
        fieldMappings: [],
        transformRules: [],
        excludedFields: [],
        ...object,
      },
    ],
  });

  it('names a filter written under another name, and a setting of a transform rule', () => {
    const file = config({
      filter: "Name = 'x'",
      externalId: 'Ref__c',
      fieldMappings: [
        {
          sourceField: 'Name',
          targetField: 'Name',
          type: 'transform',
          transformRules: [{ type: 'truncate', config: { max: 10 } }],
        },
      ],
    });
    expect(
      syncConfigKeyIssues(file).map(({ path, message }) => [
        path.join('.'),
        message.split(', which')[0],
      ]),
    ).toEqual([
      ['objects.0.filter', 'Account: "filter" is not a key of an object of a Sync configuration'],
      [
        'objects.0.externalId',
        'Account: "externalId" is not a key of an object of a Sync configuration',
      ],
      [
        'objects.0.fieldMappings.0.transformRules.0.config.max',
        'Account.Name: "max" is not a key of a transform rule’s config',
      ],
    ]);
    expect(syncConfigKeyIssues(file)[1].message).toContain('Write externalIdField in its place');
  });

  it('takes a configuration as it is saved, those refused with their own reason included', () => {
    expect(syncConfigKeyIssues(config({}))).toEqual([]);
    expect(
      syncConfigKeyIssues({ ...config({}), dryRun: false, preScript: '', postScript: '' }),
    ).toEqual([]);
  });
});

describe('the keys of a clone template no run reads', () => {
  const template = (config: Record<string, unknown>): Record<string, unknown> => ({
    id: 't-1',
    name: 'One account',
    description: '',
    config: { inputMode: 'record', depth: 'direct', anonymizePII: true, ...config },
    objectCount: 1,
    recordCount: 1,
    createdAt: '2026-01-05T09:00:00.000Z',
    lastUsedAt: '2026-01-05T09:00:00.000Z',
  });

  it('names an option misspelt in its config', () => {
    const [issue] = forgeTemplateKeyIssues(template({ maxNode: 20 }));
    expect(issue.path).toEqual(['config', 'maxNode']);
    expect(issue.message).toContain('"maxNode" is not a key of a clone template’s config');
    expect(issue.message).toContain('Write maxNodes in its place');
    expect(issue.meant).toBe('maxNodes');
  });

  it('names the key one written beside it goes inside, for a page that words it itself', () => {
    const [issue] = forgeTemplateKeyIssues({ ...template({}), maxNodes: 20 });
    expect(issue).toMatchObject({ path: ['maxNodes'], goesIn: 'config' });
    expect(issue.meant).toBeUndefined();
  });

  it('takes a template as it is saved, and the orgs of a run copied into one', () => {
    expect(forgeTemplateKeyIssues(template({}))).toEqual([]);
    expect(forgeTemplateKeyIssues(template({ sourceOrgId: 'a', targetOrgId: 'b' }))).toEqual([]);
  });
});

describe('the keys of a masking rule no run reads', () => {
  it('sends a setting written beside the config inside it, and refuses a salt', () => {
    const rule = { fieldPattern: 'Contact.Phone', ruleType: 'mask' };
    expect(maskingRuleKeyIssues({ ...rule, maskKeepLast: 4 })).toEqual([
      {
        path: ['maskKeepLast'],
        message:
          '"maskKeepLast" is not a key of a masking rule, which takes fieldPattern, ruleType, ' +
          'config. Write it inside config.',
        goesIn: 'config',
      },
    ]);
    expect(maskingRuleKeyIssues({ ...rule, hashSalt: 'x' }).map(({ message }) => message)).toEqual([
      'A template carries no salt: the run draws its key as it starts. Take hashSalt out of the file.',
    ]);
  });

  it('takes a rule as it is saved, its description included', () => {
    const rule = { fieldPattern: 'Contact.Phone', ruleType: 'mask', config: { maskKeepLast: 4 } };
    expect(maskingRuleKeyIssues({ ...rule, description: '' })).toEqual([]);
  });
});

describe('the keys no run reads of what a pipeline file holds', () => {
  it('names each where it is in the configuration or the template', () => {
    const masking = {
      id: 'tpl',
      createdAt: '2026-01-05T09:00:00.000Z',
      rules: [{ fieldPattern: 'Contact.Title', ruleType: 'redact' }, { maskKeepLast: 4 }],
    };
    expect(heldKeyIssues('maskingTemplates', masking).map(({ path }) => path)).toEqual([
      ['rules', 1, 'maskKeepLast'],
    ]);
    expect(heldKeyIssues('syncConfigs', { object: [] }).map(({ path }) => path)).toEqual([
      ['object'],
    ]);
    expect(heldKeyIssues('seedTemplates', { tag: [] }).map(({ path }) => path)).toEqual([['tag']]);
  });
});

describe('the places a note is let through', () => {
  const NOTE = { _note: 'agreed on Monday' };
  const sync = (note: { file?: object; object?: object; rule?: object; config?: object }) => ({
    name: 'Accounts',
    sourceOrgId: '5b1c0c1e-7c1c-4d8e-9d6d-0e6f3b1a2c3d',
    targetOrgId: '5b1c0c1e-7c1c-4d8e-9d6d-0e6f3b1a2c3e',
    direction: 'source_to_target',
    mode: 'full',
    conflictStrategy: 'source_wins',
    objects: [
      {
        objectApiName: 'Account',
        operation: 'insert',
        fieldMappings: [],
        transformRules: [
          { type: 'prefix', field: 'Name', config: { prefix: 'QA', ...note.config }, ...note.rule },
        ],
        excludedFields: [],
        ...note.object,
      },
    ],
    ...note.file,
  });
  const masking = (note: { rule?: object; config?: object }) => ({
    fieldPattern: 'Contact.Phone',
    ruleType: 'mask',
    config: { maskKeepLast: 2, ...note.config },
    ...note.rule,
  });

  it.each([
    ['in a Sync configuration', sync({ file: NOTE })],
    ['in one of its objects', sync({ object: NOTE })],
    ['in the config of a transform rule', sync({ config: NOTE })],
  ])('is %s', (_where, file) => {
    expect(syncConfigKeyIssues(file)).toEqual([]);
    expect(syncConfigSchema.safeParse(file).success).toBe(true);
  });

  it('is beside the field of a masking rule, not in its config', () => {
    const [beside, inside] = [masking({ rule: NOTE }), masking({ config: NOTE })];

    expect(maskingRuleKeyIssues(beside)).toEqual([]);
    expect(savedTemplateRuleSchema.safeParse(beside).success).toBe(true);
    expect(savedTemplateRuleSchema.safeParse(inside).success).toBe(false);
  });

  it('is not beside the type of a transform rule', () => {
    expect(syncConfigSchema.safeParse(sync({ rule: NOTE })).success).toBe(false);
  });
});

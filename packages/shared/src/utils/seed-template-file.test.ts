import { describe, expect, it } from 'vitest';
import { PREBUILT_SEED_TEMPLATES } from '../constants/seed-templates';
import { envSeedResourceSchema } from '../schemas/env.schema';
import type { SeedTemplate } from '../types/seed.types';
import {
  SEED_TEMPLATE_FILE_MAX_CHARS,
  readSeedTemplateFile,
  seedAsCode,
  seedTemplateFileName,
  seedTemplateFileOf,
  seedTemplateFileText,
} from './seed-template-file';

/** A template the Seed panel saved: accounts, and contacts under each. */
function saved(overrides: Partial<SeedTemplate> = {}): SeedTemplate {
  return {
    id: 'tpl-1',
    name: 'Accounts — and contacts',
    description: 'For the case-flow tests',
    version: 1,
    strategy: 'faker',
    objects: [
      {
        objectApiName: 'Contact',
        recordCount: 6,
        fieldRules: [
          { fieldApiName: 'LastName', ruleType: 'static', config: { staticValue: 'CI contact' } },
        ],
        excludedFields: [],
        insertOrder: 1,
        batchSize: 200,
      },
      {
        objectApiName: 'Account',
        recordCount: 3,
        fieldRules: [],
        excludedFields: [],
        insertOrder: 0,
        batchSize: 50,
      },
    ],
    relations: [
      {
        childObject: 'Contact',
        lookupField: 'AccountId',
        parentObject: 'Account',
        parents: { kind: 'generated' },
        distribution: { mode: 'perParent', count: 2 },
      },
    ],
    tags: [],
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-02T10:00:00.000Z',
    ...overrides,
  };
}

describe('seedTemplateFileOf', () => {
  it('holds the template as the panel runs it, without the dates the editor saved it at', () => {
    const file = seedTemplateFileOf(saved());
    expect(file).toMatchObject({ id: 'tpl-1', name: 'Accounts — and contacts', strategy: 'faker' });
    expect(file).not.toHaveProperty('createdAt');
    expect(file).not.toHaveProperty('updatedAt');
    expect(file['objects']).toEqual(saved().objects);
  });

  it('is written as indented JSON with a line feed at its end', () => {
    const text = seedTemplateFileText(saved());
    expect(text.endsWith('}\n')).toBe(true);
    expect(JSON.parse(text)).toEqual(seedTemplateFileOf(saved()));
  });
});

describe('seedTemplateFileName', () => {
  it('names the file after the template, with the suffix its readers know it by', () => {
    expect(seedTemplateFileName('Accounts — and contacts')).toBe(
      'accounts-and-contacts.sandforge-seed.json',
    );
  });
});

describe('readSeedTemplateFile', () => {
  it('reads an exported file, a byte-order mark before it', () => {
    const text = String.fromCharCode(0xfeff) + seedTemplateFileText(saved());
    expect(readSeedTemplateFile(text)).toEqual({ ok: true, template: seedTemplateFileOf(saved()) });
  });

  it('says why a file is not a template: not JSON, no objects, too large', () => {
    expect(readSeedTemplateFile('nope')).toEqual({ ok: false, reason: 'not_json' });
    expect(readSeedTemplateFile('{"name":"x"}')).toEqual({ ok: false, reason: 'not_template' });
    expect(readSeedTemplateFile(' '.repeat(SEED_TEMPLATE_FILE_MAX_CHARS + 1))).toEqual({
      ok: false,
      reason: 'too_large',
    });
  });
});

describe('seedAsCode', () => {
  it('names a built-in template by its id, in the resource and on the line', () => {
    const [builtIn] = PREBUILT_SEED_TEMPLATES;
    if (builtIn === undefined) throw new Error('no built-in template');
    const code = seedAsCode(builtIn, 'dev-1');
    expect(code.form).toBe('builtIn');
    // Named after its id: its name is the key of the gallery's words for it.
    expect(code.resource.name).toBe(builtIn.id.replace(/^prebuilt-/, ''));
    expect(code.yaml).toContain(`template: "${builtIn.id}"`);
    expect(code.line).toBe(`npx sandforge seed --dry-run --target dev-1 --template ${builtIn.id}`);
  });

  it('runs a built-in template that keeps its contact points from its file, which says so', () => {
    const [builtIn] = PREBUILT_SEED_TEMPLATES;
    if (!builtIn) throw new Error('no built-in template');
    const code = seedAsCode({ ...builtIn, keepContactPoints: true }, 'dev-1');
    expect(code.form).toBe('file');
    expect(code.line).toContain('--template-file');
  });

  it('takes a built-in template whose counts were changed for one of its own', () => {
    const [builtIn] = PREBUILT_SEED_TEMPLATES;
    if (builtIn === undefined) throw new Error('no built-in template');
    const changed = {
      ...builtIn,
      objects: builtIn.objects.map((o) => ({ ...o, recordCount: o.recordCount + 1 })),
    };
    expect(seedAsCode(changed, 'dev-1').form).not.toBe('builtIn');
  });

  it('writes the objects and relations in the resource’s words, in the order they are inserted', () => {
    const code = seedAsCode(saved(), 'dev-1');
    expect(code.form).toBe('inline');
    expect(code.yaml).toBe(
      [
        'resources:',
        '  accounts-and-contacts:',
        '    kind: "seed"',
        '    objects:',
        '      - object: "Account"',
        '        count: 3',
        '        batchSize: 50',
        '      - object: "Contact"',
        '        count: 6',
        '        fields:',
        '          - fieldApiName: "LastName"',
        '            ruleType: "static"',
        '            config:',
        '              staticValue: "CI contact"',
        '    relations:',
        '      - lookup: "Contact.AccountId"',
        '        parents:',
        '          object: "Account"',
        '        distribution:',
        '          mode: "perParent"',
        '          count: 2',
        '',
      ].join('\n'),
    );
  });

  it('gives a resource the schema of sandforge.yaml takes', () => {
    const code = seedAsCode(
      saved({
        relations: [
          {
            childObject: 'Contact',
            lookupField: 'AccountId',
            parentObject: 'Account',
            parents: { kind: 'existing', where: "Name = 'CI account'", limit: 3 },
            distribution: { mode: 'range', min: 1, max: 2 },
          },
        ],
      }),
      'dev-1',
    );
    expect(code.form).toBe('inline');
    expect(code.yaml).toContain('existing:');
    expect(code.yaml).toContain('where: "Name = \'CI account\'"');
  });

  it('names the template’s file where the resource’s words cannot say it all', () => {
    const cases: SeedTemplate[] = [
      saved({
        objects: saved().objects.map((o) => ({ ...o, excludedFields: ['Phone'] })),
      }),
      saved({
        objects: saved().objects.map((o) => ({ ...o, recordTypeId: '012000000000000AAA' })),
      }),
      saved({
        relations: [
          {
            childObject: 'Contact',
            lookupField: 'AccountId',
            parentObject: 'Account',
            parents: { kind: 'records', ids: ['001000000000000AAA'] },
            distribution: { mode: 'perParent', count: 1 },
          },
        ],
      }),
      saved({ strategy: 'ai' }),
      saved({ keepContactPoints: true }),
    ];
    for (const template of cases) {
      const code = seedAsCode(template, 'dev-1');
      expect(code.form).toBe('file');
      expect(code.yaml).toBe(
        [
          'resources:',
          '  accounts-and-contacts:',
          '    kind: "seed"',
          '    template:',
          '      file: "accounts-and-contacts.sandforge-seed.json"',
          '',
        ].join('\n'),
      );
    }
  });

  it('runs any template but a built-in one from its file, as Export names it', () => {
    expect(seedAsCode(saved(), 'dev-1').line).toBe(
      'npx sandforge seed --dry-run --target dev-1 ' +
        '--template-file accounts-and-contacts.sandforge-seed.json',
    );
  });

  it('writes, in each form, a resource the file’s schema takes', () => {
    const [builtIn] = PREBUILT_SEED_TEMPLATES;
    if (builtIn === undefined) throw new Error('no built-in template');
    const forms = [builtIn, saved(), saved({ strategy: 'ai' })].map((template) => {
      const code = seedAsCode(template, 'dev-1');
      expect(envSeedResourceSchema.safeParse(code.resource.keys).success).toBe(true);
      return code.form;
    });
    expect(forms).toEqual(['builtIn', 'inline', 'file']);
  });
});

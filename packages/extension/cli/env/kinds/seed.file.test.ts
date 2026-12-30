/**
 * A seed resource that names a template's file (`template: { file }`), and
 * the resource the Seed panel copies, pasted into a `sandforge.yaml`: read by
 * the file's own reader and checked as `validate` checks it, so a resource the
 * panel copies and the file refuses fails here first.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  PREBUILT_SEED_TEMPLATES,
  seedAsCode,
  seedTemplateFileName,
  seedTemplateFileText,
  type SeedTemplate,
} from '@sandforge/shared';
import { checkEnvFile, documentOf, refusalLine } from '../envFile.js';
import { seedRunOfResource, seedWritten } from './seed.js';

/** A template the Seed panel saved: accounts, and contacts under each. */
function saved(overrides: Partial<SeedTemplate> = {}): SeedTemplate {
  return {
    id: 'tpl-1',
    name: 'Accounts and contacts',
    description: '',
    version: 1,
    strategy: 'faker',
    objects: [
      {
        objectApiName: 'Account',
        recordCount: 3,
        fieldRules: [
          { fieldApiName: 'Name', ruleType: 'static', config: { staticValue: 'CI account' } },
        ],
        excludedFields: [],
        insertOrder: 0,
        batchSize: 200,
      },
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

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-env-seed-file-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** The template's file, as the panel's Export writes it, in the folder of the file. */
function exported(template: SeedTemplate, at = seedTemplateFileName(template.name)): string {
  writeFileSync(join(dir, at), seedTemplateFileText(template));
  return at;
}

describe('a seed resource of a template file', () => {
  it('runs the template the file holds, read from the folder of the file', () => {
    const template = saved({ strategy: 'ai', aiPersona: 'a florist' });
    const file = exported(template);
    const converted = seedRunOfResource(
      'pool',
      'accounts',
      { kind: 'seed', template: { file }, seed: 7 },
      new Date(0),
      dir,
    );
    if (!('run' in converted)) throw new Error(JSON.stringify(converted));
    expect(converted.run.template).toMatchObject({
      id: 'env-pool-accounts',
      strategy: 'ai',
      aiPersona: 'a florist',
      objects: template.objects,
      relations: template.relations,
    });
    expect(converted.run.seed).toBe(7);
  });

  it('keeps the addresses and numbers a template file says to keep', () => {
    const runOf = (template: SeedTemplate) =>
      seedRunOfResource(
        'pool',
        'accounts',
        { kind: 'seed', template: { file: exported(template) } },
        new Date(0),
        dir,
      );
    expect(runOf(saved({ keepContactPoints: true }))).toMatchObject({
      run: { template: { keepContactPoints: true } },
    });
    const without = runOf(saved());
    if (!('run' in without)) throw new Error(JSON.stringify(without));
    expect(without.run.template).not.toHaveProperty('keepContactPoints');
  });

  it('keeps them, or not, as the resource says, before what its template file says', () => {
    const runOf = (template: SeedTemplate, keepContactPoints: boolean) => {
      const converted = seedRunOfResource(
        'pool',
        'accounts',
        { kind: 'seed', template: { file: exported(template) }, keepContactPoints },
        new Date(0),
        dir,
      );
      if (!('run' in converted)) throw new Error(JSON.stringify(converted));
      return converted.run.template;
    };
    expect(runOf(saved(), true)).toMatchObject({ keepContactPoints: true });
    expect(runOf(saved({ keepContactPoints: true }), false)).not.toHaveProperty(
      'keepContactPoints',
    );
  });

  it('refuses a file it cannot read, or that holds no template, naming where the file names it', () => {
    writeFileSync(join(dir, 'broken.json'), '{');
    writeFileSync(join(dir, 'other.json'), '{"name":"x"}');
    const refusals = ['missing.json', 'broken.json', 'other.json'].map((file) => {
      const converted = seedRunOfResource(
        'pool',
        'accounts',
        { kind: 'seed', template: { file } },
        new Date(0),
        dir,
      );
      return 'refusals' in converted ? converted.refusals.map(refusalLine) : [];
    });
    expect(refusals[0]?.[0]).toMatch(
      /^resources\.accounts\.template\.file: missing\.json cannot be read/,
    );
    expect(refusals[1]).toEqual(['resources.accounts.template.file: broken.json is not JSON']);
    expect(refusals[2]).toEqual([
      'resources.accounts.template.file: other.json is not a seed template: it holds no objects',
    ]);
  });

  it('refuses a template the schema of a seed run refuses, before any org is reached', () => {
    const file = exported(
      saved({
        objects: saved().objects.map((o) => ({ ...o, objectApiName: 'Not an API name' })),
      }),
    );
    const converted = seedRunOfResource(
      'pool',
      'accounts',
      { kind: 'seed', template: { file } },
      new Date(0),
      dir,
    );
    expect('refusals' in converted && converted.refusals.map(refusalLine)).toEqual([
      expect.stringMatching(
        /^resources\.accounts\.template\.file: the template of accounts-and-contacts\.sandforge-seed\.json is refused by Seed's template schema at objects\.0\.objectApiName: /,
      ),
    ]);
  });

  it('refuses a template a key of which no run reads, naming the one that was meant', () => {
    const [first] = saved().objects;
    const file = exported(
      saved({
        objects: [
          {
            ...first!,
            fieldRules: [
              { fieldApiName: 'Name', ruleType: 'static', config: { value: 'x' } as never },
            ],
          },
        ],
        relations: [],
      }),
    );
    const converted = seedRunOfResource(
      'pool',
      'accounts',
      { kind: 'seed', template: { file } },
      new Date(0),
      dir,
    );
    expect('refusals' in converted && converted.refusals.map(refusalLine)).toEqual([
      expect.stringMatching(
        /^resources\.accounts\.template\.file: the template of accounts-and-contacts\.sandforge-seed\.json is refused by Seed's template schema at objects\.0\.fieldRules\.0\.config\.value: Account\.Name: "value" is not a key .*Write staticValue in its place\.$/,
      ),
    ]);
  });

  it('fingerprints the rows a file holds, so a changed row replaces what the old one wrote', () => {
    /** What a resource of a file holding these rows writes, as its fingerprint reads it. */
    const written = (
      name: string,
      rows: Array<{ key: string; values: Record<string, string> }>,
    ) => {
      const file = exported(
        saved({ objects: [{ ...saved().objects[0]!, recordCount: 1, rows }], relations: [] }),
        `${name}.sandforge-seed.json`,
      );
      const converted = seedRunOfResource(
        'pool',
        'accounts',
        { kind: 'seed', template: { file } },
        new Date(0),
        dir,
      );
      if (!('run' in converted)) throw new Error(JSON.stringify(converted));
      return JSON.stringify(seedWritten(converted.run));
    };
    const first = written('a', [{ key: 'a1', values: { Name: 'First' } }]);
    expect(written('b', [{ key: 'a1', values: { Name: 'First' } }])).toBe(first);
    expect(written('c', [{ key: 'a1', values: { Name: 'Changed' } }])).not.toBe(first);
  });
});

describe('the resource the Seed panel copies, pasted into sandforge.yaml', () => {
  /** The file a person writes around the copied resource. */
  function fileWith(yaml: string): unknown {
    const read = documentOf(`version: 1\nname: case-flow\n${yaml}`);
    if ('refusal' in read) throw new Error(read.refusal);
    return read.document;
  }

  it('is checked as validate checks it, and runs the counts the panel ran, in each of its forms', () => {
    const [builtIn] = PREBUILT_SEED_TEMPLATES;
    if (builtIn === undefined) throw new Error('no built-in template');
    const templates = [builtIn, saved(), saved({ strategy: 'ai' })];
    const forms = templates.map((template) => {
      const code = seedAsCode(template, 'pool-1');
      if (code.form === 'file') exported(template);
      const checked = checkEnvFile(fileWith(code.yaml), dir);
      if ('refusals' in checked) throw new Error(checked.refusals.map(refusalLine).join('\n'));
      const run = checked.checked.runs[code.resource.name];
      if (run?.kind !== 'seed') throw new Error(`no seed run for ${code.resource.name}`);
      expect(run.template.objects.map((o) => [o.objectApiName, o.recordCount])).toEqual(
        [...template.objects]
          .sort((a, b) => a.insertOrder - b.insertOrder)
          .map((o) => [o.objectApiName, o.recordCount]),
      );
      return code.form;
    });
    expect(forms).toEqual(['builtIn', 'inline', 'file']);
  });
});

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PREBUILT_SEED_TEMPLATES } from '@sandforge/shared';
import { seedTemplatePayloadSchema } from '../../src/bridge/validatePayload.js';
import {
  canonicalJson,
  checkEnvFile,
  documentOf,
  pathText,
  readEnvFile,
  refusalLine,
  resolveEnvFile,
  unsetVariablesOf,
  type EnvFileChecked,
  type EnvFileResolved,
} from './envFile.js';
import { objectsOfRun } from './envKinds.js';

const FOLDER = '/work/project';
const NOW = new Date('2026-10-25T12:00:00.000Z');

/** Two seed resources: accounts, then contacts drawn from the org's accounts after them. */
function file(): Record<string, unknown> {
  return {
    version: 1,
    name: 'case-flow',
    orgs: { uat: { alias: { env: 'SF_UAT_ALIAS' } } },
    resources: {
      accounts: {
        kind: 'seed',
        seed: 4242,
        objects: [
          {
            object: 'Account',
            count: 20,
            fields: [
              { fieldApiName: 'Name', ruleType: 'faker', config: { fakerMethod: 'company.name' } },
              {
                fieldApiName: 'Industry',
                ruleType: 'picklist_random',
                config: { picklistValues: ['Banking', 'Energy'] },
              },
            ],
          },
        ],
      },
      contacts: {
        kind: 'seed',
        dependsOn: ['accounts'],
        accept: { automation: true },
        locale: 'fr_FR',
        objects: [
          {
            object: 'Contact',
            count: 60,
            recordTypes: ['Customer', 'Customer', 'Partner'],
            fields: [
              {
                fieldApiName: 'LastName',
                ruleType: 'faker',
                config: { fakerMethod: 'person.lastName' },
              },
            ],
          },
        ],
        relations: [
          {
            lookup: 'Contact.AccountId',
            parents: { object: 'Account', existing: { where: "Name LIKE 'SFENV%'", limit: 20 } },
            distribution: { mode: 'perParent', count: 3 },
          },
        ],
      },
    },
  };
}

/** `document` with one change at `path`; `undefined` takes the key out. */
function edited(
  document: Record<string, unknown>,
  path: Array<string | number>,
  value: unknown,
): Record<string, unknown> {
  let node: Record<string | number, unknown> = document;
  for (const key of path.slice(0, -1)) node = node[key] as Record<string | number, unknown>;
  const last = path[path.length - 1] as string | number;
  if (value === undefined) delete node[last];
  else node[last] = value;
  return document;
}

/** The file with one change at `path`. */
function fileWith(path: Array<string | number>, value: unknown): Record<string, unknown> {
  return edited(file(), path, value);
}

/** `value` with the keys of every mapping in it in the reverse order. */
function reversedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reversedKeys);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .reverse()
      .map(([key, item]) => [key, reversedKeys(item)]),
  );
}

const ENV = { SF_UAT_ALIAS: 'SRC-ORG' };

function checked(document: unknown = file()): EnvFileChecked {
  const result = checkEnvFile(document, FOLDER, { now: NOW });
  if ('refusals' in result) throw new Error(result.refusals.map(refusalLine).join('\n'));
  return result.checked;
}

function resolved(document: unknown = file(), env: NodeJS.ProcessEnv = ENV): EnvFileResolved {
  const result = readEnvFile(document, FOLDER, env, { now: NOW });
  if ('refusals' in result) throw new Error(result.refusals.map(refusalLine).join('\n'));
  return result.resolved;
}

/** The lines a check refuses a document with. */
function refusedWith(document: unknown): string[] {
  const result = checkEnvFile(document, FOLDER, { now: NOW });
  return 'refusals' in result ? result.refusals.map(refusalLine) : [];
}

function fingerprintsOf(document: unknown, env: NodeJS.ProcessEnv = ENV): Record<string, string> {
  return Object.fromEntries(resolved(document, env).resources.map((r) => [r.name, r.fingerprint]));
}

describe('documentOf', () => {
  it('reads a file written in JSON, a byte-order mark before it or not', () => {
    expect(documentOf('{"version": 1}')).toEqual({ document: { version: 1 } });
    expect(documentOf('﻿{"version": 1}')).toEqual({ document: { version: 1 } });
  });

  it('reads YAML’s own syntax: comments, keys without quotes, indented blocks', () => {
    const text = [
      '# the data the Case-flow tests need',
      'version: 1',
      'name: case-flow',
      'resources:',
      '  accounts:',
      '    kind: seed',
      '    seed: 42 # drawn the same each time',
      '',
    ].join('\n');

    expect(documentOf(text)).toEqual({
      document: {
        version: 1,
        name: 'case-flow',
        resources: { accounts: { kind: 'seed', seed: 42 } },
      },
    });
  });

  it('refuses a key a block mapping holds twice, naming the mapping', () => {
    const text =
      'version: 1\nresources:\n  accounts: {kind: seed}\n  accounts: {kind: seed, seed: 1}\n';

    expect(documentOf(text)).toEqual({
      refusal:
        'resources holds the key "accounts" twice: a mapping holds each key once, and the ' +
        'second would replace the first unseen. Keep one.',
    });
  });

  it('refuses what YAML would read otherwise than it is written, saying where', () => {
    // A tag the core schema does not know would be read as a plain string.
    expect(documentOf('version: !binary 1\n')).toEqual({
      refusal: expect.stringMatching(/^The file does not read as YAML 1\.2: .*tag/i),
    });
    // A second document would be dropped.
    expect(documentOf('version: 1\n---\nversion: 2\n')).toEqual({
      refusal: expect.stringMatching(/^The file does not read as YAML 1\.2: .*document/i),
    });
    // A tab where YAML wants spaces, its line and column said.
    expect(documentOf('resources:\n\taccounts: {}\n')).toEqual({
      refusal: expect.stringMatching(/^The file does not read as YAML 1\.2: .*line 2/),
    });
  });

  it('reads a merge key as the plain key it is in YAML 1.2, for the schema to refuse', () => {
    const answer = documentOf('base: &base {kind: seed}\naccounts:\n  <<: *base\n');

    expect(answer).toEqual({
      document: { base: { kind: 'seed' }, accounts: { '<<': { kind: 'seed' } } },
    });
  });

  it('refuses more aliases than a file needs, which would blow a small text up', () => {
    const lines = ['a: &a [x, x, x, x, x, x, x, x, x, x]'];
    for (let i = 0; i < 6; i += 1) {
      const prev = String.fromCharCode(97 + i);
      const next = String.fromCharCode(98 + i);
      lines.push(`${next}: &${next} [${Array(10).fill(`*${prev}`).join(', ')}]`);
    }

    expect(documentOf(lines.join('\n'))).toEqual({
      refusal: expect.stringMatching(/^The file does not read as YAML 1\.2: .*alias/i),
    });
  });

  it('refuses a key a JSON mapping holds twice, which JSON.parse alone would read as the last one', () => {
    const twice =
      '{"version":1,"resources":{"accounts":{"kind":"seed"},"contacts":{},"accounts":{"kind":"seed","seed":1}}}';

    expect(JSON.parse(twice).resources.accounts).toEqual({ kind: 'seed', seed: 1 });
    expect(documentOf(twice)).toEqual({
      refusal:
        'resources holds the key "accounts" twice: a mapping holds each key once, and the ' +
        'second would replace the first unseen. Keep one.',
    });
    expect(documentOf('{"a":[{"b":1},{"c":{"d":1,"d":2}}]}')).toEqual({
      refusal: expect.stringMatching(/^a\[1\]\.c holds the key "d" twice/),
    });
    // Keys are told apart by case, in JSON as in YAML.
    expect(documentOf('{"a":1,"A":2}')).toEqual({ document: { a: 1, A: 2 } });
  });

  it('reads the same key in two mappings, and keys and brackets inside strings, as JSON does', () => {
    const text =
      '{"a":{"name":"x"},"b":{"name":"{\\"name\\": [1, 2]}"},"c":["name","name"],"d":{"e\\"":1,"e":2}}';

    expect(documentOf(text)).toEqual({ document: JSON.parse(text) });
  });
});

describe('checking the file', () => {
  it('reads the file the weekly run on a real org applies: three accounts, the count the run waits for', () => {
    const repository = resolve(__dirname, '..', '..', '..', '..');
    const read = documentOf(
      readFileSync(join(repository, 'test', 'fixtures', 'trap-org', 'canary-env.yaml'), 'utf8'),
    );
    if (!('document' in read)) throw new Error(read.refusal);
    const found = checkEnvFile(read.document, FOLDER);
    if (!('checked' in found)) throw new Error(JSON.stringify(found.refusals));

    const run = found.checked.runs['accounts'];
    expect(found.checked.order).toEqual(['accounts']);
    expect(run && objectsOfRun(run)).toEqual([{ object: 'Account', count: 3 }]);
    const weekly = readFileSync(join(repository, 'scripts', 'canary.mjs'), 'utf8');
    expect(weekly).toContain('const ENV_RECORDS = 3;');
    // The value it finds its accounts by is the one the file writes.
    const tag = /const ENV_TAG = '([^']+)';/.exec(weekly)?.[1];
    expect(JSON.stringify(read.document)).toContain(`"staticValue":"${tag}"`);
  });

  it('reads a file of seed resources into what each runs, in the order apply runs them', () => {
    const { order, runs, variables, folder } = checked();

    expect(order).toEqual(['accounts', 'contacts']);
    // The folder as the platform resolves it: `D:\\work\\project` on Windows.
    expect(folder).toBe(resolve(FOLDER));
    expect(variables).toEqual([
      { name: 'SF_UAT_ALIAS', path: ['orgs', 'uat', 'alias'], role: 'uat' },
    ]);
    expect(runs['accounts']).toMatchObject({
      seed: 4242,
      acceptAutomation: false,
      template: {
        id: 'env-case-flow-accounts',
        name: 'case-flow/accounts',
        strategy: 'faker',
        objects: [
          {
            objectApiName: 'Account',
            recordCount: 20,
            excludedFields: [],
            insertOrder: 0,
            batchSize: 200,
          },
        ],
      },
    });
    expect(runs['contacts']).toMatchObject({
      locale: 'fr_FR',
      acceptAutomation: true,
      recordTypes: { Contact: ['Customer', 'Partner'] },
      template: {
        relations: [
          {
            childObject: 'Contact',
            lookupField: 'AccountId',
            parentObject: 'Account',
            parents: { kind: 'existing', where: "Name LIKE 'SFENV%'", limit: 20 },
            distribution: { mode: 'perParent', count: 3 },
          },
        ],
      },
    });
    for (const run of Object.values(runs)) {
      expect(run.kind === 'seed' && seedTemplatePayloadSchema.safeParse(run.template).success).toBe(
        true,
      );
    }
  });

  it('runs what each resource depends on first, and the others in file order', () => {
    const document = fileWith(['resources'], {
      late: { kind: 'seed', dependsOn: ['middle', 'middle'], template: 'prebuilt-minimal-demo' },
      first: { kind: 'seed', template: 'prebuilt-minimal-demo' },
      middle: { kind: 'seed', dependsOn: ['first'], template: 'prebuilt-minimal-demo' },
      alone: { kind: 'seed', template: 'prebuilt-minimal-demo' },
    });

    expect(checked(document).order).toEqual(['first', 'middle', 'late', 'alone']);
  });

  it('runs a users resource first, whatever the file’s order, the others after it as they depend', () => {
    const document = fileWith(['resources'], {
      first: { kind: 'seed', template: 'prebuilt-minimal-demo' },
      late: { kind: 'seed', dependsOn: ['first'], template: 'prebuilt-minimal-demo' },
      testers: { kind: 'users', users: [{ username: 'jane.qa@acme.com', frozen: false }] },
      admins: { kind: 'users', users: [{ username: 'ada@acme.com', active: true }] },
    });

    expect(checked(document).order).toEqual(['testers', 'admins', 'first', 'late']);
  });

  it('refuses a key shaped like a secret wherever it stands, saying where the thing goes instead', () => {
    const credentials = fileWith(['orgs', 'uat', 'sfdxAuthUrl'], 'force://x');
    const salt = fileWith(
      ['resources', 'accounts', 'objects', 0, 'fields', 0, 'config', 'salt'],
      'x',
    );

    expect(refusedWith(credentials)).toEqual([
      'orgs.uat.sfdxAuthUrl: a key shaped like a secret (sfdxAuthUrl). The file holds no ' +
        'secret: org credentials stay with the sf CLI — log the org in with sf org login ' +
        'sfdx-url or sf org login jwt before the step, and name it in the file by its alias.',
    ]);
    expect(refusedWith(salt)).toEqual([
      'resources.accounts.objects[0].fields[0].config.salt: a key shaped like a secret (salt). ' +
        'The file holds no secret: a Frozen load never reads its salt, and DataOps templates ' +
        'carry no hash salt: leave it out.',
    ]);
    expect(checkEnvFile(salt, FOLDER)).toMatchObject({ refusals: [{ resource: 'accounts' }] });
  });

  it('refuses { env } anywhere but an org role’s alias and a dataset’s path, naming where it may stand', () => {
    const where = fileWith(
      ['resources', 'contacts', 'relations', 0, 'parents', 'existing', 'where'],
      { env: 'FILTER' },
    );

    expect(refusedWith(where)).toEqual([
      'resources.contacts.relations[0].parents.existing.where: { env } stands in ' +
        'orgs.<role>.alias, resources.<frozen>.dataset.path and ' +
        'resources.<replay>.checkpoint.file alone: write this value in the ' +
        'file. A variable inside a query or a field value would let a CI variable into what is ' +
        'written.',
    ]);
  });

  it('refuses what the file’s schema refuses, each where it is', () => {
    expect(refusedWith(fileWith(['resources', 'accounts', 'dry_run'], true))).toEqual([
      expect.stringMatching(/^resources\.accounts: "dry_run" is not a key of a seed resource/),
    ]);
    expect(refusedWith(fileWith(['resources', 'masked'], { kind: 'scramble' }))).toEqual([
      'resources.masked.kind: "scramble" is not a kind of resource: this SandForge applies seed, forge, frozen, mask, users and replay resources',
    ]);
    expect(
      refusedWith(fileWith(['resources', 'api-token'], { kind: 'seed', template: 'x' })),
    ).toEqual([
      expect.stringMatching(/^resources\.api-token: a key shaped like a secret \(token\)/),
    ]);
  });

  it('refuses a dependency on no resource of the file, or on itself', () => {
    expect(refusedWith(fileWith(['resources', 'contacts', 'dependsOn'], ['acounts']))).toEqual([
      'resources.contacts.dependsOn[0]: "acounts" is no resource of this file: name one of accounts, contacts',
    ]);
    expect(refusedWith(fileWith(['resources', 'accounts', 'dependsOn'], ['accounts']))).toEqual([
      'resources.accounts.dependsOn[0]: a resource does not depend on itself: take accounts out of its dependsOn',
    ]);
  });

  it('refuses resources that depend on each other in a circle, naming it in order', () => {
    const circle = fileWith(['resources'], {
      a: { kind: 'seed', template: 'prebuilt-minimal-demo' },
      b: { kind: 'seed', dependsOn: ['d'], template: 'prebuilt-minimal-demo' },
      c: { kind: 'seed', dependsOn: ['b'], template: 'prebuilt-minimal-demo' },
      d: { kind: 'seed', dependsOn: ['c', 'a'], template: 'prebuilt-minimal-demo' },
    });

    expect(refusedWith(circle)).toEqual([
      'resources.b: the resources depend on each other in a circle, b → d → c → b: no order ' +
        'applies them. Take one of them out of the dependsOn of the next, or out of what its ' +
        'relations draw their parents from.',
    ]);
  });

  it('runs a built-in template’s content, and refuses one there is not, naming those there are', () => {
    const builtIn = checked(
      fileWith(['resources'], { demo: { kind: 'seed', template: 'prebuilt-minimal-demo' } }),
    );
    const demo = PREBUILT_SEED_TEMPLATES.find((t) => t.id === 'prebuilt-minimal-demo');

    const run = builtIn.runs['demo'];
    if (run?.kind !== 'seed') throw new Error('demo is a seed resource');
    expect(run.template.objects).toEqual(demo?.objects);
    expect(run.template.relations).toEqual(demo?.relations);
    expect(run.template.objects).not.toBe(demo?.objects);
    expect(
      refusedWith(fileWith(['resources'], { demo: { kind: 'seed', template: 'crm' } })),
    ).toEqual([
      expect.stringMatching(
        /^resources\.demo\.template: there is no built-in template "crm": there is prebuilt-crm-starter, /,
      ),
    ]);
  });

  it('refuses what Seed’s own payload schema refuses, where the file wrote it', () => {
    const limit = fileWith(
      ['resources', 'contacts', 'relations', 0, 'parents', 'existing', 'where'],
      "Name LIKE 'SFENV%' LIMIT 1",
    );

    expect(refusedWith(limit)).toEqual([
      expect.stringMatching(
        /^resources\.contacts\.relations\[0\]\.parents\.existing\.where: A WHERE clause may only filter/,
      ),
    ]);
  });

  it('gives each entry of an object listed twice its own record types, and says which one is refused', () => {
    const contacts = (more: Record<string, unknown>) => {
      const document = file();
      const listed = (
        (document.resources as Record<string, unknown>).contacts as {
          objects: Array<Record<string, unknown>>;
        }
      ).objects;
      listed.push({ ...listed[0], count: 10, ...more });
      return document;
    };

    const { runs } = checked(contacts({ recordTypes: ['Partner'] }));
    expect(runs['contacts']).toMatchObject({
      recordTypes: { 'Contact:1': ['Customer', 'Partner'], 'Contact:2': ['Partner'] },
    });
    const noValues = { fieldApiName: 'LeadSource', ruleType: 'picklist_random', config: {} };
    expect(refusedWith(contacts({ fields: [noValues] }))).toEqual([
      'resources.contacts.objects[1].fields[0]: Picklist rule requires at least one value',
    ]);
  });

  it('refuses what a seed run would refuse after writing the objects before it, where the file wrote it', () => {
    const noValues = fileWith(['resources', 'accounts', 'objects', 0, 'fields', 1, 'config'], {});
    const noFields = fileWith(['resources', 'accounts', 'objects', 0, 'fields'], undefined);
    const generated = fileWith(['resources', 'contacts', 'relations', 0, 'parents'], {
      object: 'Account',
    });
    const method = fileWith(['resources', 'accounts', 'objects', 0, 'fields', 0, 'config'], {
      fakerMethod: 'company.motto',
    });

    expect(refusedWith(noValues)).toEqual([
      'resources.accounts.objects[0].fields[1]: Picklist rule requires at least one value',
    ]);
    expect(refusedWith(noFields)).toEqual([
      'resources.accounts.objects[0]: Account asks for 20 record(s) and names no field to fill: add at least one field rule',
    ]);
    expect(refusedWith(generated)).toEqual([
      "resources.contacts.relations[0]: The relation draws Contact's parents from the Account records this run writes, and the template writes none",
    ]);
    expect(refusedWith(method)).toEqual([
      expect.stringMatching(
        /^resources\.accounts\.objects\[0\]\.fields\[0\]: Faker method "company\.motto"/,
      ),
    ]);
  });

  it('refuses a locale the seed does not draw in, which its command line would refuse at the plan', () => {
    expect(refusedWith(fileWith(['resources', 'contacts', 'locale'], 'fr_CA'))).toEqual([
      'resources.contacts.locale: the seed draws in en_US, fr_FR, de_DE, es_ES, ja_JP, pt_BR, ' +
        'not fr_CA: name one of them, or leave locale out to draw in the org’s own',
    ]);
    expect(refusedWith(fileWith(['resources', 'contacts', 'locale'], 'ja_JP'))).toEqual([]);
  });

  it('lists the variables the environment leaves unset, or sets to nothing', () => {
    const file = checked();

    expect(unsetVariablesOf(file, {})).toEqual(file.variables);
    expect(unsetVariablesOf(file, { SF_UAT_ALIAS: '  ' })).toEqual(file.variables);
    expect(unsetVariablesOf(file, ENV)).toEqual([]);
  });
});

describe('reading the variables', () => {
  it('reads an org role’s alias from the variable the file names', () => {
    expect(resolved().orgs).toEqual({ uat: 'SRC-ORG' });
  });

  it('refuses a variable unset, naming it and the way out', () => {
    const result = resolveEnvFile(checked(), {});

    expect(result).toEqual({
      refusals: [
        {
          path: ['orgs', 'uat', 'alias'],
          message:
            "the variable SF_UAT_ALIAS is not set: set it in the job's environment to the alias " +
            'of the uat org, or give --alias uat=<alias>',
        },
      ],
    });
  });

  it('refuses a variable or a line that holds no alias, which a script would read as a flag', () => {
    expect(resolveEnvFile(checked(), { SF_UAT_ALIAS: '--target-org' })).toMatchObject({
      refusals: [{ message: expect.stringContaining('the variable SF_UAT_ALIAS holds no alias') }],
    });
    expect(resolveEnvFile(checked(), ENV, { aliases: { uat: '-x' } })).toMatchObject({
      refusals: [{ message: expect.stringContaining('--alias uat= gives no alias') }],
    });
  });

  it('lets an alias the line gives win over the file’s, and refuses one for a role it does not declare', () => {
    const given = resolveEnvFile(checked(), {}, { aliases: { uat: 'OTHER-SRC' } });

    expect('resolved' in given && given.resolved.orgs).toEqual({ uat: 'OTHER-SRC' });
    expect(resolveEnvFile(checked(), ENV, { aliases: { prod: 'P' } })).toEqual({
      refusals: [
        {
          path: ['orgs'],
          message:
            "--alias names the role prod, which the file's orgs do not declare: its roles are uat",
        },
      ],
    });
  });
});

describe('fingerprints', () => {
  it('give each resource a sha256 of what it writes, in the order apply runs them', () => {
    const { resources, digest } = resolved();

    expect(resources.map((r) => [r.name, r.kind, r.dependsOn])).toEqual([
      ['accounts', 'seed', []],
      ['contacts', 'seed', ['accounts']],
    ]);
    for (const value of [...resources.map((r) => r.fingerprint), digest]) {
      expect(value).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('are the same for the same file written in another key order, or on another day', () => {
    const reordered = reversedKeys(file());
    const later = readEnvFile(file(), FOLDER, ENV, { now: new Date('2027-01-01T00:00:00Z') });

    expect(JSON.stringify(reordered)).not.toBe(JSON.stringify(file()));
    expect(fingerprintsOf(reordered)).toEqual(fingerprintsOf(file()));
    expect(resolved(reordered).digest).toBe(resolved().digest);
    expect('resolved' in later && later.resolved.digest).toBe(resolved().digest);
  });

  it('change with any value that changes what is written', () => {
    const before = fingerprintsOf(file());
    const changes: Array<[Array<string | number>, unknown]> = [
      [['resources', 'accounts', 'objects', 0, 'count'], 21],
      [
        ['resources', 'accounts', 'objects', 0, 'fields', 1, 'config', 'picklistValues'],
        ['Banking'],
      ],
      [['resources', 'accounts', 'seed'], 4243],
      [['resources', 'accounts', 'seed'], undefined],
      [['resources', 'accounts', 'locale'], 'de_DE'],
      [['resources', 'accounts', 'objects', 0, 'recordTypes'], ['Partner']],
    ];

    for (const [path, value] of changes) {
      expect(fingerprintsOf(fileWith(path, value))['accounts'], path.join('.')).not.toBe(
        before['accounts'],
      );
    }
    const where = fileWith(
      ['resources', 'contacts', 'relations', 0, 'parents', 'existing', 'where'],
      "Name LIKE 'OTHER%'",
    );
    expect(fingerprintsOf(where)['contacts']).not.toBe(before['contacts']);
    expect(fingerprintsOf(where)['accounts']).toBe(before['accounts']);
  });

  it('stay with what changes no record: the description, an acceptance, a batch size', () => {
    const before = fingerprintsOf(file());
    const unchanged: Array<[Array<string | number>, unknown]> = [
      [['description'], 'The data the Case flow tests need'],
      [['resources', 'contacts', 'accept'], undefined],
      [['resources', 'accounts', 'objects', 0, 'batchSize'], 50],
    ];

    for (const [path, value] of unchanged) {
      expect(fingerprintsOf(fileWith(path, value)), path.join('.')).toEqual(before);
    }
  });

  it('chain: a resource another depends on, changed, changes the other too', () => {
    const count = ['resources', 'accounts', 'objects', 0, 'count'];
    const unlinked = (accounts: number) =>
      edited(fileWith(count, accounts), ['resources', 'contacts', 'dependsOn'], undefined);

    expect(fingerprintsOf(fileWith(count, 30))['contacts']).not.toBe(
      fingerprintsOf(file())['contacts'],
    );
    // Without the dependency, the contacts are what they were.
    expect(fingerprintsOf(unlinked(30))['contacts']).toBe(fingerprintsOf(unlinked(20))['contacts']);
  });

  it('follow a built-in template’s content: a SandForge whose template changed replaces it', () => {
    const demo = { demo: { kind: 'seed', template: 'prebuilt-minimal-demo' } };
    const before = fingerprintsOf(fileWith(['resources'], demo));
    const template = PREBUILT_SEED_TEMPLATES.find((t) => t.id === 'prebuilt-minimal-demo');
    const account = template?.objects[0];
    if (account === undefined) throw new Error('no built-in template to change');
    const count = account.recordCount;

    account.recordCount = count + 1;
    try {
      expect(fingerprintsOf(fileWith(['resources'], demo))).not.toEqual(before);
    } finally {
      account.recordCount = count;
    }
    expect(fingerprintsOf(fileWith(['resources'], demo))).toEqual(before);
  });

  it('give the file a digest that moves with an alias read and with any key of the file', () => {
    const digest = resolved().digest;

    expect(resolved(file(), { SF_UAT_ALIAS: 'OTHER-SRC' }).digest).not.toBe(digest);
    expect(resolved(fileWith(['description'], 'x')).digest).not.toBe(digest);
  });
});

describe('a forge resource in the file', () => {
  /** The file with a forge resource cloning marked accounts from the uat role, which the contacts follow. */
  function withForge(resource: Record<string, unknown> = {}): Record<string, unknown> {
    const document = file();
    const resources = document['resources'] as Record<string, Record<string, unknown>>;
    return {
      ...document,
      resources: {
        cloned: {
          kind: 'forge',
          source: 'uat',
          tables: [{ object: 'Account', where: "Name LIKE 'SFENV%'" }],
          ...resource,
        },
        ...resources,
        contacts: { ...resources['contacts'], dependsOn: ['accounts', 'cloned'] },
      },
    };
  }
  const SOURCE = { organizationId: '00D000000000008AAA' };

  function forgeResolved(
    document: unknown,
    sources: Record<string, { organizationId: string; recordId?: string } | { refusal: string }> = {
      cloned: SOURCE,
    },
    aliases: Record<string, string> = {},
  ): EnvFileResolved {
    const result = readEnvFile(document, FOLDER, ENV, { now: NOW, sources, aliases });
    if ('refusals' in result) throw new Error(result.refusals.map(refusalLine).join('\n'));
    return result.resolved;
  }

  it('converts it beside the seeds, each by its kind, the order taking both', () => {
    const read = checked(withForge());

    expect(read.order).toEqual(['cloned', 'accounts', 'contacts']);
    expect(read.runs['cloned']).toMatchObject({
      kind: 'forge',
      source: 'uat',
      tables: [{ object: 'Account', where: "Name LIKE 'SFENV%'" }],
      template: {
        config: { inputMode: 'soql', soqlQuery: "SELECT Id FROM Account WHERE Name LIKE 'SFENV%'" },
      },
    });
    expect(read.runs['accounts']?.kind).toBe('seed');
  });

  it('takes depth: all, the whole org or the sample of it that fits, from no table, and says what a walk alone takes', () => {
    const read = checked(
      withForge({
        depth: 'all',
        tables: undefined,
        fit: { withinMB: 120 },
        anonymize: { rules: {} },
      }),
    );
    expect(read.runs['cloned']).toEqual({
      kind: 'forge',
      source: 'uat',
      wholeOrg: { anonymize: true, keepContactPoints: false, fit: { withinMB: 120 } },
      acceptAutomation: false,
      acceptRealData: false,
    });
    // A table beside it is a walk's, refused by key.
    expect(refusedWith(withForge({ depth: 'all' }))).toEqual([
      'resources.cloned.tables: depth: all clones the whole org, and does not go with tables: it starts from no table',
    ]);
  });

  it('resolves its source’s alias, and keeps what the plan read of the source with it', () => {
    const resource = forgeResolved(withForge()).resources[0];

    expect(resource).toMatchObject({
      name: 'cloned',
      kind: 'forge',
      source: { role: 'uat', alias: 'SRC-ORG', read: SOURCE },
    });
    const unread = resolved(withForge()).resources[0];
    expect(unread?.kind === 'forge' ? unread.source.read : 'not a forge resource').toBeUndefined();
  });

  it('fingerprints it by the org its alias reaches, never the alias, and chains what depends on it', () => {
    const fingerprints = (resolvedFile: EnvFileResolved) =>
      Object.fromEntries(resolvedFile.resources.map((r) => [r.name, r.fingerprint]));
    const first = fingerprints(forgeResolved(withForge()));
    const renamed = fingerprints(
      forgeResolved(withForge(), { cloned: SOURCE }, { uat: 'OTHER-ALIAS' }),
    );
    const moved = fingerprints(
      forgeResolved(withForge(), { cloned: { organizationId: '00D000000000007AAA' } }),
    );

    expect(renamed).toEqual(first);
    expect(moved['cloned']).not.toBe(first['cloned']);
    // The contacts depend on it: its records move, so do theirs.
    expect(moved['contacts']).not.toBe(first['contacts']);
    expect(moved['accounts']).toBe(first['accounts']);
  });

  it('fingerprints a record named by a query by the record it resolved to', () => {
    const byQuery = withForge({
      tables: undefined,
      record: { object: 'Case', where: "CaseNumber = '1'" },
    });
    const one = forgeResolved(byQuery, { cloned: { ...SOURCE, recordId: '500000000000001AAA' } });
    const other = forgeResolved(byQuery, { cloned: { ...SOURCE, recordId: '500000000000002AAA' } });

    expect(one.resources[0]?.fingerprint).not.toBe(other.resources[0]?.fingerprint);
  });

  it('refuses a resource the forge module refuses, where the file names it', () => {
    expect(refusedWith(withForge({ template: { file: 'none.json', id: 't' } }))).toEqual([
      expect.stringMatching(/^resources\.cloned\.template: none\.json cannot be read: /),
    ]);
  });
});

describe('a relation drawing its parents from another resource', () => {
  /** The contacts drawing their accounts from what `from` created, in place of the org's. */
  function drawing(from: string, over: Record<string, unknown> = {}): Record<string, unknown> {
    const document = fileWith(['resources', 'contacts', 'relations', 0, 'parents'], {
      from,
      ...over,
    });
    return edited(document, ['resources', 'contacts', 'dependsOn'], undefined);
  }

  it('keeps the relation apart from the template, as a draw, the dependency it implies in place', () => {
    const read = checked(drawing('accounts.Account', { limit: 5 }));
    const contacts = read.runs['contacts'];

    expect(read.order).toEqual(['accounts', 'contacts']);
    expect(contacts?.kind === 'seed' ? contacts.template.relations : 'not a seed').toEqual([]);
    expect(contacts?.kind === 'seed' ? contacts.draws : 'not a seed').toEqual([
      {
        at: 0,
        relation: {
          childObject: 'Contact',
          lookupField: 'AccountId',
          parentObject: 'Account',
          distribution: { mode: 'perParent', count: 3 },
        },
        from: 'accounts',
        limit: 5,
      },
    ]);
    // Implied by the draw: what it draws from runs first, and is taken back after it.
    expect(resolved(drawing('accounts.Account')).resources[1]?.dependsOn).toEqual(['accounts']);
  });

  it('runs what a relation draws from first, whatever the file order', () => {
    const document = drawing('accounts.Account');
    const resources = document['resources'] as Record<string, unknown>;
    const reordered = {
      ...document,
      resources: { contacts: resources['contacts'], accounts: resources['accounts'] },
    };

    expect(checked(reordered).order).toEqual(['accounts', 'contacts']);
  });

  it('refuses a draw from no resource of the file, from itself, or of an object a seed resource does not write', () => {
    const at = 'resources.contacts.relations[0].parents.from';
    expect(refusedWith(drawing('acounts.Account'))).toEqual([
      `${at}: "acounts" is no resource of this file: name one of accounts, contacts`,
    ]);
    expect(refusedWith(drawing('contacts.Account'))).toEqual([
      `${at}: a relation draws its parents from the records another resource created: ` +
        "contacts's own are drawn by their object alone, without from",
    ]);
    // Positive control: accounts writes Account, the parents' object.
    expect(refusedWith(drawing('accounts.Account'))).toEqual([]);
    const assets = edited(
      drawing('accounts', { object: 'Asset' }),
      ['resources', 'contacts', 'relations', 0, 'lookup'],
      'Contact.AccountId',
    );
    expect(refusedWith(assets)).toEqual([
      `${at}: accounts writes no Asset records: it writes Account`,
    ]);
  });

  it('refuses a circle a draw closes, naming it', () => {
    const document = drawing('accounts.Account');
    edited(document, ['resources', 'accounts', 'dependsOn'], ['contacts']);

    expect(refusedWith(document)).toEqual([
      expect.stringContaining(
        'the resources depend on each other in a circle, accounts → contacts → accounts',
      ),
    ]);
  });

  it('holds the draw to what Seed holds a relation to, its parents read of the org standing in', () => {
    const document = drawing('accounts.Account');
    edited(document, ['resources', 'contacts', 'relations', 0, 'lookup'], 'Case.AccountId');

    expect(refusedWith(document)).toEqual([
      'resources.contacts.relations[0]: The relation on Case.AccountId fills an object the template does not write',
    ]);
  });

  it('chains a drawing resource’s fingerprint to what it draws from, and to the draw as the file gives it', () => {
    const before = fingerprintsOf(drawing('accounts.Account'));
    const accountsEdited = fingerprintsOf(
      edited(drawing('accounts.Account'), ['resources', 'accounts', 'objects', 0, 'count'], 21),
    );
    const limited = fingerprintsOf(drawing('accounts.Account', { limit: 5 }));

    expect(accountsEdited['contacts']).not.toBe(before['contacts']);
    expect(limited['contacts']).not.toBe(before['contacts']);
    expect(limited['accounts']).toBe(before['accounts']);
  });
});

describe('a frozen resource in the file', () => {
  let project: string;
  let outside: string;
  beforeEach(() => {
    outside = mkdtempSync(join(tmpdir(), 'sandforge-env-file-frozen-'));
    project = join(outside, 'project');
    mkdirSync(join(project, '.git'), { recursive: true });
    mkdirSync(join(project, 'frozen'));
    writeFileSync(
      join(project, 'frozen', 'claims.frozen.json'),
      JSON.stringify({
        rootObject: 'Account',
        axes: [],
        edgeCases: [],
        identityKeys: { Account: ['Name'] },
        sasDir: '/home/someone/.sandforge-sas',
      }),
    );
  });
  afterEach(() => rmSync(outside, { recursive: true, force: true }));

  const DIGEST = `sha256:${'a'.repeat(64)}`;
  function withFrozen(over: Record<string, unknown> = {}): Record<string, unknown> {
    return fileWith(['resources', 'claims'], {
      kind: 'frozen',
      config: 'frozen/claims.frozen.json',
      dataset: { path: { env: 'CLAIMS_DATASET' }, version: '1.4.0', digest: DIGEST },
      ...over,
    });
  }
  function read(document: unknown, env: NodeJS.ProcessEnv) {
    return readEnvFile(document, project, { ...ENV, ...env }, { now: NOW });
  }

  it('reads its committed configuration, checked, without the folders the environment sets, and warns of them', () => {
    const result = checkEnvFile(withFrozen(), project, { now: NOW });
    if ('refusals' in result) throw new Error(result.refusals.map(refusalLine).join('\n'));

    expect(result.checked.runs['claims']).toEqual({
      kind: 'frozen',
      configFile: 'frozen/claims.frozen.json',
      config: {
        rootObject: 'Account',
        axes: [],
        edgeCases: [],
        identityKeys: { Account: ['Name'] },
      },
      dataset: { path: { env: 'CLAIMS_DATASET' }, version: '1.4.0', digest: DIGEST },
    });
    expect(result.checked.warnings.map(refusalLine)).toEqual([
      'resources.claims.config: frozen/claims.frozen.json gives sasDir, which the environment sets: the loads are kept beside the state, and the dataset is the one the file pins',
    ]);
    expect(result.checked.variables).toContainEqual({
      name: 'CLAIMS_DATASET',
      path: ['resources', 'claims', 'dataset', 'path'],
      resource: 'claims',
    });
  });

  it('refuses a configuration Frozen’s schema refuses, a key it does not name, and a secret in it', () => {
    const configure = (config: Record<string, unknown>) => {
      writeFileSync(join(project, 'frozen', 'claims.frozen.json'), JSON.stringify(config));
      const result = checkEnvFile(withFrozen(), project, { now: NOW });
      return 'refusals' in result ? result.refusals.map(refusalLine) : [];
    };

    expect(configure({ rootObject: 'Account', axes: [], edgeCases: [] })).toEqual([]);
    expect(configure({ rootObject: 'Account', axes: [], edgeCases: [], identitykeys: {} })).toEqual(
      [expect.stringContaining('frozen/claims.frozen.json is refused by Frozen')],
    );
    expect(configure({ axes: [], edgeCases: [] })).toEqual([
      expect.stringContaining("Frozen's configuration schema at rootObject"),
    ]);
    expect(configure({ rootObject: 'Account', axes: [], edgeCases: [], salt: 'x' })).toEqual([
      expect.stringContaining('holds a key shaped like a secret (salt) at salt'),
    ]);
  });

  it('reads its dataset’s path from the variable the file names, refusing it unset, not from the root, or inside the repository', () => {
    const dataset = join(outside, 'claims-dataset');
    const ok = read(withFrozen(), { CLAIMS_DATASET: dataset });
    if ('refusals' in ok) throw new Error(ok.refusals.map(refusalLine).join('\n'));
    expect(ok.resolved.resources.find((r) => r.name === 'claims')).toMatchObject({
      kind: 'frozen',
      dataset: { dir: dataset },
    });

    const refused = (env: NodeJS.ProcessEnv) => {
      const result = read(withFrozen(), env);
      return 'refusals' in result ? result.refusals.map(refusalLine) : [];
    };
    expect(refused({})).toEqual([
      "resources.claims.dataset.path: the variable CLAIMS_DATASET is not set: set it in the job's environment to the folder the dataset of claims was downloaded to",
    ]);
    expect(refused({ CLAIMS_DATASET: 'datasets/claims' })).toEqual([
      'resources.claims.dataset.path: the variable CLAIMS_DATASET holds datasets/claims, which is not a path from the root: give the folder of the dataset from the root',
    ]);
    expect(refused({ CLAIMS_DATASET: join(project, 'datasets', 'claims') })).toEqual([
      expect.stringContaining(
        `the dataset of claims, ${join(project, 'datasets', 'claims')}, is inside the repository ${project} that holds the file`,
      ),
    ]);
  });

  it('fingerprints it by its dataset’s digest and what the load writes by, never the dataset’s path', () => {
    const print = (document: unknown, env: NodeJS.ProcessEnv) => {
      const result = read(document, env);
      if ('refusals' in result) throw new Error(result.refusals.map(refusalLine).join('\n'));
      return result.resolved.resources.find((r) => r.name === 'claims')?.fingerprint;
    };
    const here = print(withFrozen(), { CLAIMS_DATASET: join(outside, 'a') });

    expect(print(withFrozen(), { CLAIMS_DATASET: join(outside, 'b') })).toBe(here);
    expect(
      print(
        withFrozen({
          dataset: {
            path: { env: 'CLAIMS_DATASET' },
            version: '1.4.0',
            digest: `sha256:${'b'.repeat(64)}`,
          },
        }),
        {
          CLAIMS_DATASET: join(outside, 'a'),
        },
      ),
    ).not.toBe(here);
  });
});

describe('a mask resource in the file', () => {
  /** The file with a masking set of contact points, and a mask resource of the contacts copied in. */
  const withMask = (
    resource: Record<string, unknown> = {},
    rules: unknown[] = [
      { fieldPattern: 'Contact.Email', ruleType: 'hash' },
      { fieldPattern: 'Contact.Phone', ruleType: 'mask', config: { maskKeepLast: 2 } },
    ],
  ): Record<string, unknown> => ({
    ...file(),
    masking: { 'contact-points': { rules } },
    resources: {
      ...(file()['resources'] as Record<string, unknown>),
      customers: {
        kind: 'mask',
        rules: 'contact-points',
        object: 'Contact',
        where: "LastName = 'Copied'",
        ...resource,
      },
    },
  });

  it('converts it into the rules sandforge-dataops --rules reads, named after its set', () => {
    const run = checked(withMask()).runs['customers'];

    expect(run).toEqual({
      kind: 'mask',
      source: { set: 'contact-points' },
      rules: {
        name: 'contact-points',
        rules: [
          { fieldPattern: 'Contact.Email', ruleType: 'hash' },
          { fieldPattern: 'Contact.Phone', ruleType: 'mask', config: { maskKeepLast: 2 } },
        ],
      },
      object: 'Contact',
      where: "LastName = 'Copied'",
    });
  });

  it('takes a template that ships by its id, its rules as it ships them, and refuses one that does not', () => {
    const run = checked(withMask({ rules: { template: 'tpl-gdpr-standard' } })).runs['customers'];

    expect(run?.kind === 'mask' && run.rules.name).toBe('GDPR Standard');
    expect(run?.kind === 'mask' && run.rules.rules).toEqual(
      expect.arrayContaining([{ fieldPattern: 'Contact.Email', ruleType: 'fake' }]),
    );
    expect(refusedWith(withMask({ rules: { template: 'tpl-gdpr-plus' } }))).toEqual([
      'resources.customers.rules.template: there is no DataOps template "tpl-gdpr-plus" that ships: there is tpl-gdpr-standard, tpl-ccpa-california, tpl-hipaa-health, tpl-sandbox-scrub, tpl-gdpr-complete',
    ]);
  });

  it('holds a masking set to the rules the DataOps panel saves', () => {
    // A field given two rules: which one masks it would be the second's, unseen.
    expect(
      refusedWith(
        withMask({}, [
          { fieldPattern: 'Contact.Email', ruleType: 'hash' },
          { fieldPattern: 'contact.email', ruleType: 'nullify' },
        ]),
      ),
    ).toEqual([
      'masking.contact-points.rules: refused by the rules the DataOps panel saves: A field has two rules',
    ]);
    expect(
      refusedWith(withMask({}, [{ fieldPattern: 'Contact.Title', ruleType: 'constant' }])),
    ).toEqual([
      'masking.contact-points.rules[0].config: refused by the rules the DataOps panel saves: A Constant rule needs the value it writes, 1 to 255 characters',
    ]);
  });

  it('refuses a rule set that masks nothing of its object, before any org is reached', () => {
    expect(refusedWith(withMask({ object: 'Lead', where: undefined }))).toEqual([
      'resources.customers.object: the rule set contact-points has no rule for Lead: a run would mask nothing. Name an object its rules mask, or give it a rule for this one',
    ]);
    // Negative control: Account takes the contact rules on its person accounts, as the script does.
    expect(refusedWith(withMask({ object: 'Account', where: undefined }))).toEqual([]);
  });

  it('refuses a relation drawing its parents from a mask resource, which creates no record', () => {
    const document = withMask();
    edited(document, ['resources', 'contacts', 'relations', 0, 'parents'], {
      from: 'customers.Contact',
    });
    edited(document, ['resources', 'contacts', 'dependsOn'], undefined);

    expect(refusedWith(document)).toEqual([
      'resources.contacts.relations[0].parents.from: customers is a mask resource, which creates no record: a relation draws its parents from the records a seed, a forge, a frozen or a replay resource created',
    ]);
  });

  it('warns of a masking set no mask resource names, and hands a masking the acceptance of its automation', () => {
    const document = withMask({ accept: { automation: true } });
    (document['masking'] as Record<string, unknown>)['unused'] = {
      rules: [{ fieldPattern: 'Lead.Email', ruleType: 'hash' }],
    };

    const read = checked(document);
    expect(read.warnings.map(refusalLine)).toEqual([
      'masking.unused: no mask resource names this rule set: nothing masks with it',
    ]);
    expect(read.runs['customers']).toMatchObject({ kind: 'mask', acceptAutomation: true });
  });

  it('lists what it masks, for validate: its object, or every one its rules name', () => {
    const every = checked(
      withMask({ object: undefined, where: undefined }, [
        { fieldPattern: 'Contact.Email', ruleType: 'hash' },
        { fieldPattern: 'Lead.Email', ruleType: 'hash' },
        { fieldPattern: 'Contact.Phone', ruleType: 'nullify' },
      ]),
    ).runs['customers'];
    const one = checked(withMask()).runs['customers'];

    expect(every !== undefined && objectsOfRun(every)).toEqual([
      { object: 'Contact' },
      { object: 'Lead' },
    ]);
    expect(one !== undefined && objectsOfRun(one)).toEqual([{ object: 'Contact' }]);
  });
});

describe('the lines a refusal is said in', () => {
  it('name the place in the file as it is written', () => {
    expect(pathText([])).toBe('the file');
    expect(pathText(['resources', 'accounts', 'objects', 0, 'count'])).toBe(
      'resources.accounts.objects[0].count',
    );
    expect(pathText(['resources', 'a b', 'x'])).toBe('resources["a b"].x');
  });

  it('write each object’s keys in one order, leave out what is undefined, and keep lists in order', () => {
    expect(canonicalJson({ b: [2, { d: 1, c: undefined }], a: 1 })).toBe('{"a":1,"b":[2,{"d":1}]}');
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
    expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]));
  });
});

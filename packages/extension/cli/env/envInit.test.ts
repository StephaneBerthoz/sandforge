import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  PREBUILT_SEED_TEMPLATES,
  envInitResultSchema,
  type EnvTargetKind,
} from '@sandforge/shared';
import { checkEnvFile, documentOf, type EnvFileChecked } from './envFile.js';
import { targetRefusal, type EnvTarget } from './envGuards.js';
import {
  INIT_ENV,
  INIT_TEMPLATE,
  initFileRefusal,
  initFileText,
  initLines,
  initResourceOf,
  initResultOf,
  initTemplateRefusal,
  noFileWords,
  writeInitFile,
} from './envInit.js';

const ORG = '00Dxx0000001234EAA';

const target = (kind: EnvTargetKind, host?: string): EnvTarget => ({
  alias: 'DEV',
  organizationId: ORG,
  kind,
  username: 'admin@example.com',
  ...(host !== undefined ? { host } : {}),
});

/** The text as validate reads it, failing on a refusal. */
function checked(text: string): EnvFileChecked {
  const read = documentOf(text);
  if (!('document' in read)) throw new Error(read.refusal);
  const file = checkEnvFile(read.document, resolve('/home/dev/project'));
  if (!('checked' in file)) throw new Error(JSON.stringify(file.refusals));
  return file.checked;
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-env-init-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('the first file', () => {
  it('is one seed resource of CRM Starter, for a scratch org and a Developer Edition, which its targets allow', () => {
    const text = initFileText(INIT_TEMPLATE);

    expect(text).toBe(
      [
        'version: 1',
        'name: demo-data',
        'resources:',
        '  crm:',
        '    kind: seed',
        '    template: prebuilt-crm-starter',
        '',
      ].join('\n'),
    );
    for (const kind of ['scratch', 'developer'] as const) {
      expect(initFileText(INIT_TEMPLATE, target(kind))).toBe(text);
      expect(targetRefusal(checked(text).file.targets, target(kind))).toBeUndefined();
    }
  });

  it('lists the sandbox it is made for by its My Domain, else by its Organization Id, and lets no other through', () => {
    const uat = target('sandbox', 'acme--uat.sandbox.my.salesforce.com');
    const byDomain = initFileText(INIT_TEMPLATE, uat);
    expect(byDomain).toContain(
      'targets:\n  kinds: [scratch, developer, sandbox]\n  sandboxes:\n    - { myDomain: acme--uat }\nresources:\n',
    );
    expect(targetRefusal(checked(byDomain).file.targets, uat)).toBeUndefined();

    const byId = initFileText(INIT_TEMPLATE, target('sandbox'));
    expect(byId).toContain(`  sandboxes:\n    - ${ORG}\n`);
    expect(targetRefusal(checked(byId).file.targets, target('sandbox'))).toBeUndefined();
    expect(
      targetRefusal(checked(byId).file.targets, {
        ...target('sandbox'),
        organizationId: '00Dxx0000005678EAA',
      })?.code,
    ).toBe('NOT_LISTED');
  });

  it.each(PREBUILT_SEED_TEMPLATES.map((template) => template.id))(
    'is a file validate accepts for %s',
    (id) => {
      const { file } = checked(initFileText(id));

      expect(file.name).toBe(INIT_ENV);
      expect(Object.keys(file.resources)).toEqual([initResourceOf(id)]);
    },
  );

  it('refuses a template Seed does not ship, naming those it does', () => {
    expect(initTemplateRefusal(INIT_TEMPLATE)).toBeUndefined();
    const refused = initTemplateRefusal('crm');
    expect(refused).toContain('--template crm names no built-in Seed template');
    for (const template of PREBUILT_SEED_TEMPLATES) expect(refused).toContain(template.id);
  });
});

describe('writing it', () => {
  it('writes a file that is not there, and never over one that is', () => {
    const file = join(dir, 'sandforge.yaml');
    expect(initFileRefusal(file)).toBeUndefined();
    expect(writeInitFile(file, 'first\n')).toBeUndefined();
    expect(readFileSync(file, 'utf8')).toBe('first\n');

    writeFileSync(file, 'mine\n');
    expect(initFileRefusal(file)?.code).toBe('FILE_EXISTS');
    expect(writeInitFile(file, 'second\n')).toEqual({
      code: 'FILE_EXISTS',
      message:
        `${file} is there already, and init never writes over a file: plan that one, or give ` +
        '--file to write another. Nothing was written.',
    });
    expect(readFileSync(file, 'utf8')).toBe('mine\n');
  });

  it('says to create the folder of a file when it is not there, in place of a file error of Node’s', () => {
    const folder = join(dir, 'gone');
    const file = join(folder, 'sandforge.yaml');

    expect(initFileRefusal(file)).toEqual({
      code: 'FILE_UNWRITTEN',
      message:
        `${file} cannot be written: its folder ${folder} is not there. Create the folder, then ` +
        'run the same line again. Nothing was written.',
    });
    expect(writeInitFile(file, 'first\n')).toEqual(initFileRefusal(file));
    expect(existsSync(folder)).toBe(false);
  });

  it('says in the system’s words why any other file cannot be written', () => {
    // A file where the folder should be: created or not, nothing goes under it.
    const folder = join(dir, 'taken');
    writeFileSync(folder, 'a file\n');
    const file = join(folder, 'sandforge.yaml');

    const refused = writeInitFile(file, 'first\n');

    expect(refused?.code).toBe('FILE_UNWRITTEN');
    expect(refused?.message).toContain(`${file} cannot be written: `);
    expect(refused?.message).not.toContain('Create the folder');
    expect(readFileSync(folder, 'utf8')).toBe('a file\n');
  });
});

describe('what it says', () => {
  const file = resolve('/home/dev/project/sandforge.yaml');

  it('names the file, what it holds and the line that plans it, and answers the same with --json', () => {
    const result = initResultOf(file, INIT_TEMPLATE, 'sandforge env plan --org <alias>');

    expect(envInitResultSchema.parse(result)).toEqual({
      file,
      env: 'demo-data',
      resource: 'crm',
      template: 'prebuilt-crm-starter',
      next: 'sandforge env plan --org <alias>',
    });
    expect(initLines(result)).toEqual([
      `wrote ${file}: the environment demo-data, its resource crm filled from Seed's built-in template prebuilt-crm-starter`,
      'next, writing nothing: sandforge env plan --org <alias>',
    ]);
  });

  it('says how the file lists a sandbox, and what a refresh does to it', () => {
    const plan = 'sandforge env plan --org DEV';
    const byDomain = initResultOf(
      file,
      INIT_TEMPLATE,
      plan,
      target('sandbox', 'acme--uat.sandbox.my.salesforce.com'),
    );
    expect(envInitResultSchema.parse(byDomain)).toMatchObject({
      org: { alias: 'DEV', kind: 'sandbox' },
      listed: { myDomain: 'acme--uat' },
    });
    expect(initLines(byDomain)[1]).toBe(
      'it lists DEV by its My Domain acme--uat, which a refresh keeps',
    );

    const byId = initResultOf(file, INIT_TEMPLATE, plan, target('sandbox'));
    expect(envInitResultSchema.parse(byId).listed).toEqual({ organizationId: ORG });
    expect(initLines(byId)[1]).toBe(
      `it lists DEV by its Organization Id ${ORG}, which a refresh changes: list it again after one`,
    );
    expect(initResultOf(file, INIT_TEMPLATE, plan, target('developer'))).not.toHaveProperty(
      'listed',
    );
  });

  it('says of a file that is not there where it looked, how to write one, and how to name another', () => {
    expect(noFileWords(file, false, 'sandforge env init')).toBe(
      `There is no sandforge.yaml in ${resolve('/home/dev/project')}. To read one from another ` +
        'folder, name it with --file. To write a first one there: sandforge env init',
    );
    expect(noFileWords(file, true, 'sandforge env init --file x')).toBe(
      `There is no file ${file}. To write a first one there: sandforge env init --file x`,
    );
    expect(noFileWords(file, false)).not.toContain('init');
  });
});

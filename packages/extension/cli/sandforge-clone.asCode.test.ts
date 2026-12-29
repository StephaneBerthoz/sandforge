import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  FORGE_DEFAULT_ANONYMIZATION_RULES,
  envForgeResourceSchema,
  forgeAsCode,
  type ForgeConfig,
  type ForgeRunToCode,
} from '@sandforge/shared';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));

import { choicesLines, parseArgs, readChoicesFile, wholeOrgRunConfig } from './sandforge-clone';
import { forgeRunOfResource } from './env/kinds/forge';

/*
 * A run of the panel, copied as the line that clones it again: the command
 * line reads it as the run went — its anonymization and its mode, its
 * sample, its owners and the choices Review made — and a template saved from
 * a run in the mode everything runs in that mode.
 */

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

const RECORD = '001000000000001AAA';

let dir: string;
let stderr: string;

/** The path of a file holding `content`, written for the test. */
function fileOf(name: string, content: unknown): string {
  const path = join(dir, name);
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content), 'utf8');
  return path;
}

/** A template the panel exported, of a record, saved from a run in `mode`. */
function template(config: Partial<ForgeConfig>): unknown {
  return {
    id: 'tpl-1',
    name: 'Accounts',
    description: '',
    config: {
      inputMode: 'record',
      recordId: RECORD,
      depth: 'direct',
      anonymizePII: true,
      skipEmpty: true,
      batchSize: 'auto',
      ...config,
    },
    anonymization: {
      rules: {},
      fields: [{ objectApiName: 'Contact', fieldNames: ['FirstName', 'Birthdate'] }],
    },
    objectCount: 1,
    recordCount: 1,
    createdAt: '2026-10-01T08:00:00.000Z',
    lastUsedAt: '2026-10-01T08:00:00.000Z',
  };
}

/** The words of a copied line after `npx sandforge clone`, each read back as a shell reads it. */
function wordsOf(line: string): string[] {
  const words = [...line.matchAll(/"((?:\\.|[^"\\])*)"|(\S+)/g)].map(
    (match) => match[2] ?? (match[1] ?? '').replace(/\\(["\\])/g, '$1'),
  );
  expect(words.slice(0, 3)).toEqual(['npx', 'sandforge', 'clone']);
  return words.slice(3);
}

/** A run of the panel to copy, between the two aliases. */
function runOf(config: Partial<ForgeConfig>): ForgeRunToCode {
  return {
    config: {
      inputMode: 'org',
      depth: 'all',
      sourceOrgId: 'org-src',
      targetOrgId: 'org-tgt',
      anonymizePII: true,
      skipEmpty: true,
      batchSize: 'auto',
      ...config,
    },
    template: { fileName: 'forge-template-account.json', id: 'tpl-1' },
    source: 'uat',
    target: 'dev-1',
    name: 'Account',
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  dir = mkdtempSync(join(tmpdir(), 'sandforge-as-code-'));
  stderr = '';
  vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
    throw new ExitCalled(typeof code === 'number' ? code : undefined);
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stderr += String(chunk);
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe('a template saved from a run in the mode everything', () => {
  it('runs in that mode, as the run did, with no flag and no variable', () => {
    const path = fileOf('tpl.json', template({ anonymizationMode: 'everything' }));

    const args = parseArgs(
      ['node', 'sandforge-clone.ts', '--source', 'S', '--target', 'T', '--template', path],
      {},
    );

    expect(stderr).toBe('');
    expect(args).toMatchObject({ anonymize: true, anonymizationMode: 'everything' });
  });

  it('anonymizes nothing when the run turned its switch off in the mode', () => {
    const path = fileOf(
      'tpl.json',
      template({ anonymizePII: false, anonymizationMode: 'everything' }),
    );

    const args = parseArgs(
      ['node', 'sandforge-clone.ts', '--source', 'S', '--target', 'T', '--template', path],
      {},
    );

    expect(args).toMatchObject({ anonymize: false, anonymizationMode: 'standard' });
  });

  it('is copied as a resource sandforge env runs in that mode, which hands the clone no variable', () => {
    const code = forgeAsCode(
      runOf({
        inputMode: 'record',
        depth: 'direct',
        recordId: RECORD,
        anonymizationMode: 'everything',
      }),
    );
    if (code?.resource === undefined) throw new Error('no resource');
    fileOf('forge-template-account.json', template({ anonymizationMode: 'everything' }));
    const converted = forgeRunOfResource(
      'qa',
      code.resource.name,
      envForgeResourceSchema.parse(code.resource.keys),
      dir,
      new Date('2026-12-03T08:00:00Z'),
    );
    if (!('run' in converted)) throw new Error(JSON.stringify(converted.refusals));
    const path = fileOf('env-template.json', converted.run.template);

    const args = parseArgs(
      ['node', 'sandforge-clone.ts', '--source', 'S', '--target', 'T', '--template', path],
      {},
    );

    expect(args).toMatchObject({ anonymize: true, anonymizationMode: 'everything' });
  });

  it('is copied as a line the command line runs in that mode', () => {
    const code = forgeAsCode(
      runOf({
        inputMode: 'record',
        depth: 'direct',
        recordId: RECORD,
        anonymizationMode: 'everything',
      }),
    );
    const words = wordsOf(code?.line ?? '');
    const path = fileOf(
      'forge-template-account.json',
      template({ anonymizationMode: 'everything' }),
    );
    words[words.indexOf('--template') + 1] = path;

    const args = parseArgs(['node', 'sandforge-clone.ts', ...words], {});

    expect(args).toMatchObject({ record: RECORD, dryRun: true, anonymizationMode: 'everything' });
  });
});

describe('the line of a clone of the whole org', () => {
  it('anonymizes as the panel run did in the standard mode, from a source that is no production org', () => {
    const args = parseArgs(
      ['node', 'sandforge-clone.ts', ...wordsOf(forgeAsCode(runOf({}))?.line ?? '')],
      {},
    );

    expect(args).toMatchObject({
      anonymize: true,
      anonymizeGiven: true,
      anonymizationMode: 'standard',
    });
  });

  it('clones as the panel run did: its mode, sample, owners and the choices its file holds', () => {
    const sample = {
      withinMB: 250,
      seed: 7,
      draw: 'recent' as const,
      window: { field: 'CreatedDate' as const, from: '2025-01-01T00:00:00Z' },
      rootWhere: { Case: "Status = 'Open'" },
      strata: ['RecordTypeId'],
      parents: 'required' as const,
      children: 'all' as const,
      whole: ['Product2'],
      floor: 0,
    };
    const choices = {
      excludedObjects: ['Task'],
      ownerMappings: { '005000000000001AAA': '005000000000101AAA' },
      objectSoqlFilters: { Contact: 'Email != null' },
      fieldExclusions: { Account: ['Description'] },
      fieldMappings: { Account: { Region__c: 'Area__c' } },
      picklistValueMappings: [{ object: 'Case', field: 'Origin', from: 'Fax', to: 'Phone' }],
      ignoredGaps: ['validation_rule|Contact|||Phone_Format'],
    };
    const code = forgeAsCode(
      runOf({
        anonymizationMode: 'everything',
        keepContactPoints: true,
        owners: 'me',
        sample,
        ...choices,
      }),
    );
    if (code?.choices === undefined) throw new Error('no choices file');
    const words = wordsOf(code.line);
    words[words.indexOf('--config') + 1] = fileOf(code.choices.fileName, code.choices.content);

    const args = parseArgs(['node', 'sandforge-clone.ts', ...words], {});
    const config = wholeOrgRunConfig(args);

    expect(stderr).toBe('');
    expect(config).toMatchObject({
      inputMode: 'org',
      depth: 'all',
      anonymizePII: true,
      anonymizationMode: 'everything',
      keepContactPoints: true,
      owners: 'me',
      dryRun: true,
      ...choices,
    });
    const drawn = { ...config.sample };
    delete drawn.maxTotal;
    expect(drawn).toEqual(sample);
  });

  it('anonymizes by the methods the panel run chose, and copies the fields it left as they were', () => {
    const rules = { ...FORGE_DEFAULT_ANONYMIZATION_RULES, email: 'hash', other: 'fake' } as const;
    const fieldsAsRead = { Contact: ['Title'] };
    const code = forgeAsCode({ ...runOf({}), anonymization: { rules, fieldsAsRead } });
    if (code?.choices === undefined) throw new Error('no choices file');
    const words = wordsOf(code.line);
    const file = fileOf(code.choices.fileName, code.choices.content);
    words[words.indexOf('--config') + 1] = file;

    const args = parseArgs(['node', 'sandforge-clone.ts', ...words], {});

    expect(stderr).toBe('');
    expect(args).toMatchObject({ anonymize: true, anonymizationRules: rules, fieldsAsRead });
    expect(choicesLines(args)).toEqual([
      `choices from --config ${file}, the flags over it:`,
      '  methods: email hash, phone mask, name fake, address fake, ssn_id redact, financial hash, other fake',
      '  personal fields copied as they are: Contact.Title',
    ]);
  });

  it('anonymizes when its file says how, and refuses a line that says not to', () => {
    const file = fileOf('choices.json', { anonymization: { rules: { email: 'hash' } } });
    const line = ['--source', 'S', '--target', 'T', '--depth', 'all', '--config', file];
    const parsed = (...more: string[]) =>
      parseArgs(['node', 'sandforge-clone.ts', ...line, ...more], {});

    expect(parsed()).toMatchObject({
      anonymize: true,
      anonymizeGiven: true,
      anonymizationRules: { email: 'hash' },
    });
    expect(() => parsed('--no-anonymize')).toThrow(ExitCalled);
    expect(stderr).toContain('--no-anonymize and the anonymization of --config do not go together');
  });

  it('refuses a file that names a method or a category there is none of', () => {
    for (const anonymization of [
      { rules: { email: 'scramble' } },
      { rules: { mood: 'fake' } },
      { methods: {} },
      { fieldsAsRead: { Contact: ['Title; DROP'] } },
    ]) {
      const read = readChoicesFile('--config', JSON.stringify({ anonymization }));
      expect(read, JSON.stringify(anonymization)).toHaveProperty('refusal');
    }
  });

  it('copies personal data where the panel run did, from a template and a production source', () => {
    const code = forgeAsCode(
      runOf({ inputMode: 'record', depth: 'direct', recordId: RECORD, anonymizePII: false }),
    );
    const words = wordsOf(code?.line ?? '');
    words[words.indexOf('--template') + 1] = fileOf('t.json', template({ anonymizePII: false }));

    const args = parseArgs(['node', 'sandforge-clone.ts', ...words], {});

    expect(args).toMatchObject({ anonymize: false, anonymizeGiven: true });
  });

  it('asks for the files, the mute and the checkpoint of the run, the files never with a sample', () => {
    const settings = {
      files: { maxFileSizeMB: 25, acceptedAsIs: true },
      muteAutomation: true,
      checkpointFirst: true,
    };
    const record = { inputMode: 'record', depth: 'direct', recordId: RECORD } as const;
    const parsed = (config: Partial<ForgeConfig>) => {
      const words = wordsOf(forgeAsCode({ ...runOf(config), ...settings })?.line ?? '');
      const at = words.indexOf('--template');
      if (at !== -1) words[at + 1] = fileOf('forge-template-account.json', template({}));
      return parseArgs(['node', 'sandforge-clone.ts', ...words], {});
    };

    for (const config of [{}, record]) {
      expect(parsed(config)).toMatchObject({ ...settings, checkpointFirst: {} });
    }
    // A sample goes without the files, which its line is refused with.
    const sampled = parsed({ sample: {} });
    expect(sampled).toMatchObject({ muteAutomation: true, checkpointFirst: {} });
    expect(sampled.files).toBeUndefined();
    expect(stderr).toBe('');
  });

  it('lets a run past 10 000 records be written again, sampled or not', () => {
    // The command line holds a clone to 10 000 records unless told, the draw
    // of a sample among them: the panel holds neither.
    for (const sample of [undefined, { withinMB: 250 }]) {
      const line = forgeAsCode({ ...runOf({ sample }), recordCount: 41_250 })?.line ?? '';

      const args = parseArgs(['node', 'sandforge-clone.ts', ...wordsOf(line)], {});

      expect(stderr).toBe('');
      expect(args.maxTotal).toBeGreaterThanOrEqual(41_250);
      expect(wholeOrgRunConfig(args).sample?.maxTotal).toBe(sample ? args.maxTotal : undefined);
    }
  });
});

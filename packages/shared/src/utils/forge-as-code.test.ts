import { describe, expect, it } from 'vitest';
import { envFileSchema, envForgeResourceSchema } from '../schemas/env.schema';
import type { ForgeConfig } from '../types/forge.types';
import { forgeAsCode, type ForgeRunToCode } from './forge-as-code';

/** A run of the panel: one record and what hangs from it. */
function config(overrides: Partial<ForgeConfig> = {}): ForgeConfig {
  return {
    inputMode: 'record',
    recordId: '001000000000001AAA',
    depth: 'custom',
    customDepth: 3,
    sourceOrgId: 'org-src',
    targetOrgId: 'org-tgt',
    anonymizePII: true,
    skipEmpty: true,
    batchSize: 'auto',
    ...overrides,
  };
}

function run(overrides: Partial<ForgeConfig> = {}): ForgeRunToCode {
  return {
    config: config(overrides),
    template: { fileName: 'forge-template-account.json', id: 'tpl-1' },
    source: 'uat',
    target: 'dev-1',
    name: 'Account',
  };
}

/** The file a person writes around the copied resource, as the file's schema reads it. */
function asFile(keys: Record<string, unknown>, name = 'account'): unknown {
  return {
    version: 1,
    name: 'case-flow',
    orgs: { source: { alias: { env: 'SANDFORGE_SOURCE_ALIAS' } } },
    resources: { [name]: keys },
  };
}

describe('forgeAsCode', () => {
  it('clones one record again from its template, as a dry run between the two aliases', () => {
    const code = forgeAsCode(run());
    expect(code?.line).toBe(
      'npx sandforge clone --dry-run --source uat --target dev-1 ' +
        '--record 001000000000001AAA --template forge-template-account.json',
    );
    expect(code?.readsTemplate).toBe(true);
    expect(code?.resource.keys).toEqual({
      kind: 'forge',
      source: 'source',
      record: { id: '001000000000001AAA' },
      template: { file: 'forge-template-account.json', id: 'tpl-1' },
    });
    expect(code?.yaml).toContain(
      'orgs:\n  source:\n    alias:\n      env: "SANDFORGE_SOURCE_ALIAS"',
    );
  });

  it('clones the records a query chose, held to the most it takes', () => {
    const code = forgeAsCode(
      run({
        inputMode: 'soql',
        recordId: undefined,
        soqlQuery: "SELECT Id FROM Account WHERE Industry = 'Energy' ORDER BY Name LIMIT 20",
        queryScope: 'records',
        maxRoots: 20,
      }),
    );
    expect(code?.line).toBe(
      'npx sandforge clone --dry-run --source uat --target dev-1 ' +
        '--query "SELECT Id FROM Account WHERE Industry = \'Energy\' ORDER BY Name LIMIT 20" ' +
        '--max-roots 20 --template forge-template-account.json',
    );
    expect(code?.resource.keys['records']).toEqual({
      object: 'Account',
      where: "Industry = 'Energy'",
      orderBy: 'Name',
      limit: 20,
    });
  });

  it('clones a table whole under its condition', () => {
    const code = forgeAsCode(
      run({
        inputMode: 'soql',
        recordId: undefined,
        soqlQuery: "SELECT Id FROM Account WHERE Type = 'Customer'",
        queryScope: 'tables',
      }),
    );
    expect(code?.line).toContain('--object Account --where "Type = \'Customer\'"');
    expect(code?.resource.keys['tables']).toEqual([
      { object: 'Account', where: "Type = 'Customer'" },
    ]);
  });

  it('clones the whole org with no template, saying whether it anonymizes and keeps contact points', () => {
    const kept = forgeAsCode(
      run({ inputMode: 'org', depth: 'all', anonymizePII: false, keepContactPoints: true }),
    );
    expect(kept?.line).toBe(
      'npx sandforge clone --dry-run --source uat --target dev-1 --depth all --no-anonymize ' +
        '--keep-contact-points',
    );
    expect(kept?.readsTemplate).toBe(false);
    expect(kept?.resource.keys).toEqual({
      kind: 'forge',
      source: 'source',
      depth: 'all',
      keepContactPoints: true,
    });
    const everything = forgeAsCode(
      run({ inputMode: 'org', depth: 'all', anonymizationMode: 'everything' }),
    );
    expect(everything?.line).toContain('--depth all --anonymize-everything');
    expect(everything?.resource.keys['anonymize']).toEqual({ rules: {} });
  });

  it('gives nothing for a run that names nothing it cloned from', () => {
    expect(forgeAsCode(run({ recordId: undefined }))).toBeUndefined();
  });

  it('gives a resource, and a file around it, that the schema of sandforge.yaml takes', () => {
    const runs = [
      run(),
      run({
        inputMode: 'soql',
        recordId: undefined,
        soqlQuery: 'SELECT Id FROM Case',
        queryScope: 'records',
      }),
      run({
        inputMode: 'soql',
        recordId: undefined,
        soqlQuery: 'SELECT Id FROM Case',
        queryScope: 'tables',
      }),
      run({ inputMode: 'org', depth: 'all' }),
    ];
    for (const each of runs) {
      const code = forgeAsCode(each);
      if (code === undefined) throw new Error('no code');
      expect(envForgeResourceSchema.safeParse(code.resource.keys).error).toBeUndefined();
      expect(
        envFileSchema.safeParse(asFile(code.resource.keys, code.resource.name)).error,
      ).toBeUndefined();
    }
  });
});

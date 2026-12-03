import { describe, expect, it } from 'vitest';
import { syncConfigSchema } from '../schemas/sync-config.schema';
import {
  SYNC_CONFIG_FILE_KEYS,
  SYNC_CONFIG_FILE_MAX_CHARS,
  readSyncConfigFile,
  syncConfigFileLine,
  syncConfigFileName,
  syncConfigFileOf,
  syncConfigFileText,
  syncConfigFromFile,
} from './sync-config-file';

/** A configuration as the Sync page saves one, between two orgs of the editor's registry. */
function saved(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'cfg-1',
    name: 'Accounts and contacts',
    description: '',
    sourceOrgId: '00000000-0000-4000-8000-000000000001',
    targetOrgId: '00000000-0000-4000-8000-000000000002',
    direction: 'source_to_target',
    mode: 'delta',
    objects: [{ objectApiName: 'Account', fieldMappings: [], transformRules: [], batchSize: 200 }],
    conflictStrategy: 'source_wins',
    enableRollback: false,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-02T10:00:00.000Z',
    ...extra,
  };
}

describe('SYNC_CONFIG_FILE_KEYS', () => {
  it('names every key the configuration schema names, the id and the choice to anonymize, the restore-point flag aside', () => {
    expect([...SYNC_CONFIG_FILE_KEYS].sort()).toEqual(
      ['id', 'anonymize', ...Object.keys(syncConfigSchema.shape)]
        .filter((key, at, all) => all.indexOf(key) === at)
        .filter((key) => key !== 'enableRollback')
        .sort(),
    );
  });

  it('leaves the restore-point flag out of the file, which the schema reads back as false', () => {
    const text = syncConfigFileText(saved({ enableRollback: false }));
    expect(text).not.toContain('enableRollback');
    expect(syncConfigSchema.shape.enableRollback.parse(undefined)).toBe(false);
  });
});

describe('syncConfigFileOf', () => {
  it('writes the orgs as their roles, source and target, never the ids the editor gave them', () => {
    const file = syncConfigFileOf(saved());
    expect(file['sourceOrgId']).toBe('source');
    expect(file['targetOrgId']).toBe('target');
    expect(JSON.stringify(file)).not.toContain('00000000-0000-4000-8000');
  });

  it('keeps the id its watermarks are kept under, and leaves out the dates the editor saved it at', () => {
    const file = syncConfigFileOf(saved());
    expect(file['id']).toBe('cfg-1');
    expect(file).not.toHaveProperty('createdAt');
    expect(file).not.toHaveProperty('updatedAt');
  });

  it("keeps the configuration's own choice to anonymize, either way", () => {
    expect(syncConfigFileOf(saved({ anonymize: false }))['anonymize']).toBe(false);
    expect(syncConfigFileOf(saved({ anonymize: true }))['anonymize']).toBe(true);
    expect(syncConfigFileOf(saved())).not.toHaveProperty('anonymize');
  });

  it('writes no key a configuration does not hold: no salt goes into a file handed on', () => {
    const text = syncConfigFileText(saved({ salt: 'team-salt', anonymizationSalt: 'x', extra: 1 }));
    expect(text).not.toContain('salt');
    expect(text).not.toContain('team-salt');
    expect(text).not.toContain('extra');
  });

  it('keeps the options a configuration holds: delta, deletions, files, contact points', () => {
    const file = syncConfigFileOf(
      saved({
        propagateDeletes: true,
        files: { maxFileSizeMB: 10, maxRunMB: 100 },
        keepContactPoints: true,
      }),
    );
    expect(file).toMatchObject({
      mode: 'delta',
      propagateDeletes: true,
      files: { maxFileSizeMB: 10, maxRunMB: 100 },
      keepContactPoints: true,
    });
  });
});

describe('syncConfigFileText', () => {
  it('is indented JSON with a line feed at its end, which reads back as the file', () => {
    const text = syncConfigFileText(saved());
    expect(text.endsWith('}\n')).toBe(true);
    expect(JSON.parse(text)).toEqual(syncConfigFileOf(saved()));
  });
});

describe('syncConfigFileName', () => {
  it('names the file after the configuration, with the suffix its readers know it by', () => {
    expect(syncConfigFileName('Accounts and contacts')).toBe(
      'accounts-and-contacts.sandforge-sync.json',
    );
    expect(syncConfigFileName('###')).toBe('sync.sandforge-sync.json');
  });
});

describe('readSyncConfigFile', () => {
  it('reads an exported file back, a byte-order mark before it', () => {
    const reading = readSyncConfigFile(String.fromCharCode(0xfeff) + syncConfigFileText(saved()));
    expect(reading).toEqual({ ok: true, config: syncConfigFileOf(saved()) });
  });

  it('says why a file is not a configuration: not JSON, no name or objects, too large', () => {
    expect(readSyncConfigFile('{')).toEqual({ ok: false, reason: 'not_json' });
    expect(readSyncConfigFile('[]')).toEqual({ ok: false, reason: 'not_config' });
    expect(readSyncConfigFile('{"name":"x"}')).toEqual({ ok: false, reason: 'not_config' });
    expect(readSyncConfigFile(' '.repeat(SYNC_CONFIG_FILE_MAX_CHARS + 1))).toEqual({
      ok: false,
      reason: 'too_large',
    });
  });
});

describe('syncConfigFromFile', () => {
  const orgs = { sourceOrgId: 'org-a', targetOrgId: 'org-b' };

  it('runs between the two orgs picked, whatever orgs the file names', () => {
    const config = syncConfigFromFile(syncConfigFileOf(saved()), orgs, () => 'new-id');
    expect(config).toMatchObject({ id: 'cfg-1', sourceOrgId: 'org-a', targetOrgId: 'org-b' });
    const other = syncConfigFromFile(saved(), orgs, () => 'new-id');
    expect(other).toMatchObject({ sourceOrgId: 'org-a', targetOrgId: 'org-b' });
  });

  it('gives a file that names no id one of its own', () => {
    const unnamed: Record<string, unknown> = { ...saved(), id: undefined };
    expect(syncConfigFromFile(unnamed, orgs, () => 'new-id')['id']).toBe('new-id');
  });

  it('takes no key a configuration does not hold from the file', () => {
    const config = syncConfigFromFile(saved({ salt: 's' }), orgs, () => 'new-id');
    expect(config).not.toHaveProperty('salt');
  });
});

describe('syncConfigFileLine', () => {
  it('runs the file as a dry run between the two aliases, kept in the project between runs', () => {
    expect(syncConfigFileLine('accounts-and-contacts.sandforge-sync.json', 'uat', 'dev one')).toBe(
      'npx sandforge sync --dry-run --source uat --target "dev one" ' +
        '--config-file accounts-and-contacts.sandforge-sync.json --store .sandforge/sync',
    );
  });

  it('anonymizes everything on the command line as the editor does, its mode everything', () => {
    // The file of a configuration that follows the mode says nothing of it,
    // and the command line runs standard: the line has to carry the mode.
    expect(syncConfigFileLine('accounts.sandforge-sync.json', 'uat', 'dev', 'everything')).toBe(
      'npx sandforge sync --dry-run --source uat --target dev ' +
        '--config-file accounts.sandforge-sync.json --store .sandforge/sync --anonymize-everything',
    );
    expect(
      syncConfigFileLine('accounts.sandforge-sync.json', 'uat', 'dev', 'standard'),
    ).not.toMatch(/anonymize/);
  });
});

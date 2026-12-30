import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import type { SyncConfig, SyncExecutionResult } from '@sandforge/shared';
import type { SyncOrchestratorDeps } from '../src/modules/sync/SyncOrchestrator.js';
import { MemoryRemovalOrg } from '../src/test/memoryRemovalOrg.js';
import { SYNC_RUNS_DIR, readRunFile } from '../src/modules/sync/SyncRunCreations.js';
import { readOrgInventory } from '../src/modules/audit/orgInventory.js';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({ alias })),
  makeConn: vi.fn(),
}));
vi.mock('../src/modules/forge/ForgeRunRemoval.js', async (original) => ({
  ...(await original<typeof import('../src/modules/forge/ForgeRunRemoval.js')>()),
  removalOrg: vi.fn(),
}));
// What the target runs as a removal writes, as it reads it: nothing.
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(() => ({
    read: async () => ({ objectsRead: [], objects: [], unread: [] }),
  })),
}));

/** What the engine does with the run the command hands it. */
const engine = vi.hoisted(() => ({
  run: undefined as
    | undefined
    | ((deps: SyncOrchestratorDeps, config: SyncConfig) => Promise<SyncExecutionResult>),
}));
vi.mock('../src/modules/sync/SyncOrchestrator.js', () => ({
  SyncOrchestrator: vi.fn(function (this: unknown, deps: SyncOrchestratorDeps) {
    return {
      execute: (config: SyncConfig) => {
        if (!engine.run) throw new Error('no engine run set');
        return engine.run(deps, config);
      },
    };
  }),
}));

import { makeConn } from './sfSession.js';
import { removalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import { main as audit } from './sandforge-audit.js';
import { main as sync, savedConfigStore } from './sandforge-sync.js';
import { typedWord } from './invocation.js';

/**
 * `audit --left` of a Sync run of a saved configuration kept in a store of
 * its own (`--config-file … --store <dir>`): the line that takes it back
 * names that store, and run as it is, it takes the run back and tells the
 * configuration what it took. Run for real, the line named no store: the
 * removal it gave left the links of the records it deleted in the store, and
 * a later delta run could point a lookup at one of them.
 */

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const ORG_ID = '00D000000000002AAA';
const A1 = fakeId('001', 1);

/** The configuration the run is of, as the panel saves one. */
const SAVED = {
  id: 'cfg-accounts',
  name: 'Accounts',
  description: '',
  sourceOrgId: 'SRC',
  targetOrgId: 'TGT',
  direction: 'source_to_target',
  mode: 'delta',
  objects: [
    {
      objectApiName: 'Account',
      operation: 'upsert',
      externalIdField: 'Ext_Id__c',
      fieldMappings: [],
      transformRules: [],
      excludedFields: [],
      addOnFields: [],
      insertOrder: 0,
    },
  ],
  conflictStrategy: 'source_wins',
  enableRollback: false,
};

const WATERMARK = {
  sourceOrgId: 'SRC',
  targetOrgId: 'TGT',
  objectApiName: 'Account',
  watermark: '2026-10-14T08:00:00.000Z',
  fingerprint: 'a'.repeat(64),
  recordedAt: '2026-10-14T08:01:00.000Z',
};

const runsDir = (): string => join(process.env['SANDFORGE_JOURNAL_DIR'] ?? '', SYNC_RUNS_DIR);

describe('audit --left, of a Sync run of a configuration kept in a store of its own', () => {
  let dir: string;
  let store: string;
  let config: string;
  let stdout: string;
  let stderr: string;
  let org: MemoryRemovalOrg;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-audit-sync-store-'));
    // A folder a shell would split: the line quotes it.
    store = join(dir, 'kept elsewhere');
    config = join(dir, 'accounts.json');
    writeFileSync(config, JSON.stringify(SAVED));
    rmSync(runsDir(), { recursive: true, force: true });
    org = new MemoryRemovalOrg({});
    vi.mocked(removalOrg).mockReturnValue(org);
    vi.mocked(makeConn).mockReturnValue({
      query: vi.fn(async (soql: string) =>
        soql.startsWith('SELECT Id, IsSandbox')
          ? { records: [{ Id: ORG_ID, IsSandbox: false }], totalSize: 1 }
          : soql.startsWith('SELECT OrganizationType')
            ? { records: [{ OrganizationType: 'Developer Edition' }], totalSize: 1 }
            : { records: [{ Id: ORG_ID }], totalSize: 1 },
      ),
      queryMore: vi.fn(),
      identity: async () => ({ user_id: fakeId('005', 7) }),
    } as unknown as Connection);
    stdout = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      stdout += chunk;
      return true;
    }) as never);
    stderr = '';
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      stderr += chunk;
      return true;
    }) as never);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    engine.run = async (deps, ran) => {
      deps.deltaStore?.record(ran.id, WATERMARK);
      deps.creations?.note('Account', [A1]);
      return {
        configId: ran.id,
        operationId: 'op-1',
        status: 'success',
        objectResults: [],
        totalProcessed: 1,
        totalSuccess: 1,
        totalFailed: 0,
        totalSkipped: 0,
        duration: 10,
        timestamp: new Date().toISOString(),
      };
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    engine.run = undefined;
    process.exitCode = undefined;
    rmSync(dir, { recursive: true, force: true });
  });

  it('names the store on the line, which, run as it is, takes the run back and tells the configuration', async () => {
    await sync([
      'node',
      'sandforge-sync.ts',
      '--config-file',
      config,
      '--store',
      store,
      '--source',
      'SRC',
      '--target',
      'TGT',
      '--json',
    ]);
    const [name] = readdirSync(runsDir()).filter((file) => file.endsWith('.ndjson'));
    const file = join(runsDir(), name ?? '');
    // The run's file names the store, as the run was given it.
    expect(readRunFile(readFileSync(file, 'utf8'))?.configStore).toBe(store);
    org.add('Account', { Id: A1 }, new Date(Date.now() - 60_000).toISOString());

    stdout = '';
    await audit(['node', 'sandforge-audit.ts', '--org', 'TGT', '--left'], {
      organizationIdOf: async () => ORG_ID,
      sessionOf: () => Promise.reject(new Error('nothing is recounted here')),
      sasDirs: () => [],
      muteLeasesDir: () => join(dir, 'mute-leases'),
    });
    expect(stdout).toContain(
      `--remove ${typedWord(file)} --target TGT --store ${typedWord(store)}`,
    );

    // The words of that line, as the inventory gives them to it and to the
    // panel, run as they are.
    const { rows } = await readOrgInventory(
      {
        panelIds: [],
        organizationId: ORG_ID,
        formerOrganizationIds: [],
        names: ['TGT'],
        lineAlias: 'TGT',
      },
      {
        journalRoot: process.env['SANDFORGE_JOURNAL_DIR'] ?? '',
        sasDirs: [],
        muteLeasesDir: join(dir, 'mute-leases'),
        trail: [],
      },
    );
    const words = rows[0]?.takeBack.command?.words ?? [];
    expect(rows[0]?.takeBack.command?.tool).toBe('sync');
    // A preview first, as a seed's: the same line without it takes the run back.
    expect(words.at(-1)).toBe('--preview');
    stdout = '';
    await sync(['node', 'sandforge-sync.ts', ...words.slice(0, -1), '--json']);

    expect(org.all('Account')).toEqual([]);
    expect(JSON.parse(stdout)).toMatchObject({ result: { status: 'success' } });
    // The configuration was told what the removal took: its next delta run
    // reads the object whole.
    const delta = savedConfigStore(store).loadDelta('cfg-accounts');
    expect(delta.kind === 'stored' ? delta.state.entries : []).toEqual([
      { ...WATERMARK, targetOrganizationId: ORG_ID, removedAt: expect.any(String) },
    ]);
  });

  it('names no store once the folder was moved or deleted, and the line takes the run back all the same', async () => {
    // Given on the line, a folder moved or deleted since refused the
    // removal, exit 2, the account left in the org.
    const ofTheLine = async (): Promise<string[]> => {
      const { rows } = await readOrgInventory(
        {
          panelIds: [],
          organizationId: ORG_ID,
          formerOrganizationIds: [],
          names: ['TGT'],
          lineAlias: 'TGT',
        },
        {
          journalRoot: process.env['SANDFORGE_JOURNAL_DIR'] ?? '',
          sasDirs: [],
          muteLeasesDir: join(dir, 'mute-leases'),
          trail: [],
        },
      );
      expect(rows).toHaveLength(1);
      return rows[0]?.takeBack.command?.words ?? [];
    };
    const runOnce = async (): Promise<void> => {
      await sync([
        'node',
        'sandforge-sync.ts',
        '--config-file',
        config,
        '--store',
        store,
        '--source',
        'SRC',
        '--target',
        'TGT',
        '--json',
      ]);
      org.add('Account', { Id: A1 }, new Date(Date.now() - 60_000).toISOString());
    };
    for (const away of [
      () => renameSync(store, `${store} moved`),
      () => rmSync(store, { recursive: true, force: true }),
    ]) {
      await runOnce();
      away();
      const words = await ofTheLine();
      expect(words).not.toContain('--store');
      expect(words.at(-1)).toBe('--preview');
      stdout = '';
      await audit(['node', 'sandforge-audit.ts', '--org', 'TGT', '--left'], {
        organizationIdOf: async () => ORG_ID,
        sessionOf: () => Promise.reject(new Error('nothing is recounted here')),
        sasDirs: () => [],
        muteLeasesDir: () => join(dir, 'mute-leases'),
      });
      // Said before the removal runs, not once it has.
      expect(stdout).toContain(
        '--store <folder>: add it, naming the folder its saved configuration is kept in now',
      );

      stdout = '';
      stderr = '';
      await sync(['node', 'sandforge-sync.ts', ...words.slice(0, -1), '--json']);

      expect(org.all('Account')).toEqual([]);
      expect(JSON.parse(stdout)).toMatchObject({ result: { status: 'success' } });
      expect(stderr).toContain(
        'The run was of the saved configuration cfg-accounts, and its store was not given',
      );
    }
  });

  it('names no store for a run of objects named on the line', async () => {
    await sync([
      'node',
      'sandforge-sync.ts',
      '--source',
      'SRC',
      '--target',
      'TGT',
      '--object',
      'Account',
      '--json',
    ]);
    const [name] = readdirSync(runsDir()).filter((file) => file.endsWith('.ndjson'));
    const file = join(runsDir(), name ?? '');
    expect(readRunFile(readFileSync(file, 'utf8'))).not.toHaveProperty('configStore');

    stdout = '';
    await audit(['node', 'sandforge-audit.ts', '--org', 'TGT', '--left'], {
      organizationIdOf: async () => ORG_ID,
      sessionOf: () => Promise.reject(new Error('nothing is recounted here')),
      sasDirs: () => [],
      muteLeasesDir: () => join(dir, 'mute-leases'),
    });

    expect(stdout).toContain(`--remove ${typedWord(file)} --target TGT --preview\n`);
    expect(stdout).not.toContain('--store');
  });
});

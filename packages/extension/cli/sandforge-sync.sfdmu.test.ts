import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';
import type { SyncConfig, SyncExecutionResult, SyncSimulationResult } from '@sandforge/shared';
import type { SyncOrchestratorDeps } from '../src/modules/sync/SyncOrchestrator.js';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({ alias })),
  makeConn: vi.fn(),
}));

/** The configurations the engine was given, and how. */
const engine = vi.hoisted(() => ({
  ran: [] as SyncConfig[],
  simulated: [] as SyncConfig[],
}));
vi.mock('../src/modules/sync/SyncOrchestrator.js', () => ({
  SyncOrchestrator: vi.fn(function (this: unknown, deps: SyncOrchestratorDeps) {
    return {
      execute: async (config: SyncConfig): Promise<SyncExecutionResult> => {
        engine.ran.push(config);
        // One account created, which the run's file and summary name.
        deps.creations?.note('Account', ['001000000000009AAA']);
        return {
          configId: config.id,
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
      },
      simulate: async (config: SyncConfig): Promise<SyncSimulationResult> => {
        engine.simulated.push(config);
        return {
          configId: config.id,
          operationId: 'sim-1',
          direction: 'source_to_target',
          conflictStrategy: 'source_wins',
          objects: [],
          duration: 10,
          timestamp: new Date().toISOString(),
        };
      },
    };
  }),
}));

import { loadOrg, makeConn } from './sfSession.js';
import { main } from './sandforge-sync.js';

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

describe('sandforge-sync --sfdmu', () => {
  let dir: string;
  let file: string;
  let stdout: string;
  let stderr: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-sfdmu-'));
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(dir, 'journal'));
    file = join(dir, 'export.json');
    writeFileSync(
      file,
      JSON.stringify({
        objects: [
          {
            query: 'SELECT Id, Name, Phone FROM Account',
            operation: 'Upsert',
            externalId: 'Name',
          },
          {
            query: 'SELECT Id, LastName, AccountId FROM Contact',
            operation: 'Upsert',
            externalId: 'Account.Name;LastName',
          },
        ],
      }),
    );
    engine.ran = [];
    engine.simulated = [];
    vi.mocked(loadOrg).mockClear();
    vi.mocked(makeConn).mockReset();
    vi.mocked(makeConn).mockReturnValue({
      query: vi.fn(async () => ({
        records: [{ Id: '00D000000000002AAA', IsSandbox: true }],
        totalSize: 1,
      })),
      queryMore: vi.fn(),
    } as unknown as Connection);
    stdout = '';
    stderr = '';
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new ExitCalled(typeof code === 'number' ? code : undefined);
    });
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      stdout += chunk;
      return true;
    }) as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      stderr += chunk;
      return true;
    }) as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  /** The exit code of a line, undefined when the command went to its end. */
  async function run(...args: string[]): Promise<number | undefined> {
    try {
      await main(['node', 'sandforge-sync.ts', ...args]);
      return undefined;
    } catch (err: unknown) {
      if (err instanceof ExitCalled) return err.code;
      throw err;
    }
  }
  const ORGS = ['--source', 'SRC', '--target', 'TGT'];

  it('runs the export between the two orgs, says first what Sync does otherwise, and keeps the run’s file', async () => {
    expect(await run('--sfdmu', file, ...ORGS)).toBeUndefined();

    expect(engine.ran).toHaveLength(1);
    const [config] = engine.ran;
    expect(config).toMatchObject({ sourceOrgId: 'SRC', targetOrgId: 'TGT', mode: 'full' });
    expect(config.objects.map((o) => [o.objectApiName, o.operation, o.matchKey])).toEqual([
      ['Account', 'upsert', ['Name']],
      ['Contact', 'upsert', ['AccountId', 'LastName']],
    ]);
    // Emails and phone numbers unreachable unless the line keeps them.
    expect(config.keepContactPoints).toBeUndefined();
    expect(stdout.indexOf('Account: matched on Name')).toBeGreaterThan(-1);
    expect(stdout.indexOf('Account: matched on Name')).toBeLessThan(
      stdout.indexOf('sandforge sync  SRC -> TGT'),
    );
    const files = readdirSync(join(dir, 'journal', 'sync-runs'));
    expect(files).toHaveLength(1);
    const kept = readFileSync(join(dir, 'journal', 'sync-runs', files[0]), 'utf8');
    expect(kept).toContain('"configName":"SFDMU export.json"');
    expect(kept).toContain('001000000000009AAA');
  });

  it('lists the notes in the --json summary of a run and of a dry run, and on stderr', async () => {
    expect(await run('--sfdmu', file, ...ORGS, '--json')).toBeUndefined();
    const ran = JSON.parse(stdout) as { sfdmu: { file: string; notes: unknown[] } };
    expect(ran.sfdmu.file).toBe(file);
    expect(ran.sfdmu.notes).toContainEqual({
      code: 'upsertKey',
      object: 'Contact',
      detail: 'AccountId, LastName',
      message: expect.stringContaining('matched on AccountId, LastName') as string,
    });
    expect(stderr).toContain('Contact: matched on AccountId, LastName');

    stdout = '';
    expect(await run('--sfdmu', dir, ...ORGS, '--json', '--dry-run')).toBeUndefined();
    const simulated = JSON.parse(stdout) as { dryRun: boolean; sfdmu: { notes: unknown[] } };
    expect(simulated.dryRun).toBe(true);
    expect(simulated.sfdmu.notes).toEqual(ran.sfdmu.notes);
    expect(engine.simulated).toHaveLength(1);
    expect(engine.ran).toHaveLength(1);
  });

  it('takes from the line what the export does not say: the key, the batch size, the contact points, the files', async () => {
    expect(
      await run(
        '--sfdmu',
        file,
        ...ORGS,
        '--match',
        'Contact=Email',
        '--batch-size',
        '50',
        '--keep-contact-points',
        '--files',
        '--dry-run',
      ),
    ).toBeUndefined();

    const [config] = engine.simulated;
    expect(config.objects.map((o) => [o.matchKey, o.batchSize])).toEqual([
      [['Name'], 50],
      [['Email'], 50],
    ]);
    expect(config.keepContactPoints).toBe(true);
    expect(config.files).toEqual({ maxFileSizeMB: 10, maxRunMB: 100 });
  });

  it.each([
    [['--object', 'Case'], '--object cannot be given with it'],
    [['--where', "Account=Name = 'A'"], '--where cannot be given with it'],
    [['--store', 'state'], '--store cannot be given with it'],
    [['--config-file', 'c.json', '--store', 'state'], '--sfdmu cannot be given with it'],
  ])('refuses %j beside it, by name, exit 2, before any org is reached', async (words, said) => {
    expect(await run('--sfdmu', file, ...ORGS, ...words)).toBe(2);

    expect(stderr).toContain(said);
    expect(loadOrg).not.toHaveBeenCalled();
  });

  it('refuses SFDMU’s csvfile, and an export whose key it cannot hold, before any org is reached', async () => {
    expect(await run('--sfdmu', file, '--source', 'csvfile', '--target', 'TGT')).toBe(2);
    expect(stderr).toContain('--source csvfile is not an org');

    writeFileSync(
      file,
      JSON.stringify({
        objects: [
          { query: 'SELECT Id, Name FROM Asset', operation: 'Upsert', externalId: 'Owner.Name' },
        ],
      }),
    );
    expect(await run('--sfdmu', file, ...ORGS)).toBe(2);
    expect(stderr).toContain('Asset: Owner.Name');
    expect(loadOrg).not.toHaveBeenCalled();

    // The way out it names runs.
    expect(await run('--sfdmu', file, ...ORGS, '--match', 'Asset=SerialNumber')).toBeUndefined();
    expect(engine.ran[0].objects[0].matchKey).toEqual(['SerialNumber']);
  });
});

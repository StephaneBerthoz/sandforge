/*
 * `sandforge sync --remove` given the file of a run of the Sync page: what the
 * run wrote over is beside that file, in the storage folder of the extension,
 * and not in the command's own store.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import { MemoryRestoreOrg } from '../src/test/memoryRestoreOrg.js';
import { keepPageSyncRun } from '../src/test/pageSyncRun.js';
import { nodeSyncIdMap } from '../src/modules/sync/SyncIdMap.js';
import {
  nodeSyncRunCreations,
  syncRemovalPlan,
  syncRestorePlan,
} from '../src/modules/sync/SyncRunCreations.js';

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

import { makeConn } from './sfSession.js';
import { removalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import { main } from './sandforge-sync.js';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ORG_ID = fakeId('00D', 2);
const RUN = 'run-1';
/** The account the run wrote over, and the contact it created. */
const HELD = fakeId('001', 7);
const MADE = fakeId('003', 1);
const VALUES = `sync-before-${RUN}__Account.ndjson`;

const argv = (...args: string[]): string[] => ['node', 'sandforge-sync.ts', ...args];
const ownBackups = (): string => join(process.env['SANDFORGE_JOURNAL_DIR'] ?? '', 'backups');

describe('sandforge-sync --remove of a run of the Sync page, given its file', () => {
  let storage: string;
  let stdout: string;
  let stderr: string;
  let target: MemoryRestoreOrg;
  let file: string;
  let backups: string;
  /** What the command asked to end with, none when it returned. */
  let exited: number | undefined;

  const run = async (...args: string[]): Promise<void> => {
    stdout = '';
    stderr = '';
    exited = undefined;
    process.exitCode = undefined;
    await main(argv(...args)).catch((err: unknown) => {
      if (exited === undefined) throw err;
    });
    exited ??= Number(process.exitCode ?? 0);
    process.exitCode = undefined;
  };
  const account = (): unknown => target.all('Account')[0]?.['Name'];

  beforeEach(async () => {
    storage = mkdtempSync(join(tmpdir(), 'sandforge-global-storage-'));
    rmSync(ownBackups(), { recursive: true, force: true });
    ({ file, backups } = await keepPageSyncRun(storage, {
      runId: RUN,
      sourceOrgId: fakeId('00D', 1),
      targetOrgId: ORG_ID,
      created: { Contact: [MADE] },
      before: { Account: [{ Id: HELD, Name: 'Before' }] },
    }));
    const wroteAt = new Date(Date.now() - 1_000).toISOString();
    target = new MemoryRestoreOrg();
    target.add('Account', { Id: HELD, Name: 'After' }, wroteAt);
    target.add('Contact', { Id: MADE, LastName: 'Made' }, wroteAt);
    vi.mocked(removalOrg).mockReturnValue(target);
    vi.mocked(makeConn).mockReturnValue({
      query: vi.fn(async (soql: string) => {
        if (soql.startsWith('SELECT OrganizationType')) {
          return { records: [{ OrganizationType: 'Developer Edition' }], totalSize: 1, done: true };
        }
        return { records: [{ Id: ORG_ID, IsSandbox: false }], totalSize: 1, done: true };
      }),
      queryMore: vi.fn(),
    } as unknown as Connection);
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      stdout += chunk;
      return true;
    }) as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      stderr += chunk;
      return true;
    }) as never);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      exited ??= code ?? 0;
      throw new Error(`exit ${code}`);
    }) as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(storage, { recursive: true, force: true });
  });

  it('gives back the values kept beside the file, says which folder it read, and leaves that folder as it is', async () => {
    const kept = readFileSync(join(backups, VALUES), 'utf8');

    await run('--remove', file, '--target', 'TGT', '--json');

    expect(account()).toBe('Before');
    expect(exited).toBe(0);
    const { result } = JSON.parse(stdout);
    expect(result).toMatchObject({
      status: 'success',
      valuesFrom: backups,
      restored: [{ objectApiName: 'Account', planned: 1, restored: 1, notKept: 0 }],
    });
    expect(stderr).toContain(`values from before read in ${backups}`);
    expect(stderr).not.toContain('no longer kept');
    // Read, never written: VS Code keeps the list of that folder.
    expect(readdirSync(backups)).toEqual([VALUES]);
    expect(readFileSync(join(backups, VALUES), 'utf8')).toBe(kept);
  });

  it("gives them back while the list of the command's own backups does not read, which keeps none of them", async () => {
    mkdirSync(ownBackups(), { recursive: true });
    const list = join(ownBackups(), 'snapshots.json');
    writeFileSync(list, '{');

    await run('--remove', file, '--target', 'TGT', '--json');

    expect(account()).toBe('Before');
    expect(exited).toBe(0);
    expect(JSON.parse(stdout).result.valuesFrom).toBe(backups);

    // Asked of a copy the run's own folder does not keep, it says what to do about it.
    await keepPageSyncRun(storage, {
      runId: 'run-2',
      sourceOrgId: fakeId('00D', 1),
      targetOrgId: ORG_ID,
      created: {},
      before: { Account: [{ Id: HELD, Name: 'Before' }] },
    });
    rmSync(join(backups, 'sync-before-run-2__Account.ndjson'));
    await run('--remove', file.replace(RUN, 'run-2'), '--target', 'TGT', '--json').catch(
      (err: unknown) => (stderr += String(err)),
    );
    expect(exited).not.toBe(0);
    expect(stdout + stderr).toContain(list);
  });

  it('leaves the run removed for the page, which offers nothing of it again', async () => {
    const page = nodeSyncRunCreations(storage);
    const before = await page.get(RUN);
    if (!before) throw new Error('the page keeps no run');
    expect(syncRestorePlan(before)).toHaveLength(1);

    await run('--remove', file, '--target', 'TGT', '--json');

    const after = await page.get(RUN);
    if (!after) throw new Error('the page keeps no run');
    expect(syncRestorePlan(after)).toEqual([]);
    expect(syncRemovalPlan(after)).toEqual([]);
    expect(after.removal?.restoredAt).toEqual(expect.any(String));
  });

  it('says the same in its preview, which counts what it would give back', async () => {
    await run('--remove', file, '--target', 'TGT', '--preview', '--json');

    expect(exited).toBe(0);
    expect(JSON.parse(stdout).preview.giveBack).toMatchObject({
      objects: [{ objectApiName: 'Account', upTo: 1, toGiveBack: 1 }],
      notKept: 0,
      valuesFrom: backups,
    });
    await run('--remove', file, '--target', 'TGT', '--preview');
    expect(stdout).toContain(`values from before read in ${backups}`);
    expect(account()).toBe('After');
  });

  it('says they were deleted, or past their retention, once that folder was read without them', async () => {
    rmSync(join(backups, VALUES));

    await run('--remove', file, '--target', 'TGT');

    expect(account()).toBe('After');
    expect(exited).toBe(3);
    expect(stdout).toContain('their backup was deleted, or past its retention');
    expect(stdout).toContain(`looked for in ${backups}`);
  });

  it('says so of no backup when the folder is not there: the next removal offers them again', async () => {
    const aside = join(storage, 'moved');
    renameSync(backups, aside);

    await run('--remove', file, '--target', 'TGT', '--json');

    expect(account()).toBe('After');
    expect(exited).toBe(3);
    expect(stdout + stderr).not.toContain('retention');
    expect(JSON.parse(stdout).result.valuesUnread).toContain(backups);
    expect(stderr).toContain(`Put ${backups} back`);

    // The way out it gives, taken.
    renameSync(aside, backups);
    await run('--remove', file, '--target', 'TGT', '--json');
    expect(account()).toBe('Before');
    expect(exited).toBe(0);
  });

  it('counts them as no longer kept once their folder is made again empty, as it says to', async () => {
    rmSync(backups, { recursive: true });
    await run('--remove', file, '--target', 'TGT', '--json');
    expect(stderr).toContain('an empty folder in its place');

    mkdirSync(backups);
    await run('--remove', file, '--target', 'TGT', '--json');

    expect(JSON.parse(stdout).result.restored).toMatchObject([{ notKept: 1 }]);
    // Settled: the removal after it has nothing left to offer.
    await run('--remove', file, '--target', 'TGT', '--json');
    expect(exited).toBe(0);
  });

  it('gives back nothing from a copy of the file taken out of its folder, and says to give the file where it was', async () => {
    const elsewhere = join(storage, 'elsewhere');
    mkdirSync(elsewhere);
    const copy = join(elsewhere, `${RUN}.ndjson`);
    cpSync(file, copy);

    await run('--remove', copy, '--target', 'TGT', '--json');

    expect(account()).toBe('After');
    expect(exited).toBe(3);
    expect(stderr).toContain('sync-runs');
    expect(stderr).toContain('give the file where the run wrote it');

    await run('--remove', file, '--target', 'TGT', '--json');
    expect(account()).toBe('Before');
  });

  it('forgets, beside the file, the copies it deleted, and says on the page how the next run copies them again', async () => {
    const orgs = { sourceOrgId: fakeId('00D', 1), targetOrgId: ORG_ID };
    const pairs = nodeSyncIdMap(storage);
    await pairs.record('cfg-1', orgs, 'Contact', [
      [fakeId('003', 90), MADE],
      [fakeId('003', 91), fakeId('003', 2)],
    ]);

    await run('--remove', file, '--target', 'TGT', '--json');

    expect([...(await pairs.load('cfg-1', orgs)).values()]).toEqual([fakeId('003', 2)]);
    expect(JSON.parse(stdout).result.linksForgotten).toBe(1);
    expect(stderr).toContain('the configuration Accounts of the Sync page');
    expect(stderr).toContain('choose Run full next time');
    // The line has no --store to give: VS Code keeps the configuration.
    expect(stderr).not.toContain('--store');
  });

  it("sends to no page of a pipeline's run an earlier version made in a terminal, whose file names its org as a page's does", async () => {
    const journal = process.env['SANDFORGE_JOURNAL_DIR'] ?? '';
    const made = await keepPageSyncRun(journal, {
      runId: 'pipeline-1',
      sourceOrgId: fakeId('00D', 1),
      targetOrgId: ORG_ID,
      created: { Contact: [MADE] },
    });

    await run('--remove', made.file, '--target', 'TGT', '--json');

    expect(exited).toBe(0);
    expect(stderr).toContain('its store was not given');
    expect(stderr).not.toContain('Sync page');
    rmSync(made.file, { force: true });
    rmSync(made.file.replace('.ndjson', '.removal.json'), { force: true });
  });

  it('says before it writes that a masking stopped in VS Code is not told, in its preview too', async () => {
    const said = 'a masking of TGT left stopped in VS Code is not told of the values given back';
    await run('--remove', file, '--target', 'TGT', '--preview', '--json');
    expect(JSON.parse(stdout).notes.join('\n')).toContain(said);

    await run('--remove', file, '--target', 'TGT', '--json');
    expect(stderr.indexOf(said)).toBeGreaterThan(-1);
    expect(stderr.indexOf(said)).toBeLessThan(stderr.indexOf('removal automation'));
  });

  it('says to leave out a --store given for a configuration VS Code keeps, before any org', async () => {
    await run('--remove', file, '--target', 'TGT', '--store', storage);

    expect(exited).toBe(2);
    expect(stderr).toContain('leave --store out');
    expect(account()).toBe('After');
  });

  it('makes no store of the command for a run of the page', async () => {
    await run('--remove', file, '--target', 'TGT', '--json');

    expect(existsSync(join(backups, 'snapshots.json'))).toBe(false);
    expect(existsSync(ownBackups())).toBe(false);
  });
});

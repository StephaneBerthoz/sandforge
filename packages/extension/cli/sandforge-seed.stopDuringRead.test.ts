/**
 * A seed's removal stopped while it reads back the run's records, by the
 * command's own `main`: the read cut short tells nothing of what is left,
 * and nothing is taken for gone. Its window dated by records it never read
 * whole, a call of the run was said unchecked, nothing of the run left in the
 * org, and the word that settles it at your word named, with the run's 600
 * accounts all there. Sync's removal is tested so by its own `main`; Seed's,
 * which hands the same reads the stop (`seedRemovalSweepInput`), was not.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import type { ForgeTargetAutomation } from '@sandforge/shared';
import { MEMORY_ORG_USER, MemoryRemovalOrg } from '../src/test/memoryRemovalOrg.js';
import { SEED_RUNS_DIR } from '../src/modules/seed/SeedRunCreations.js';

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
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(() => ({
    read: async (): Promise<ForgeTargetAutomation> => ({
      objectsRead: [],
      objects: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 0,
    }),
  })),
}));

import { makeConn } from './sfSession.js';
import { removalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import { main } from './sandforge-seed.js';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ORG_ID = '00D000000000001AAA';

describe('sandforge seed --remove stopped while it reads back the run’s records', () => {
  let dir: string;
  let org: MemoryRemovalOrg;
  let runFile: string;
  let stdout: string;
  let stderr: string;
  /** When the run wrote, ten minutes ago, as the org dated its accounts. */
  const at = new Date(Date.now() - 10 * 60_000).toISOString();
  /** The run's 600 accounts: three statements of 200 each read. */
  const ids = Array.from({ length: 600 }, (_, n) => fakeId('001', 1000 + n));

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-seed-stop-read-'));
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(dir, 'journal'));
    org = new MemoryRemovalOrg();
    vi.mocked(removalOrg).mockReturnValue(org);
    vi.mocked(makeConn).mockReturnValue({
      version: org.version,
      query: vi.fn(async (soql: string, options?: { scanAll?: boolean }) =>
        soql.startsWith('SELECT Id, IsSandbox')
          ? { records: [{ Id: ORG_ID, IsSandbox: false }] }
          : soql.startsWith('SELECT OrganizationType')
            ? { records: [{ OrganizationType: 'Developer Edition' }] }
            : org.query(soql, options),
      ),
      queryMore: (url: string) => org.queryMore(url),
      request: (request: Parameters<MemoryRemovalOrg['request']>[0]) => org.request(request),
    } as unknown as Connection);
    // As a seed killed during its call of contacts leaves its file: its
    // accounts answered, the call under way, no end, its user kept nowhere.
    const runs = join(dir, 'journal', SEED_RUNS_DIR);
    mkdirSync(runs, { recursive: true });
    runFile = join(runs, 'sandforge-seed-stopped-read.ndjson');
    writeFileSync(
      runFile,
      [
        {
          run: {
            runId: 'sandforge-seed-stopped-read',
            configId: 'sandforge-seed',
            configName: 'sandforge-seed',
            sourceOrgId: 'TGT',
            targetOrgId: 'TGT',
            targetOrganizationId: ORG_ID,
            startedAt: at,
            answersNameJobs: true,
          },
        },
        { sending: { object: 'Account', rows: 600, at } },
        { object: 'Account', created: ids, at },
        { sending: { object: 'Contact', rows: 3, at } },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n') + '\n',
    );
    stdout = '';
    stderr = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      stdout += chunk;
      return true;
    }) as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      stderr += chunk;
      return true;
    }) as never);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  /** `main`, its exit code: 0 when it returns. */
  const exitOf = async (...args: string[]): Promise<number> => {
    try {
      await main(['node', 'sandforge-seed.ts', ...args]);
      return 0;
    } catch (err: unknown) {
      return Number(/exit (\d+)/.exec(String(err))?.[1] ?? -1);
    }
  };

  /** Stop the removal, as a SIGHUP does, during the `nth` read of the run's accounts. */
  const stopDuringRead = (nth: number): void => {
    const real = org.queryDeleted.bind(org);
    let reads = 0;
    vi.spyOn(org, 'queryDeleted').mockImplementation(async (soql: string) => {
      if (soql.startsWith('SELECT Id, CreatedDate FROM Account') && ++reads === nth) {
        process.emit('SIGHUP');
      }
      return real(soql);
    });
  };

  /**
   * The cases: the org holding all 600 accounts, a stop during each of the
   * three statements; or the last 200 alone, deleted by hand of the rest, a
   * stop during one of the two statements before them, which find nothing.
   */
  const cases = [
    ...[1, 2, 3].map((nth) => ({ held: ids, nth, of: 'all 600 accounts in the org' })),
    ...[1, 2].map((nth) => ({ held: ids.slice(400), nth, of: 'the last 200 alone in the org' })),
  ];

  for (const { held, nth, of } of cases) {
    it(`never says nothing of the run is left once a stop came during its read number ${nth}, ${of}, nor names the word, and deletes nothing`, async () => {
      for (const id of held) org.add('Account', { Id: id, CreatedById: MEMORY_ORG_USER }, at);
      stopDuringRead(nth);
      const before = readFileSync(runFile, 'utf8');

      const code = await exitOf('--remove', runFile, '--target', 'TGT', '--sweep', '--json');

      // Stopped, as a SIGHUP ends a command: never 0, as a run taken back whole.
      expect(code).not.toBe(0);
      const said = stderr + stdout;
      expect(said).not.toContain('nothing the run created is left');
      expect(said).not.toContain('--accept-unread-call');
      expect(stdout === '' ? {} : (JSON.parse(stdout).inFlightCall ?? {})).not.toHaveProperty(
        'unchecked',
      );
      expect(org.all('Account').filter((row) => ids.includes(String(row.Id)))).toHaveLength(
        held.length,
      );
      expect(org.deletes).toEqual([]);
      expect(readFileSync(runFile, 'utf8')).toBe(before);
    });
  }
});

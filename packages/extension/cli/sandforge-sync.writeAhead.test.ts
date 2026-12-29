/**
 * A `sandforge-sync` run writes the line of each call to its file before the
 * call goes, through every recorder the command hands its writer: the run's
 * file, the summary in memory beside it (`bothRecorders`), and the line that
 * says where the file is.
 *
 * Killed the moment a call goes, in a process of its own
 * (`cli/testing/writeAheadProbe.ts`, SIGKILL, which runs no `finally` and
 * lets no queued write go), the run's file names the call; the next run of
 * the configuration is refused (`SYNC_EARLIER_RUN_OPEN`) rather than copying
 * its rows a second time.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Connection } from 'jsforce';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', async (original) => ({
  ...(await original<typeof import('./sfSession.js')>()),
  loadOrg: vi.fn(),
  makeConn: vi.fn(),
}));
// Nothing of the target's automation runs on the accounts.
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: () => ({
    read: async () => ({
      objectsRead: ['Account'],
      objects: [{ objectApiName: 'Account', flows: [], triggers: [] }],
      bypassGrants: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 0,
    }),
  }),
}));

import { loadOrg, makeConn } from './sfSession.js';
import { main } from './sandforge-sync.js';

const PROBE = resolve(__dirname, 'testing', 'writeAheadProbe.ts');
/** Long enough for tsx to start the probe on a loaded Windows runner. */
const STARTS_WITHIN = 120_000;
/** The target's own id, as the run's file names it. */
const TARGET_ID = '00D000000000002AAA';
const SOURCE_IDS = ['001000000000001AAA', '001000000000002AAA'];

const field = (name: string, type: string, over: Record<string, unknown> = {}) => ({
  name,
  type,
  createable: true,
  updateable: true,
  queryable: true,
  nillable: true,
  defaultedOnCreate: false,
  length: 80,
  referenceTo: [],
  picklistValues: [],
  ...over,
});

const ROOMY = {
  DataStorageMB: { Max: 200, Remaining: 150 },
  FileStorageMB: { Max: 200, Remaining: 150 },
  DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
  SingleEmail: { Max: 5_000, Remaining: 5_000 },
};

let dir: string;
let stdout: string;
let stderr: string;

/** Thrown in place of `process.exit`, its code read by the test. */
class Exited extends Error {
  constructor(readonly code: number | undefined) {
    super(`exit ${String(code)}`);
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-write-ahead-'));
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', dir);
  // No sf on the PATH: a test that reached it would fail, never run it.
  vi.stubEnv('PATH', dir);
  stdout = '';
  stderr = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    stdout += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    stderr += String(chunk);
    return true;
  });
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(process, 'exit').mockImplementation((code) => {
    throw new Exited(typeof code === 'number' ? code : undefined);
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/**
 * A source of two accounts and an empty target; each create the target is
 * sent is handed `onCreate` first, then answered with the accounts created.
 */
function orgs(onCreate: (rows: number) => void): void {
  const page = (records: unknown[]) => ({ records, totalSize: records.length, done: true });
  const described = {
    name: 'Account',
    createable: true,
    updateable: true,
    recordTypeInfos: [],
    fields: [field('Id', 'id', { createable: false, updateable: false }), field('Name', 'string')],
  };
  let made = 0;
  const conn = (side: 'source' | 'target') => ({
    version: '66.0',
    query: async (soql: string) => {
      if (soql.includes('FROM Organization')) {
        return page([
          { Id: side === 'target' ? TARGET_ID : '00D000000000001AAA', IsSandbox: true },
        ]);
      }
      if (/COUNT\(\)/.test(soql)) {
        return { records: [], totalSize: side === 'source' ? 2 : 0, done: true };
      }
      if (soql.includes('FROM Account') && side === 'source') {
        return page(SOURCE_IDS.map((Id, n) => ({ Id, Name: `Account ${n + 1}` })));
      }
      return page([]);
    },
    queryMore: async () => page([]),
    sobject: () => ({
      describe: async () => described,
      create: async (records: unknown[]) => {
        onCreate(records.length);
        return records.map(() => ({
          id: `001${String(++made + 10).padStart(12, '0')}AAA`,
          success: true,
          errors: [],
        }));
      },
    }),
    describe: async () => described,
    tooling: { query: async () => page([]), queryMore: async () => page([]) },
    request: async () => ROOMY,
    identity: async () => ({ user_id: '005000000000001AAA' }),
  });
  const source = conn('source');
  const target = conn('target');
  vi.mocked(loadOrg).mockImplementation(async (alias: string) => ({
    alias,
    username: `${alias}@example.invalid`,
    accessToken: 'token',
    instanceUrl: 'https://example.invalid',
  }));
  vi.mocked(makeConn).mockImplementation(
    (session) => (session.alias === 'SRC' ? source : target) as unknown as Connection,
  );
}

/** The command's line, as the process is handed it. */
const lineOf = (...words: string[]): string[] => ['node', 'sandforge-sync.ts', ...words];

/** The lines of the run's file the command keeps in its folder of runs, as they are now. */
function runFileLines(): string[] {
  const runs = join(dir, 'sync-runs');
  let names: string[];
  try {
    names = readdirSync(runs).filter((name) => name.endsWith('.ndjson'));
  } catch {
    return [];
  }
  return names.flatMap((name) =>
    readFileSync(join(runs, name), 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== ''),
  );
}

/** What tells the records of the run's calls no answer came for, kept beside its file, as it is now. */
function printsKept(): string[] {
  const runs = join(dir, 'sync-runs');
  return readdirSync(runs)
    .filter((name) => name.endsWith('.prints.json'))
    .map((name) => readFileSync(join(runs, name), 'utf8'));
}

/** The saved configuration the probe's run is of: the contacts, inserted. */
function savedConfiguration(): string {
  const file = join(dir, 'write-ahead.sandforge-sync.json');
  writeFileSync(
    file,
    JSON.stringify({
      id: 'write-ahead',
      name: 'Write ahead',
      description: '',
      direction: 'source_to_target',
      mode: 'full',
      objects: [
        {
          objectApiName: 'Contact',
          operation: 'insert',
          fieldMappings: [],
          transformRules: [],
          excludedFields: [],
          addOnFields: [],
          insertOrder: 0,
        },
      ],
      conflictStrategy: 'source_wins',
      enableRollback: false,
    }),
  );
  return file;
}

describe('sandforge-sync, the line of each call on the disk before the call goes', () => {
  it("has the run's file name each call as the target is sent it", async () => {
    const seen: string[][] = [];
    const printed: string[] = [];
    orgs(() => {
      seen.push(runFileLines());
      printed.push(...printsKept());
    });

    await main(lineOf('--source', 'SRC', '--target', 'TGT', '--object', 'Account', '--json'));

    expect(seen).toHaveLength(1);
    expect(seen[0]?.at(-1)).toMatch(/^\{"sending":\{"object":"Account","rows":2,/);
    // And what tells the records of that call, until it answers.
    expect(printed.map((text) => JSON.parse(text))).toEqual([
      expect.objectContaining({ calls: [expect.objectContaining({ object: 'Account' })] }),
    ]);
    expect(printsKept()).toEqual([]);
    expect(JSON.parse(stdout)).toMatchObject({ result: { status: 'success' } });
  });

  it('is refused the next run of the configuration once a run was killed the moment a call went', async () => {
    const ran = spawnSync(process.execPath, ['--import', 'tsx', PROBE, 'sync-line', 'call', dir], {
      cwd: resolve(__dirname, '..'),
      encoding: 'utf8',
      timeout: STARTS_WITHIN,
    });
    // Killed at the call, as the platform says it: Windows ends it with an exit code.
    expect(ran.stderr).not.toContain('never reached');
    if (process.platform === 'win32') expect(ran.status).not.toBe(0);
    else expect(ran.signal, ran.stderr).toBe('SIGKILL');
    const sent: number[] = [];
    orgs((rows) => sent.push(rows));
    const config = savedConfiguration();

    await expect(
      main(
        lineOf(
          '--config-file',
          config,
          '--store',
          join(dir, 'store'),
          '--source',
          'SRC',
          '--target',
          'TGT',
          '--json',
        ),
      ),
    ).rejects.toThrow(Exited);

    expect(JSON.parse(stdout)).toMatchObject({ refused: { code: 'SYNC_EARLIER_RUN_OPEN' } });
    expect(stderr).toContain('refused (SYNC_EARLIER_RUN_OPEN): ');
    expect(stderr).toContain('a call of 2 Contact row(s) it stopped during');
    expect(sent).toEqual([]);
  });
});

/**
 * A `sandforge-sync` run whose file refuses the line of a call stops before
 * the call (`RUN_FILE_UNWRITTEN`): sent all the same, as before, the calls
 * after the disk failed wrote records no line named, and the run said so only
 * once it had ended, `success`.
 *
 * Refused before its first write, it is played whole as a refusal is
 * (`testing/refusalContract.ts`): exit 1, its code under `refused` and on its
 * line, nothing sent. Refused once it wrote, it is partial, its code under
 * `result.stopped` and on its line, what it wrote named by its summary.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
import { DONE_EXIT, FAILED_EXIT } from './exitCodes.js';
import { main } from './sandforge-sync.js';
import { runInProcess } from './testing/envWorld.js';
import { MAY_HAVE_BEEN_WRITTEN } from '../src/core/engine/brokenCall.js';
import { playRefusal, recordWrites, type ArrangedOrgs } from './testing/refusalContract.js';

const SOURCE_IDS = ['001000000000001AAA', '001000000000002AAA'];
const TARGET_ID = '00D000000000002AAA';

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

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-file-refused-'));
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', dir);
  // No sf on the PATH: a test that reached it would fail, never run it.
  vi.stubEnv('PATH', dir);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/**
 * A source of two accounts and a target that holds `held` of them, by name;
 * each create it is sent handed to `onCreate` first, which may answer it,
 * each update to `onUpdate`; what either is sent that writes is named in the
 * play's writes.
 */
function orgs(
  onCreate: () => unknown = () => undefined,
  held: ReadonlyArray<{ Id: string; Name: string }> = [],
  onUpdate: () => void = () => undefined,
): ArrangedOrgs {
  const writes: string[] = [];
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
        return { records: [], totalSize: side === 'source' ? 2 : held.length, done: true };
      }
      if (soql.includes('FROM Account') && side === 'source') {
        return page(SOURCE_IDS.map((Id, n) => ({ Id, Name: `Account ${n + 1}` })));
      }
      if (soql.includes('FROM Account')) return page(held.map((row) => ({ ...row })));
      return page([]);
    },
    queryMore: async () => page([]),
    sobject: () => ({
      describe: async () => described,
      create: async (records: unknown[]) => {
        // What `onCreate` throws, the call throws, as one broken once out
        // does; what it answers, the org answers.
        const answer = onCreate();
        if (Array.isArray(answer)) return answer;
        return records.map(() => ({
          id: `001${String(++made + 10).padStart(12, '0')}AAA`,
          success: true,
          errors: [],
        }));
      },
      update: async (records: Array<{ Id: string }>) => {
        onUpdate();
        return records.map((record) => ({ id: record.Id, success: true, errors: [] }));
      },
    }),
    describe: async () => described,
    tooling: { query: async () => page([]), queryMore: async () => page([]) },
    request: async () => ROOMY,
  });
  const source = recordWrites(conn('source'), writes);
  const target = recordWrites(conn('target'), writes);
  vi.mocked(loadOrg).mockImplementation(async (alias: string) => ({
    alias,
    username: `${alias}@example.invalid`,
    accessToken: 'token',
    instanceUrl: 'https://example.invalid',
  }));
  vi.mocked(makeConn).mockImplementation(
    (session) => (session.alias === 'SRC' ? source : target) as unknown as Connection,
  );
  return { writes };
}

/** The run's file, gone, a folder in its place: no line of it is taken after. */
function runFileRefused(): void {
  const runs = join(dir, 'sync-runs');
  for (const name of readdirSync(runs).filter((file) => file.endsWith('.ndjson'))) {
    rmSync(join(runs, name));
    mkdirSync(join(runs, name));
  }
}

/** A socket error as node-fetch hands it on: the call was out, its answer never came back. */
function connectionReset(): Error {
  return Object.assign(new Error('request to the org failed, reason: ECONNRESET'), {
    name: 'FetchError',
    type: 'system',
    code: 'ECONNRESET',
    errno: 'ECONNRESET',
  });
}

/** The folder of the runs, a file where the folder goes: no run's file can be begun in it. */
function runsFolderRefused(): void {
  writeFileSync(join(dir, 'sync-runs'), 'not a folder');
}

describe('sandforge-sync, a run whose file refuses the line of a call', () => {
  it('is refused before its first write, played the four ways a pipeline meets it, nothing sent', async () => {
    const breaches = await playRefusal(
      {
        tool: 'sandforge-sync',
        run: main,
        arrange: () => {
          rmSync(join(dir, 'sync-runs'), { recursive: true, force: true });
          runsFolderRefused();
          return orgs();
        },
      },
      {
        name: "a run's file the disk will not take",
        code: 'RUN_FILE_UNWRITTEN',
        line: ['--source', 'SRC', '--target', 'TGT', '--object', 'Account'],
        exit: FAILED_EXIT,
        // A dry run writes no file of a run: it goes.
        dryRun: { as: 'goes', exit: DONE_EXIT },
        coded: true,
      },
    );

    expect(breaches).toEqual([]);
  });

  it('stops before the call whose line the disk refused once it wrote, partial, its code in its result and on its line', async () => {
    // The first call's answer finds the run's file gone and a folder in its
    // place: no line of it is taken after.
    const sent: number[] = [];
    orgs(() => {
      sent.push(sent.length + 1);
      runFileRefused();
    });

    const ran = await runInProcess(() =>
      main([
        'node',
        'sandforge-sync.ts',
        '--source',
        'SRC',
        '--target',
        'TGT',
        '--object',
        'Account',
        '--batch-size',
        '1',
        '--json',
      ]),
    );

    // The second account's call never went.
    expect(sent).toEqual([1]);
    expect(ran.code).toBe(DONE_EXIT);
    const answer = JSON.parse(ran.stdout) as {
      result: { status: string; cancelled?: boolean; error?: string; stopped?: unknown };
      created: { objects: Array<{ objectApiName: string; ids: string[] }> };
    };
    expect(answer.result).toMatchObject({
      status: 'partial',
      stopped: {
        code: 'RUN_FILE_UNWRITTEN',
        message: expect.stringContaining('the call was not sent, nor any after it'),
      },
    });
    // No cancel stopped it: nobody asked for one.
    expect(answer.result.cancelled).toBeUndefined();
    expect(answer.result.error).not.toContain('Cancelled');
    // What it wrote is named by its summary, which --remove takes back.
    expect(answer.created.objects).toEqual([
      { objectApiName: 'Account', ids: ['001000000000011AAA'] },
    ]);
    expect(ran.stderr).toContain("refused (RUN_FILE_UNWRITTEN): The run's file could not take");
  });

  it('is not refused once a call went whose answer never came back: partial, the records it may have written said', async () => {
    // The first call is out when its connection resets, the run's file
    // refused meanwhile: the next call's line is refused, and it is not sent.
    const sent: number[] = [];
    orgs(() => {
      sent.push(sent.length + 1);
      runFileRefused();
      throw connectionReset();
    });

    const ran = await runInProcess(() =>
      main([
        'node',
        'sandforge-sync.ts',
        '--source',
        'SRC',
        '--target',
        'TGT',
        '--object',
        'Account',
        '--batch-size',
        '1',
        '--json',
      ]),
    );

    expect(sent).toEqual([1]);
    expect(ran.code).toBe(DONE_EXIT);
    const answer = JSON.parse(ran.stdout) as {
      refused?: unknown;
      result: {
        status: string;
        stopped?: { code: string };
        objectResults: Array<{ errors: string[] }>;
      };
    };
    expect(answer.refused).toBeUndefined();
    expect(answer.result.status).toBe('partial');
    expect(answer.result.stopped?.code).toBe('RUN_FILE_UNWRITTEN');
    // Its record may be in the org, and says so.
    expect(answer.result.objectResults[0]?.errors.join('\n')).toContain(MAY_HAVE_BEEN_WRITTEN);
    expect(ran.stderr).toContain("refused (RUN_FILE_UNWRITTEN): The run's file could not take");
  });

  /** A run of two accounts sent one a call, whose first call the org answered as `answer` says. */
  async function stoppedAfterFirstCall(answer: () => unknown) {
    const sent: number[] = [];
    orgs(() => {
      sent.push(sent.length + 1);
      runFileRefused();
      return answer();
    });
    const ran = await runInProcess(() =>
      main([
        'node',
        'sandforge-sync.ts',
        '--source',
        'SRC',
        '--target',
        'TGT',
        '--object',
        'Account',
        '--batch-size',
        '1',
        '--json',
      ]),
    );
    return { sent, ran };
  }

  it('ends a failure, exit 1, once a call went that wrote nothing: the org refused its row', async () => {
    const { sent, ran } = await stoppedAfterFirstCall(() => [
      {
        success: false,
        errors: [{ statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: 'no', fields: [] }],
      },
    ]);

    expect(sent).toEqual([1]);
    expect(ran.code).toBe(FAILED_EXIT);
    const answer = JSON.parse(ran.stdout) as {
      refused?: unknown;
      result: { status: string; stopped?: { code: string } };
    };
    // Not a refusal before its first write: a call went, and its result is whole.
    expect(answer.refused).toBeUndefined();
    expect(answer.result).toMatchObject({
      status: 'failure',
      stopped: { code: 'RUN_FILE_UNWRITTEN' },
    });
  });

  it('ends a failure, exit 1, once a call that never reached the org went', async () => {
    const { sent, ran } = await stoppedAfterFirstCall(() => {
      throw Object.assign(new Error('getaddrinfo ENOTFOUND example.invalid'), {
        code: 'ENOTFOUND',
        errno: 'ENOTFOUND',
        syscall: 'getaddrinfo',
      });
    });

    expect(sent).toEqual([1]);
    expect(ran.code).toBe(FAILED_EXIT);
    expect(JSON.parse(ran.stdout)).toMatchObject({
      result: { status: 'failure', stopped: { code: 'RUN_FILE_UNWRITTEN' } },
    });
  });

  it('is not said stopped when the line its last update is given once it answered is refused: no call was', async () => {
    // Both accounts are in the target by name: the run updates them, one
    // call, its line written; the disk fills while it is out.
    const updated: number[] = [];
    orgs(
      () => undefined,
      [
        { Id: '001000000000021AAA', Name: 'Account 1' },
        { Id: '001000000000022AAA', Name: 'Account 2' },
      ],
      () => {
        updated.push(updated.length + 1);
        runFileRefused();
      },
    );

    const ran = await runInProcess(() =>
      main([
        'node',
        'sandforge-sync.ts',
        '--source',
        'SRC',
        '--target',
        'TGT',
        '--object',
        'Account',
        '--operation',
        'update',
        '--match',
        'Account=Name',
        '--json',
      ]),
    );

    expect(updated).toEqual([1]);
    const answer = JSON.parse(ran.stdout) as {
      result: { status: string; stopped?: unknown; error?: string };
    };
    expect(answer.result.stopped).toBeUndefined();
    // Every record is written, and the file does not say it all: no success.
    expect(answer.result.status).toBe('partial');
    expect(answer.result.error).toContain('could not all be kept');
    expect(ran.stderr).not.toContain('RUN_FILE_UNWRITTEN');
    // What the file could not take is said all the same.
    expect(ran.stderr).toContain('could not all be written to');
  });
});

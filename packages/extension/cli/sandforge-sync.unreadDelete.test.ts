/**
 * The removal of a Sync run killed while a Bulk API job deleted what the
 * source had deleted, or wrote records over, where the org cannot be asked
 * about that job: it names the job, and the word that settles it
 * (`--accept-unread-job`), as a rewind does.
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Connection } from 'jsforce';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { storageWrittenDirOf } from '../src/modules/forge/storageWritten.js';
import { JOBS_SETTLED_FOLDER } from '../src/modules/sync/settledJobs.js';
import { SYNC_RUNS_DIR } from '../src/modules/sync/SyncRunCreations.js';
import { MemoryRestoreOrg } from '../src/test/memoryRestoreOrg.js';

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

import { removalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import { RELAYED_BY_VARIABLE } from './scriptRunner.js';
import { main } from './sandforge-sync.js';
import { makeConn } from './sfSession.js';

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const ORG_ID = '00D000000000002AAA';
const CONTACTS = [fakeId('003', 1), fakeId('003', 2)];
const JOB = fakeId('750', 1);
/** What the person is told to look at, and what says it. */
const SAID =
  "Once Bulk Data Load Jobs in the org's Setup says it has ended, --accept-unread-job " +
  `${JOB} says so to every command of this machine.`;
const settledDir = (): string => join(dirname(storageWrittenDirOf()), JOBS_SETTLED_FOLDER);
const marks = (): string[] => (existsSync(settledDir()) ? readdirSync(settledDir()) : []);

let dir: string;
let stdout: string;
let stderr: string;
let org: MemoryRestoreOrg;
/** What the org says it is: a Developer Edition unless a test makes it production. */
let edition: string;

/** `sandforge sync --remove` of the run, how it ended, and what it said. */
async function remove(...flags: string[]) {
  stdout = '';
  stderr = '';
  process.exitCode = undefined;
  let exit = 0;
  const args = ['--remove', join(dir, 'run-1.ndjson'), '--target', 'TGT', ...flags];
  try {
    await main(['node', 'sandforge-sync.ts', ...args]);
    exit = Number(process.exitCode ?? 0);
  } catch (err: unknown) {
    exit = Number(/^exit (\d+)$/.exec((err as Error).message)?.[1] ?? Number.NaN);
    if (Number.isNaN(exit)) throw err;
  }
  return { exit, json: flags.includes('--json') ? JSON.parse(stdout) : undefined };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-unread-'));
  rmSync(join(process.env['SANDFORGE_JOURNAL_DIR'] ?? '', SYNC_RUNS_DIR), {
    recursive: true,
    force: true,
  });
  rmSync(settledDir(), { recursive: true, force: true });
  edition = 'Developer Edition';
  /** The org keeps the job from the user who asks: a job someone else sent. */
  const bulk2 = {
    job: () => ({
      check: async () => {
        throw new Error('INSUFFICIENT_ACCESS: not your job');
      },
      abort: async () => undefined,
      getSuccessfulResults: async () => [],
    }),
  };
  org = new MemoryRestoreOrg();
  vi.mocked(removalOrg).mockReturnValue(Object.assign(org, { ingestJobs: { bulk2 } }) as never);
  vi.mocked(makeConn).mockReturnValue({
    query: vi.fn(async (soql: string) =>
      soql.startsWith('SELECT Id, IsSandbox')
        ? { records: [{ Id: ORG_ID, IsSandbox: false }], totalSize: 1 }
        : soql.startsWith('SELECT OrganizationType')
          ? { records: [{ OrganizationType: edition }], totalSize: 1 }
          : { records: [{ Id: ORG_ID }], totalSize: 1 },
    ),
    queryMore: vi.fn(),
    identity: async () => ({ user_id: fakeId('005', 7) }),
    soap: { undelete: (ids: string[]) => org.undelete(ids) },
    bulk2,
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
    throw new Error(`exit ${code}`);
  }) as never);
  // The run, killed half an hour ago as the job deleted two contacts, which it has since.
  const at = new Date(Date.now() - 30 * 60_000).toISOString();
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'run-1.ndjson'),
    [
      {
        run: {
          runId: 'run-1',
          configId: 'sandforge-sync',
          configName: 'sandforge-sync',
          sourceOrgId: 'SRC',
          targetOrgId: 'TGT',
          targetOrganizationId: ORG_ID,
          startedAt: at,
          answersNameJobs: true,
        },
      },
      { deleting: { object: 'Contact', ids: CONTACTS, at } },
      { deletingJob: { object: 'Contact', job: JOB, at } },
    ]
      .map((line) => `${JSON.stringify(line)}\n`)
      .join(''),
  );
  for (const id of CONTACTS) {
    org.add('Contact', { Id: id, LastName: 'Deleted' });
    org.trash('Contact', id);
  }
});

afterEach(() => {
  process.exitCode = undefined;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
  rmSync(settledDir(), { recursive: true, force: true });
});

describe('sandforge-sync --remove, a job of the run the org cannot be asked about', () => {
  it('names the job and what settles it, then brings the records back once told it has ended', async () => {
    const waiting = await remove('--json');

    expect(waiting.exit).toBe(3);
    expect(waiting.json).toMatchObject({
      unreadJobs: [JOB],
      result: { status: 'partial', undeleted: [{ underway: 2, unreadJobs: [JOB] }] },
    });

    expect((await remove()).exit).toBe(3);
    expect(stdout).toContain(SAID);

    const told = await remove('--accept-unread-job', JOB, '--json');

    expect(told).toMatchObject({
      exit: 0,
      json: { result: { status: 'success', undeleted: [{ undeleted: 2 }] } },
    });
    expect(told.json).not.toHaveProperty('unreadJobs');
    expect(org.all('Contact')).toHaveLength(2);
  });

  it('is named beside a job of the run that created records, which the org cannot be asked about either', async () => {
    const created = fakeId('750', 3);
    const at = new Date(Date.now() - 30 * 60_000).toISOString();
    const sending = { object: 'Account', rows: 5, at };
    appendFileSync(
      join(dir, 'run-1.ndjson'),
      [{ sending }, { sending: { ...sending, job: created } }]
        .map((line) => `${JSON.stringify(line)}\n`)
        .join(''),
    );

    const { exit, json } = await remove('--json');

    expect(exit).toBe(3);
    expect(json.jobsUnanswered).toMatchObject([{ job: created, state: 'unread' }]);
    expect(json.unreadJobs).toEqual([created, JOB]);

    // Both ids given back as they are named: nothing is left to wait for.
    const words = (json.unreadJobs as string[]).flatMap((job) => ['--accept-unread-job', job]);
    const told = await remove(...words, '--json');
    expect(told).toMatchObject({ exit: 0, json: { result: { status: 'success' } } });
    expect(told.json).not.toHaveProperty('unreadJobs');
  });

  it('is named by the preview too, with the word to give the removal', async () => {
    const { exit, json } = await remove('--preview', '--json');

    expect(exit).toBe(3);
    expect(json).toMatchObject({
      unreadJobs: [JOB],
      preview: { bringBack: [{ underway: 2, unreadJobs: [JOB] }] },
    });
    expect(json.notes).toContain(SAID);
    expect(marks()).toEqual([]);
  });

  it('is settled by this script’s own line where a command that relays it does not take the word', async () => {
    vi.stubEnv(RELAYED_BY_VARIABLE, 'sandforge env');

    await remove();

    expect(stdout).toContain(
      "says it has ended, this script's own removal with --accept-unread-job " +
        `${JOB} says so to every command of this machine.`,
    );
  });

  it('takes no word in a production org, where no removal is made, nor of a job the run’s file does not name', async () => {
    edition = 'Enterprise Edition';
    expect(await remove('--accept-unread-job', JOB, '--json')).toMatchObject({
      exit: 1,
      json: { refused: { code: 'PRODUCTION_TARGET' } },
    });

    expect((await remove('--accept-unread-job', fakeId('750', 2))).exit).toBe(2);
    expect(stderr).toContain(`(it names ${JOB})`);
    expect(marks()).toEqual([]);
  });
});

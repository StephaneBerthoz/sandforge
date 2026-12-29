/**
 * `--accept-unread-call` and `--accept-unread-job` in a production org, by the commands' own `main`:
 * the word alone, which writes a mark in the run's file and nothing in the
 * org, goes on where every removal is refused (`settlesAtAWordAlone`), its
 * own guard whole; a line that would write there stays refused. Refused with
 * the rest, a call whose window no sweep could check — the run's user told by
 * nothing, or nothing of the run left to date it — kept the next run of its
 * configuration refused with no way out: its listing named the word, and the
 * word met the same refusal.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import type { ForgeTargetAutomation } from '@sandforge/shared';
import { describeContacts } from '../src/test/describedContacts.js';
import { MEMORY_ORG_USER, MemoryRemovalOrg } from '../src/test/memoryRemovalOrg.js';
import { SYNC_RUNS_DIR, nodeSyncRunCreations } from '../src/modules/sync/SyncRunCreations.js';
import { SEED_RUNS_DIR } from '../src/modules/seed/SeedRunCreations.js';
import { earlierRunOpenOf, panelWayOut } from '../src/modules/sync/earlierRunOpen.js';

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
import { main as syncMain } from './sandforge-sync.js';
import { main as seedMain } from './sandforge-seed.js';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** The production org, as the page's registry names it: by its Organization Id. */
const ORG_ID = '00D000000000001AAA';
const SOURCE_ID = '00D000000000002AAA';
const A1 = fakeId('001', 1);
const JOB = fakeId('750', 1);

describe('--accept-unread-call in a production org', () => {
  let storage: string;
  let org: MemoryRemovalOrg;
  let stdout: string;
  let stderr: string;
  /** What the org answers of the run's Bulk API job; it holds it no longer unless a test says. */
  let jobState: string | undefined;
  /** When the run wrote, ten minutes ago, as the org dated what it created. */
  const at = new Date(Date.now() - 10 * 60_000).toISOString();
  const plus = (ms: number): string => new Date(Date.parse(at) + ms).toISOString();
  const word = `Contact@${at}`;

  beforeEach(() => {
    storage = mkdtempSync(join(tmpdir(), 'sandforge-production-word-'));
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(storage, 'journal'));
    org = new MemoryRemovalOrg();
    vi.mocked(removalOrg).mockReturnValue(org);
    vi.mocked(makeConn).mockReturnValue({
      version: org.version,
      query: vi.fn(async (soql: string, options?: { scanAll?: boolean }) =>
        soql.startsWith('SELECT Id, IsSandbox')
          ? { records: [{ Id: ORG_ID, IsSandbox: false }] }
          : soql.startsWith('SELECT OrganizationType')
            ? { records: [{ OrganizationType: 'Enterprise Edition' }] }
            : org.query(soql, options),
      ),
      queryMore: (url: string) => org.queryMore(url),
      request: (request: Parameters<MemoryRemovalOrg['request']>[0]) => org.request(request),
      bulk2: {
        job: () => ({
          check: async () => {
            if (jobState === undefined) {
              throw new Error('NOT_FOUND: The requested resource does not exist');
            }
            return { state: jobState };
          },
        }),
      },
    } as unknown as Connection);
    jobState = undefined;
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
    rmSync(storage, { recursive: true, force: true });
  });

  /** A Sync run of the page's into the production org, as its file reads: `lines` after its head. */
  const syncRun = (lines: unknown[], head: Record<string, unknown> = {}): string => {
    const dir = join(storage, SYNC_RUNS_DIR);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'run-panel.ndjson');
    const run = {
      runId: 'run-panel',
      configId: 'cfg-1',
      configName: 'Contacts',
      sourceOrgId: SOURCE_ID,
      targetOrgId: ORG_ID,
      startedAt: at,
      answersNameJobs: true,
      ...head,
    };
    writeFileSync(file, [{ run }, ...lines].map((line) => JSON.stringify(line)).join('\n') + '\n');
    return file;
  };
  /** The run's call of contacts, then its end: it broke once out. */
  const brokenCall = [
    { sending: { object: 'Contact', rows: 3, at } },
    { broken: { object: 'Contact', rows: 3, at, brokeAt: plus(1_000) } },
    { end: { at: plus(2_000), status: 'failure' } },
  ];

  /** A command's `main`, its exit code: 0 when it returns. */
  const exitOf = async (main: (argv: string[]) => Promise<void>, ...args: string[]) => {
    stdout = '';
    stderr = '';
    try {
      await main(['node', 'sandforge.ts', ...args]);
      return 0;
    } catch (err: unknown) {
      return Number(/exit (\d+)/.exec(String(err))?.[1] ?? -1);
    }
  };
  /** Why the next run of the configuration is refused, as the page reads its earlier runs. */
  const nextRunRefusal = async (): Promise<string | undefined> => {
    const runs = nodeSyncRunCreations(storage);
    return (
      await earlierRunOpenOf(
        {
          list: () => runs.list(),
          pathOf: (runId) => runs.pathOf(runId),
          target: { targetOrgId: ORG_ID },
          wayOut: panelWayOut,
        },
        { id: 'cfg-1', sourceOrgId: SOURCE_ID },
        [{ objectApiName: 'Contact' }],
        new Map(),
      )
    ).refusal;
  };

  it('settles at the word the call of a run whose user nothing tells, writing nothing in the org, and the next run goes', async () => {
    const file = syncRun(brokenCall);
    expect(await nextRunRefusal()).toContain('that broke once it was out');

    // Its listing cannot look, and names the word.
    expect(
      await exitOf(syncMain, '--remove', file, '--target', 'PROD', '--sweep-list', '--json'),
    ).toBe(3);
    expect(JSON.parse(stdout).inFlightCall).toMatchObject({ unchecked: 'userUnknown' });
    expect(stderr).toContain(
      `--accept-unread-call ${word} of the removal of the run's file settles it at your word, ` +
        'deleting nothing: the org takes no delete, and nothing of the run is undone there',
    );
    expect(stderr).not.toContain('takes back the rest of the run');

    expect(
      await exitOf(
        syncMain,
        '--remove',
        file,
        '--target',
        'PROD',
        '--accept-unread-call',
        word,
        '--json',
      ),
    ).toBe(0);
    expect(JSON.parse(stdout).inFlightCall).toMatchObject({ settled: true, by: 'accepted' });
    expect(stderr).toContain('PROD takes no delete: the removal is not made there');
    expect(JSON.parse(readFileSync(file, 'utf8').trim().split('\n').at(-1) ?? '')).toMatchObject({
      callSettled: { object: 'Contact', at, by: 'accepted' },
    });
    expect(org.deletes).toEqual([]);
    expect(await nextRunRefusal()).toBeUndefined();

    // Listed again, nothing names the call: its listing still cannot look
    // for the run's user, and ends as a refused sweep would, on 3.
    await exitOf(syncMain, '--remove', file, '--target', 'PROD', '--sweep-list', '--json');
    expect(JSON.parse(stdout)).not.toHaveProperty('inFlightCall');
    expect(stderr).not.toContain('--accept-unread-call');
  });

  it('settles at the word the call of a run none of whose records is left in the org or its recycle bin, writing nothing', async () => {
    // Its account deleted by hand and purged: nothing of the run dates the window.
    const file = syncRun([
      { sending: { object: 'Account', rows: 1, at } },
      { object: 'Account', created: [A1], at },
      ...brokenCall,
    ]);

    expect(
      await exitOf(syncMain, '--remove', file, '--target', 'PROD', '--sweep-list', '--json'),
    ).toBe(3);
    expect(JSON.parse(stdout).inFlightCall).toMatchObject({ unchecked: 'runGone' });

    expect(
      await exitOf(
        syncMain,
        '--remove',
        file,
        '--target',
        'PROD',
        '--accept-unread-call',
        word,
        '--json',
      ),
    ).toBe(0);
    expect(JSON.parse(stdout).inFlightCall).toMatchObject({
      settled: true,
      by: 'accepted',
      unchecked: 'runGone',
    });
    expect(org.deletes).toEqual([]);
    expect(await nextRunRefusal()).toBeUndefined();
  });

  it('keeps the word’s own guard: refused while a record of the call is tied to the run in the org, nothing written', async () => {
    const file = syncRun([
      { sending: { object: 'Account', rows: 1, at } },
      { object: 'Account', created: [A1], at },
      ...brokenCall,
    ]);
    describeContacts(org);
    org.add('Account', { Id: A1, CreatedById: MEMORY_ORG_USER }, at);
    const C1 = fakeId('003', 1);
    org.add('Contact', { Id: C1, AccountId: A1, CreatedById: MEMORY_ORG_USER }, plus(1_000));
    const before = readFileSync(file, 'utf8');

    expect(
      await exitOf(
        syncMain,
        '--remove',
        file,
        '--target',
        'PROD',
        '--accept-unread-call',
        word,
        '--json',
      ),
    ).toBe(1);
    expect(stderr).toContain('UNREAD_CALL_READABLE');
    // No sweep deletes there: sent to one, the person met its refusal.
    expect(stderr).toContain(
      '1 tied to the run, which no command deletes there; --sweep-list lists them, and settles ' +
        'the call once those tied to the run are deleted in the org itself',
    );
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(org.deletes).toEqual([]);
    expect(await nextRunRefusal()).toContain('that broke once it was out');

    // As it says: deleted in the org itself, the list settles the call.
    org.trash('Contact', C1);
    await exitOf(syncMain, '--remove', file, '--target', 'PROD', '--sweep-list', '--json');
    expect(JSON.parse(stdout).inFlightCall).toMatchObject({ settled: true, by: 'sweep-list' });
    expect(await nextRunRefusal()).toBeUndefined();
  });

  it('stays refused for a production org where the line would write: a sweep, a mute', async () => {
    const plain = syncRun(brokenCall);
    const before = readFileSync(plain, 'utf8');
    for (const extra of [['--sweep'], ['--mute-automation']]) {
      expect(
        await exitOf(
          syncMain,
          '--remove',
          plain,
          '--target',
          'PROD',
          '--accept-unread-call',
          word,
          ...extra,
        ),
      ).toBe(1);
      expect(stderr).toContain('refused (PRODUCTION_TARGET)');
    }
    expect(readFileSync(plain, 'utf8')).toBe(before);
    expect(await nextRunRefusal()).toContain('that broke once it was out');
  });

  for (const [what, lines, said] of [
    [
      'wrote over an account, which a colleague changed since',
      [
        { overwriting: { object: 'Account', backup: 'bk-1', ids: [A1], at } },
        { overwrote: { object: 'Account', notWritten: [], at } },
      ],
      '1 record(s) the run wrote over keep its values: no command gives them back in PROD',
    ],
    [
      'deleted an account, as the source had',
      [{ deleted: { object: 'Account', ids: [A1], at } }],
      '1 record(s) the run deleted stay in the recycle bin of PROD',
    ],
  ] as const) {
    it(`settles at the word the call of a run that ${what}, leaving that as it is, and the next run goes`, async () => {
      // Refused for what its removal gives back, the call had no way out:
      // its listing named the word, and the word met PRODUCTION_TARGET.
      const file = syncRun([...lines, ...brokenCall]);
      // Changed since by someone else: who last modified it tells no user.
      org.add('Account', {
        Id: A1,
        CreatedById: fakeId('005', 9),
        LastModifiedById: fakeId('005', 9),
      });
      const update = vi.spyOn(org, 'update');

      expect(
        await exitOf(syncMain, '--remove', file, '--target', 'PROD', '--sweep-list', '--json'),
      ).toBe(3);
      expect(stderr).toContain(`--accept-unread-call ${word}`);

      // Partial: what the run wrote over, or deleted, is left as it is.
      expect(
        await exitOf(
          syncMain,
          '--remove',
          file,
          '--target',
          'PROD',
          '--accept-unread-call',
          word,
          '--json',
        ),
      ).toBe(3);
      expect(JSON.parse(stdout).inFlightCall).toMatchObject({ settled: true, by: 'accepted' });
      expect(JSON.parse(stdout).result).toMatchObject({ status: 'partial', planned: 0 });
      expect(stderr).toContain(said);
      expect(org.deletes).toEqual([]);
      expect(update).not.toHaveBeenCalled();
      expect(await nextRunRefusal()).toBeUndefined();
    });
  }

  it('names, in a production org, the way out of a run whose records two users created, and that way settles the call', async () => {
    // Sent to the run's removal, refused in production, the person met the
    // same refusal again.
    const A2 = fakeId('001', 2);
    const file = syncRun([
      { sending: { object: 'Account', rows: 2, at } },
      { object: 'Account', created: [A1, A2], at },
      ...brokenCall,
    ]);
    org.add('Account', { Id: A1, CreatedById: MEMORY_ORG_USER }, at);
    org.add('Account', { Id: A2, CreatedById: fakeId('005', 42) }, at);

    expect(
      await exitOf(syncMain, '--remove', file, '--target', 'PROD', '--sweep-list', '--json'),
    ).toBe(3);
    expect(JSON.parse(stdout).listing.refusal).toContain(
      "The run's records were created by 2 different users",
    );
    expect(
      await exitOf(syncMain, '--remove', file, '--target', 'PROD', '--accept-unread-call', word),
    ).toBe(1);
    expect(stderr).toContain('UNREAD_CALL_READABLE');
    expect(stderr).toContain(
      "Should --sweep-list be refused, two users having created the run's records, delete them " +
        'in the org itself, where no removal deletes, then empty them from its recycle bin: once ' +
        'neither holds any of them, --accept-unread-call settles the call.',
    );
    expect(stderr).not.toContain("the run's removal without --accept-unread-call deletes them");

    // As it says: deleted in the org itself, then emptied from its recycle bin.
    for (const id of [A1, A2]) {
      org.trash('Account', id);
      org.purge(id);
    }
    expect(
      await exitOf(
        syncMain,
        '--remove',
        file,
        '--target',
        'PROD',
        '--accept-unread-call',
        word,
        '--json',
      ),
    ).toBe(0);
    expect(JSON.parse(stdout).inFlightCall).toMatchObject({ settled: true, by: 'accepted' });
    expect(org.deletes).toEqual([]);
    expect(await nextRunRefusal()).toBeUndefined();
  });

  /** A job of the run no line of its file answers, sent before its call. */
  const openJob = [
    { sending: { object: 'Contact', rows: 300, at: plus(-60_000) } },
    { sending: { object: 'Contact', rows: 300, at: plus(-60_000), job: JOB } },
  ];

  it('settles at the word a job the org can no longer read, then the call its listing names, writing nothing', async () => {
    // Both words were named by the listing and refused PRODUCTION_TARGET:
    // nothing settled that job in a production org.
    const file = syncRun([...openJob, ...brokenCall]);

    expect(
      await exitOf(syncMain, '--remove', file, '--target', 'PROD', '--sweep-list', '--json'),
    ).toBe(3);
    expect(stderr).toContain(`--accept-unread-job ${JOB} settles it`);
    // The call's word goes alone only once no job is left to read back.
    expect(stderr).toContain(
      `--accept-unread-call ${word} of the removal of the run's file settles it at your word, ` +
        `once Bulk API job ${JOB} is settled, deleting nothing: the org takes no delete, and ` +
        'nothing of the run is undone there',
    );
    expect(stderr).not.toContain('takes back the rest of the run');
    expect(
      await exitOf(syncMain, '--remove', file, '--target', 'PROD', '--accept-unread-call', word),
    ).toBe(1);
    expect(stderr).toContain('refused (PRODUCTION_TARGET)');

    const accept = ['--accept-unread-job', JOB];
    expect(await exitOf(syncMain, '--remove', file, '--target', 'PROD', ...accept, '--json')).toBe(
      3,
    );
    expect(JSON.parse(stdout).jobsSettled).toMatchObject([{ job: JOB, by: 'accepted' }]);
    expect(JSON.parse(stdout).result).toMatchObject({ status: 'partial', planned: 0 });
    expect(stderr).toContain(`1 call(s) of the run stay named: ${word}`);

    accept.splice(0, 2, '--accept-unread-call', word);
    expect(await exitOf(syncMain, '--remove', file, '--target', 'PROD', ...accept, '--json')).toBe(
      0,
    );
    expect(org.deletes).toEqual([]);
    expect(await nextRunRefusal()).toBeUndefined();
  });

  it('settles a job and a call in one line, and no call while the job runs still', async () => {
    const file = syncRun([...openJob, ...brokenCall]);
    const both = ['--accept-unread-job', JOB, '--accept-unread-call', word];
    const before = readFileSync(file, 'utf8');

    // Running still, what it creates may date the call's window yet.
    jobState = 'InProgress';
    expect(await exitOf(syncMain, '--remove', file, '--target', 'PROD', ...both, '--json')).toBe(3);
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(stderr).toContain('--accept-unread-call waits: what a Bulk API job of the run');
    expect(stderr).toContain(`1 Bulk API job(s) of the run stay named: ${JOB}`);
    expect(stderr).toContain(`1 call(s) of the run stay named: ${word}`);

    jobState = undefined;
    expect(await exitOf(syncMain, '--remove', file, '--target', 'PROD', ...both, '--json')).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({
      inFlightCall: { settled: true, by: 'accepted' },
      jobsSettled: [{ job: JOB, by: 'accepted' }],
      result: { status: 'success', planned: 0 },
    });
    expect(org.deletes).toEqual([]);
  });

  it('says, of a job settled at the word alone, the records the run created that stay', async () => {
    const file = syncRun([
      { sending: { object: 'Account', rows: 1, at: plus(-90_000) } },
      { object: 'Account', created: [A1], at: plus(-90_000) },
      ...openJob,
      { end: { at: plus(2_000), status: 'failure' } },
    ]);
    org.add('Account', { Id: A1, CreatedById: MEMORY_ORG_USER }, plus(-90_000));

    expect(
      await exitOf(
        syncMain,
        '--remove',
        file,
        '--target',
        'PROD',
        '--accept-unread-job',
        JOB,
        '--json',
      ),
    ).toBe(3);

    expect(JSON.parse(stdout).jobsSettled).toMatchObject([{ job: JOB, by: 'accepted' }]);
    expect(stderr).toContain(
      '1 record(s) the run created are in its file: no command deletes them from PROD, they are ' +
        'yours to delete by hand where they are still there',
    );
    expect(org.deletes).toEqual([]);
  });

  it('says, without --json, that the removal is not made there, and no removal summary after it', async () => {
    const file = syncRun(brokenCall);

    expect(
      await exitOf(syncMain, '--remove', file, '--target', 'PROD', '--accept-unread-call', word),
    ).toBe(0);

    expect(stdout).toContain('PROD takes no delete: the removal is not made there');
    expect(stdout).not.toMatch(/removal: SUCCESS/i);
  });

  it('settles at the word a seed’s call and job into a production org the same way', async () => {
    const dir = join(storage, 'journal', SEED_RUNS_DIR);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'sandforge-seed-production.ndjson');
    writeFileSync(
      file,
      [
        {
          run: {
            runId: 'sandforge-seed-production',
            configId: 'sandforge-seed',
            configName: 'sandforge-seed',
            sourceOrgId: 'PROD',
            targetOrgId: 'PROD',
            targetOrganizationId: ORG_ID,
            startedAt: at,
            answersNameJobs: true,
          },
        },
        ...openJob,
        ...brokenCall,
      ]
        .map((line) => JSON.stringify(line))
        .join('\n') + '\n',
    );

    expect(
      await exitOf(
        seedMain,
        '--remove',
        file,
        '--target',
        'PROD',
        '--accept-unread-job',
        JOB,
        '--accept-unread-call',
        word,
        '--json',
      ),
    ).toBe(0);
    expect(JSON.parse(stdout).inFlightCall).toMatchObject({ settled: true, by: 'accepted' });
    expect(JSON.parse(stdout).jobsSettled).toMatchObject([{ job: JOB, by: 'accepted' }]);
    // Its removal is not made: it says so, as Sync's does.
    expect(stderr).toContain('PROD takes no delete: the removal is not made there');
    expect(JSON.parse(stdout).result).toMatchObject({ status: 'success', planned: 0 });
    expect(org.deletes).toEqual([]);
  });
});

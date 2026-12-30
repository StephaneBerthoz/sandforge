/**
 * The removal of `sandforge sync` beside what this machine keeps of the run:
 * taken back from its summary, saved anywhere, what it did is kept beside the
 * run's file too, which `sandforge audit --left` and Reports read; a Bulk
 * API job the run left open is said open, with when the next removal ends it,
 * under `jobsUnanswered` too; and a job the org can no longer be asked about
 * is settled at the person's word alone, `--accept-unread-job`, as Seed's.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import type { SyncConfig, SyncExecutionResult } from '@sandforge/shared';
import type { SyncOrchestratorDeps } from '../src/modules/sync/SyncOrchestrator.js';
import { MemoryRemovalOrg } from '../src/test/memoryRemovalOrg.js';
import { SYNC_RUNS_DIR, nodeSyncRunCreations } from '../src/modules/sync/SyncRunCreations.js';
import { leavesSome, readOrgInventory } from '../src/modules/audit/orgInventory.js';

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

/** What the engine does with the run it is handed. */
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

import { loadOrg, makeConn } from './sfSession.js';
import { removalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import { main } from './sandforge-sync.js';
import { leftLines } from './sandforge-audit.js';

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ORG_ID = '00D000000000002AAA';
const A1 = fakeId('001', 1);
const A2 = fakeId('001', 2);
const JOB = fakeId('750', 1);

const argv = (...args: string[]): string[] => ['node', 'sandforge-sync.ts', ...args];

/** The folder the command keeps its runs' files in. */
const journal = (): string => process.env['SANDFORGE_JOURNAL_DIR'] ?? '';

/** What this machine lists as left in the org, run by run. */
const left = async () =>
  (
    await readOrgInventory(
      {
        panelIds: [],
        organizationId: ORG_ID,
        formerOrganizationIds: [],
        names: ['TGT'],
        lineAlias: 'TGT',
      },
      { journalRoot: journal(), sasDirs: [], muteLeasesDir: join(dir, 'leases'), trail: [] },
    )
  ).rows
    .filter(leavesSome)
    .map((row) => ({ runId: row.runId, objects: row.objects }));

let dir: string;
let stdout: string;
let stderr: string;
let org: MemoryRemovalOrg;
/** How the org answers the job a test's run left, by its id. */
let job: { check: () => Promise<Record<string, unknown>>; abort: () => Promise<void> };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-mark-'));
  rmSync(join(journal(), SYNC_RUNS_DIR), { recursive: true, force: true });
  org = new MemoryRemovalOrg({});
  vi.mocked(removalOrg).mockReturnValue(org);
  job = { check: async () => ({ state: 'JobComplete' }), abort: async () => undefined };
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
    bulk2: {
      job: () => ({
        check: () => job.check(),
        abort: () => job.abort(),
        getSuccessfulResults: async () => {
          throw new Error('INVALIDJOBSTATE: the job is not complete');
        },
      }),
    },
  } as unknown as Connection);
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
  engine.run = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe('sandforge-sync --remove, beside the run file its summary names', () => {
  it('keeps what a removal from a summary saved elsewhere did beside the run file: this machine lists nothing left', async () => {
    // Run for real, as a seed's: every record taken back from the summary,
    // and the run still listed by sandforge audit --left as leaving them.
    const at = new Date(Date.now() - 60_000).toISOString();
    org.add('Account', { Id: A1 }, at);
    org.add('Account', { Id: A2 }, at);
    engine.run = async (deps, config) => {
      deps.creations?.note('Account', [A1, A2]);
      return {
        configId: config.id,
        operationId: 'op-mark',
        status: 'success',
        objectResults: [],
        totalProcessed: 2,
        totalSuccess: 2,
        totalFailed: 0,
        totalSkipped: 0,
        duration: 10,
        timestamp: new Date().toISOString(),
      };
    };
    await main(argv('--source', 'SRC', '--target', 'TGT', '--object', 'Account', '--json'));
    const summary = join(dir, 'elsewhere', 'sync.json');
    mkdirSync(join(dir, 'elsewhere'));
    writeFileSync(summary, stdout);
    expect(JSON.parse(stdout).created.runFile).toContain(SYNC_RUNS_DIR);
    expect(await left()).toEqual([
      { runId: expect.any(String), objects: [{ objectApiName: 'Account', left: 2 }] },
    ]);

    stdout = '';
    await main(argv('--remove', summary, '--target', 'TGT', '--json'));

    expect(org.all('Account')).toEqual([]);
    expect(JSON.parse(stdout)).toMatchObject({ result: { status: 'success', planned: 2 } });
    expect(await left()).toEqual([]);
    expect(stderr).not.toContain('What this removal did');
  });

  it('says a job the run left open ten minutes ago open and never closed, from when the next removal ends it, under jobsUnanswered', async () => {
    const opened = new Date(Date.now() - 10 * 60_000);
    const runs = join(journal(), SYNC_RUNS_DIR);
    mkdirSync(runs, { recursive: true });
    const file = join(runs, 'sandforge-sync-open.ndjson');
    writeFileSync(
      file,
      [
        {
          run: {
            runId: 'sandforge-sync-open',
            configId: 'sandforge-sync',
            configName: 'sandforge-sync',
            sourceOrgId: 'SRC',
            targetOrgId: 'TGT',
            targetOrganizationId: ORG_ID,
            startedAt: opened.toISOString(),
            answersNameJobs: true,
          },
        },
        { sending: { object: 'Contact', rows: 300, at: opened.toISOString() } },
        { sending: { object: 'Contact', rows: 300, at: opened.toISOString(), job: JOB } },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n') + '\n',
    );
    const abort = vi.fn(async () => undefined);
    // As the org answers a job its sender never closed: Open, dated when opened.
    job = {
      check: async () => ({
        id: JOB,
        state: 'Open',
        createdDate: opened.toISOString().replace('Z', '+0000'),
      }),
      abort,
    };

    // A job not read back keeps the removal at 3.
    await expect(main(argv('--remove', file, '--target', 'TGT', '--json'))).rejects.toThrow(
      'exit 3',
    );

    const until = new Date(opened.getTime() + 3_600_000).toISOString();
    expect(stderr).toContain(
      `  Bulk API job ${JOB} (Contact): open, never closed: it writes nothing unless it is ` +
        `closed; from ${until.slice(11, 16)} UTC the next --remove ends it`,
    );
    expect(JSON.parse(stdout)).toMatchObject({
      jobsUnanswered: [
        { job: JOB, objectApiName: 'Contact', rows: 300, state: 'open', openUntil: until },
      ],
      result: { status: 'partial' },
    });
    expect(abort).not.toHaveBeenCalled();
    expect(readFileSync(file, 'utf8')).not.toContain('readBack');
  });
});

describe('sandforge-sync --remove, a job the org can no longer be asked about', () => {
  /** A Sync run that ended on an error while its job of 300 contacts ran, sent at `sent`. */
  const failedDuring = (sent: Date): string => {
    const runs = join(journal(), SYNC_RUNS_DIR);
    mkdirSync(runs, { recursive: true });
    const file = join(runs, 'sandforge-sync-failed.ndjson');
    writeFileSync(
      file,
      [
        {
          run: {
            runId: 'sandforge-sync-failed',
            configId: 'sandforge-sync',
            configName: 'sandforge-sync',
            sourceOrgId: 'SRC',
            targetOrgId: 'TGT',
            targetOrganizationId: ORG_ID,
            startedAt: sent.toISOString(),
            answersNameJobs: true,
          },
        },
        { sending: { object: 'Contact', rows: 300, at: sent.toISOString() } },
        { sending: { object: 'Contact', rows: 300, at: sent.toISOString(), job: JOB } },
        { end: { at: new Date(sent.getTime() + 5_000).toISOString(), status: 'failure' } },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n') + '\n',
    );
    return file;
  };
  const lastLine = (file: string): unknown =>
    JSON.parse(readFileSync(file, 'utf8').trim().split('\n').at(-1) ?? '');

  beforeEach(() => {
    // As the org answers a job it no longer holds.
    job = {
      check: async () => {
        throw new Error('NOT_FOUND: The requested resource does not exist');
      },
      abort: async () => undefined,
    };
  });

  it('says what its listing sees, through the run’s writes though the run ended, and is settled at the person’s word, the removal then ending 0', async () => {
    const file = failedDuring(new Date(Date.now() - 10 * 60_000));

    await expect(main(argv('--remove', file, '--target', 'TGT', '--json'))).rejects.toThrow(
      'exit 3',
    );
    // A Sync run is swept through its writes whether it ended or not.
    expect(stderr).toContain(
      "--sweep-list shows what the run's user created on Contact in the run's window, from " +
        'its first write to a minute after its last: it cannot see a record the job dated ' +
        `later, nor one created since a removal of the run began. Once you are sure nothing of ` +
        `it is left, --accept-unread-job ${JOB} settles it: it is priced to have ended since `,
    );
    expect(JSON.parse(stdout)).toMatchObject({
      jobsUnanswered: [{ job: JOB, state: 'unread' }],
      unreadJobs: [JOB],
      result: { status: 'partial' },
    });

    stdout = '';
    await main(argv('--remove', file, '--target', 'TGT', '--accept-unread-job', JOB, '--json'));

    expect(stderr).toContain(
      `  Bulk API job ${JOB} of 300 Contact row(s), not read back, is settled as you accepted ` +
        '(--accept-unread-job)',
    );
    // The job accepted is the job settled: the removal is no longer partial.
    expect(JSON.parse(stdout)).toMatchObject({
      jobsSettled: [{ job: JOB, objectApiName: 'Contact', rows: 300, by: 'accepted' }],
      result: { status: 'success' },
    });
    expect(JSON.parse(stdout)).not.toHaveProperty('jobsUnanswered');
    expect(lastLine(file)).toMatchObject({ job: JOB, readBack: true, settledBy: 'accepted' });

    // Named no more, and never as a run that created nothing.
    stdout = '';
    const saidBefore = stderr.length;
    await main(argv('--remove', file, '--target', 'TGT', '--json'));
    expect(stderr.slice(saidBefore)).toContain(
      "The run's file names nothing it created: there is nothing of it to delete from the file.",
    );
    expect(stderr.slice(saidBefore)).toContain(`  Bulk API job ${JOB} (Contact), sent `);
    expect(stderr.slice(saidBefore)).not.toContain('The run created nothing');
    expect(JSON.parse(stdout)).toMatchObject({ result: { status: 'success' } });
  });

  it('refuses a job accepted before the time it is priced to end, deleting nothing', async () => {
    const file = failedDuring(new Date());
    const before = readFileSync(file, 'utf8');

    await expect(
      main(argv('--remove', file, '--target', 'TGT', '--accept-unread-job', JOB, '--json')),
    ).rejects.toThrow('exit 1');

    expect(stderr).toContain(
      `refused (UNREAD_JOB_NOT_ENDED): --accept-unread-job ${JOB}: the job is priced to end by `,
    );
    expect(JSON.parse(stdout)).toMatchObject({
      tool: 'sandforge-sync',
      refused: { code: 'UNREAD_JOB_NOT_ENDED' },
    });
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(org.deletes).toEqual([]);
  });

  it('refuses, before any org, a job its file names nowhere, and the flag with --sweep-list', async () => {
    const file = failedDuring(new Date(Date.now() - 10 * 60_000));
    vi.mocked(makeConn).mockClear();
    const other = fakeId('750', 2);

    await expect(
      main(argv('--remove', file, '--target', 'TGT', '--accept-unread-job', other)),
    ).rejects.toThrow('exit 2');
    await expect(
      main(argv('--remove', file, '--target', 'TGT', '--sweep-list', '--accept-unread-job', JOB)),
    ).rejects.toThrow('exit 2');

    expect(stderr).toContain(
      `--accept-unread-job ${other}: the run's file names no Bulk API job of that id that no ` +
        `line of it answers (it names ${JOB}).`,
    );
    expect(stderr).toContain('list first, then give --accept-unread-job to the removal.');
    expect(makeConn).not.toHaveBeenCalled();
  });

  it('says in audit --left a call that broke once out, not as a run stopped during it', () => {
    const lines = leftLines(
      {
        readAt: new Date().toISOString(),
        rows: [
          {
            kind: 'sync',
            module: 'sync',
            surface: 'cli',
            runId: 'sandforge-sync-broke',
            state: 'ended',
            objects: [],
            inFlightCall: {
              objectApiName: 'Contact',
              rows: 2,
              at: '2026-12-01T10:02:00.000Z',
              broke: true,
            },
            takeBack: { command: { tool: 'sync', words: ['--remove', 'f', '--target', 'TGT'] } },
          },
        ],
        notTracked: [],
        unread: [],
        panelRead: false,
        organizationIdKnown: true,
      },
      'TGT',
      dir,
    ).join('\n');

    expect(lines).toContain('a call of 2 Contact row(s) broke once it was out, ');
    expect(lines).not.toContain('stopped during a call');
  });

  it('is named by audit --left with what its listing sees of a Sync run, ended or not', () => {
    const lines = leftLines(
      {
        readAt: new Date().toISOString(),
        rows: [
          {
            kind: 'sync',
            module: 'sync',
            surface: 'cli',
            runId: 'sandforge-sync-failed',
            state: 'ended',
            objects: [],
            jobsUnanswered: [
              { job: JOB, objectApiName: 'Contact', rows: 300, at: '2026-12-01T10:02:00.000Z' },
            ],
            takeBack: { command: { tool: 'sync', words: ['--remove', 'f', '--target', 'TGT'] } },
          },
        ],
        notTracked: [],
        unread: [],
        panelRead: false,
        organizationIdKnown: true,
      },
      'TGT',
      dir,
    );

    expect(lines.join('\n')).toContain(
      `settled by --accept-unread-job ${JOB} of the removal alone, once you are sure nothing ` +
        "of it is left: its --sweep-list looks at Contact in the run's window, from its first " +
        'write to a minute after its last, and sees no record the job dated later',
    );
  });
});

describe('sandforge-sync --remove, the job of a run of the page, its target named by its Organization Id alone', () => {
  // The page's recorder heads a run's file with the registry's id of its
  // target, the org's Organization Id, and no targetOrganizationId: the
  // command the card gives for a job, by the org's alias, was refused for it
  // (exit 2, "give --target 00D…"), and the job had no way out.
  const pageRun = async (
    target: { targetOrgId: string; targetOrganizationId?: string } = { targetOrgId: ORG_ID },
  ): Promise<string> => {
    // Sent ten minutes ago: past the time the job is priced to end.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 10 * 60_000 });
    try {
      const recorder = nodeSyncRunCreations(journal()).recorder({
        runId: 'run-of-the-page',
        configId: 'cfg-1',
        configName: 'Contacts',
        sourceOrgId: 'org-source',
        ...target,
      });
      recorder.sending?.('Contact', 300);
      recorder.sending?.('Contact', 300, { job: JOB });
      await recorder.end({ status: 'failure' });
      await recorder.flush();
    } finally {
      vi.useRealTimers();
    }
    return nodeSyncRunCreations(journal()).pathOf('run-of-the-page');
  };

  beforeEach(() => {
    // As the org answers a job it no longer holds.
    job = {
      check: async () => {
        throw new Error('NOT_FOUND: The requested resource does not exist');
      },
      abort: async () => undefined,
    };
  });

  it('takes the card’s command, by the org’s alias, to that org, and settles the job there', async () => {
    const file = await pageRun();

    await main(
      argv('--remove', file, '--target', 'DEV-SANDBOX', '--accept-unread-job', JOB, '--json'),
    );

    expect(vi.mocked(loadOrg)).toHaveBeenCalledWith('DEV-SANDBOX');
    expect(JSON.parse(stdout)).toMatchObject({
      jobsSettled: [{ job: JOB, objectApiName: 'Contact', rows: 300, by: 'accepted' }],
      result: { status: 'success' },
    });
  });

  it('takes a run into a sandbox refreshed since it was registered by the Id its file says the org answered with', async () => {
    const file = await pageRun({ targetOrgId: '00D000000000008AAA', targetOrganizationId: ORG_ID });

    await main(
      argv('--remove', file, '--target', 'DEV-SANDBOX', '--accept-unread-job', JOB, '--json'),
    );

    expect(JSON.parse(stdout)).toMatchObject({ result: { status: 'success' } });
  });

  it('refuses, once typed, an alias of another org, deleting nothing, and names the page of a run of the panel', async () => {
    const file = await pageRun();
    const other = '00D000000000009AAA';
    vi.mocked(makeConn).mockReturnValue({
      query: vi.fn(async (soql: string) =>
        soql.startsWith('SELECT OrganizationType')
          ? { records: [{ OrganizationType: 'Developer Edition' }], totalSize: 1 }
          : { records: [{ Id: other, IsSandbox: false }], totalSize: 1 },
      ),
      queryMore: vi.fn(),
      identity: async () => ({ user_id: fakeId('005', 7) }),
    } as unknown as Connection);

    await expect(
      main(argv('--remove', file, '--target', 'OTHER', '--accept-unread-job', JOB, '--json')),
    ).rejects.toThrow('exit 1');

    expect(stderr + stdout).toContain(`OTHER is not the org the run wrote to (${ORG_ID})`);
    expect(stderr).toContain(
      'if OTHER is that sandbox, refreshed before the run, delete what the run created on the ' +
        "Sync page's History tab.",
    );
    expect(readFileSync(file, 'utf8')).not.toContain('"settledBy"');
  });
});

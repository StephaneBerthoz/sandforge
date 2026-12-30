import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import type { ForgeSweepListing, ForgeTargetAutomation, MutedAutomation } from '@sandforge/shared';
import { CALL_PRINTS_SUFFIX } from '../src/core/common/callPrints.js';
import { newPrintKey, printsOf } from '../src/core/common/rowPrints.js';
import { describeContacts } from '../src/test/describedContacts.js';
import { MEMORY_ORG_USER, MemoryRemovalOrg } from '../src/test/memoryRemovalOrg.js';
import { nodeSyncIdMap } from '../src/modules/sync/SyncIdMap.js';
import { noteRunBegun, noteRunWritten } from '../src/modules/audit/auditTrail.js';
import {
  noteRunsAs,
  noteStorageSaid,
  noteStorageWritten,
  uncountedWritesOf,
} from '../src/modules/forge/storageWritten.js';
import { SYNC_RUNS_DIR, nodeSyncRunCreations } from '../src/modules/sync/SyncRunCreations.js';
import { auditTrailFileOf, auditTrailFolderOf } from '../src/modules/audit/diskAuditTrail.js';
import { earlierRunOpenOf } from '../src/modules/sync/earlierRunOpen.js';
import { cliEarlierRuns } from './syncEarlierRuns.js';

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
/** What the target runs as the removal writes, as it reads it: nothing, unless a test says what. */
const automationRead = vi.fn(async (): Promise<ForgeTargetAutomation> => ({
  objectsRead: [],
  objects: [],
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 0,
}));
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(() => ({ read: automationRead })),
}));
// The sweep as it is, unless a test says what its listing found.
vi.mock('../src/modules/forge/ForgeRunSweep.js', async (original) => {
  const actual = await original<typeof import('../src/modules/forge/ForgeRunSweep.js')>();
  return {
    ...actual,
    listSweep: vi.fn(actual.listSweep),
    sweepParts: vi.fn(actual.sweepParts),
  };
});
// The mute as it is, unless a test says how the org refuses it.
vi.mock('../src/modules/forge/AutomationMuteLease.js', async (original) => {
  const actual = await original<typeof import('../src/modules/forge/AutomationMuteLease.js')>();
  return { ...actual, muteForRun: vi.fn(actual.muteForRun) };
});

import { makeConn } from './sfSession.js';
import { MuteRefusedError, muteForRun } from '../src/modules/forge/AutomationMuteLease.js';
import { removalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import { listSweep, sweepParts } from '../src/modules/forge/ForgeRunSweep.js';
import { bothRecorders, memoryCreations } from './syncRecorders.js';
import {
  cliAllowsDeletes,
  main,
  parseRemoveArgs,
  readRunSummary,
  removalsPathOf,
  runOfSummary,
  savedConfigStore,
} from './sandforge-sync.js';
import { configurationToldLines, removalRefusal, removalSummaryLines } from './syncRemovalLines.js';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ORG_ID = '00D000000000001AAA';
const A1 = fakeId('001', 1);
const A2 = fakeId('001', 2);
const C1 = fakeId('003', 1);

const argv = (...args: string[]): string[] => ['node', 'sandforge-sync.ts', ...args];

/** A run ten minutes ago that created two accounts and a contact. */
function summary(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const at = new Date(Date.now() - 10 * 60_000).toISOString();
  return {
    tool: 'sandforge-sync',
    source: 'SRC',
    target: 'TGT',
    targetOrgId: ORG_ID,
    dryRun: false,
    startedAt: new Date(Date.now() - 11 * 60_000).toISOString(),
    finishedAt: at,
    result: { status: 'success', objectResults: [] },
    created: {
      runId: 'sandforge-sync-1',
      lastWrittenAt: at,
      objects: [
        { objectApiName: 'Account', ids: [A1, A2] },
        { objectApiName: 'Contact', ids: [C1] },
      ],
    },
    elapsedMs: 900,
    ...overrides,
  };
}

/** Stop at `process.exit`, with its code and what was written to stderr. */
function stubExit(): { code: () => number | undefined; stderr: () => string } {
  let code: number | undefined;
  let stderr = '';
  vi.spyOn(process, 'exit').mockImplementation(((c?: number) => {
    code = c;
    throw new Error(`exit ${c}`);
  }) as never);
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
    stderr += chunk;
    return true;
  }) as never);
  return { code: () => code, stderr: () => stderr };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('parseRemoveArgs', () => {
  it('reads the summary, the target and the two switches', () => {
    expect(
      parseRemoveArgs(
        argv('--remove', 'run.json', '--target', 'TGT', '--include-changed', '--json'),
      ),
    ).toEqual({
      summaryPath: 'run.json',
      target: 'TGT',
      includeChanged: true,
      acceptAutomation: false,
      muteAutomation: false,
      json: true,
      sweep: false,
      sweepList: false,
      leaveUndeletable: false,
    });
    expect(
      parseRemoveArgs(argv('--remove', 'run.json', '--target', 'TGT', '--store', 'state')),
    ).toEqual({
      summaryPath: 'run.json',
      target: 'TGT',
      includeChanged: false,
      acceptAutomation: false,
      muteAutomation: false,
      json: false,
      store: 'state',
      sweep: false,
      sweepList: false,
      leaveUndeletable: false,
    });
    expect(
      parseRemoveArgs(argv('--remove', 'run.json', '--target', 'TGT', '--leave-undeletable')),
    ).toMatchObject({ leaveUndeletable: true });
    expect(
      parseRemoveArgs(argv('--remove', 'run.json', '--target', 'TGT', '--accept-automation')),
    ).toMatchObject({ acceptAutomation: true });
    expect(
      parseRemoveArgs(argv('--remove', 'run.json', '--target', 'TGT', '--sweep')),
    ).toMatchObject({ sweep: true, sweepList: false });
    expect(
      parseRemoveArgs(argv('--remove', 'run.json', '--target', 'TGT', '--sweep-list')),
    ).toMatchObject({ sweep: false, sweepList: true });
  });

  it('refuses a sweep and its listing asked together', () => {
    const exit = stubExit();
    expect(() =>
      parseRemoveArgs(argv('--remove', 'run.json', '--target', 'TGT', '--sweep', '--sweep-list')),
    ).toThrow('exit 2');
    expect(exit.stderr()).toContain('give one of them');
  });

  it('refuses a flag a removal does not read, and a line without its target', () => {
    const exit = stubExit();
    expect(() =>
      parseRemoveArgs(argv('--remove', 'run.json', '--target', 'TGT', '--object', 'Account')),
    ).toThrow('exit 2');
    expect(exit.stderr()).toContain('not "--object"');
    expect(() => parseRemoveArgs(argv('--remove', 'run.json'))).toThrow('exit 2');
    expect(() =>
      parseRemoveArgs(argv('--remove', 'a.json', '--remove', 'b.json', '--target', 'TGT')),
    ).toThrow('exit 2');
    expect(exit.stderr()).toContain('--remove is given twice');
  });
});

describe('readRunSummary', () => {
  it('reads the summary a run printed with --json', () => {
    const read = readRunSummary(JSON.stringify(summary()));
    expect('summary' in read && read.summary.created?.objects).toEqual([
      { objectApiName: 'Account', ids: [A1, A2] },
      { objectApiName: 'Contact', ids: [C1] },
    ]);
  });

  it('refuses what it cannot take a run back from, before any org is contacted', () => {
    expect(readRunSummary('not json')).toEqual({
      refusal: 'is not JSON: save the output of a run printed with --json.',
    });
    expect(readRunSummary(JSON.stringify({ ...summary(), tool: 'sandforge-clone' }))).toMatchObject(
      { refusal: expect.stringContaining('is not the summary of a sandforge sync run') },
    );
    expect(readRunSummary(JSON.stringify(summary({ dryRun: true })))).toMatchObject({
      refusal: expect.stringContaining('dry run'),
    });
    expect(readRunSummary(JSON.stringify(summary({ created: undefined })))).toMatchObject({
      refusal: expect.stringContaining('names nothing the run created'),
    });
    // An id that is not one never reaches a delete.
    const forged = summary();
    (forged.created as { objects: Array<{ ids: string[] }> }).objects[0].ids = ["x' OR Id != '"];
    expect(readRunSummary(JSON.stringify(forged))).toMatchObject({
      refusal: expect.stringContaining('created.objects.0.ids.0'),
    });
  });
});

describe('what the command takes back, and from where', () => {
  it('keeps what earlier removals left beside the summary, never in it', () => {
    expect(removalsPathOf('runs/run.json')).toBe('runs/run.removals.json');
    expect(removalsPathOf('run.out')).toBe('run.out.removals.json');
  });

  it('reads the run a summary names as the removal reads a kept run', () => {
    const read = readRunSummary(JSON.stringify(summary()));
    if (!('summary' in read)) throw new Error('refused');
    expect(runOfSummary(read.summary)).toMatchObject({
      runId: 'sandforge-sync-1',
      created: [
        { objectApiName: 'Account', ids: [A1, A2] },
        { objectApiName: 'Contact', ids: [C1] },
      ],
      end: { status: 'success' },
    });
  });

  it('reads when the run paused from its summary, and none from a summary printed before', () => {
    const pauses = [{ from: '2026-10-14T08:00:05.000Z', to: '2026-10-14T08:03:00.000Z' }];
    const ofRun = (created: Record<string, unknown>) => {
      const read = readRunSummary(
        JSON.stringify(summary({ created: { runId: 'run-1', objects: [], ...created } })),
      );
      if (!('summary' in read)) throw new Error('refused');
      return runOfSummary(read.summary);
    };

    expect(
      ofRun({ overwritten: [], objects: [{ objectApiName: 'Account', ids: [A1] }], pauses }),
    ).toHaveProperty('pauses', pauses);
    expect(ofRun({ objects: [{ objectApiName: 'Account', ids: [A1] }] })).not.toHaveProperty(
      'pauses',
    );
  });

  it('removes from a sandbox or a Developer Edition org, and refuses a production org', () => {
    expect(removalRefusal('TGT', { id: ORG_ID, sandbox: true })).toBeUndefined();
    expect(
      removalRefusal('TGT', { id: ORG_ID, sandbox: false, edition: 'Developer Edition' }),
    ).toBeUndefined();
    expect(
      removalRefusal('TGT', { id: ORG_ID, sandbox: false, edition: 'Enterprise Edition' }),
    ).toBe(
      'TGT is a production org (its Organization record says IsSandbox false, edition ' +
        'Enterprise Edition): sandforge sync deletes records of sandboxes and Developer ' +
        'Edition orgs only. Nothing was deleted.',
    );
  });

  it('replaces an attachment in a sandbox or a Developer Edition org, never in a production org', () => {
    // The earlier copy of a changed attachment goes once the new one is
    // written, where the guard lets the run delete: a Developer Edition org,
    // which says IsSandbox false, is typed as the panel types it.
    expect(cliAllowsDeletes({ id: ORG_ID, sandbox: true })).toBe(true);
    expect(cliAllowsDeletes({ id: ORG_ID, sandbox: false, edition: 'Developer Edition' })).toBe(
      true,
    );
    expect(cliAllowsDeletes({ id: ORG_ID, sandbox: false, edition: 'Enterprise Edition' })).toBe(
      false,
    );
    expect(cliAllowsDeletes({ id: ORG_ID, sandbox: false })).toBe(false);
  });

  it('names the configuration of a run it was given the store of, and says what it was told', () => {
    const read = readRunSummary(JSON.stringify(summary({ configId: 'cfg-1' })));
    if (!('summary' in read)) throw new Error('refused');
    expect(runOfSummary(read.summary)).toMatchObject({ configId: 'cfg-1' });

    expect(
      configurationToldLines('cfg-1', {
        readWhole: ['Account'],
        filesForgotten: 2,
        linksForgotten: 3,
      }),
    ).toEqual([
      'configuration cfg-1: its next run reads Account whole',
      'configuration cfg-1: 2 copied file(s) forgotten, copied again by its next run',
      'configuration cfg-1: 3 record(s) forgotten, which no later run points a lookup at',
    ]);
    expect(configurationToldLines(undefined, { readWhole: ['Account'] })).toEqual([]);
  });

  it('keeps in memory what a run created, each object in the order first written', () => {
    const kept = memoryCreations('run-1');
    kept.note('Account', [A1]);
    kept.note('Contact', [C1]);
    kept.note('Account', [A2]);
    kept.note('Account', []);

    expect(kept.created()).toEqual([
      { objectApiName: 'Account', ids: [A1, A2] },
      { objectApiName: 'Contact', ids: [C1] },
    ]);
    expect(kept.lastWrittenAt()).toEqual(expect.any(String));
  });

  it('keeps what a write created in the summary, which keeps no call, and leaves the file what no call answered', () => {
    const kept = memoryCreations('run-1');
    const inFile: string[] = [];
    const both = bothRecorders(kept, {
      runId: 'run-1',
      note: () => {
        throw new Error('every id would go into the file twice');
      },
      noteUnanswered: (_objectApiName, ids) => inFile.push(...ids),
      flush: async () => undefined,
    });

    both.answered?.('Account', [A1, A2]);
    both.noteUnanswered?.('Account', [A1, A2]);

    expect(kept.created()).toEqual([{ objectApiName: 'Account', ids: [A1, A2] }]);
    expect(inFile).toEqual([A1, A2]);
  });

  it('keeps in memory what a delta run deleted as the source had, each record once, dated as a write', () => {
    // Told to the run's file alone: the summary carried a bare count, and a
    // removal from it never brought the records back.
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-10-14T08:00:05.000Z'));
      const kept = memoryCreations('run-1');
      kept.deleted?.('Contact', [C1, C1.slice(0, 15)]);
      kept.deleted?.('Account', [A1]);
      kept.deleted?.('Contact', []);

      expect(kept.deletions()).toEqual([
        { objectApiName: 'Contact', ids: [C1] },
        { objectApiName: 'Account', ids: [A1] },
      ]);
      expect(kept.created()).toEqual([]);
      expect(kept.firstWrittenAt()).toBe('2026-10-14T08:00:05.000Z');
      expect(kept.lastWriteAt()).toBe('2026-10-14T08:00:05.000Z');
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads what a run deleted from its summary, which the removal brings back from the recycle bin', () => {
    const read = readRunSummary(
      JSON.stringify(
        summary({
          created: {
            runId: 'sandforge-sync-1',
            objects: [],
            deleted: [
              { objectApiName: 'Contact', ids: [C1] },
              { objectApiName: 'Account', ids: [] },
            ],
          },
        }),
      ),
    );
    if (!('summary' in read)) throw new Error('refused');
    expect(runOfSummary(read.summary).deleted).toEqual([{ objectApiName: 'Contact', ids: [C1] }]);
    expect(runOfSummary(read.summary)).not.toHaveProperty('notComingBack');
    // An id that is not one never reaches an undelete.
    expect(
      readRunSummary(
        JSON.stringify(
          summary({
            created: {
              runId: 'sandforge-sync-1',
              objects: [],
              deleted: [{ objectApiName: 'Contact', ids: ["x' OR Id != '"] }],
            },
          }),
        ),
      ),
    ).toMatchObject({ refusal: expect.stringContaining('created.deleted.0.ids.0') });
  });

  it('keeps each id once, whichever length it is noted in and however often', () => {
    const kept = memoryCreations('run-1');
    kept.note('Account', [A1, A2]);
    kept.note('Account', [A1]);
    kept.note('Account', [A2.slice(0, 15)]);
    kept.note('Contact', [C1, C1]);

    expect(kept.created()).toEqual([
      { objectApiName: 'Account', ids: [A1, A2] },
      { objectApiName: 'Contact', ids: [C1] },
    ]);
  });

  it('dates its last write by the records it wrote again, adding nothing it created', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-10-14T08:00:05.000Z'));
      const kept = memoryCreations('run-1');
      kept.note('Account', [A1]);
      vi.setSystemTime(new Date('2026-10-14T08:00:40.000Z'));
      kept.touched?.('Account', 1);

      expect(kept.lastWrittenAt()).toBe('2026-10-14T08:00:40.000Z');
      expect(kept.created()).toEqual([{ objectApiName: 'Account', ids: [A1] }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('dates its last write by its latest call, an update or an answer that created nothing included', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-10-14T08:00:05.000Z'));
      const kept = memoryCreations('run-1');
      kept.note('Account', [A1]);
      vi.setSystemTime(new Date('2026-10-14T08:02:00.000Z'));
      kept.writing?.('Account', 30);
      vi.setSystemTime(new Date('2026-10-14T08:03:10.000Z'));
      kept.answered?.('Contact', []);

      expect(kept.lastWriteAt()).toBe('2026-10-14T08:03:10.000Z');
      expect(kept.lastWrittenAt()).toBe('2026-10-14T08:00:05.000Z');
      expect(kept.firstWrittenAt()).toBe('2026-10-14T08:00:05.000Z');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('sandforge-sync --remove', () => {
  let dir: string;
  let file: string;
  let org: MemoryRemovalOrg;
  let edition: string;
  let stdout: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-remove-'));
    file = join(dir, 'run.json');
    writeFileSync(file, JSON.stringify(summary()));
    org = new MemoryRemovalOrg({
      Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
    });
    const at = new Date(Date.now() - 10 * 60_000).toISOString();
    org.add('Account', { Id: A1 }, at);
    org.add('Account', { Id: A2 }, at);
    org.add('Contact', { Id: C1, AccountId: A1 }, at);
    edition = 'Developer Edition';
    vi.mocked(removalOrg).mockReturnValue(org);
    vi.mocked(makeConn).mockReturnValue({
      query: vi.fn(async (soql: string) =>
        soql.startsWith('SELECT Id, IsSandbox')
          ? { records: [{ Id: ORG_ID, IsSandbox: false }] }
          : { records: [{ OrganizationType: edition }] },
      ),
    } as unknown as Connection);
    stdout = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      stdout += chunk;
      return true;
    }) as never);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('removes from a Developer Edition org what the run created, children first, and keeps what it did beside the summary', async () => {
    await main(argv('--remove', file, '--target', 'TGT', '--json'));

    expect(org.deletes.map((d) => d.objectApiName)).toEqual(['Contact', 'Account']);
    expect(org.all('Account')).toEqual([]);
    expect(JSON.parse(stdout)).toMatchObject({
      action: 'remove',
      result: { status: 'success', planned: 3 },
    });
    const removals = JSON.parse(readFileSync(join(dir, 'run.removals.json'), 'utf8'));
    expect(removals).toMatchObject({ runId: 'sandforge-sync-1', undo: { deleted: 3 } });

    // A second removal of the summary finds nothing left, and asks nothing of the org.
    stdout = '';
    vi.mocked(makeConn).mockClear();
    await main(argv('--remove', file, '--target', 'TGT', '--json'));
    expect(JSON.parse(stdout)).toMatchObject({ result: { status: 'success', planned: 0 } });
    expect(makeConn).not.toHaveBeenCalled();
  });

  it("notes what it deleted for the storage gates of the org, as a seed's removal notes it", async () => {
    // The gates went on taking off what the run wrote for ten minutes after
    // its records were gone: run for real, 0.37 MB of accounts removed.
    const bytesOf = (_object: string, rows: number): number => rows * 2 * 1024;
    noteStorageSaid(ORG_ID, 100);
    noteStorageWritten(ORG_ID, { Account: 2, Contact: 1 }, { run: 'sandforge-sync-1' });
    expect(uncountedWritesOf(ORG_ID, 100, bytesOf)).toMatchObject({ mb: (3 * 2) / 1024 });

    await main(argv('--remove', file, '--target', 'TGT', '--json'));

    expect(JSON.parse(stdout)).toMatchObject({ result: { status: 'success', planned: 3 } });
    expect(uncountedWritesOf(ORG_ID, 100, bytesOf)).toBeUndefined();
  });

  // What the removal left names the run's records and the org: written under
  // the umask, every local user read it, 644, beside the summary.
  it.skipIf(process.platform === 'win32')(
    'keeps what it did beside the summary readable by its owner alone, one an earlier version left too, and never shuts the folder the summary is in',
    async () => {
      const modeOf = (target: string): number => statSync(target).mode & 0o777;
      chmodSync(dir, 0o755);
      writeFileSync(
        join(dir, 'run.removals.json'),
        `${JSON.stringify({ version: 1, runId: 'sandforge-sync-1' })}\n`,
        { mode: 0o644 },
      );
      chmodSync(join(dir, 'run.removals.json'), 0o644);

      await main(argv('--remove', file, '--target', 'TGT', '--json'));

      expect(modeOf(join(dir, 'run.removals.json'))).toBe(0o600);
      expect(modeOf(dir)).toBe(0o755);
      expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    },
  );

  it('takes a run back from a summary Windows PowerShell saved in UTF-16 with >', async () => {
    writeFileSync(file, Buffer.from(`\uFEFF${readFileSync(file, 'utf8')}`, 'utf16le'));

    await main(argv('--remove', file, '--target', 'TGT'));

    expect(org.deletes.map((d) => d.objectApiName)).toEqual(['Contact', 'Account']);
  });

  it('refuses a production org, deleting nothing', async () => {
    edition = 'Enterprise Edition';
    const exit = stubExit();

    await expect(main(argv('--remove', file, '--target', 'TGT'))).rejects.toThrow('exit 1');

    expect(exit.stderr()).toContain('TGT is a production org');
    expect(org.deletes).toEqual([]);
    expect(existsSync(join(dir, 'run.removals.json'))).toBe(false);
  });

  it.each([
    ['a production org', 'PRODUCTION_TARGET', 'TGT is a production org'],
    [
      'what fires as it deletes',
      'AUTOMATION_NOT_ACCEPTED',
      'TGT runs automation on the records this removal deletes',
    ],
    [
      'objects its user may not delete',
      'UNDELETABLE_NOT_LEFT',
      'The user SandForge connects as may not delete the records of Account (2 records) in TGT. ' +
        'Nothing was deleted. Give that user Delete on those objects, or run again with ' +
        '--leave-undeletable to delete the rest and leave them.',
    ],
    [
      'another org than the one the run wrote to',
      'OTHER_ORG',
      'TGT is not the org the run wrote to (00D000000000002AAA), and what it created is deleted ' +
        'from that org only. Nothing was deleted.',
    ],
  ])(
    'names the code of a removal refused for %s, on its line and with --json on stdout',
    async (_why, code, words) => {
      // Refused so, it said a sentence with no code on stderr and left stdout
      // empty: a CI job could not tell one refusal from another.
      if (code === 'PRODUCTION_TARGET') edition = 'Enterprise Edition';
      if (code === 'OTHER_ORG') {
        writeFileSync(file, JSON.stringify(summary({ targetOrgId: '00D000000000002AAA' })));
      }
      if (code === 'UNDELETABLE_NOT_LEFT') org.undeletable.add('Account');
      if (code === 'AUTOMATION_NOT_ACCEPTED') {
        automationRead.mockResolvedValueOnce({
          objectsRead: ['Account', 'Contact'],
          objects: [
            {
              objectApiName: 'Account',
              flows: [],
              triggers: [{ name: 'AccountCleanup', events: ['beforeDelete'] }],
            },
          ],
          unread: [],
          conditionsNotRead: 0,
          conditionsBound: 25,
          requests: 3,
        });
      }
      const exit = stubExit();

      await expect(main(argv('--remove', file, '--target', 'TGT', '--json'))).rejects.toThrow(
        'exit 1',
      );

      expect(exit.stderr()).toContain(`refused (${code}): ${words}`);
      expect(JSON.parse(stdout)).toEqual({
        tool: 'sandforge-sync',
        action: 'remove',
        summary: file,
        target: 'TGT',
        refused: { code, message: expect.stringContaining(words) as string },
        elapsedMs: expect.any(Number) as number,
      });
      expect(org.deletes).toEqual([]);
    },
  );

  it('refuses an org that is not the one the run wrote to', async () => {
    writeFileSync(file, JSON.stringify(summary({ targetOrgId: '00D000000000002AAA' })));
    const exit = stubExit();

    await expect(main(argv('--remove', file, '--target', 'OTHER'))).rejects.toThrow('exit 1');

    expect(exit.stderr()).toContain('is not the org the run wrote to');
    expect(org.deletes).toEqual([]);
  });

  describe('what the target runs as the removal deletes the records', () => {
    /** What the target reads as running: an Apex trigger before an account is deleted, and one after a contact is undeleted. */
    const firing = (): ForgeTargetAutomation => ({
      objectsRead: ['Account', 'Contact'],
      objects: [
        {
          objectApiName: 'Account',
          flows: [],
          triggers: [{ name: 'AccountCleanup', events: ['beforeDelete'] }],
        },
        {
          objectApiName: 'Contact',
          flows: [],
          triggers: [{ name: 'ContactBack', events: ['afterUndelete'] }],
        },
      ],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 3,
    });

    it('says what fires as it deletes, before anything is written, and deletes nothing without --accept-automation', async () => {
      // The panel listed it before the org's name was typed; the command
      // read it for the sweep alone, and deleted without a word of it.
      automationRead.mockResolvedValueOnce(firing());
      const exit = stubExit();

      await expect(main(argv('--remove', file, '--target', 'TGT'))).rejects.toThrow('exit 1');

      expect(automationRead).toHaveBeenLastCalledWith('TGT', ['Contact', 'Account'], {
        undeletes: true,
      });
      expect(stdout).toContain(
        'removal automation: what TGT runs as the removal deletes the records\n  Account: before ' +
          'delete: Apex trigger AccountCleanup\n',
      );
      expect(exit.stderr()).toContain(
        'TGT runs automation on the records this removal deletes: Account: Apex trigger ' +
          'AccountCleanup (before delete). Nothing was written or deleted. Add ' +
          '--accept-automation to delete all the same, or turn that automation off in TGT first.',
      );
      expect(org.deletes).toEqual([]);
      expect(existsSync(join(dir, 'run.removals.json'))).toBe(false);
    });

    it('removes all the same with --accept-automation, having said what fires', async () => {
      automationRead.mockResolvedValueOnce(firing());
      let stderr = '';
      vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
        stderr += chunk;
        return true;
      }) as never);

      await main(argv('--remove', file, '--target', 'TGT', '--accept-automation', '--json'));

      // On stderr with --json, the outcome alone on stdout.
      expect(stderr).toContain('  Account: before delete: Apex trigger AccountCleanup');
      expect(org.all('Account')).toEqual([]);
      expect(JSON.parse(stdout)).toMatchObject({ result: { status: 'success', planned: 3 } });
    });

    it('names the triggers that run after an undelete, for what a delta run deleted and the removal brings back', async () => {
      const C2 = fakeId('003', 2);
      writeFileSync(
        file,
        JSON.stringify(
          summary({
            created: {
              runId: 'sandforge-sync-1',
              objects: [],
              deleted: [{ objectApiName: 'Contact', ids: [C2] }],
            },
          }),
        ),
      );
      automationRead.mockResolvedValueOnce(firing());
      const exit = stubExit();

      await expect(main(argv('--remove', file, '--target', 'TGT'))).rejects.toThrow('exit 1');

      expect(automationRead).toHaveBeenLastCalledWith('TGT', ['Contact'], { undeletes: true });
      expect(stdout).toContain(
        '  Contact: brought back from the recycle bin: Apex trigger ContactBack',
      );
      expect(exit.stderr()).toContain(
        'TGT runs automation as this removal brings back from the recycle bin what the run ' +
          'deleted: Contact: Apex trigger ContactBack.',
      );
      expect(exit.stderr()).not.toContain('AccountCleanup');
    });

    it('says nothing fires, and asks for nothing, when nothing does', async () => {
      await main(argv('--remove', file, '--target', 'TGT'));

      expect(stdout).toContain(
        '  nothing fires on Contact and Account, the objects it deletes records of',
      );
      expect(org.all('Account')).toEqual([]);
    });

    it.each([
      [
        'as it plans the mute',
        'plan',
        {
          code: 'MUTE_PRODUCTION' as const,
          message:
            'TGT is a production org: its automation is never muted there. Nothing was assigned.',
        },
      ],
      [
        'as it takes the lease',
        'lease',
        {
          code: 'MUTE_FAILED' as const,
          message: 'The lease could not be kept. Nothing was assigned.',
        },
      ],
    ])(
      'ends a removal whose mute is refused %s under its code, on stderr and with --json on stdout, nothing written',
      async (_when, when, refusal) => {
        // A sentence on stderr and an empty stdout: a CI job could not tell why.
        if (when === 'plan') {
          vi.mocked(muteForRun).mockRejectedValueOnce(new MuteRefusedError(refusal));
        } else {
          const automation = { objectsRead: [], objects: [], unread: [] } as never;
          const muted: MutedAutomation = {
            state: 'muted',
            assigned: ['PS_Bypass'],
            held: [],
            permissions: ['Bypass'],
            silenced: [],
            stillRan: [],
          };
          vi.mocked(muteForRun).mockResolvedValueOnce({
            automation,
            muted,
            prepared: {
              plan: { assign: [], silenced: [], stillRuns: [] },
              automation,
              planned: muted,
              acquire: async () => {
                throw new MuteRefusedError(refusal);
              },
            },
          });
        }
        const exit = stubExit();

        await expect(
          main(argv('--remove', file, '--target', 'TGT', '--mute-automation', '--json')),
        ).rejects.toThrow('exit 1');

        expect(exit.code()).toBe(1);
        expect(exit.stderr()).toContain(`refused (${refusal.code}): ${refusal.message}\n`);
        expect(JSON.parse(stdout)).toEqual({
          tool: 'sandforge-sync',
          action: 'remove',
          summary: file,
          target: 'TGT',
          refused: refusal,
          elapsedMs: expect.any(Number),
        });
        expect(org.deletes).toEqual([]);
      },
    );

    it('deletes nothing when it could not read what fires, without --accept-automation', async () => {
      automationRead.mockResolvedValueOnce({
        ...firing(),
        objects: [],
        unread: [{ part: 'triggers', reason: 'API_DISABLED' }],
      });
      const exit = stubExit();

      await expect(main(argv('--remove', file, '--target', 'TGT'))).rejects.toThrow('exit 1');

      expect(exit.stderr()).toContain(
        'The Apex triggers of TGT could not be read (API_DISABLED), so what fires as the ' +
          'removal writes is not known. Nothing was written or deleted.',
      );
      expect(org.deletes).toEqual([]);
    });
  });

  describe('of a run of a saved configuration', () => {
    const watermark = {
      sourceOrgId: 'SRC',
      targetOrgId: 'TGT',
      objectApiName: 'Account',
      watermark: '2026-10-14T08:00:00.000Z',
      fingerprint: 'a'.repeat(64),
      recordedAt: '2026-10-14T08:01:00.000Z',
    };
    let state: string;

    beforeEach(() => {
      state = join(dir, 'state');
      writeFileSync(file, JSON.stringify(summary({ configId: 'cfg-1' })));
      const configs = savedConfigStore(state);
      configs.save({
        id: 'cfg-1',
        name: 'Accounts',
        description: '',
        sourceOrgId: 'SRC',
        targetOrgId: 'TGT',
        direction: 'source_to_target',
        mode: 'delta',
        objects: [],
        conflictStrategy: 'source_wins',
        enableRollback: false,
        createdAt: '2026-10-14T08:00:00.000Z',
        updatedAt: '2026-10-14T08:00:00.000Z',
      });
      configs.recordWatermark('cfg-1', watermark);
    });

    it('tells its store what it took, so that the next delta run reads those objects whole', async () => {
      await main(argv('--remove', file, '--target', 'TGT', '--store', state, '--json'));

      expect(JSON.parse(stdout)).toMatchObject({
        result: { status: 'success', readWhole: ['Account'] },
      });
      const delta = savedConfigStore(state).loadDelta('cfg-1');
      expect(delta.kind === 'stored' ? delta.state.entries : []).toEqual([
        { ...watermark, removedAt: expect.any(String) },
      ]);
    });

    it('has its store forget which source records the accounts it took were the copies of', async () => {
      const pairs = nodeSyncIdMap(state);
      const orgs = { sourceOrgId: 'SRC', targetOrgId: 'TGT' };
      await pairs.record('cfg-1', orgs, 'Account', [
        [fakeId('001', 101), A1],
        [fakeId('001', 102), A2],
        // A record of the target the run linked to, which it did not create: kept.
        [fakeId('001', 103), fakeId('001', 800)],
      ]);

      await main(argv('--remove', file, '--target', 'TGT', '--store', state, '--json'));

      expect(JSON.parse(stdout)).toMatchObject({ result: { linksForgotten: 2 } });
      expect([...(await nodeSyncIdMap(state).load('cfg-1', orgs)).values()]).toEqual([
        fakeId('001', 800),
      ]);
    });

    it('says, when its store was not given, that the next delta run is not told', async () => {
      const exit = stubExit();

      await main(argv('--remove', file, '--target', 'TGT', '--json'));

      expect(exit.stderr()).toContain('its store was not given');
      const delta = savedConfigStore(state).loadDelta('cfg-1');
      expect(delta.kind === 'stored' ? delta.state.entries : []).toEqual([watermark]);
    });

    it('refuses a store that holds no such configuration, and a store for a run of none, deleting nothing', async () => {
      const exit = stubExit();

      await expect(
        main(argv('--remove', file, '--target', 'TGT', '--store', join(dir, 'elsewhere'))),
      ).rejects.toThrow('exit 2');
      expect(exit.stderr()).toContain('holds no configuration cfg-1');

      writeFileSync(file, JSON.stringify(summary()));
      await expect(
        main(argv('--remove', file, '--target', 'TGT', '--store', state)),
      ).rejects.toThrow('exit 2');
      expect(exit.stderr()).toContain('names none');
      expect(org.deletes).toEqual([]);
    });
  });

  it('ends partial, exit 3, when the org refuses a duplicate record set its deletes left empty, and names the sets and the org’s answer', async () => {
    // A Seed run's removal, run for real, said success and exited 0 once a
    // flow refused the delete of its emptied set; Sync's takes them alike.
    const SET = fakeId('0GK', 1);
    const REFUSED =
      'FIELD_CUSTOM_VALIDATION_EXCEPTION: a duplicate record set cannot be deleted without the bypass.';
    org = new MemoryRemovalOrg({
      Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
      Contact: [{ childSObject: 'DuplicateRecordItem', field: 'RecordId', cascadeDelete: true }],
    });
    const at = new Date(Date.now() - 10 * 60_000).toISOString();
    org.add('Account', { Id: A1 }, at);
    org.add('Account', { Id: A2 }, at);
    org.add('Contact', { Id: C1, AccountId: A1 }, at);
    org.add('DuplicateRecordSet', { Id: SET }, at);
    org.add(
      'DuplicateRecordItem',
      { Id: fakeId('0GL', 1), RecordId: C1, DuplicateRecordSetId: SET },
      at,
    );
    org.refuse.set(SET, REFUSED);
    vi.mocked(removalOrg).mockReturnValue(org);
    const exit = stubExit();

    await expect(main(argv('--remove', file, '--target', 'TGT', '--json'))).rejects.toThrow(
      'exit 3',
    );

    expect(exit.code()).toBe(3);
    expect(JSON.parse(stdout)).toMatchObject({
      result: {
        status: 'partial',
        objects: expect.arrayContaining([
          expect.objectContaining({ objectApiName: 'DuplicateRecordSet', refused: 1 }),
        ]),
      },
    });
    const said = exit
      .stderr()
      .split('\n')
      .find((line) => line.startsWith('duplicate record sets:'));
    expect(said).toMatch(
      /^duplicate record sets: TGT refused to delete 1 of the 1 the removal's deletes left empty: /,
    );
    expect(said).toContain(REFUSED);
  });

  it('takes the duplicate record sets its deletes left empty, keeps one still holding a record that stays, and names them', async () => {
    // Run for real on a Developer Edition, two runs of the same two contacts:
    // the second's duplicate rule put each of its contacts in a set with the
    // first's, two items a set, made by the Automated Process user. Each
    // removal took its contacts and their items, and both left the sets,
    // empty: 57 sets before, 59 after.
    const LEFT = fakeId('0GK', 1);
    const SHARED = fakeId('0GK', 2);
    const OTHER_RUNS = fakeId('003', 9);
    org = new MemoryRemovalOrg({
      Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
      Contact: [{ childSObject: 'DuplicateRecordItem', field: 'RecordId', cascadeDelete: true }],
    });
    const at = new Date(Date.now() - 10 * 60_000).toISOString();
    org.add('Account', { Id: A1 }, at);
    org.add('Account', { Id: A2 }, at);
    org.add('Contact', { Id: C1, AccountId: A1 }, at);
    org.add('Contact', { Id: OTHER_RUNS }, at);
    org.add('DuplicateRecordSet', { Id: LEFT }, at);
    org.add('DuplicateRecordSet', { Id: SHARED }, at);
    org.add(
      'DuplicateRecordItem',
      { Id: fakeId('0GL', 1), RecordId: C1, DuplicateRecordSetId: LEFT },
      at,
    );
    org.add(
      'DuplicateRecordItem',
      { Id: fakeId('0GL', 2), RecordId: C1, DuplicateRecordSetId: SHARED },
      at,
    );
    org.add(
      'DuplicateRecordItem',
      { Id: fakeId('0GL', 3), RecordId: OTHER_RUNS, DuplicateRecordSetId: SHARED },
      at,
    );
    vi.mocked(removalOrg).mockReturnValue(org);

    await main(argv('--remove', file, '--target', 'TGT', '--json'));

    expect(org.all('DuplicateRecordSet').map((row) => row.Id)).toEqual([SHARED]);
    // Its total is the sum of its lines, the set's among them.
    expect(JSON.parse(stdout)).toMatchObject({
      result: {
        status: 'success',
        planned: 4,
        objects: expect.arrayContaining([
          expect.objectContaining({ objectApiName: 'DuplicateRecordSet', planned: 1, deleted: 1 }),
        ]),
      },
    });
  });

  describe('of a run whose summary names no user, a duplicate rule of the target having made a set of its records', () => {
    const SET = fakeId('0GK', 1);

    beforeEach(() => {
      org = new MemoryRemovalOrg({
        Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
        Contact: [{ childSObject: 'DuplicateRecordItem', field: 'RecordId', cascadeDelete: true }],
      });
      const at = new Date(Date.now() - 10 * 60_000).toISOString();
      org.add('Account', { Id: A1 }, at);
      org.add('Account', { Id: A2 }, at);
      org.add('Contact', { Id: C1, AccountId: A1 }, at);
      org.add('DuplicateRecordSet', { Id: SET }, at);
      org.add(
        'DuplicateRecordItem',
        { Id: fakeId('0GL', 1), RecordId: C1, DuplicateRecordSetId: SET },
        at,
      );
      vi.mocked(removalOrg).mockReturnValue(org);
    });

    it('reads what fires on the set its deletes leave empty, and writes nothing when something does, without --accept-automation', async () => {
      // The pass after the deletes takes the sets they left empty, whoever
      // the run wrote as: read on the run's objects alone, a trigger on the
      // sets went unsaid and unasked.
      automationRead.mockResolvedValueOnce({
        objectsRead: ['Contact', 'Account', 'DuplicateRecordSet'],
        objects: [
          {
            objectApiName: 'DuplicateRecordSet',
            flows: [],
            triggers: [{ name: 'SetAudit', events: ['beforeDelete'] }],
          },
        ],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 25,
        requests: 3,
      });
      const exit = stubExit();

      await expect(main(argv('--remove', file, '--target', 'TGT'))).rejects.toThrow('exit 1');

      expect((automationRead.mock.calls.at(-1) as unknown[] | undefined)?.[1]).toEqual([
        'Contact',
        'Account',
        'DuplicateRecordSet',
      ]);
      expect(exit.stderr()).toContain('DuplicateRecordSet: Apex trigger SetAudit (before delete)');
      expect(org.deletes).toEqual([]);
      expect(org.all('DuplicateRecordSet').map((row) => row.Id)).toEqual([SET]);
    });

    it('takes the set its deletes left empty while the mute’s lease is held, then gives it back', async () => {
      // Taken once the lease was given back, the set fired what the mute was
      // asked to keep quiet.
      const said: string[] = [];
      const muted: MutedAutomation = {
        state: 'muted',
        assigned: ['PS_Bypass'],
        held: [],
        permissions: ['Bypass'],
        silenced: [],
        stillRan: [],
      };
      const automation = { objectsRead: [], objects: [], unread: [] } as never;
      vi.mocked(muteForRun).mockResolvedValueOnce({
        automation,
        muted,
        prepared: {
          plan: { assign: [], silenced: [], stillRuns: [] },
          automation,
          planned: muted,
          acquire: async () => {
            said.push('lease');
            return {
              outcome: muted,
              release: async () => {
                said.push('release');
                return { ...muted, released: true };
              },
            };
          },
        },
      });
      const destroy = org.destroy.bind(org);
      vi.spyOn(org, 'destroy').mockImplementation(async (objectApiName, ids) => {
        said.push(objectApiName);
        return destroy(objectApiName, ids);
      });

      await main(argv('--remove', file, '--target', 'TGT', '--mute-automation', '--json'));

      expect(said).toEqual(['lease', 'Contact', 'Account', 'DuplicateRecordSet', 'release']);
      expect(org.all('DuplicateRecordSet')).toEqual([]);
      expect(JSON.parse(stdout)).toMatchObject({
        result: {
          status: 'success',
          objects: expect.arrayContaining([
            expect.objectContaining({ objectApiName: 'DuplicateRecordSet', deleted: 1 }),
          ]),
        },
      });
    });
  });

  describe('of a run whose file keeps the user it wrote as, a duplicate rule of the target having made a set of its records', () => {
    // Run for real on a scratch org whose Lead rule alerts, a pipeline's Sync
    // step upserted two leads the rule reported alike: the removal took the
    // set with the leads, then said it again, "1 already gone of 1", from the
    // pass that takes the sets its deletes left empty.
    const SET = fakeId('0GK', 1);

    beforeEach(() => {
      writeFileSync(
        file,
        JSON.stringify(
          summary({
            result: { status: 'success', objectResults: [], runUserId: MEMORY_ORG_USER },
          }),
        ),
      );
      org = new MemoryRemovalOrg({
        Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
        Contact: [{ childSObject: 'DuplicateRecordItem', field: 'RecordId', cascadeDelete: true }],
        DuplicateRecordSet: [
          {
            childSObject: 'DuplicateRecordItem',
            field: 'DuplicateRecordSetId',
            cascadeDelete: true,
          },
        ],
      });
      const at = new Date(Date.now() - 10 * 60_000).toISOString();
      org.add('Account', { Id: A1 }, at);
      org.add('Account', { Id: A2 }, at);
      org.add('Contact', { Id: C1, AccountId: A1 }, at);
      // Made by the org's Automated Process as the run saved its contact,
      // restamped by the run's user as the contact went in.
      org.add('DuplicateRecordSet', { Id: SET, LastModifiedById: MEMORY_ORG_USER }, at);
      org.add(
        'DuplicateRecordItem',
        { Id: fakeId('0GL', 1), RecordId: C1, DuplicateRecordSetId: SET },
        at,
      );
      vi.mocked(removalOrg).mockReturnValue(org);
    });

    it('counts the set once, deleted with its mention of the duplicate rules, and nothing already gone, in its JSON', async () => {
      await main(argv('--remove', file, '--target', 'TGT', '--json'));

      expect(org.all('DuplicateRecordSet')).toEqual([]);
      const { result } = JSON.parse(stdout) as {
        result: { status: string; planned: number; objects: Array<Record<string, unknown>> };
      };
      expect(result.status).toBe('success');
      expect(result.planned).toBe(4);
      expect(result.objects.filter((o) => o.objectApiName === 'DuplicateRecordSet')).toEqual([
        expect.objectContaining({
          planned: 1,
          deleted: 1,
          alreadyGone: 0,
          platformCopies: 1,
        }),
      ]);
      expect(org.deletes.filter((d) => d.objectApiName === 'DuplicateRecordSet')).toHaveLength(1);
    });

    it('reads what fires on the set it takes, and deletes nothing when something does, without --accept-automation', async () => {
      // Read on the run's objects alone, a trigger on the sets the removal
      // deletes with the records went unsaid and unasked.
      automationRead.mockResolvedValueOnce({
        objectsRead: ['Contact', 'Account', 'DuplicateRecordSet'],
        objects: [
          {
            objectApiName: 'DuplicateRecordSet',
            flows: [],
            triggers: [{ name: 'SetAudit', events: ['beforeDelete'] }],
          },
        ],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 25,
        requests: 3,
      });
      const exit = stubExit();

      await expect(main(argv('--remove', file, '--target', 'TGT'))).rejects.toThrow('exit 1');

      expect((automationRead.mock.calls.at(-1) as unknown[] | undefined)?.[1]).toEqual([
        'Contact',
        'Account',
        'DuplicateRecordSet',
      ]);
      expect(exit.stderr()).toContain('DuplicateRecordSet: Apex trigger SetAudit (before delete)');
      expect(org.all('DuplicateRecordSet').map((row) => row.Id)).toEqual([SET]);
    });

    it('reads the user the run wrote as from the run file its summary names, when the summary says none', async () => {
      // Run for real, a seed's summary printed without the user read the
      // run's objects alone: "nothing fires on the 1 object(s)", the set
      // unread. A Sync summary was printed the same way.
      const runs = nodeSyncRunCreations(join(dir, 'journal'));
      const recorder = runs.recorder({
        runId: 'sandforge-sync-1',
        configId: 'sandforge-sync',
        configName: 'sandforge-sync',
        sourceOrgId: 'SRC',
        targetOrgId: 'TGT',
        startedAt: new Date(Date.now() - 11 * 60_000).toISOString(),
        runUserId: MEMORY_ORG_USER,
      });
      recorder.note('Account', [A1, A2]);
      recorder.note('Contact', [C1]);
      await recorder.end({ status: 'success' });
      const kept = summary();
      writeFileSync(
        file,
        JSON.stringify({
          ...kept,
          created: {
            ...(kept.created as Record<string, unknown>),
            runFile: runs.pathOf('sandforge-sync-1'),
          },
        }),
      );
      automationRead.mockResolvedValueOnce({
        objectsRead: ['Contact', 'Account', 'DuplicateRecordSet'],
        objects: [
          {
            objectApiName: 'DuplicateRecordSet',
            flows: [],
            triggers: [{ name: 'SetAudit', events: ['beforeDelete'] }],
          },
        ],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 25,
        requests: 3,
      });
      const exit = stubExit();

      await expect(main(argv('--remove', file, '--target', 'TGT'))).rejects.toThrow('exit 1');

      expect((automationRead.mock.calls.at(-1) as unknown[] | undefined)?.[1]).toEqual([
        'Contact',
        'Account',
        'DuplicateRecordSet',
      ]);
      expect(exit.stderr()).toContain('DuplicateRecordSet: Apex trigger SetAudit (before delete)');
    });

    it('says the set on one line, without a line of it already gone', async () => {
      await main(argv('--remove', file, '--target', 'TGT'));

      const sets = stdout.split('\n').filter((line) => line.includes('DuplicateRecordSet:'));
      expect(sets).toEqual([
        "  DuplicateRecordSet: 1 deleted of 1 (1 the target's duplicate rules made of the run's records)",
      ]);
      expect(stdout).toContain('removal: SUCCESS');
    });

    it('keeps the set it says kept, changed since the run, once its items are gone, says it once, and is no partial removal', async () => {
      // Someone worked on the set after the run: the removal keeps it, as it
      // keeps any record changed since, and the pass that takes the sets the
      // deletes left empty no longer deletes it behind that line. It is
      // nobody's record: the removal took all the run created.
      org.edit('DuplicateRecordSet', SET, {}, fakeId('005', 9));

      await main(argv('--remove', file, '--target', 'TGT', '--json'));

      expect(org.all('Contact')).toEqual([]);
      expect(org.all('DuplicateRecordSet').map((row) => row.Id)).toEqual([SET]);
      const { result } = JSON.parse(stdout) as {
        result: { status: string; objects: Array<Record<string, unknown>> };
      };
      expect(result.status).toBe('success');
      expect(result.objects.filter((o) => o.objectApiName === 'DuplicateRecordSet')).toEqual([
        expect.objectContaining({ planned: 1, deleted: 0, keptChanged: 1, platformCopies: 1 }),
      ]);
    });
  });

  describe('of a run killed during a REST call', () => {
    // As a run killed during a REST call leaves its file: the call under way,
    // the org's ids of what it took never given, no end.
    const runId = 'sandforge-sync-killed-rest';
    let runFile: string;
    /** When the call went: when the org dated the account the run created, as the outer set-up adds it. */
    let at: string;

    /** Write the run's file: its head, then `lines`, and no end. */
    const cut = (...lines: unknown[]): void => {
      const runs = join(dir, 'journal', SYNC_RUNS_DIR);
      mkdirSync(runs, { recursive: true });
      runFile = join(runs, `${runId}.ndjson`);
      const head = {
        run: {
          runId,
          configId: 'sandforge-sync',
          configName: 'sandforge-sync',
          sourceOrgId: 'SRC',
          targetOrgId: 'TGT',
          targetOrganizationId: ORG_ID,
          startedAt: at,
          answersNameJobs: true,
          runUserId: MEMORY_ORG_USER,
        },
      };
      writeFileSync(
        runFile,
        [head, ...lines].map((line) => JSON.stringify(line)).join('\n') + '\n',
      );
    };
    /**
     * The connection as the command line gets it, over the fake org: what a
     * sweep counts and reads goes to the org, as the removal's reads do.
     */
    const connOverOrg = (): void => {
      vi.mocked(makeConn).mockReturnValue({
        version: org.version,
        query: vi.fn(async (soql: string, options?: { scanAll?: boolean }) =>
          soql.startsWith('SELECT Id, IsSandbox')
            ? { records: [{ Id: ORG_ID, IsSandbox: false }] }
            : soql.startsWith('SELECT OrganizationType')
              ? { records: [{ OrganizationType: edition }] }
              : org.query(soql, options),
        ),
        queryMore: (url: string) => org.queryMore(url),
        request: (request: Parameters<MemoryRemovalOrg['request']>[0]) => org.request(request),
      } as unknown as Connection);
    };
    /** A listing that looked at Account and Contact from `from` to `to`, epoch milliseconds. */
    const listingOf = (from: number, to: number): ForgeSweepListing => ({
      window: {
        from: new Date(from).toISOString().replace(/\.\d{3}Z$/, 'Z'),
        to: new Date(to).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      },
      // An hour on: the org could no longer be running the call.
      readAt: new Date(to + 3_600_000).toISOString(),
      looked: ['Account', 'Contact', 'Task'],
      found: [],
      unread: [],
      handWork: [],
    });

    beforeEach(() => {
      vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(dir, 'journal'));
      at = org.all('Account').find((row) => row.Id === A2)?.CreatedDate as string;
      cut(
        { sending: { object: 'Account', rows: 1, at } },
        // An account nothing of the org's hangs from.
        { object: 'Account', created: [A2], at },
        { sending: { object: 'Contact', rows: 3, at } },
      );
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('gives the call under inFlightCall, beside the line it says', async () => {
      const exit = stubExit();

      // The call stays named: the run is not taken back whole.
      await expect(main(argv('--remove', runFile, '--target', 'TGT', '--json'))).rejects.toThrow(
        'exit 3',
      );

      expect(exit.stderr()).toContain(
        '  the run stopped during a call of 3 Contact row(s): those TGT took are not in its file',
      );
      expect(JSON.parse(stdout)).toMatchObject({
        action: 'remove',
        inFlightCall: { objectApiName: 'Contact', rows: 3, at },
      });
    });

    it('never says that a run killed during its first call created nothing', async () => {
      cut({ sending: { object: 'Account', rows: 3, at } });
      vi.mocked(makeConn).mockClear();
      stubExit();

      await expect(main(argv('--remove', runFile, '--target', 'TGT'))).rejects.toThrow('exit 3');

      expect(stdout).not.toContain('The run created nothing');
      expect(stdout).toContain(
        "The run's file names nothing it created: there is nothing of it to delete from the file.",
      );
      expect(stdout).toContain('the run stopped during a call of 3 Account row(s)');
      expect(makeConn).not.toHaveBeenCalled();
    });

    it('settles the call once --sweep-list looked through its window: the line and the key come back no more', async () => {
      vi.mocked(listSweep).mockResolvedValueOnce(
        listingOf(Date.parse(at) - 5_000, Date.parse(at) + 61_000),
      );
      const exit = stubExit();

      await main(argv('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json'));

      expect(exit.stderr()).toContain(
        '  the call of 3 Contact row(s) the run stopped during is settled: this listing looked ' +
          "at Contact through the call's window",
      );
      expect(JSON.parse(stdout)).toMatchObject({
        action: 'sweep-list',
        inFlightCall: { objectApiName: 'Contact', settled: true, by: 'sweep-list' },
      });
      expect(
        JSON.parse(readFileSync(runFile, 'utf8').trim().split('\n').at(-1) ?? ''),
      ).toMatchObject({ callSettled: { object: 'Contact', at, by: 'sweep-list' } });
      expect(org.deletes).toEqual([]);

      stdout = '';
      const saidBefore = exit.stderr().length;
      await main(argv('--remove', runFile, '--target', 'TGT', '--json'));
      expect(exit.stderr().slice(saidBefore)).not.toContain('the run stopped during a call');
      expect(JSON.parse(stdout)).not.toHaveProperty('inFlightCall');
    });

    describe('of a run that ended after a call that broke once out', () => {
      // Its records gone from the org and its recycle bin, nothing dates the
      // call's window but this machine's clock: a listing that found nothing
      // there settled a call whose records were in the org, and the next run
      // copied them again. No sweep settles it then; the person does, at a
      // word the refusal and the listing name, and nothing is deleted.
      beforeEach(connOverOrg);
      const plus = (ms: number): string => new Date(Date.parse(at) + ms).toISOString();
      /**
       * The run's file, of the saved configuration `cfg-1`, ended with the
       * call that broke; without the user it wrote as, which its last read
       * may never have kept.
       */
      const ended = (configId = 'cfg-1', user = false): void => {
        cut(
          { sending: { object: 'Account', rows: 1, at } },
          { object: 'Account', created: [A2], at },
          { sending: { object: 'Contact', rows: 3, at } },
          { broken: { object: 'Contact', rows: 3, at, brokeAt: plus(1_000) } },
          { end: { at: plus(2_000), status: 'partial' } },
        );
        const lines = readFileSync(runFile, 'utf8').trim().split('\n');
        const head = JSON.parse(lines[0]) as { run: Record<string, unknown> };
        head.run.configId = configId;
        head.run.configName = configId;
        if (!user) delete head.run.runUserId;
        writeFileSync(runFile, [JSON.stringify(head), ...lines.slice(1)].join('\n') + '\n');
      };
      /** Why the next run of `configId` is refused, or undefined when it is not. */
      const refused = async (configId = 'cfg-1'): Promise<string | undefined> =>
        (
          await earlierRunOpenOf(
            cliEarlierRuns(nodeSyncRunCreations(join(dir, 'journal')), { id: ORG_ID }, 'TGT'),
            { id: configId, sourceOrgId: 'SRC' },
            [{ objectApiName: 'Contact' }],
            new Map(),
          )
        ).refusal;
      const lastLine = (): unknown =>
        JSON.parse(readFileSync(runFile, 'utf8').trim().split('\n').at(-1) ?? '');
      /** The call as the flag names it. */
      const word = (): string => `Contact@${at}`;
      /** `main`, its exit code: 0 when it returns. */
      const exitOf = async (...args: string[]): Promise<number> => {
        stdout = '';
        try {
          await main(argv(...args));
          return 0;
        } catch (err: unknown) {
          return Number(/exit (\d+)/.exec(String(err))?.[1] ?? -1);
        }
      };

      it('keeps the call named once the run was removed and its records purged, names the word that settles it, and lifts the refusal at that word alone', async () => {
        ended();
        const refusal = await refused();
        expect(refusal).toContain('that broke once it was out');
        expect(refusal).toContain(`--accept-unread-call ${word()} settles it at your word`);
        const exit = stubExit();
        expect(await exitOf('--remove', runFile, '--target', 'TGT', '--json')).toBe(3);
        org.purge(A2);
        const before = readFileSync(runFile, 'utf8');

        // Its listing settles nothing: the window has nothing of the org's to be dated by.
        expect(await exitOf('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json')).toBe(
          3,
        );
        expect(exit.stderr()).toContain(
          'stays named: nothing the run created is left in the org or its recycle bin to date ' +
            `the call's window, which cannot be checked: --accept-unread-call ${word()} of the ` +
            "removal of the run's file settles it at your word, deleting nothing of the call, as " +
            'that removal undoes the rest of the run',
        );
        expect(JSON.parse(stdout).inFlightCall).toMatchObject({ unchecked: 'runGone' });
        expect(JSON.parse(stdout).inFlightCall).not.toHaveProperty('settled');
        expect(readFileSync(runFile, 'utf8')).toBe(before);
        expect(await refused()).toContain('that broke once it was out');

        const deletes = org.deletes.length;
        expect(
          await exitOf(
            '--remove',
            runFile,
            '--target',
            'TGT',
            '--accept-unread-call',
            word(),
            '--json',
          ),
        ).toBe(0);

        expect(exit.stderr()).toContain(
          `  the call of 3 Contact row(s) ${word()} is settled as you accepted (--accept-unread-call): ` +
            'its window could not be checked, nothing the run created being left in the org or ' +
            'its recycle bin',
        );
        expect(JSON.parse(stdout).inFlightCall).toMatchObject({
          settled: true,
          by: 'accepted',
          unchecked: 'runGone',
        });
        // Settled, the call is named no more by the line of an open call.
        expect(exit.stderr().split('is settled as you accepted').at(-1)).not.toContain(
          'broke once it was out, its answer never back',
        );
        expect(lastLine()).toMatchObject({
          callSettled: { object: 'Contact', at, by: 'accepted' },
        });
        expect(org.deletes).toHaveLength(deletes);
        expect(await refused()).toBeUndefined();
      });

      it('settles at the word alone the call of a run whose records were deleted by hand and purged, never removed', async () => {
        ended();
        org.trash('Account', A2);
        org.purge(A2);
        const exit = stubExit();

        await exitOf('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json');
        expect(exit.stderr()).toContain('stays named: nothing the run created is left in the org');
        expect(await refused()).toContain('that broke once it was out');

        // The word settles the call, and the removal it is goes on: the
        // account it names is gone, which it cannot take back (3).
        expect(
          await exitOf(
            '--remove',
            runFile,
            '--target',
            'TGT',
            '--accept-unread-call',
            word(),
            '--json',
          ),
        ).toBe(3);

        expect(lastLine()).toMatchObject({
          callSettled: { object: 'Contact', at, by: 'accepted' },
        });
        expect(await refused()).toBeUndefined();
      });

      /** A run of 600 accounts, its user kept nowhere, of which the org holds `kept`, then its call broke. */
      const sixHundred = (kept: (ids: string[]) => string[]): void => {
        const ids = Array.from({ length: 600 }, (_, n) => fakeId('001', 1000 + n));
        cut(
          { sending: { object: 'Account', rows: 600, at } },
          { object: 'Account', created: ids, at },
          { sending: { object: 'Contact', rows: 3, at } },
          { broken: { object: 'Contact', rows: 3, at, brokeAt: plus(1_000) } },
          { end: { at: plus(2_000), status: 'partial' } },
        );
        const lines = readFileSync(runFile, 'utf8').trim().split('\n');
        const head = JSON.parse(lines[0]) as { run: Record<string, unknown> };
        head.run.configId = 'cfg-1';
        head.run.configName = 'cfg-1';
        delete head.run.runUserId;
        writeFileSync(runFile, [JSON.stringify(head), ...lines.slice(1)].join('\n') + '\n');
        for (const id of kept(ids))
          org.add('Account', { Id: id, CreatedById: MEMORY_ORG_USER }, at);
      };

      it('reads the user of a run that kept it nowhere from records of the middle, and its listing settles the call', async () => {
        // Read from its first records alone, the user went untold: the
        // listing was refused, saying none was left, and the word with it.
        sixHundred((ids) => ids.slice(300, 305));
        const exit = stubExit();

        await exitOf('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json');

        expect(exit.stderr()).not.toContain('none of its records is left');
        expect(exit.stderr()).not.toContain('nothing the run created is left');
        expect(JSON.parse(stdout).listing).not.toHaveProperty('refusal');
        expect(lastLine()).toMatchObject({
          callSettled: { object: 'Contact', at, by: 'sweep-list' },
        });
        expect(await refused()).toBeUndefined();
      });

      it('reads the user of a run that kept it nowhere, its first fifty records gone, and its listing settles the call', async () => {
        sixHundred((ids) => ids.slice(50));
        const exit = stubExit();

        await exitOf('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json');

        expect(exit.stderr()).not.toContain('none of its records is left');
        expect(JSON.parse(stdout).listing).not.toHaveProperty('refusal');
        expect(await refused()).toBeUndefined();
      });

      it('reads whole, before saying nothing of the run is left, the records its bounded read did not find', async () => {
        // Its first ids and its last read alone, the run was said gone while
        // records of the middle were in the org: the word was refused for
        // them, and the listing named the word.
        const ids = Array.from({ length: 600 }, (_, n) => fakeId('001', 1000 + n));
        cut(
          { sending: { object: 'Account', rows: 600, at } },
          { object: 'Account', created: ids, at },
          { sending: { object: 'Contact', rows: 3, at } },
          { broken: { object: 'Contact', rows: 3, at, brokeAt: plus(1_000) } },
          { end: { at: plus(2_000), status: 'partial' } },
        );
        for (const id of ids.slice(300, 305)) org.add('Account', { Id: id }, at);
        const exit = stubExit();

        await exitOf('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json');

        expect(exit.stderr()).not.toContain('nothing the run created is left in the org');
        expect(JSON.parse(stdout).inFlightCall ?? {}).not.toHaveProperty('unchecked');
      });

      it('never says nothing of the run is left once a stop cut its read of the run’s records short, nor names the word', async () => {
        // Its read stopped at its first statement, the run was said gone, its
        // 600 accounts all in the org, and the word named.
        const ids = Array.from({ length: 600 }, (_, n) => fakeId('001', 1000 + n));
        sixHundred((all) => all);
        const real = org.queryDeleted.bind(org);
        let reads = 0;
        vi.spyOn(org, 'queryDeleted').mockImplementation(async (soql: string) => {
          if (soql.startsWith('SELECT Id, CreatedDate FROM Account') && ++reads === 1) {
            process.emit('SIGHUP');
          }
          return real(soql);
        });
        const exit = stubExit();
        const before = readFileSync(runFile, 'utf8');

        expect(await exitOf('--remove', runFile, '--target', 'TGT', '--sweep', '--json')).toBe(3);

        expect(exit.stderr()).not.toContain('nothing the run created is left');
        expect(exit.stderr()).not.toContain('--accept-unread-call');
        expect(JSON.parse(stdout).inFlightCall ?? {}).not.toHaveProperty('unchecked');
        expect(org.all('Account').filter((row) => ids.includes(String(row.Id)))).toHaveLength(600);
        expect(readFileSync(runFile, 'utf8')).toBe(before);
      });

      it('refuses the listing of a run whose records left in the org two users created, saying so, and settles nothing', async () => {
        // Taken as one, the first creator read was the run's user: the listing
        // swept under it and could settle the call. Said untold, it read
        // "none of its records is left", with five in the org.
        sixHundred(() => []);
        const ids = Array.from({ length: 600 }, (_, n) => fakeId('001', 1000 + n));
        ids
          .slice(300, 305)
          .forEach((id, n) =>
            org.add(
              'Account',
              { Id: id, CreatedById: n < 3 ? MEMORY_ORG_USER : fakeId('005', 42) },
              at,
            ),
          );
        const exit = stubExit();
        const before = readFileSync(runFile, 'utf8');

        await exitOf('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json');

        expect(JSON.parse(stdout).listing.refusal).toContain(
          "The run's records were created by 2 different users",
        );
        expect(exit.stderr()).not.toContain('none of its records is left');
        expect(exit.stderr()).not.toContain('--accept-unread-call');
        expect(readFileSync(runFile, 'utf8')).toBe(before);
        expect(await refused()).toContain('that broke once it was out');
      });

      it('refuses the listing, saying the read failed, when who created the run’s records cannot be read', async () => {
        // Swallowed, the failure read as no record left to tell the user.
        sixHundred((ids) => ids.slice(50));
        const real = org.queryDeleted.bind(org);
        let failed = false;
        vi.spyOn(org, 'queryDeleted').mockImplementation(async (soql: string) => {
          if (!failed && soql.startsWith('SELECT CreatedById FROM Account')) {
            failed = true;
            throw new Error('request to the org failed, reason: ECONNRESET');
          }
          return real(soql);
        });
        const exit = stubExit();
        const before = readFileSync(runFile, 'utf8');

        await exitOf('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json');

        expect(JSON.parse(stdout).listing.refusal).toContain(
          'The user the run wrote as could not be read (request to the org failed, reason: ECONNRESET)',
        );
        expect(exit.stderr()).not.toContain('none of its records is left');
        expect(exit.stderr()).not.toContain('--accept-unread-call');
        expect(JSON.parse(stdout).inFlightCall ?? {}).not.toHaveProperty('unchecked');
        expect(readFileSync(runFile, 'utf8')).toBe(before);
      });

      /** A run that created nothing, its first call of contacts broke once out, then its end. */
      const nothingCreated = (user: boolean): void => {
        cut(
          { sending: { object: 'Contact', rows: 3, at } },
          { broken: { object: 'Contact', rows: 3, at, brokeAt: plus(1_000) } },
          { end: { at: plus(2_000), status: 'failure' } },
        );
        const lines = readFileSync(runFile, 'utf8').trim().split('\n');
        const head = JSON.parse(lines[0]) as { run: Record<string, unknown> };
        head.run.configId = 'cfg-1';
        head.run.configName = 'cfg-1';
        if (!user) delete head.run.runUserId;
        writeFileSync(runFile, [JSON.stringify(head), ...lines.slice(1)].join('\n') + '\n');
      };

      /** The account a run that created nothing wrote over, last modified by its user in its window. */
      const OVER = fakeId('001', 77);
      /** A run that created nothing, wrote over an account, then its call of contacts broke. */
      const wroteOverOnly = (): void => {
        cut(
          { overwriting: { object: 'Account', backup: 'bk-1', ids: [OVER], at } },
          { overwrote: { object: 'Account', notWritten: [], at } },
          { sending: { object: 'Contact', rows: 3, at } },
          { broken: { object: 'Contact', rows: 3, at, brokeAt: plus(1_000) } },
          { end: { at: plus(2_000), status: 'partial' } },
        );
        const lines = readFileSync(runFile, 'utf8').trim().split('\n');
        const head = JSON.parse(lines[0]) as { run: Record<string, unknown> };
        head.run.configId = 'cfg-1';
        head.run.configName = 'cfg-1';
        delete head.run.runUserId;
        writeFileSync(runFile, [JSON.stringify(head), ...lines.slice(1)].join('\n') + '\n');
        org.add(
          'Account',
          { Id: OVER, CreatedById: fakeId('005', 99), LastModifiedById: MEMORY_ORG_USER },
          at,
        );
      };

      it('refuses the word for a run that created nothing whose user what it wrote over tells, while a sweep has something of the call to delete', async () => {
        // Read nowhere, the user went untold, and the word settled a call
        // whose records the run's user had made in the org.
        wroteOverOnly();
        describeContacts(org);
        org.add(
          'Contact',
          { Id: fakeId('003', 7), AccountId: OVER, CreatedById: MEMORY_ORG_USER },
          plus(1_000),
        );
        const exit = stubExit();
        const before = readFileSync(runFile, 'utf8');

        expect(
          await exitOf(
            '--remove',
            runFile,
            '--target',
            'TGT',
            '--accept-unread-call',
            word(),
            '--json',
          ),
        ).toBe(1);

        expect(exit.stderr()).toContain('1 tied to the run, which --sweep deletes');
        expect(readFileSync(runFile, 'utf8')).toBe(before);
        expect(await refused()).toContain('that broke once it was out');
      });

      it('refuses the word when what it wrote over cannot be read, as when its user is told', async () => {
        // Taken for no user told, a reset connection settled a call whose
        // records the run's user had made in the org.
        wroteOverOnly();
        const query = org.query.bind(org);
        let failed = false;
        vi.spyOn(org, 'query').mockImplementation(async (...args: Parameters<typeof query>) => {
          if (!failed && String(args[0]).includes('LastModifiedById')) {
            failed = true;
            throw new Error('request to the org failed, reason: ECONNRESET');
          }
          return query(...args);
        });
        const exit = stubExit();
        const before = readFileSync(runFile, 'utf8');

        expect(
          await exitOf(
            '--remove',
            runFile,
            '--target',
            'TGT',
            '--accept-unread-call',
            word(),
            '--json',
          ),
        ).toBe(1);

        expect(exit.stderr()).toContain(
          'could not be read (request to the org failed, reason: ECONNRESET)',
        );
        expect(readFileSync(runFile, 'utf8')).toBe(before);
        expect(await refused()).toContain('that broke once it was out');
      });

      it('refuses the listing, saying the read failed, when what the run wrote over cannot be read, and names no word', async () => {
        // Taken for no user told, the listing said none of what the run wrote
        // over said who wrote it, and named the word, which named the listing.
        wroteOverOnly();
        const query = org.query.bind(org);
        vi.spyOn(org, 'query').mockImplementation(async (...args: Parameters<typeof query>) => {
          if (String(args[0]).includes('LastModifiedById')) {
            throw new Error('request to the org failed, reason: ECONNRESET');
          }
          return query(...args);
        });
        const exit = stubExit();
        const before = readFileSync(runFile, 'utf8');

        await exitOf('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json');

        expect(JSON.parse(stdout).listing.refusal).toContain(
          'The user the run wrote as could not be read (request to the org failed, reason: ECONNRESET)',
        );
        expect(exit.stderr()).not.toContain('--accept-unread-call');
        expect(exit.stderr()).not.toContain('still says, in its window, who last modified it');
        expect(JSON.parse(stdout).inFlightCall ?? {}).not.toHaveProperty('unchecked');
        expect(readFileSync(runFile, 'utf8')).toBe(before);
      });

      it('refuses the word when the org’s clock cannot be read, nor offers it for that refusal of the sweep', async () => {
        wroteOverOnly();
        vi.spyOn(org, 'serverTime').mockRejectedValue(new Error('SERVER_UNAVAILABLE: try later'));
        const exit = stubExit();
        const before = readFileSync(runFile, 'utf8');

        await exitOf('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json');
        // Refused for a window it could not date, the sweep names no word.
        expect(exit.stderr()).not.toContain('--accept-unread-call');
        expect(JSON.parse(stdout).inFlightCall ?? {}).not.toHaveProperty('unchecked');

        expect(
          await exitOf(
            '--remove',
            runFile,
            '--target',
            'TGT',
            '--accept-unread-call',
            word(),
            '--json',
          ),
        ).toBe(1);
        expect(exit.stderr()).toContain('could not be read (SERVER_UNAVAILABLE: try later)');
        expect(readFileSync(runFile, 'utf8')).toBe(before);
        expect(await refused()).toContain('that broke once it was out');
      });

      it('settles at the word the call of a run that created nothing whose user nothing tells, its sweep refused', async () => {
        // Sent from the word to a listing itself refused, and back.
        nothingCreated(false);
        const exit = stubExit();

        await exitOf('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json');
        expect(exit.stderr()).toContain(
          `and the run created nothing to tell the user it wrote as: --accept-unread-call ${word()}`,
        );
        expect(JSON.parse(stdout).inFlightCall).toMatchObject({ unchecked: 'userUnknown' });

        const before = exit.stderr().length;
        await exitOf(
          '--remove',
          runFile,
          '--target',
          'TGT',
          '--accept-unread-call',
          word(),
          '--json',
        );

        expect(exit.stderr().slice(before)).not.toContain('UNREAD_CALL_READABLE');
        expect(exit.stderr().slice(before)).toContain(
          'the run created nothing, and the user it wrote as cannot be told',
        );
        // Its JSON says why as its line does: not as a run whose records are gone.
        expect(JSON.parse(stdout).inFlightCall).toMatchObject({
          settled: true,
          by: 'accepted',
          unchecked: 'userUnknown',
        });
        expect(lastLine()).toMatchObject({
          callSettled: { object: 'Contact', at, by: 'accepted' },
        });
        expect(await refused()).toBeUndefined();
      });

      it('looks through the window of a run that created nothing whose user is kept, and settles its call by that look', async () => {
        nothingCreated(true);
        describeContacts(org);
        const exit = stubExit();

        await exitOf(
          '--remove',
          runFile,
          '--target',
          'TGT',
          '--accept-unread-call',
          word(),
          '--json',
        );

        expect(exit.stderr()).toContain('is settled: this listing looked at Contact through the');
        expect(lastLine()).toMatchObject({
          callSettled: { object: 'Contact', at, by: 'sweep-list' },
        });
        expect(await refused()).toBeUndefined();
      });

      it('refuses the word when whether a record of the run is left cannot be read, writing nothing', async () => {
        // Read as nothing left, an error of the network settled the call.
        ended();
        org.trash('Account', A2);
        org.purge(A2);
        vi.spyOn(org, 'queryDeleted').mockRejectedValue(new Error('INVALID_SESSION_ID: expired'));
        const exit = stubExit();
        const before = readFileSync(runFile, 'utf8');

        expect(
          await exitOf(
            '--remove',
            runFile,
            '--target',
            'TGT',
            '--accept-unread-call',
            word(),
            '--json',
          ),
        ).toBe(1);

        expect(exit.stderr()).toContain('could not be read (INVALID_SESSION_ID: expired)');
        expect(readFileSync(runFile, 'utf8')).toBe(before);
        expect(await refused()).toContain('that broke once it was out');
      });

      it('settles the call it names alone, another of another object left named', async () => {
        const second = plus(500);
        cut(
          { sending: { object: 'Account', rows: 1, at } },
          { object: 'Account', created: [A2], at },
          { sending: { object: 'Contact', rows: 3, at } },
          { broken: { object: 'Contact', rows: 3, at, brokeAt: plus(1_000) } },
          { sending: { object: 'Account', rows: 2, at: second } },
          { broken: { object: 'Account', rows: 2, at: second, brokeAt: plus(1_500) } },
          { end: { at: plus(2_000), status: 'partial' } },
        );
        org.trash('Account', A2);
        org.purge(A2);
        stubExit();

        await exitOf(
          '--remove',
          runFile,
          '--target',
          'TGT',
          '--accept-unread-call',
          word(),
          '--json',
        );

        const kept = await nodeSyncRunCreations(join(dir, 'journal')).get(runId);
        expect(kept?.brokenCalls).toEqual([{ objectApiName: 'Account', rows: 2, at: second }]);
      });

      it('settles the call of the date it names alone, another of the same object left named', async () => {
        const second = plus(500);
        cut(
          { sending: { object: 'Account', rows: 1, at } },
          { object: 'Account', created: [A2], at },
          { sending: { object: 'Contact', rows: 3, at } },
          { broken: { object: 'Contact', rows: 3, at, brokeAt: plus(1_000) } },
          { sending: { object: 'Contact', rows: 2, at: second } },
          { broken: { object: 'Contact', rows: 2, at: second, brokeAt: plus(1_500) } },
          { end: { at: plus(2_000), status: 'partial' } },
        );
        org.trash('Account', A2);
        org.purge(A2);
        stubExit();

        await exitOf(
          '--remove',
          runFile,
          '--target',
          'TGT',
          '--accept-unread-call',
          word(),
          '--json',
        );

        const kept = await nodeSyncRunCreations(join(dir, 'journal')).get(runId);
        expect(kept?.brokenCalls).toEqual([{ objectApiName: 'Contact', rows: 2, at: second }]);
      });

      it('refuses the word given to a removal from the run’s summary, before any org', async () => {
        ended('sandforge-sync', true);
        const printed = join(dir, 'printed.json');
        writeFileSync(
          printed,
          JSON.stringify(
            summary({
              result: { status: 'partial', objectResults: [] },
              created: {
                runId,
                runFile,
                lastWrittenAt: at,
                objects: [{ objectApiName: 'Account', ids: [A2] }],
              },
            }),
          ),
        );
        const exit = stubExit();
        vi.mocked(makeConn).mockClear();

        expect(
          await exitOf('--remove', printed, '--target', 'TGT', '--accept-unread-call', word()),
        ).toBe(2);

        expect(exit.stderr()).toContain("settles a call of a run's file");
        expect(makeConn).not.toHaveBeenCalled();
      });

      it('never says, of a run killed during its first call settled at the word, that it created nothing', async () => {
        // Settled at the word, its call named no more, the run read as one
        // that created nothing, though its call may have written.
        cut({ sending: { object: 'Contact', rows: 3, at } });
        const lines = readFileSync(runFile, 'utf8').trim().split('\n');
        const head = JSON.parse(lines[0]) as { run: Record<string, unknown> };
        delete head.run.runUserId;
        writeFileSync(runFile, [JSON.stringify(head), ...lines.slice(1)].join('\n') + '\n');
        const exit = stubExit();
        await exitOf(
          '--remove',
          runFile,
          '--target',
          'TGT',
          '--accept-unread-call',
          word(),
          '--json',
        );
        expect(lastLine()).toMatchObject({
          callSettled: { object: 'Contact', at, by: 'accepted' },
        });

        const before = exit.stderr().length;
        await exitOf('--remove', runFile, '--target', 'TGT', '--json');

        const said = exit.stderr().slice(before);
        expect(said).not.toContain('The run created nothing');
        expect(said).toContain("The run's file names nothing it created");
        expect(said).toContain('  a call of Contact, sent ');
        expect(said).toContain('was settled as you accepted');
      });

      it('refuses the word while a record of the run is in the org, whose listing checks the window, writing nothing', async () => {
        ended();
        const exit = stubExit();
        const before = readFileSync(runFile, 'utf8');

        expect(
          await exitOf(
            '--remove',
            runFile,
            '--target',
            'TGT',
            '--accept-unread-call',
            word(),
            '--json',
          ),
        ).toBe(1);

        expect(exit.stderr()).toContain('UNREAD_CALL_READABLE');
        expect(exit.stderr()).toContain('--sweep-list looks through it');
        expect(org.deletes).toEqual([]);
        expect(readFileSync(runFile, 'utf8')).toBe(before);
      });

      it('refuses, before any org, a word that names no open call of the run, and the word beside --sweep-list', async () => {
        ended();
        const exit = stubExit();

        expect(
          await exitOf(
            '--remove',
            runFile,
            '--target',
            'TGT',
            '--accept-unread-call',
            `Account@${at}`,
          ),
        ).toBe(2);
        expect(exit.stderr()).toContain(`it names ${word()}`);
        expect(
          await exitOf(
            '--remove',
            runFile,
            '--target',
            'TGT',
            '--sweep-list',
            '--accept-unread-call',
            word(),
          ),
        ).toBe(2);
        expect(
          await exitOf('--remove', runFile, '--target', 'TGT', '--accept-unread-call', 'Contact'),
        ).toBe(2);
        expect(org.deletes).toEqual([]);
      });

      it('settles the call from the summary in the run’s file it names, and the removal after it ends 0', async () => {
        ended('sandforge-sync', true);
        const printed = join(dir, 'printed.json');
        writeFileSync(
          printed,
          JSON.stringify(
            summary({
              result: { status: 'partial', objectResults: [] },
              created: {
                runId,
                runFile,
                lastWrittenAt: at,
                objects: [{ objectApiName: 'Account', ids: [A2] }],
              },
            }),
          ),
        );
        stubExit();

        await main(argv('--remove', printed, '--target', 'TGT', '--sweep-list', '--json'));

        expect(JSON.parse(stdout)).toMatchObject({
          inFlightCall: { objectApiName: 'Contact', settled: true, broke: true },
        });
        expect(lastLine()).toMatchObject({
          callSettled: { object: 'Contact', at, by: 'sweep-list' },
        });
        stdout = '';
        await main(argv('--remove', printed, '--target', 'TGT', '--json'));
        expect(JSON.parse(stdout)).not.toHaveProperty('inFlightCall');
      });
    });

    describe('listed by the sweep itself, over the org', () => {
      // The listing's window computed by the sweep from the run's file and
      // the org's clock, not handed to it: what the call left is read where
      // the org put it.
      beforeEach(connOverOrg);

      it('settles a call that left nothing of its object in its window, the window covering it', async () => {
        const exit = stubExit();

        await main(argv('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json'));

        const answer = JSON.parse(stdout) as {
          listing: ForgeSweepListing;
          inFlightCall?: unknown;
        };
        expect(answer.listing.looked).toContain('Contact');
        expect(Date.parse(answer.listing.window?.to ?? '')).toBeGreaterThanOrEqual(
          Date.parse(at) + 60_000,
        );
        expect(answer.inFlightCall).toMatchObject({ settled: true, by: 'sweep-list' });
        expect(exit.stderr()).toContain('is settled: this listing looked at Contact');
      });

      it('keeps naming a call whose contacts it found as hand work, and counts them', async () => {
        // What the call wrote before the run was killed: three contacts of the
        // run's user, two seconds after the call went, tied to nothing.
        const after = new Date(Date.parse(at) + 2_000).toISOString();
        for (const n of [7, 8, 9]) {
          org.add('Contact', { Id: fakeId('003', n), CreatedById: MEMORY_ORG_USER }, after);
        }
        describeContacts(org);
        const exit = stubExit();
        const before = readFileSync(runFile, 'utf8');

        await main(argv('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json'));

        expect(exit.stderr()).toContain(
          '  the call of 3 Contact row(s) the run stopped during stays named: 3 Contact ' +
            "record(s) the run's user created in its window are still in the org — 3 the call or " +
            'a person made, which no sweep deletes, created from ',
        );
        // The run's own call sent three: none of them is said to be a person's work.
        expect(exit.stderr()).toContain(
          "  created by the run's user in the window, tied to nothing of the run: Contact: 3 (at " +
            "most 3 of them the run's own) (left): hand work, or what the run wrote in a call no " +
            "answer came for: look at them in the org, and delete there the run's own",
        );
        expect(JSON.parse(stdout).listing.handWork).toEqual([
          {
            objectApiName: 'Contact',
            count: 3,
            ofCalls: 3,
            records: [7, 8, 9].map((n) => ({ id: fakeId('003', n) })),
          },
        ]);
        expect(JSON.parse(stdout).inFlightCall).toEqual({
          objectApiName: 'Contact',
          rows: 3,
          at,
          unchecked: 'handWork',
        });
        expect(readFileSync(runFile, 'utf8')).toBe(before);
        expect(org.deletes).toEqual([]);
      });

      it('deletes with the run the contacts it knows by the values the call sent, and settles the call', async () => {
        // Forty seconds after the run was killed, the org wrote them, tied to
        // nothing: called someone's, they stayed, and the next run wrote them again.
        const after = new Date(Date.parse(at) + 40_000).toISOString();
        const names = ['Imported One', 'Imported Two', 'Imported Three'];
        names.forEach((LastName, n) =>
          org.add(
            'Contact',
            { Id: fakeId('003', n + 7), LastName, CreatedById: MEMORY_ORG_USER },
            after,
          ),
        );
        org.add(
          'Contact',
          { Id: fakeId('003', 10), LastName: 'Typed', CreatedById: MEMORY_ORG_USER },
          after,
        );
        describeContacts(org, ['LastName']);
        const key = newPrintKey();
        const prints = printsOf(
          key,
          'Contact',
          names.map((LastName) => ({ LastName })),
        );
        const printsFile = runFile.replace(/\.ndjson$/, CALL_PRINTS_SUFFIX);
        writeFileSync(
          printsFile,
          JSON.stringify({
            version: 1,
            key,
            calls: [{ object: 'Contact', at, fields: prints?.fields, shapes: prints?.shapes }],
          }),
        );
        const exit = stubExit();

        await main(argv('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json'));
        expect(JSON.parse(stdout).listing.found).toEqual([
          expect.objectContaining({
            objectApiName: 'Contact',
            count: 3,
            classes: { made: 3, ofCall: 3, madeOver: 0, late: 0, untied: 0 },
          }),
        ]);
        expect(org.deletes).toEqual([]);
        stdout = '';

        await main(argv('--remove', runFile, '--target', 'TGT', '--sweep', '--json'));

        // The account of the run and the three of its call; not the one typed.
        expect(org.all('Account').some((row) => row.Id === A2)).toBe(false);
        expect(org.all('Contact').map((row) => row.Id)).toContain(fakeId('003', 10));
        expect(org.all('Contact').map((row) => row.LastName)).not.toContain('Imported One');
        expect(JSON.parse(stdout).inFlightCall).toMatchObject({ settled: true, by: 'sweep' });
        expect(process.exit).not.toHaveBeenCalled();
        expect(exit.stderr()).toContain('known by the values it sent');
        expect(existsSync(printsFile)).toBe(false);
        // Neither the key nor a print is said anywhere.
        expect(stdout + exit.stderr()).not.toContain(key);
      });

      it('deletes what each send of an upsert killed in its third made, whose rows it knows', async () => {
        // Rows refused over a field they empty went again without it, then
        // those XML does not carry, through REST: each send made two contacts,
        // the last of them after the kill.
        const sends = [480_000, 240_000, 0].map((before) =>
          new Date(Date.parse(at) - before).toISOString(),
        );
        const names = ['One', 'Two', 'Three', 'Four', 'Five', 'Six'].map((n) => `Imported ${n}`);
        names.forEach((LastName, n) =>
          org.add(
            'Contact',
            { Id: fakeId('003', n + 7), LastName, CreatedById: MEMORY_ORG_USER },
            new Date(Date.parse(sends[Math.floor(n / 2)]) + 40_000).toISOString(),
          ),
        );
        describeContacts(org, ['LastName']);
        cut(
          ...sends.map((sent) => ({
            sending: { object: 'Contact', rows: 6, at: sent, upsert: true },
          })),
        );
        const key = newPrintKey();
        const prints = printsOf(
          key,
          'Contact',
          names.map((LastName) => ({ LastName })),
        );
        writeFileSync(
          runFile.replace(/\.ndjson$/, CALL_PRINTS_SUFFIX),
          JSON.stringify({
            version: 1,
            key,
            calls: [{ object: 'Contact', at, fields: prints?.fields, shapes: prints?.shapes }],
          }),
        );
        stubExit();

        await main(argv('--remove', runFile, '--target', 'TGT', '--sweep', '--json'));

        expect(JSON.parse(stdout).inFlightCall).toMatchObject({ settled: true, by: 'sweep' });
        const left = org.all('Contact').map((row) => row.LastName);
        expect(left.filter((name) => names.includes(String(name)))).toEqual([]);
        expect(process.exit).not.toHaveBeenCalled();
      });

      it('deletes none of them when a run of the extension wrote the same rows meanwhile, and says which run it is', async () => {
        // The call wrote nothing: the same page went again two minutes later
        // from the panel, whose records no command line can name.
        const minutesOn = (minutes: number) => new Date(Date.parse(at) + minutes * 60_000);
        const minute = (on: Date) => `${on.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
        const names = ['Imported One', 'Imported Two', 'Imported Three'];
        names.forEach((LastName, n) =>
          org.add(
            'Contact',
            { Id: fakeId('003', n + 7), LastName, CreatedById: MEMORY_ORG_USER },
            minutesOn(2).toISOString(),
          ),
        );
        describeContacts(org, ['LastName']);
        const key = newPrintKey();
        const prints = printsOf(
          key,
          'Contact',
          names.map((LastName) => ({ LastName })),
        );
        const printsFile = runFile.replace(/\.ndjson$/, CALL_PRINTS_SUFFIX);
        writeFileSync(
          printsFile,
          JSON.stringify({
            version: 1,
            key,
            calls: [{ object: 'Contact', at, fields: prints?.fields, shapes: prints?.shapes }],
          }),
        );
        const imported = { action: 'seed_csv_import', orgId: ORG_ID, operationId: 'op-1' } as const;
        noteRunsAs('extension');
        try {
          noteRunBegun(imported, 0, minutesOn(1));
          noteRunWritten({ ...imported, objects: [] }, minutesOn(3));
        } finally {
          noteRunsAs('terminal');
        }
        const exit = stubExit();

        await main(argv('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json'));

        const { listing } = JSON.parse(stdout) as { listing: ForgeSweepListing };
        expect(listing.found).toEqual([]);
        expect(listing.handWork).toMatchObject([
          { objectApiName: 'Contact', count: 3, records: names.map(() => ({ alike: true })) },
        ]);
        expect(listing.callsBeside).toEqual([
          {
            objectApiName: 'Contact',
            count: 3,
            runs: [
              {
                action: 'seed_csv_import',
                from: minutesOn(1).toISOString(),
                to: minutesOn(3).toISOString(),
              },
            ],
          },
        ]);
        expect(exit.stderr()).toContain(
          '  Contact: 3 record(s) hold the values of rows the call sent, and another run of this ' +
            `machine may have written them: a CSV import, from ${minute(minutesOn(1))} to ` +
            `${minute(minutesOn(3))}. None is deleted`,
        );
        stdout = '';

        await expect(
          main(argv('--remove', runFile, '--target', 'TGT', '--sweep', '--sweep-untied', '--json')),
        ).rejects.toThrow('exit 3');

        expect(org.all('Contact').map((row) => row.LastName)).toEqual(
          expect.arrayContaining(names),
        );
        expect(existsSync(printsFile)).toBe(true);
      });
    });

    it('exits 3 while the call stays named, its file names nothing left or not, and 0 once a listing settled it', async () => {
      // Exited 0, a removal of a run killed during a call read to a script as
      // the run taken back whole, though what the call wrote was named on a
      // line alone.
      const exit = stubExit();
      await expect(main(argv('--remove', runFile, '--target', 'TGT', '--json'))).rejects.toThrow(
        'exit 3',
      );
      expect(org.all('Account').some((row) => row.Id === A2)).toBe(false);
      // Partial, as a removal whose sweep was refused, in its summary and its audit entry.
      expect(JSON.parse(stdout).result.status).toBe('partial');
      const audited = readFileSync(auditTrailFileOf(auditTrailFolderOf()), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { action?: string; outcome?: string })
        .filter((entry) => entry.action === 'cleanup_delete');
      expect(audited.at(-1)?.outcome).toBe('partial');
      vi.mocked(process.exit).mockClear();
      stdout = '';
      await expect(main(argv('--remove', runFile, '--target', 'TGT', '--json'))).rejects.toThrow(
        'exit 3',
      );
      expect(JSON.parse(stdout).result).toMatchObject({ status: 'partial', planned: 0 });
      stdout = '';

      // A listing reads, and keeps its own exit codes.
      vi.mocked(process.exit).mockClear();
      vi.mocked(listSweep).mockResolvedValueOnce(
        listingOf(Date.parse(at) - 5_000, Date.parse(at) + 61_000),
      );
      await main(argv('--remove', runFile, '--target', 'TGT', '--sweep-list'));
      expect(process.exit).not.toHaveBeenCalled();
      expect(exit.stderr() + stdout).toContain('is settled: this listing looked at Contact');

      await main(argv('--remove', runFile, '--target', 'TGT'));
      expect(process.exit).not.toHaveBeenCalled();
    });

    it('settles the call once --sweep looked through its window', async () => {
      // A sweep that read a listing through the call's window and takes nothing.
      const listing = listingOf(Date.parse(at) - 5_000, Date.parse(at) + 61_000);
      vi.mocked(sweepParts).mockImplementationOnce(() => ({
        wouldTake: new Set<string>(),
        automationMade: new Set<string>(),
        made: new Set<string>(),
        late: new Set<string>(),
        gone: new Set<string>(),
        ask: vi.fn(async () => undefined),
        listing,
        takes: [],
        first: vi.fn(async () => false),
        afterRemoval: vi.fn(async () => false),
        result: () => ({ status: 'success', objects: [], unread: [], handWork: [] }),
        foreseen: () => ({ status: 'success', objects: [], unread: [], handWork: [] }),
      }));
      const exit = stubExit();

      await main(argv('--remove', runFile, '--target', 'TGT', '--sweep', '--json'));

      expect(exit.stderr()).toContain(
        '  the call of 3 Contact row(s) the run stopped during is settled: this sweep looked',
      );
      expect(JSON.parse(stdout)).toMatchObject({
        inFlightCall: { objectApiName: 'Contact', settled: true, by: 'sweep' },
      });
      expect(
        JSON.parse(readFileSync(runFile, 'utf8').trim().split('\n').at(-1) ?? ''),
      ).toMatchObject({ callSettled: { object: 'Contact', at, by: 'sweep' } });
    });
  });

  it('exits 3 when it leaves records of the run in the org, and takes them on the next removal', async () => {
    org.touch('Account', A2, new Date(Date.now() + 60_000).toISOString());
    const exit = stubExit();

    await expect(main(argv('--remove', file, '--target', 'TGT'))).rejects.toThrow('exit 3');
    expect(exit.code()).toBe(3);
    expect(org.all('Account').map((row) => row.Id)).toEqual([A2]);

    vi.mocked(process.exit).mockClear();
    await main(argv('--remove', file, '--target', 'TGT', '--include-changed'));

    expect(org.all('Account')).toEqual([]);
    expect(process.exit).not.toHaveBeenCalled();
  });
});

describe('removalSummaryLines', () => {
  it('names, for a removal stopped part way, what it never reached, an object it never got to too', () => {
    const counts = { alreadyGone: 0, keptChanged: 0, keptDependents: 0, refused: 0 };
    const lists = { heldBy: [], unchecked: [], reasons: [] };

    expect(
      removalSummaryLines('cancelled', [
        { objectApiName: 'Contact', planned: 5, deleted: 3, notReached: 2, ...counts, ...lists },
        { objectApiName: 'Account', planned: 1, deleted: 0, notReached: 1, ...counts, ...lists },
      ]),
    ).toEqual([
      'removal: CANCELLED',
      '  Contact: 3 deleted, 2 not reached of 5',
      '  Account: 1 not reached of 1',
    ]);
  });

  it('says what a removal including changes took along that the run never wrote', () => {
    const counts = { alreadyGone: 0, keptChanged: 0, keptDependents: 0, refused: 0 };
    const lists = { heldBy: [], unchecked: [], reasons: [] };

    expect(
      removalSummaryLines('success', [
        {
          objectApiName: 'Account',
          planned: 1,
          deleted: 1,
          tookAlong: { count: 2, objects: ['Contact', 'Task'] },
          ...counts,
          ...lists,
        },
      ]),
    ).toEqual([
      'removal: SUCCESS',
      '  Account: 1 deleted of 1',
      "      also deleted 2 record(s) that were not the run's, added or changed since it: Contact, Task",
    ]);
  });
});

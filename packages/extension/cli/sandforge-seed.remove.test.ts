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
import type { ForgeSweepListing, ForgeTargetAutomation } from '@sandforge/shared';
import { MEMORY_ORG_USER, MemoryRemovalOrg } from '../src/test/memoryRemovalOrg.js';
import { REFUSED_UNTIED_LOOSE, refusedUntiedSweep } from '../src/test/refusedUntiedSweep.js';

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
// The sweep itself is Forge's, tested with it: here, what the command line
// hands it, when, and what it says of it.
vi.mock('../src/modules/forge/ForgeRunSweep.js', async (original) => ({
  ...(await original<typeof import('../src/modules/forge/ForgeRunSweep.js')>()),
  sweepParts: vi.fn(),
  listSweep: vi.fn(),
}));
/** What the target runs as the removal writes, as it reads it: nothing, unless a test says what. */
// The mute as it is, unless a test holds its lease to count when it is taken.
vi.mock('../src/modules/forge/AutomationMuteLease.js', async (original) => {
  const actual = await original<typeof import('../src/modules/forge/AutomationMuteLease.js')>();
  return { ...actual, muteForRun: vi.fn(actual.muteForRun) };
});
const automationRead = vi.fn(async (..._args: unknown[]): Promise<ForgeTargetAutomation> => ({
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

import { makeConn } from './sfSession.js';
import { removalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import {
  listSweep,
  sweepParts,
  sweepWindowOf,
  type SweepInput,
  type SweepOptions,
  type SweepParts,
} from '../src/modules/forge/ForgeRunSweep.js';
import type { ForgeSweepResult, MutedAutomation } from '@sandforge/shared';
import { MuteRefusedError, muteForRun } from '../src/modules/forge/AutomationMuteLease.js';
import {
  writePathOrderDefects,
  type WritePathStep,
} from '../src/modules/checkpoint/beforeRunCheckpoint.js';
import { nodeSeedRunCreations } from '../src/modules/seed/SeedRunCreations.js';
import { nodeSeedRunsDropped } from '../src/modules/seed/seedRunsDropped.js';
import { syncRemovalPlan } from '../src/modules/sync/SyncRunCreations.js';
import { leavesSome, readOrgInventory } from '../src/modules/audit/orgInventory.js';
import { main, parseRemoveArgs, readRunSummary, runOfSummary } from './sandforge-seed.js';
import { auditTrailFolderOf, diskAuditTrail } from '../src/modules/audit/diskAuditTrail.js';
import { refusedSummary } from './runRefused.js';
import { typedWord } from './invocation.js';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ORG_ID = '00D000000000001AAA';
const A1 = fakeId('001', 1);
const A2 = fakeId('001', 2);
const C1 = fakeId('003', 1);
const C2 = fakeId('003', 2);

const argv = (...args: string[]): string[] => ['node', 'sandforge-seed.ts', ...args];

/**
 * A sweep in parts answering `result`: `first` made by the removal before
 * its first delete, told what the command handed the sweep.
 */
function partsAnswering(
  result: ForgeSweepResult,
  first: (input: SweepInput, options: SweepOptions) => void = () => undefined,
): (org: unknown, input: SweepInput, options: SweepOptions) => SweepParts {
  return (_org, input, options) => ({
    wouldTake: new Set<string>(),
    automationMade: new Set<string>(),
    made: new Set<string>(),
    late: new Set<string>(),
    gone: new Set<string>(),
    ask: vi.fn(async () => undefined),
    listing: undefined,
    takes: [],
    first: vi.fn(async () => {
      first(input, options);
      return result.objects.some((object) => object.deleted > 0);
    }),
    afterRemoval: vi.fn(async () => false),
    result: () => result,
    foreseen: () => result,
  });
}

/** A seed ten minutes ago that wrote two accounts, then two contacts under them. */
function summary(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    tool: 'sandforge-seed',
    target: 'TGT',
    targetOrgId: ORG_ID,
    dryRun: false,
    seed: 1234,
    startedAt: new Date(Date.now() - 11 * 60_000).toISOString(),
    finishedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
    result: {
      templateId: 'cli-1',
      operationId: 'cli-run-1',
      status: 'success',
      objectResults: [
        {
          objectApiName: 'Account',
          recordsCreated: 2,
          recordsFailed: 0,
          createdIds: [A1, A2],
          errors: [],
        },
        {
          objectApiName: 'Contact',
          recordsCreated: 2,
          recordsFailed: 0,
          createdIds: [C1, C2],
          errors: [],
        },
      ],
      totalRecordsCreated: 4,
      totalRecordsFailed: 0,
      duration: 900,
      timestamp: new Date(Date.now() - 10 * 60_000).toISOString(),
    },
    elapsedMs: 1200,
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

describe('sandforge-seed --remove: the command line and the summary', () => {
  it('reads the summary, the target and the two switches', () => {
    expect(
      parseRemoveArgs(
        argv('--remove', 'run.json', '--target', 'TGT', '--include-changed', '--json'),
      ),
    ).toEqual({
      summaryPath: 'run.json',
      target: 'TGT',
      includeChanged: true,
      sweep: false,
      sweepList: false,
      json: true,
      leaveUndeletable: false,
      acceptAutomation: false,
      muteAutomation: false,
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
  });

  it('refuses a sweep and its listing asked together', () => {
    const exit = stubExit();
    expect(() =>
      parseRemoveArgs(argv('--remove', 'run.json', '--target', 'TGT', '--sweep', '--sweep-list')),
    ).toThrow('exit 2');
    expect(exit.stderr()).toContain('give one of them');
  });

  it('refuses a flag a removal does not read', () => {
    const exit = stubExit();
    expect(() =>
      parseRemoveArgs(argv('--remove', 'run.json', '--target', 'TGT', '--seed', '1')),
    ).toThrow('exit 2');
    expect(exit.stderr()).toContain('not "--seed"');
    expect(() =>
      parseRemoveArgs(argv('--remove', 'a.json', '--remove', 'b.json', '--target', 'TGT')),
    ).toThrow('exit 2');
    expect(exit.stderr()).toContain('--remove is given twice');
  });

  it('refuses what it cannot take a run back from, before any org is contacted', () => {
    expect(readRunSummary('not json')).toEqual({
      refusal: 'is not JSON: save the output of a run printed with --json.',
    });
    expect(readRunSummary(JSON.stringify(summary({ dryRun: true })))).toMatchObject({
      refusal: expect.stringMatching(/a dry run, which wrote nothing/),
    });
    expect(readRunSummary(JSON.stringify(summary({ tool: 'sandforge-sync' })))).toMatchObject({
      refusal: expect.stringMatching(/not the summary of a sandforge seed run/),
    });
    // What `--json` printed of a seed its gate refused: the seed's, its code, no result.
    expect(
      readRunSummary(
        refusedSummary(
          { tool: 'sandforge-seed', target: 'TGT', elapsedMs: 3 },
          {
            code: 'SEED_STORAGE_EXCEEDED',
            message: 'The records do not fit. Nothing was written.',
          },
        ),
      ),
    ).toEqual({
      refusal:
        'is the summary of a run refused before its first write (SEED_STORAGE_EXCEEDED), which ' +
        'wrote nothing to the target: there is nothing of it to delete.',
    });
    const truncated = summary();
    (
      truncated.result as { objectResults: Array<Record<string, unknown>> }
    ).objectResults[1].truncated = true;
    expect(readRunSummary(JSON.stringify(truncated))).toMatchObject({
      refusal: expect.stringMatching(/names only the first of the records/),
    });
  });

  it('takes back the objects in the reverse of the order the run wrote them, children first', () => {
    const read = readRunSummary(JSON.stringify(summary()));
    if ('refusal' in read) throw new Error(read.refusal);

    expect(syncRemovalPlan(runOfSummary(read.summary))).toEqual([
      { objectApiName: 'Contact', ids: [C2, C1] },
      { objectApiName: 'Account', ids: [A2, A1] },
    ]);
  });
});

describe('sandforge-seed --remove', () => {
  let dir: string;
  let file: string;
  let org: MemoryRemovalOrg;
  let edition: string;
  let stdout: string;

  beforeEach(() => {
    vi.mocked(sweepParts).mockReset();
    vi.mocked(listSweep).mockReset();
    dir = mkdtempSync(join(tmpdir(), 'sandforge-seed-remove-'));
    // The runs of this machine a sweep is told of: none but the test's own.
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(dir, 'journal'));
    file = join(dir, 'seed.json');
    writeFileSync(file, JSON.stringify(summary()));
    org = new MemoryRemovalOrg({
      Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: false }],
    });
    // Past the ten minutes a call may run, and in the middle of a second: a
    // millisecond between the two clocks carries no date to another one.
    const second = Math.floor((Date.now() - 11 * 60_000) / 1_000) * 1_000;
    const at = new Date(second + 500).toISOString();
    org.add('Account', { Id: A1 }, at);
    org.add('Account', { Id: A2 }, at);
    org.add('Contact', { Id: C1, AccountId: A1 }, at);
    org.add('Contact', { Id: C2, AccountId: A2 }, at);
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
    vi.unstubAllEnvs();
  });

  it('says the list of a --sweep-list on stderr under --json, the warning about hand work among it', async () => {
    vi.mocked(listSweep).mockResolvedValue({
      looked: ['Account', 'Contact', 'Task'],
      found: [
        {
          objectApiName: 'Task',
          count: 1,
          names: ['Follow up'],
          classes: { made: 1, madeOver: 0, late: 0, untied: 0 },
        },
      ],
      unread: [],
      handWork: [],
    });
    const { stderr } = stubExit();

    await main(argv('--remove', file, '--target', 'TGT', '--sweep-list', '--json'));

    expect(JSON.parse(stdout)).toMatchObject({ action: 'sweep-list', listing: { handWork: [] } });
    expect(stderr()).toContain('  Task: 1 — 1 made for the run (Follow up)');
    expect(stderr()).toContain(
      "a record made by hand as the run's user under the run's records within a minute of " +
        "them reads as the automation's, and one changed by hand before the run's last write " +
        'as unchanged: check the names before a --sweep',
    );
  });

  it('removes what the run created, children first, and keeps what it did beside the summary', async () => {
    await main(argv('--remove', file, '--target', 'TGT', '--json'));

    expect(org.deletes.map((d) => d.objectApiName)).toEqual(['Contact', 'Account']);
    expect(org.all('Account')).toEqual([]);
    expect(org.all('Contact')).toEqual([]);
    expect(JSON.parse(stdout)).toMatchObject({
      tool: 'sandforge-seed',
      action: 'remove',
      result: { status: 'success', planned: 4 },
    });
    const removals = JSON.parse(readFileSync(join(dir, 'seed.removals.json'), 'utf8'));
    expect(removals).toMatchObject({ runId: 'cli-run-1', undo: { deleted: 4 } });

    // A second removal of the summary finds nothing left, and asks nothing of the org.
    stdout = '';
    vi.mocked(makeConn).mockClear();
    await main(argv('--remove', file, '--target', 'TGT', '--json'));
    expect(JSON.parse(stdout)).toMatchObject({ result: { status: 'success', planned: 0 } });
    expect(makeConn).not.toHaveBeenCalled();
  });

  it('keeps the record the summary says someone changed as the run wrote, and takes it with --include-changed', async () => {
    writeFileSync(file, JSON.stringify(summary({ changedAsItWrote: [C1] })));
    const exit = stubExit();

    await expect(main(argv('--remove', file, '--target', 'TGT', '--json'))).rejects.toThrow(
      'exit 3',
    );
    expect(org.all('Contact').map(({ Id }) => Id)).toEqual([C1]);
    expect(JSON.parse(stdout).result.objects[0]).toMatchObject({ deleted: 1, keptChanged: 1 });
    expect(exit.code()).toBe(3);

    stdout = '';
    await main(argv('--remove', file, '--target', 'TGT', '--include-changed', '--json'));
    expect(org.all('Contact')).toEqual([]);
  });

  it('stopped part way, exits 3 and says on its last line how many records are left and the line that takes them, which does', async () => {
    const exit = stubExit();
    org.beforeDelete = () => {
      org.beforeDelete = undefined;
      process.emit('SIGTERM');
    };

    await main(argv('--remove', file, '--target', 'TGT', '--json')).catch(() => undefined);

    expect(exit.code()).toBe(3);
    expect(JSON.parse(stdout)).toMatchObject({ result: { status: 'cancelled' } });
    expect(org.all('Contact')).toEqual([]);
    expect(org.all('Account')).toHaveLength(2);
    expect(exit.stderr().trimEnd().split('\n').at(-1)).toBe(
      'interrupted: the removal stopped before it was through, with 2 record(s) left to delete ' +
        '(Account 2); the same line takes it up: pnpm exec tsx ' +
        `packages/extension/cli/sandforge-seed.ts --remove ${typedWord(file)} --target TGT --json`,
    );
    expect(process.listenerCount('SIGTERM')).toBe(0);

    stdout = '';
    await main(argv('--remove', file, '--target', 'TGT', '--json'));
    expect(JSON.parse(stdout)).toMatchObject({ result: { status: 'success' } });
    expect(org.all('Account')).toEqual([]);
  });

  it('stopped as its last delete is under way, removed everything: a success, no line of what is left', async () => {
    const exit = stubExit();
    org.beforeDelete = () => {
      if (org.deletes.length === 1) process.emit('SIGTERM');
    };

    await main(argv('--remove', file, '--target', 'TGT', '--json'));

    expect(exit.code()).toBeUndefined();
    expect(JSON.parse(stdout)).toMatchObject({ result: { status: 'success' } });
    expect(org.all('Account')).toEqual([]);
    expect(exit.stderr()).not.toContain('interrupted');
  });

  it('keeps what a removal from a summary saved elsewhere did beside the run file it names: this machine lists nothing left', async () => {
    // Run for real: a seed of 25 accounts taken back from its summary, saved
    // in another folder than the journal. Every account went, and the run
    // was still listed by sandforge audit --left with left: Account 25.
    const journal = join(dir, 'journal');
    const read = readRunSummary(readFileSync(file, 'utf8'));
    if ('refusal' in read) throw new Error(read.refusal);
    const recorder = nodeSeedRunCreations(journal).recorder({
      runId: 'cli-run-1',
      targetOrgId: ORG_ID,
      targetAlias: 'TGT',
      targetOrganizationId: ORG_ID,
      ...(read.summary.startedAt !== undefined ? { startedAt: read.summary.startedAt } : {}),
    });
    await recorder.end({
      status: 'success',
      ...(read.summary.finishedAt !== undefined ? { finishedAt: read.summary.finishedAt } : {}),
      objectResults: read.summary.result.objectResults,
    });
    const runFile = join(journal, 'seed-runs', 'cli-run-1.ndjson');
    writeFileSync(file, JSON.stringify(summary({ runFile })));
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
          { journalRoot: journal, sasDirs: [], muteLeasesDir: join(dir, 'leases'), trail: [] },
        )
      ).rows
        .filter(leavesSome)
        .map((row) => ({ runId: row.runId, objects: row.objects }));
    expect(await left()).toEqual([
      {
        runId: 'cli-run-1',
        objects: [
          { objectApiName: 'Contact', left: 2 },
          { objectApiName: 'Account', left: 2 },
        ],
      },
    ]);
    const exit = stubExit();

    await main(argv('--remove', file, '--target', 'TGT', '--json'));

    expect(org.all('Account')).toEqual([]);
    expect(await left()).toEqual([]);
    expect(exit.stderr()).not.toContain('What this removal did');
  });

  // What the removal left names the run's records and the org: written under
  // the umask, every local user read it, 644, beside the summary.
  it.skipIf(process.platform === 'win32')(
    'keeps what it did beside the summary readable by its owner alone, one an earlier version left too, and never shuts the folder the summary is in',
    async () => {
      const modeOf = (target: string): number => statSync(target).mode & 0o777;
      chmodSync(dir, 0o755);
      writeFileSync(
        join(dir, 'seed.removals.json'),
        `${JSON.stringify({ version: 1, runId: 'cli-run-1' })}\n`,
        { mode: 0o644 },
      );
      chmodSync(join(dir, 'seed.removals.json'), 0o644);

      await main(argv('--remove', file, '--target', 'TGT', '--json'));

      expect(modeOf(join(dir, 'seed.removals.json'))).toBe(0o600);
      expect(modeOf(dir)).toBe(0o755);
      expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    },
  );

  it('takes the duplicate record set its deletes left empty, and names it in its answer', async () => {
    const SET = fakeId('0GK', 1);
    org = new MemoryRemovalOrg({
      Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: false }],
      Contact: [{ childSObject: 'DuplicateRecordItem', field: 'RecordId', cascadeDelete: true }],
    });
    const at = new Date(Date.now() - 10 * 60_000).toISOString();
    org.add('Account', { Id: A1 }, at);
    org.add('Account', { Id: A2 }, at);
    org.add('Contact', { Id: C1, AccountId: A1 }, at);
    org.add('Contact', { Id: C2, AccountId: A2 }, at);
    org.add('DuplicateRecordSet', { Id: SET }, at);
    org.add(
      'DuplicateRecordItem',
      { Id: fakeId('0GL', 1), RecordId: C1, DuplicateRecordSetId: SET },
      at,
    );
    vi.mocked(removalOrg).mockReturnValue(org);

    await main(argv('--remove', file, '--target', 'TGT', '--json'));

    expect(org.all('DuplicateRecordSet')).toEqual([]);
    // Its total is the sum of its lines, the set's among them: run for real,
    // it said 2 planned beside lines that counted 3 deletes.
    expect(JSON.parse(stdout)).toMatchObject({
      result: {
        status: 'success',
        planned: 5,
        objects: expect.arrayContaining([
          expect.objectContaining({ objectApiName: 'DuplicateRecordSet', deleted: 1 }),
        ]),
      },
    });
  });

  it('says on one line why the org would not say what its duplicate rules reported, none a command to a CI job', async () => {
    const reads = org.query.bind(org);
    vi.spyOn(org, 'query').mockImplementation(async (soql) => {
      if (soql.includes('FROM DuplicateRecordItem')) {
        throw new Error(
          'INVALID_TYPE: No such column\n::error::from the org\n\tDuplicateRecordItem',
        );
      }
      return reads(soql);
    });
    const { stderr } = stubExit();

    await main(argv('--remove', file, '--target', 'TGT', '--json')).catch(() => undefined);

    expect(stderr()).toContain(
      '(INVALID_TYPE: No such column ::error::from the org DuplicateRecordItem): the empty ',
    );
    expect(stderr().split('\n')).not.toContain('::error::from the org');
  });

  it('ends partial, exit 3, when the org refuses the duplicate record set its deletes left empty, and names the set and the org’s answer', async () => {
    // Run for real: a flow before the sets' delete refused it, "DuplicateRecordSet
    // planned 1 deleted 0 refused 1", and the removal said success and exited 0,
    // the refusal in its JSON alone.
    const SET = fakeId('0GK', 1);
    const REFUSED =
      'FIELD_CUSTOM_VALIDATION_EXCEPTION: a duplicate record set cannot be deleted without the bypass.';
    org = new MemoryRemovalOrg({
      Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: false }],
      Contact: [{ childSObject: 'DuplicateRecordItem', field: 'RecordId', cascadeDelete: true }],
    });
    const at = new Date(Date.now() - 10 * 60_000).toISOString();
    org.add('Account', { Id: A1 }, at);
    org.add('Account', { Id: A2 }, at);
    org.add('Contact', { Id: C1, AccountId: A1 }, at);
    org.add('Contact', { Id: C2, AccountId: A2 }, at);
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

  it('counts once the duplicate record set the removal took itself, the run’s user known, in its answer and its lines', async () => {
    // Live, a seed's removal said "DuplicateRecordSet: 11 deleted of 11 (11
    // the target's duplicate rules made of the run's records)", then, after
    // the accounts, "DuplicateRecordSet: 11 already gone of 11".
    const SET = fakeId('0GK', 1);
    const withTheRunsSet = (): MemoryRemovalOrg => {
      const made = new MemoryRemovalOrg({
        Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: false }],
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
      made.add('Account', { Id: A1 }, at);
      made.add('Account', { Id: A2 }, at);
      made.add('Contact', { Id: C1, AccountId: A1 }, at);
      made.add('Contact', { Id: C2, AccountId: A2 }, at);
      made.add('DuplicateRecordSet', { Id: SET, LastModifiedById: MEMORY_ORG_USER }, at);
      made.add(
        'DuplicateRecordItem',
        { Id: fakeId('0GL', 1), RecordId: C1, DuplicateRecordSetId: SET },
        at,
      );
      return made;
    };
    const kept = summary();
    writeFileSync(
      file,
      JSON.stringify({
        ...kept,
        result: { ...(kept.result as Record<string, unknown>), runUserId: MEMORY_ORG_USER },
      }),
    );
    writeFileSync(join(dir, 'seed.pristine.json'), readFileSync(file));
    org = withTheRunsSet();
    vi.mocked(removalOrg).mockReturnValue(org);

    await main(argv('--remove', file, '--target', 'TGT', '--json'));

    expect(org.all('DuplicateRecordSet')).toEqual([]);
    const { result } = JSON.parse(stdout) as {
      result: { status: string; planned: number; objects: Array<Record<string, unknown>> };
    };
    expect(result.status).toBe('success');
    expect(result.planned).toBe(5);
    expect(result.objects.filter((o) => o.objectApiName === 'DuplicateRecordSet')).toEqual([
      expect.objectContaining({ planned: 1, deleted: 1, alreadyGone: 0, platformCopies: 1 }),
    ]);

    // The same run removed anew, its lines read.
    rmSync(join(dir, 'seed.removals.json'), { force: true });
    writeFileSync(file, readFileSync(join(dir, 'seed.pristine.json')));
    org = withTheRunsSet();
    vi.mocked(removalOrg).mockReturnValue(org);
    stdout = '';

    await main(argv('--remove', file, '--target', 'TGT'));

    expect(stdout.split('\n').filter((line) => line.includes('DuplicateRecordSet:'))).toEqual([
      "  DuplicateRecordSet: 1 deleted of 1 (1 the target's duplicate rules made of the run's records)",
    ]);
  });

  it('keeps a record changed since the run unless told to include it, and exits 3', async () => {
    org.touch('Contact', C2, new Date().toISOString());
    const exit = stubExit();

    await expect(main(argv('--remove', file, '--target', 'TGT', '--json'))).rejects.toThrow(
      'exit 3',
    );

    expect(exit.code()).toBe(3);
    expect(org.all('Contact').map((r) => r.Id)).toEqual([C2]);
    const outcome = JSON.parse(stdout) as {
      result: { objects: Array<{ objectApiName: string; keptChanged: number }> };
    };
    expect(outcome.result.objects.find((o) => o.objectApiName === 'Contact')?.keptChanged).toBe(1);
  });

  it('stops before its first delete when the user may not delete an object of the run, unless --leave-undeletable', async () => {
    // It deleted the contacts, then had every account refused.
    org.undeletable.add('Account');
    const exit = stubExit();

    await expect(main(argv('--remove', file, '--target', 'TGT'))).rejects.toThrow('exit 1');

    expect(exit.stderr()).toContain(
      'The user SandForge connects as may not delete the records of Account (2 records) in TGT.',
    );
    expect(exit.stderr()).toContain('run again with --leave-undeletable');
    expect(org.deletes).toEqual([]);

    await expect(
      main(argv('--remove', file, '--target', 'TGT', '--leave-undeletable')),
    ).rejects.toThrow('exit 3');
    expect(org.deletes.map((d) => d.objectApiName)).toEqual(['Contact']);
    expect(org.all('Account').map((r) => r.Id)).toEqual([A1, A2]);
  });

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
    expect(exit.stderr()).toContain('sandforge seed deletes records');
    expect(org.deletes).toEqual([]);
    expect(existsSync(join(dir, 'seed.removals.json'))).toBe(false);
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
      const answer = JSON.parse(stdout) as Record<string, unknown>;
      expect(answer).toEqual({
        tool: 'sandforge-seed',
        action: 'remove',
        summary: file,
        target: 'TGT',
        refused: { code, message: expect.stringContaining(words) as string },
        elapsedMs: expect.any(Number) as number,
      });
      expect(org.deletes).toEqual([]);
    },
  );

  it('sweeps before the run’s records go, handing the sweep every record the run created to leave alone', async () => {
    const order: string[] = [];
    vi.mocked(sweepParts).mockImplementation(
      partsAnswering(
        {
          status: 'success',
          objects: [
            {
              objectApiName: 'Task',
              found: 2,
              deleted: 2,
              alreadyGone: 0,
              keptChanged: 0,
              refused: 0,
              reasons: [],
            },
          ],
          unread: [],
          handWork: [],
        },
        (input, options) => {
          order.push(`sweep, ${org.deletes.length} delete(s) before`);
          expect(input.created).toEqual([
            { objectApiName: 'Account', ids: [A1, A2] },
            { objectApiName: 'Contact', ids: [C1, C2] },
          ]);
          expect([A1, A2, C1, C2].every((id) => input.remap.has(id.slice(0, 15)))).toBe(true);
          expect(options.includeChanged).toBe(false);
        },
      ),
    );

    await main(argv('--remove', file, '--target', 'TGT', '--sweep', '--json'));

    expect(order).toEqual(['sweep, 0 delete(s) before']);
    expect(org.all('Contact')).toEqual([]);
    expect(JSON.parse(stdout)).toMatchObject({
      result: { status: 'success', sweep: { status: 'success', objects: [{ deleted: 2 }] } },
    });
  });

  it('exits 3 when the sweep was refused, whatever the removal took', async () => {
    vi.mocked(sweepParts).mockImplementation(
      partsAnswering({
        status: 'refused',
        refusal: 'hand work',
        objects: [],
        unread: [],
        handWork: [],
      }),
    );
    const exit = stubExit();

    await expect(
      main(argv('--remove', file, '--target', 'TGT', '--sweep', '--json')),
    ).rejects.toThrow('exit 3');

    expect(exit.code()).toBe(3);
    expect(org.all('Contact')).toEqual([]);
  });

  it('exits 3 and says partial when --sweep-untied was refused, where it ended 0 and a success', async () => {
    const sweep = refusedUntiedSweep({
      sweepParts: (
        await vi.importActual<typeof import('../src/modules/forge/ForgeRunSweep.js')>(
          '../src/modules/forge/ForgeRunSweep.js',
        )
      ).sweepParts,
      removalOrg: (
        await vi.importActual<typeof import('../src/modules/forge/ForgeRunRemoval.js')>(
          '../src/modules/forge/ForgeRunRemoval.js',
        )
      ).removalOrg,
    });
    vi.mocked(sweepParts).mockImplementation(sweep.parts);
    const exit = stubExit();

    await expect(
      main(argv('--remove', file, '--target', 'TGT', '--sweep', '--sweep-untied', '--json')),
    ).rejects.toThrow('exit 3');

    expect(exit.code()).toBe(3);
    expect(JSON.parse(stdout)).toMatchObject({
      result: {
        status: 'partial',
        sweep: {
          status: 'partial',
          left: [expect.objectContaining({ class: 'untied', refusal: expect.any(String) })],
        },
      },
    });
    expect(sweep.org.ids('Task')).toEqual([REFUSED_UNTIED_LOOSE]);
  });

  it('tells the sweep what ties a record to the run: the other runs of this machine in its window, the mute and the user its summary keeps', async () => {
    const runUser = fakeId('005', 7);
    const muted = {
      state: 'muted',
      silenced: [{ objectApiName: 'Contact', kind: 'flow', name: 'Welcome', permission: 'Bypass' }],
      stillRan: [],
    };
    const run = summary();
    writeFileSync(
      file,
      JSON.stringify({
        ...run,
        result: {
          ...(run.result as Record<string, unknown>),
          runUserId: runUser,
          mutedAutomation: muted,
        },
      }),
    );
    // A Sync run of this machine into the same org, a few seconds into the seed.
    const syncRuns = join(dir, 'journal', 'sync-runs');
    mkdirSync(syncRuns, { recursive: true });
    const synced = fakeId('500', 9);
    const at = (minutesAgo: number): string =>
      new Date(Date.now() - minutesAgo * 60_000).toISOString();
    writeFileSync(
      join(syncRuns, 'sync-beside.ndjson'),
      [
        {
          run: {
            runId: 'sync-beside',
            configId: 'sandforge-sync',
            configName: 'sync',
            sourceOrgId: 'SRC',
            targetOrgId: 'TGT',
            startedAt: at(10.5),
            targetOrganizationId: ORG_ID,
          },
        },
        { object: 'Case', created: [synced], at: at(10.4) },
        { end: { at: at(10.3), status: 'success' } },
      ]
        .map((value) => JSON.stringify(value))
        .join('\n') + '\n',
    );
    const order: string[] = [];
    vi.mocked(sweepParts).mockImplementation((sweptOrg, input, options) => {
      const parts = partsAnswering({ status: 'success', objects: [], unread: [], handWork: [] })(
        sweptOrg,
        input,
        options,
      );
      return {
        ...parts,
        first: vi.fn(async () => {
          order.push(`first, ${org.deletes.length} delete(s) before`);
          return false;
        }),
        afterRemoval: vi.fn(async () => {
          order.push(`after, ${org.all('Contact').length} contact(s) left`);
          return false;
        }),
      };
    });

    await main(argv('--remove', file, '--target', 'TGT', '--sweep', '--sweep-untied', '--json'));

    const [sweptOrg, input, options] = vi.mocked(sweepParts).mock.calls[0];
    expect(input.runUserId).toBe(runUser);
    expect(input.ties).toEqual({
      otherRuns: [{ ids: [synced] }],
      muted: { silenced: muted.silenced, stillRan: [] },
    });
    expect(options.sweepUntied).toBe(true);
    expect(sweptOrg.counts).toEqual(expect.any(Function));
    // The last part once the run's records are gone.
    expect(order).toEqual(['first, 0 delete(s) before', 'after, 0 contact(s) left']);
  });

  it('takes the mute’s lease once the sweep has read and asked, holds it from the sweep’s first delete to its last part, then gives it back', async () => {
    const events: WritePathStep[] = [];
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
    vi.mocked(muteForRun).mockResolvedValue({
      automation,
      muted,
      prepared: {
        plan: { assign: [], silenced: [], stillRuns: [] },
        automation,
        planned: muted,
        acquire: async () => {
          events.push('leaseAcquire');
          said.push('lease');
          return {
            outcome: muted,
            release: async () => {
              events.push('leaseRelease');
              said.push('release');
              return { ...muted, released: true };
            },
          };
        },
      },
    });
    vi.mocked(sweepParts).mockImplementation((sweptOrg, input, options) => ({
      ...partsAnswering({ status: 'success', objects: [], unread: [], handWork: [] })(
        sweptOrg,
        input,
        options,
      ),
      ask: vi.fn(async () => {
        events.push('question');
        said.push('sweep asks');
      }),
      first: vi.fn(async () => {
        events.push('write');
        said.push('sweep before');
        return true;
      }),
      afterRemoval: vi.fn(async () => {
        events.push('write');
        said.push('sweep after');
        return true;
      }),
    }));
    const destroy = org.destroy.bind(org);
    vi.spyOn(org, 'destroy').mockImplementation(async (objectApiName, ids) => {
      events.push('write');
      if (said.at(-1) !== 'the run’s records') said.push('the run’s records');
      return destroy(objectApiName, ids);
    });

    await main(argv('--remove', file, '--target', 'TGT', '--sweep', '--mute-automation', '--json'));

    expect(said).toEqual([
      'sweep asks',
      'lease',
      'sweep before',
      'the run’s records',
      'sweep after',
      'release',
    ]);
    expect(writePathOrderDefects(events)).toEqual([]);
  });

  describe('what a sweep that takes nothing kept', () => {
    /** What such a sweep read: a task made late, one tied to nothing. */
    const KEPT: ForgeSweepListing = {
      window: { from: '2026-10-18T09:00:00Z', to: '2026-10-18T09:16:00Z' },
      looked: ['Contact', 'Task'],
      found: [
        {
          objectApiName: 'Task',
          count: 2,
          names: ['Late call', 'Loose call'],
          classes: { made: 0, madeOver: 0, late: 1, untied: 1 },
        },
      ],
      unread: [],
      handWork: [],
      late: [{ objectApiName: 'Task', count: 1 }],
      untied: { objects: [{ objectApiName: 'Task', count: 1 }] },
    };
    const NOTHING: ForgeSweepResult = {
      status: 'success',
      objects: [],
      unread: [],
      handWork: [],
    };

    /** A sweep that found `listing` and takes nothing, so it asks nothing. */
    const keeping = (listing: ForgeSweepListing | undefined) =>
      vi.mocked(sweepParts).mockImplementation((sweptOrg, input, options) => ({
        ...partsAnswering(NOTHING)(sweptOrg, input, options),
        listing,
      }));

    it('says it, as its question would have', async () => {
      keeping(KEPT);

      await main(argv('--remove', file, '--target', 'TGT', '--sweep'));

      expect(stdout).toContain('and would delete none of them; per object, all it found:');
      expect(stdout).toContain('Task: 2');
      expect(stdout).toContain('kept, made late');
      expect(stdout).toContain('(--sweep-late deletes them)');
      expect(stdout).toContain('(--sweep-untied deletes them)');
    });

    it('gives it under --json, and says it on stderr', async () => {
      keeping(KEPT);
      const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((() => true) as never);

      await main(argv('--remove', file, '--target', 'TGT', '--sweep', '--json'));

      expect(JSON.parse(stdout).result.sweepListing).toEqual(KEPT);
      expect(stderr.mock.calls.join('')).toContain('kept, made late');
    });

    it('says it once of a sweep that asked, and not of one refused, whose result says why', async () => {
      vi.mocked(sweepParts).mockImplementation((sweptOrg, input, options) => ({
        ...partsAnswering(NOTHING)(sweptOrg, input, options),
        listing: KEPT,
        ask: vi.fn(async () => {
          await options.approve?.(KEPT);
        }),
      }));

      await main(argv('--remove', file, '--target', 'TGT', '--sweep'));

      expect(stdout.split('and would delete none of them; per object, all it found:')).toHaveLength(
        2,
      );

      stdout = '';
      vi.mocked(sweepParts).mockReset();
      writeFileSync(file, JSON.stringify(summary()));
      rmSync(join(dir, 'seed.removals.json'), { force: true });
      keeping({ ...KEPT, found: [], refusal: 'The target did not date this run’s writes.' });

      await main(argv('--remove', file, '--target', 'TGT', '--sweep')).catch(() => undefined);

      expect(stdout).not.toContain('a sweep looks in');
    });
  });

  it('takes no lease once a stop came while the sweep read', async () => {
    const acquire = vi.fn();
    const automation = { objectsRead: [], objects: [], unread: [] } as never;
    const muted: MutedAutomation = {
      state: 'muted',
      assigned: ['PS_Bypass'],
      held: [],
      permissions: ['Bypass'],
      silenced: [],
      stillRan: [],
    };
    vi.mocked(muteForRun).mockResolvedValue({
      automation,
      muted,
      prepared: {
        plan: { assign: [], silenced: [], stillRuns: [] },
        automation,
        planned: muted,
        acquire,
      },
    });
    vi.mocked(sweepParts).mockImplementation((sweptOrg, input, options) => ({
      ...partsAnswering({ status: 'cancelled', objects: [], unread: [], handWork: [] })(
        sweptOrg,
        input,
        options,
      ),
      ask: vi.fn(async () => {
        process.emit('SIGINT');
      }),
    }));
    stubExit();

    await main(
      argv('--remove', file, '--target', 'TGT', '--sweep', '--mute-automation', '--json'),
    ).catch(() => undefined);

    expect(acquire).not.toHaveBeenCalled();
    expect(org.deletes).toEqual([]);
  });

  it.each([
    [
      'as it plans the mute',
      'plan',
      {
        code: 'MUTE_NO_RIGHT' as const,
        message: 'The user cannot assign permission sets in TGT. Nothing was assigned.',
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
    'ends a removal whose mute is refused %s under its code, on stderr and with --json on stdout, nothing deleted',
    async (_when, when, refusal) => {
      // A sentence on stderr and an empty stdout: a CI job could not tell why.
      if (when === 'plan') {
        vi.mocked(muteForRun).mockRejectedValue(new MuteRefusedError(refusal));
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
        vi.mocked(muteForRun).mockResolvedValue({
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
        tool: 'sandforge-seed',
        action: 'remove',
        summary: file,
        target: 'TGT',
        refused: refusal,
        elapsedMs: expect.any(Number),
      });
      expect(org.deletes).toEqual([]);
    },
  );

  describe('what the sweep found made for the run', () => {
    const TASK = fakeId('00T', 1);
    const LATER = fakeId('00T', 2);

    /** A sweep that found `made` made for the run. */
    const finding = (...made: string[]) =>
      vi.mocked(sweepParts).mockImplementation((sweptOrg, input, options) => ({
        ...partsAnswering({ status: 'success', objects: [], unread: [], handWork: [] })(
          sweptOrg,
          input,
          options,
        ),
        made: new Set(made),
      }));
    const keptBesideIt = (): unknown =>
      (
        JSON.parse(readFileSync(join(dir, 'seed.removals.json'), 'utf8')) as {
          madeEarlier?: unknown;
        }
      ).madeEarlier;

    it('is kept beside the summary, and the next sweep is told it, its tie gone with the run’s records', async () => {
      finding(TASK);

      await main(argv('--remove', file, '--target', 'TGT', '--sweep', '--json'));

      expect(keptBesideIt()).toEqual([TASK]);
      expect(vi.mocked(sweepParts).mock.calls[0][1].ties.madeEarlier).toBeUndefined();

      stdout = '';
      finding(LATER);

      await main(argv('--remove', file, '--target', 'TGT', '--sweep', '--json'));

      expect(vi.mocked(sweepParts).mock.calls[1][1].ties.madeEarlier).toEqual([TASK]);
      expect(keptBesideIt()).toEqual([TASK, LATER]);
    });

    it('keeps what it found made late beside the summary apart, and the next sweep is told it', async () => {
      vi.mocked(sweepParts).mockImplementation((sweptOrg, input, options) => ({
        ...partsAnswering({ status: 'success', objects: [], unread: [], handWork: [] })(
          sweptOrg,
          input,
          options,
        ),
        late: new Set([LATER]),
      }));

      await main(argv('--remove', file, '--target', 'TGT', '--sweep', '--json'));

      const kept = JSON.parse(readFileSync(join(dir, 'seed.removals.json'), 'utf8')) as Record<
        string,
        unknown
      >;
      expect(kept.lateEarlier).toEqual([LATER]);
      expect(kept).not.toHaveProperty('madeEarlier');

      stdout = '';
      finding(TASK);

      await main(argv('--remove', file, '--target', 'TGT', '--sweep', '--sweep-late', '--json'));

      expect(vi.mocked(sweepParts).mock.calls[1][1].ties.lateEarlier).toEqual([LATER]);
      expect(vi.mocked(sweepParts).mock.calls[1][2]).toMatchObject({ sweepLate: true });
      expect(keptBesideIt()).toEqual([TASK]);
    });

    it('is told to a listing too', async () => {
      finding(TASK);
      await main(argv('--remove', file, '--target', 'TGT', '--sweep', '--json'));
      vi.mocked(listSweep).mockResolvedValue({ looked: [], found: [], unread: [], handWork: [] });

      await main(argv('--remove', file, '--target', 'TGT', '--sweep-list', '--json'));

      expect(vi.mocked(listSweep).mock.calls[0][1].ties.madeEarlier).toEqual([TASK]);
    });

    it('is kept whatever the removal ended on', async () => {
      vi.mocked(sweepParts).mockImplementation((sweptOrg, input, options) => ({
        ...partsAnswering({ status: 'success', objects: [], unread: [], handWork: [] })(
          sweptOrg,
          input,
          options,
        ),
        made: new Set([TASK]),
        afterRemoval: vi.fn(async () => {
          throw new Error('the connection dropped');
        }),
      }));

      await expect(main(argv('--remove', file, '--target', 'TGT', '--sweep'))).rejects.toThrow(
        'the connection dropped',
      );

      expect(keptBesideIt()).toEqual([TASK]);
    });

    it('says it could not be kept, and the removal’s own outcome stands', async () => {
      vi.mocked(sweepParts).mockImplementation((sweptOrg, input, options) => ({
        ...partsAnswering({ status: 'success', objects: [], unread: [], handWork: [] })(
          sweptOrg,
          input,
          options,
        ),
        // Asked once the removal ended: where the file is written is taken by then.
        get made() {
          mkdirSync(`${join(dir, 'seed.removals.json')}.${process.pid}.tmp`);
          return new Set([TASK]);
        },
      }));
      const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((() => true) as never);

      await main(argv('--remove', file, '--target', 'TGT', '--sweep', '--json'));

      expect(stderr.mock.calls.join('')).toContain(
        'What the sweep found made for the run could not be kept',
      );
      expect(JSON.parse(stdout).result.status).toBe('success');
    });

    it('is kept beside the run’s file, which told the sweep the user it wrote as', async () => {
      const journal = join(dir, 'journal');
      const recorder = nodeSeedRunCreations(journal).recorder({
        runId: 'seed-kept',
        targetOrgId: 'TGT',
        startedAt: new Date(Date.now() - 11 * 60_000).toISOString(),
        targetOrganizationId: ORG_ID,
      });
      const runUser = fakeId('005', 7);
      recorder.runUser?.(runUser);
      recorder.note('Contact', [C1]);
      await recorder.end({ status: 'success', objectResults: [] });
      finding(TASK);
      const path = nodeSeedRunCreations(journal).pathOf('seed-kept');

      await main(argv('--remove', path, '--target', 'TGT', '--sweep', '--json'));

      expect(vi.mocked(sweepParts).mock.calls[0][1].runUserId).toBe(runUser);
      const kept = await nodeSeedRunCreations(journal).get('seed-kept');
      expect(kept?.removal?.madeEarlier).toEqual([TASK]);
    });
  });

  it('lists what a sweep would take and deletes nothing, the run’s records included', async () => {
    vi.mocked(listSweep).mockResolvedValue({
      looked: ['Account', 'Contact', 'Task'],
      found: [{ objectApiName: 'Task', count: 2, names: ['Welcome call'] }],
      unread: [],
      handWork: [],
      window: { from: '2026-10-18T09:00:00Z', to: '2026-10-18T09:01:00Z' },
    });

    await main(argv('--remove', file, '--target', 'TGT', '--sweep-list'));

    expect(listSweep).toHaveBeenCalledTimes(1);
    expect(sweepParts).not.toHaveBeenCalled();
    expect(org.deletes).toEqual([]);
    expect(stdout).toContain('Task');
    expect(existsSync(join(dir, 'seed.removals.json'))).toBe(false);
  });

  it('exits 3 when the sweep it lists would be refused, as that sweep does, where it ended 0 as an empty list', async () => {
    const refusal =
      'The target did not date this run’s writes: the window its automation wrote in cannot be ' +
      'told, and the sweep deletes nothing.';
    vi.mocked(listSweep).mockResolvedValue({
      looked: [],
      found: [],
      unread: [],
      handWork: [],
      refusal,
    });
    const exit = stubExit();

    await expect(main(argv('--remove', file, '--target', 'TGT', '--sweep-list'))).rejects.toThrow(
      'exit 3',
    );

    expect(exit.code()).toBe(3);
    expect(stdout).toContain(`sweep refused: ${refusal}`);
    expect(org.deletes).toEqual([]);
  });

  describe('of a run killed during a REST call', () => {
    // As a seed killed during a REST call leaves its file: the call under
    // way, the org's ids of what it took never given, no end. The removal
    // read the Bulk API jobs alone, and said nothing of the call: up to 200
    // records of the run stayed in the org after a removal that ended 0.
    const runId = 'sandforge-seed-killed-rest';
    let runFile: string;
    /**
     * When the call went, eleven minutes ago, on this machine's clock and the
     * org's: when the org dated the account the run created, as the outer
     * set-up adds it.
     */
    let at: string;

    /** Write the run's file: its head, then `lines`, and no end. */
    const cut = (...lines: unknown[]): void => {
      const runs = join(dir, 'journal', 'seed-runs');
      mkdirSync(runs, { recursive: true });
      runFile = join(runs, `${runId}.ndjson`);
      const head = {
        run: {
          runId,
          configId: 'sandforge-seed',
          configName: 'sandforge-seed',
          sourceOrgId: 'TGT',
          targetOrgId: 'TGT',
          targetOrganizationId: ORG_ID,
          startedAt: at,
          answersNameJobs: true,
        },
      };
      writeFileSync(
        runFile,
        [head, ...lines].map((line) => JSON.stringify(line)).join('\n') + '\n',
      );
    };
    /** What the run's file says now, its last line first. */
    const lastLine = (): unknown =>
      JSON.parse(readFileSync(runFile, 'utf8').trim().split('\n').at(-1) ?? '');
    /** When the org can no longer be running the call, to the second, as a line says it. */
    const callEnds = (): string =>
      new Date(Date.parse(at) + 10 * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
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
      at = org.all('Account').find((row) => row.Id === A1)?.CreatedDate as string;
      cut(
        { sending: { object: 'Account', rows: 1, at } },
        { object: 'Account', created: [A1], at },
        { sending: { object: 'Contact', rows: 3, at } },
      );
    });

    it('says the call, whose records are not in its file, and gives it under inFlightCall', async () => {
      const exit = stubExit();

      // The call settled by no sweep, the removal ends 3 (LD2).
      await expect(main(argv('--remove', runFile, '--target', 'TGT', '--json'))).rejects.toThrow(
        'exit 3',
      );

      const line =
        '  the run stopped during a call of 3 Contact row(s): those TGT took are not in its ' +
        "file, and stay; --sweep-list shows what the run's user created in the run's window";
      expect(exit.stderr()).toContain(line);
      expect(JSON.parse(stdout)).toMatchObject({
        action: 'remove',
        inFlightCall: { objectApiName: 'Contact', rows: 3, at },
        result: { status: 'partial' },
      });
      // What the file names goes all the same.
      expect(org.deletes).toEqual([{ objectApiName: 'Account', ids: [A1] }]);

      stdout = '';
      await expect(main(argv('--remove', runFile, '--target', 'TGT'))).rejects.toThrow('exit 3');
      expect(stdout).toContain(line);
    });

    it('never says that a run killed during its first call created nothing', async () => {
      cut({ sending: { object: 'Account', rows: 3, at } });
      const exit = stubExit();

      await expect(main(argv('--remove', runFile, '--target', 'TGT', '--json'))).rejects.toThrow(
        'exit 3',
      );

      expect(exit.stderr()).not.toContain('The run created nothing');
      expect(exit.stderr()).toContain(
        "The run's file names nothing it created: there is nothing of it to delete from the file.",
      );
      expect(exit.stderr()).toContain(
        '  the run stopped during a call of 3 Account row(s): those TGT took are not in its file',
      );
      expect(JSON.parse(stdout)).toMatchObject({
        inFlightCall: { objectApiName: 'Account', rows: 3, at },
        // Nothing in the file to remove, and the call open: partial, as its exit says.
        result: { status: 'partial', planned: 0 },
      });
    });

    it('ends 3 while the run keeps a call no sweep settled, and 0 once its listing settled the call', async () => {
      // Ended 0, a removal that could not say nothing was left of the run
      // read to a script as one that took it back.
      stubExit();

      await expect(main(argv('--remove', runFile, '--target', 'TGT', '--json'))).rejects.toThrow(
        'exit 3',
      );
      // Read in the JSON or in the trail, it is partial, as its exit says.
      expect(JSON.parse(stdout)).toMatchObject({
        inFlightCall: { objectApiName: 'Contact', rows: 3, at },
        result: { status: 'partial' },
      });
      const removals = diskAuditTrail(auditTrailFolderOf(), () => undefined)
        .read()
        .filter((entry) => entry.action === 'cleanup_delete');
      expect(removals).toMatchObject([{ module: 'seed', outcome: 'partial' }]);
      expect(org.deletes).toEqual([{ objectApiName: 'Account', ids: [A1] }]);
      // Nothing of the file left, the call alone keeps it at 3.
      await expect(main(argv('--remove', runFile, '--target', 'TGT'))).rejects.toThrow('exit 3');
      stdout = '';
      await main(argv('--remove', runFile, '--target', 'TGT', '--preview', '--json'));
      expect(JSON.parse(stdout).inFlightCall).toMatchObject({ objectApiName: 'Contact' });
      vi.mocked(listSweep).mockResolvedValue(
        listingOf(Date.parse(at) - 5_000, Date.parse(at) + 61_000),
      );
      stdout = '';
      await main(argv('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json'));
      expect(JSON.parse(stdout).inFlightCall).toMatchObject({ settled: true });

      // Settled, the removal ends 0: it returns, never reaching an exit.
      stdout = '';
      await main(argv('--remove', runFile, '--target', 'TGT', '--json'));
      expect(JSON.parse(stdout)).not.toHaveProperty('inFlightCall');
    });

    it('dates the window of its listing by the call too, which its records end before', async () => {
      vi.mocked(listSweep).mockResolvedValue(listingOf(Date.parse(at) - 5_000, Date.now()));
      stubExit();

      await main(argv('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json'));

      const input = vi.mocked(listSweep).mock.calls[0][1];
      expect(Date.parse(input.writtenBetween?.last ?? '')).toBeGreaterThanOrEqual(
        Date.parse(at) - 1_000,
      );
    });

    it('settles the call once --sweep-list looked through its window: the line and the key come back no more', async () => {
      vi.mocked(listSweep).mockResolvedValue(
        listingOf(Date.parse(at) - 5_000, Date.parse(at) + 61_000),
      );
      const exit = stubExit();

      await main(argv('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json'));

      expect(exit.stderr()).toContain(
        '  the call of 3 Contact row(s) the run stopped during is settled: this listing looked ' +
          "at Contact through the call's window, and found nothing of it there",
      );
      // Said by the command that settles it, which wrote to the run's file.
      expect(JSON.parse(stdout)).toMatchObject({
        action: 'sweep-list',
        inFlightCall: { objectApiName: 'Contact', rows: 3, at, settled: true, by: 'sweep-list' },
      });
      expect(lastLine()).toMatchObject({
        callSettled: { object: 'Contact', at, by: 'sweep-list' },
      });
      expect(org.deletes).toEqual([]);

      stdout = '';
      const saidBefore = exit.stderr().length;
      await main(argv('--remove', runFile, '--target', 'TGT', '--json'));
      expect(exit.stderr().slice(saidBefore)).not.toContain('the run stopped during a call');
      expect(JSON.parse(stdout)).not.toHaveProperty('inFlightCall');
    });

    it('dates the window by the call still once it is settled: the --sweep after the listing looks where the listing looked', async () => {
      // Dated by its records alone once the listing settled the call, the
      // sweep that followed it ended its window before the call went, and
      // never found what the listing had shown.
      vi.mocked(listSweep).mockResolvedValue(
        listingOf(Date.parse(at) - 5_000, Date.parse(at) + 61_000),
      );
      stubExit();
      await main(argv('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json'));
      expect(lastLine()).toMatchObject({ callSettled: { object: 'Contact' } });

      await main(argv('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json'));

      const input = vi.mocked(listSweep).mock.calls[1][1];
      expect(Date.parse(input.writtenBetween?.last ?? '')).toBeGreaterThanOrEqual(
        Date.parse(at) - 1_000,
      );
    });

    it('keeps naming the call when the listing did not look through its window, and says why', async () => {
      vi.mocked(listSweep).mockResolvedValue(
        listingOf(Date.parse(at) - 5_000, Date.parse(at) + 20_000),
      );
      const exit = stubExit();
      const before = readFileSync(runFile, 'utf8');

      await expect(
        main(argv('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json')),
      ).rejects.toThrow('exit 3');

      expect(exit.stderr()).toContain(
        "  the call of 3 Contact row(s) the run stopped during stays named: the sweep's window " +
          'does not reach a minute past the call',
      );
      expect(JSON.parse(stdout)).toMatchObject({
        action: 'sweep-list',
        inFlightCall: { objectApiName: 'Contact', rows: 3, at },
      });
      expect(readFileSync(runFile, 'utf8')).toBe(before);
    });

    it('settles the call once --sweep looked through its window, and says no more of it', async () => {
      const covering = listingOf(Date.parse(at) - 5_000, Date.parse(at) + 61_000);
      vi.mocked(sweepParts).mockImplementation((sweptOrg, input, options) => ({
        ...partsAnswering({ status: 'success', objects: [], unread: [], handWork: [] })(
          sweptOrg,
          input,
          options,
        ),
        listing: covering,
      }));
      const exit = stubExit();

      await main(argv('--remove', runFile, '--target', 'TGT', '--sweep', '--json'));

      expect(exit.stderr()).toContain(
        '  the call of 3 Contact row(s) the run stopped during is settled: this sweep looked',
      );
      expect(JSON.parse(stdout)).toMatchObject({
        inFlightCall: { objectApiName: 'Contact', settled: true, by: 'sweep' },
      });
      expect(lastLine()).toMatchObject({ callSettled: { object: 'Contact', by: 'sweep' } });
      // The sweep was told to look at the call's object.
      expect(vi.mocked(sweepParts).mock.calls[0][1].calledObjects).toEqual(['Contact']);
    });

    it('keeps naming the call a --sweep left records of, and counts what it left', async () => {
      const covering = listingOf(Date.parse(at) - 5_000, Date.parse(at) + 61_000);
      vi.mocked(sweepParts).mockImplementation((sweptOrg, input, options) => ({
        ...partsAnswering({
          status: 'success',
          objects: [],
          unread: [],
          handWork: [{ objectApiName: 'Contact', count: 2 }],
          left: [
            {
              class: 'untied',
              objects: [{ objectApiName: 'Contact', count: 1 }],
              option: '--sweep-untied',
            },
          ],
        })(sweptOrg, input, options),
        listing: covering,
      }));
      const exit = stubExit();
      const before = readFileSync(runFile, 'utf8');

      await expect(
        main(argv('--remove', runFile, '--target', 'TGT', '--sweep', '--json')),
      ).rejects.toThrow('exit 3');

      expect(exit.stderr()).toContain(
        "  the call of 3 Contact row(s) the run stopped during stays named: 3 Contact record(s) the run's " +
          'user created in its window are still in the org — 1 tied to nothing, which ' +
          '--sweep-untied deletes unless hand work is seen; 2 the call or a person made, which no ' +
          `sweep deletes, created from ${covering.window?.from} to ${callEnds()}; ` +
          '--sweep-list lists them: look at them in the org, and delete there only what you know ' +
          `the call wrote; once you have, --accept-unread-call Contact@${at}`,
      );
      expect(JSON.parse(stdout).inFlightCall).toEqual({
        objectApiName: 'Contact',
        rows: 3,
        at,
        unchecked: 'handWork',
      });
      expect(readFileSync(runFile, 'utf8')).toBe(before);
    });

    it('keeps naming a call whose listing found its records as hand work, which no sweep takes', async () => {
      // A seed cut during its call of accounts: 150 accounts tied to nothing
      // are hand work to a sweep, never swept. Settled by the listing that
      // found them, the run left every list of what the run left.
      cut(
        { sending: { object: 'Account', rows: 200, at } },
        { object: 'Account', created: [A1], at },
        { sending: { object: 'Account', rows: 150, at } },
      );
      const covering = listingOf(Date.parse(at) - 5_000, Date.parse(at) + 61_000);
      vi.mocked(listSweep).mockResolvedValue({
        ...covering,
        handWork: [{ objectApiName: 'Account', count: 150 }],
      });
      const exit = stubExit();
      const before = readFileSync(runFile, 'utf8');

      await expect(
        main(argv('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json')),
      ).rejects.toThrow('exit 3');

      expect(exit.stderr()).toContain(
        '  the call of 150 Account row(s) the run stopped during stays named: 150 Account record(s) the ' +
          "run's user created in its window are still in the org — 150 the call or a person made, " +
          `which no sweep deletes, created from ${covering.window?.from} to ` +
          `${callEnds()}; --sweep-list lists them`,
      );
      expect(JSON.parse(stdout).inFlightCall).toEqual({
        objectApiName: 'Account',
        rows: 150,
        at,
        unchecked: 'handWork',
      });
      expect(readFileSync(runFile, 'utf8')).toBe(before);
    });

    it('keeps naming the call when the org dated the run’s records apart from where its clock stands now', async () => {
      // The machine's clock moved since the run — a sleep, another machine —:
      // the call is set elsewhere in the window than where the org dated what
      // it wrote.
      const fiveMinutesLater = new Date(Date.parse(at) + 5 * 60_000).toISOString();
      cut(
        { sending: { object: 'Account', rows: 1, at: fiveMinutesLater } },
        { object: 'Account', created: [A1], at: fiveMinutesLater },
        { sending: { object: 'Contact', rows: 3, at: fiveMinutesLater } },
      );
      vi.mocked(listSweep).mockResolvedValue(
        listingOf(Date.parse(at) - 5_000, Date.parse(fiveMinutesLater) + 61_000),
      );
      const exit = stubExit();
      const before = readFileSync(runFile, 'utf8');

      await expect(
        main(argv('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json')),
      ).rejects.toThrow('exit 3');

      expect(exit.stderr()).toContain(
        "  the call of 3 Contact row(s) the run stopped during stays named: the org's clock stands ",
      );
      expect(exit.stderr()).toContain('from where it stood as the run wrote');
      expect(JSON.parse(stdout).inFlightCall).not.toHaveProperty('settled');
      expect(readFileSync(runFile, 'utf8')).toBe(before);
    });

    describe('whose REST call broke once out', () => {
      // A call that broke once out was named by its `sending` line alone: the
      // next call's line took its place, and the run's end hid it. The
      // removal named no call and ended 0, the org holding up to its rows.
      /** Two seconds after the call went: when it broke, and the next call went. */
      const later = (): string => new Date(Date.parse(at) + 2_000).toISOString();

      it('names a call that broke, past the call after it and the run’s end: 3, and 0 once a listing settled it', async () => {
        cut(
          { sending: { object: 'Account', rows: 1, at } },
          { object: 'Account', created: [A1], at },
          { sending: { object: 'Contact', rows: 3, at } },
          { broken: { object: 'Contact', rows: 3, at, brokeAt: later() } },
          { sending: { object: 'Contact', rows: 1, at: later() } },
          { object: 'Contact', created: [C1], at: later() },
          { end: { at: later(), status: 'partial' } },
        );
        const exit = stubExit();

        await expect(main(argv('--remove', runFile, '--target', 'TGT', '--json'))).rejects.toThrow(
          'exit 3',
        );

        expect(exit.stderr()).toContain(
          '  a call of 3 Contact row(s) broke once it was out, its answer never back: those TGT ' +
            'took are not in its file, and stay',
        );
        expect(JSON.parse(stdout)).toMatchObject({
          inFlightCall: { objectApiName: 'Contact', rows: 3, at, broke: true },
          result: { status: 'partial' },
        });
        // What the file names goes all the same.
        expect(org.deletes.flatMap((deleted) => deleted.ids).sort()).toEqual([A1, C1].sort());

        vi.mocked(listSweep).mockResolvedValue(
          listingOf(Date.parse(at) - 5_000, Date.parse(later()) + 61_000),
        );
        stdout = '';
        await main(argv('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json'));
        expect(exit.stderr()).toContain(
          '  the call of 3 Contact row(s) that broke once it was out is settled',
        );
        expect(lastLine()).toMatchObject({ callSettled: { object: 'Contact', at } });

        // Settled, the removal ends 0: it returns, never reaching an exit.
        stdout = '';
        await main(argv('--remove', runFile, '--target', 'TGT', '--json'));
        expect(JSON.parse(stdout)).not.toHaveProperty('inFlightCall');
      });

      it('names a call that broke last, the run ended after it: 3', async () => {
        cut(
          { sending: { object: 'Account', rows: 1, at } },
          { object: 'Account', created: [A1], at },
          { sending: { object: 'Contact', rows: 3, at } },
          { broken: { object: 'Contact', rows: 3, at, brokeAt: later() } },
          { end: { at: later(), status: 'partial' } },
        );
        stubExit();

        await expect(main(argv('--remove', runFile, '--target', 'TGT', '--json'))).rejects.toThrow(
          'exit 3',
        );

        expect(JSON.parse(stdout)).toMatchObject({
          inFlightCall: { objectApiName: 'Contact', rows: 3, at, broke: true },
          result: { status: 'partial' },
        });

        // Its listing looks to when the call broke, which the records end before.
        vi.mocked(listSweep).mockResolvedValue(listingOf(Date.parse(at) - 5_000, Date.now()));
        stdout = '';
        await main(argv('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json'));
        const input = vi.mocked(listSweep).mock.calls[0][1];
        expect(Date.parse(input.writtenBetween?.last ?? '')).toBeGreaterThanOrEqual(
          Date.parse(later()) - 1_000,
        );
      });

      it('names, from the summary that names its file, a call that broke: 3, and 0 once a listing from it settled the call', async () => {
        // The summary names no call: a removal from it ended 0, success,
        // nothing said, where the same removal from the run's file ended 3.
        cut(
          { sending: { object: 'Account', rows: 2, at } },
          { object: 'Account', created: [A1, A2], at },
          { sending: { object: 'Contact', rows: 3, at } },
          { broken: { object: 'Contact', rows: 3, at, brokeAt: later() } },
          { sending: { object: 'Contact', rows: 2, at: later() } },
          { object: 'Contact', created: [C1, C2], at: later() },
          { end: { at: later(), status: 'partial' } },
        );
        const printed = summary({ runFile }) as { result: Record<string, unknown> };
        printed.result.operationId = runId;
        printed.result.status = 'partial';
        writeFileSync(file, JSON.stringify(printed));
        const exit = stubExit();

        await expect(main(argv('--remove', file, '--target', 'TGT', '--json'))).rejects.toThrow(
          'exit 3',
        );

        expect(exit.stderr()).toContain('  a call of 3 Contact row(s) broke once it was out');
        expect(JSON.parse(stdout)).toMatchObject({
          inFlightCall: { objectApiName: 'Contact', rows: 3, at, broke: true },
          result: { status: 'partial' },
        });

        vi.mocked(listSweep).mockResolvedValue(
          listingOf(Date.parse(at) - 5_000, Date.parse(later()) + 61_000),
        );
        stdout = '';
        await main(argv('--remove', file, '--target', 'TGT', '--sweep-list', '--json'));
        // Settled in the run's file, which the summary names.
        expect(lastLine()).toMatchObject({ callSettled: { object: 'Contact', at } });

        stdout = '';
        await main(argv('--remove', file, '--target', 'TGT', '--json'));
        expect(JSON.parse(stdout)).not.toHaveProperty('inFlightCall');
      });

      it('settles at the word alone a call that broke of a run nothing of which is left in the org, its listing settling nothing', async () => {
        // Dated by this machine's clock alone, the window settled a call
        // whose records were in the org. The person settles it, by its name.
        cut(
          { sending: { object: 'Account', rows: 1, at } },
          { object: 'Account', created: [A1], at },
          { sending: { object: 'Contact', rows: 3, at } },
          { broken: { object: 'Contact', rows: 3, at, brokeAt: later() } },
          { end: { at: later(), status: 'partial' } },
        );
        const exit = stubExit();
        // Removed, then purged from the recycle bin: nothing of the run is left.
        await expect(main(argv('--remove', runFile, '--target', 'TGT', '--json'))).rejects.toThrow(
          'exit 3',
        );
        org.purge(A1);
        stdout = '';
        // Refused, as a sweep is with no record of the run to date its window by.
        vi.mocked(listSweep).mockResolvedValue({
          ...listingOf(Date.parse(at) - 5_000, Date.parse(later()) + 61_000),
          refusal: "The target did not date this run's writes",
        });
        const word = `Contact@${at}`;

        await main(argv('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json')).catch(
          () => undefined,
        );
        expect(exit.stderr()).toContain(
          `stays named: nothing the run created is left in the org or its recycle bin to date the ` +
            `call's window, which cannot be checked: --accept-unread-call ${word}`,
        );
        expect(JSON.parse(stdout).inFlightCall).toMatchObject({ unchecked: 'runGone' });

        stdout = '';
        await main(
          argv('--remove', runFile, '--target', 'TGT', '--accept-unread-call', word, '--json'),
        ).catch(() => undefined);

        expect(lastLine()).toMatchObject({
          callSettled: { object: 'Contact', at, by: 'accepted' },
        });
        expect(JSON.parse(stdout).inFlightCall).toMatchObject({
          settled: true,
          by: 'accepted',
          unchecked: 'runGone',
        });
        // Settled, the call is named no more by the line of an open call.
        expect(exit.stderr().split('is settled as you accepted').at(-1)).not.toContain(
          'broke once it was out, its answer never back',
        );
      });

      it('never says, of a seed killed during its first call settled at the word, that it created nothing', async () => {
        // Settled at the word, its call named no more, the seed read as one
        // that created nothing at its removal and its preview.
        cut({ sending: { object: 'Contact', rows: 3, at } });
        const exit = stubExit();
        await main(
          argv(
            '--remove',
            runFile,
            '--target',
            'TGT',
            '--accept-unread-call',
            `Contact@${at}`,
            '--json',
          ),
        ).catch(() => undefined);
        expect(lastLine()).toMatchObject({
          callSettled: { object: 'Contact', at, by: 'accepted' },
        });

        for (const extra of [[], ['--preview']]) {
          const before = exit.stderr().length;
          stdout = '';
          await main(argv('--remove', runFile, '--target', 'TGT', ...extra)).catch(() => undefined);
          const said = exit.stderr().slice(before) + stdout;
          expect(said, extra.join(' ')).not.toContain('The run created nothing');
          expect(said, extra.join(' ')).toContain('names nothing it created');
          expect(said, extra.join(' ')).toContain('a call of Contact, sent ');
        }
      });

      it('settles every call that broke with one listing, and ends 0 after it', async () => {
        // Settled one a removal, a run with two broken calls ended its first
        // removal on 0, the second named nowhere in what it said.
        const second = new Date(Date.parse(at) + 1_000).toISOString();
        cut(
          { sending: { object: 'Account', rows: 1, at } },
          { object: 'Account', created: [A1], at },
          { sending: { object: 'Contact', rows: 3, at } },
          { broken: { object: 'Contact', rows: 3, at, brokeAt: second } },
          { sending: { object: 'Contact', rows: 2, at: second } },
          { broken: { object: 'Contact', rows: 2, at: second, brokeAt: later() } },
          { end: { at: later(), status: 'partial' } },
        );
        vi.mocked(listSweep).mockResolvedValue(
          listingOf(Date.parse(at) - 5_000, Date.parse(later()) + 61_000),
        );
        const exit = stubExit();

        await main(argv('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json'));

        expect(exit.stderr()).toContain(
          '  the call of 3 Contact row(s) that broke once it was out is settled',
        );
        expect(exit.stderr()).toContain(
          '  the call of 2 Contact row(s) that broke once it was out is settled',
        );
        stdout = '';
        await main(argv('--remove', runFile, '--target', 'TGT', '--json'));
        expect(JSON.parse(stdout)).not.toHaveProperty('inFlightCall');
      });
    });

    it('says a job left open ten minutes ago is open and never closed, from when the next removal ends it, and names it under jobsUnanswered', async () => {
      // Run for real: a seed of 250 tasks killed 12 ms after its job opened.
      // The job stayed Open and wrote nothing; the removal said it was "still
      // running", and its JSON said success with no key for it.
      const opened = new Date(Date.now() - 10 * 60_000);
      const JOB = fakeId('750', 2);
      cut(
        { sending: { object: 'Task', rows: 250, at: opened.toISOString() } },
        { sending: { object: 'Task', rows: 250, at: opened.toISOString(), job: JOB } },
      );
      const abort = vi.fn(async () => undefined);
      vi.mocked(makeConn).mockReturnValue({
        query: vi.fn(async (soql: string) =>
          soql.startsWith('SELECT Id, IsSandbox')
            ? { records: [{ Id: ORG_ID, IsSandbox: false }] }
            : { records: [{ OrganizationType: edition }] },
        ),
        // As the org answers a job its sender never closed: Open, dated
        // when it was opened, no result to read.
        bulk2: {
          job: () => ({
            check: async () => ({
              id: JOB,
              state: 'Open',
              createdDate: opened.toISOString().replace('Z', '+0000'),
            }),
            abort,
            getSuccessfulResults: async () => {
              throw new Error('INVALIDJOBSTATE: the job is not complete');
            },
          }),
        },
      } as unknown as Connection);
      const exit = stubExit();

      // A job not read back keeps the removal at 3 (LD2).
      await expect(main(argv('--remove', runFile, '--target', 'TGT', '--json'))).rejects.toThrow(
        'exit 3',
      );

      const until = new Date(opened.getTime() + 3_600_000).toISOString();
      expect(exit.stderr()).toContain(
        `  Bulk API job ${JOB} (Task): open, never closed: it writes nothing unless it is ` +
          `closed; from ${until.slice(11, 16)} UTC the next --remove ends it`,
      );
      expect(exit.stderr()).not.toContain('still running');
      // Named as audit --left names it, its rows and when it went, with its state.
      expect(JSON.parse(stdout).jobsUnanswered).toEqual([
        {
          job: JOB,
          objectApiName: 'Task',
          rows: 250,
          at: opened.toISOString(),
          state: 'open',
          openUntil: until,
        },
      ]);
      expect(abort).not.toHaveBeenCalled();
      // Its listing names it too, and ends as its sweep would.
      vi.mocked(listSweep).mockResolvedValue(listingOf(opened.getTime() - 5_000, Date.now()));
      stdout = '';
      await expect(
        main(argv('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json')),
      ).rejects.toThrow('exit 3');
      expect(JSON.parse(stdout)).toMatchObject({
        action: 'sweep-list',
        jobsUnanswered: [{ job: JOB, objectApiName: 'Task', state: 'open', openUntil: until }],
      });
      expect(abort).not.toHaveBeenCalled();

      // Past its hour of grace, the next removal ends it, as the line says.
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(Date.parse(until) + 60_000);
        stdout = '';
        const saidBefore = exit.stderr().length;
        await main(argv('--remove', runFile, '--target', 'TGT', '--json'));
        expect(abort).toHaveBeenCalledTimes(1);
        expect(exit.stderr().slice(saidBefore)).toContain(
          `  Bulk API job ${JOB} (Task): never closed, it wrote nothing`,
        );
        expect(JSON.parse(stdout)).not.toHaveProperty('jobsUnanswered');
        expect(lastLine()).toMatchObject({ object: 'Task', created: [], job: JOB, readBack: true });
      } finally {
        vi.useRealTimers();
      }
    });

    describe('a job the org can no longer be asked about', () => {
      // A job the org no longer holds — purged past its seven days — is read
      // "unread" for good: it held the removal at 3 with no way out, its line
      // saying only that what it created stays.
      const JOB = fakeId('750', 3);
      let asked: number;

      beforeEach(() => {
        cut(
          { sending: { object: 'Account', rows: 1, at } },
          { object: 'Account', created: [A1], at },
          { sending: { object: 'Task', rows: 250, at } },
          { sending: { object: 'Task', rows: 250, at, job: JOB } },
        );
        asked = 0;
        vi.mocked(makeConn).mockReturnValue({
          query: vi.fn(async (soql: string) =>
            soql.startsWith('SELECT Id, IsSandbox')
              ? { records: [{ Id: ORG_ID, IsSandbox: false }] }
              : { records: [{ OrganizationType: edition }] },
          ),
          bulk2: {
            job: () => ({
              check: async () => {
                asked++;
                throw new Error('NOT_FOUND: The requested resource does not exist');
              },
              abort: async () => undefined,
              getSuccessfulResults: async () => [],
            }),
          },
        } as unknown as Connection);
      });

      /** The job's line, as the removal says it. */
      const unreadLine = (): string =>
        "--sweep-list shows what the run's user created on Task in the run's window, from its " +
        'first write to a minute after its last: it cannot see a record the job dated later, nor ' +
        'one created since a removal of the run began. Once you are sure nothing of it is left, ' +
        `--accept-unread-job ${JOB} settles it: it is priced to have ended since `;

      it('is never settled by a listing or a sweep that found nothing of it: the removal stays at 3, the job named', async () => {
        // A sweep's window is the run's writes: a job writes when it is
        // processed, and what it wrote after a first removal began is in no
        // class of a sweep. Settled from either, 250 records stayed with no file.
        const exit = stubExit();
        const covering = listingOf(Date.parse(at) - 5_000, Date.now() + 61_000);
        vi.mocked(listSweep).mockResolvedValue(covering);
        vi.mocked(sweepParts).mockImplementation((sweptOrg, input, options) => ({
          ...partsAnswering({ status: 'success', objects: [], unread: [], handWork: [] })(
            sweptOrg,
            input,
            options,
          ),
          listing: covering,
        }));
        const before = readFileSync(runFile, 'utf8');

        await expect(
          main(argv('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json')),
        ).rejects.toThrow('exit 3');
        expect(exit.stderr()).toContain(unreadLine());
        expect(JSON.parse(stdout).jobsUnanswered).toMatchObject([{ job: JOB, state: 'unread' }]);
        // The ids to give --accept-unread-job, under the key every removal names them by.
        expect(JSON.parse(stdout).unreadJobs).toEqual([JOB]);
        expect(vi.mocked(listSweep).mock.calls[0][1].calledObjects).toEqual(['Task']);
        expect(readFileSync(runFile, 'utf8')).toBe(before);

        stdout = '';
        await expect(
          main(argv('--remove', runFile, '--target', 'TGT', '--sweep', '--json')),
        ).rejects.toThrow('exit 3');
        expect(JSON.parse(stdout)).toMatchObject({
          jobsUnanswered: [{ job: JOB, state: 'unread' }],
          unreadJobs: [JOB],
          result: { status: 'partial' },
        });
        expect(JSON.parse(stdout)).not.toHaveProperty('jobsSettled');
        expect(lastLine()).toMatchObject({ sending: { job: JOB } });
      });

      it('is settled at the person’s word, --accept-unread-job, and the removal ends 0', async () => {
        const exit = stubExit();
        await expect(main(argv('--remove', runFile, '--target', 'TGT', '--json'))).rejects.toThrow(
          'exit 3',
        );

        stdout = '';
        await main(
          argv('--remove', runFile, '--target', 'TGT', '--accept-unread-job', JOB, '--json'),
        );

        expect(exit.stderr()).toContain(
          `  Bulk API job ${JOB} of 250 Task row(s), not read back, is settled as you accepted ` +
            '(--accept-unread-job): what it may have written stays in the org, in no file, and ' +
            'no removal names it again',
        );
        expect(JSON.parse(stdout)).toMatchObject({
          jobsSettled: [{ job: JOB, objectApiName: 'Task', rows: 250, at, by: 'accepted' }],
          result: { status: 'success' },
        });
        expect(JSON.parse(stdout)).not.toHaveProperty('jobsUnanswered');
        expect(lastLine()).toMatchObject({
          object: 'Task',
          created: [],
          job: JOB,
          readBack: true,
          settledBy: 'accepted',
        });
        // Named no more: the next removal reads no job back.
        const askedBefore = asked;
        stdout = '';
        await main(argv('--remove', runFile, '--target', 'TGT', '--json'));
        expect(asked).toBe(askedBefore);
        expect(JSON.parse(stdout)).not.toHaveProperty('jobsUnanswered');
      });

      it('says, after a job it was the only write of is accepted, that the file names nothing the run created, and the job', async () => {
        // Accepted, the job said nothing more: the next removal and its
        // preview said "The run created nothing" of a run that sent 250 rows.
        cut(
          { sending: { object: 'Task', rows: 250, at } },
          { sending: { object: 'Task', rows: 250, at, job: JOB } },
        );
        const exit = stubExit();
        await main(
          argv('--remove', runFile, '--target', 'TGT', '--accept-unread-job', JOB, '--json'),
        );
        const accepted =
          `  Bulk API job ${JOB} (Task), sent ${at.slice(0, 16).replace('T', ' ')} UTC, was ` +
          'settled as you accepted on ';

        const saidBefore = exit.stderr().length;
        stdout = '';
        await main(argv('--remove', runFile, '--target', 'TGT', '--json'));
        const removal = exit.stderr().slice(saidBefore);
        stdout = '';
        await main(argv('--remove', runFile, '--target', 'TGT', '--preview', '--json'));

        expect(removal).not.toContain('The run created nothing');
        expect(removal).toContain(
          "The run's file names nothing it created: there is nothing of it to delete from the file.",
        );
        expect(removal).toContain(accepted);
        expect(removal).toContain('what it may have written is in TGT, in no file');
        const notes = (JSON.parse(stdout) as { notes: string[] }).notes;
        expect(notes.join('\n')).not.toContain('The run created nothing');
        expect(notes).toContain(
          "The run's file names nothing it created: there is nothing of it to delete from the file.",
        );
        expect(notes.join('\n')).toContain(accepted.trim());
      });

      it('names the job it settled in the JSON of a removal refused after it', async () => {
        automationRead.mockResolvedValueOnce({
          objectsRead: ['Account'],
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
          requests: 1,
        });
        stubExit();

        await expect(
          main(argv('--remove', runFile, '--target', 'TGT', '--accept-unread-job', JOB, '--json')),
        ).rejects.toThrow('exit 1');

        expect(JSON.parse(stdout)).toMatchObject({
          refused: { code: 'AUTOMATION_NOT_ACCEPTED' },
          jobsSettled: [{ job: JOB, by: 'accepted' }],
        });
        expect(lastLine()).toMatchObject({ job: JOB, settledBy: 'accepted' });
        expect(org.deletes).toEqual([]);
      });

      it('refuses a job accepted before the time it is priced to end, deleting nothing', async () => {
        const sent = new Date().toISOString();
        cut(
          { sending: { object: 'Account', rows: 1, at } },
          { object: 'Account', created: [A1], at },
          { sending: { object: 'Task', rows: 250, at: sent } },
          { sending: { object: 'Task', rows: 250, at: sent, job: JOB } },
        );
        const exit = stubExit();
        const before = readFileSync(runFile, 'utf8');

        await expect(
          main(argv('--remove', runFile, '--target', 'TGT', '--accept-unread-job', JOB, '--json')),
        ).rejects.toThrow('exit 1');

        expect(exit.stderr()).toContain(
          `refused (UNREAD_JOB_NOT_ENDED): --accept-unread-job ${JOB}: the job is priced to end by `,
        );
        expect(exit.stderr()).toContain("on the org's clock, and it is ");
        expect(exit.stderr()).toContain('give it from then. Nothing was deleted.');
        expect(JSON.parse(stdout)).toMatchObject({ refused: { code: 'UNREAD_JOB_NOT_ENDED' } });
        expect(org.deletes).toEqual([]);
        expect(readFileSync(runFile, 'utf8')).toBe(before);
      });

      it('refuses, before any org, a job the run’s file names nowhere, or a removal from a summary', async () => {
        vi.mocked(makeConn).mockClear();
        const exit = stubExit();
        const other = fakeId('750', 4);

        await expect(
          main(argv('--remove', runFile, '--target', 'TGT', '--accept-unread-job', other)),
        ).rejects.toThrow('exit 2');
        await expect(
          main(argv('--remove', file, '--target', 'TGT', '--accept-unread-job', JOB)),
        ).rejects.toThrow('exit 2');

        expect(exit.stderr()).toContain(
          `--accept-unread-job ${other}: the run's file names no Bulk API job of that id that no ` +
            `line of it answers (it names ${JOB}).`,
        );
        expect(exit.stderr()).toContain(
          "a removal from its summary reads none. Give the run's file",
        );
        expect(makeConn).not.toHaveBeenCalled();
      });
    });

    it('dates the window of a run cut during its first job, read back days later, by the run’s own writes', async () => {
      // A seed killed as it sent its first Bulk API job, removed two days
      // later: the job never closed, its answer was dated when it was read
      // back, and the window ran two days, over every record its user made.
      const twoDaysAgo = new Date(Date.now() - 48 * 3_600_000).toISOString();
      const JOB = fakeId('750', 1);
      cut({ sending: { object: 'Contact', rows: 5000, at: twoDaysAgo, job: JOB } });
      vi.mocked(makeConn).mockReturnValue({
        query: vi.fn(async (soql: string) =>
          soql.startsWith('SELECT Id, IsSandbox')
            ? { records: [{ Id: ORG_ID, IsSandbox: false }] }
            : { records: [{ OrganizationType: edition }] },
        ),
        bulk2: {
          job: () => ({
            check: async () => ({ state: 'Open', createdDate: twoDaysAgo }),
            abort: async () => undefined,
            getSuccessfulResults: async () => [],
          }),
        },
      } as unknown as Connection);
      vi.mocked(listSweep).mockResolvedValue(listingOf(Date.parse(twoDaysAgo), Date.now()));
      stubExit();

      await main(argv('--remove', runFile, '--target', 'TGT', '--sweep-list', '--json'));

      const input = vi.mocked(listSweep).mock.calls[0][1];
      expect(sweepWindowOf(input.writtenBetween)?.to).toBeDefined();
      expect(Date.parse(sweepWindowOf(input.writtenBetween)?.to ?? '')).toBeLessThanOrEqual(
        Date.parse(twoDaysAgo) + 62_000,
      );
    });
  });

  it('refuses a run another process is still writing under its code, its preview too, deleting nothing', async () => {
    // Refused so, it said a sentence with no code on stderr and left stdout
    // empty, its preview as well.
    const runs = join(dir, 'journal', 'seed-runs');
    mkdirSync(runs, { recursive: true });
    const runFile = join(runs, 'sandforge-seed-writing.ndjson');
    const now = new Date().toISOString();
    writeFileSync(
      runFile,
      [
        {
          run: {
            runId: 'sandforge-seed-writing',
            configId: 'sandforge-seed',
            configName: 'sandforge-seed',
            sourceOrgId: 'TGT',
            targetOrgId: 'TGT',
            targetOrganizationId: ORG_ID,
            startedAt: now,
            writer: { pid: process.ppid, hostStartedAt: now },
          },
        },
        { object: 'Account', created: [A1], at: now },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n') + '\n',
    );
    vi.mocked(makeConn).mockClear();
    const exit = stubExit();

    await expect(main(argv('--remove', runFile, '--target', 'TGT', '--json'))).rejects.toThrow(
      'exit 1',
    );

    expect(exit.stderr()).toContain(
      `refused (RUN_WRITING): The run is still writing, in process ${process.ppid}: run the ` +
        'removal once it has ended. Nothing was deleted.',
    );
    expect(JSON.parse(stdout)).toMatchObject({
      tool: 'sandforge-seed',
      action: 'remove',
      refused: { code: 'RUN_WRITING' },
    });

    stdout = '';
    await expect(
      main(argv('--remove', runFile, '--target', 'TGT', '--preview', '--json')),
    ).rejects.toThrow('exit 1');
    expect(JSON.parse(stdout)).toMatchObject({
      tool: 'sandforge-seed',
      action: 'remove-preview',
      refused: { code: 'RUN_WRITING' },
    });
    expect(org.deletes).toEqual([]);
    expect(makeConn).not.toHaveBeenCalled();
  });

  it('refuses a run id whose file the bound on the runs’ files dropped, naming what it left and the cleanup line that lists it, exit 2', async () => {
    // Its file gone, the id was read as a summary that could not be opened:
    // "--remove <id> cannot be read: ENOENT", and nothing of what it left.
    const read = readRunSummary(JSON.stringify(summary()));
    if (!('summary' in read)) throw new Error(read.refusal);
    const kept = runOfSummary(read.summary);
    await nodeSeedRunsDropped(join(dir, 'journal')).note(
      { ...kept, runId: 'sandforge-seed-big', startedAt: '2026-11-02T10:00:00.000Z' },
      '2026-11-18T09:00:00.000Z',
    );
    // The connection's double keeps its calls from test to test (the
    // beforeEach gives it an answer, never a clean slate): only the calls of
    // this run are counted.
    vi.mocked(makeConn).mockClear();
    const exit = stubExit();

    await expect(main(argv('--remove', 'sandforge-seed-big', '--target', 'TGT'))).rejects.toThrow(
      'exit 2',
    );

    expect(exit.stderr()).toContain(
      'refused (NOT_KEPT): Nothing this run created is kept: it was dropped on ' +
        '2026-11-18T09:00:00.000Z to keep the runs kept on this machine within their bound, 4 ' +
        'of its records still in its org (Contact, Account). pnpm exec tsx ' +
        'packages/extension/cli/sandforge-cleanup.ts --target TGT --since 2026-11-02 --objects ' +
        'Contact,Account --max 2 --dry-run lists, deleting nothing, every record you created ' +
        'there since the day the run started, its records among them; the same line without ' +
        '--dry-run deletes what it counted. Or rewind the org to a checkpoint taken before it ' +
        '(sandforge checkpoint rewind), or empty its objects (sandforge empty), which deletes ' +
        'all their records.',
    );
    expect(exit.stderr()).not.toContain('cannot be read');
    expect(makeConn).not.toHaveBeenCalled();
  });

  it('refuses an org that is not the one the run wrote to', async () => {
    writeFileSync(file, JSON.stringify(summary({ targetOrgId: '00D000000000002AAA' })));
    const exit = stubExit();

    await expect(main(argv('--remove', file, '--target', 'OTHER'))).rejects.toThrow('exit 1');

    expect(exit.stderr()).toContain('is not the org the run wrote to');
    expect(org.deletes).toEqual([]);
  });

  describe('what the target runs as the removal deletes', () => {
    /** What the target reads as running: an Apex trigger before an account is deleted, and one after a contact is. */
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
          triggers: [{ name: 'ContactNotify', events: ['afterDelete'] }],
        },
      ],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 3,
    });

    it('says what fires as it deletes, before anything is deleted, and deletes nothing without --accept-automation', async () => {
      // The command read the target's automation for the sweep alone, and
      // deleted without a word of what the deletes fire.
      automationRead.mockResolvedValueOnce(firing());
      const exit = stubExit();

      await expect(main(argv('--remove', file, '--target', 'TGT'))).rejects.toThrow('exit 1');

      expect(automationRead).toHaveBeenLastCalledWith('TGT', ['Contact', 'Account']);
      expect(stdout).toContain(
        'removal automation: what TGT runs as the removal deletes the records\n  Account: before ' +
          'delete: Apex trigger AccountCleanup\n  Contact: after delete: Apex trigger ' +
          'ContactNotify\n',
      );
      expect(exit.stderr()).toContain(
        'TGT runs automation on the records this removal deletes: Account: Apex trigger ' +
          'AccountCleanup (before delete); Contact: Apex trigger ContactNotify (after delete). ' +
          'Nothing was written or deleted. Add --accept-automation to delete all the same, or ' +
          'turn that automation off in TGT first.',
      );
      expect(org.deletes).toEqual([]);
      expect(existsSync(join(dir, 'seed.removals.json'))).toBe(false);
    });

    it('reads what fires on the duplicate record sets it takes with the records of a run whose summary keeps the user it wrote as', async () => {
      // Read on the run's objects alone, a trigger on the sets the removal
      // deletes with the records went unsaid and unasked.
      const kept = summary();
      writeFileSync(
        file,
        JSON.stringify({
          ...kept,
          result: { ...(kept.result as Record<string, unknown>), runUserId: MEMORY_ORG_USER },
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

      expect(automationRead).toHaveBeenLastCalledWith('TGT', [
        'Contact',
        'Account',
        'DuplicateRecordSet',
      ]);
      expect(stdout).toContain('  DuplicateRecordSet: before delete: Apex trigger SetAudit\n');
      expect(exit.stderr()).toContain('DuplicateRecordSet: Apex trigger SetAudit (before delete)');
      expect(org.deletes).toEqual([]);
    });

    describe('of a run whose summary names no user, a duplicate rule of the target having made a set of its records', () => {
      const SET = fakeId('0GK', 1);

      beforeEach(() => {
        org = new MemoryRemovalOrg({
          Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: false }],
          Contact: [
            { childSObject: 'DuplicateRecordItem', field: 'RecordId', cascadeDelete: true },
          ],
        });
        const at = new Date(Date.now() - 10 * 60_000).toISOString();
        org.add('Account', { Id: A1 }, at);
        org.add('Account', { Id: A2 }, at);
        org.add('Contact', { Id: C1, AccountId: A1 }, at);
        org.add('Contact', { Id: C2, AccountId: A2 }, at);
        org.add('DuplicateRecordSet', { Id: SET }, at);
        org.add(
          'DuplicateRecordItem',
          { Id: fakeId('0GL', 1), RecordId: C1, DuplicateRecordSetId: SET },
          at,
        );
        vi.mocked(removalOrg).mockReturnValue(org);
      });

      it('reads what fires on the set its deletes leave empty, and deletes nothing when something does, without --accept-automation', async () => {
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

        expect(automationRead).toHaveBeenLastCalledWith('TGT', [
          'Contact',
          'Account',
          'DuplicateRecordSet',
        ]);
        expect(stdout).toContain('  DuplicateRecordSet: before delete: Apex trigger SetAudit\n');
        expect(exit.stderr()).toContain(
          'DuplicateRecordSet: Apex trigger SetAudit (before delete)',
        );
        expect(org.deletes).toEqual([]);
        expect(org.all('DuplicateRecordSet').map((row) => row.Id)).toEqual([SET]);
      });

      it('takes the set its deletes left empty while the mute’s lease is held, then gives it back', async () => {
        // Taken once the lease was given back, the set fired what the mute
        // was asked to keep quiet.
        const said: string[] = [];
        const events: WritePathStep[] = [];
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
              events.push('leaseAcquire');
              said.push('lease');
              return {
                outcome: muted,
                release: async () => {
                  events.push('leaseRelease');
                  said.push('release');
                  return { ...muted, released: true };
                },
              };
            },
          },
        });
        const destroy = org.destroy.bind(org);
        vi.spyOn(org, 'destroy').mockImplementation(async (objectApiName, ids) => {
          events.push('write');
          said.push(objectApiName);
          return destroy(objectApiName, ids);
        });

        await main(argv('--remove', file, '--target', 'TGT', '--mute-automation', '--json'));

        expect(said).toEqual(['lease', 'Contact', 'Account', 'DuplicateRecordSet', 'release']);
        expect(writePathOrderDefects(events)).toEqual([]);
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
      expect(JSON.parse(stdout)).toMatchObject({ result: { status: 'success', planned: 4 } });
    });

    it('names what fires as it sets an activated order back to Draft before its delete', async () => {
      const O1 = fakeId('801', 1);
      writeFileSync(
        file,
        JSON.stringify(
          summary({
            result: {
              ...(summary().result as Record<string, unknown>),
              objectResults: [
                {
                  objectApiName: 'Order',
                  recordsCreated: 1,
                  recordsFailed: 0,
                  createdIds: [O1],
                  errors: [],
                },
              ],
              totalRecordsCreated: 1,
            },
          }),
        ),
      );
      automationRead.mockResolvedValueOnce({
        ...firing(),
        objectsRead: ['Order'],
        objects: [
          {
            objectApiName: 'Order',
            flows: [],
            triggers: [{ name: 'OrderAudit', events: ['beforeUpdate'] }],
          },
        ],
      });
      const exit = stubExit();

      await expect(main(argv('--remove', file, '--target', 'TGT'))).rejects.toThrow('exit 1');

      expect(stdout).toContain(
        '  Order: set back to Draft before its delete: Apex trigger OrderAudit',
      );
      expect(exit.stderr()).toContain(
        'TGT runs automation as this removal sets activated records back to Draft, the only ' +
          'way the platform deletes them: Order: Apex trigger OrderAudit.',
      );
      expect(org.deletes).toEqual([]);
    });

    it('says nothing fires, and asks for nothing, when nothing does', async () => {
      await main(argv('--remove', file, '--target', 'TGT'));

      expect(stdout).toContain(
        '  nothing fires on Contact and Account, the objects it deletes records of',
      );
      expect(org.all('Account')).toEqual([]);
    });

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
});

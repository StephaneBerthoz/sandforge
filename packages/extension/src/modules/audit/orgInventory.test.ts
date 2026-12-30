import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuditLogEntry, ForgeExecutionResult } from '@sandforge/shared';

import { A_THIRD_PID, ANOTHER_PID } from '../../test/otherProcesses.js';
import { writtenBy1951 } from '../../test/writtenBy.js';
import { organizationKey } from '../checkpoint/OrgCheckpointStore.js';
import { REMOVAL_PLANS_FILE } from '../forge/ForgeRemovalPlanStore.js';
import { nodeRunJournal, type ForgeRunResumeHead } from '../forge/ForgeRunJournal.js';
import { lockForgeRun } from '../forge/ForgeRunLock.js';
import { SasPathGuard, findRepoRoot } from '../frozendataset/SasPathGuard.js';
import { SasReferenceIdMappingStore } from '../frozendataset/SasReferenceIdMappingStore.js';
import { indexLoad, sasMarkOf } from '../frozendataset/otherSasLoads.js';
import {
  inProductionOrg,
  leavesSome,
  linesRefusedInProduction,
  publicInventoryOf,
  readOrgInventory,
  type HeldInventory,
  type InventoryOrg,
  type InventoryPlaces,
} from './orgInventory.js';
import {
  cloneKilledDuringCall,
  cloneRan,
  envSeeded,
  fakeId,
  frozenLoad,
  killedLoadJournal,
  muteJournal,
  takenBackLoad,
  removedFromJournal,
  replayed,
  runFile,
  savedConfigFolder,
  usersRun,
  RUN_USER,
} from './orgInventory.fixtures.js';

/*
 * What SandForge left in an org, read from every store of this machine and
 * joined by org: fixtures written as each module writes its store, in a
 * journal folder and an editor's storage of the test's own.
 */

/** The org the inventory is asked of, as it answers now. */
const ORG = '00D000000000001AAA';
/** What the same sandbox answered as before its refresh. */
const FORMER = '00D000000000009AAA';
/** Another org of the machine. */
const OTHER = '00D000000000002AAA';

const NOW = Date.parse('2026-12-04T12:00:00.000Z');

let dir: string;
let journal: string;
let storage: string;
let sas: string;
let leases: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-inventory-'));
  journal = join(dir, 'journal');
  storage = join(dir, 'storage');
  sas = join(dir, 'sas');
  leases = join(dir, 'mute-leases');
  for (const folder of [journal, storage, sas, leases]) mkdirSync(folder, { recursive: true });
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const org = (over: Partial<InventoryOrg> = {}): InventoryOrg => ({
  panelIds: [ORG],
  organizationId: ORG,
  formerOrganizationIds: [],
  names: ['TGT'],
  lineAlias: 'TGT',
  ...over,
});

const places = (over: Partial<InventoryPlaces> = {}): InventoryPlaces => ({
  journalRoot: journal,
  sasDirs: [sas],
  muteLeasesDir: leases,
  trail: [],
  now: () => NOW,
  // No process of the fixtures runs, unless a test says so.
  checks: { isAlive: () => false, bootedAt: () => 0, now: () => NOW },
  guard: new SasPathGuard(findRepoRoot(process.cwd())),
  ...over,
});

const read = (
  over: Partial<InventoryPlaces> = {},
  of: InventoryOrg = org(),
): Promise<HeldInventory> => readOrgInventory(of, places(over));

describe('readOrgInventory: Seed and Sync runs', () => {
  it('lists a seed of the command line with what it left per object and the removal that takes it back', async () => {
    const file = runFile(
      journal,
      'seed-runs',
      'seed-1',
      { targetOrgId: ORG, targetAlias: 'TGT', targetOrganizationId: ORG },
      [
        ['Account', [fakeId('001', 1)]],
        ['Contact', [fakeId('003', 1), fakeId('003', 2)]],
      ],
    );

    const { rows } = await read();

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: 'seed',
      module: 'seed',
      surface: 'cli',
      runId: 'seed-1',
      state: 'ended',
      startedAt: '2026-12-01T10:00:00.000Z',
      endedAt: '2026-12-01T10:05:00.000Z',
      takeBack: {
        command: { tool: 'seed', words: ['--remove', file, '--target', 'TGT', '--preview'] },
      },
    });
    // Children first, as a removal takes them.
    expect(rows[0]?.objects).toEqual([
      { objectApiName: 'Contact', left: 2 },
      { objectApiName: 'Account', left: 1 },
    ]);
  });

  it('finds a run filed under the alias by a command line of before, and one filed under the Organization Id', async () => {
    runFile(journal, 'seed-runs', 'by-alias', { targetOrgId: 'TGT' }, [
      ['Contact', [fakeId('003', 1)]],
    ]);
    runFile(
      journal,
      'sync-runs',
      'by-id',
      { targetOrgId: ORG, targetAlias: 'other-alias', targetOrganizationId: ORG },
      [['Case', [fakeId('500', 1)]]],
    );

    const { rows } = await read();

    expect(rows.map((row) => row.runId).sort()).toEqual(['by-alias', 'by-id']);
  });

  it('leaves out a run a removal took back whole, and the runs of another org, its alias the same', async () => {
    runFile(
      journal,
      'seed-runs',
      'settled',
      { targetOrgId: ORG, targetOrganizationId: ORG },
      [['Contact', [fakeId('003', 1)]]],
      {
        removal: {
          undo: {
            removedAt: '2026-12-02T10:00:00.000Z',
            deleted: 1,
            alreadyGone: 0,
            kept: 0,
            refused: 0,
          },
        },
      },
    );
    runFile(
      journal,
      'seed-runs',
      'elsewhere',
      { targetOrgId: OTHER, targetAlias: 'TGT', targetOrganizationId: OTHER },
      [['Contact', [fakeId('003', 2)]]],
    );

    expect((await read()).rows).toEqual([]);
  });

  it('counts what a removal left of a run, and of a Sync run what it wrote over and deleted that no removal gave back', async () => {
    runFile(
      journal,
      'sync-runs',
      'sync-1',
      { targetOrgId: ORG, targetOrganizationId: ORG },
      [['Contact', [fakeId('003', 1), fakeId('003', 2)]]],
      {
        lines: [
          {
            overwriting: {
              object: 'Account',
              backup: 'bk-1',
              ids: [fakeId('001', 1)],
              at: '2026-12-01T10:01:00.000Z',
            },
          },
          {
            deleted: {
              object: 'Case',
              ids: [fakeId('500', 1), fakeId('500', 2)],
              at: '2026-12-01T10:02:00.000Z',
            },
          },
        ],
        removal: { removalLeft: [fakeId('003', 2)] },
      },
    );

    const [row] = (await read()).rows;

    expect(row).toMatchObject({
      kind: 'sync',
      objects: [{ objectApiName: 'Contact', left: 1 }],
      restoreLeft: 1,
      undeleteLeft: 2,
    });
  });

  it('gives a Sync run of a saved configuration the --store its file names, and none to a run of the line', async () => {
    // Run for real, the line of a run made with --store had none: run as it
    // was, its removal left the links of the records it deleted in the store.
    const store = join(dir, 'kept elsewhere');
    savedConfigFolder(store, ['cfg-accounts']);
    const saved = runFile(
      journal,
      'sync-runs',
      'saved',
      {
        targetOrgId: ORG,
        targetAlias: 'TGT',
        targetOrganizationId: ORG,
        configId: 'cfg-accounts',
        configStore: store,
      },
      [['Account', [fakeId('001', 1)]]],
    );
    const line = runFile(
      journal,
      'sync-runs',
      'line',
      { targetOrgId: ORG, targetAlias: 'TGT', targetOrganizationId: ORG },
      [['Account', [fakeId('001', 2)]]],
    );

    const { rows } = await read();

    expect(rows.find((row) => row.runId === 'saved')?.takeBack).toEqual({
      command: {
        tool: 'sync',
        words: ['--remove', saved, '--target', 'TGT', '--store', store, '--preview'],
      },
    });
    expect(rows.find((row) => row.runId === 'line')?.takeBack).toEqual({
      command: { tool: 'sync', words: ['--remove', line, '--target', 'TGT', '--preview'] },
    });
  });

  it('gives no --store for a folder that no longer holds the configuration of the run, whose removal refused it', async () => {
    // Moved or deleted since, the folder given on the line refused the
    // removal, exit 2, the run's records in the org: without it, the line
    // takes the run back, as of a file that names no folder.
    const cases: Array<[string, () => void]> = [
      ['gone', () => undefined],
      ['another', () => savedConfigFolder(join(dir, 'another'), ['cfg-other'])],
      [
        'unread',
        () => {
          mkdirSync(join(dir, 'unread'), { recursive: true });
          writeFileSync(join(dir, 'unread', 'configStore.json'), '{ not json');
        },
      ],
    ];
    for (const [name, make] of cases) {
      make();
      runFile(
        journal,
        'sync-runs',
        name,
        {
          targetOrgId: ORG,
          targetAlias: 'TGT',
          targetOrganizationId: ORG,
          configId: 'cfg-accounts',
          configStore: join(dir, name),
        },
        [['Account', [fakeId('001', 1)]]],
      );
    }

    const { rows, unread } = await read();

    expect(rows.map((row) => row.runId).sort()).toEqual(['another', 'gone', 'unread']);
    for (const row of rows) expect(row.takeBack.command?.words).not.toContain('--store');
    // The configuration may be kept elsewhere now: the line is told to be
    // without it. One deleted from a folder that reads has nothing to be told.
    expect(rows.filter((row) => row.configurationUntold).map((row) => row.runId)).toEqual(
      expect.arrayContaining(['gone', 'unread']),
    );
    expect(rows.find((row) => row.runId === 'another')).not.toHaveProperty('configurationUntold');
    // The one there and not read is said: its line lost its --store in silence.
    expect(unread).toEqual([
      { store: 'sync-configurations', folder: join(dir, 'unread'), reason: 'does not parse' },
    ]);
  });

  it('says a run of a saved configuration whose file names no folder leaves it untold, and nothing of the others', async () => {
    // A run made before 1.91.0: its line had no --store, and the removal alone
    // said, once it had run, that the configuration was not told.
    const store = join(dir, 'kept elsewhere');
    savedConfigFolder(store, ['cfg-accounts']);
    const head = { targetOrgId: ORG, targetAlias: 'TGT', targetOrganizationId: ORG };
    const created: Array<[string, string[]]> = [['Account', [fakeId('001', 1)]]];
    runFile(journal, 'sync-runs', 'before', { ...head, configId: 'cfg-accounts' }, created);
    runFile(
      journal,
      'sync-runs',
      'named',
      { ...head, configId: 'cfg-accounts', configStore: store },
      created,
    );
    runFile(journal, 'sync-runs', 'line', head, created);
    runFile(journal, 'seed-runs', 'seed', head, created);
    runFile(storage, 'sync-runs', 'panel', { ...head, configId: 'cfg-accounts' }, created);

    const { rows } = await read({ panelStorage: storage });

    expect(rows).toHaveLength(5);
    expect(rows.filter((row) => row.configurationUntold).map((row) => row.runId)).toEqual([
      'before',
    ]);
  });

  it('reads the saved configurations of a folder once, however many runs name it', async () => {
    const store = join(dir, 'kept elsewhere');
    mkdirSync(store, { recursive: true });
    writeFileSync(join(store, 'configStore.json'), '[]');
    for (const name of ['one', 'two', 'three']) {
      runFile(
        journal,
        'sync-runs',
        name,
        {
          targetOrgId: ORG,
          targetOrganizationId: ORG,
          configId: 'cfg-accounts',
          configStore: store,
        },
        [['Account', [fakeId('001', 1)]]],
      );
    }

    const { rows, unread } = await read();

    expect(rows).toHaveLength(3);
    // Each reading of it says it does not read: one reading, said once.
    expect(unread).toHaveLength(1);
  });

  it('reads no saved configurations for a Sync run that leaves nothing, or whose removal is not offered', async () => {
    // Taken back whole, a run named a folder that no longer read: it was said
    // unread, and the inventory of an org with nothing left in it exited 3.
    const head = {
      targetOrgId: ORG,
      targetAlias: 'TGT',
      targetOrganizationId: ORG,
      configId: 'cfg-accounts',
    };
    for (const name of ['taken-back', 'running']) {
      mkdirSync(join(dir, name), { recursive: true });
      writeFileSync(join(dir, name, 'configStore.json'), '{ not json');
    }
    runFile(
      journal,
      'sync-runs',
      'taken-back',
      { ...head, configStore: join(dir, 'taken-back') },
      [['Account', [fakeId('001', 1)]]],
      { removal: { removalLeft: [] } },
    );
    runFile(
      journal,
      'sync-runs',
      'running',
      {
        ...head,
        configStore: join(dir, 'running'),
        writer: { pid: ANOTHER_PID, hostStartedAt: '2026-12-04T11:00:00.000Z' },
      },
      [['Account', [fakeId('001', 2)]]],
      {
        ended: false,
        lines: [{ object: 'Account', created: [fakeId('001', 3)], at: '2026-12-04T11:59:00.000Z' }],
      },
    );

    const { rows, unread } = await read({
      checks: { isAlive: (pid) => pid === ANOTHER_PID, bootedAt: () => 0, now: () => NOW },
    });

    expect(rows.map((row) => [row.runId, row.state])).toEqual([['running', 'running']]);
    expect(unread).toEqual([]);
  });

  it('says a session of Real-Time as such', async () => {
    runFile(
      journal,
      'sync-runs',
      'rt-1',
      { targetOrgId: ORG, targetOrganizationId: ORG, realtime: true },
      [['Contact', [fakeId('003', 1)]]],
    );

    expect((await read()).rows[0]?.kind).toBe('realtime');
  });

  it('never offers the removal of a run a process at work is writing, and says one a closed window left unfinished', async () => {
    const writer = { pid: ANOTHER_PID, hostStartedAt: '2026-12-04T11:00:00.000Z' };
    runFile(
      journal,
      'seed-runs',
      'running',
      { targetOrgId: ORG, targetOrganizationId: ORG, writer },
      [['Contact', [fakeId('003', 1)]]],
      {
        ended: false,
        lines: [{ object: 'Contact', created: [fakeId('003', 2)], at: '2026-12-04T11:59:00.000Z' }],
      },
    );
    runFile(
      journal,
      'seed-runs',
      'stopped',
      { targetOrgId: ORG, targetOrganizationId: ORG },
      [['Contact', [fakeId('003', 3)]]],
      {
        ended: false,
      },
    );

    const { rows } = await read({
      checks: { isAlive: (pid) => pid === ANOTHER_PID, bootedAt: () => 0, now: () => NOW },
    });

    expect(rows.find((row) => row.runId === 'running')).toMatchObject({
      state: 'running',
      takeBack: { none: 'running' },
    });
    expect(rows.find((row) => row.runId === 'stopped')).toMatchObject({
      state: 'unfinished',
      takeBack: { command: { tool: 'seed' } },
    });
    expect(leavesSome({ state: 'running' })).toBe(false);
    expect(leavesSome({ state: 'unfinished' })).toBe(true);
  });

  it('lists the panel’s runs by the registry’s id of the org, each taken back from its page', async () => {
    runFile(storage, 'seed-runs', 'panel-seed', { targetOrgId: ORG }, [
      ['Account', [fakeId('001', 1)]],
    ]);
    runFile(storage, 'sync-runs', 'panel-sync', { targetOrgId: 'another-registry-id' }, [
      ['Account', [fakeId('001', 2)]],
    ]);

    const { rows, panelRead } = await read({ panelStorage: storage });

    expect(panelRead).toBe(true);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      runId: 'panel-seed',
      surface: 'panel',
      takeBack: { page: 'seed' },
    });
  });

  it('says where a run of the command line was started, from the entry its run recorded', async () => {
    runFile(journal, 'seed-runs', 'from-mcp', { targetOrgId: ORG, targetOrganizationId: ORG }, [
      ['Account', [fakeId('001', 1)]],
    ]);
    const entry = {
      id: 'e',
      action: 'seed_execute',
      module: 'seed',
      operationId: 'from-mcp',
      surface: 'mcp',
      timestamp: '2026-12-01T10:05:00.000Z',
      details: {},
    } as AuditLogEntry;

    expect((await read({ trail: [entry] })).rows[0]?.surface).toBe('mcp');
  });
});

describe('readOrgInventory: a refreshed sandbox', () => {
  it('lists what the command line filed under the Organization Id of before the refresh as gone with it, never left', async () => {
    runFile(journal, 'seed-runs', 'before', { targetOrgId: FORMER, targetOrganizationId: FORMER }, [
      ['Account', [fakeId('001', 1)]],
    ]);
    runFile(journal, 'seed-runs', 'after', { targetOrgId: ORG, targetOrganizationId: ORG }, [
      ['Account', [fakeId('001', 2)]],
    ]);

    const { rows } = await read({}, org({ panelIds: [FORMER], formerOrganizationIds: [FORMER] }));

    expect(rows.find((row) => row.runId === 'before')).toMatchObject({
      state: 'beforeRefresh',
      takeBack: { none: 'beforeRefresh' },
    });
    expect(rows.find((row) => row.runId === 'after')?.state).toBe('ended');
    expect(leavesSome({ state: 'beforeRefresh' })).toBe(false);
  });

  /** The Id the sandbox was registered with, which names it in the panel after its refresh too. */
  const REGISTERED = '00D000000000007AAA';
  /** The sandbox as the panel knows it, refreshed twice since, the last time seen at `refreshedAt`. */
  const refreshed = (refreshedAt?: string): InventoryOrg =>
    org({
      panelIds: [REGISTERED],
      formerOrganizationIds: [REGISTERED, FORMER],
      ...(refreshedAt !== undefined ? { refreshedAt } : {}),
    });
  /** The fixtures' runs last wrote on 1 December at 10:00, their clones on the 2nd at 09:05. */
  const REFRESHED_SINCE = '2026-12-03T08:00:00.000Z';
  const REFRESHED_BEFORE = '2026-11-20T08:00:00.000Z';
  const statesOf = ({ rows }: HeldInventory): Record<string, string> =>
    Object.fromEntries(rows.map(({ runId, state }) => [runId, state]));

  it.each(['seed-runs', 'sync-runs', 'autopilot-runs'] as const)(
    'tells the panel’s runs of %s apart by the Id their target answered with, and by when they wrote where that is the registered one',
    async (folder) => {
      const created: Array<[string, string[]]> = [['Account', [fakeId('001', 1)]]];
      const of = { targetOrgId: REGISTERED };
      runFile(storage, folder, 'now', { ...of, targetOrganizationId: ORG }, created);
      runFile(storage, folder, 'between', { ...of, targetOrganizationId: FORMER }, created);
      runFile(storage, folder, 'first', { ...of, targetOrganizationId: REGISTERED }, created);
      // A file of before 1.96.0, which names the registered Id alone.
      runFile(storage, folder, 'untold', of, created);

      // Made while the sandbox still answered with the Id it was registered
      // with, the ordinary case, a run went with the first refresh.
      const since = await read({ panelStorage: storage }, refreshed(REFRESHED_SINCE));
      expect(statesOf(since)).toEqual({
        now: 'ended',
        between: 'beforeRefresh',
        first: 'beforeRefresh',
        untold: 'beforeRefresh',
      });
      expect(since.rows.find(({ runId }) => runId === 'first')?.takeBack).toEqual({
        none: 'beforeRefresh',
      });

      // Before 1.96.0 a pipeline's run kept the registered Id after the refresh too.
      expect(
        statesOf(await read({ panelStorage: storage }, refreshed(REFRESHED_BEFORE))),
      ).toMatchObject({ first: 'ended', untold: 'ended' });

      // Of a refresh no one dated, the Id a file keeps is all there is to go by.
      expect(statesOf(await read({ panelStorage: storage }, refreshed()))).toMatchObject({
        now: 'ended',
        first: 'beforeRefresh',
        untold: 'ended',
      });
    },
  );

  it('dates a run by its last write, not by when it began or was stopped', async () => {
    const of = { targetOrgId: REGISTERED };
    const created: Array<[string, string[]]> = [['Account', [fakeId('001', 1)]]];
    // A session the refresh cut off, stopped in the panel once the refresh had been seen.
    runFile(storage, 'sync-runs', 'cut off', { ...of, realtime: true }, created);
    // A run whose own connection showed the refresh, and which wrote after it.
    runFile(storage, 'sync-runs', 'showed it', of, [], {
      lines: [{ object: 'Account', created: [fakeId('001', 2)], at: '2026-12-01T10:04:00.000Z' }],
    });

    const seen = refreshed('2026-12-01T10:02:00.000Z');
    expect(statesOf(await read({ panelStorage: storage }, seen))).toEqual({
      'cut off': 'beforeRefresh',
      'showed it': 'ended',
    });
  });

  it('tells the panel’s clones apart by the Id their journal keeps, and by when they wrote', async () => {
    const setUp = (targetSalesforceOrgId: string): ForgeRunResumeHead => ({
      sourceOrgId: OTHER,
      fingerprint: 'a'.repeat(64),
      targetSalesforceOrgId,
    });
    const clone = async (id: string, wroteTo?: string, ended = true): Promise<void> => {
      const setup = wroteTo !== undefined ? setUp(wroteTo) : undefined;
      await cloneRan(storage, id, REGISTERED, [['Account', fakeId('001', 1)]], ended, setup);
    };
    const inHistory = (forgeId: string, over: object = {}): object => ({
      forgeId,
      targetOrgId: REGISTERED,
      timestamp: '2026-12-02T09:05:00.000Z',
      duration: 60_000,
      status: 'success',
      remapInJournal: true,
      journalId: forgeId,
      idRemapByObject: [{ objectApiName: 'Account', created: 1, linked: 0 }],
      ...over,
    });
    for (const [id, wroteTo] of [
      ['now', ORG],
      ['between', FORMER],
      ['first', REGISTERED],
      ['plan of the first', REGISTERED],
    ] as const) {
      await clone(id, wroteTo);
    }
    await clone('closed first', REGISTERED, false);
    await clone('closed now', ORG, false);
    const history = [
      inHistory('now'),
      inHistory('between'),
      inHistory('first'),
      // One kept in the history alone, with no journal to say its org.
      inHistory('no journal', {
        journalId: undefined,
        remapInJournal: undefined,
        idRemapTable: { [fakeId('001', 901)]: fakeId('001', 3) },
        idRemapCreated: [{ objectApiName: 'Account', sourceIds: [fakeId('001', 901)] }],
        idRemapExisting: [],
      }),
    ] as unknown as ForgeExecutionResult[];
    writeFileSync(
      join(storage, 'forge-removal-plans.json'),
      JSON.stringify({
        version: 1,
        plans: [
          {
            forgeId: 'plan of the first',
            targetOrgId: REGISTERED,
            timestamp: '2026-12-02T09:05:00.000Z',
            duration: 1,
            status: 'success',
            objects: [],
            linked: 0,
            inJournal: {
              journalId: 'plan of the first',
              part: 0,
              left: [{ objectApiName: 'Account', count: 1 }],
            },
          },
        ],
      }),
    );
    const listed = { panelStorage: storage, panelForgeHistory: history };

    const since = await read(listed, refreshed(REFRESHED_SINCE));
    expect(statesOf(since)).toEqual({
      now: 'ended',
      between: 'beforeRefresh',
      first: 'beforeRefresh',
      'no journal': 'beforeRefresh',
      'plan of the first': 'beforeRefresh',
      'closed first': 'beforeRefresh',
      'closed now': 'unfinished',
    });
    for (const { state, takeBack } of since.rows) {
      expect(takeBack).toEqual(
        state === 'beforeRefresh' ? { none: 'beforeRefresh' } : { page: 'forge' },
      );
    }

    // Begun since the refresh, by a version that kept the registered Id.
    expect(statesOf(await read(listed, refreshed(REFRESHED_BEFORE)))).toEqual({
      now: 'ended',
      between: 'beforeRefresh',
      first: 'ended',
      'no journal': 'ended',
      'plan of the first': 'ended',
      'closed first': 'unfinished',
      'closed now': 'unfinished',
    });
  });

  it('names no Autopilot copy of before the refresh among those no store keeps', async () => {
    const entry = autopilotEntry({ orgId: REGISTERED, orgAlias: 'TGT' });

    const since = await read({ trail: [entry] }, refreshed('2026-12-04T08:00:00.000Z'));
    const before = await read({ trail: [entry] }, refreshed(REFRESHED_BEFORE));

    expect(since.notTracked).toEqual([]);
    expect(before.notTracked).toHaveLength(1);
  });

  it('tells the Frozen loads of a sas by the org its files say they were into, whatever id names them', async () => {
    const made = { 'ref-1': fakeId('001', 1) };
    // Loaded from the page into a sandbox refreshed since it was registered:
    // its file is named by the registered Id, which the command line has not.
    frozenLoad(sas, FORMER, made, {}, ORG);
    const cli = await read({}, org({ panelIds: [] }));
    expect(cli.rows).toMatchObject([{ kind: 'frozen', state: 'ended' }]);

    // Loaded before that refresh, it went with it.
    frozenLoad(sas, FORMER, made, {}, FORMER);
    const panel = await read({}, org({ panelIds: [FORMER], formerOrganizationIds: [FORMER] }));
    expect(panel.rows).toMatchObject([{ kind: 'frozen', state: 'beforeRefresh' }]);
  });

  it('offers the page for a load of the command line into a refreshed sandbox, whose file the page finds', async () => {
    frozenLoad(sas, ORG, { 'ref-1': fakeId('001', 1) }, {}, ORG);

    const { rows } = await read({}, org({ panelIds: [FORMER], formerOrganizationIds: [FORMER] }));

    expect(rows).toMatchObject([{ kind: 'frozen', state: 'ended', takeBack: { page: 'frozen' } }]);
  });
});

describe('readOrgInventory: clones', () => {
  it('lists a clone of the command line from its journal, less what a removal of the journal took', async () => {
    const path = await cloneRan(journal, 'sandforge-clone-1', ORG, [
      ['Account', fakeId('001', 1)],
      ['Contact', fakeId('003', 1)],
    ]);
    await removedFromJournal(journal, path, [fakeId('001', 1)]);

    const { rows } = await read();

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: 'forge',
      surface: 'cli',
      runId: 'sandforge-clone-1',
      state: 'ended',
      objects: [{ objectApiName: 'Account', left: 1 }],
      takeBack: {
        command: { tool: 'clone', words: ['--remove', path, '--target', 'TGT', '--preview'] },
      },
    });
  });

  it('gives a clone whose last removal kept records changed since the run the line that removal asks for, with --include-changed', async () => {
    // Live, the removal ended PARTIAL, "Account: 1 kept, changed since the
    // run", and --left printed the same --preview line as before it.
    const path = await cloneRan(journal, 'sandforge-clone-1', ORG, [
      ['Account', fakeId('001', 1)],
      ['Contact', fakeId('003', 1)],
    ]);
    await removedFromJournal(journal, path, [fakeId('001', 1)], {
      status: 'partial',
      keptChanged: 1,
    });

    const { rows } = await read();

    expect(rows[0]).toMatchObject({
      lastRemoval: { status: 'partial', kept: 1 },
      takeBack: {
        command: {
          tool: 'clone',
          words: ['--remove', path, '--target', 'TGT', '--preview', '--include-changed'],
        },
      },
    });
  });

  it('leaves out a clone whose journal’s removal took every record, and the clones of another org', async () => {
    const path = await cloneRan(journal, 'removed', ORG, [['Account', fakeId('001', 1)]]);
    await removedFromJournal(journal, path, []);
    await cloneRan(journal, 'elsewhere', OTHER, [['Account', fakeId('001', 2)]]);

    expect((await read()).rows).toEqual([]);
  });

  it('says a clone at work runs now, and offers no line to take it back', async () => {
    const path = await cloneRan(journal, 'clone-now', ORG, [['Account', fakeId('001', 1)]], false);
    const held = lockForgeRun(path, {
      journalId: 'clone-now',
      ranFrom: 'commandLine',
      target: 'TGT',
    });
    if (!('lock' in held)) throw new Error('the journal is held');

    const [row] = (await read()).rows;
    held.lock.release();
    const [once] = (await read()).rows;

    expect(row).toMatchObject({ state: 'running', takeBack: { none: 'running' } });
    expect(once).toMatchObject({
      state: 'unfinished',
      takeBack: {
        command: { tool: 'clone', words: ['--remove', path, '--target', 'TGT', '--preview'] },
      },
    });
  });

  it('says a clone under removal as before, its records going', async () => {
    const path = await cloneRan(journal, 'clone-going', ORG, [['Account', fakeId('001', 1)]]);
    const held = lockForgeRun(path, {
      journalId: 'clone-going',
      ranFrom: 'commandLine',
      removes: true,
    });
    if (!('lock' in held)) throw new Error('the journal is held');

    const [row] = (await read()).rows;
    held.lock.release();

    expect(row?.state).toBe('ended');
  });

  it('says a clone of the panel at work runs now: one begun, and one taken up again', async () => {
    const begun = await cloneRan(
      storage,
      'forge-begun',
      ORG,
      [['Account', fakeId('001', 1)]],
      false,
    );
    const resumed = await cloneRan(storage, 'forge-resumed', ORG, [['Account', fakeId('001', 2)]]);
    const history = [
      {
        forgeId: 'forge-earlier',
        journalId: 'forge-resumed',
        targetOrgId: ORG,
        timestamp: '2026-12-02T10:00:00.000Z',
        duration: 60_000,
        status: 'partial',
        remapInJournal: true,
        idRemapByObject: [{ objectApiName: 'Account', created: 1, linked: 0 }],
      },
    ] as unknown as ForgeExecutionResult[];
    const locks = [
      lockForgeRun(begun, { journalId: 'forge-begun', ranFrom: 'editor' }),
      lockForgeRun(resumed, { journalId: 'forge-resumed', ranFrom: 'editor', resumes: true }),
    ];

    const { rows } = await read({ panelStorage: storage, panelForgeHistory: history });
    for (const held of locks) if ('lock' in held) held.lock.release();

    expect(rows.map((row) => [row.runId, row.state, row.takeBack])).toEqual([
      ['forge-earlier', 'running', { none: 'running' }],
      ['forge-begun', 'running', { none: 'running' }],
    ]);
  });

  it('counts the panel’s clones as its history and its plans keep them, a run whose ids are in a journal gone left out', async () => {
    const history = [
      {
        forgeId: 'forge-1',
        targetOrgId: ORG,
        timestamp: '2026-12-02T10:00:00.000Z',
        duration: 60_000,
        status: 'success',
        idRemapTable: { [fakeId('001', 901)]: fakeId('001', 1) },
        idRemapExisting: [],
        idRemapCreated: [{ objectApiName: 'Account', sourceIds: [fakeId('001', 901)] }],
        writtenBetween: { first: '2026-12-02T09:59:10.000Z', last: '2026-12-02T09:59:50.000Z' },
      },
      {
        forgeId: 'forge-gone',
        targetOrgId: ORG,
        timestamp: '2026-12-02T11:00:00.000Z',
        duration: 1,
        status: 'success',
        remapInJournal: true,
        journalId: 'never-there',
        idRemapByObject: [{ objectApiName: 'Account', created: 40, linked: 0 }],
      },
    ] as unknown as ForgeExecutionResult[];
    writeFileSync(
      join(storage, 'forge-removal-plans.json'),
      JSON.stringify({
        version: 1,
        plans: [
          {
            forgeId: 'older',
            targetOrgId: ORG,
            timestamp: '2026-11-20T10:00:00.000Z',
            duration: 1,
            status: 'success',
            objects: [{ objectApiName: 'Contact', ids: [fakeId('003', 1), fakeId('003', 2)] }],
            linked: 0,
          },
        ],
      }),
    );

    const { rows } = await read({ panelStorage: storage, panelForgeHistory: history });

    expect(rows.map((row) => [row.runId, row.objects, row.takeBack])).toEqual([
      ['forge-1', [{ objectApiName: 'Account', left: 1 }], { page: 'forge' }],
      ['older', [{ objectApiName: 'Contact', left: 2 }], { page: 'forge' }],
    ]);
    expect(rows[0]?.until).toEqual({ at: '2026-12-02T09:59:50.000Z', clock: 'org' });
  });
});

describe('readOrgInventory: the relations a clone filled', () => {
  /** Two relations of contacts the org held before the run, each filled of its role. */
  const FILLED = [1, 2].map((n) => ({ id: fakeId('07k', n), fields: ['Roles'] }));
  /** A clone of the command line, and the relations it filled, one of them told by both its parts. */
  const cloneThatFilled = async (created: Array<[string, string]>): Promise<string> => {
    const path = await cloneRan(journal, 'clone-filled', ORG, created);
    const store = nodeRunJournal(journal).open('clone-filled');
    store.filled(FILLED);
    store.filled([FILLED[0]]);
    store.close();
    return path;
  };
  /** The same runs of the panel: in its history, in a plan it keeps, in a journal a closed window left. */
  const entry = {
    targetOrgId: ORG,
    timestamp: '2026-12-02T10:00:00.000Z',
    duration: 60_000,
    status: 'success',
  };
  const directRelations = { records: 2, given: 2, filled: { records: 2, relations: FILLED } };

  it('lists a clone of the command line that made no record and filled relations, with the line that empties them', async () => {
    const path = await cloneThatFilled([]);

    const { rows } = await read();

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      runId: 'clone-filled',
      objects: [],
      relationsLeft: 2,
      takeBack: {
        command: { tool: 'clone', words: ['--remove', path, '--target', 'TGT', '--preview'] },
      },
    });
  });

  it('counts none the org refused, and lists no clone whose every update it refused', async () => {
    await cloneThatFilled([]);
    const store = nodeRunJournal(journal).open('clone-filled');
    store.notFilled([FILLED[1]]);
    store.close();
    expect((await read()).rows).toMatchObject([{ runId: 'clone-filled', relationsLeft: 1 }]);

    await cloneRan(journal, 'clone-refused', ORG, []);
    const refused = nodeRunJournal(journal).open('clone-refused');
    refused.filled(FILLED);
    refused.notFilled(FILLED);
    refused.close();
    expect((await read()).rows.map((row) => row.runId)).toEqual(['clone-filled']);
  });

  it('counts those a removal left, and lists the clone no more once it left none', async () => {
    const path = await cloneThatFilled([['Account', fakeId('001', 1)]]);
    const removals = `${path}.removals.json`;
    await removedFromJournal(journal, path, []);
    const kept = JSON.parse(readFileSync(removals, 'utf8')) as Record<string, unknown>;

    writeFileSync(removals, JSON.stringify({ ...kept, relationsLeft: 1 }));
    expect((await read()).rows).toMatchObject([{ objects: [], relationsLeft: 1 }]);

    writeFileSync(removals, JSON.stringify({ ...kept, relationsLeft: 0 }));
    expect((await read()).rows).toEqual([]);
  });

  it('counts those of the panel’s clones, from its history, its plans and the journal of a closed window', async () => {
    const history = [
      { ...entry, forgeId: 'filled', directRelations },
      { ...entry, forgeId: 'emptied', directRelations, undo: { relationsLeft: 0 } },
    ] as unknown as ForgeExecutionResult[];
    writeFileSync(
      join(storage, 'forge-removal-plans.json'),
      JSON.stringify({
        version: 1,
        plans: [
          {
            ...entry,
            forgeId: 'older',
            objects: [],
            linked: 0,
            relationsFilled: { records: 1, relations: [FILLED[0]] },
          },
        ],
      }),
    );
    await cloneRan(storage, 'closed', ORG, [], false);
    const store = nodeRunJournal(storage).open('closed');
    store.filled(FILLED);
    store.close();

    const { rows } = await read({ panelStorage: storage, panelForgeHistory: history });

    expect(rows.map((row) => [row.runId, row.relationsLeft, row.takeBack])).toEqual([
      ['filled', 2, { page: 'forge' }],
      ['older', 1, { page: 'forge' }],
      ['closed', 2, { page: 'forge' }],
    ]);
  });
});

describe('readOrgInventory: a clone stopped during a call', () => {
  const CALL = { objectApiName: 'Account', rows: 200, at: '2026-12-02T09:01:30.000Z' };

  it('lists a clone killed during its first call, no record in its journal, with the removal that looks for its rows', async () => {
    const path = await cloneKilledDuringCall(journal, 'clone-first', ORG, CALL);
    const before = readFileSync(path, 'utf8');

    const { rows } = await read();

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      runId: 'clone-first',
      state: 'unfinished',
      objects: [],
      inFlightCall: CALL,
      takeBack: {
        command: { tool: 'clone', words: ['--remove', path, '--target', 'TGT', '--preview'] },
      },
    });
    expect(rows[0] && leavesSome(rows[0])).toBe(true);
    expect(readFileSync(path, 'utf8')).toBe(before);
  });

  it('names the call beside the records of a clone killed later, a Bulk API job by its id', async () => {
    const job = fakeId('750', 1);
    await cloneKilledDuringCall(journal, 'clone-call', ORG, CALL, [['Account', fakeId('001', 1)]]);
    await cloneKilledDuringCall(journal, 'clone-job', ORG, { ...CALL, job }, [
      ['Account', fakeId('001', 2)],
    ]);

    const { rows } = await read();
    const call = rows.find((row) => row.runId === 'clone-call');
    const sent = rows.find((row) => row.runId === 'clone-job');

    expect(call).toMatchObject({
      objects: [{ objectApiName: 'Account', left: 1 }],
      inFlightCall: CALL,
    });
    expect(call).not.toHaveProperty('jobsUnanswered');
    expect(sent).toMatchObject({ jobsUnanswered: [{ job, ...CALL }] });
    expect(sent).not.toHaveProperty('inFlightCall');
  });

  it('dates a clone killed by what its journal says of its last call, whenever its file was last touched', async () => {
    const path = await cloneKilledDuringCall(journal, 'clone-first', ORG, CALL, [
      ['Account', fakeId('001', 1)],
    ]);
    const touched = async (at: string): Promise<HeldInventory['rows'][number]['until']> => {
      utimesSync(path, new Date(at), new Date(at));
      return (await read()).rows[0]?.until;
    };

    const asItEnded = await touched('2026-12-02T09:01:31.000Z');

    expect(asItEnded).toEqual({ at: CALL.at, clock: 'machine' });
    // Copied, restored, or added to by a reconciliation.
    expect(await touched('2026-12-02T10:01:31.000Z')).toEqual(asItEnded);

    // Read by a listing that writes nothing, one a user may only read included.
    chmodSync(path, 0o400);
    expect((await read()).rows[0]?.until).toEqual(asItEnded);
  });

  it('dates one whose Bulk API job went on after it by the end of the job, read back since', async () => {
    const job = fakeId('750', 1);
    const path = await cloneKilledDuringCall(journal, 'clone-job', ORG, { ...CALL, job }, [
      ['Account', fakeId('001', 1)],
    ]);
    const callId = /^\["x","([^"]+)"/m.exec(readFileSync(path, 'utf8'))?.[1];
    const said = ['d', callId, job, '2026-12-02T09:20:00.000Z', '2026-12-02T09:20:01.000Z'];
    writeFileSync(path, `${readFileSync(path, 'utf8')}${JSON.stringify(said)}\n`);

    expect((await read()).rows[0]?.until?.at).toBe('2026-12-02T09:20:00.000Z');
  });

  it('dates one by the file when its journal tells of no call, as nothing else does', async () => {
    const path = await cloneRan(journal, 'clone-cut', ORG, [['Account', fakeId('001', 1)]], false);
    const at = new Date('2026-12-02T09:01:31.000Z');
    utimesSync(path, at, at);

    expect((await read()).rows[0]?.until).toEqual({ at: at.toISOString(), clock: 'machine' });
  });

  it('takes the end a window gave a clone it found interrupted for no end of it', async () => {
    const path = await cloneKilledDuringCall(journal, 'clone-first', ORG, CALL, [
      ['Account', fakeId('001', 1)],
    ]);
    const end = { status: 'interrupted', forgeId: 'clone-first#0', at: '2026-12-03T08:00:00.000Z' };
    writeFileSync(path.replace(/\.ndjson$/, '.end.json'), `${JSON.stringify({ end })}\n`);

    const [row] = (await read()).rows;

    expect(row).toMatchObject({ state: 'unfinished', until: { at: CALL.at, clock: 'machine' } });
    expect(row).not.toHaveProperty('endedAt');
  });

  it('names no call of a clone that ended, nor of one of the org before its refresh', async () => {
    await cloneRan(journal, 'clone-ended', ORG, [['Account', fakeId('001', 1)]]);
    await cloneKilledDuringCall(journal, 'clone-former', FORMER, CALL);

    const { rows } = await read({}, org({ formerOrganizationIds: [FORMER] }));

    expect(rows.map((row) => row.runId)).toEqual(['clone-ended']);
    expect(rows[0]).not.toHaveProperty('inFlightCall');
  });

  it('lists the panel’s clone killed during its first call, before and after the Forge page took it in', async () => {
    await cloneKilledDuringCall(storage, 'panel-first', ORG, CALL);
    const interrupted = {
      forgeId: 'panel-first',
      journalId: 'panel-first',
      targetOrgId: ORG,
      timestamp: '2026-12-02T09:00:00.000Z',
      duration: 0,
      status: 'partial',
      interrupted: true,
      idRemapTable: {},
      idRemapExisting: [],
      idRemapCreated: [],
    } as unknown as ForgeExecutionResult;

    const left = (await read({ panelStorage: storage })).rows;
    const takenIn = (await read({ panelStorage: storage, panelForgeHistory: [interrupted] })).rows;

    for (const rows of [left, takenIn]) {
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        runId: 'panel-first',
        state: 'unfinished',
        objects: [],
        inFlightCall: CALL,
        takeBack: { page: 'forge' },
        // Not when its part began: every record written later read as changed since.
        until: { at: CALL.at, clock: 'machine' },
      });
    }
  });
});

describe('readOrgInventory: the replays of a checkpoint', () => {
  const CHECKPOINT = 'ck-20261110-091400-a1b2';

  it('lists what the replays of a checkpoint created, with the removal that takes them all back', async () => {
    replayed(journal, OTHER, CHECKPOINT, ORG, {
      Account: [fakeId('001', 1), fakeId('001', 2)],
      Contact: [fakeId('003', 1)],
    });
    replayed(journal, OTHER, 'ck-20261111-091400-a1b2', FORMER, { Account: [fakeId('001', 9)] });

    const { rows, unread } = await read();

    expect(unread).toEqual([]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: 'replay',
      module: 'checkpoint',
      runId: CHECKPOINT,
      state: 'ended',
      startedAt: '2026-12-02T14:59:00.000Z',
      endedAt: '2026-12-02T15:00:00.000Z',
      objects: [
        { objectApiName: 'Account', left: 2 },
        { objectApiName: 'Contact', left: 1 },
      ],
      takeBack: {
        command: {
          tool: 'checkpoint',
          words: ['replay', '--checkpoint', CHECKPOINT, '--target', 'TGT', '--remove', '--preview'],
        },
      },
    });
    // The ids, for a recount to read.
    expect(rows[0]?.ids.get('Account')).toEqual([fakeId('001', 1), fakeId('001', 2)]);
  });

  it('says a replay into the org before its refresh gone with it, and lists none taken back whole', async () => {
    replayed(journal, OTHER, CHECKPOINT, FORMER, { Account: [fakeId('001', 1)] });
    replayed(journal, OTHER, 'ck-20261111-091400-a1b2', ORG, { Account: [] });

    const { rows } = await read({}, org({ formerOrganizationIds: [FORMER] }));

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      runId: CHECKPOINT,
      state: 'beforeRefresh',
      takeBack: { none: 'beforeRefresh' },
    });
  });

  it('lists a replay killed during its first call by that call, with the line that settles it, until it is settled', async () => {
    const folder = replayed(journal, OTHER, CHECKPOINT, ORG, {});
    rmSync(join(folder, `referenceid-mapping.${organizationKey(ORG)}.json`));
    const file = killedLoadJournal(folder, ORG, '2026-12-03T10:00:00.000Z', [
      { at: '2026-12-03T10:01:00.000Z', object: 'Contact', sending: 150 },
    ]);

    const { rows } = await read();

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: 'replay',
      state: 'unfinished',
      objects: [],
      inFlightCall: {
        objectApiName: 'Contact',
        rows: 150,
        at: '2026-12-03T10:01:00.000Z',
        // The one file that names it: the replays into other orgs have theirs beside it.
        journal: `load-${Date.parse('2026-12-03T10:00:00.000Z')}.ndjson`,
      },
      // Its journal kept no clock: nothing dates the call, which the word settles.
      settle: {
        tool: 'checkpoint',
        words: [
          'replay',
          '--checkpoint',
          CHECKPOINT,
          '--target',
          'TGT',
          '--remove',
          '--accept-unread-call',
          'Contact@2026-12-03T10:01:00.000Z',
        ],
      },
      takeBack: {},
    });
    expect(file.endsWith(`.${rows[0]?.inFlightCall?.journal}`)).toBe(true);
    expect(rows[0]).not.toHaveProperty('endedAt');
    // What that line does: the word written in the journal, the file kept.
    await expect(
      new SasReferenceIdMappingStore(folder, { orgId: ORG }).settleCall(
        { objectApiName: 'Contact', at: '2026-12-03T10:01:00.000Z' },
        undefined,
        'accepted',
        '2026-12-03T10:20:00.000Z',
      ),
    ).resolves.toBe(true);
    expect((await read()).rows).toEqual([]);
  });

  it('names, of a replay whose journal kept the target’s clock, the sweep that lists what its first call wrote', async () => {
    const folder = replayed(journal, OTHER, CHECKPOINT, ORG, {});
    rmSync(join(folder, `referenceid-mapping.${organizationKey(ORG)}.json`));
    // The date the replay goes by: that of its last call.
    const loadedAt = '2026-12-03T10:01:00.000Z';
    killedLoadJournal(folder, ORG, '2026-12-03T10:00:00.000Z', [
      { clock: { at: '2026-12-03T10:00:59.000Z', ahead: 0 } },
      { at: loadedAt, object: 'Contact', sending: 150 },
    ]);

    const { rows } = await read();

    expect(rows).toHaveLength(1);
    expect(rows[0]?.inFlightCall).toMatchObject({ objectApiName: 'Contact', loadedAt });
    expect(rows[0]?.settle?.words).toEqual([
      'replay',
      '--checkpoint',
      CHECKPOINT,
      '--target',
      'TGT',
      '--remove',
      '--loaded-at',
      loadedAt,
      '--sweep-list',
    ]);
  });

  it('offers the removal of a replay that left a Bulk API job alone, which it reads back', async () => {
    const folder = replayed(journal, OTHER, CHECKPOINT, ORG, {});
    rmSync(join(folder, `referenceid-mapping.${organizationKey(ORG)}.json`));
    killedLoadJournal(folder, ORG, '2026-12-03T10:00:00.000Z', [
      {
        at: '2026-12-03T10:01:00.000Z',
        object: 'Contact',
        sending: 900,
        job: '750000000000001AAA',
      },
    ]);

    const { rows } = await read();

    expect(rows).toHaveLength(1);
    expect(rows[0]).not.toHaveProperty('inFlightCall');
    expect(rows[0]?.jobsUnanswered).toHaveLength(1);
    expect(rows[0]?.takeBack.command?.words).toContain('--remove');
  });

  it('names no journal for the call of a replay taken back whole, which the mapping of the org holds', async () => {
    const folder = replayed(journal, OTHER, CHECKPOINT, ORG, {});
    const call = { objectApiName: 'Contact', rows: 150, at: '2026-12-03T08:00:00.000Z' };
    takenBackLoad(folder, organizationKey(ORG), call);
    // Another org's, in the same folder: no word of this org's row may reach it.
    killedLoadJournal(folder, organizationKey(OTHER), '2026-12-03T10:00:00.000Z', [
      { at: '2026-12-03T10:01:00.000Z', object: 'Contact', sending: 150 },
    ]);

    const { rows } = await read();

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'replay', objects: [], takeBack: {} });
    expect(rows[0]?.settle?.words.at(-1)).toBe('Contact@2026-12-03T08:00:00.000Z');
    expect(rows[0]?.inFlightCall).toEqual(call);
  });

  it('says no sas unread of the replays the command line indexed as loads, kept or taken back whole, its own or an environment’s', async () => {
    const own = replayed(journal, OTHER, CHECKPOINT, ORG, { Account: [fakeId('001', 1)] });
    // An environment replays into the store it keeps its checkpoints in, under `.replays`.
    const ofEnv = join(journal, 'checkpoints', '.replays', organizationKey(OTHER), CHECKPOINT);
    frozenLoad(ofEnv, organizationKey(ORG), {});
    // The line each load of a replay adds, as the Frozen command adds it for any load that wrote.
    for (const folder of [own, ofEnv]) {
      indexLoad(journal, {
        organizationId: ORG,
        sas: sasMarkOf(folder),
        startedAt: '2026-12-02T14:59:00.000Z',
        endedAt: '2026-12-02T15:00:00.000Z',
      });
    }

    const kept = await read();

    expect(kept.unread).toEqual([]);
    expect(kept.rows.map((row) => row.kind)).toEqual(['replay']);

    replayed(journal, OTHER, CHECKPOINT, ORG, { Account: [] });
    const takenBack = await read();

    expect(takenBack.rows).toEqual([]);
    expect(takenBack.unread).toEqual([]);
  });

  it('lists the replays of a checkpoint kept with --store as such, given that store or a folder of a replay', async () => {
    // Read as a sas, the folder of such a replay was a Frozen load, taken back
    // by a line of sandforge frozen, with a configuration the replay has none of.
    const store = join(dir, 'kept elsewhere');
    const folder = join(store, '.replays', organizationKey(OTHER), CHECKPOINT);
    frozenLoad(folder, organizationKey(ORG), { 'Account:1': fakeId('001', 1) });
    indexLoad(journal, {
      organizationId: ORG,
      sas: sasMarkOf(folder),
      startedAt: '2026-12-02T14:59:00.000Z',
      endedAt: '2026-12-02T15:00:00.000Z',
    });

    for (const given of [[store], [folder], [store, folder, join(store, '.replays')]]) {
      const { rows, unread } = await read({ sasDirs: [sas, ...given] });

      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        kind: 'replay',
        module: 'checkpoint',
        runId: CHECKPOINT,
        objects: [{ objectApiName: 'Account', left: 1 }],
        replayStore: store,
        takeBack: {
          command: {
            tool: 'checkpoint',
            words: [
              'replay',
              '--checkpoint',
              CHECKPOINT,
              '--target',
              'TGT',
              '--store',
              store,
              '--remove',
              '--preview',
            ],
          },
        },
      });
      expect(unread).toEqual([]);
    }
    // Not given, it is a load recorded in a folder not read, as before.
    expect((await read()).rows).toEqual([]);
    expect((await read()).unread).toHaveLength(1);
  });

  it('lists a replay of this machine’s own folder once, that folder given as a sas or not', async () => {
    const folder = replayed(journal, OTHER, CHECKPOINT, ORG, { Account: [fakeId('001', 1)] });
    // Those of the environments are counted under them, their store given or not.
    const ofEnv = join(journal, 'checkpoints', '.replays', organizationKey(OTHER), CHECKPOINT);
    frozenLoad(ofEnv, organizationKey(ORG), { 'Account:2': fakeId('001', 2) });

    const { rows } = await read({
      sasDirs: [sas, folder, join(journal, 'replays'), join(journal, 'checkpoints')],
    });

    expect(rows.map((row) => [row.kind, row.replayStore])).toEqual([['replay', undefined]]);
  });

  it('says once, by the folder of them all, that a replay does not read, the others listed', async () => {
    const broken = replayed(journal, OTHER, CHECKPOINT, ORG, { Account: [fakeId('001', 1)] });
    writeFileSync(join(broken, `referenceid-mapping.${ORG}.json`), '{ not json');
    replayed(journal, OTHER, 'ck-20261111-091400-a1b2', ORG, { Account: [fakeId('001', 2)] });

    const { rows, unread } = await read();

    expect(rows.map((row) => row.runId)).toEqual(['ck-20261111-091400-a1b2']);
    expect(unread).toHaveLength(1);
    expect(unread[0]).toMatchObject({ store: 'replays', folder: join(journal, 'replays') });
  });
});

describe('readOrgInventory: Frozen loads, users, environments, mutes', () => {
  it('lists them from a folder no repository holds, as an editor opened from the desktop starts in', async () => {
    frozenLoad(sas, ORG, { 'ref-1': fakeId('001', 1) });
    usersRun(journal, ORG, 1, [{ id: fakeId('0Pa', 1), what: 'permissionSet' }]);
    // With the guard it finds itself, as the panel and the command line ask it.
    const asked = places({ guard: undefined });
    vi.spyOn(process, 'cwd').mockReturnValue(dir);

    const { rows, unread } = await readOrgInventory(org(), asked);

    expect(rows.map((row) => row.kind).sort()).toEqual(['frozen', 'users']);
    expect(unread).toEqual([]);
  });

  it('lists a Frozen load by the records it created still mapped, not those it linked', async () => {
    frozenLoad(sas, ORG, { 'ref-1': fakeId('001', 1) }, { 'ref-2': fakeId('001', 2) });
    frozenLoad(sas, OTHER, { 'ref-1': fakeId('001', 3) });

    const { rows } = await read();

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: 'frozen',
      objects: [{ objectApiName: 'Account', left: 1 }],
    });
    expect(rows[0]?.surface).toBeUndefined();
    expect(rows[0]?.takeBack.page).toBe('frozen');
    expect(rows[0]?.takeBack.command?.words).toEqual([
      'remove',
      '--config',
      '<frozen.json>',
      '--sas-dir',
      sas,
      '--target',
      'TGT',
      '--preview',
    ]);
  });

  it('lists a Frozen load killed during its first call by that call, no record of it named, beside the loads that named some', async () => {
    // Its journal names the call alone, which no removal or sweep reads.
    // Left out, the inventory said nothing was left, the call's records in
    // the org.
    frozenLoad(sas, ORG, { 'ref-1': fakeId('001', 1) });
    killedLoadJournal(sas, ORG, '2026-12-04T10:00:00.000Z', [
      { at: '2026-12-04T10:01:00.000Z', object: 'Contact', sending: 150 },
    ]);

    const { rows } = await read();

    expect(rows).toHaveLength(2);
    const call = rows.find((row) => row.endedAt === undefined);
    expect(call).toMatchObject({
      kind: 'frozen',
      module: 'frozen',
      runId: '2026-12-04T10:00:00.000Z',
      startedAt: '2026-12-04T10:00:00.000Z',
      state: 'unfinished',
      objects: [],
      inFlightCall: { objectApiName: 'Contact', rows: 150, at: '2026-12-04T10:01:00.000Z' },
    });
    expect(call && leavesSome(call)).toBe(true);
    // Taken back as a load of the sas is: its removal's preview names the
    // call, where to look, and the journal to delete once that is done.
    expect(call?.takeBack).toEqual(rows.find((row) => row !== call)?.takeBack);
    expect(call?.takeBack.command?.words.at(-1)).toBe('--preview');
  });

  it('names the first call a load left open, one that broke said so, and each Bulk API job by its id', async () => {
    const JOB = '750000000000001AAA';
    killedLoadJournal(sas, ORG, '2026-12-04T10:00:00.000Z', [
      { at: '2026-12-04T10:01:00.000Z', object: 'Contact', sending: 150 },
      { at: '2026-12-04T10:01:00.000Z', object: 'Contact', broken: 150 },
      { at: '2026-12-04T10:02:00.000Z', object: 'Case', sending: 900, job: JOB },
    ]);

    const { rows } = await read();

    // One row: its load's.
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      state: 'unfinished',
      objects: [],
      inFlightCall: {
        objectApiName: 'Contact',
        rows: 150,
        at: '2026-12-04T10:01:00.000Z',
        broke: true,
      },
      jobsUnanswered: [
        { job: JOB, objectApiName: 'Case', rows: 900, at: '2026-12-04T10:02:00.000Z' },
      ],
    });
  });

  it('lists the call of a load killed during its first into the org before its refresh as gone with it', async () => {
    killedLoadJournal(sas, FORMER, '2026-12-04T10:00:00.000Z', [
      { at: '2026-12-04T10:01:00.000Z', object: 'Contact', sending: 150 },
    ]);

    const { rows } = await read({}, org({ formerOrganizationIds: [FORMER] }));

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: 'beforeRefresh', takeBack: { none: 'beforeRefresh' } });
    expect(rows[0]).not.toHaveProperty('inFlightCall');
    expect(rows[0] && leavesSome(rows[0])).toBe(false);
  });

  it('lists a load taken back whole by the call it stopped during that nothing settled, and no more once settled', async () => {
    // A load of the sas is refused while that call is open: left
    // out for leaving no record, the call went unsaid here while the refusal
    // named it.
    const call = { objectApiName: 'Contact', rows: 150, at: '2026-12-03T07:59:30.000Z' };
    takenBackLoad(sas, ORG, call);

    const { rows } = await read();

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: 'frozen',
      runId: '2026-12-03T08:00:00.000Z',
      endedAt: '2026-12-03T08:00:00.000Z',
      state: 'ended',
      objects: [],
      inFlightCall: call,
    });
    expect(rows[0] && leavesSome(rows[0])).toBe(true);
    expect(rows[0]?.takeBack.command?.words.at(-1)).toBe('--preview');

    for (const by of ['sweep', 'accepted'] as const) {
      takenBackLoad(sas, ORG, call, by);
      expect((await read()).rows).toEqual([]);
    }
  });

  it('lists the loads of a sas whose journal does not read, and says the sas unread, where it listed none of them', async () => {
    // A journal that does not read fails the read of the calls: it may name
    // one. Read with the loads, it took them out of the inventory too.
    frozenLoad(sas, ORG, { 'ref-1': fakeId('001', 1) });
    mkdirSync(join(sas, `referenceid-mapping.${ORG}.load-1764748800000.ndjson`));

    const { rows, unread } = await read();

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: 'frozen',
      objects: [{ objectApiName: 'Account', left: 1 }],
    });
    expect(unread).toEqual([expect.objectContaining({ store: 'sas', folder: sas })]);
  });

  it('lists no call of a load killed before it sent one', async () => {
    killedLoadJournal(sas, ORG, '2026-12-04T10:00:00.000Z', []);

    expect((await read()).rows).toEqual([]);
  });

  it('says a run of users at work runs now, never offered for take-back, and one killed unfinished', async () => {
    // Its record names no process: read alone, a run under way was said to
    // have stopped as it wrote, with the line that takes it back.
    const held = [{ id: fakeId('0Pa', 1), what: 'permissionSet' as const }];
    for (const [run, pid] of [
      [1, ANOTHER_PID],
      [2, A_THIRD_PID],
    ] as const) {
      usersRun(journal, ORG, run, held, { status: 'running', endedAt: undefined });
      writeFileSync(
        join(journal, 'users', organizationKey(ORG), `run-${run}.lock`),
        JSON.stringify({
          version: 1,
          host: hostname(),
          pid,
          hostStartedAt: '2026-12-04T11:00:00.000Z',
          acquiredAt: '2026-12-04T11:00:00.000Z',
          token: `t-${run}`,
        }),
      );
    }

    const { rows } = await read({
      checks: { isAlive: (pid) => pid === ANOTHER_PID, bootedAt: () => 0, now: () => NOW },
    });

    expect(rows.find((row) => row.runId === 'run-1')).toMatchObject({
      state: 'running',
      takeBack: { none: 'running' },
    });
    expect(rows.find((row) => row.runId === 'run-2')).toMatchObject({
      state: 'unfinished',
      takeBack: { command: { tool: 'users' } },
    });
  });

  it('lists a run of users killed as it gave its first accesses, which its file names and holds none of yet', async () => {
    const give = { userId: RUN_USER, what: 'permissionSet', name: 'QA_Tools' };
    usersRun(journal, ORG, 1, [], {
      status: 'running',
      endedAt: undefined,
      openCalls: [
        {
          at: '2026-11-30T08:00:10.000Z',
          gives: [
            { ...give, of: fakeId('0PS', 1) },
            { ...give, name: 'QA_Reports', of: fakeId('0PS', 2) },
          ],
          sets: [],
          asks: [],
        },
      ],
    });

    const { rows } = await read();

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: 'users',
      state: 'unfinished',
      objects: [{ objectApiName: 'PermissionSetAssignment', left: 2 }],
      takeBack: { command: { tool: 'users', words: ['remove', '--org', 'TGT', '--run', '1'] } },
    });
  });

  it('lists the accesses a run of users holds, until a removal ends a success, and never a run another replaced', async () => {
    usersRun(journal, ORG, 1, [{ id: fakeId('0Pa', 1), what: 'permissionSet' }]);
    usersRun(
      journal,
      ORG,
      2,
      [
        { id: fakeId('0Pa', 2), what: 'permissionSet' },
        { id: fakeId('011', 1), what: 'group' },
      ],
      { replaces: 1 },
    );
    usersRun(journal, ORG, 3, [{ id: fakeId('0Pa', 3), what: 'permissionSet' }], {
      removals: [
        { at: '2026-12-01T08:00:00.000Z', status: 'success', undone: 1, kept: 0, codes: [] },
      ],
    });

    const { rows } = await read();

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: 'users',
      runId: 'run-2',
      objects: [
        { objectApiName: 'PermissionSetAssignment', left: 1 },
        { objectApiName: 'GroupMember', left: 1 },
      ],
      takeBack: { command: { tool: 'users', words: ['remove', '--org', 'TGT', '--run', '2'] } },
    });
  });

  it('lists an environment with the runs it applied under it, never twice, and leaves out one destroyed', async () => {
    runFile(journal, 'seed-runs', 'env-seed-1', { targetOrgId: ORG, targetOrganizationId: ORG }, [
      ['Contact', [fakeId('003', 1)]],
    ]);
    runFile(journal, 'seed-runs', 'env-seed-2', { targetOrgId: ORG, targetOrganizationId: ORG }, [
      ['Contact', [fakeId('003', 2)]],
    ]);
    envSeeded(journal, ORG, 'qa', 'env-seed-1', 'applied');
    envSeeded(journal, ORG, 'gone', 'env-seed-2', 'destroyed');

    const { rows } = await read();

    const env = rows.find((row) => row.kind === 'environment');
    expect(env).toMatchObject({
      runId: 'qa',
      surface: 'env',
      objects: [{ objectApiName: 'Contact', left: 1 }],
      resources: [{ name: 'contacts', kind: 'seed', status: 'applied' }],
      takeBack: { command: { tool: 'env', words: ['destroy', '--org', 'TGT'] } },
    });
    expect(env?.runs?.map((run) => run.runId)).toEqual(['env-seed-1']);
    // Not listed apart: under its environment alone. The destroyed one's run
    // went with it, and is no run of the command line either.
    expect(rows.filter((row) => row.runId === 'env-seed-1')).toEqual([]);
    expect(rows.find((row) => row.runId === 'gone')).toBeUndefined();
    expect(rows.filter((row) => row.runId === 'env-seed-2')).toEqual([]);
  });

  it('lists a clone an environment applied under it and nowhere else, one still at work and one of the org before its refresh among them', async () => {
    const clonedIn = async (organizationId: string, env: string, ended: boolean) => {
      const path = await cloneRan(
        journal,
        `clone-${env}`,
        organizationId,
        [['Account', fakeId('001', 1)]],
        ended,
      );
      envSeeded(journal, organizationId, env, 'none', 'applied');
      const folder = join(journal, 'env', organizationKey(organizationId), env);
      const state = JSON.parse(readFileSync(join(folder, 'state.json'), 'utf8')) as {
        resources: Record<string, { kind: string; runs: Array<Record<string, unknown>> }>;
      };
      const resource = state.resources['contacts'];
      if (!resource) throw new Error('no resource');
      resource.kind = 'forge';
      const [run] = resource.runs;
      const summary = 'runs/contacts/1.summary.json';
      Object.assign(run ?? {}, { script: 'sandforge-clone', summary });
      mkdirSync(join(folder, 'runs', 'contacts'), { recursive: true });
      writeFileSync(join(folder, 'state.json'), JSON.stringify(state));
      writeFileSync(join(folder, summary), JSON.stringify({ journal: path }));
      return path;
    };
    const path = await clonedIn(ORG, 'now', false);
    await clonedIn(FORMER, 'before', true);
    const held = lockForgeRun(path, { journalId: 'clone-now', ranFrom: 'commandLine' });

    const { rows } = await read({}, org({ formerOrganizationIds: [FORMER] }));
    if ('lock' in held) held.lock.release();

    expect(
      rows.map((row) => [row.kind, row.runId, row.runs?.map((run) => [run.runId, run.state])]),
    ).toEqual([
      ['environment', 'now', [['clone-now', 'running']]],
      ['environment', 'before', [['clone-before', 'beforeRefresh']]],
    ]);
    expect(JSON.stringify(publicInventoryOf({ ...(await read()), rows }))).not.toContain(
      '"journal"',
    );
  });

  it('never lists the run of an environment destroyed as a run of the command line, its removal kept by the environment', async () => {
    // Live, the seed of a destroyed environment came back as a seed of the
    // command line, all it created "left", the removal that took it filed in
    // the environment's folder and not beside the run's file.
    runFile(
      journal,
      'seed-runs',
      'env-seed-gone',
      { targetOrgId: ORG, targetOrganizationId: ORG },
      [
        ['Contact', [fakeId('003', 1)]],
        ['Account', [fakeId('001', 1)]],
      ],
    );
    envSeeded(journal, ORG, 'gone', 'env-seed-gone', 'destroyed', { takenBack: true });

    const { rows } = await read();

    expect(rows.filter((row) => row.runId === 'env-seed-gone')).toEqual([]);
    expect(rows.find((row) => row.kind === 'environment')).toBeUndefined();
    expect(rows.filter(leavesSome)).toEqual([]);
  });

  it('gives the line that settles the call of a load an environment ran, alone left of it, its sas named without the Organization Id', async () => {
    // Its row said "its removal … settles it", with no line and no folder: the
    // sas of an environment is nowhere a person was told of.
    envSeeded(journal, ORG, 'qa', 'none', 'applied', { sas: 'frozen/accounts' });
    envSeeded(journal, ORG, 'full', 'none', 'applied', { sas: 'frozen/accounts' });
    const sasOf = (env: string): string =>
      join(journal, 'env', organizationKey(ORG), env, 'frozen', 'accounts');
    killedLoadJournal(sasOf('qa'), organizationKey(ORG), '2026-12-03T10:00:00.000Z', [
      { at: '2026-12-03T10:01:00.000Z', object: 'Contact', sending: 150 },
    ]);
    frozenLoad(sasOf('full'), organizationKey(ORG), { 'Account:1': fakeId('001', 1) });

    const { rows } = await read();
    const loadOf = (env: string) => rows.find((row) => row.runId === env)?.runs?.[0];

    expect(loadOf('qa')).toMatchObject({
      kind: 'frozen',
      surface: 'env',
      objects: [],
      inFlightCall: { objectApiName: 'Contact', rows: 150 },
      takeBack: {
        command: {
          tool: 'frozen',
          words: [
            'remove',
            '--config',
            '<frozen.json>',
            '--sas-dir',
            join(journal, 'env', '<Organization Id>', 'qa', 'frozen', 'accounts'),
            '--target',
            'TGT',
            '--preview',
          ],
        },
      },
    });
    // One whose records are left is taken back with its environment.
    expect(loadOf('full')).toMatchObject({ takeBack: {} });
  });

  it('leaves out a run of an environment its replace took back, and lists the one that holds', async () => {
    runFile(journal, 'seed-runs', 'env-seed-old', { targetOrgId: ORG, targetOrganizationId: ORG }, [
      ['Contact', [fakeId('003', 1)]],
    ]);
    runFile(journal, 'seed-runs', 'env-seed-new', { targetOrgId: ORG, targetOrganizationId: ORG }, [
      ['Contact', [fakeId('003', 2)]],
    ]);
    envSeeded(journal, ORG, 'qa', 'env-seed-new', 'applied', { replaced: 'env-seed-old' });

    const { rows } = await read();

    const env = rows.find((row) => row.kind === 'environment');
    expect(env?.runs?.map((run) => run.runId)).toEqual(['env-seed-new']);
    expect(env?.objects).toEqual([{ objectApiName: 'Contact', left: 1 }]);
    expect(rows.filter((row) => row.runId === 'env-seed-old')).toEqual([]);
  });

  it('lists the assignments a mute made and no release took back, and says a lease that holds as muting now', async () => {
    muteJournal(leases, ORG, [
      { runId: 'dead-run', pid: A_THIRD_PID, live: false, created: [fakeId('0Pa', 1)] },
      { runId: 'live-run', pid: 4343, live: true, created: [fakeId('0Pa', 2)] },
      { runId: 'nothing', pid: 5152, live: false, created: [] },
    ]);

    const { rows } = await read({
      checks: { isAlive: (pid) => pid === 4343, bootedAt: () => 0, now: () => NOW },
    });

    expect(rows.map((row) => [row.runId, row.state, row.takeBack])).toEqual([
      [
        'dead-run',
        'unfinished',
        // Only the next run that muted the org as the same user took them back.
        { command: { tool: 'audit', words: ['--left', '--release-mute', '--org', 'TGT'] } },
      ],
      ['live-run', 'running', { none: 'running' }],
    ]);
  });

  it('lists a dead lease that names only a set it was assigning, its count unknown, and no lease at work that assigned nothing', async () => {
    muteJournal(leases, ORG, [
      { runId: 'killed-assigning', pid: A_THIRD_PID, live: false, created: [] },
      { runId: 'assigning-now', pid: 4343, live: true, created: [] },
    ]);
    // As a run killed between its question to the org and its answer leaves
    // its lease: the set named as being assigned, no assignment of it kept.
    // A lease at work that assigned nothing yet holds nothing to list.
    const [file] = readdirSync(leases).map((name) => join(leases, name));
    const journalRead = JSON.parse(readFileSync(file, 'utf8')) as {
      leases: Array<{ assigning: string[] }>;
    };
    journalRead.leases[0].assigning = [fakeId('0PS', 1)];
    writeFileSync(file, JSON.stringify(journalRead));

    const { rows } = await read({
      checks: { isAlive: (pid) => pid === 4343, bootedAt: () => 0, now: () => NOW },
    });

    expect(rows).toEqual([
      expect.objectContaining({
        kind: 'mute',
        runId: 'killed-assigning',
        state: 'unfinished',
        objects: [],
        leftUncounted: ['PermissionSetAssignment'],
        takeBack: {
          command: { tool: 'audit', words: ['--left', '--release-mute', '--org', 'TGT'] },
        },
      }),
    ]);
    expect(rows.filter(leavesSome)).toHaveLength(1);
  });
});

describe('readOrgInventory: a run stopped during a call', () => {
  /** When the call went, on this machine's clock. */
  const CALL_AT = '2026-12-01T10:02:00.000Z';
  const sending = { sending: { object: 'Task', rows: 20, at: CALL_AT } };

  it('names the call a run stopped during, whose records its file does not, and gives --sweep-list once nothing else is left', async () => {
    const file = runFile(
      journal,
      'seed-runs',
      'cut',
      { targetOrgId: ORG, targetOrganizationId: ORG },
      [],
      { ended: false, lines: [sending] },
    );

    const { rows } = await read();

    expect(rows).toEqual([
      expect.objectContaining({
        runId: 'cut',
        state: 'unfinished',
        objects: [],
        inFlightCall: { objectApiName: 'Task', rows: 20, at: CALL_AT },
        takeBack: {
          command: {
            tool: 'seed',
            words: ['--remove', file, '--target', 'TGT', '--sweep-list'],
          },
        },
      }),
    ]);
  });

  it('keeps the removal of what the file names as the line, the call named beside it', async () => {
    const file = runFile(
      journal,
      'sync-runs',
      'cut',
      { targetOrgId: ORG, targetOrganizationId: ORG },
      [['Contact', [fakeId('003', 1)]]],
      { ended: false, lines: [sending] },
    );

    const { rows } = await read();

    expect(rows[0]).toMatchObject({
      objects: [{ objectApiName: 'Contact', left: 1 }],
      inFlightCall: { objectApiName: 'Task', rows: 20 },
      takeBack: {
        command: { tool: 'sync', words: ['--remove', file, '--target', 'TGT', '--preview'] },
      },
    });
  });

  it('lists no more a run whose call a sweep, or its listing, settled, once nothing else is left', async () => {
    runFile(journal, 'seed-runs', 'settled', { targetOrgId: ORG, targetOrganizationId: ORG }, [], {
      ended: false,
      lines: [
        sending,
        {
          callSettled: {
            object: 'Task',
            at: CALL_AT,
            by: 'sweep-list',
            settledAt: '2026-12-02T09:00:00.000Z',
          },
        },
      ],
    });

    expect((await read()).rows).toEqual([]);
  });

  it('names the call a run that ended left broken once out, and gives --sweep-list once nothing else is left', async () => {
    // Read of a run with no end alone, a run that ended with a call that
    // broke was listed as leaving nothing, while its removal ended on 3.
    const file = runFile(
      journal,
      'seed-runs',
      'broke',
      { targetOrgId: ORG, targetOrganizationId: ORG },
      [],
      {
        lines: [
          sending,
          {
            broken: { object: 'Task', rows: 20, at: CALL_AT, brokeAt: '2026-12-01T10:02:30.000Z' },
          },
        ],
      },
    );

    const { rows } = await read();

    expect(rows).toEqual([
      expect.objectContaining({
        runId: 'broke',
        state: 'ended',
        objects: [],
        inFlightCall: { objectApiName: 'Task', rows: 20, at: CALL_AT, broke: true },
        takeBack: {
          command: {
            tool: 'seed',
            words: ['--remove', file, '--target', 'TGT', '--sweep-list'],
          },
        },
      }),
    ]);
  });

  it('names no call of a Bulk API job, which a removal reads back by its id', async () => {
    const file = runFile(
      journal,
      'seed-runs',
      'job',
      { targetOrgId: ORG, targetOrganizationId: ORG },
      [],
      {
        ended: false,
        lines: [{ sending: { object: 'Task', rows: 500, at: CALL_AT, job: '750000000000001AAA' } }],
      },
    );

    const { rows } = await read();

    expect(rows[0]).not.toHaveProperty('inFlightCall');
    expect(rows[0]?.takeBack).toEqual({
      command: { tool: 'seed', words: ['--remove', file, '--target', 'TGT', '--preview'] },
    });
  });

  it('names each Bulk API job a run’s file leaves unanswered, of a run killed during it as of one an error ended', async () => {
    const JOB = fakeId('750', 1);
    const OTHER_JOB = fakeId('750', 2);
    const cut = runFile(
      journal,
      'seed-runs',
      'killed',
      { targetOrgId: ORG, targetOrganizationId: ORG },
      [],
      {
        ended: false,
        lines: [
          { sending: { object: 'Task', rows: 250, at: CALL_AT } },
          { sending: { object: 'Task', rows: 250, at: CALL_AT, job: JOB } },
        ],
      },
    );
    // A run ended by an error while its job ran keeps its file for the job
    // alone: listed nowhere, its records were in the org all the same.
    runFile(journal, 'sync-runs', 'failed', { targetOrgId: ORG, targetOrganizationId: ORG }, [], {
      lines: [{ sending: { object: 'Contact', rows: 300, at: CALL_AT, job: OTHER_JOB } }],
    });

    const { rows } = await read();

    expect(rows.map((row) => [row.runId, row.state, row.jobsUnanswered])).toEqual(
      expect.arrayContaining([
        ['killed', 'unfinished', [{ job: JOB, objectApiName: 'Task', rows: 250, at: CALL_AT }]],
        ['failed', 'ended', [{ job: OTHER_JOB, objectApiName: 'Contact', rows: 300, at: CALL_AT }]],
      ]),
    );
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.runId === 'killed')?.takeBack).toEqual({
      command: { tool: 'seed', words: ['--remove', cut, '--target', 'TGT', '--preview'] },
    });
    // Once a line answers it, the job is named no more, and the run left nothing.
    writeFileSync(
      cut,
      `${readFileSync(cut, 'utf8')}${JSON.stringify({ object: 'Task', created: [], at: CALL_AT, job: JOB, readBack: true })}\n`,
    );
    expect((await read()).rows.map((row) => row.runId)).toEqual(['failed']);
  });

  it('names the call of a run of the panel beside the page that takes it back', async () => {
    runFile(storage, 'seed-runs', 'panel-cut', { targetOrgId: ORG }, [], {
      ended: false,
      lines: [sending],
    });

    const { rows } = await read({ panelStorage: storage });

    expect(rows[0]).toMatchObject({
      inFlightCall: { objectApiName: 'Task', rows: 20, at: CALL_AT },
      takeBack: { page: 'seed' },
    });
  });
});

/** The entry of an Autopilot copy of three accounts, as the trail keeps it. */
const autopilotEntry = (over: Partial<AuditLogEntry> = {}): AuditLogEntry =>
  ({
    id: 'a',
    action: 'autopilot_execute',
    module: 'autopilot',
    orgId: ORG,
    outcome: 'success',
    surface: 'cli',
    objects: [{ objectApiName: 'Account', created: 3, updated: 0, deleted: 0, failed: 0 }],
    timestamp: '2026-12-03T15:00:00.000Z',
    details: {},
    ...over,
  }) as AuditLogEntry;

describe('readOrgInventory: the Autopilot copies', () => {
  const target = { targetOrgId: ORG, targetOrganizationId: ORG };
  const accounts: Array<[string, string[]]> = [
    ['Account', [fakeId('001', 1), fakeId('001', 2), fakeId('001', 3)]],
  ];

  it('lists each by its run file, of the command line and of the panel alike, with the line that deletes what it created', async () => {
    const cli = runFile(journal, 'autopilot-runs', 'sandforge-autopilot-1', target, accounts);
    // The panel has no page that deletes them: its run is given the line too.
    const panel = runFile(storage, 'autopilot-runs', 'panel-1', target, accounts);
    const entry = autopilotEntry({ operationId: 'sandforge-autopilot-1', surface: 'mcp' });

    const { rows, notTracked } = await read({ panelStorage: storage, trail: [entry] });

    const line = (file: string): object => ({
      command: { tool: 'sync', words: ['--remove', file, '--target', 'TGT', '--preview'] },
    });
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'autopilot',
          module: 'autopilot',
          surface: 'mcp',
          runId: 'sandforge-autopilot-1',
          state: 'ended',
          objects: [{ objectApiName: 'Account', left: 3 }],
          takeBack: line(cli),
        }),
        expect.objectContaining({
          kind: 'autopilot',
          surface: 'panel',
          runId: 'panel-1',
          takeBack: line(panel),
        }),
      ]),
    );
    // Said once: its ids are kept, and the row says what is left of them.
    expect(notTracked).toEqual([]);
  });

  it('offers one stopped during its first call the listing of what its user created then', async () => {
    const file = runFile(journal, 'autopilot-runs', 'sandforge-autopilot-1', target, [], {
      ended: false,
      lines: [{ sending: { object: 'Account', rows: 3, at: '2026-12-01T10:03:00.000Z' } }],
    });

    const { rows } = await read();

    expect(rows[0]).toMatchObject({
      kind: 'autopilot',
      state: 'unfinished',
      inFlightCall: { objectApiName: 'Account', rows: 3 },
      takeBack: {
        command: { tool: 'sync', words: ['--remove', file, '--target', 'TGT', '--sweep-list'] },
      },
    });
  });

  it('says nothing more of one whose records were deleted, and names among those not tracked one with no file alone', async () => {
    runFile(journal, 'autopilot-runs', 'sandforge-autopilot-1', target, accounts, {
      removal: { removalLeft: [] },
    });
    const removed = autopilotEntry({ operationId: 'sandforge-autopilot-1' });
    // Made before 1.96.0, or its file deleted since: what it created is known by its entry alone.
    const older = autopilotEntry({ id: 'b', operationId: 'sandforge-autopilot-0' });

    const { rows, notTracked } = await read({ trail: [removed, older] });

    expect(rows).toEqual([]);
    expect(notTracked).toHaveLength(1);
  });

  it('leaves out one whose file went once its records were deleted, and names what is left of one dropped before', async () => {
    const line = (runId: string, left: object[]): string =>
      `${JSON.stringify({
        runId,
        targetOrgId: ORG,
        startedAt: '2026-12-03T15:00:00.000Z',
        droppedAt: '2026-12-20T15:00:00.000Z',
        left,
      })}\n`;
    writeFileSync(
      join(journal, 'autopilot-runs-dropped.ndjson'),
      line('settled', []) + line('held', [{ objectApiName: 'Contact', count: 2 }]),
    );
    const objects = ['Account', 'Contact'].map((objectApiName) => ({
      objectApiName,
      created: 3,
      updated: 0,
      deleted: 0,
      failed: 0,
    }));
    const settled = autopilotEntry({ operationId: 'settled' });
    const held = autopilotEntry({ id: 'b', operationId: 'held', objects });

    const { notTracked } = await read({ trail: [settled, held] });

    expect(notTracked).toMatchObject([{ objects: [{ objectApiName: 'Contact', created: 3 }] }]);
  });
});

describe('readOrgInventory: what no store keeps, and what does not read', () => {
  it('names an Autopilot copy with no run file, with the dry run of a cleanup of its day', async () => {
    const entry = autopilotEntry();

    const { notTracked } = await read({ trail: [entry, { ...entry, id: 'b', orgId: OTHER }] });

    expect(notTracked).toEqual([
      {
        module: 'autopilot',
        surface: 'cli',
        at: '2026-12-03T15:00:00.000Z',
        objects: [{ objectApiName: 'Account', created: 3 }],
        hint: {
          tool: 'cleanup',
          words: ['--target', 'TGT', '--since', '2026-12-03', '--objects', 'Account', '--dry-run'],
        },
      },
    ]);
  });

  it('names a store that does not read by its folder and a word, and reads the others', async () => {
    runFile(journal, 'seed-runs', 'seed-1', { targetOrgId: ORG, targetOrganizationId: ORG }, [
      ['Account', [fakeId('001', 1)]],
    ]);
    const folder = join(journal, 'env', organizationKey(ORG), 'broken');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'state.json'), '{ not json');

    const inventory = await read();

    expect(inventory.rows.map((row) => row.runId)).toEqual(['seed-1']);
    expect(inventory.unread).toEqual([
      { store: 'env', folder: join(journal, 'env'), reason: 'does not parse' },
    ]);
  });

  it('names the journals and the removal plans of clones once one of them does not read, whose org it cannot tell', async () => {
    const runs = join(journal, 'forge-runs');
    mkdirSync(runs, { recursive: true });
    const text = readFileSync(writtenBy1951('stoppedClone'), 'utf8').replace(
      '"targetOrgId":"',
      '"targetOrgId":7,"was":"',
    );
    writeFileSync(join(runs, 'sandforge-clone-later.ndjson'), text);
    const ofPanel = join(storage, 'forge-runs');
    mkdirSync(ofPanel, { recursive: true });
    writeFileSync(join(ofPanel, 'panel-later.ndjson'), text);
    const plans = readFileSync(writtenBy1951('removalPlans'), 'utf8');
    writeFileSync(
      join(storage, REMOVAL_PLANS_FILE),
      plans.replace('"status":"success"', '"status":"settled"'),
    );

    const { unread } = await read({ panelStorage: storage });

    expect(unread).toEqual(
      expect.arrayContaining([
        { store: 'forge-runs', folder: runs, reason: 'does not parse' },
        { store: 'forge-runs', folder: ofPanel, reason: 'does not parse' },
        {
          store: 'forge-removal-plans',
          folder: storage,
          reason: expect.stringContaining('status'),
        },
      ]),
    );
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'names a run file this user may not read by its code',
    async () => {
      const file = runFile(
        journal,
        'seed-runs',
        'shut',
        { targetOrgId: ORG, targetOrganizationId: ORG },
        [['Account', [fakeId('001', 1)]]],
      );
      chmodSync(file, 0o000);

      const { unread } = await read();

      expect(unread).toEqual([
        { store: 'seed-runs', folder: join(journal, 'seed-runs'), reason: 'EACCES' },
      ]);
    },
  );
});

describe('readOrgInventory: Frozen loads of a sas it does not read', () => {
  const loadedInto = (folder: string): void =>
    indexLoad(journal, {
      organizationId: ORG,
      sas: sasMarkOf(folder),
      startedAt: '2026-12-03T07:59:00.000Z',
      endedAt: '2026-12-03T08:00:00.000Z',
    });

  it('says a load of this machine is kept in another sas, and lists it once that sas is named', async () => {
    const other = join(dir, 'another sas');
    frozenLoad(other, ORG, { 'ref-1': fakeId('001', 1) });
    loadedInto(other);

    const without = await read();
    const named = await read({ sasDirs: [sas, other] });

    expect(without.rows).toEqual([]);
    expect(without.unread).toEqual([
      expect.objectContaining({
        store: 'sas',
        loads: { folders: 1, lastAt: '2026-12-03T08:00:00.000Z' },
      }),
    ]);
    expect(JSON.stringify(without.unread)).not.toContain('another sas');
    expect(named.unread).toEqual([]);
    expect(named.rows).toMatchObject([
      { kind: 'frozen', objects: [{ objectApiName: 'Account', left: 1 }] },
    ]);
  });

  it('says it of a sas it was given that is gone, which can no longer tell what its loads created', async () => {
    const gone = join(dir, 'gone');
    loadedInto(gone);

    expect((await read({ sasDirs: [sas, gone] })).unread).toHaveLength(1);
  });

  it('says it of the panel’s loads by their entries, and never of those of before a refresh', async () => {
    const entry = (over: Partial<AuditLogEntry>): AuditLogEntry => ({
      id: 'load-1',
      action: 'frozen_load',
      module: 'frozen',
      timestamp: '2026-12-03T08:00:00.000Z',
      outcome: 'success',
      details: { sas: sasMarkOf(join(dir, 'of the panel')) },
      ...over,
    });

    expect((await read({ trail: [entry({ orgId: ORG })] })).unread).toHaveLength(1);
    expect(
      (await read({ trail: [entry({ orgId: 'panel-entry-1', orgAlias: 'TGT' })] })).unread,
    ).toHaveLength(1);
    expect((await read({ trail: [entry({ orgId: FORMER, orgAlias: 'TGT' })] })).unread).toEqual([]);
  });

  it('counts a load of an environment under it, or gone with it, never as one not read', async () => {
    envSeeded(journal, ORG, 'demo', 'unused', 'destroyed', { sas: 'frozen/claims' });
    const stateDir = join(journal, 'env', organizationKey(ORG), 'demo');
    loadedInto(join(stateDir, 'frozen', 'claims'));

    expect((await read()).unread).toEqual([]);
  });
});

describe('readOrgInventory: reads, and writes nothing', () => {
  /** Every file and folder under the test's folder, with its bytes, its mode and when it was modified. */
  function snapshot(): Map<string, string> {
    const seen = new Map<string, string>();
    const walk = (at: string): void => {
      for (const entry of readdirSync(at, { withFileTypes: true })) {
        const path = join(at, entry.name);
        const info = statSync(path);
        seen.set(
          path,
          `${info.mode}:${info.mtimeMs}:${entry.isFile() ? readFileSync(path, 'base64') : 'dir'}`,
        );
        if (entry.isDirectory()) walk(path);
      }
    };
    walk(dir);
    return seen;
  }

  it('leaves the stores’ bytes, modes and dates as they were', async () => {
    runFile(journal, 'seed-runs', 'seed-1', { targetOrgId: ORG, targetOrganizationId: ORG }, [
      ['Account', [fakeId('001', 1)]],
    ]);
    runFile(
      storage,
      'sync-runs',
      'panel-1',
      { targetOrgId: ORG },
      [['Account', [fakeId('001', 2)]]],
      { ended: false },
    );
    await cloneRan(journal, 'clone-1', ORG, [['Account', fakeId('001', 3)]]);
    // A journal a closed window left in the panel's storage, which the Forge page takes in as it lists.
    const journals = nodeRunJournal(storage);
    await journals.begin('left-over', ORG, new Date('2026-12-02T09:00:00.000Z'));
    const store = journals.open('left-over');
    store.beginPart(new Date('2026-12-02T09:00:00.000Z'));
    store.setMapping('created', fakeId('001', 904), fakeId('001', 4), 'Account');
    store.close();
    frozenLoad(sas, ORG, { 'ref-1': fakeId('001', 5) });
    usersRun(journal, ORG, 1, [{ id: fakeId('0Pa', 1), what: 'permissionSet' }]);
    muteJournal(leases, ORG, [
      { runId: 'dead', pid: A_THIRD_PID, live: false, created: [fakeId('0Pa', 2)] },
    ]);
    writeFileSync(join(leases, `${ORG.slice(0, 15)}-${'005000000000002'}.json`), '{ not json');
    // Folders an earlier version left open, which the stores' own listings shut.
    if (process.platform !== 'win32') {
      for (const folder of [
        join(journal, 'seed-runs'),
        join(storage, 'sync-runs'),
        join(journal, 'forge-runs'),
      ]) {
        chmodSync(folder, 0o755);
      }
    }
    const before = snapshot();

    const inventory = await read({ panelStorage: storage });

    expect(inventory.rows.length).toBeGreaterThanOrEqual(6);
    expect(snapshot()).toEqual(before);
  });
});

describe('inProductionOrg', () => {
  const target = { targetOrgId: ORG, targetOrganizationId: ORG };
  const sending = { sending: { object: 'Task', rows: 20, at: '2026-12-01T10:02:00.000Z' } };
  const takeBacks = (held: HeldInventory): Record<string, unknown> =>
    Object.fromEntries(held.rows.map((row) => [row.runId, row.takeBack]));

  it('gives no line of a removal a production org refuses, and keeps the page of a run of the panel', async () => {
    runFile(storage, 'autopilot-runs', 'panel-copy', target, [['Account', [fakeId('001', 1)]]]);
    runFile(storage, 'sync-runs', 'panel-sync', target, [['Contact', [fakeId('003', 1)]]]);
    const held = await read({ panelStorage: storage });
    expect(linesRefusedInProduction(held)).toBe(true);

    const there = inProductionOrg(held);

    expect(takeBacks(there)).toEqual({
      'panel-copy': { none: 'production' },
      'panel-sync': { page: 'sync', none: 'production' },
    });
    // What was left is counted all the same.
    expect(there.rows.map((row) => row.objects)).toEqual(held.rows.map((row) => row.objects));
    expect(linesRefusedInProduction(there)).toBe(false);
  });

  it('keeps the listing of what the user of a run cut short created then, which deletes nothing', async () => {
    const cut = runFile(storage, 'autopilot-runs', 'cut', target, [], {
      ended: false,
      lines: [sending],
    });
    const both = runFile(
      storage,
      'autopilot-runs',
      'both',
      target,
      [['Account', [fakeId('001', 1)]]],
      { ended: false, lines: [sending] },
    );

    const there = inProductionOrg(await read({ panelStorage: storage }));

    const listing = (file: string): object => ({
      command: { tool: 'sync', words: ['--remove', file, '--target', 'TGT', '--sweep-list'] },
      none: 'production',
    });
    expect(takeBacks(there)).toEqual({ cut: listing(cut), both: listing(both) });
  });

  it('leaves a run of the panel that only wrote values over to its page, which gives them back there', async () => {
    const held = await read();
    const row = {
      kind: 'sync' as const,
      module: 'sync',
      runId: 'over',
      state: 'ended' as const,
      objects: [],
      restoreLeft: 2,
      takeBack: { page: 'sync' as const },
      ids: new Map(),
    };

    expect(inProductionOrg({ ...held, rows: [row] }).rows).toEqual([row]);
  });

  it('keeps the line of what a command line wrote in an org the panel takes for a production one: the command typed that org as it ran, and does so again', async () => {
    const accounts: Array<[string, string[]]> = [['Account', [fakeId('001', 1)]]];
    const files = [
      ['seed', runFile(journal, 'seed-runs', 'sandforge-seed-1', target, accounts)],
      ['sync', runFile(journal, 'sync-runs', 'sandforge-sync-1', target, accounts)],
      ['autopilot', runFile(journal, 'autopilot-runs', 'sandforge-autopilot-1', target, accounts)],
    ] as const;

    const { rows } = inProductionOrg(await read(), { heldFor: true });

    expect(new Map(rows.map((row) => [row.module, row.takeBack]))).toEqual(
      new Map(
        files.map(([module, file]) => [
          module,
          {
            command: {
              tool: module === 'seed' ? 'seed' : 'sync',
              words: ['--remove', file, '--target', 'TGT', '--preview'],
            },
          },
        ]),
      ),
    );
  });

  it('leaves a run at work, and one of before a refresh, as they are', async () => {
    runFile(journal, 'seed-runs', 'before', { targetOrgId: FORMER, targetOrganizationId: FORMER }, [
      ['Account', [fakeId('001', 1)]],
    ]);
    const held = await read({}, org({ formerOrganizationIds: [FORMER] }));

    expect(linesRefusedInProduction(held)).toBe(false);
    expect(takeBacks(inProductionOrg(held))).toEqual({ before: { none: 'beforeRefresh' } });
  });
});

describe('readOrgInventory: a run filed under the name it was given', () => {
  it('gives as the target the name the run was given, which its removal takes alone, and never prints a username', async () => {
    // A file of before files named the Organization Id is refused under any
    // other name: the line of a run given a username, or of an org renamed
    // since, was one no removal takes.
    const accounts: Array<[string, string[]]> = [['Account', [fakeId('001', 1)]]];
    runFile(journal, 'seed-runs', 'alias', { targetOrgId: 'TGT' }, accounts);
    runFile(journal, 'seed-runs', 'user', { targetOrgId: 'admin@example.com.test' }, accounts);

    const { rows } = await read({}, org({ names: ['TGT', 'admin@example.com.test'] }));

    const targets = Object.fromEntries(
      rows.map((row) => {
        const words = row.takeBack.command?.words ?? [];
        return [row.runId, words[words.indexOf('--target') + 1]];
      }),
    );
    expect(targets).toEqual({ alias: 'TGT', user: '<username>' });
  });
});

describe('publicInventoryOf', () => {
  it('leaves the ids of the records behind, and keeps the counts', async () => {
    runFile(journal, 'seed-runs', 'seed-1', { targetOrgId: ORG, targetOrganizationId: ORG }, [
      ['Account', [fakeId('001', 1)]],
    ]);
    const held = await read();

    const sent = publicInventoryOf(held);

    expect(held.rows[0]?.ids.get('Account')).toEqual([fakeId('001', 1)]);
    expect(JSON.stringify(sent)).not.toContain(fakeId('001', 1));
    expect(sent.rows[0]?.objects).toEqual([{ objectApiName: 'Account', left: 1 }]);
  });
});

describe('readOrgInventory: the copies this machine keeps', () => {
  it('counts none of a snapshot whose records are gone: it holds no value of the org', async () => {
    const inventory = await read({
      localCopies: {
        organizationIds: [ORG],
        copies: [
          { kind: 'snapshot', id: 'cli-op-1', objects: ['Contact'] },
          { kind: 'snapshot', id: 'cli-op-2', objects: ['Contact', 'Lead'], recordsGone: ['Lead'] },
          {
            kind: 'snapshot',
            id: 'cli-op-3',
            objects: ['Contact'],
            recordsGone: ['Contact'],
            nothingLeft: true,
          },
        ],
        unread: [],
      },
    });

    expect(publicInventoryOf(inventory).localCopies).toMatchObject({ snapshots: 2, backups: 0 });
  });
});

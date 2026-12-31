import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  factCombinations,
  MEMORY_ORG_USER,
  type MemoryChild,
  type MemoryOrgFacts,
  type MemoryRow,
} from '../../test/memoryRemovalOrg.js';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg.js';
import { paced } from '../../test/runnerPace.js';
import { removeRunRecords } from '../forge/ForgeRunRemoval.js';
import {
  restoreOverwrites,
  type BackupReader,
  type SyncRestoreOutcome,
} from '../sync/SyncRunRestore.js';
import { undeleteRunDeletions, type SyncUndeleteOutcome } from '../sync/SyncRunUndelete.js';
import {
  openCheckpointStore,
  type CheckpointFolder,
  type OrgCheckpointStore,
  type OrgLock,
} from './OrgCheckpointStore.js';
import {
  openRewindJournal,
  readRewindJournal,
  rewoundObjects,
  undoPlansOf,
} from './rewindJournal.js';
import { KEPT_IN_BIN_WORDS } from '../../core/removal/recycleBin.js';
import { compositeReader } from './compositeQueries.js';
import { relationshipsOf, undoEstimate, type EstimatedObject } from './rewindEstimate.js';
import { changesInComposites } from './rewindOthers.js';
import { heldInPlaceOrder, undoRewind, type UndoRewindOutcome } from './undoRewind.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * Undo, on the memory org the bricks run on, of a rewind made of the bricks
 * a rewind goes through: its journal opened before it writes, its deletions
 * named, then the removal of what was created since, which in its sweep
 * brings back what was deleted since — the children that come back with it
 * named first — and gives back what was changed since, each update's values
 * kept first. The org's clock is this machine's, moved by the test.
 *
 * The org before the rewind, as a colleague left it since the checkpoint:
 * - A1 renamed; A2 renamed, then deleted with its contact C2;
 * - N1 created with its contact N1c, and NC created;
 * - R made to report to NC instead of BOSS.
 * The rewind gives A1 and R their checkpoint values back, brings A2 back
 * with C2 and gives A2 its own, and deletes NC and N1, N1c going with N1: as
 * the rewind's plan has it, a record created since under a parent it deletes
 * is not sent on its own, for one deleted alone whose parent goes after it
 * the org keeps in the bin for good.
 */

const ORG_ID = '00D000000000001AAA';
const COLLEAGUE = '005000000000003AAA';
const AUTOMATED_PROCESS = '005000000000002AAA';
const SNAPSHOT = 'op-1792700000000';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const A1 = id('001', 1);
const A2 = id('001', 2);
const N1 = id('001', 3);
const C2 = id('003', 2);
const N1C = id('003', 3);
const NC = id('003', 4);
const BOSS = id('003', 5);
const R = id('003', 6);

const LONG_AGO = Date.parse('2026-10-01T09:00:00.000Z');
/** T0 and T1, the checkpoint's start and end, on the org's clock. */
const T0 = Date.parse('2026-10-22T14:05:12.731Z');
const T1 = T0 + 70_000;
/** When the colleague worked, after the checkpoint. */
const SINCE = Date.parse('2026-10-22T14:20:00.000Z');
/** When the rewind's first pass began. */
const TR = Date.parse('2026-10-22T15:00:00.250Z');

const CHILDREN: Record<string, MemoryChild[]> = {
  Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
  // A lookup the org clears when the record it names is deleted.
  Contact: [{ childSObject: 'Contact', field: 'ReportsToId' }],
};

/** The checkpoint's objects, children first, and the fields its snapshot holds. */
const OBJECTS: EstimatedObject[] = [
  {
    objectApiName: 'Contact',
    records: 5,
    fields: ['Id', 'SystemModstamp', 'LastName', 'AccountId', 'ReportsToId'],
  },
  { objectApiName: 'Account', records: 2, fields: ['Id', 'SystemModstamp', 'Name'] },
];
const READ_ORDER = [
  { objectApiName: 'Contact', readOrder: 0 },
  { objectApiName: 'Account', readOrder: 1 },
];

/** The checkpoint's snapshot: the values at T0 of what the rewind gives back. */
const AT_T0: Record<string, Array<Record<string, unknown>>> = {
  Account: [
    { Id: A1, Name: 'A1 at the checkpoint' },
    { Id: A2, Name: 'A2 at the checkpoint' },
  ],
  Contact: [{ Id: R, LastName: 'R', AccountId: null, ReportsToId: BOSS }],
};
const snapshot: BackupReader = {
  batches: async (operationId, objectApiName, size) => {
    const rows = operationId === SNAPSHOT ? AT_T0[objectApiName] : undefined;
    if (!rows) return null;
    return {
      async *[Symbol.asyncIterator]() {
        for (let at = 0; at < rows.length; at += size) yield rows.slice(at, at + size);
      },
    };
  },
};

/** What the org holds, live and in the bin, of what a test compares: no stamp. */
interface OrgState {
  live: Record<string, unknown[]>;
  bin: Record<string, unknown[]>;
}

function stateOf(org: MemoryRestoreOrg): OrgState {
  const pick = (row: MemoryRow): Record<string, unknown> => ({
    Id: row.Id,
    Name: row.Name ?? null,
    LastName: row.LastName ?? null,
    AccountId: row.AccountId ?? null,
    ReportsToId: row.ReportsToId ?? null,
  });
  const sorted = (rows: MemoryRow[]): unknown[] =>
    rows.map(pick).sort((a, b) => String(a.Id).localeCompare(String(b.Id)));
  return {
    live: { Account: sorted(org.all('Account')), Contact: sorted(org.all('Contact')) },
    bin: { Account: sorted(org.inBin('Account')), Contact: sorted(org.inBin('Contact')) },
  };
}

/** How far the org's clock is ahead of this machine's, a test setting the machine's right or wrong. */
let orgAheadMs = 0;

/** The org before the rewind: see the module's comment. */
function orgBeforeTheRewind(
  facts: Partial<MemoryOrgFacts> = {},
  children: Record<string, MemoryChild[]> = CHILDREN,
): MemoryRestoreOrg {
  vi.setSystemTime(LONG_AGO);
  orgAheadMs = 0;
  const org = new MemoryRestoreOrg(children, { now: () => Date.now() + orgAheadMs, facts });
  org.add('Account', { Id: A1, Name: 'A1 at the checkpoint' });
  org.add('Account', { Id: A2, Name: 'A2 at the checkpoint' });
  org.add('Contact', { Id: C2, LastName: 'C2', AccountId: A2 });
  org.add('Contact', { Id: BOSS, LastName: 'Boss' });
  org.add('Contact', { Id: R, LastName: 'R', ReportsToId: BOSS });
  vi.setSystemTime(SINCE);
  org.edit('Account', A1, { Name: 'A1 since' }, COLLEAGUE);
  org.edit('Account', A2, { Name: 'A2 since' }, COLLEAGUE);
  org.trash('Account', A2, COLLEAGUE);
  org.add('Account', { Id: N1, Name: 'N1' });
  org.add('Contact', { Id: N1C, LastName: 'N1c', AccountId: N1 });
  org.add('Contact', { Id: NC, LastName: 'NC' });
  org.edit('Contact', R, { ReportsToId: NC }, COLLEAGUE);
  return org;
}

/** The calls to the org a stop is counted in. */
const CALLS = new Set([
  'query',
  'queryAll',
  'queryMore',
  'queryDeleted',
  'request',
  'update',
  'destroy',
  'undelete',
  'serverTime',
  'userId',
  'describe',
  'describeGlobal',
]);

/**
 * The org, stopped once it has answered `calls` calls: the signal is aborted
 * as the last of them goes, and the bricks stop before their next one.
 */
function stoppedAfter(
  org: MemoryRestoreOrg,
  calls: number,
  controller: AbortController,
): { org: MemoryRestoreOrg; sent: () => number } {
  let sent = 0;
  const stopping = new Proxy(org, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value !== 'function') return value;
      const call = value as (...args: unknown[]) => unknown;
      if (typeof property !== 'string' || !CALLS.has(property)) return call.bind(target);
      return (...args: unknown[]) => {
        sent++;
        const answer = call.apply(target, args);
        if (sent >= calls) controller.abort();
        return answer;
      };
    },
  });
  return { org: stopping, sent: () => sent };
}

const made: string[] = [];
const held: OrgLock[] = [];
let store: OrgCheckpointStore;
let lock: OrgLock;
let checkpoints = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const dir = mkdtempSync(join(tmpdir(), 'sandforge-undo-'));
  made.push(dir);
  const opened = openCheckpointStore({
    root: join(dir, 'checkpoints'),
    locksDir: join(dir, 'locks'),
  });
  if (!('store' in opened)) throw new Error(`refused: ${opened.refusal.reason}`);
  store = opened.store;
  const taken = store.lock(ORG_ID, 'rewind');
  if (!('lock' in taken)) throw new Error('the org’s lock is held');
  lock = taken.lock;
  held.push(lock);
});

afterEach(() => {
  for (const taken of held.splice(0)) taken.release();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A checkpoint's folder of its own, as its take makes it. */
function checkpointFolder(): Promise<CheckpointFolder> {
  checkpoints++;
  return store.create(ORG_ID, `ck-20261022-140512-${checkpoints.toString(36).padStart(4, '0')}`);
}

/**
 * One pass of the rewind, its journal opened first (a new one, or the one of
 * a pass stopped part way): whether it went through. Stopped, it keeps what
 * its removal answered unless `dies`, which leaves the journal as a process
 * killed after its last call would.
 */
async function rewindPass(
  folder: CheckpointFolder,
  org: MemoryRestoreOrg,
  options: {
    signal?: AbortSignal;
    dies?: boolean;
    undeleted?: () => void;
    /** The fields the checkpoint compares, by object: each of the snapshot's unless told. */
    fields?: Record<string, string[]>;
    /**
     * Name C2 beside A2, the parent it comes back with, as a rewind's journal
     * names what its undo sends back to the bin with its parent.
     */
    parentNamed?: true;
  } = {},
): Promise<boolean> {
  const { signal } = options;
  const tr = new Date().toISOString();
  const journal = await openRewindJournal({
    folder,
    lock,
    startedAt: tr,
    userId: MEMORY_ORG_USER,
    automatedProcessUserId: AUTOMATED_PROCESS,
  });
  try {
    const state = (await journal.read()).rewind;
    const plan = [
      { objectApiName: 'Contact', ids: [NC] },
      { objectApiName: 'Account', ids: [N1] },
    ];
    const bringBack = [{ objectApiName: 'Account', ids: [A2] }];
    let undeleted: SyncUndeleteOutcome | undefined;
    let restored: SyncRestoreOutcome | undefined;
    await journal.deleting(plan);
    const outcome = await removeRunRecords(org, plan, {
      runStartedAt: new Date(T1),
      runEndedAt: new Date(tr),
      includeChanged: false,
      ...(state.removalStamps ? { removalStamps: state.removalStamps } : {}),
      ...(state.removalSpans ? { removalSpans: state.removalSpans } : {}),
      sweep: async () => {
        // The removal read its records: the rewind writes some seconds after
        // it read the org.
        vi.setSystemTime(Date.now() + 20_000);
        await journal.withParent('Contact', [C2], options.parentNamed ? [A2] : undefined);
        undeleted = await undeleteRunDeletions({
          org,
          plan: bringBack,
          undelete: journal.bringingBack(bringBack, (ids) => org.undelete(ids)),
          stampsFor: () => true,
          ...(signal ? { signal } : {}),
        });
        if (undeleted.cancelled || signal?.aborted) return undeleted.wrote;
        options.undeleted?.();
        restored = await restoreOverwrites({
          org,
          plan: [
            { objectApiName: 'Account', backup: SNAPSHOT, ids: [A1, A2] },
            { objectApiName: 'Contact', backup: SNAPSHOT, ids: [R] },
          ],
          backups: snapshot,
          changedAfter: tr,
          ownWriters: [MEMORY_ORG_USER, AUTOMATED_PROCESS],
          fields: options.fields ?? {
            Account: ['Name'],
            Contact: ['LastName', 'AccountId', 'ReportsToId'],
          },
          includeChanged: false,
          keep: journal.keep,
          ...(state.removalStamps ? { stamps: state.removalStamps } : {}),
          ...(signal ? { signal } : {}),
        });
        return undeleted.wrote || restored.wrote;
      },
      ...(signal ? { signal } : {}),
    });
    if (options.dies && signal?.aborted) return false;
    await journal.deleted(outcome);
    await journal.removal({
      removalStamps: { ...undeleted?.stamps, ...restored?.stamps, ...outcome.stamps },
      ...(outcome.span ? { removalSpans: [outcome.span] } : {}),
    });
    if (outcome.cancelled || undeleted?.cancelled || restored?.cancelled || signal?.aborted) {
      return false;
    }
    await journal.end(orgAheadMs);
    return true;
  } finally {
    await journal.close();
  }
}

/** The rewind, through to the end, a pass a minute after the one before. */
async function rewound(folder: CheckpointFolder, org: MemoryRestoreOrg): Promise<string> {
  vi.setSystemTime(TR);
  if (!(await rewindPass(folder, org))) throw new Error('the rewind did not go through');
  return onlyRewindOf(folder);
}

/** The one rewind a checkpoint's folder holds the journal of. */
function onlyRewindOf(folder: CheckpointFolder): string {
  const rewinds = readdirSync(folder.rewindsDir);
  expect(rewinds).toHaveLength(1);
  return rewinds[0];
}

function undo(
  folder: CheckpointFolder,
  rewindId: string,
  org: MemoryRestoreOrg,
  signal?: AbortSignal,
): Promise<UndoRewindOutcome> {
  return undoRewind({
    folder,
    rewindId,
    lock,
    objects: READ_ORDER,
    org,
    own: [MEMORY_ORG_USER, AUTOMATED_PROCESS],
    undelete: (ids) => org.undelete(ids),
    readsChanges: changesInComposites(compositeReader(org)),
    ...(signal ? { signal } : {}),
  });
}

describe('undoRewind, on the memory org', () => {
  it(
    'returns the org to how it was before the rewind under every hypothesis the probes left about stamps, cascades and cleared lookups',
    async () => {
      // An undelete makes its user the last modifier, as probed live: the undo
      // tells a colleague's change made during the rewind by it, and a record
      // brought back under another's name would read as theirs.
      const combinations = factCombinations([
        'deleteStamps',
        'childDeletedAloneStays',
        'clearedLookupRestamps',
        'undeleteRestoresLookups',
      ]);
      expect(combinations).toHaveLength(16);
      for (const facts of combinations) {
        const org = orgBeforeTheRewind(facts);
        const before = stateOf(org);
        const folder = await checkpointFolder();
        const rewindId = await rewound(folder, org);
        expect(stateOf(org)).not.toEqual(before);

        vi.setSystemTime(TR + 10 * 60_000);
        const outcome = await undo(folder, rewindId, org);

        expect({ facts, state: stateOf(org) }).toEqual({ facts, state: before });
        expect({ facts, status: outcome.status }).toEqual({ facts, status: 'success' });
      }
    },
    paced(60_000),
  );

  it('brings back what the rewind deleted, gives back what it wrote over and sends back to the bin what it brought back, each counted', async () => {
    const org = orgBeforeTheRewind();
    const folder = await checkpointFolder();
    const rewindId = await rewound(folder, org);

    vi.setSystemTime(TR + 10 * 60_000);
    const outcome = await undo(folder, rewindId, org);

    expect(outcome.planned).toEqual({ remove: 2, bringBack: 2, giveBack: 3 });
    expect(outcome.deleted.map(({ objectApiName, deleted }) => [objectApiName, deleted])).toEqual([
      ['Contact', 1],
      ['Account', 1],
    ]);
    expect(
      outcome.undeleted.map(({ objectApiName, undeleted }) => [objectApiName, undeleted]),
    ).toEqual([
      ['Account', 1],
      ['Contact', 1],
    ]);
    // N1c came back with N1, which the rewind deleted it with.
    expect(org.all('Contact').map((row) => row.Id)).toContain(N1C);
    expect(
      outcome.restored.map(({ objectApiName, restored }) => [objectApiName, restored]),
    ).toEqual([
      ['Account', 2],
      ['Contact', 1],
    ]);
    // R names NC again, which the undo brought back before it gave R its value.
    expect(org.all('Contact').find((row) => row.Id === R)?.ReportsToId).toBe(NC);
    expect(outcome.residual).toEqual([]);
    expect(outcome.notes).toEqual([]);
  });

  it(
    'returns the org to how it was before the rewind from a rewind stopped at any of its calls, then taken up again on its journal',
    async () => {
      const counted = orgBeforeTheRewind();
      const counting = stoppedAfter(counted, Number.POSITIVE_INFINITY, new AbortController());
      await rewound(await checkpointFolder(), counting.org);
      const calls = counting.sent();
      expect(calls).toBeGreaterThan(15);

      for (let stopAt = 1; stopAt <= calls; stopAt++) {
        const org = orgBeforeTheRewind();
        const before = stateOf(org);
        const folder = await checkpointFolder();
        const controller = new AbortController();
        vi.setSystemTime(TR);
        const first = await rewindPass(folder, stoppedAfter(org, stopAt, controller).org, {
          signal: controller.signal,
        });
        if (!first) {
          vi.setSystemTime(TR + 60_000);
          expect({ stopAt, through: await rewindPass(folder, org) }).toEqual({
            stopAt,
            through: true,
          });
        }
        const rewindId = onlyRewindOf(folder);
        expect((await readRewindJournal(folder, rewindId)).passes).toHaveLength(first ? 1 : 2);

        vi.setSystemTime(TR + 10 * 60_000);
        const outcome = await undo(folder, rewindId, org);

        expect({ stopAt, state: stateOf(org) }).toEqual({ stopAt, state: before });
        expect({ stopAt, status: outcome.status }).toEqual({ stopAt, status: 'success' });
      }
    },
    paced(60_000),
  );

  it(
    'returns the org to how it was before the rewind from a rewind stopped, or killed, at any of its calls and never taken up',
    async () => {
      const counting = stoppedAfter(
        orgBeforeTheRewind(),
        Number.POSITIVE_INFINITY,
        new AbortController(),
      );
      await rewound(await checkpointFolder(), counting.org);
      const calls = counting.sent();

      for (const dies of [false, true]) {
        for (let stopAt = 1; stopAt <= calls; stopAt++) {
          const org = orgBeforeTheRewind();
          const before = stateOf(org);
          const folder = await checkpointFolder();
          const controller = new AbortController();
          vi.setSystemTime(TR);
          await rewindPass(folder, stoppedAfter(org, stopAt, controller).org, {
            signal: controller.signal,
            dies,
          });

          vi.setSystemTime(TR + 10 * 60_000);
          const outcome = await undo(folder, onlyRewindOf(folder), org);

          expect({ dies, stopAt, state: stateOf(org) }).toEqual({ dies, stopAt, state: before });
          expect({ dies, stopAt, status: outcome.status }).toEqual({
            dies,
            stopAt,
            status: 'success',
          });
        }
      }
    },
    paced(60_000),
  );

  it(
    'returns the org to how it was before the rewind from an undo stopped at any of its calls, then run again',
    async () => {
      const countingOrg = orgBeforeTheRewind();
      const countingFolder = await checkpointFolder();
      const countingRewind = await rewound(countingFolder, countingOrg);
      vi.setSystemTime(TR + 10 * 60_000);
      const counting = stoppedAfter(countingOrg, Number.POSITIVE_INFINITY, new AbortController());
      await undo(countingFolder, countingRewind, counting.org);
      const calls = counting.sent();
      expect(calls).toBeGreaterThan(10);

      for (let stopAt = 1; stopAt <= calls; stopAt++) {
        const org = orgBeforeTheRewind();
        const before = stateOf(org);
        const folder = await checkpointFolder();
        const rewindId = await rewound(folder, org);
        const controller = new AbortController();
        vi.setSystemTime(TR + 10 * 60_000);
        await undo(folder, rewindId, stoppedAfter(org, stopAt, controller).org, controller.signal);

        vi.setSystemTime(TR + 11 * 60_000);
        const again = await undo(folder, rewindId, org);

        expect({ stopAt, state: stateOf(org) }).toEqual({ stopAt, state: before });
        expect({ stopAt, status: again.status }).toEqual({ stopAt, status: 'success' });
      }
    },
    paced(60_000),
  );

  it('refuses, naming the lookup, never counting it gone, a record whose value from before names a record the org would not bring back', async () => {
    const org = orgBeforeTheRewind();
    const folder = await checkpointFolder();
    const rewindId = await rewound(folder, org);

    vi.setSystemTime(TR + 10 * 60_000);
    // NC stays in the bin: R, which the rewind made report to BOSS again, is
    // given back its manager from before, NC, and the org refuses it in the
    // words it refuses a record itself deleted.
    const outcome = await undoRewind({
      folder,
      rewindId,
      lock,
      objects: READ_ORDER,
      org,
      undelete: async (ids) => {
        const others = ids.filter((each) => each !== NC);
        const answers = others.length > 0 ? ((await org.undelete(others)) as unknown[]) : [];
        return ids.map((each) =>
          each === NC
            ? {
                id: NC,
                success: false,
                errors: [
                  { statusCode: 'UNDELETE_FAILED', message: 'Entity is not in the recycle bin' },
                ],
              }
            : answers[others.indexOf(each)],
        );
      },
    });

    expect(outcome.restored.find(({ objectApiName }) => objectApiName === 'Contact')).toEqual(
      expect.objectContaining({
        restored: 0,
        alreadyGone: 0,
        refused: 1,
        reasons: [
          'Contact.ReportsToId: the value from before is no longer taken ' +
            '(ENTITY_IS_DELETED: entity is deleted) — left as the run wrote it',
        ],
      }),
    );
    expect(org.all('Contact').find((row) => row.Id === R)?.ReportsToId).toBe(BOSS);
    expect(outcome.status).toBe('partial');
  });

  it('never names again, as still different, a record given back but for the field the org refused, whose words say why', async () => {
    const org = orgBeforeTheRewind();
    vi.setSystemTime(SINCE);
    org.edit('Contact', R, { LastName: 'R since' }, COLLEAGUE);
    const folder = await checkpointFolder();
    const rewindId = await rewound(folder, org);

    vi.setSystemTime(TR + 10 * 60_000);
    const update = org.update.bind(org);
    vi.spyOn(org, 'update').mockImplementation(async (objectApiName, records) => {
      const answers: unknown[] = [];
      for (const record of records) {
        if (record.ReportsToId === undefined || record.ReportsToId === null) {
          answers.push(...((await update(objectApiName, [record])) as unknown[]));
          continue;
        }
        const refused = {
          statusCode: 'FIELD_FILTER_VALIDATION_EXCEPTION',
          message: 'Value does not match filter criteria.',
          fields: ['ReportsToId'],
        };
        answers.push({ id: record.Id, success: false, errors: [refused] });
      }
      return answers;
    });
    const outcome = await undo(folder, rewindId, org);

    expect(org.all('Contact').find((row) => row.Id === R)).toMatchObject({
      LastName: 'R since',
      ReportsToId: BOSS,
    });
    expect(outcome.restored.find(({ objectApiName }) => objectApiName === 'Contact')).toEqual(
      expect.objectContaining({
        restored: 0,
        restoredWithout: 1,
        reasons: [
          'Contact.ReportsToId: the value from before is no longer taken ' +
            '(FIELD_FILTER_VALIDATION_EXCEPTION: Value does not match filter criteria.) ' +
            '— left as the run wrote it',
        ],
      }),
    );
    expect(outcome.residual).toEqual([]);
    expect(outcome.status).toBe('partial');
  });

  it('keeps what a colleague changed since the rewind as they made it, and counts it: the undo is partial', async () => {
    const org = orgBeforeTheRewind();
    const folder = await checkpointFolder();
    const rewindId = await rewound(folder, org);
    vi.setSystemTime(TR + 5 * 60_000);
    org.edit('Account', A1, { Name: 'A1 by the colleague, after the rewind' }, COLLEAGUE);
    org.edit('Contact', C2, { LastName: 'C2 by the colleague, after the rewind' }, COLLEAGUE);

    vi.setSystemTime(TR + 10 * 60_000);
    const outcome = await undo(folder, rewindId, org);

    expect(org.all('Account').find((row) => row.Id === A1)?.Name).toBe(
      'A1 by the colleague, after the rewind',
    );
    // C2 came back with A2 and was changed since: it stays, and so does A2,
    // which it depends on.
    expect(org.all('Contact').find((row) => row.Id === C2)?.LastName).toBe(
      'C2 by the colleague, after the rewind',
    );
    expect(org.all('Account').map((row) => row.Id)).toContain(A2);
    expect(outcome.restored.find((object) => object.objectApiName === 'Account')).toMatchObject({
      restored: 1,
      keptChanged: 1,
    });
    expect(outcome.deleted.find((object) => object.objectApiName === 'Contact')).toMatchObject({
      deleted: 0,
      keptChanged: 1,
    });
    expect(outcome.status).toBe('partial');
  });

  it('undoes a rewind made while this machine’s clock ran late, once it was set right', async () => {
    // Its journal dates the writes by that clock, five minutes before the org
    // did: read by the clock as it is now, every record it wrote over looked
    // changed since, and the undo left them.
    const org = orgBeforeTheRewind();
    const before = stateOf(org);
    const folder = await checkpointFolder();
    orgAheadMs = 5 * 60_000;
    const rewindId = await rewound(folder, org);

    orgAheadMs = 0;
    vi.setSystemTime(TR + 10 * 60_000);
    const outcome = await undo(folder, rewindId, org);

    expect(outcome.restored.map(({ keptChanged }) => keptChanged ?? 0)).toEqual([0, 0]);
    expect(stateOf(org)).toEqual(before);
    expect(outcome.status).toBe('success');
  });

  it('keeps a colleague’s change made after a rewind this machine’s clock dated too late', async () => {
    // Five minutes early, that clock dated the rewind's writes after the
    // change made two minutes behind them, which the undo then wrote over.
    const org = orgBeforeTheRewind();
    const folder = await checkpointFolder();
    orgAheadMs = -5 * 60_000;
    const rewindId = await rewound(folder, org);
    orgAheadMs = 0;
    vi.setSystemTime(TR - 2 * 60_000);
    org.edit('Account', A1, { Name: 'A1 by the colleague, after the rewind' }, COLLEAGUE);

    vi.setSystemTime(TR + 10 * 60_000);
    const outcome = await undo(folder, rewindId, org);

    expect(org.all('Account').find((row) => row.Id === A1)?.Name).toBe(
      'A1 by the colleague, after the rewind',
    );
    expect(outcome.status).toBe('partial');
  });

  it.each([
    ['ahead of', 5 * 60_000],
    ['behind', -5 * 60_000],
  ])(
    'keeps a colleague’s change, and takes back the rest, when a read of a clock that runs five minutes %s this machine’s fails',
    async (_, ahead) => {
      for (let failing = 1; failing <= 4; failing++) {
        const org = orgBeforeTheRewind();
        const folder = await checkpointFolder();
        orgAheadMs = ahead;
        const rewindId = await rewound(folder, org);
        vi.setSystemTime(TR + 2 * 60_000);
        org.edit('Account', A1, { Name: 'A1 by the colleague, after the rewind' }, COLLEAGUE);

        vi.setSystemTime(TR + 10 * 60_000);
        let read = 0;
        const serverTime = org.serverTime.bind(org);
        vi.spyOn(org, 'serverTime').mockImplementation(async () => {
          read++;
          if (read === failing) throw new Error('read ECONNRESET');
          return serverTime();
        });
        const outcome = await undo(folder, rewindId, org);

        expect(org.all('Account').find((row) => row.Id === A1)?.Name).toBe(
          'A1 by the colleague, after the rewind',
        );
        expect(org.all('Contact').find((row) => row.Id === R)?.ReportsToId).toBe(NC);
        expect(outcome.restored.map(({ keptChanged }) => keptChanged ?? 0)).toEqual([1, 0]);
        expect(outcome.status).toBe('partial');
      }
    },
  );

  it('takes along to the bin, with what the rewind brought back, what the org created under it in answer while the rewind ran', async () => {
    const org = orgBeforeTheRewind();
    const folder = await checkpointFolder();
    const answered = id('003', 7);
    vi.setSystemTime(TR);
    const through = await rewindPass(folder, org, {
      undeleted: () => {
        // An Apex trigger after undelete opens a contact under the account,
        // and the rewind goes on writing for a while after it.
        org.add('Contact', { Id: answered, LastName: 'Opened by a trigger', AccountId: A2 });
        vi.setSystemTime(Date.now() + 30_000);
      },
    });
    expect(through).toBe(true);

    vi.setSystemTime(TR + 10 * 60_000);
    const outcome = await undo(folder, onlyRewindOf(folder), org);

    expect(outcome.status).toBe('success');
    expect(org.inBin('Account').map((row) => row.Id)).toContain(A2);
    expect(org.all('Contact').map((row) => row.Id)).not.toContain(answered);
  });

  it('keeps what came back with a record the rewind brought back once someone hung a record under it since, and the record it came back with: read below, as a removal reads what came with its records', async () => {
    // A contact's campaign members go with it, as an account's contacts do.
    const member = id('00v', 1);
    const org = orgBeforeTheRewind(
      {},
      {
        ...CHILDREN,
        Contact: [
          ...CHILDREN.Contact,
          { childSObject: 'CampaignMember', field: 'ContactId', cascadeDelete: true },
        ],
      },
    );
    const folder = await checkpointFolder();
    vi.setSystemTime(TR);
    expect(await rewindPass(folder, org, { parentNamed: true })).toBe(true);
    const rewindId = onlyRewindOf(folder);
    // C2 came back with A2, and goes back to the bin with it; a colleague
    // adds it to a campaign since.
    const plans = await undoPlansOf(folder, rewindId, READ_ORDER);
    expect(plans.goesWithParent.count).toBe(1);
    await plans.dispose();
    vi.setSystemTime(TR + 5 * 60_000);
    org.add('CampaignMember', { Id: member, ContactId: C2, CreatedById: COLLEAGUE });

    vi.setSystemTime(TR + 10 * 60_000);
    const outcome = await undo(folder, rewindId, org);

    // Sent back to the bin, A2 took C2 along, and the member with it, unsaid.
    expect(org.all('CampaignMember').map((row) => row.Id)).toEqual([member]);
    expect(org.all('Contact').map((row) => row.Id)).toContain(C2);
    expect(org.all('Account').map((row) => row.Id)).toContain(A2);
    expect(outcome.deleted.find((object) => object.objectApiName === 'Account')).toMatchObject({
      deleted: 0,
      keptDependents: 1,
      heldBy: ['Contact', 'CampaignMember'],
    });
    expect(outcome.status).toBe('partial');
  });

  it('gives back a record whose lookup its undelete put back on a field the checkpoint does not compare: the org dated it anew as the undo’s user, the undo’s doing and no change since the rewind (F35)', async () => {
    // R renamed since, and made to report to NC: the rewind gives its name
    // back and leaves the lookup it does not compare; NC's delete clears it.
    // The undo brings NC back, the org puts the lookup back on R and dates R
    // anew, and the undo gives R its name from before.
    for (const facts of factCombinations(['clearedLookupRestamps'])) {
      expect(facts.undeleteRestoresLookups).toBe(true);
      const org = orgBeforeTheRewind(facts);
      org.edit('Contact', R, { LastName: 'R since' }, COLLEAGUE);
      const before = stateOf(org);
      const folder = await checkpointFolder();
      vi.setSystemTime(TR);
      const through = await rewindPass(folder, org, {
        fields: { Account: ['Name'], Contact: ['LastName', 'AccountId'] },
      });
      expect(through).toBe(true);
      expect(org.all('Contact').find((row) => row.Id === R)).toMatchObject({
        LastName: 'R',
        ReportsToId: null,
      });

      vi.setSystemTime(TR + 10 * 60_000);
      const outcome = await undo(folder, onlyRewindOf(folder), org);

      expect({ facts, state: stateOf(org) }).toEqual({ facts, state: before });
      expect({ facts, status: outcome.status }).toEqual({ facts, status: 'success' });
      expect(outcome.restored.find((object) => object.objectApiName === 'Contact')).toMatchObject({
        restored: 1,
        keptChanged: 0,
      });
    }
  });

  it('keeps a record its own user changed between the rewind and the undo, before the undo’s undeletes began, as they made it', async () => {
    const org = orgBeforeTheRewind();
    org.edit('Contact', R, { LastName: 'R since' }, COLLEAGUE);
    const folder = await checkpointFolder();
    vi.setSystemTime(TR);
    await rewindPass(folder, org, {
      fields: { Account: ['Name'], Contact: ['LastName', 'AccountId'] },
    });
    // Someone signed in as the user SandForge connects as renames R again.
    vi.setSystemTime(TR + 5 * 60_000);
    org.edit('Contact', R, { LastName: 'R by a tester' }, MEMORY_ORG_USER);

    vi.setSystemTime(TR + 10 * 60_000);
    const outcome = await undo(folder, onlyRewindOf(folder), org);

    expect(org.all('Contact').find((row) => row.Id === R)?.LastName).toBe('R by a tester');
    expect(outcome.status).toBe('partial');
    expect(outcome.restored.find((object) => object.objectApiName === 'Contact')).toMatchObject({
      keptChanged: 1,
    });
  });

  it('names what still differs once given back: a field the org’s automation set again on save, by who last changed it', async () => {
    const org = orgBeforeTheRewind();
    const folder = await checkpointFolder();
    const rewindId = await rewound(folder, org);
    const update = org.update.bind(org);
    vi.spyOn(org, 'update').mockImplementation(async (objectApiName, records) => {
      const answer = await update(objectApiName, records);
      // A flow that runs on update names the account again.
      if (objectApiName === 'Account' && records.some((record) => record.Id === A1)) {
        org.edit('Account', A1, { Name: 'Named by a flow' }, AUTOMATED_PROCESS);
      }
      return answer;
    });

    vi.setSystemTime(TR + 10 * 60_000);
    const outcome = await undo(folder, rewindId, org);

    expect(outcome.residual).toEqual([
      { objectApiName: 'Account', count: 1, ids: [A1], by: { [AUTOMATED_PROCESS]: 1 } },
    ]);
    expect(outcome.status).toBe('partial');
  });

  it('says written, and not read back, a value given back in an encrypted field the user of the undo reads masked: nobody set it again', async () => {
    const org = orgBeforeTheRewind();
    org.edit('Account', A1, { Secret__c: '222334444' }, COLLEAGUE);
    org.changeSchema('Account', [
      { name: 'Name', label: 'Account Name', type: 'string' },
      { name: 'Secret__c', label: 'Secret', type: 'encryptedstring' },
    ]);
    const [a1, a2] = AT_T0.Account;
    const rows = [
      { ...a1, Secret__c: '111223333' },
      { ...a2, Secret__c: null },
    ];
    const atCheckpoint = snapshot.batches.bind(snapshot);
    vi.spyOn(snapshot, 'batches').mockImplementation(async (operationId, objectApiName, size) =>
      objectApiName === 'Account'
        ? {
            async *[Symbol.asyncIterator]() {
              yield rows;
            },
          }
        : atCheckpoint(operationId, objectApiName, size),
    );
    const folder = await checkpointFolder();
    vi.setSystemTime(TR);
    // The user of the rewind reads the field in clear.
    const passed = await rewindPass(folder, org, {
      fields: { Account: ['Name', 'Secret__c'], Contact: ['LastName', 'AccountId', 'ReportsToId'] },
    });
    expect(passed).toBe(true);

    // That of the undo reads it masked.
    org.add('UserPermissionAccess', {
      Id: '0Pp000000000001AAA',
      PermissionsViewEncryptedData: false,
    });
    const query = org.query.bind(org);
    vi.spyOn(org, 'query').mockImplementation(async (...asked) => {
      const answer = await query(...asked);
      const records = answer.records.map((row) =>
        typeof row.Secret__c === 'string'
          ? { ...row, Secret__c: `XXXXX${row.Secret__c.slice(-4)}` }
          : row,
      );
      return { ...answer, records };
    });
    vi.setSystemTime(TR + 10 * 60_000);
    const outcome = await undo(folder, onlyRewindOf(folder), org);

    expect(org.all('Account').find((row) => row.Id === A1)?.Secret__c).toBe('222334444');
    expect(outcome.residual).toEqual([]);
    expect(outcome.status).toBe('success');
    expect(outcome.notes).toContain(
      '1 Account record(s) the undo gave back were written, not read back: the user SandForge ' +
        'connects as lacks View Encrypted Data and reads Secret__c masked, so nothing here ' +
        'tells what the org holds there now.',
    );
    expect(outcome.notes.join(' ')).not.toContain('4444');
  });

  /** What the describes of the two objects say, as an estimate reads them. */
  const relationshipsIn = async (org: Pick<MemoryRestoreOrg, 'describe'>) =>
    new Map(
      await Promise.all(
        ['Account', 'Contact'].map(
          async (name) => [name, relationshipsOf(await org.describe(name))] as const,
        ),
      ),
    );

  it('sends the org exactly what its estimate counts from the journal, the guard, the limits and the automation read apart', async () => {
    const org = orgBeforeTheRewind();
    const folder = await checkpointFolder();
    const rewindId = await rewound(folder, org);
    const relationships = await relationshipsIn(org);
    const plans = await undoPlansOf(folder, rewindId, READ_ORDER);
    const estimate = undoEstimate({
      objects: OBJECTS,
      rewound: rewoundObjects(plans),
      automationRequests: 0,
      relationships,
    });
    await plans.dispose();
    const actFixed = undoEstimate({ objects: OBJECTS, rewound: [], automationRequests: 0 });
    const sentBefore = org.requests + org.soapCalls;

    vi.setSystemTime(TR + 10 * 60_000);
    const outcome = await undo(folder, rewindId, org);

    expect(outcome.status).toBe('success');
    expect(org.requests + org.soapCalls - sentBefore).toBe(
      estimate.apiRequests - actFixed.apiRequests,
    );
    expect(estimate.records).toBe(2 + 2 + 3);
  });

  it('sends exactly what its estimate counts when what came back with a record goes back to the bin with it, read below as it goes', async () => {
    // A contact's campaign members go with it: the undo reads them under the
    // contact that came back with the account it sends back to the bin.
    const children = {
      ...CHILDREN,
      Contact: [
        ...CHILDREN.Contact,
        { childSObject: 'CampaignMember', field: 'ContactId', cascadeDelete: true },
      ],
    };
    const org = orgBeforeTheRewind({}, children);
    const folder = await checkpointFolder();
    vi.setSystemTime(TR);
    expect(await rewindPass(folder, org, { parentNamed: true })).toBe(true);
    const rewindId = onlyRewindOf(folder);
    const relationships = await relationshipsIn(org);
    const plans = await undoPlansOf(folder, rewindId, READ_ORDER);
    const estimate = undoEstimate({
      objects: OBJECTS,
      rewound: rewoundObjects(plans),
      along: plans.goesWithParent.objects,
      automationRequests: 0,
      relationships,
    });
    const without = undoEstimate({
      objects: OBJECTS,
      rewound: rewoundObjects(plans),
      automationRequests: 0,
      relationships,
    });
    await plans.dispose();
    const actFixed = undoEstimate({ objects: OBJECTS, rewound: [], automationRequests: 0 });
    const sentBefore = org.requests + org.soapCalls;

    vi.setSystemTime(TR + 10 * 60_000);
    const outcome = await undo(folder, rewindId, org);

    expect(outcome.status).toBe('success');
    expect(org.requests + org.soapCalls - sentBefore).toBe(
      estimate.apiRequests - actFixed.apiRequests,
    );
    // Its members read under it: the contact is described either way, by the
    // removal of what goes along, or for what giving it back dates anew.
    expect(estimate.apiRequests - without.apiRequests).toBe(1);
  });

  it.each([
    ['does not say the org’s clock', undefined],
    ['says the org’s clock', 0],
  ])(
    'sends no removal for a rewind that brought nothing back, and gives back 2,000 records a call, as its estimate counts, from a journal that %s',
    async (_, ahead) => {
      vi.setSystemTime(LONG_AGO);
      const org = new MemoryRestoreOrg(CHILDREN, { now: () => Date.now() });
      const accounts = Array.from({ length: 2_001 }, (_, n) => id('001', 100 + n));
      for (const account of accounts)
        org.add('Account', { Id: account, Name: 'Before the rewind' });
      const folder = await checkpointFolder();
      vi.setSystemTime(TR);
      const journal = await openRewindJournal({
        folder,
        lock,
        startedAt: new Date().toISOString(),
        userId: MEMORY_ORG_USER,
      });
      for (let at = 0; at < accounts.length; at += 200) {
        const batch = accounts.slice(at, at + 200);
        await journal.keep(
          'Account',
          batch.map((account) => ({ Id: account, Name: 'Before the rewind' })),
        );
        for (const account of batch) org.edit('Account', account, { Name: 'At the checkpoint' });
      }
      await journal.end(ahead);
      await journal.close();
      const plans = await undoPlansOf(folder, journal.rewindId, READ_ORDER);
      const estimate = undoEstimate({
        objects: OBJECTS,
        rewound: rewoundObjects(plans),
        automationRequests: 0,
        relationships: await relationshipsIn(org),
      });
      await plans.dispose();
      const actFixed = undoEstimate({ objects: OBJECTS, rewound: [], automationRequests: 0 });
      const sentBefore = org.requests + org.soapCalls;
      const soapBefore = org.soapCalls;

      vi.setSystemTime(TR + 10 * 60_000);
      const outcome = await undo(folder, journal.rewindId, org);

      expect(outcome.status).toBe('success');
      expect(org.all('Account').every((row) => row.Name === 'Before the rewind')).toBe(true);
      expect(org.requests + org.soapCalls - sentBefore).toBe(
        estimate.apiRequests - actFixed.apiRequests,
      );
      // The clock once, which its writes are held to; no removal read the user.
      expect(org.soapCalls - soapBefore).toBe(1);
    },
  );

  it('gives back the values the records it deleted held in place before those records come back, and sends exactly what its estimate counts', async () => {
    vi.setSystemTime(LONG_AGO);
    const org = new MemoryRestoreOrg(CHILDREN, { now: () => Date.now() });
    // The org refuses an account's name while a contact names the account.
    org.heldByChildren.push({
      objectApiName: 'Account',
      fields: ['Name'],
      childSObject: 'Contact',
      field: 'AccountId',
      statusCode: 'FIELD_INTEGRITY_EXCEPTION',
      message: 'The name is held by its contacts',
    });
    org.add('Account', { Id: A1, Name: 'At the checkpoint' });
    org.add('Account', { Id: A2, Name: 'A2 at the checkpoint' });
    vi.setSystemTime(SINCE);
    org.edit('Account', A1, { Name: 'Before the rewind' }, COLLEAGUE);
    org.add('Contact', { Id: N1C, LastName: 'Created since', AccountId: A1 });
    org.edit('Account', A2, { Name: 'A2 before the rewind' }, COLLEAGUE);
    const before = stateOf(org);
    const folder = await checkpointFolder();
    // The rewind: the contact deleted, then the account given back its name.
    vi.setSystemTime(TR);
    const journal = await openRewindJournal({
      folder,
      lock,
      startedAt: new Date().toISOString(),
      userId: MEMORY_ORG_USER,
    });
    await journal.heldInPlace('Account', ['Contact'], [A1]);
    await journal.keep('Account', [
      { Id: A1, Name: 'Before the rewind' },
      { Id: A2, Name: 'A2 before the rewind' },
    ]);
    org.edit('Account', A2, { Name: 'A2 at the checkpoint' });
    await journal.deleting([{ objectApiName: 'Contact', ids: [N1C] }]);
    org.trash('Contact', N1C);
    await journal.deleted({ left: async function* () {} });
    org.edit('Account', A1, { Name: 'At the checkpoint' });
    await journal.end(0);
    await journal.close();
    const plans = await undoPlansOf(folder, journal.rewindId, READ_ORDER);
    const order = heldInPlaceOrder(plans);
    expect({ bringFirst: order.bringFirst, bringAfter: order.bringAfter }).toEqual({
      bringFirst: [],
      bringAfter: ['Contact'],
    });
    expect([A1, A2].map((key) => order.held(key.slice(0, 15)))).toEqual([true, false]);
    const estimate = undoEstimate({
      objects: OBJECTS,
      rewound: rewoundObjects(plans),
      automationRequests: 0,
      relationships: await relationshipsIn(org),
    });
    await plans.dispose();
    const actFixed = undoEstimate({ objects: OBJECTS, rewound: [], automationRequests: 0 });
    const sentBefore = org.requests + org.soapCalls;

    vi.setSystemTime(TR + 10 * 60_000);
    const outcome = await undo(folder, journal.rewindId, org);

    expect(outcome.status).toBe('success');
    expect(stateOf(org)).toEqual(before);
    expect(outcome.restored).toEqual([
      expect.objectContaining({ objectApiName: 'Account', planned: 2, restored: 2, refused: 0 }),
    ]);
    expect(org.requests + org.soapCalls - sentBefore).toBe(
      estimate.apiRequests - actFixed.apiRequests,
    );
  });

  /** A rewind that deleted `deleted` as `trash` does it in the org, its journal through. */
  async function rewoundDeleting(
    deleted: Array<{ objectApiName: string; ids: string[] }>,
    trash: () => void,
    along: Array<{ objectApiName: string; pairs: Array<{ id: string; parent: string }> }> = [],
  ): Promise<{ folder: CheckpointFolder; rewindId: string }> {
    const folder = await checkpointFolder();
    vi.setSystemTime(TR);
    const journal = await openRewindJournal({
      folder,
      lock,
      startedAt: new Date().toISOString(),
      userId: MEMORY_ORG_USER,
    });
    await journal.deleting(deleted);
    for (const { objectApiName, pairs } of along) await journal.goingAlong(objectApiName, pairs);
    trash();
    await journal.deleted({ left: async function* () {} });
    await journal.end(0);
    await journal.close();
    vi.setSystemTime(TR + 10 * 60_000);
    return { folder, rewindId: journal.rewindId };
  }

  it('counts brought back, never refused, a contact the org answered not in the recycle bin as its account was still there, once the account brought it back: the objects’ order sent the contact first', async () => {
    vi.setSystemTime(LONG_AGO);
    const org = new MemoryRestoreOrg(CHILDREN, { now: () => Date.now() });
    org.add('Account', { Id: N1, Name: 'N1' });
    org.add('Contact', { Id: N1C, LastName: 'N1c', AccountId: N1 });
    const before = stateOf(org);
    const { folder, rewindId } = await rewoundDeleting(
      [
        { objectApiName: 'Account', ids: [N1] },
        { objectApiName: 'Contact', ids: [N1C] },
      ],
      () => org.trash('Account', N1),
    );

    // Contacts read after accounts, as an org with person accounts orders
    // them: brought back parents first, the contact goes first.
    const outcome = await undoRewind({
      folder,
      rewindId,
      lock,
      objects: [
        { objectApiName: 'Account', readOrder: 0 },
        { objectApiName: 'Contact', readOrder: 1 },
      ],
      org,
      undelete: (ids) => org.undelete(ids),
    });

    expect(outcome.undeleted).toEqual([
      expect.objectContaining({
        objectApiName: 'Contact',
        planned: 1,
        undeleted: 1,
        alreadyBack: 0,
        refused: 0,
        reasons: [],
      }),
      expect.objectContaining({ objectApiName: 'Account', undeleted: 1, refused: 0 }),
    ]);
    expect(outcome.status).toBe('success');
    expect(stateOf(org)).toEqual(before);
    expect(outcome.notes).toEqual([]);
  });

  it('asks what became of the calls of an undo killed before it once, before its first undelete: afterwards, what they left could be its own doing', async () => {
    vi.setSystemTime(LONG_AGO);
    const org = new MemoryRestoreOrg(CHILDREN, { now: () => Date.now() });
    org.add('Account', { Id: N1, Name: 'N1' });
    org.add('Contact', { Id: N1C, LastName: 'N1c', AccountId: N1 });
    const { folder, rewindId } = await rewoundDeleting(
      [
        { objectApiName: 'Account', ids: [N1] },
        { objectApiName: 'Contact', ids: [N1C] },
      ],
      () => org.trash('Account', N1),
    );
    const order: string[] = [];

    await undoRewind({
      folder,
      rewindId,
      lock,
      objects: [
        { objectApiName: 'Account', readOrder: 0 },
        { objectApiName: 'Contact', readOrder: 1 },
      ],
      org: Object.assign(org, { earlierDone: async () => void order.push('asked') }),
      undelete: (ids) => {
        order.push('undelete');
        return org.undelete(ids);
      },
    });

    expect(order[0]).toBe('asked');
    expect(order).toContain('undelete');
  });

  it('names with words that say why a record the org answered not in the recycle bin that stays there: deleted on its own before its account, Salesforce keeps it for good', async () => {
    vi.setSystemTime(LONG_AGO);
    const org = new MemoryRestoreOrg(CHILDREN, { now: () => Date.now() });
    org.add('Account', { Id: N1, Name: 'N1' });
    org.add('Contact', { Id: N1C, LastName: 'N1c', AccountId: N1 });
    const { folder, rewindId } = await rewoundDeleting(
      [
        { objectApiName: 'Contact', ids: [N1C] },
        { objectApiName: 'Account', ids: [N1] },
      ],
      () => {
        org.trash('Contact', N1C);
        org.trash('Account', N1);
      },
    );

    const outcome = await undo(folder, rewindId, org);

    expect(outcome.undeleted).toEqual([
      expect.objectContaining({ objectApiName: 'Account', undeleted: 1, refused: 0 }),
      expect.objectContaining({
        objectApiName: 'Contact',
        undeleted: 0,
        alreadyBack: 0,
        refused: 1,
        reasons: [KEPT_IN_BIN_WORDS],
      }),
    ]);
    expect(outcome.status).toBe('partial');
    expect(org.inBin('Contact').map((row) => row.Id)).toEqual([N1C]);
  });

  it('tells, before its first undelete, what comes back with a record it brings back, which it never names to the org', async () => {
    vi.setSystemTime(LONG_AGO);
    const org = new MemoryRestoreOrg(CHILDREN, { now: () => Date.now() });
    org.add('Account', { Id: N1, Name: 'N1' });
    org.add('Contact', { Id: N1C, LastName: 'N1c', AccountId: N1 });
    const { folder, rewindId } = await rewoundDeleting(
      [{ objectApiName: 'Account', ids: [N1] }],
      () => org.trash('Account', N1),
      [{ objectApiName: 'Contact', pairs: [{ id: N1C, parent: N1 }] }],
    );
    const calls: string[] = [];

    await undoRewind({
      folder,
      rewindId,
      lock,
      objects: READ_ORDER,
      org,
      undelete: (ids) => {
        calls.push(`undelete ${ids.join()}`);
        return org.undelete(ids);
      },
      alongside: async (ids) => void calls.push(`alongside ${ids.join()}`),
    });

    expect(calls).toEqual([`alongside ${N1C}`, `undelete ${N1}`]);
    expect(org.all('Contact').map((row) => row.Id)).toEqual([N1C]);
  });

  describe('says the org is as it was before the rewind', () => {
    /** An undo whose bring-back of NC, and of R's manager with it, the org refuses. */
    const undoRefusedNC = (folder: CheckpointFolder, rewindId: string, org: MemoryRestoreOrg) =>
      undoRewind({
        folder,
        rewindId,
        lock,
        objects: READ_ORDER,
        org,
        undelete: async (ids) => {
          const others = ids.filter((each) => each !== NC);
          const answers = others.length > 0 ? ((await org.undelete(others)) as unknown[]) : [];
          const errors = [{ statusCode: 'UNABLE_TO_LOCK_ROW', message: 'unable to lock' }];
          return ids.map((each) =>
            each === NC ? { id: NC, success: false, errors } : answers[others.indexOf(each)],
          );
        },
      });

    it('once each value it gave back was read again, and not when that read failed', async () => {
      for (const failing of [false, true]) {
        const org = orgBeforeTheRewind();
        const folder = await checkpointFolder();
        const rewindId = await rewound(folder, org);
        const query = org.query.bind(org);
        vi.spyOn(org, 'query').mockImplementation(async (soql, ...rest) => {
          if (failing && /^SELECT Id, LastModifiedById, .* FROM Account WHERE Id IN/.test(soql)) {
            throw new Error('the connection was cut');
          }
          return query(soql, ...rest);
        });

        vi.setSystemTime(TR + 10 * 60_000);
        const outcome = await undo(folder, rewindId, org);

        expect(outcome.status).toBe('success');
        expect(outcome.notes.some((note) => note.includes('the connection was cut'))).toBe(failing);
        expect(outcome.takenBackWhole).toBe(failing ? undefined : true);
      }
    });

    it('at the undo that takes back what one before it could not, unless what that one gave back had changed again', async () => {
      for (const flow of [false, true]) {
        const org = orgBeforeTheRewind();
        const folder = await checkpointFolder();
        const rewindId = await rewound(folder, org);
        const update = org.update.bind(org);
        let running = flow;
        vi.spyOn(org, 'update').mockImplementation(async (objectApiName, records) => {
          const answer = await update(objectApiName, records);
          if (running && objectApiName === 'Account' && records.some(({ Id }) => Id === A1)) {
            org.edit('Account', A1, { Name: 'Named by a flow' }, AUTOMATED_PROCESS);
          }
          return answer;
        });

        vi.setSystemTime(TR + 10 * 60_000);
        const first = await undoRefusedNC(folder, rewindId, org);
        running = false;
        vi.setSystemTime(TR + 11 * 60_000);
        const second = await undo(folder, rewindId, org);

        expect(first.status).toBe('partial');
        expect(first.takenBackWhole).toBeUndefined();
        expect(second.status).toBe('success');
        expect(second.takenBackWhole).toBe(flow ? undefined : true);
      }
    });
  });

  it('gives back, of a record written over by two passes, the values it held before the first', async () => {
    vi.setSystemTime(LONG_AGO);
    const org = new MemoryRestoreOrg(CHILDREN, { now: () => Date.now() });
    org.add('Account', { Id: A1, Name: 'Before the rewind' });
    const folder = await checkpointFolder();
    vi.setSystemTime(TR);
    const first = await openRewindJournal({
      folder,
      lock,
      startedAt: new Date().toISOString(),
      userId: MEMORY_ORG_USER,
    });
    await first.keep('Account', [{ Id: A1, Name: 'Before the rewind' }]);
    org.edit('Account', A1, { Name: 'At the checkpoint' });
    await first.close();
    // Between the stop and the resume, a colleague changes it; the second
    // pass writes over that too.
    vi.setSystemTime(TR + 60_000);
    org.edit('Account', A1, { Name: 'Between the two passes' }, COLLEAGUE);
    vi.setSystemTime(TR + 2 * 60_000);
    const resumed = await openRewindJournal({
      folder,
      lock,
      startedAt: new Date().toISOString(),
      userId: MEMORY_ORG_USER,
    });
    await resumed.keep('Account', [{ Id: A1, Name: 'Between the two passes' }]);
    org.edit('Account', A1, { Name: 'At the checkpoint' });
    await resumed.end();
    await resumed.close();

    vi.setSystemTime(TR + 10 * 60_000);
    const outcome = await undo(folder, resumed.rewindId, org);

    expect(resumed.rewindId).toBe(first.rewindId);
    expect(org.all('Account')[0].Name).toBe('Before the rewind');
    expect(outcome.status).toBe('success');
  });

  it('sends nothing for a rewind that wrote nothing, and ends a success', async () => {
    const org = orgBeforeTheRewind();
    const folder = await checkpointFolder();
    vi.setSystemTime(TR);
    const journal = await openRewindJournal({
      folder,
      lock,
      startedAt: new Date().toISOString(),
      userId: MEMORY_ORG_USER,
    });
    await journal.end(0);
    await journal.close();
    const sentBefore = org.requests + org.soapCalls;

    const outcome = await undo(folder, journal.rewindId, org);

    expect(outcome.status).toBe('success');
    expect(org.requests + org.soapCalls).toBe(sentBefore);
    expect((await readRewindJournal(folder, journal.rewindId)).undos).toMatchObject([
      { status: 'success' },
    ]);
  });

  it('stops before its first write when asked of an object the user may not delete, and keeps nothing of it', async () => {
    const org = orgBeforeTheRewind();
    const folder = await checkpointFolder();
    const rewindId = await rewound(folder, org);
    const after = stateOf(org);
    org.undeletable.add('Account');

    vi.setSystemTime(TR + 10 * 60_000);
    const outcome = await undoRewind({
      folder,
      rewindId,
      lock,
      objects: READ_ORDER,
      org,
      undelete: (ids) => org.undelete(ids),
      onUndeletable: async () => false,
    });

    expect(outcome).toMatchObject({ status: 'cancelled', stoppedForUndeletable: true });
    expect(stateOf(org)).toEqual(after);
    expect((await readRewindJournal(folder, rewindId)).undos).toEqual([]);
  });

  it('sends nothing under the lock of another org', async () => {
    const org = orgBeforeTheRewind();
    const folder = await checkpointFolder();
    const rewindId = await rewound(folder, org);
    const other = store.lock('00D000000000002AAA', 'undo');
    if (!('lock' in other)) throw new Error('the org’s lock is held');
    held.push(other.lock);
    const sentBefore = org.requests + org.soapCalls;

    await expect(
      undoRewind({
        folder,
        rewindId,
        lock: other.lock,
        objects: READ_ORDER,
        org,
        undelete: (ids) => org.undelete(ids),
      }),
    ).rejects.toMatchObject({ code: 'invalid' });
    expect(org.requests + org.soapCalls).toBe(sentBefore);
  });
});

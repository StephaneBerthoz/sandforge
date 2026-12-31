import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { SaveOutcome } from '../../core/common/existingRecordMatch.js';
import { changedAsItWrote } from '../../core/engine/changedAsItWrote.js';
import { inItsOwnRun } from '../../core/engine/runStop.js';
import { MEMORY_ORG_USER } from '../../test/memoryRemovalOrg.js';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg.js';
import { readRunFile } from '../sync/SyncRunCreations.js';
import { previewSyncRun, removeSyncRun } from '../sync/SyncRunRemoval.js';
import { runCallsNow } from '../sync/unansweredCalls.js';
import {
  AUTOPILOT_RUNS_DIR,
  AutopilotRunKeeper,
  autopilotRuns,
  earlierAutopilotCopies,
  type AutopilotRunStart,
} from './autopilotRuns.js';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const written = (id: string): SaveOutcome => ({ id, success: true, errors: [] });
const refused = (): SaveOutcome => ({ id: '', success: false, errors: ['REQUIRED_FIELD_MISSING'] });

/** Rows of a call, each with a name of its own. */
const contacts = (count: number) =>
  Array.from({ length: count }, (_, n) => ({ LastName: `Copied ${n + 1}` }));

const store = () => {
  const folder = mkdtempSync(join(tmpdir(), 'autopilot-runs-'));
  return { folder, runs: autopilotRuns(folder) };
};
const start = (over: Partial<AutopilotRunStart> = {}): AutopilotRunStart => ({
  runId: 'run-1',
  sourceOrgId: '00D000000000001AAA',
  targetOrgId: 'tgt-org',
  targetOrganizationId: '00D000000000002AAA',
  ...over,
});
const pair = (over: { source?: string; target?: string } = {}) => ({
  source: '00D000000000001AAA',
  target: '00D000000000002AAA',
  takeBack: (runId: string, sweeps: boolean) => `${sweeps ? 'sweep' : 'delete'} ${runId}`,
  ...over,
});
const all = async (_object: string, ids: readonly string[]): Promise<number> => ids.length;

describe('AutopilotRunKeeper', () => {
  it('names a call before it goes, then what it created, a refused record left out', async () => {
    const { runs } = store();
    const keeper = new AutopilotRunKeeper(runs, start());
    let atTheCall: ReturnType<typeof readRunFile>;

    await keeper.insert('Contact', contacts(2), async () => {
      atTheCall = readRunFile(readFileSync(keeper.file, 'utf8'));
      return [written(fakeId('003', 1)), refused()];
    });
    await keeper.end({ status: 'partial' });

    // A window closed under the call leaves a file that says so.
    expect(atTheCall?.inFlight).toMatchObject({ objectApiName: 'Contact', rows: 2 });
    expect(readRunFile(readFileSync(keeper.file, 'utf8'))).toMatchObject({
      created: [{ objectApiName: 'Contact', ids: [fakeId('003', 1)] }],
      end: { status: 'partial' },
    });
  });

  it('keeps what knows the rows of a call by while it is out, no value of them, and nothing once it answered', async () => {
    const { runs } = store();
    const keeper = new AutopilotRunKeeper(runs, start());
    const printsFile = runs.printsPathOf('run-1');
    let atTheCall = '';

    await keeper.insert('Contact', contacts(2), async () => {
      atTheCall = readFileSync(printsFile, 'utf8');
      return [written(fakeId('003', 1)), written(fakeId('003', 2))];
    });
    await keeper.end({ status: 'success' });

    expect(JSON.parse(atTheCall)).toMatchObject({
      calls: [{ object: 'Contact', fields: ['LastName'], shapes: [{ of: [0] }] }],
    });
    expect(atTheCall).not.toContain('Copied');
    expect(existsSync(printsFile)).toBe(false);
  });

  it('says who the run writes as, which a run killed in its first call is swept by', async () => {
    const { runs } = store();
    const keeper = new AutopilotRunKeeper(runs, start());

    keeper.runUser(fakeId('005', 7));
    await keeper.insert('Contact', contacts(1), async () => [written(fakeId('003', 1))]);
    await keeper.end({ status: 'success' });

    expect((await runs.list())[0]?.runUserId).toBe(fakeId('005', 7));
  });

  it('keeps what someone had changed of its records before it updated them', async () => {
    const { runs } = store();
    const keeper = new AutopilotRunKeeper(runs, start());
    const before = [
      { id: fakeId('003', 1), at: '2026-12-01T10:00:30.000Z', by: fakeId('005', 42) },
    ];
    const found = { objectApiName: 'Contact', records: 0, by: [], before };

    await keeper.insert('Contact', contacts(1), async () => [written(fakeId('003', 1))]);
    keeper.changedBefore(found);
    await keeper.end({ status: 'success' });

    expect((await runs.list())[0]?.changedBefore).toEqual([found]);
  });

  it('names a call whose answer was lost once it was out, and none that never reached the org', async () => {
    const { runs } = store();
    const keeper = new AutopilotRunKeeper(runs, start());
    const lost = Object.assign(new Error('read ECONNRESET'), {
      name: 'FetchError',
      type: 'system',
      code: 'ECONNRESET',
    });
    const refusedWhole = Object.assign(new Error('session expired'), {
      errorCode: 'INVALID_SESSION_ID',
    });

    await expect(keeper.insert('Lead', contacts(5), () => Promise.reject(lost))).rejects.toBe(lost);
    await expect(
      keeper.insert('Case', contacts(3), () => Promise.reject(refusedWhole)),
    ).rejects.toBe(refusedWhole);
    await keeper.end({ status: 'failure' });

    const run = readRunFile(readFileSync(keeper.file, 'utf8'));
    expect(run?.brokenCalls).toEqual([{ objectApiName: 'Lead', rows: 5, at: expect.any(String) }]);
  });

  it('names the record someone changed while a call of the run waited for the connection to come back, which its removal leaves', async () => {
    const { runs } = store();
    const [theirs, ours] = [fakeId('001', 1), fakeId('001', 2)];
    const keeper = await inItsOwnRun(async () => {
      const kept = new AutopilotRunKeeper(runs, start());
      await kept.insert('Account', contacts(2), async () => [written(theirs), written(ours)]);
      changedAsItWrote('Account', [theirs]);
      await kept.end({ status: 'success' });
      return kept;
    });

    expect(readRunFile(readFileSync(keeper.file, 'utf8'))?.changedAsItWrote).toEqual([theirs]);
  });

  it('says why its file took nothing, and stops no call for it', async () => {
    const { folder, runs } = store();
    // A file where the runs' folder goes: nothing can be written under it.
    writeFileSync(join(folder, AUTOPILOT_RUNS_DIR), '');
    const keeper = new AutopilotRunKeeper(runs, start());

    const outcomes = await keeper.insert('Lead', contacts(1), async () => [
      written(fakeId('00Q', 1)),
    ]);

    expect(outcomes).toEqual([written(fakeId('00Q', 1))]);
    expect(await keeper.end({ status: 'success' })).toEqual(expect.any(String));
  });
});

describe('an Autopilot run killed during an update of the records it created, then removed', () => {
  const COLLEAGUE = '005000000000077AAA';
  const ACCOUNT = fakeId('001', 1);
  const CONTACTS = [1, 2, 3, 4, 5].map((n) => fakeId('003', n));
  const reports = CONTACTS.slice(1).map((Id) => ({ Id, ReportsToId: CONTACTS[0] }));
  let org: MemoryRestoreOrg;

  const wait = (seconds: number): void => void vi.setSystemTime(Date.now() + seconds * 1_000);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-03-02T09:00:00.000Z') });
    org = new MemoryRestoreOrg({
      Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** The org writes `rows`, as the run's user unless told. */
  const saves = (rows: ReadonlyArray<Record<string, unknown>>, by = MEMORY_ORG_USER): void => {
    for (const row of rows) {
      const at = new Date().toISOString();
      const held = org.all('Contact').find(({ Id }) => Id === row.Id);
      Object.assign(held ?? {}, row, {
        LastModifiedDate: at,
        LastModifiedById: by,
        SystemModstamp: at,
      });
    }
  };

  /** An account and its five contacts, then the call that fills in whom four report to, or `sent` alone, never answered. */
  async function killed(sent = reports): Promise<ReturnType<typeof store>['runs']> {
    const { runs } = store();
    const keeper = new AutopilotRunKeeper(runs, start());
    const inserted = async (object: string, ids: readonly string[]): Promise<void> => {
      await keeper.insert(
        object,
        ids.map((_, n) => ({ Name: `${object} ${n}` })),
        async () => {
          for (const Id of ids) {
            org.add(object, {
              Id,
              CreatedById: MEMORY_ORG_USER,
              LastModifiedById: MEMORY_ORG_USER,
              ...(object === 'Contact' ? { AccountId: ACCOUNT, ReportsToId: null } : {}),
            });
          }
          return ids.map(written);
        },
      );
    };
    await inserted('Account', [ACCOUNT]);
    await inserted('Contact', CONTACTS);
    wait(60);
    await new Promise<void>((gone) => {
      void keeper.update('Contact', sent, () => {
        gone();
        return new Promise(() => undefined);
      });
    });
    wait(15);
    saves(sent);
    return runs;
  }

  /** The preview's count of what changed since, then what the removal leaves in the org. */
  async function removed(runs: ReturnType<typeof store>['runs']) {
    wait(30 * 60);
    const kept = await runs.get('run-1');
    if (!kept) throw new Error('no run kept');
    const { run, landing } = await runCallsNow(kept, org, { leaveOpen: true });
    const { outcome } = await previewSyncRun({ run, org, includeChanged: false, landing });
    const { result } = await removeSyncRun({ run: kept, org, includeChanged: false, store: runs });
    return {
      changedSince: (outcome.preview?.objects ?? []).reduce((sum, o) => sum + o.changedSince, 0),
      left: [...org.all('Account'), ...org.all('Contact')].map((row) => row.Id),
      status: result.status,
    };
  }

  it('deletes all it wrote, as the preview says', async () => {
    expect(await removed(await killed())).toEqual({ changedSince: 0, left: [], status: 'success' });
  });

  it.each([
    ['alone in the call', reports.slice(0, 1)],
    ['each of the call', reports],
  ])(
    'keeps, with their account, those its own user came back to minutes after, %s',
    async (_which, sent) => {
      const runs = await killed(sent);
      wait(330);
      const theirs = sent.map(({ Id }) => Id);
      saves(theirs.map((Id) => ({ Id, Phone: '1' })));
      expect(await removed(runs)).toEqual({
        changedSince: theirs.length,
        left: [ACCOUNT, ...theirs],
        status: 'partial',
      });
    },
  );

  it('keeps, with their account, the one given another value and the one someone else changed', async () => {
    const runs = await killed();
    const [another, someone] = CONTACTS.slice(1);
    wait(2);
    saves([{ Id: another, ReportsToId: null }]);
    saves([{ Id: someone, Phone: '1' }], COLLEAGUE);
    expect(await removed(runs)).toEqual({
      changedSince: 2,
      left: [ACCOUNT, another, someone],
      status: 'partial',
    });
  });

  it('keeps nothing open of an update the org answered, nor of records it did not create', async () => {
    const { runs } = store();
    const keeper = new AutopilotRunKeeper(runs, start());
    await keeper.insert('Contact', [{ LastName: 'One' }], async () => [written(CONTACTS[0])]);
    let open: unknown;
    const relation = [{ Id: fakeId('07k', 1), IsActive: false }];
    await keeper.update('AccountContactRelation', relation, async () => {
      open = readRunFile(readFileSync(keeper.file, 'utf8'))?.updatesOpen;
      return [];
    });
    await keeper.update('Contact', [{ Id: CONTACTS[0], Phone: '1' }], async () => []);
    await keeper.end({ status: 'success' });
    expect(open).toBeUndefined();
    expect(readRunFile(readFileSync(keeper.file, 'utf8'))?.updatesOpen).toBeUndefined();
  });
});

describe('earlierAutopilotCopies', () => {
  const twoObjects = async (over: Partial<AutopilotRunStart> = {}) => {
    const { runs } = store();
    const keeper = new AutopilotRunKeeper(runs, start(over));
    await keeper.insert('Account', contacts(1), async () => [written(fakeId('001', 1))]);
    await keeper.insert('Contact', contacts(2), async () => [
      written(fakeId('003', 1)),
      written(fakeId('003', 2)),
    ]);
    await keeper.end({ status: 'success' });
    return runs;
  };

  it('says the last run of the pair, what of it is still there, and what deletes it', async () => {
    const { earlierCopies: found } = await earlierAutopilotCopies(
      await twoObjects(),
      pair(),
      ['Account', 'Contact', 'Case'],
      ['Contact'],
      async (object, ids) => (object === 'Contact' ? 1 : ids.length),
    );

    expect(found).toEqual({
      startedAt: expect.any(String),
      objects: [
        { objectApiName: 'Account', count: 1 },
        { objectApiName: 'Contact', count: 1 },
      ],
      asked: true,
      takeBack: 'delete run-1',
    });
  });

  it('says what a run that ended sent in a call no answer came for, with the line that lists it', async () => {
    const { runs } = store();
    const keeper = new AutopilotRunKeeper(runs, start());
    const lost = keeper.insert('Contact', contacts(2), async () => {
      throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
    });
    await expect(lost).rejects.toThrow('ECONNRESET');
    await keeper.end({ status: 'failure' });

    // Nothing was said of it, and the next run inserted those contacts again.
    expect(await earlierAutopilotCopies(runs, pair(), ['Contact'], ['Contact'], all)).toEqual({
      earlierCopies: {
        startedAt: expect.any(String),
        objects: [],
        mayHold: [{ objectApiName: 'Contact', count: 2 }],
        asked: true,
        takeBack: 'sweep run-1',
      },
    });
    expect(await earlierAutopilotCopies(runs, pair(), ['Account'], ['Account'], all)).toEqual({});
  });

  it('says an older run whose copies are there, whatever the last one lost of their parent', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-01T10:00:00.000Z') });
    onTestFinished(() => void vi.useRealTimers());
    const runs = await twoObjects();
    vi.setSystemTime(Date.parse('2026-12-02T10:00:00.000Z'));
    const keeper = new AutopilotRunKeeper(runs, start({ runId: 'run-2' }));
    const lost = keeper.insert('Account', contacts(1), async () => {
      throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
    });
    await expect(lost).rejects.toThrow('ECONNRESET');
    await keeper.end({ status: 'failure' });

    const { earlierCopies: found } = await earlierAutopilotCopies(
      runs,
      pair(),
      ['Account', 'Contact'],
      ['Contact'],
      all,
    );

    // The last one alone was told, whose account is not asked for: the contacts went in twice.
    expect(found).toEqual({
      startedAt: '2026-12-02T10:00:00.000Z',
      objects: [],
      mayHold: [{ objectApiName: 'Account', count: 1 }],
      takeBack: 'sweep run-2',
      asked: true,
      olderRuns: [
        {
          startedAt: '2026-12-01T10:00:00.000Z',
          objects: [
            { objectApiName: 'Account', count: 1 },
            { objectApiName: 'Contact', count: 2 },
          ],
          takeBack: 'delete run-1',
        },
      ],
    });
  });

  it('asks nothing of a parent alone, which comes with the records asked for', async () => {
    const { earlierCopies: found } = await earlierAutopilotCopies(
      await twoObjects(),
      pair(),
      ['Account', 'Opportunity'],
      ['Opportunity'],
      all,
    );

    expect(found).toMatchObject({
      objects: [{ objectApiName: 'Account', count: 1 }],
      asked: false,
    });
  });

  it('finds nothing of another pair, of other objects, or of a sandbox refreshed since', async () => {
    const runs = await twoObjects();
    const count = vi.fn(all);
    const of = (over: { source?: string; target?: string }, objects = ['Account']) =>
      earlierAutopilotCopies(runs, pair(over), objects, objects, count);

    expect(await of({ source: '00D000000000009AAA' })).toEqual({});
    // A refresh gives the sandbox another Organization id, under the same name.
    expect(await of({ target: '00D000000000008AAA' })).toEqual({});
    expect(await of({}, ['Case'])).toEqual({});
    expect(count).not.toHaveBeenCalled();
    // The same org by the fifteen characters some of its answers give.
    expect(await of({ target: '00D000000000002' })).toHaveProperty('earlierCopies');
  });

  it('finds the runs kept under the ids the panel registered the orgs with', async () => {
    const runs = await twoObjects();
    const registered = { source: '00D000000000001AAA', target: '00D000000000002AAA' };
    const now = { source: '00D000000000001AAA', target: '00D000000000008AAA' };
    const found = (of: Parameters<typeof earlierAutopilotCopies>[1]) =>
      earlierAutopilotCopies(runs, of, ['Account'], ['Account'], all);

    expect(await found({ ...pair(now), registered })).toHaveProperty('earlierCopies');
    // Of a sandbox refreshed after the run, the target holds none of them.
    expect(
      await earlierAutopilotCopies(
        runs,
        { ...pair(now), registered },
        ['Account'],
        ['Account'],
        async () => 0,
      ),
    ).toEqual({});
  });

  /** The first of `kept` runs, and what the next one of the pair is told. */
  const kept = async (count: number) => {
    const { folder, runs } = store();
    const files: string[] = [];
    for (let at = 1; at <= count; at++) {
      const keeper = new AutopilotRunKeeper(runs, start({ runId: `run-${at}` }));
      await keeper.insert('Contact', contacts(1), async () => [written(fakeId('003', at))]);
      await keeper.end({ status: 'success' });
      files.push(keeper.file);
    }
    const told = () => earlierAutopilotCopies(runs, pair(), ['Contact'], ['Contact'], all);
    return { folder: join(folder, AUTOPILOT_RUNS_DIR), files, told };
  };

  it('names the file of a run that is no run any more, and tells of the others', async () => {
    const { files, told } = await kept(2);
    writeFileSync(files[1] ?? '', '{"run":\nnot a run\n');

    expect(await told()).toEqual({
      earlierCopies: expect.objectContaining({ takeBack: 'delete run-1' }),
      earlierRunsUnread: { path: files[1], reason: 'it does not read as the file of a run' },
    });
    // Cut before its first line was whole, it began no call.
    writeFileSync(files[1] ?? '', '{"run":');
    expect(await told()).not.toHaveProperty('earlierRunsUnread');
  });

  it('names the folder of several, with how many and why the first', async () => {
    const { folder, files, told } = await kept(3);
    for (const file of files) writeFileSync(file, 'not a run\n');

    expect(await told()).toEqual({
      earlierRunsUnread: {
        path: folder,
        reason: '3 files, run-1.ndjson the first: it does not read as the file of a run',
      },
    });
  });

  // Windows has no such modes, and root reads through them.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'names a file, or the folder, this user may not read',
    async () => {
      const { folder, files, told } = await kept(1);
      const [file] = files;
      chmodSync(file ?? '', 0o000);
      expect(await told()).toEqual({
        earlierRunsUnread: { path: file, reason: expect.stringContaining('EACCES') },
      });
      chmodSync(file ?? '', 0o600);

      chmodSync(folder, 0o000);
      try {
        expect(await told()).toEqual({
          earlierRunsUnread: { path: folder, reason: expect.stringContaining('EACCES') },
        });
      } finally {
        chmodSync(folder, 0o700);
      }
      expect(await told()).toHaveProperty('earlierCopies');
    },
  );
});

import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { SaveOutcome } from '../../core/common/existingRecordMatch.js';
import { changedAsItWrote } from '../../core/engine/changedAsItWrote.js';
import { inItsOwnRun } from '../../core/engine/runStop.js';
import { readRunFile } from '../sync/SyncRunCreations.js';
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
  takeBack: (runId: string) => `delete ${runId}`,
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

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { SaveOutcome } from '../../core/common/existingRecordMatch.js';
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

    await keeper.insert('Contact', 2, async () => {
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

    await expect(keeper.insert('Lead', 5, () => Promise.reject(lost))).rejects.toBe(lost);
    await expect(keeper.insert('Case', 3, () => Promise.reject(refusedWhole))).rejects.toBe(
      refusedWhole,
    );
    await keeper.end({ status: 'failure' });

    const run = readRunFile(readFileSync(keeper.file, 'utf8'));
    expect(run?.brokenCalls).toEqual([{ objectApiName: 'Lead', rows: 5, at: expect.any(String) }]);
  });

  it('says why its file took nothing, and stops no call for it', async () => {
    const { folder, runs } = store();
    // A file where the runs' folder goes: nothing can be written under it.
    writeFileSync(join(folder, AUTOPILOT_RUNS_DIR), '');
    const keeper = new AutopilotRunKeeper(runs, start());

    const outcomes = await keeper.insert('Lead', 1, async () => [written(fakeId('00Q', 1))]);

    expect(outcomes).toEqual([written(fakeId('00Q', 1))]);
    expect(await keeper.end({ status: 'success' })).toEqual(expect.any(String));
  });
});

describe('earlierAutopilotCopies', () => {
  const twoObjects = async (over: Partial<AutopilotRunStart> = {}) => {
    const { runs } = store();
    const keeper = new AutopilotRunKeeper(runs, start(over));
    await keeper.insert('Account', 1, async () => [written(fakeId('001', 1))]);
    await keeper.insert('Contact', 2, async () => [
      written(fakeId('003', 1)),
      written(fakeId('003', 2)),
    ]);
    await keeper.end({ status: 'success' });
    return runs;
  };

  it('says the last run of the pair, what of it is still there, and what deletes it', async () => {
    const found = await earlierAutopilotCopies(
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
    const found = await earlierAutopilotCopies(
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

    expect(await of({ source: '00D000000000009AAA' })).toBeUndefined();
    // A refresh gives the sandbox another Organization id, under the same name.
    expect(await of({ target: '00D000000000008AAA' })).toBeUndefined();
    expect(await of({}, ['Case'])).toBeUndefined();
    expect(count).not.toHaveBeenCalled();
    // The same org by the fifteen characters some of its answers give.
    expect(await of({ target: '00D000000000002' })).toBeDefined();
  });
});

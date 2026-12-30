/**
 * The prints of the rows of a run's calls, kept beside its file: on the disk
 * before the line of their call, gone once nothing is left to know by them,
 * and never in what is said of the run.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CALL_PRINTS } from '../../core/common/callPrints.js';
import {
  SYNC_RUNS_DIR,
  holdsAnOpenCall,
  nodeSyncRunCreations,
  settled,
  type SyncRunCreations,
} from './SyncRunCreations.js';

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const RUN = 'run-1';
const NAMES = ['Riverside Clinic', 'Harbour School'];
const rows = (names = NAMES) => names.map((LastName) => ({ LastName }));

let storage: string;
let store: SyncRunCreations;

beforeEach(() => {
  storage = mkdtempSync(join(tmpdir(), 'run-prints-'));
  store = nodeSyncRunCreations(storage);
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(storage, { recursive: true, force: true });
});

const folder = () => join(storage, SYNC_RUNS_DIR);
const files = () => readdirSync(folder()).sort();
const start = () =>
  store.recorder({
    runId: RUN,
    configId: 'cfg-1',
    configName: 'Contacts',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    startedAt: '2026-10-14T08:00:00.000Z',
  }) as Required<ReturnType<SyncRunCreations['recorder']>>;
const printsKept = async () => (await store.get(RUN))?.[CALL_PRINTS] ?? [];

/** What a removal that found nothing to delete did. */
const TOOK_NOTHING = { deleted: 0, alreadyGone: 0, kept: 0, refused: 0 };

describe('SyncRunCreations — what tells the records of a call no answer came for', () => {
  it('has the prints of a call’s rows on the disk by the time its line is, holding no value of them', async () => {
    const recorder = start();
    await recorder.sending('Contact', 2, { sent: rows() });

    expect(files()).toEqual(['run-1.ndjson', 'run-1.prints.json']);
    const text = files().map((name) => readFileSync(join(folder(), name), 'utf8'));
    for (const name of NAMES) {
      for (const held of text) {
        expect(held).not.toContain(name);
        expect(held.toLowerCase()).not.toContain(name.toLowerCase());
      }
    }
    // The run's own file, which its removals and other tools read, is as it was.
    expect(text[0]).not.toContain('prints');

    const run = await store.get(RUN);
    expect(run?.inFlight).toMatchObject({ objectApiName: 'Contact', rows: 2 });
    expect(run?.[CALL_PRINTS]).toEqual([
      expect.objectContaining({
        objectApiName: 'Contact',
        at: run?.inFlight?.at,
        fields: ['LastName'],
      }),
    ]);
    // Said again as it goes on with one more send, it is known by the date of that one.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 480_000 });
    await recorder.sending('Contact', 2, { sent: rows(), upsert: true });
    const again = await store.get(RUN);
    expect(again?.[CALL_PRINTS]).toEqual([expect.objectContaining({ at: again?.inFlight?.at })]);
    expect(again?.inFlight?.at).not.toBe(run?.inFlight?.at);
    // And each of its sends by its own, which its records are told apart by.
    vi.setSystemTime(Date.now() + 60_000);
    await recorder.sending('Contact', 2, { sent: rows(), upsert: true });
    const thrice = (await store.get(RUN))?.inFlight;
    expect(thrice?.sends).toEqual([run?.inFlight?.at, again?.inFlight?.at, thrice?.at]);
    // Carried under a symbol: nothing that writes a run out writes them.
    expect(JSON.stringify(run)).not.toContain('shapes');
  });

  it.skipIf(process.platform === 'win32')('is read by its owner alone', async () => {
    await start().sending('Contact', 2, { sent: rows() });
    expect(statSync(join(folder(), 'run-1.prints.json')).mode & 0o077).toBe(0);
  });

  it('holds the call under way alone, whatever the calls before it', async () => {
    const recorder = start();
    for (let call = 0; call < 50; call++) {
      await recorder.sending('Contact', 2, { sent: rows([`One ${call}`, `Two ${call}`]) });
      recorder.answered('Contact', [fakeId('003', call * 2), fakeId('003', call * 2 + 1)]);
    }
    await recorder.sending('Contact', 2, { sent: rows() });

    expect(await printsKept()).toHaveLength(1);
    expect(statSync(join(folder(), 'run-1.prints.json')).size).toBeLessThan(400);
  });

  it('is gone once the run ends, every call answered', async () => {
    const recorder = start();
    await recorder.sending('Contact', 2, { sent: rows() });
    recorder.answered('Contact', [fakeId('003', 1), fakeId('003', 2)]);
    await recorder.end({ status: 'success' });

    expect(files()).toEqual(['run-1.ndjson']);
  });

  it('is gone between two calls, so that a run killed there leaves none', async () => {
    const recorder = start();
    await recorder.sending('Contact', 2, { sent: rows() });
    recorder.answered('Contact', [fakeId('003', 1), fakeId('003', 2)]);
    await recorder.flush();
    expect(files()).toEqual(['run-1.ndjson']);

    // The next call has its own again.
    await recorder.sending('Contact', 1, { sent: rows(['Mill Lane Surgery']) });
    expect(files()).toEqual(['run-1.ndjson', 'run-1.prints.json']);
    expect(await printsKept()).toHaveLength(1);
  });

  it('stays while the call of another object is out, and when the line of an answer is refused', async () => {
    const recorder = start();
    await recorder.sending('Contact', 2, { sent: rows() });
    await recorder.sending('Account', 1, { sent: [{ Name: 'Riverside Clinic' }] });
    recorder.answered('Contact', [fakeId('003', 1), fakeId('003', 2)]);
    await recorder.flush();
    expect(files()).toEqual(['run-1.ndjson', 'run-1.prints.json']);

    const { deps } = store as unknown as { deps: { appendFile: () => Promise<void> } };
    vi.spyOn(deps, 'appendFile').mockRejectedValue(new Error('ENOSPC'));
    recorder.answered('Account', [fakeId('001', 1)]);
    await recorder.flush();
    // Its file still says the call is out: what tells its records is needed.
    expect((await printsKept()).map(({ objectApiName }) => objectApiName)).toContain('Account');
  });

  it.each([
    ['is gone with the removal of a run killed between two calls', true, ['run-1.removal.json']],
    [
      'outlives the removal of a run killed during a call, which is still to settle',
      false,
      ['run-1.prints.json', 'run-1.removal.json'],
    ],
  ])('%s', async (_what, answered, kept) => {
    const recorder = start();
    await recorder.sending('Contact', 2, { sent: rows() });
    const printed = join(folder(), 'run-1.prints.json');
    const text = readFileSync(printed, 'utf8');
    if (answered) recorder.answered('Contact', [fakeId('003', 1), fakeId('003', 2)]);
    await recorder.flush();
    // Killed once the answer's line was on the disk, before the prints went.
    writeFileSync(printed, text);

    await store.updateRemoval(RUN, (state) => ({
      ...state,
      undo: { removedAt: '2026-10-14T09:00:00.000Z', ...TOOK_NOTHING },
    }));

    expect(files()).toEqual(['run-1.ndjson', ...kept]);
  });

  it('keeps those of a call that broke once out until that call is settled', async () => {
    const recorder = start();
    await recorder.sending('Contact', 2, { sent: rows() });
    recorder.broken('Contact', 2);
    await recorder.sending('Account', 1, { sent: [{ Name: 'Riverside Clinic' }] });
    recorder.answered('Account', [fakeId('001', 1)]);
    await recorder.end({ status: 'partial' });

    const run = await store.get(RUN);
    if (!run) throw new Error('the run is gone');
    expect(run[CALL_PRINTS]?.map(({ objectApiName }) => objectApiName)).toEqual(['Contact']);
    expect(holdsAnOpenCall(run)).toBe(true);

    const [broken] = run.brokenCalls ?? [];
    expect(await store.settleInFlight(RUN, broken, 'sweep', '2026-10-14T09:00:00.000Z')).toBe(true);
    expect(files()).toEqual(['run-1.ndjson']);
    expect(await printsKept()).toEqual([]);
  });

  it.each([
    ['until those records are found in the org', 0, ['run-1.ndjson']],
    [
      'and after, one of them gone: the org may have made it anew',
      1,
      ['run-1.ndjson', 'run-1.prints.json'],
    ],
  ])(
    'keeps those of an upsert whose every record the file names %s',
    async (_until, gone, kept) => {
      const held = [fakeId('003', 1), fakeId('003', 2)];
      const recorder = start();
      recorder.overwriting('Contact', 'backup-1', held);
      await recorder.sending('Contact', 2, { sent: rows(), upsert: true });
      recorder.broken('Contact', 2);
      await recorder.end({ status: 'partial' });
      // Once the org can no longer be running it.
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 60_000 });
      const run = await store.get(RUN);
      if (!run) throw new Error('the run is gone');
      const [named] = run.upsertsNamed ?? [];
      expect(holdsAnOpenCall(run)).toBe(false);
      expect(run[CALL_PRINTS]).toHaveLength(1);

      await store.keepUpsertLookedFor(RUN, named, gone, '2026-10-14T09:00:00.000Z');

      expect(files()).toEqual(kept);
      expect(await printsKept()).toHaveLength(gone);
    },
  );

  it('goes with the run when the run is forgotten', async () => {
    await start().sending('Contact', 2, { sent: rows() });
    await store.forget(RUN);
    expect(files()).toEqual([]);
  });

  it('keeps none of a Bulk API job, which is read back by its id', async () => {
    const recorder = start();
    await recorder.sending('Contact', 300);
    await recorder.sending('Contact', 300, { job: fakeId('750', 1) });
    expect(files()).toEqual(['run-1.ndjson']);
  });

  it('sends the call all the same when they cannot be written, its line kept', async () => {
    const real = nodeSyncRunCreations(storage);
    const deps = (real as unknown as { deps: { rename: (a: string, b: string) => Promise<void> } })
      .deps;
    vi.spyOn(deps, 'rename').mockRejectedValue(new Error('ENOSPC'));
    store = real;

    await expect(Promise.resolve(start().sending('Contact', 2, { sent: rows() }))).resolves.toBe(
      undefined,
    );

    expect(files()).toEqual(['run-1.ndjson']);
    expect((await store.get(RUN))?.inFlight).toMatchObject({ rows: 2 });
    expect(await printsKept()).toEqual([]);
  });

  it('reads as holding none a file cut short or written by hand', async () => {
    await start().sending('Contact', 2, { sent: rows() });
    writeFileSync(join(folder(), 'run-1.prints.json'), '{"version":1,"key":"abc","ca');
    expect((await store.get(RUN))?.inFlight).toMatchObject({ rows: 2 });
    expect(await printsKept()).toEqual([]);
  });

  it('never takes for done a killed run whose first call is still to settle', async () => {
    // Nothing named, nothing left to delete: such a run left the list of
    // those kept, with the only trace of what its call wrote.
    await start().sending('Contact', 2, { sent: rows() });
    const run = await store.get(RUN);
    if (!run) throw new Error('the run is gone');
    const removal = { undo: { removedAt: '2026-10-14T08:01:00.000Z', ...TOOK_NOTHING } };
    expect(settled({ ...run, removal } as never)).toBe(false);
    await store.settleInFlight(
      RUN,
      { objectApiName: 'Contact', at: run.inFlight?.at ?? '' },
      'sweep',
      '2026-10-14T09:00:00.000Z',
    );
    const after = await store.get(RUN);
    if (!after) throw new Error('the run is gone');
    expect(settled({ ...after, removal } as never)).toBe(true);
  });
});

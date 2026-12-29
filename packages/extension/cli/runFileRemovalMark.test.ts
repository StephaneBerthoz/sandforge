import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  nodeSyncRunCreations,
  type SyncRunRemovalState,
} from '../src/modules/sync/SyncRunCreations.js';
import { besideTheRunFile, runFileRemovalMark } from './runFileRemovalMark.js';

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const A1 = fakeId('001', 1);
const A2 = fakeId('001', 2);
const A3 = fakeId('001', 3);
const RUN = 'cli-run-1';

let dir: string;
let runs: string;
let said: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'run-file-mark-'));
  runs = join(dir, 'journal', 'seed-runs');
  mkdirSync(runs, { recursive: true });
  said = [];
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A run file of `runId`, as `sandforge seed` writes one, naming `ids` of Account, under `name`. */
function runFile(
  ids: readonly string[],
  runId = RUN,
  name = `${runId}.ndjson`,
  configId = 'sandforge-seed',
): string {
  const file = join(runs, name);
  const at = '2026-12-05T10:00:00.000Z';
  writeFileSync(
    file,
    [
      {
        run: {
          runId,
          configId,
          configName: configId,
          sourceOrgId: 'TGT',
          targetOrgId: 'TGT',
          startedAt: at,
        },
      },
      { object: 'Account', created: ids, at },
      { end: { status: 'success', at } },
    ]
      .map((line) => JSON.stringify(line))
      .join('\n') + '\n',
  );
  return file;
}

/** The run as its summary names it. */
const ofSummary = (ids: readonly string[] = [A1, A2]) => ({
  runId: RUN,
  created: [{ objectApiName: 'Account', ids: [...ids] }],
});

/** What a removal that took every record kept. */
const tookAll: SyncRunRemovalState = {
  undo: { removedAt: '2026-12-05T11:00:00.000Z', deleted: 2, alreadyGone: 0, kept: 0, refused: 0 },
  removalLeft: [],
};

/** What the store keeps beside the run's file now. */
const keptBeside = async () => (await nodeSyncRunCreations(runs, '').get(RUN))?.removal;

describe('runFileRemovalMark', () => {
  it('keeps beside the run file a summary names what its removal did, read as the inventory reads it', async () => {
    const file = runFile([A1, A2]);
    const mark = runFileRemovalMark(file, ofSummary(), 'sandforge-seed', (line) => said.push(line));

    await mark(tookAll);

    expect(await keptBeside()).toMatchObject(tookAll);
    expect(said).toEqual([]);
  });

  it('keeps what the removals of the file did before, beside what the summary’s did', async () => {
    const file = runFile([A1, A2]);
    const span = {
      first: '2026-12-05T10:30:00Z',
      last: '2026-12-05T10:31:00Z',
      userId: fakeId('005', 1),
    };
    await nodeSyncRunCreations(runs, '').updateRemoval(RUN, () => ({
      removalSpans: [span],
      madeEarlier: [fakeId('00T', 1)],
    }));
    const later = { ...span, first: '2026-12-05T11:00:00Z', last: '2026-12-05T11:01:00Z' };

    await runFileRemovalMark(file, ofSummary(), 'sandforge-seed', (line) => said.push(line))({
      ...tookAll,
      removalSpans: [later],
    });

    expect(await keptBeside()).toMatchObject({
      ...tookAll,
      removalSpans: [span, later],
      madeEarlier: [fakeId('00T', 1)],
    });
  });

  it('keeps nothing, and says nothing, of a run file that is not on this machine', async () => {
    const mark = runFileRemovalMark(
      join(runs, `${RUN}.ndjson`),
      ofSummary(),
      'sandforge-seed',
      (line) => said.push(line),
    );

    await mark(tookAll);

    expect(await keptBeside()).toBeUndefined();
    expect(said).toEqual([]);
  });

  it('keeps nothing beside the file of another run, and says why once', async () => {
    const file = runFile([A1, A2], 'cli-run-2');
    const mark = runFileRemovalMark(file, ofSummary(), 'sandforge-seed', (line) => said.push(line));

    await mark(tookAll);
    await mark(tookAll);

    expect(await nodeSyncRunCreations(runs, '').get('cli-run-2')).not.toHaveProperty('removal');
    expect(said).toEqual([
      `What this removal did is kept beside the summary alone, not beside ${file}: it is the ` +
        'file of another run, cli-run-2. sandforge audit --left reads that file as it was.',
    ]);
  });

  it('keeps nothing beside the file of another command’s run, nor the run’s file under another name', async () => {
    const sync = runFile([A1, A2], RUN, `${RUN}.ndjson`, 'sandforge-sync');
    await runFileRemovalMark(sync, ofSummary(), 'sandforge-seed', (line) => said.push(line))(
      tookAll,
    );
    rmSync(sync);
    const copy = runFile([A1, A2], RUN, 'copy.ndjson');
    await runFileRemovalMark(copy, ofSummary(), 'sandforge-seed', (line) => said.push(line))(
      tookAll,
    );

    expect(said).toEqual([
      expect.stringContaining('it is not the file of a run of sandforge seed'),
      expect.stringContaining("it is the run's file under another name"),
    ]);
    expect(readFileSync(copy, 'utf8')).not.toContain('removal');
    expect(await keptBeside()).toBeUndefined();
  });

  it('keeps nothing beside a run file that names records the summary does not: they would read as taken', async () => {
    const file = runFile([A1, A2, A3]);

    await runFileRemovalMark(file, ofSummary(), 'sandforge-seed', (line) => said.push(line))(
      tookAll,
    );

    expect(await keptBeside()).toBeUndefined();
    expect(said).toEqual([
      expect.stringContaining(
        'it names 1 record(s) the summary does not, which this removal never read',
      ),
    ]);
  });

  it('says once that the state could not be kept, and never throws: the removal ends as it did', async () => {
    const file = runFile([A1, A2]);
    const mark = runFileRemovalMark(
      file,
      ofSummary(),
      'sandforge-seed',
      (line) => said.push(line),
      () => ({
        pathOf: (runId) => join(runs, `${runId}.ndjson`),
        updateRemoval: async () => {
          throw new Error('EACCES: permission denied');
        },
      }),
    );

    await expect(mark(tookAll)).resolves.toBeUndefined();
    await expect(mark(tookAll)).resolves.toBeUndefined();

    expect(said).toEqual([
      `What this removal did could not be kept beside the run's file, ${file} (EACCES: ` +
        "permission denied): sandforge audit --left lists the run's records as left, and a " +
        '--remove of the file sets out to delete them again.',
    ]);
  });
});

describe('besideTheRunFile', () => {
  it('takes what the summary’s removal ended on, the file’s stamps and finds kept beside it', () => {
    expect(
      besideTheRunFile(
        {
          undo: {
            removedAt: '2026-12-05T10:00:00.000Z',
            deleted: 1,
            alreadyGone: 0,
            kept: 1,
            refused: 0,
          },
          removalLeft: [A2],
          removalStamps: { [A1]: 'a' },
          lateEarlier: [A3],
        },
        { ...tookAll, removalStamps: { [A2]: 'b' }, lateEarlier: [A3] },
      ),
    ).toEqual({
      ...tookAll,
      removalStamps: { [A1]: 'a', [A2]: 'b' },
      lateEarlier: [A3],
    });
  });

  it('keeps who had last modified the run’s records, and what its first sweep found, as they were counted', () => {
    const counted = (records: number) => [
      { objectApiName: 'Task', records, by: [{ userId: '005000000000001AAA', records, soon: 0 }] },
    ];
    const span = (at: string, records: number) => ({
      first: at,
      last: at,
      userId: '005000000000001AAA',
      counted: { parts: ['run-1'], lastModified: counted(records) },
    });
    const spans = [span('2026-12-05T10:00:00.000Z', 9), span('2026-12-06T10:00:00.000Z', 8)];

    expect(
      besideTheRunFile(
        { removalSpans: [spans[0]], countedEarlier: counted(5) },
        { ...tookAll, removalSpans: [spans[1]], countedEarlier: counted(1) },
      ),
    ).toMatchObject({ removalSpans: spans, countedEarlier: counted(5) });
  });
});

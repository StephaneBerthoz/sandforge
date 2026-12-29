import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { savedConfigFolder } from '../../src/modules/audit/orgInventory.fixtures.js';
import { SEED_RUNS_DIR, nodeSeedRunCreations } from '../../src/modules/seed/SeedRunCreations.js';
import {
  nodeSyncRunCreations,
  type SyncRunCreations,
  type SyncRunKept,
} from '../../src/modules/sync/SyncRunCreations.js';
import { typedWord } from '../invocation.js';
import {
  earlierRunsBeside,
  notToldApartLines,
  ownRunFile,
  runsBesideSummary,
  withRemovalsBeside,
  writtenAgainLines,
} from './runsBeside.js';

const A1 = '001000000000001AAA';
const A2 = '001000000000002AAA';
const USER = '005000000000001AAA';

let dir: string;
let runs: SyncRunCreations;

/** Keep a run of TGT that created `id`, started at `startedAt`, and give its file. */
function keep(
  runId: string,
  id: string,
  startedAt: string,
  configId = 'cfg',
  configStore?: string,
): string {
  const file = runs.pathOf(runId);
  const run = {
    runId,
    configId,
    configName: configId,
    sourceOrgId: 'SRC',
    targetOrgId: 'TGT',
    ...(configStore !== undefined ? { configStore } : {}),
  };
  const lines = [
    { run: { ...run, startedAt } },
    { object: 'Account', created: [id], at: startedAt },
    { end: { at: startedAt, status: 'success' } },
  ];
  writeFileSync(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
  return file;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-runs-beside-'));
  runs = nodeSyncRunCreations(dir, '');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('ownRunFile', () => {
  it('gives the run of its own file, and says why any other is not it', () => {
    const file = keep('run-1', A1, '2026-12-01T10:00:00.000Z');
    expect(ownRunFile(file, 'run-1', 'cfg', runs)).toMatchObject({
      run: { runId: 'run-1', created: [{ objectApiName: 'Account', ids: [A1] }] },
    });
    expect(ownRunFile(file, 'run-2', undefined, runs)).toEqual({
      why: 'it is the file of another run, run-1',
    });
    expect(ownRunFile(file, 'run-1', 'sandforge-seed', runs)).toEqual({
      why: 'it is not the file of a run of sandforge seed',
    });

    const renamed = join(dir, 'copy.ndjson');
    renameSync(file, renamed);
    expect(ownRunFile(renamed, 'run-1', undefined, runs)).toMatchObject({
      why: expect.stringContaining('under another name'),
    });
    expect(ownRunFile(file, 'run-1', undefined, runs)).toMatchObject({
      why: expect.stringContaining('it cannot be read ('),
    });
    writeFileSync(file, 'not a run\n');
    expect(ownRunFile(file, 'run-1', undefined, runs)).toEqual({
      why: "it does not read as a run's file",
    });
  });
});

describe('runsBesideSummary', () => {
  it("reads the run with what later runs' removals noted on it", async () => {
    const file = keep('run-1', A1, '2026-12-01T10:00:00.000Z');
    const stamps = { [A1]: '2026-12-01T11:00:00.000Z' };
    await runs.updateRemoval('run-1', () => ({ removalStamps: stamps }));

    expect(await runsBesideSummary(file, 'run-1')).toMatchObject({
      run: { runId: 'run-1', removal: { removalStamps: stamps } },
    });
  });

  it('says why it reads nothing: no file named, one not here, one of another run', async () => {
    const file = keep('run-1', A1, '2026-12-01T10:00:00.000Z');
    const gone = join(dir, 'gone.ndjson');

    expect(await runsBesideSummary(undefined, 'run-1')).toEqual({
      why: "the summary names no run's file",
    });
    expect(await runsBesideSummary(gone, 'run-1')).toEqual({
      why: `the run's file its summary names, ${gone}, is not on this machine`,
    });
    expect(await runsBesideSummary(file, 'run-2')).toEqual({
      why: `of the run's file its summary names, ${file}, it is the file of another run, run-1`,
    });
  });
});

describe('withRemovalsBeside', () => {
  const span = (day: string) => ({
    first: `${day}T10:00:00Z`,
    last: `${day}T10:01:00Z`,
    userId: USER,
  });

  it('adds the stamps, the latest of each record, and the spans, each once, and nothing left to take', () => {
    const own = {
      removalLeft: [A1, A2],
      removalStamps: { [A1]: '2026-12-02T10:00:00Z' },
      removalSpans: [span('2026-12-02')],
    };
    const beside = {
      removalLeft: [A2],
      removalStamps: { [A1]: '2026-12-01T10:00:00Z', [A2]: '2026-12-03T10:00:00Z' },
      removalSpans: [span('2026-12-02'), span('2026-12-03')],
    };

    expect(withRemovalsBeside(own, beside)).toEqual({
      removalLeft: [A1, A2],
      removalStamps: { [A1]: '2026-12-02T10:00:00Z', [A2]: '2026-12-03T10:00:00Z' },
      removalSpans: [span('2026-12-02'), span('2026-12-03')],
    });
  });

  it('is what the summary keeps when nothing was noted beside the file', () => {
    const own = { removalLeft: [A1] };
    expect(withRemovalsBeside(own, { removalLeft: [] })).toBe(own);
    expect(withRemovalsBeside(undefined, undefined)).toBeUndefined();
  });
});

describe('earlierRunsBeside', () => {
  it('gives the runs of the target before this one, from its file or a summary that names it', async () => {
    keep('run-1', A1, '2026-12-01T10:00:00.000Z');
    const file = keep('run-2', A1, '2026-12-01T11:00:00.000Z');
    keep('run-3', A1, '2026-12-01T12:00:00.000Z');
    const run = (await runs.get('run-2')) as SyncRunKept;

    for (const subject of [
      { run, runs },
      { run, beside: await runsBesideSummary(file, 'run-2') },
    ]) {
      const { earlierRuns, runs: store } = await earlierRunsBeside(subject);
      expect(earlierRuns?.map(({ runId }) => runId)).toEqual(['run-1']);
      await store?.updateRemoval('run-1', () => ({ restoredAt: '2026-12-01T13:00:00.000Z' }));
      expect((await runs.get('run-1'))?.removal).toMatchObject({
        restoredAt: '2026-12-01T13:00:00.000Z',
      });
    }
    expect(await earlierRunsBeside({ run, beside: { why: 'gone' } })).toEqual({});
  });

  it('gives the seeds kept in the folder next to its own, each noted where Seed keeps it', async () => {
    const seeds = nodeSeedRunCreations(dir);
    await seeds.record({
      runId: 'seed-1',
      targetOrgId: 'TGT',
      startedAt: '2026-12-01T09:00:00.000Z',
      status: 'success',
      objectResults: [{ objectApiName: 'Account', createdIds: [A1] }],
    });
    runs = nodeSyncRunCreations(dir);
    mkdirSync(dirname(runs.pathOf('run-2')));
    const file = keep('run-2', A1, '2026-12-01T11:00:00.000Z');

    const { earlierRuns, runs: store } = await earlierRunsBeside({
      run: (await runs.get('run-2')) as SyncRunKept,
      beside: await runsBesideSummary(file, 'run-2'),
    });

    expect(earlierRuns?.map(({ runId }) => runId)).toEqual(['seed-1']);
    const removalStamps = { [A1]: '2026-12-01T13:00:00.000Z' };
    await store?.updateRemoval('seed-1', (state) => ({ ...state, removalStamps }));
    expect((await seeds.get('seed-1'))?.removal).toMatchObject({ removalStamps });
  });
});

describe('writtenAgainLines', () => {
  const args = { target: 'TGT', includeChanged: false };

  it('names the later runs that wrote its records again, the newest first, how each is taken back, and the option', async () => {
    const file = keep('run-1', A1, '2026-12-01T10:00:00.000Z', 'My lots');
    keep('run-2', A1, '2026-12-01T11:00:00.000Z', 'My lots');
    keep('run-3', A1, '2026-12-01T12:00:00.000Z', 'My lots');
    keep('run-4', A2, '2026-12-01T13:00:00.000Z', 'My lots');
    const run = (await runs.get('run-1')) as SyncRunKept;

    for (const subject of [
      { run, runs },
      { run, beside: await runsBesideSummary(file, 'run-1') },
    ]) {
      const lines = await writtenAgainLines(subject, args);
      expect(lines).toEqual([
        expect.stringMatching(
          /^1 record\(s\) of the run were written again by a later run, My lots \(run-3, started 2026-12-01T12:00:00\.000Z\): .*sandforge-sync\.ts --remove /,
        ),
        expect.stringContaining('(run-2, started 2026-12-01T11:00:00.000Z)'),
        expect.stringMatching(
          /^such a record reads as changed since the run, and stays, .* with --include-changed, /,
        ),
      ]);
      expect(lines[0]).toContain(`${typedWord(runs.pathOf('run-3'))} --target TGT`);
    }
    expect((await writtenAgainLines({ run, runs }, { ...args, includeChanged: true })).at(-1)).toBe(
      'what the later runs wrote in them is deleted with them, as --include-changed asks',
    );
  });

  it('gives each line the folder the later run keeps its configuration in, as its removal takes it, or says to add it', async () => {
    const store = join(dir, 'kept here');
    savedConfigFolder(store, ['lots']);
    const gone = join(dir, 'moved since');
    keep('run-1', A1, '2026-12-01T10:00:00.000Z', 'sandforge-sync');
    keep('run-2', A1, '2026-12-01T11:00:00.000Z', 'sandforge-sync');
    keep('run-3', A1, '2026-12-01T12:00:00.000Z', 'lots', store);
    keep('run-4', A1, '2026-12-01T13:00:00.000Z', 'lots', gone);
    keep('run-5', A1, '2026-12-01T14:00:00.000Z', 'deleted-since', store);
    const lineOf = (runId: string) => `${typedWord(runs.pathOf(runId))} --target TGT`;

    const lines = await writtenAgainLines(
      { run: (await runs.get('run-1')) as SyncRunKept, runs },
      args,
    );

    expect(lines.slice(0, 4).map((line) => line.slice(line.indexOf(' --remove ') + 10))).toEqual([
      // No configuration there any more to tell: refused, exit 2, with its folder.
      lineOf('run-5'),
      `${lineOf('run-4')}, with --store <folder> added, naming the folder its saved ` +
        'configuration is kept in now, for the configuration to be told what the removal deleted',
      `${lineOf('run-3')} --store ${typedWord(store)}`,
      // Of no saved configuration.
      lineOf('run-2'),
    ]);
  });

  it('says nothing of a run no later one wrote over, of one taken back since, or read without the runs beside it', async () => {
    keep('run-1', A1, '2026-12-01T10:00:00.000Z');
    keep('run-2', A1, '2026-12-01T11:00:00.000Z');
    const first = (await runs.get('run-1')) as SyncRunKept;

    expect(
      await writtenAgainLines({ run: (await runs.get('run-2')) as SyncRunKept, runs }, args),
    ).toEqual([]);
    expect(await writtenAgainLines({ run: first, beside: { why: 'gone' } }, args)).toEqual([]);

    await runs.updateRemoval('run-2', (state) => ({
      ...state,
      undo: {
        removedAt: '2026-12-01T12:00:00.000Z',
        deleted: 1,
        alreadyGone: 0,
        kept: 0,
        refused: 0,
      },
      removalLeft: [],
    }));
    expect(await writtenAgainLines({ run: first, runs }, args)).toEqual([]);
  });

  it('names, of a seed, the sync of the folder next to its own that wrote over it', async () => {
    const seeds = nodeSeedRunCreations(dir);
    await seeds.record({
      runId: 'seed-1',
      targetOrgId: 'TGT',
      startedAt: '2026-12-01T09:00:00.000Z',
      status: 'success',
      objectResults: [{ objectApiName: 'Account', createdIds: [A1] }],
    });
    runs = nodeSyncRunCreations(dir);
    mkdirSync(dirname(runs.pathOf('run-2')));
    keep('run-2', A1, '2026-12-01T11:00:00.000Z');
    const store = nodeSyncRunCreations(dir, SEED_RUNS_DIR);

    const [again] = await writtenAgainLines(
      { run: (await store.get('seed-1')) as SyncRunKept, runs: store },
      args,
    );

    expect(again).toContain('(run-2, started 2026-12-01T11:00:00.000Z)');
    expect(again).toContain(`sandforge-sync.ts --remove ${typedWord(runs.pathOf('run-2'))}`);
  });
});

describe('notToldApartLines', () => {
  const counts = { planned: 2, refused: 0, reasons: [] };
  const result = {
    objects: [{ ...counts, objectApiName: 'Account', deleted: 0, alreadyGone: 0, keptChanged: 2 }],
    restored: [{ ...counts, objectApiName: 'Contact', restored: 3, keptChanged: 1 }],
  } as unknown as Parameters<typeof notToldApartLines>[1];
  const args = { target: 'TGT', includeChanged: false };
  const argv = ['--remove', 'my run.json', '--target', 'TGT'];

  it('says what could not be noted, what cannot be told apart, and the line that deletes it', () => {
    const [back, kept, ...more] = notToldApartLines(
      { beside: { why: 'gone' } },
      result,
      args,
      argv,
    );

    expect(more).toEqual([]);
    expect(back).toContain(
      'The 3 record(s) this removal gave back are not noted on the runs of TGT',
    );
    expect(kept).toContain('the 3 record(s) kept as changed since the run');
    expect(kept).toContain(
      `sandforge-sync.ts --remove ${typedWord('my run.json')} --target TGT --include-changed`,
    );
  });

  it('says the new Ids of the relations it made again are noted on none of them', () => {
    const undeleted = [{ ...counts, objectApiName: 'AccountContactRelation', undeleted: 0 }];
    const made = { objects: [], undeleted: undeleted.map((o) => ({ ...o, madeAgain: 2 })) };

    const lines = notToldApartLines(
      { beside: { why: 'gone' } },
      made as unknown as Parameters<typeof notToldApartLines>[1],
      args,
      argv,
    );

    expect(lines).toEqual([
      'The new Ids of the 2 relation(s) this removal made again are not noted on the runs of TGT ' +
        'before it: gone. If one of those runs wrote them, its removal leaves them in the org.',
    ]);
  });

  it('leaves out of what cannot be told apart the records someone else changed while the run wrote, and says the line takes them too', () => {
    const during = (keptChanged: number, keptChangedDuring: number) =>
      notToldApartLines(
        { beside: { why: 'gone' } },
        { objects: [{ keptChanged, keptChangedDuring }] },
        args,
        argv,
      );

    expect(during(5, 2)).toEqual([
      expect.stringMatching(
        /the 3 record\(s\) kept as changed since the run.*includes them, and with them the 2 someone else changed while it was still writing: /,
      ),
    ]);
    expect(during(2, 2)).toEqual([]);
  });

  it('says nothing when the runs were read, nothing was given back or kept, or changed records went', async () => {
    const beside = await runsBesideSummary(keep('run-1', A1, '2026-12-01T10:00:00.000Z'), 'run-1');
    expect(notToldApartLines({ beside }, result, args, argv)).toEqual([]);
    expect(notToldApartLines({}, result, args, argv)).toEqual([]);
    expect(notToldApartLines({ beside: { why: 'gone' } }, { objects: [] }, args, argv)).toEqual([]);
    expect(
      notToldApartLines(
        { beside: { why: 'gone' } },
        { objects: result.objects },
        { ...args, includeChanged: true },
        argv,
      ),
    ).toEqual([]);
  });
});

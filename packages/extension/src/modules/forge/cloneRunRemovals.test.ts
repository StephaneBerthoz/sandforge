import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { nodeRunJournal } from './ForgeRunJournal.js';
import {
  journalRemovalPlan,
  journalRemovalsAfter,
  lastRemovalOf,
  readEarlierRemovals,
  removalsPath,
  runKey,
  type EarlierRemovals,
} from './cloneRunRemovals.js';

/*
 * What the removals of a clone of the command line keep beside its summary or
 * its journal, read without the clone script: by what lists what this machine
 * left in an org.
 */

const ORG = '00D000000000001AAA';
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-clone-removals-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('journalRemovalPlan', () => {
  // The command's own plan of the same journal is held to this one in
  // sandforge-audit.test.ts, beside the clone script.
  it('plans every record a journal says its run created, children first, never one it linked to', async () => {
    const journals = nodeRunJournal(dir);
    const from = new Date('2026-12-02T09:00:00.000Z');
    await journals.begin('run-1', ORG, from);
    const store = journals.open('run-1');
    store.beginPart(from);
    store.setMapping('created', fakeId('001', 901), fakeId('001', 1), 'Account');
    store.setMapping('created', fakeId('003', 901), fakeId('003', 1), 'Contact');
    store.setMapping('existing', fakeId('001', 902), fakeId('001', 2), 'Account');
    store.close();
    const path = journals.pathOf('run-1');
    const read = await journals.readAt(path, 'all');
    if (!read) throw new Error('no journal');

    expect(journalRemovalPlan(read)).toEqual([
      { objectApiName: 'Contact', ids: [fakeId('003', 1)] },
      { objectApiName: 'Account', ids: [fakeId('001', 1)] },
    ]);
  });
});

describe('the removals file', () => {
  it('sits beside the summary or the journal, and is told by the records of its run', () => {
    expect(removalsPath(join(dir, 'clone.json'))).toBe(join(dir, 'clone.removals.json'));
    expect(removalsPath(join(dir, 'run-1.ndjson'))).toBe(join(dir, 'run-1.ndjson.removals.json'));
    const plan = [{ objectApiName: 'Account', ids: [fakeId('001', 1)] }];
    const file = join(dir, 'clone.removals.json');
    writeFileSync(
      file,
      JSON.stringify({
        tool: 'sandforge-clone',
        version: 1,
        run: runKey(plan),
        removalStamps: {},
        removalSpans: [],
        removalLeft: [],
      }),
    );

    expect(readEarlierRemovals(readFileSync(file, 'utf8'), runKey(plan))).toEqual({
      earlier: { removalStamps: {}, removalSpans: [], removalLeft: [] },
    });
    expect(readEarlierRemovals(readFileSync(file, 'utf8'), 'another run')).toEqual({
      otherRun: true,
    });
  });
});

/*
 * A second removal kept as a colleague's what an integration had changed: what
 * the first one had counted of who wrote to the run's records was kept nowhere.
 */
describe('what a removal counted, in the file it keeps', () => {
  const plan = [{ objectApiName: 'Account', ids: [fakeId('001', 1)] }];
  const lastModified = [
    {
      objectApiName: 'Account',
      records: 1,
      by: [{ userId: '005000000000002AAA', records: 1, soon: 1 }],
    },
  ];
  const ran = {
    first: '2026-12-02T10:00:00.000Z',
    last: '2026-12-02T10:00:20.000Z',
    userId: '005000000000001AAA',
  };
  const swept = { sweptAt: ran.last, deleted: 0, keptChanged: 0, refused: 1 };
  const text = JSON.stringify({
    tool: 'sandforge-clone',
    version: 1,
    run: runKey(plan),
    removalStamps: {},
    removalSpans: [{ ...ran, counted: { parts: ['0'], lastModified } }],
    sweep: { ...swept, lastModified },
  });

  it('is read back by the next removal, with when it ran', () => {
    expect(readEarlierRemovals(text, runKey(plan))).toEqual({
      earlier: {
        removalStamps: {},
        removalSpans: [{ ...ran, counted: { parts: ['0'], lastModified } }],
        sweep: { ...swept, lastModified },
      },
    });
  });

  it('is read back with the records someone changed as the removal waited for the connection', () => {
    const told = text.replace('"counted"', `"changedAsItWrote":["${fakeId('07k', 1)}"],"counted"`);

    const { earlier } = readEarlierRemovals(told, runKey(plan)) as {
      earlier: { removalSpans: unknown[] };
    };
    expect(earlier.removalSpans).toEqual([
      { ...ran, changedAsItWrote: [fakeId('07k', 1)], counted: { parts: ['0'], lastModified } },
    ]);
  });

  it('refuses no removal when it does not read: the rest of the file stands', () => {
    const read = readEarlierRemovals(text.replaceAll('"soon":1', '"soon":-1'), runKey(plan));

    expect(read).toEqual({ earlier: { removalStamps: {}, removalSpans: [ran], sweep: swept } });
  });
});

/*
 * A removal of a run's summary kept what it did beside the summary alone,
 * unless the run was cut and taken up: what this machine left in the org is
 * read from the journal and the file beside it, and a run taken back from a
 * summary saved elsewhere read as left, every record of it.
 */
describe('journalRemovalsAfter', () => {
  const CREATED = [
    { objectApiName: 'Contact', ids: [fakeId('003', 1), fakeId('003', 2)] },
    { objectApiName: 'Account', ids: [fakeId('001', 1)] },
  ];
  const STAMPS = { [fakeId('001', 1)]: '2026-12-02T10:00:07.000+0000' };
  const SPAN = {
    first: '2026-12-02T10:00:00.000Z',
    last: '2026-12-02T10:00:20.000Z',
    userId: '005000000000001AAA',
  };

  it('keeps beside the journal what a removal of the summary took, the records still to take and how it ended', () => {
    expect(
      journalRemovalsAfter(
        { key: 'the-run', created: CREATED },
        {
          stamps: STAMPS,
          span: SPAN,
          gone: [fakeId('003', 1), fakeId('003', 2)],
          lastRemoval: { status: 'partial', keptChanged: 1 },
        },
      ),
    ).toEqual({
      tool: 'sandforge-clone',
      version: 1,
      run: 'the-run',
      removalStamps: STAMPS,
      removalSpans: [SPAN],
      removalLeft: [fakeId('001', 1)],
      lastRemoval: { status: 'partial', keptChanged: 1 },
    });
  });

  it('takes from what earlier removals left only what this one took, an id told by its first fifteen letters', () => {
    const earlier = {
      removalStamps: { [fakeId('003', 9)]: '2026-12-01T09:00:00.000+0000' },
      removalSpans: [
        { ...SPAN, first: '2026-12-01T09:00:00.000Z', last: '2026-12-01T09:00:01.000Z' },
      ],
      removalLeft: [fakeId('003', 2), fakeId('001', 1)],
      made: [fakeId('00T', 1)],
      lastRemoval: { status: 'partial' as const, keptChanged: 2 },
    };

    const after = journalRemovalsAfter(
      { key: 'the-run', created: CREATED, earlier },
      { stamps: STAMPS, span: SPAN, gone: [fakeId('003', 2).slice(0, 15)], lastRemoval: undefined },
    );

    expect(after).toEqual({
      tool: 'sandforge-clone',
      version: 1,
      run: 'the-run',
      removalStamps: { ...earlier.removalStamps, ...STAMPS },
      removalSpans: [...earlier.removalSpans, SPAN],
      removalLeft: [fakeId('001', 1)],
      made: [fakeId('00T', 1)],
    });
  });

  it('keeps how many relations of contacts the target held are left with what the run filled, until a removal leaves none', () => {
    const after = (earlier: { relationsLeft?: number } | undefined, relationsLeft?: number) =>
      journalRemovalsAfter(
        {
          key: 'the-run',
          created: CREATED,
          ...(earlier
            ? { earlier: { removalStamps: {}, removalSpans: [], removalLeft: [], ...earlier } }
            : {}),
        },
        {
          stamps: {},
          gone: [],
          lastRemoval: undefined,
          ...(relationsLeft !== undefined ? { relationsLeft } : {}),
        },
      );

    expect(after(undefined, 2)?.relationsLeft).toBe(2);
    expect(after({ relationsLeft: 2 }, 0)?.relationsLeft).toBe(0);
    // A removal that set out to empty none leaves what the last one said.
    expect(after({ relationsLeft: 2 })).toBeUndefined();
    const kept = after(undefined, 2);
    expect(readEarlierRemovals(JSON.stringify(kept), 'the-run')).toMatchObject({
      earlier: { relationsLeft: 2 },
    });
    expect(lastRemovalOf('partial', [{ keptChanged: 1 }], { keptChanged: 2 })).toEqual({
      status: 'partial',
      keptChanged: 3,
    });
  });

  it('keeps the Bulk API jobs still writing as the last removal ended, until one finds none', () => {
    const JOB = { objectApiName: 'Case', jobId: '750000000000004AAA', rows: 2 };
    const after = (
      earlier: Pick<EarlierRemovals, 'jobsUnderway'>,
      jobs?: Parameters<typeof journalRemovalsAfter>[1]['jobs'],
    ) =>
      journalRemovalsAfter(
        {
          key: 'the-run',
          created: CREATED,
          earlier: { removalStamps: {}, removalSpans: [], removalLeft: [], ...earlier },
        },
        { stamps: {}, gone: [], lastRemoval: undefined, ...(jobs ? { jobs } : {}) },
      );

    const kept = after({}, [{ ...JOB, state: 'InProgress', processed: 1 }]);
    expect(kept?.jobsUnderway).toEqual([JOB]);
    expect(readEarlierRemovals(JSON.stringify(kept), 'the-run')).toMatchObject({
      earlier: { jobsUnderway: [JOB] },
    });
    // Asked by one that could not look, it is as the last one said; found ended, it is said no more.
    expect(after({ jobsUnderway: [JOB] })).toBeUndefined();
    expect(after({ jobsUnderway: [JOB] }, [JOB])).toBeUndefined();
    const ended = after({ jobsUnderway: [JOB] }, []);
    expect(ended).toBeDefined();
    expect(ended).not.toHaveProperty('jobsUnderway');
  });

  it('adds nothing for a removal that stamped nothing, took nothing, did not say when it ran and ended as the last did', () => {
    expect(
      journalRemovalsAfter(
        { key: 'the-run', created: CREATED },
        { stamps: {}, gone: [], lastRemoval: undefined },
      ),
    ).toBeUndefined();
  });
});

import { describe, expect, it } from 'vitest';

import type {
  CheckpointRewindEnded,
  CheckpointRewindListed,
  CheckpointRewindUndone,
} from '../types/checkpoint.types.js';
import {
  REWOUND_MARGIN_MS,
  backAfterRemoval,
  rewoundMarkOf,
  rewoundNow,
  type RewoundRun,
} from './rewound-marks.js';

/*
 * A checkpoint taken from 10:00 to 10:05, org clock, and a rewind to it from
 * 12:00 to 12:10; the org's clock runs a minute ahead of this machine's,
 * which dates the runs. On this machine's clock the bounds are then 09:59,
 * 10:04, 11:59 and 12:09.
 */
const AHEAD = 60_000;
const at = (hhmm: string, offset = 0): string =>
  new Date(Date.parse(`2026-10-28T${hhmm}:00.000Z`) + offset).toISOString();
const ms = (iso: string): number => Date.parse(iso);
const M = REWOUND_MARGIN_MS;
const T0 = ms(at('09:59'));
const T1 = ms(at('10:04'));
const TR = ms(at('11:59'));
const END = ms(at('12:09'));
const NOW = ms(at('18:00'));

function rewind(change: Partial<CheckpointRewindEnded> = {}): CheckpointRewindListed {
  return {
    kind: 'rewind',
    rewindId: 'rw-20261028-120000-aaaa',
    checkpointId: 'ck-20261028-100000-aaaa',
    checkpointName: 'Before UAT',
    organizationId: '00D000000000001AAA',
    mode: 'picked',
    objects: ['Account', 'Contact'],
    readFrom: at('10:00'),
    takenAt: at('10:05'),
    startedAt: at('12:00'),
    endedAt: at('12:10'),
    orgAheadMs: AHEAD,
    status: 'success',
    totals: { deleted: 3, restored: 1, undeleted: 0, recreated: 0 },
    ...change,
    orgIds: ['org-dev'],
  } as CheckpointRewindListed;
}

function undo(change: Partial<CheckpointRewindUndone> = {}): CheckpointRewindListed {
  return {
    kind: 'undo',
    rewindId: 'rw-20261028-120000-aaaa',
    checkpointId: 'ck-20261028-100000-aaaa',
    organizationId: '00D000000000001AAA',
    status: 'success',
    undoneAt: at('13:00'),
    ...change,
    orgIds: ['org-dev'],
  } as CheckpointRewindListed;
}

/** A run of `org-dev` from `start` to `end`, machine clock, in milliseconds. */
function run(start: number, end: number, change: Partial<RewoundRun> = {}): RewoundRun {
  return {
    orgId: 'org-dev',
    startedAt: new Date(start).toISOString(),
    endedAt: new Date(end).toISOString(),
    objects: ['Account'],
    ...change,
  };
}

describe('rewoundMarkOf', () => {
  it('marks rewound whole a run that wrote between the end of the take and the start of the rewind', () => {
    const mark = rewoundMarkOf(run(ms(at('11:00')), ms(at('11:05'))), [rewind()], NOW);

    expect(mark).toEqual({
      kind: 'rewound',
      rewindId: 'rw-20261028-120000-aaaa',
      checkpointId: 'ck-20261028-100000-aaaa',
      checkpointName: 'Before UAT',
      at: at('12:09'),
      leftSome: false,
      outside: [],
    });
  });

  it('never marks a run that ended before the take began: the checkpoint holds its records', () => {
    expect(rewoundMarkOf(run(ms(at('08:00')), T0 - M - 1), [rewind()], NOW)).toBeUndefined();
  });

  it('marks in part a run that reached the margin before the take, and one that ran as it was taken', () => {
    expect(rewoundMarkOf(run(ms(at('08:00')), T0 - M), [rewind()], NOW)?.kind).toBe('partly');
    expect(rewoundMarkOf(run(T0 + 1_000, T1 - 1_000), [rewind()], NOW)?.kind).toBe('partly');
  });

  it('holds each bound of the take and of the rewind to the millisecond', () => {
    const between = (start: number, end: number) =>
      rewoundMarkOf(run(start, end), [rewind()], NOW)?.kind;

    expect(between(T1 + M, TR - M - 1)).toBe('partly');
    expect(between(T1 + M + 1, TR - M - 1)).toBe('rewound');
    expect(between(T1 + M + 1, TR - M)).toBe('partly');
    // During the rewind, and up to its end and the margin after it.
    expect(between(TR, END)).toBe('partly');
    expect(between(END + M, END + M + 60_000)).toBe('partly');
    expect(between(END + M + 1, END + M + 60_000)).toBeUndefined();
  });

  it('reads the bounds on this machine’s clock through how far the org’s was ahead', () => {
    // The run ends on T0 less the margin, on this machine's clock.
    const edge = run(ms(at('08:00')), T0 - M);
    expect(rewoundMarkOf(edge, [rewind()], NOW)?.kind).toBe('partly');
    // The org a millisecond less ahead, T0 falls a millisecond later here: the run ended before.
    expect(rewoundMarkOf(edge, [rewind({ orgAheadMs: AHEAD - 1 })], NOW)).toBeUndefined();
    // A rewind that never read the org's clock reads the two as one: T0 a minute later still.
    expect(rewoundMarkOf(edge, [rewind({ orgAheadMs: undefined })], NOW)).toBeUndefined();
  });

  it('marks rewound whole a run that took the checkpoint first, its reads begun before the take', () => {
    // Read from 09:58, the checkpoint taken first from 10:00 to 10:05, then written to 10:20.
    const tookItFirst = run(ms(at('09:58')), ms(at('10:20')), {
      checkpointId: 'ck-20261028-100000-aaaa',
    });

    expect(rewoundMarkOf(tookItFirst, [rewind()], NOW)?.kind).toBe('rewound');
    // Dated alone, the same run reads as one that ran as the checkpoint was taken.
    expect(rewoundMarkOf({ ...tookItFirst, checkpointId: undefined }, [rewind()], NOW)?.kind).toBe(
      'partly',
    );
    // Another checkpoint's id says nothing of when the run wrote.
    expect(
      rewoundMarkOf({ ...tookItFirst, checkpointId: 'ck-20261028-090000-bbbb' }, [rewind()], NOW)
        ?.kind,
    ).toBe('partly');
  });

  it('marks in part a run that took the checkpoint first and still wrote as the rewind read', () => {
    const stillWriting = run(ms(at('09:58')), TR, { checkpointId: 'ck-20261028-100000-aaaa' });

    expect(rewoundMarkOf(stillWriting, [rewind()], NOW)?.kind).toBe('partly');
    expect(rewoundMarkOf(stillWriting, [rewind({ status: 'cancelled' })], NOW)?.kind).toBe(
      'stopped',
    );
  });

  it('marks nothing on another org’s run', () => {
    const other = run(ms(at('11:00')), ms(at('11:05')), { orgId: 'org-other' });

    expect(rewoundMarkOf(other, [rewind(), undo()], NOW)).toBeUndefined();
  });

  it('dates to now a run still writing', () => {
    const writing: RewoundRun = { orgId: 'org-dev', startedAt: at('11:00'), objects: ['Account'] };

    expect(rewoundMarkOf(writing, [rewind()], ms(at('11:05')))?.kind).toBe('rewound');
    expect(rewoundMarkOf(writing, [rewind()], ms(at('12:00')))?.kind).toBe('partly');
  });

  it('says a rewind stopped part way, and one that left records', () => {
    const between = run(ms(at('11:00')), ms(at('11:05')));

    expect(rewoundMarkOf(between, [rewind({ status: 'cancelled' })], NOW)?.kind).toBe('stopped');
    for (const status of ['partial', 'unstable', 'failure'] as const) {
      expect(rewoundMarkOf(between, [rewind({ status })], NOW)?.leftSome).toBe(true);
    }
    expect(rewoundMarkOf(between, [rewind()], NOW)?.leftSome).toBe(false);
  });

  it('says an unstable rewind left records only when some still differed at its end, and as before of a line that does not say', () => {
    const between = run(ms(at('11:00')), ms(at('11:05')));
    const unstable = (change: Partial<CheckpointRewindEnded>) =>
      rewoundMarkOf(between, [rewind({ status: 'unstable', ...change })], NOW)?.leftSome;

    // Someone's change was maybe written over, and nothing differs since.
    expect(unstable({ stillDiffers: false })).toBe(false);
    // Someone's change was left as they made it.
    expect(unstable({ stillDiffers: true })).toBe(true);
    expect(unstable({})).toBe(true);
  });

  it('says when an undo took the rewind back', () => {
    const mark = rewoundMarkOf(run(ms(at('11:00')), ms(at('11:05'))), [rewind(), undo()], NOW);

    expect(mark?.undoneAt).toBe(at('13:00'));
  });

  it('reads the last line of a rewind taken up after a stop, under the same id', () => {
    const lines = [rewind({ status: 'cancelled' }), rewind({ status: 'success' })];

    expect(rewoundMarkOf(run(ms(at('11:00')), ms(at('11:05'))), lines, NOW)?.kind).toBe('rewound');
  });

  it('names the rewind that took the run’s writes back: the oldest gone through and not undone', () => {
    const between = run(ms(at('11:00')), ms(at('11:05')));
    const later = rewind({
      rewindId: 'rw-20261028-150000-bbbb',
      checkpointName: 'Earlier still',
      readFrom: at('09:00'),
      takenAt: at('09:01'),
      startedAt: at('15:00'),
      endedAt: at('15:05'),
    });

    expect(rewoundMarkOf(between, [rewind(), later], NOW)?.checkpointName).toBe('Before UAT');
    // Undone, the first gave the run's records back, and the second took them.
    expect(rewoundMarkOf(between, [rewind(), undo(), later], NOW)?.checkpointName).toBe(
      'Earlier still',
    );
    // Stopped part way, the first took some of them; the second, the rest.
    expect(
      rewoundMarkOf(between, [rewind({ status: 'cancelled' }), later], NOW)?.checkpointName,
    ).toBe('Earlier still');
    // Both undone: the latest says the records came back.
    const laterUndone = undo({ rewindId: 'rw-20261028-150000-bbbb', undoneAt: at('16:00') });
    const both = rewoundMarkOf(between, [rewind(), undo(), later, laterUndone], NOW);
    expect([both?.checkpointName, both?.undoneAt]).toEqual(['Earlier still', at('16:00')]);
  });

  it('names the run’s objects the checkpoint did not hold, whatever their case, and marks none when it held none of them', () => {
    const between = (objects: string[]) =>
      rewoundMarkOf(run(ms(at('11:00')), ms(at('11:05')), { objects }), [rewind()], NOW);

    expect(between(['account', 'Opportunity', 'Opportunity'])?.outside).toEqual(['Opportunity']);
    expect(between(['Opportunity', 'Case'])).toBeUndefined();
    // Unknown objects read as within the checkpoint.
    expect(between([])?.outside).toEqual([]);
  });

  it('marks nothing on a run of objects a rewind limited to others left out, and names those left out of a run it took back in part', () => {
    const limited = rewind({ limitedTo: ['Account'] });
    const between = (objects: string[]) =>
      rewoundMarkOf(run(ms(at('11:00')), ms(at('11:05')), { objects }), [limited], NOW);

    // A Sync of contacts, after a rewind of the accounts alone: not taken back.
    expect(between(['Contact'])).toBeUndefined();
    expect(between(['contact', 'Opportunity'])).toBeUndefined();
    // A run of both: its accounts taken back, its contacts not.
    const both = between(['Account', 'Contact']);
    expect(both?.kind).toBe('rewound');
    expect(both?.notPicked).toEqual(['Contact']);
    expect(between(['Account'])?.notPicked).toBeUndefined();
    // A history that does not say what it wrote: every object left out is named.
    expect(between([])?.notPicked).toEqual(['Contact']);
  });

  it('reads a line written before a rewind could be limited as a rewind of every object', () => {
    const mark = rewoundMarkOf(
      run(ms(at('11:00')), ms(at('11:05')), { objects: ['Contact'] }),
      [rewind()],
      NOW,
    );

    expect(mark?.kind).toBe('rewound');
    expect(mark?.notPicked).toBeUndefined();
  });

  it('marks nothing for a run or a rewind whose dates are not dates', () => {
    const between = run(ms(at('11:00')), ms(at('11:05')));

    expect(rewoundMarkOf({ ...between, startedAt: 'yesterday' }, [rewind()], NOW)).toBeUndefined();
    expect(rewoundMarkOf(between, [rewind({ endedAt: 'never' })], NOW)).toBeUndefined();
  });
});

describe('backAfterRemoval', () => {
  // A seed between the take and the rewind, which deleted its records at
  // 12:00 to 12:10; on this machine's clock the rewind ended at 12:09.
  const between = run(ms(at('11:00')), ms(at('11:05')));
  const undone = rewoundMarkOf(between, [rewind(), undo({ undoneAt: at('14:00') })], NOW);

  it('says the records came back when the undo ended after a removal the rewind had ended before', () => {
    // The removal at 13:00 found them gone; the undo at 14:00 brought them back.
    expect(backAfterRemoval(undone, at('13:00'))).toBe(true);
  });

  it('says nothing came back when the removal ended after the undo, or before the rewind', () => {
    // Removed at 15:00, after the undo: it took the records the undo brought back.
    expect(backAfterRemoval(undone, at('15:00'))).toBe(false);
    // Removed at 11:30, before the rewind: the removal deleted them itself,
    // and the undo of a rewind that found them gone brings none back.
    expect(backAfterRemoval(undone, at('11:30'))).toBe(false);
    // Within two minutes of the rewind's end, the removal reads as after it.
    expect(backAfterRemoval(undone, new Date(END - M).toISOString())).toBe(true);
    expect(backAfterRemoval(undone, new Date(END - M - 1).toISOString())).toBe(false);
  });

  it('says nothing came back without an undo, a removal, or dates that read', () => {
    const kept = rewoundMarkOf(between, [rewind()], NOW);

    expect(kept?.undoneAt).toBeUndefined();
    expect(backAfterRemoval(kept, at('13:00'))).toBe(false);
    expect(backAfterRemoval(undone, undefined)).toBe(false);
    expect(backAfterRemoval(undefined, at('13:00'))).toBe(false);
    expect(backAfterRemoval(undone, 'yesterday')).toBe(false);
  });

  it('says nothing came back once a later rewind that was not undone took the run back again', () => {
    const later = rewind({
      rewindId: 'rw-20261028-150000-bbbb',
      startedAt: at('15:00'),
      endedAt: at('15:10'),
    });
    const again = rewoundMarkOf(between, [rewind(), undo({ undoneAt: at('14:00') }), later], NOW);

    expect(backAfterRemoval(again, at('13:00'))).toBe(false);
  });
});

describe('rewoundNow', () => {
  const between = run(ms(at('11:00')), ms(at('11:05')));
  const now = (of: RewoundRun, records: CheckpointRewindListed[]) =>
    rewoundNow(rewoundMarkOf(of, records, NOW));

  it('says a run a rewind took back whole, and since when', () => {
    expect(now(between, [rewind()])).toEqual({ whole: true, at: at('12:09') });
  });

  it('says in part whatever leaves some of its records in the org', () => {
    const wrote = run(ms(at('11:00')), ms(at('11:05')), { objects: ['Account', 'Case'] });
    for (const [of, ledger] of [
      [between, rewind({ status: 'cancelled' })],
      [between, rewind({ status: 'partial' })],
      [wrote, rewind()],
      [wrote, rewind({ objects: ['Account', 'Case'], limitedTo: ['Account'] })],
      [run(T1 + 1_000, T1 + 60_000), rewind()],
    ] as const) {
      expect(now(of, [ledger])).toEqual({ whole: false, at: at('12:09') });
    }
  });

  it('says nothing of a run no rewind took back, nor of one whose rewind was undone', () => {
    expect(rewoundNow(undefined)).toBeUndefined();
    expect(now(between, [rewind(), undo()])).toBeUndefined();
  });

  it('says nothing of a run that had ended as the checkpoint began, close as it was', () => {
    // A checkpoint taken from the results of a run, seconds after it ended,
    // holds all of it. The line still reads it as rewound in part.
    const justBefore = run(ms(at('09:50')), T0 - 20_000);
    expect(rewoundMarkOf(justBefore, [rewind()], NOW)?.kind).toBe('partly');
    expect(now(justBefore, [rewind()])).toBeUndefined();
    expect(now(run(ms(at('09:50')), T0 + 1), [rewind()])).toMatchObject({ whole: false });
    // A rewind stopped part way kept it as well; one to the checkpoint the run
    // itself took first, whatever the clocks say, did not.
    expect(now(justBefore, [rewind({ status: 'cancelled' })])).toBeUndefined();
    const own = run(ms(at('09:50')), T0 - 20_000, { checkpointId: rewind().checkpointId });
    expect(now(own, [rewind()])).toMatchObject({ whole: true });
    // Rewound since to a checkpoint from before it too, it is gone.
    const further = rewind({
      rewindId: 'rw-20261028-150000-bbbb',
      readFrom: at('08:00'),
      takenAt: at('08:01'),
      startedAt: at('15:00'),
      endedAt: at('15:05'),
    });
    expect(now(justBefore, [rewind(), further])).toBeDefined();
  });
});

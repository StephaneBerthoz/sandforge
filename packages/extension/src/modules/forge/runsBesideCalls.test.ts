import { describe, expect, it } from 'vitest';
import {
  OTHER_RUN_LEEWAY_MS,
  callSpan,
  createdBy,
  mayHaveWritten,
  runsThatMayHaveWritten,
  spansMeet,
  unansweredWrite,
  type OtherRun,
} from './runsBesideCalls.js';

const SENT = Date.parse('2026-09-20T10:02:05.000Z');
const MINUTE = 60_000;
/** The time the org may have run the call in: ten minutes from when it went. */
const DURING = { from: SENT, to: SENT + 10 * MINUTE };
const iso = (at: number): string => new Date(at).toISOString();

describe('mayHaveWritten', () => {
  const unnamed = (over: Partial<OtherRun>): OtherRun => ({ ids: [], idsUntold: true, ...over });

  it('names a run whose records are not named, that wrote in the time of the call', () => {
    const run = unnamed({
      action: 'sync_execute',
      from: SENT + 2 * MINUTE,
      to: SENT + 3 * MINUTE,
    });

    expect(mayHaveWritten(run, 'Account', DURING)).toEqual({
      action: 'sync_execute',
      from: iso(SENT + 2 * MINUTE),
      to: iso(SENT + 3 * MINUTE),
    });
  });

  it('gives the two clocks a minute, and no more', () => {
    const until = (to: number) => mayHaveWritten(unnamed({ from: 0, to }), 'Account', DURING);

    expect(until(SENT - OTHER_RUN_LEEWAY_MS)).toBeDefined();
    expect(until(SENT - OTHER_RUN_LEEWAY_MS - 1)).toBeUndefined();
    const since = (from: number) =>
      mayHaveWritten(unnamed({ from, to: from + MINUTE }), 'Account', DURING);
    expect(since(DURING.to + OTHER_RUN_LEEWAY_MS)).toBeDefined();
    expect(since(DURING.to + OTHER_RUN_LEEWAY_MS + 1)).toBeUndefined();
  });

  it('counts ten minutes past its end for one whose last call nothing says was answered', () => {
    const ended = { from: SENT - 30 * MINUTE, to: SENT - 8 * MINUTE };

    expect(mayHaveWritten(unnamed(ended), 'Account', DURING)).toBeUndefined();
    expect(mayHaveWritten(unnamed({ ...ended, lastCallUntold: true }), 'Account', DURING)).toEqual({
      from: iso(ended.from),
      to: iso(ended.to),
    });
  });

  it('takes one dated by its end alone for having begun at any time before it, and one not dated for there', () => {
    const at = DURING.to + 60 * MINUTE;

    expect(mayHaveWritten(unnamed({ from: at, to: at }), 'Account', DURING)).toEqual({
      to: iso(at),
    });
    expect(mayHaveWritten(unnamed({}), 'Account', DURING)).toEqual({});
  });

  it('leaves out a run that names its records, and one that creates none', () => {
    const span = { from: SENT, to: SENT + MINUTE };

    expect(mayHaveWritten({ ids: ['001'], ...span }, 'Account', DURING)).toBeUndefined();
    expect(
      mayHaveWritten(unnamed({ ...span, createsNone: true }), 'Account', DURING),
    ).toBeUndefined();
  });

  it('names a run that names its records by its own calls no answer came for, of that object alone', () => {
    const run: OtherRun = {
      ids: ['001'],
      action: 'seed_csv_import',
      from: 0,
      to: 1,
      unanswered: [
        unansweredWrite({ objectApiName: 'account', at: iso(SENT + 4 * MINUTE) }),
        unansweredWrite({ objectApiName: 'Contact', at: iso(SENT) }),
      ],
    };

    expect(mayHaveWritten(run, 'Account', DURING)).toEqual({
      action: 'seed_csv_import',
      from: iso(SENT + 4 * MINUTE),
      to: iso(SENT + 14 * MINUTE),
      unanswered: true,
    });
    expect(mayHaveWritten(run, 'Lead', DURING)).toBeUndefined();
    expect(
      runsThatMayHaveWritten([run, unnamed({})], 'Contact', DURING).map((one) => one.unanswered),
    ).toEqual([true, undefined]);
  });
});

describe('unansweredWrite', () => {
  it('runs ten minutes from when a call went, and a day for a Bulk API job', () => {
    const at = iso(SENT);

    expect(unansweredWrite({ objectApiName: 'Account', at })).toEqual({
      objectApiName: 'Account',
      from: SENT,
      to: SENT + 10 * MINUTE,
    });
    expect(unansweredWrite({ objectApiName: 'Account', at, job: '750' }).to).toBe(
      SENT + 24 * 60 * MINUTE,
    );
    const firstAt = iso(SENT - 8 * MINUTE);
    expect(unansweredWrite({ objectApiName: 'Account', at, firstAt })).toEqual({
      objectApiName: 'Account',
      from: SENT - 8 * MINUTE,
      to: SENT + 10 * MINUTE,
    });
  });
});

describe('callSpan', () => {
  it('runs from the earlier of the two clocks to ten minutes past the later', () => {
    const during = { from: SENT, to: SENT + 13 * MINUTE };

    expect(callSpan(SENT, SENT + 3 * MINUTE)).toEqual(during);
    expect(callSpan(SENT + 3 * MINUTE, SENT)).toEqual(during);
    // From the first of its sends, of a call that went several times.
    const first = SENT - 8 * MINUTE;
    expect(callSpan(SENT, SENT + 3 * MINUTE, first)).toEqual({ ...during, from: first });
    expect(callSpan(SENT + 3 * MINUTE, SENT, first + 3 * MINUTE)).toEqual({
      ...during,
      from: first,
    });
  });
});

describe('createdBy', () => {
  it('leaves out the records a run only wrote over, an id in 15 characters or 18', () => {
    const [made, over] = ['003000000000001AAA', '003000000000002AAA'];

    expect(createdBy({ ids: [made, over], wroteOver: [over.slice(0, 15)] })).toEqual([made]);
    expect(createdBy({ ids: [made, over] })).toEqual([made, over]);
  });
});

describe('spansMeet', () => {
  it('takes a span with a side not dated for meeting any on that side', () => {
    expect(spansMeet({ from: Number.NaN, to: Number.NaN }, DURING)).toBe(true);
    expect(spansMeet({ from: Number.NaN, to: SENT - 5 * MINUTE }, DURING)).toBe(false);
  });
});

import { describe, it, expect } from 'vitest';
import {
  LONGEST_CALL_MS,
  callEndsWords,
  callLeftMs,
  endsAt,
  mayStillRunWords,
} from './callStillRunning.js';

const SENT = Date.parse('2026-12-29T11:07:57.000Z');

describe('how long a call without an answer may still run', () => {
  it('is what is left of the ten minutes Salesforce lets a transaction run', () => {
    expect(callLeftMs(SENT, SENT)).toBe(LONGEST_CALL_MS);
    expect(callLeftMs(SENT, SENT + 31_000)).toBe(LONGEST_CALL_MS - 31_000);
    expect(callLeftMs(SENT, SENT + LONGEST_CALL_MS - 1)).toBe(1);
  });

  it('is nothing once they have passed', () => {
    expect(callLeftMs(SENT, SENT + LONGEST_CALL_MS)).toBe(0);
    expect(callLeftMs(SENT, SENT + 24 * 60 * 60_000)).toBe(0);
  });

  it('is never more than them, and all of them when a date cannot be read', () => {
    expect(callLeftMs(SENT + 3_600_000, SENT)).toBe(LONGEST_CALL_MS);
    expect(callLeftMs(Number.NaN, SENT)).toBe(LONGEST_CALL_MS);
    expect(callLeftMs(SENT, Number.NaN)).toBe(LONGEST_CALL_MS);
  });

  it('is said by the date it ends and the minutes until then, rounded up', () => {
    const until = endsAt(61_200, SENT);
    expect(until).toBe('2026-12-29T11:08:59Z');
    expect(callEndsWords(until, 61_200)).toBe('2026-12-29T11:08:59Z, in about 2 minute(s)');
    // Ten minutes to the second it is rounded to are not eleven.
    expect(callEndsWords(until, LONGEST_CALL_MS + 900)).toContain('in about 10 minute(s)');
    expect(callEndsWords(until, 10)).toBe('2026-12-29T11:08:59Z, in about 1 minute(s)');
  });

  it('is said of a call not settled yet, with the time to ask again', () => {
    expect(mayStillRunWords('2026-12-29T11:17:57Z', 7 * 60_000)).toBe(
      'the org may still be running it, which Salesforce lets last ten minutes at most, and what ' +
        'it writes would come after this read: ask again from 2026-12-29T11:17:57Z, in about 7 ' +
        'minute(s)',
    );
  });
});

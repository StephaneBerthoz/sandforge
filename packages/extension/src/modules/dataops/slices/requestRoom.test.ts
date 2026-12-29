import { describe, expect, it } from 'vitest';

import { RequestTally } from '../../../core/connection/requestTally.js';
import {
  aboutFirstSlice,
  boundTooLowMessage,
  lastCheckLeft,
  MASKING_API_STOP_PERCENT,
  pastBound,
  RequestRoom,
  RULES_READS,
  sliceBudgetStop,
} from './requestRoom.js';

/** A run that sent `sent` requests of the `most` it was given. */
function roomOf(sent: number, most?: number): { room: RequestRoom; tally: RequestTally } {
  const tally = new RequestTally();
  tally.add(sent);
  return { tally, room: new RequestRoom(tally, most) };
}

describe('RequestRoom', () => {
  it('has room for a step only with what the run owes as it ends: its mute given back, what its rules wrote read', () => {
    const { room } = roomOf(30, 40);
    expect(room.has(10)).toBe(true);
    expect(room.has(11)).toBe(false);

    room.mute = 3;
    room.rules = () => RULES_READS;

    expect(room.owed()).toBe(5);
    expect(room.has(5)).toBe(true);
    expect(room.has(6)).toBe(false);
  });

  it('has room for anything without a bound', () => {
    expect(roomOf(1_000_000).room.has(1_000_000)).toBe(true);
  });

  it('spends on the read of its rules what it kept for it, and keeps it again when the read ends, failed or not', async () => {
    const { room } = roomOf(38, 40);
    room.rules = () => RULES_READS;

    await expect(
      room.forRules(() => {
        expect(room.owed()).toBe(0);
        return Promise.reject(new Error('refused'));
      }),
    ).rejects.toThrow('refused');

    expect(room.owed()).toBe(RULES_READS);
  });

  it('owes its mute no more once it is given back', async () => {
    const { room } = roomOf(40, 40);
    room.mute = 3;

    await expect(room.forMute(() => Promise.resolve('given back'))).resolves.toBe('given back');

    expect(room.owed()).toBe(0);
  });
});

describe('sliceBudgetStop', () => {
  it('stops before a slice past its bound, with what the run sent and what the slice and the end of the run take', () => {
    const { room } = roomOf(32, 40);
    room.mute = 2;

    expect(sliceBudgetStop(room, undefined, 6, false)).toBeUndefined();
    expect(sliceBudgetStop(room, undefined, 7, false)).toEqual({
      budget: 'the run sent 32 request(s) of the 40 of --max-requests',
      message:
        'Stopped between slices: the run sent 32 request(s), and the next slice takes about 9 ' +
        'more, past the 40 of --max-requests.',
    });
    expect(sliceBudgetStop(room, undefined, 7, true)?.message).toContain(
      'past the 40 of the requests it was given',
    );
  });

  it('stops before a slice that takes the org past the share of its day the run leaves', () => {
    const { room } = roomOf(10);
    const usage = { apiUsage: 940, apiLimit: 1000, usagePercent: 94 };

    expect(sliceBudgetStop(room, usage, 9, false)).toBeUndefined();
    expect(sliceBudgetStop(room, usage, 10, false)?.message).toContain(
      `the org used 940 of its 1000 daily API requests, and the next slice takes about 10 more, ` +
        `past the ${MASKING_API_STOP_PERCENT}%`,
    );
    // An org that says no limit of its day refuses nothing for it.
    expect(sliceBudgetStop(room, { ...usage, apiLimit: 0 }, 10, false)).toBeUndefined();
  });
});

describe('the words of a bound', () => {
  it('says a run stopped inside a slice as one, its next records and not the next slice', () => {
    expect(
      pastBound({ sent: 39, estimate: 4, most: 40, onPage: false, inSlice: true }).message,
    ).toBe(
      'Stopped in a slice: the run sent 39 request(s), and its next records take about 4 more, ' +
        'past the 40 of --max-requests.',
    );
  });

  it('says of slices all gone through that the last check is left, the line that makes it and what it takes', () => {
    const stop = lastCheckLeft(
      {
        why: 'the run sent 39 request(s) of the 40 of --max-requests',
        resume: 'the same line with --resume',
      },
      { requests: 2, refused: 0, historyOf: 0, inAll: 23 },
    );

    expect(stop.lastCheck).toBe(23);
    expect(stop.message).toBe(
      'Every record the run counted is in a slice it went through. One check is left, of the ' +
        'records created while it went, which no slice holds: the run sent 39 request(s) of the ' +
        '40 of --max-requests, and the check takes about 2 more. The same line with --resume ' +
        'makes it, in about 23 request(s), what it reads first among them.',
    );
  });

  it('says a resume sends the refused records again and deletes the field history left before the last check', () => {
    const check = { why: 'the run sent 39 request(s)', resume: 'the same line with --resume' };
    const left = { requests: 2, refused: 5, historyOf: 0, inAll: 28 };

    const stop = lastCheckLeft(check, left);

    expect(stop.lastCheck).toBe(28);
    expect(stop.message).toContain('in a slice it went through, 5 of them refused by the org. ');
    expect(stop.message).toMatch(
      /The same line with --resume sends the 5 record\(s\) refused again, then makes it, in about 28 request\(s\)/,
    );
    expect(lastCheckLeft(check, { ...left, historyOf: 40 }).message).toContain(
      'sends the 5 record(s) refused again, deletes the field history of 40 record(s) not ' +
        'reached, then makes it',
    );
  });

  it('refuses a bound too low with the number that reaches the first slice, a dry run named when that number is about', () => {
    const bound = { most: 20, needed: 31, resumes: false, onPage: false };

    expect(boundTooLowMessage({ ...bound, cut: false })).toBe(
      '--max-requests 20 would not reach the end of its first slice: 31 are needed, for what the ' +
        'run reads before it writes and that. Nothing was masked. Give 31 or more; a run that ' +
        'stops between two slices is resumed.',
    );
    expect(boundTooLowMessage({ ...bound, cut: true })).toMatch(
      /about 31 are needed.*The same line with --dry-run, which the bound does not hold, says how many a run sends\.$/,
    );
    const page = boundTooLowMessage({ ...bound, cut: true, resumes: true, onPage: true });
    expect(page).toContain('The 20 requests the run was given would not reach');
    expect(page).toContain('the end of the next step of its set');
    expect(page).not.toContain('--dry-run');
  });
});

describe('aboutFirstSlice', () => {
  it('counts the reads of the run, of each object, and the first slice that holds rows', () => {
    const one = aboutFirstSlice([{ total: 1000 }], 500, 2000);
    const two = aboutFirstSlice([{ total: 0 }, { total: 1000 }], 500, 2000);

    expect(two - one).toBe(7);
    // No object counted yet, the bound having cut the reads: a whole slice is supposed.
    expect(aboutFirstSlice([], 500, 2000)).toBe(one);
    expect(aboutFirstSlice([{ total: 10 }], 500, 2000)).toBeLessThan(one);
  });
});

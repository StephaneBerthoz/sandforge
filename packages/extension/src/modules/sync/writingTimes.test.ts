import { describe, expect, it } from 'vitest';
import { CLOCK_LEEWAY_MS } from '../forge/ForgeRunRemoval';
import {
  SHORTEST_PAUSE_MS,
  UNANSWERED_CALL_MS,
  WritingTimes,
  pausesOnOrgClock,
  withinAPause,
} from './writingTimes';

/** `seconds` after an arbitrary start, as a file dates its lines. */
const sec = (seconds: number): string => new Date(1_000_000_000_000 + seconds * 1000).toISOString();
const ms = (seconds: number): number => 1_000_000_000_000 + seconds * 1000;

describe('WritingTimes', () => {
  it('finds the pauses between the calls of a run, from an answer to the next call', () => {
    const times = new WritingTimes();
    times.went('Lead', sec(0));
    times.answered('Lead', sec(5));
    times.went('Lead', sec(300));
    times.answered('Lead', sec(301));

    expect(times.pauses()).toEqual([{ from: sec(5), to: sec(300) }]);
  });

  it('takes a call still out for the run writing, however long it takes to answer', () => {
    const times = new WritingTimes();
    times.went('Lead', sec(0));
    times.answered('Lead', sec(1800));

    expect(times.pauses()).toEqual([]);
  });

  it('counts the waits between the tries of one call as writing', () => {
    const times = new WritingTimes();
    times.went('Lead', sec(0));
    times.went('Lead', sec(60));
    times.answered('Lead', sec(62));

    expect(times.pauses()).toEqual([]);
  });

  it('does not join a call no line answered to the next, sent long after', () => {
    const times = new WritingTimes();
    const later = UNANSWERED_CALL_MS / 1000 + 60;
    times.went('Lead', sec(0));
    times.went('Lead', sec(later));
    times.answered('Lead', sec(later + 1));

    expect(times.pauses()).toEqual([{ from: sec(0), to: sec(later) }]);
  });

  it('finds no pause in a gap the leeway covers, nor before the first write or after the last', () => {
    const times = new WritingTimes();
    times.wrote(sec(0));
    times.wrote(sec(20));

    expect(times.pauses()).toEqual([]);
  });

  it('reads calls of two objects that overlap as one stretch of writing', () => {
    const times = new WritingTimes();
    times.went('Lead', sec(0));
    times.went('Case', sec(30));
    times.answered('Case', sec(90));
    times.answered('Lead', sec(200));
    times.wrote(sec(400), sec(300));

    expect(times.pauses()).toEqual([{ from: sec(200), to: sec(300) }]);
  });

  it('skips a line whose date does not read', () => {
    const times = new WritingTimes();
    times.wrote(undefined);
    times.went('Lead', 'no date');
    times.answered('Lead', undefined);

    expect(times.pauses()).toEqual([]);
  });
});

describe('WritingTimes, from a date on', () => {
  it('leaves out the pauses that began before it', () => {
    const times = new WritingTimes();
    for (const second of [0, 100, 200, 300]) times.wrote(sec(second));

    expect(times.pauses(sec(100))).toEqual([
      { from: sec(100), to: sec(200) },
      { from: sec(200), to: sec(300) },
    ]);
  });
});

describe('pausesOnOrgClock', () => {
  it('tells no pause the leeway leaves nothing of', () => {
    expect(SHORTEST_PAUSE_MS).toBe(2 * CLOCK_LEEWAY_MS);
  });

  it('moves each end by the reading nearest to it, and cuts it by the leeway', () => {
    const pauses = [
      { from: sec(0), to: sec(100) },
      { from: sec(200), to: sec(215) },
    ];

    expect(pausesOnOrgClock(pauses, (at) => (at < ms(50) ? 1000 : 3000), CLOCK_LEEWAY_MS)).toEqual([
      { from: ms(11), to: ms(93) },
    ]);
  });
});

describe('withinAPause', () => {
  const pauses = [
    { from: 10, to: 20 },
    { from: 40, to: 50 },
    { from: 70, to: 90 },
  ];

  it('tells a time within a pause from one the run was writing at', () => {
    expect([10, 20, 45, 90].map((at) => withinAPause(pauses, at))).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect([9, 21, 39, 60, 91].some((at) => withinAPause(pauses, at))).toBe(false);
  });

  it('finds none in a run that made no pause', () => {
    expect(withinAPause([], 10)).toBe(false);
    expect(withinAPause(undefined, 10)).toBe(false);
  });
});

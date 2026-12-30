import { describe, expect, it } from 'vitest';
import { cpuTimer } from '../../test/cpuTime.js';
import {
  LoadCallsTold,
  callDatingOf,
  callsOpenOf,
  callsUnansweredOf,
  isCall,
  withCallSettled,
  type JournalCall,
} from './loadOpenCalls.js';

const T1 = '2026-10-01T10:00:01.000Z';
const T2 = '2026-10-01T10:00:02.000Z';
const T3 = '2026-10-01T10:00:03.000Z';
const JOB = '750000000000001AAA';
const OTHER_JOB = '750000000000002AAA';
const SETTLED = { by: 'sweep' as const, settledAt: T3 };

describe('LoadCallsTold', () => {
  it('keeps a call that broke once it was out, whatever the load does next', () => {
    // Said answered, its rows refused, it read as a call that created nothing.
    const calls = new LoadCallsTold(true);
    calls.sending('Contact', 200, T1);
    calls.broke('Contact', 200, T1);
    calls.answered();
    calls.sending('Case', 10, T2);
    calls.answered();

    const broke = {
      objectApiName: 'Contact',
      rows: 200,
      at: T1,
      broke: true,
      jobsNamed: true,
    };
    expect(calls.ofAStoppedLoad()).toEqual({ unanswered: [broke] });
    expect(calls.ofAnEndedLoad()).toEqual({ unanswered: [broke] });
  });

  it('names two calls that broke in the same millisecond as one, of the rows of both', () => {
    const calls = new LoadCallsTold(true);
    calls.sending('Contact', 200, T1);
    calls.broke('Contact', 200, T1);
    calls.broke('Contact', 50, T1);

    expect(calls.ofAnEndedLoad().unanswered).toEqual([expect.objectContaining({ rows: 250 })]);
  });

  it('names the call a killed load was during, and drops it once it answered', () => {
    const calls = new LoadCallsTold(true);
    calls.sending('Contact', 150, T1);
    expect(calls.ofAStoppedLoad()).toEqual({
      inFlight: { objectApiName: 'Contact', rows: 150, at: T1, jobsNamed: true },
    });
    calls.answered();
    expect(calls.ofAStoppedLoad()).toEqual({});
  });

  it('names a Bulk API job by its id, of a load killed or of one that ended without reading it', () => {
    const calls = new LoadCallsTold(true);
    calls.sending('Contact', 900, T1);
    calls.sending('Contact', 900, T2, JOB);
    const job = { objectApiName: 'Contact', rows: 900, at: T2, job: JOB, jobsNamed: true };

    expect(calls.ofAStoppedLoad()).toEqual({ inFlight: job });
    expect(calls.ofAnEndedLoad()).toEqual({ unanswered: [job] });
  });

  it('keeps a job no answer came for when another call goes, until its id is answered', () => {
    const calls = new LoadCallsTold(true);
    calls.sending('Contact', 900, T1, JOB);
    calls.sending('Case', 900, T2, OTHER_JOB);

    expect(callsUnansweredOf(calls.ofAStoppedLoad()).map(({ job }) => job)).toEqual([
      OTHER_JOB,
      JOB,
    ]);
    calls.jobAnswered(JOB);
    expect(callsUnansweredOf(calls.ofAStoppedLoad()).map(({ job }) => job)).toEqual([OTHER_JOB]);
    calls.jobAnswered(OTHER_JOB);
    expect(calls.ofAStoppedLoad()).toEqual({});
  });

  it('names no call for a job never closed, in a journal that names its jobs', () => {
    const calls = new LoadCallsTold(true);
    calls.sending('Contact', 900, T1);
    expect(calls.ofAStoppedLoad()).toEqual({});

    // A journal written before says no job: the call may have been one.
    const before = new LoadCallsTold(false);
    before.sending('Contact', 900, T1);
    expect(before.ofAStoppedLoad()).toEqual({
      inFlight: { objectApiName: 'Contact', rows: 900, at: T1 },
    });
  });

  it('settles the call its line names, and that one alone', () => {
    const calls = new LoadCallsTold(true);
    calls.sending('Contact', 200, T1);
    calls.broke('Contact', 200, T1);
    calls.sending('Case', 10, T2);
    calls.broke('Case', 10, T2);
    calls.settled('Contact', T1, SETTLED);

    expect(callsOpenOf(calls.ofAnEndedLoad()).map(({ objectApiName }) => objectApiName)).toEqual([
      'Case',
    ]);
  });

  it('settles once a call, and a job left behind goes with its answer, whatever else went then', () => {
    const calls = new LoadCallsTold(true);
    calls.sending('Contact', 900, T1, JOB);
    calls.sending('Contact', 200, T2);
    calls.broke('Contact', 200, T1);
    calls.jobAnswered(JOB);
    calls.settled('Contact', T1, SETTLED);
    calls.settled('Contact', T1, { ...SETTLED, settledAt: T2 });

    expect(calls.ofAStoppedLoad().unanswered).toEqual([
      expect.objectContaining({ rows: 200, at: T1, broke: true, settlement: SETTLED }),
    ]);
  });

  it('takes a hundred thousand calls that broke, each settled since, in linear time', () => {
    // Each looked for among all those left, a journal of twenty thousand took
    // minutes to read back, each time its load was listed.
    const count = 100_000;
    const calls = new LoadCallsTold(true);
    const at = Array.from({ length: count }, (_, n) =>
      new Date(Date.parse(T1) + n * 1000).toISOString(),
    );
    const worked = cpuTimer();
    for (const each of at) {
      calls.sending('Contact', 200, each);
      calls.broke('Contact', 200, each);
    }
    expect(callsOpenOf(calls.ofAnEndedLoad())).toHaveLength(count);
    for (const each of at) calls.settled('Contact', each, SETTLED);

    expect(callsOpenOf(calls.ofAnEndedLoad())).toEqual([]);
    expect(callsUnansweredOf(calls.ofAnEndedLoad())).toHaveLength(count);
    expect(worked()).toBeLessThan(10_000);
  });

  it('names no call the sas could not take the line of', () => {
    const calls = new LoadCallsTold(true);
    calls.sending('Contact', 150, T1);
    calls.notSent();
    expect(calls.ofAStoppedLoad()).toEqual({});
  });
});

describe('withCallSettled', () => {
  const call = (over: Partial<JournalCall>): JournalCall => ({
    objectApiName: 'Contact',
    rows: 1,
    at: T1,
    ...over,
  });

  it('settles the call among several, the others left open', () => {
    const load = { inFlight: call({ at: T3 }), unanswered: [call({}), call({ at: T2 })] };
    const settled = withCallSettled(load, { objectApiName: 'Contact', at: T2 }, SETTLED);

    expect(callsOpenOf(settled ?? {}).map(({ at }) => at)).toEqual([T3, T1]);
    expect(callsUnansweredOf(settled ?? {})).toHaveLength(3);
  });

  it('settles nothing twice, nor a call the load does not hold', () => {
    const load = { unanswered: [call({ settlement: SETTLED })] };
    expect(withCallSettled(load, { objectApiName: 'Contact', at: T1 }, SETTLED)).toBeUndefined();
    expect(withCallSettled({}, { objectApiName: 'Contact', at: T1 }, SETTLED)).toBeUndefined();
  });

  it('tells a call by its object and its instant, however the date is spelled', () => {
    expect(isCall(call({}), 'Contact', '2026-10-01T10:00:01Z')).toBe(true);
    expect(isCall(call({}), 'Case', T1)).toBe(false);
    expect(isCall(call({}), 'Contact', T2)).toBe(false);
  });
});

describe('callDatingOf', () => {
  const window = { first: T1, last: T2 };
  const clock = [{ at: T1, ahead: 500 }];

  it('is what the load keeps of its dates, the target’s own before those a removal read', () => {
    const kept = { first: T1, last: T3 };
    expect(callDatingOf({ writtenBetween: window, sweepWindow: kept })).toEqual({ window });
    expect(callDatingOf({ sweepWindow: kept, clock })).toEqual({ window: kept, clock });
  });

  it('is the clock alone of a load that never named a record', () => {
    expect(callDatingOf({ clock })).toEqual({ clock });
  });

  it('is nothing of a load that keeps neither', () => {
    expect(callDatingOf({})).toBeUndefined();
    expect(callDatingOf({ clock: [] })).toBeUndefined();
  });
});

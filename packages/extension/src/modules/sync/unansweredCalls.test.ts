import { describe, expect, it, vi } from 'vitest';
import type { IngestJobReading } from '../../core/engine/ingestJobRead.js';
import { callsStillRunning, UnansweredCalls, type UnansweredCall } from './unansweredCalls.js';

const C1 = '003000000000001AAA';
const C2 = '003000000000002AAA';
const JOB = '750000000000001AAA';
const NOW = Date.parse('2026-12-01T08:00:00Z');
const minutesAgo = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();

const call = (more: Partial<UnansweredCall> = {}): UnansweredCall => ({
  objectApiName: 'Contact',
  ids: [C1, C2],
  at: minutesAgo(1),
  ...more,
});

/** An org whose jobs answer `state`, and whether one was aborted. */
function jobsIn(
  state: string,
  createdDate = minutesAgo(1),
): { ingestJobs: IngestJobReading; aborted: () => number } {
  const abort = vi.fn(async () => undefined);
  return {
    aborted: () => abort.mock.calls.length,
    ingestJobs: {
      bulk2: {
        job: () => ({
          check: async () => ({ state, createdDate }),
          getSuccessfulResults: async () => [],
          abort,
        }),
      },
    },
  };
}

describe('UnansweredCalls', () => {
  it('keeps the calls no answer followed, a call tried again as one, dated by its last try', () => {
    const calls = new UnansweredCalls();
    calls.named('Contact', [C1], 'a');
    calls.named('Contact', [C1], 'b');
    calls.named('Case', [C2], 'c');
    calls.opened('Case', JOB);
    expect(calls.read()).toEqual([
      { objectApiName: 'Contact', ids: [C1], at: 'b' },
      { objectApiName: 'Case', ids: [C2], at: 'c', job: JOB },
    ]);
    calls.named('Contact', [C2], 'd');
    calls.answered('Contact');
    calls.answered('Case');
    calls.answered('Lead');
    expect(calls.read()).toEqual([{ objectApiName: 'Contact', ids: [C1], at: 'b' }]);
  });

  it('reads the lines of one call, of one date, as one call', () => {
    const calls = new UnansweredCalls();
    calls.named('Contact', [C1], 'a');
    calls.named('Contact', [C2], 'a');
    calls.opened('Contact', JOB);
    expect(calls.read()).toEqual([{ objectApiName: 'Contact', ids: [C1, C2], at: 'a', job: JOB }]);
  });
});

describe('callsStillRunning', () => {
  const now = () => NOW;
  const serverTime = async (): Promise<string> => new Date(NOW).toISOString();

  it('asks nothing of the org for no call', async () => {
    const asked = vi.fn(serverTime);
    expect(await callsStillRunning([], { serverTime: asked }, { now })).toEqual([]);
    expect(asked).not.toHaveBeenCalled();
  });

  it('takes a REST call for running ten minutes after it went, and no longer', async () => {
    const recent = call();
    const old = call({ at: minutesAgo(11) });
    expect(await callsStillRunning([recent, old], { serverTime }, { now })).toEqual([
      {
        call: recent,
        retryAt: '2026-12-01T08:09:00Z',
        why: expect.stringContaining('ask again from 2026-12-01T08:09:00Z, in about 9 minute(s)'),
      },
    ]);
  });

  it("dates the call on the org's clock, by what the run's file says of it, this machine's clock set since", async () => {
    // The machine stood five hours behind as the run wrote, and is right now.
    const sent = call({ at: new Date(NOW - 5 * 3_600_000 - 60_000).toISOString() });
    const clock = [{ at: sent.at, ahead: 5 * 3_600_000 }];
    expect(await callsStillRunning([sent], { serverTime }, { now, clock })).toHaveLength(1);
    expect(await callsStillRunning([sent], { serverTime }, { now })).toEqual([]);
  });

  it('takes the machine for the clock of an org that does not say its time', async () => {
    const refused = async (): Promise<string> => {
      throw new Error('INVALID_SESSION_ID');
    };
    expect(await callsStillRunning([call()], { serverTime: refused }, { now })).toHaveLength(1);
    expect(await callsStillRunning([call({ at: minutesAgo(11) })], {}, { now })).toEqual([]);
  });

  it.each(['UploadComplete', 'InProgress'])(
    'takes a job the org says %s for running, however long ago it went',
    async (state) => {
      const sent = call({ job: JOB, at: minutesAgo(90) });
      expect(await callsStillRunning([sent], { serverTime, ...jobsIn(state) }, { now })).toEqual([
        {
          call: sent,
          why: `Bulk API job ${JOB} is still deleting them in the org: ask again once it has ended`,
        },
      ]);
    },
  );

  it.each(['JobComplete', 'Failed', 'Aborted'])(
    'takes a job the org says %s for ended',
    async (state) => {
      const sent = call({ job: JOB });
      expect(await callsStillRunning([sent], { serverTime, ...jobsIn(state) }, { now })).toEqual(
        [],
      );
    },
  );

  it('leaves a job open until its hour is past, then ends it, but for a read that writes nothing', async () => {
    const sent = call({ job: JOB });
    const open = jobsIn('Open');
    expect(
      await callsStillRunning([sent], { serverTime, ingestJobs: open.ingestJobs }, { now }),
    ).toEqual([
      {
        call: sent,
        retryAt: '2026-12-01T08:59:00.000Z',
        why: expect.stringContaining('never closed'),
      },
    ]);
    expect(open.aborted()).toBe(0);

    const left = jobsIn('Open', minutesAgo(61));
    const org = { serverTime, ingestJobs: left.ingestJobs };
    expect(await callsStillRunning([sent], org, { now, leaveOpen: true })).toHaveLength(1);
    expect(left.aborted()).toBe(0);
    expect(await callsStillRunning([sent], org, { now })).toEqual([]);
    expect(left.aborted()).toBe(1);
  });

  it('takes a job that cannot be read back for running, until the org would keep it no longer', async () => {
    const lost: IngestJobReading = {
      bulk2: {
        job: () => {
          throw new Error('NOT_FOUND: no such job');
        },
      },
    };
    const sent = call({ job: JOB });
    const running = await callsStillRunning([sent], { serverTime, ingestJobs: lost }, { now });
    expect(running).toEqual([
      {
        call: sent,
        why: expect.stringContaining('could not be read back (NOT_FOUND: no such job)'),
      },
    ]);
    expect(running[0].why).toContain('or from 2026-12-08T08:09:00Z');
    expect(await callsStillRunning([sent], { serverTime }, { now })).toHaveLength(1);
    const old = call({ job: JOB, at: minutesAgo(8 * 24 * 60) });
    expect(await callsStillRunning([old], { serverTime, ingestJobs: lost }, { now })).toEqual([]);
  });
});

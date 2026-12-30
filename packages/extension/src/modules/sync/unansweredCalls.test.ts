import { describe, expect, it, vi } from 'vitest';
import type { IngestJobReading } from '../../core/engine/ingestJobRead.js';
import { settleUnreadJobs } from './settledJobs.js';
import {
  callOfRecord,
  ownJobsOpen,
  readUnansweredCalls,
  runCallsNow,
  underwayOf,
  unreadJobsAmong,
  unreadJobsOf,
  UnansweredCalls,
  type CallStillRunning,
  type RunningCallsOrg,
  type UnansweredCall,
} from './unansweredCalls.js';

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
  systemModstamp?: string,
  numberRecordsProcessed?: number,
): { ingestJobs: IngestJobReading; aborted: () => number } {
  const abort = vi.fn(async () => undefined);
  return {
    aborted: () => abort.mock.calls.length,
    ingestJobs: {
      bulk2: {
        job: () => ({
          check: async () => ({
            state,
            createdDate,
            ...(systemModstamp ? { systemModstamp } : {}),
            ...(numberRecordsProcessed !== undefined ? { numberRecordsProcessed } : {}),
          }),
          getSuccessfulResults: async () => [],
          abort,
        }),
      },
    },
  };
}

describe('UnansweredCalls', () => {
  it('counts a call that writes records over once a line says it goes, dated by its last try', () => {
    const calls = new UnansweredCalls();
    calls.toWrite('Contact', [C1], 'a');
    calls.toWrite('Contact', [C2], 'a');
    // Cancelled before it went.
    expect(calls.read()).toEqual([]);
    calls.sent('Contact', 'b');
    calls.sent('Contact', 'c');
    expect(calls.read()).toEqual([{ objectApiName: 'Contact', ids: [C1, C2], at: 'c' }]);
    calls.opened('Contact', JOB);
    calls.sent('Contact', 'd');
    expect(calls.read()).toEqual([{ objectApiName: 'Contact', ids: [C1, C2], at: 'c', job: JOB }]);
    calls.answered('Contact', 'e');
    calls.sent('Contact', 'f');
    expect(calls.read()).toEqual([]);
  });

  it('keeps one that broke as it went, whatever the calls after it are answered', () => {
    const calls = new UnansweredCalls();
    calls.toWrite('Contact', [C1], 'a');
    calls.sent('Contact', 'b');
    calls.broke('Contact');
    calls.sent('Contact', 'c');
    calls.toWrite('Contact', [C1], 'd');
    calls.sent('Contact', 'd');
    calls.answered('Contact', 'e');
    // An answer longer than a line takes several, of one date.
    calls.answered('Contact', 'e');
    expect(calls.read()).toEqual([{ objectApiName: 'Contact', ids: [C1], at: 'b' }]);
  });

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
    calls.answered('Contact', 'e');
    calls.answered('Case', 'e');
    calls.answered('Lead', 'e');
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

/** Of `calls` that delete records, those still running. */
const callsStillRunning = async (
  calls: readonly UnansweredCall[],
  org: RunningCallsOrg,
  options: Parameters<typeof readUnansweredCalls>[3],
) => (await readUnansweredCalls(calls, 'delete', org, options)).running;

describe('readUnansweredCalls', () => {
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
        wrote: { from: NOW - 60_000, until: NOW + 9 * 60_000 },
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
          // Queued, it has written nothing yet.
          ...(state === 'InProgress'
            ? { wrote: { from: NOW - 90 * 60_000, until: Infinity } }
            : {}),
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

  /** An org that answers a read of any job with `error`. */
  const failingWith = (error: string): IngestJobReading => ({
    bulk2: {
      job: () => {
        throw new Error(error);
      },
    },
  });

  it('takes a job that cannot be read back for running, until the org would keep it no longer', async () => {
    const lost = failingWith('connect ETIMEDOUT');
    const sent = call({ job: JOB });
    const running = await callsStillRunning([sent], { serverTime, ingestJobs: lost }, { now });
    expect(running).toEqual([
      {
        call: sent,
        unreadJob: JOB,
        wrote: { from: NOW - 60_000, until: Infinity, unread: 'connect ETIMEDOUT' },
        why: expect.stringContaining('could not be read back (connect ETIMEDOUT)'),
      },
    ]);
    expect(unreadJobsOf([...running, ...running])).toEqual({ unreadJobs: [JOB] });
    expect(running[0].why).toContain(
      'or from 2026-12-08T08:09:00Z, when no job of that day is left',
    );
    expect(await callsStillRunning([sent], { serverTime }, { now })).toHaveLength(1);
    const old = call({ job: JOB, at: minutesAgo(8 * 24 * 60) });
    expect(await callsStillRunning([old], { serverTime, ingestJobs: lost }, { now })).toEqual([]);
  });

  it.each([
    ['the org says it does not hold', 'NOT_FOUND: no such job', async () => undefined],
    [
      'a person said has ended',
      'connect ETIMEDOUT',
      async (org: IngestJobReading) => settleUnreadJobs([JOB], org),
    ],
  ])(
    'takes a job %s for ended once it is priced to have, and nothing it names for what it wrote',
    async (_whose, unread, before) => {
      const ingestJobs = failingWith(unread);
      await before(ingestJobs);
      const read = (at: string, rows?: number) =>
        readUnansweredCalls(
          [call({ job: JOB, at, ...(rows === undefined ? {} : { rows }) })],
          'update',
          { serverTime, ingestJobs },
          { now },
        );

      // Read in error seconds after it went, it may still be queued.
      const early = await read(minutesAgo(1));
      expect(early.ended).toEqual([]);
      expect(early.running).toEqual([
        expect.objectContaining({
          retryAt: '2026-12-01T08:01:00Z',
          why:
            `Bulk API job ${JOB}, which writes them, could not be read back (${unread}), and is ` +
            'priced to have ended by 2026-12-01T08:01:00Z: ask again from then',
        }),
      ]);
      expect(unreadJobsOf(early.running)).toEqual({});

      const until = NOW - 2 * 60_000;
      expect(await read(minutesAgo(4))).toEqual({
        running: [],
        ended: [expect.objectContaining({ from: NOW - 4 * 60_000, until, unread })],
      });
      // One of many rows is priced to run longer: by their count, its records not named.
      expect((await read(minutesAgo(4), 60_000)).running).toHaveLength(1);
      // Without a date, neither can be told.
      expect((await read('not a date')).running).toEqual([
        expect.not.objectContaining({ retryAt: expect.anything() }),
      ]);
    },
  );

  it('says of a call that writes records over that it writes, and when the last job that ended did', async () => {
    const serving = { serverTime };
    const { running } = await readUnansweredCalls([call()], 'update', serving, { now });
    expect(running[0].why).toContain('their update got no answer');
    const sent = call({ job: JOB });
    const job = async (state: string) =>
      readUnansweredCalls([sent], 'update', { serverTime, ...jobsIn(state) }, { now });
    expect((await job('InProgress')).running[0].why).toBe(
      `Bulk API job ${JOB} is still writing them in the org: ask again once it has ended`,
    );
    expect(await job('JobComplete')).toEqual({ running: [], ended: [] });
    const dated = { serverTime, ...jobsIn('JobComplete', minutesAgo(1), minutesAgo(0.5)) };
    expect(await readUnansweredCalls([sent], 'update', dated, { now })).toEqual({
      running: [],
      ended: [
        {
          call: sent,
          from: Date.parse(sent.at),
          until: Date.parse(minutesAgo(0.5)),
        },
      ],
      jobsEndedAt: minutesAgo(0.5),
    });
    // Aborted before its first row, it wrote nothing until then.
    const none = { serverTime, ...jobsIn('Aborted', minutesAgo(1), minutesAgo(0.5), 0) };
    expect(await readUnansweredCalls([sent], 'update', none, { now })).toEqual({
      running: [],
      ended: [],
    });
  });
});

describe('the jobs a removal waits for that the org cannot be asked about', () => {
  const underway = (job?: string): CallStillRunning => ({
    call: call({ ids: [C1, C2] }),
    why: 'could not be read back',
    ...(job !== undefined ? { unreadJob: job } : {}),
  });

  it('are named once with the records counted, object by object and together', () => {
    const OTHER = '750000000000002AAA';
    const counted = underwayOf([C1, C2], callOfRecord([underway(JOB)]));

    expect(counted).toEqual({ underway: 2, unreadJobs: [JOB] });
    expect(underwayOf([C1], callOfRecord([underway()]))).toEqual({ underway: 1 });
    expect(unreadJobsAmong([counted, { unreadJobs: [OTHER, JOB] }, {}])).toEqual({
      unreadJobs: [JOB, OTHER],
    });
    expect(unreadJobsAmong([{}])).toEqual({});
  });

  it('are of the calls of the run’s file no line answers', () => {
    expect(
      ownJobsOpen({
        deletesOpen: [call({ job: JOB }), call()],
        overwritesOpen: [call({ job: '750000000000003AAA' })],
      }),
    ).toEqual([JOB, '750000000000003AAA']);
    expect(ownJobsOpen({})).toEqual([]);
  });
});

describe('runCallsNow', () => {
  const serverTime = async (): Promise<string> => new Date().toISOString();
  const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();

  it('asks nothing of a run whose calls were all answered, and hands it back as it is', async () => {
    const asked = vi.fn(serverTime);
    const run = { lastWriteAt: ago(5) };
    const now = await runCallsNow(run, { serverTime: asked });
    expect(now).toEqual({ run, deleting: [], overwriting: [], overwrote: [], landing: [] });
    expect(now.run).toBe(run);
    expect(asked).not.toHaveBeenCalled();
  });

  it('dates the run by the end of the job that ran on after it, less how far ahead the org stood', async () => {
    const run = {
      lastWriteAt: ago(5),
      overwritesOpen: [call({ job: JOB, at: ago(5) })],
      clock: [{ at: ago(5), ahead: 60_000 }],
    };
    const ended = ago(2);
    const { ingestJobs } = jobsIn('JobComplete', ago(4), ended);
    const { run: dated } = await runCallsNow(run, { serverTime, ingestJobs });
    expect(dated.lastWriteAt).toBe(new Date(Date.parse(ended) - 60_000).toISOString());
    expect(run.lastWriteAt).not.toBe(dated.lastWriteAt);
  });

  it('tells apart what deletes and what writes over', async () => {
    const run = {
      deletesOpen: [call({ at: ago(1) })],
      overwritesOpen: [call({ at: ago(2), ids: [C2] })],
    };
    const { deleting, overwriting } = await runCallsNow(run, { serverTime });
    expect(deleting.map((one) => one.call)).toEqual(run.deletesOpen);
    expect(overwriting.map((one) => one.call)).toEqual(run.overwritesOpen);
  });

  it('tells what an update of records the run created may have written, ended or not', async () => {
    const running = call({ at: ago(2), ids: [C1] });
    const ended = call({ at: ago(30), ids: [C2] });
    const run = { updatesOpen: [running, ended], clock: [{ at: ago(40), ahead: 60_000 }] };
    const read = await runCallsNow(run, { serverTime });
    const from = (one: UnansweredCall): number => Date.parse(one.at) + 60_000;
    expect(read).toMatchObject({ overwriting: [], overwrote: [] });
    expect(read.landing).toEqual([
      { call: ended, from: from(ended), until: from(ended) + 10 * 60_000, created: true },
      { call: running, from: from(running), until: from(running) + 10 * 60_000, created: true },
    ]);
  });

  it("says of an update that has ended when the org may have run it, by the org's clock", async () => {
    const sent = call({ at: ago(30) });
    const run = { overwritesOpen: [sent], clock: [{ at: ago(30), ahead: 60_000 }] };
    const { overwriting, overwrote } = await runCallsNow(run, { serverTime });
    expect(overwriting).toEqual([]);
    const from = Date.parse(sent.at) + 60_000;
    expect(overwrote).toEqual([{ call: sent, from, until: from + 10 * 60_000 }]);
  });
});

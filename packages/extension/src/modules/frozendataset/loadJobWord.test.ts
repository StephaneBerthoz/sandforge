import { describe, expect, it, vi } from 'vitest';

import type { IngestJobReading } from '../../core/engine/ingestJobRead.js';
import { jobPricedEnd } from '../sync/jobPricedEnd.js';
import { settleLoadJobAtWord } from './loadJobWord.js';
import type { StoppedCall } from './SasReferenceIdMappingStore.js';

const JOB = '750000000000001AAA';
const AT = '2026-10-01T10:00:10.000Z';
const CALL = { objectApiName: 'Contact', rows: 900, at: AT, job: JOB, jobsNamed: true as const };
const STOPPED: StoppedCall = { call: CALL, startedAt: '2026-10-01T10:00:00.000Z', loadedAt: AT };
const ENDS = jobPricedEnd(CALL);

/** An org holding the job in `state`, whose successful results are the contacts `ids`. */
function orgWithJob(state: string | Error, ids: readonly string[] = []): IngestJobReading {
  return {
    bulk2: {
      job: () => ({
        check: async () => {
          if (state instanceof Error) throw state;
          return {
            state,
            createdDate: '2026-10-01T10:00:09.000+0000',
            systemModstamp: '2026-10-01T10:01:00.000+0000',
          };
        },
        getSuccessfulResults: async () => ids.map((id) => ({ sf__Id: id, sf__Created: 'true' })),
        abort: async () => undefined,
      }),
    },
  };
}

/** The word on the job at `now`, the org's clock `ahead` of this machine's. */
function given(conn: IngestJobReading, now: number, ahead: number | 'unread' = 0, takes = true) {
  const store = {
    answerJob: vi.fn(async () => takes),
    settleCall: vi.fn(async () => takes),
  };
  const word = settleLoadJobAtWord({
    store,
    stopped: STOPPED,
    conn,
    serverTime: async () => {
      if (ahead === 'unread') throw new Error('SERVER_UNAVAILABLE');
      return new Date(now + ahead).toISOString();
    },
    now: () => new Date(now),
  });
  return { word, store };
}

const GONE = new Error('NOT_FOUND');

describe('settleLoadJobAtWord', () => {
  it('settles at the word a job the org can no longer be asked about, past the time it is priced to end', async () => {
    const { word, store } = given(orgWithJob(GONE), ENDS + 1_000);

    expect(await word).toMatchObject({
      settled: true,
      line: expect.stringContaining('is settled as you accepted'),
    });
    expect(store.settleCall).toHaveBeenCalledWith(CALL, AT, 'accepted', expect.any(String));
    expect(store.answerJob).not.toHaveBeenCalled();
  });

  it('settles nothing before that time, on the org’s clock, and gives it', async () => {
    const early = given(orgWithJob(GONE), ENDS - 1_000);
    expect(await early.word).toMatchObject({
      settled: false,
      why: { code: 'jobEarly', retryAt: new Date(ENDS).toISOString() },
    });
    expect(early.store.settleCall).not.toHaveBeenCalled();

    // The org's clock stands two minutes behind: the job, dated by it, ends as late.
    const behind = given(orgWithJob(GONE), ENDS - 1_000, -120_000);
    expect(await behind.word).toMatchObject({ settled: false, why: { code: 'jobEarly' } });
  });

  it('settles nothing when the org’s clock cannot be read, and gives no time', async () => {
    const { word, store } = given(orgWithJob(GONE), ENDS + 60_000, 'unread');

    const said = await word;
    expect(said).toMatchObject({ settled: false, why: { code: 'jobEarly' } });
    expect(said.why).not.toHaveProperty('retryAt');
    expect(store.settleCall).not.toHaveBeenCalled();
  });

  it('reads rather than accepts a job that ended: its records are named with the load', async () => {
    const ids = ['003000000000001AAA', '003000000000002AAA'];
    const { word, store } = given(orgWithJob('JobComplete', ids), ENDS + 1_000);

    expect(await word).toMatchObject({ settled: true, joined: 2 });
    expect(store.answerJob).toHaveBeenCalledWith(STOPPED, expect.objectContaining({ ids }));
    expect(store.settleCall).not.toHaveBeenCalled();
  });

  it('leaves named a job still running, and one whose answer the sas could not take', async () => {
    const running = given(orgWithJob('InProgress'), ENDS + 1_000);
    expect(await running.word).toMatchObject({ settled: false, why: { code: 'jobRunning' } });

    const ended = given(orgWithJob('JobComplete'), ENDS + 1_000, 0, false);
    expect(await ended.word).toMatchObject({ settled: false, why: { code: 'fileRefused' } });

    const gone = given(orgWithJob(GONE), ENDS + 1_000, 0, false);
    expect(await gone.word).toMatchObject({ settled: false, why: { code: 'fileRefused' } });
  });

  it('is asked of no REST call', async () => {
    const rest: Omit<typeof CALL, 'job'> & { job?: string } = { ...CALL };
    delete rest.job;
    const settleCall = vi.fn(async () => true);
    const said = await settleLoadJobAtWord({
      store: { answerJob: vi.fn(async () => true), settleCall },
      stopped: { ...STOPPED, call: rest },
      conn: orgWithJob('JobComplete'),
      serverTime: async () => AT,
    });
    expect(said).toMatchObject({ settled: false });
    expect(settleCall).not.toHaveBeenCalled();
  });
});

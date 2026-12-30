import { describe, expect, it } from 'vitest';
import { restoreHeldWords } from '@sandforge/shared';

import type { IngestJobReading } from '../../core/engine/ingestJobRead.js';
import { callerWords, type CallerKind } from './callsOut.js';
import { readUnansweredCalls, type RunningCallsOrg } from './unansweredCalls.js';

const JOB = '750000000000001AAA';
const NOW = Date.parse('2026-12-01T08:00:00Z');
const minutesAgo = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();

/** What a restore opens on, before the calls it waits for. */
const HEAD =
  'A masking of this org stopped as it was writing over records this backup holds, and the org ' +
  'may still be writing them, which would mask them again over the restored values. Nothing was ' +
  'restored.';

/** Every run whose calls are noted. */
const RUNS: Record<CallerKind, true> = {
  sync: true,
  realtime: true,
  seed: true,
  empty: true,
  masking: true,
  restore: true,
  clone: true,
  load: true,
  removal: true,
  cleanup: true,
  erasure: true,
  rewind: true,
  undo: true,
  emptyUndo: true,
  autopilot: true,
  users: true,
};

/** An org whose jobs are read back with `check`. */
const jobsIn = (check: () => Promise<unknown>): { ingestJobs: IngestJobReading } => ({
  ingestJobs: {
    bulk2: {
      job: () => ({ check, getSuccessfulResults: async () => [], abort: async () => undefined }),
    },
  } as unknown as IngestJobReading,
});

/** What the page is told of one call of two contacts that may still run, by the reason it does. */
async function told(
  doing: Parameters<typeof readUnansweredCalls>[1],
  org: RunningCallsOrg = {},
  { job, at = minutesAgo(1), by }: { job?: string; at?: string; by?: CallerKind } = {},
) {
  const call = { objectApiName: 'Contact', ids: ['a', 'b'], at, ...(job ? { job } : {}) };
  const { running } = await readUnansweredCalls([call], doing, org, { now: () => NOW });
  expect(running).toHaveLength(1);
  const of = by === undefined ? '' : `${callerWords({ by })}, `;
  const said = running.map(({ why }) => `${of}2 Contact record(s): ${why}`);
  return restoreHeldWords([HEAD, ...said].join(' '))?.at(2);
}

describe('what a page says of a call that may still run', () => {
  it.each(['delete', 'update', 'undelete', 'insert'] as const)(
    'knows a %s that got no answer, with when it is over',
    async (doing) => {
      expect(await told(doing)).toEqual({
        key: 'common.callsRunning.noAnswer',
        params: { count: 2, apiName: 'Contact', until: '2026-12-01T08:09:00Z', minutes: '9' },
      });
    },
  );

  it.each(['delete', 'update'] as const)(
    'knows a Bulk API job of a %s, open, at work or not read back',
    async (doing) => {
      const createdDate = minutesAgo(1);
      const job = { job: JOB };
      const open = jobsIn(async () => ({ state: 'Open', createdDate }));
      expect(await told(doing, open, job)).toMatchObject({
        key: 'common.callsRunning.jobOpen',
        params: { count: 2, apiName: 'Contact', job: JOB, until: expect.any(String) },
      });
      const working = jobsIn(async () => ({ state: 'InProgress', createdDate }));
      expect(await told(doing, working, job)).toEqual({
        key: 'common.callsRunning.jobWorking',
        params: { count: 2, apiName: 'Contact', job: JOB },
      });
      const unread = jobsIn(async () => {
        throw new Error('ECONNRESET; read');
      });
      expect(await told(doing, unread, job)).toMatchObject({
        key: 'common.callsRunning.jobUnreadUntil',
        params: { job: JOB, why: expect.stringContaining('ECONNRESET'), until: expect.any(String) },
      });
      expect(await told(doing, unread, { ...job, at: 'no date' })).toMatchObject({
        key: 'common.callsRunning.jobUnread',
        params: { why: expect.stringContaining('ECONNRESET') },
      });
      const gone = jobsIn(async () => {
        throw Object.assign(new Error('no such job; asked'), { errorCode: 'NOT_FOUND' });
      });
      expect(await told(doing, gone, { ...job, at: minutesAgo(0) })).toMatchObject({
        key: 'common.callsRunning.jobPriced',
        params: {
          count: 2,
          job: JOB,
          why: expect.stringContaining('no such job'),
          until: expect.any(String),
        },
      });
    },
  );

  it.each(Object.keys(RUNS) as CallerKind[])('knows a call of another run: %s', async (by) => {
    expect(await told('update', {}, { by })).toEqual({
      key: 'common.callsRunning.ofRun',
      params: {
        run: [{ key: `common.callsRunning.by.${by}`, params: {} }],
        call: [
          {
            key: 'common.callsRunning.noAnswer',
            params: { count: 2, apiName: 'Contact', until: '2026-12-01T08:09:00Z', minutes: '9' },
          },
        ],
      },
    });
  });
});

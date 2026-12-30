import { describe, expect, it } from 'vitest';

import type { MaskingHistoryObject, SlicePlan } from '@sandforge/shared';
import { RequestTally } from '../src/core/connection/requestTally.js';
import {
  boundRefusal,
  planWithTheRest,
  purgeRequests,
  verificationMayNotFit,
  verificationPastBoundLine,
  verifyBound,
  type ReadsMade,
} from './maskingRequests.js';

const planOf = (over: Partial<SlicePlan> = {}): SlicePlan => ({
  requests: 40,
  parts: { snapshots: 5, updates: 15, reads: 20 },
  firstSlice: 28,
  bulkBatches: 0,
  diskBytes: 0,
  seconds: 1,
  apiBudget: { verdict: 'fits' },
  ...over,
});

/** The reads of a line made, its bound `most`. */
const readsOf = (most: number | undefined, over: Partial<ReadsMade> = {}): ReadsMade => ({
  most,
  tally: new RequestTally(),
  objects: [{ count: 1000 }],
  plan: planOf(),
  size: 100,
  pageSize: 2000,
  resumes: false,
  ...over,
});

const historyOf = (over: Partial<MaskingHistoryObject> = {}): MaskingHistoryObject => ({
  objectApiName: 'Contact',
  historyObject: 'ContactHistory',
  trackedFields: ['Email', 'Phone'],
  rows: 1000,
  deletable: true,
  ...over,
});

describe('boundRefusal', () => {
  it('lets a run go without a bound, or with one that reaches its first slice', () => {
    expect(boundRefusal(readsOf(undefined))).toBeUndefined();
    expect(boundRefusal(readsOf(28))).toBeUndefined();
  });

  it('refuses one that does not, with the number the plan says', () => {
    expect(boundRefusal(readsOf(27))).toMatchObject({
      code: 'MAX_REQUESTS_TOO_LOW',
      message: expect.stringContaining(': 28 are needed') as string,
    });
  });

  it('refuses one that cut its reads with a number past it, said as about, whatever they planned', async () => {
    const tally = new RequestTally();
    const conn = {
      instanceUrl: 'https://example.my.salesforce.com',
      request: () => Promise.resolve(),
    } as unknown as Parameters<RequestTally['count']>[0];
    tally.count(conn);
    tally.holdTo(90);
    tally.add(90);
    await expect(conn.request('/services/data/v66.0/limits')).rejects.toThrow('not sent');

    const refused = boundRefusal(readsOf(90, { tally, objects: [{ count: null }] }));

    expect(Number(/about (\d+) are needed/.exec(refused!.message)![1])).toBeGreaterThan(90);
  });
});

describe('planWithTheRest', () => {
  it('adds what was read for the question, and what a mute reads again and assigns, to the first slice too', () => {
    const plan = planOf();
    planWithTheRest(plan, { readSince: 9 });
    expect(plan).toMatchObject({ requests: 49, firstSlice: 37 });
    expect(plan.parts).toEqual({ snapshots: 5, updates: 15, reads: 29 });

    const muted = planOf();
    planWithTheRest(muted, { readSince: 9, mutePlan: { assign: [] } });
    expect(muted.requests).toBeGreaterThanOrEqual(40 + 18);
    expect(muted.firstSlice! - 28).toBe(muted.requests - 40);
  });

  it('adds the history it deletes to the updates, and to no first slice', () => {
    const plan = planOf();
    const masked = [{ objectApiName: 'Contact', records: 250 }];
    planWithTheRest(plan, { readSince: 0, history: { of: [historyOf()], purge: true, masked } });

    const deletes = purgeRequests(historyOf(), 250);
    expect(plan).toMatchObject({ requests: 40 + deletes, firstSlice: 28 });
    expect(plan.parts.updates).toBe(15 + deletes);
  });

  it('adds the count of the posts of the feed a run that deletes none makes as it ends', () => {
    const feed = historyOf({ feed: true, historyObject: 'ContactFeed', rows: 3 });
    const masked = [{ objectApiName: 'Contact', records: 5_000 }];
    const plan = planOf();
    planWithTheRest(plan, {
      readSince: 0,
      history: { of: [historyOf(), feed], purge: false, masked },
    });

    // The first two thousand records it masked, two hundred a read.
    expect(plan).toMatchObject({ requests: 40 + 10, firstSlice: 28 });
    expect(plan.parts.updates).toBe(15);
  });
});

describe('planWithTheRest, of a run of whole objects', () => {
  it('adds them all to what it sends, which has no part and no first slice, and nothing to its verification', () => {
    const run = { requests: 25, verify: 2 };
    const masked = [{ objectApiName: 'Contact', records: 250 }];
    planWithTheRest(run, { readSince: 9, history: { of: [historyOf()], purge: true, masked } });

    expect(run).toEqual({ requests: 34 + purgeRequests(historyOf(), 250), verify: 2 });
  });
});

describe('purgeRequests', () => {
  it('counts of each two hundred records their lines read, those lines deleted, and what is left counted', () => {
    // A thousand lines the org keeps, and one each of the two fields masked adds.
    expect(purgeRequests(historyOf(), 250)).toBe(2 * 2 + Math.ceil((1000 + 500) / 200));
    // As many deletes as reads at least: a batch holds the lines of its own records.
    expect(purgeRequests(historyOf({ rows: 0, trackedFields: ['Email'] }), 400)).toBe(2 * 2 + 2);
  });

  it('counts of a feed its posts read, and where there are some, deleted and counted again', () => {
    const feed = (rows: number) => historyOf({ feed: true, historyObject: 'ContactFeed', rows });
    // None holds a value: they are read all the same, two hundred records a call.
    expect(purgeRequests(feed(0), 1_000)).toBe(5);
    // Three posts, each of a batch of its own at most.
    expect(purgeRequests(feed(3), 1_000)).toBe(5 + 3 + 3);
    expect(purgeRequests(feed(900), 400)).toBe(2 + 2 + 5);
    expect(purgeRequests(feed(3), 0)).toBe(0);
  });

  it('counts nothing for no record, nor for a history that holds no value', () => {
    expect(purgeRequests(historyOf(), 0)).toBe(0);
    expect(purgeRequests(historyOf({ rows: 0, trackedFields: [] }), 250)).toBe(0);
  });
});

describe('a verification held to the bound of its run', () => {
  const plan = { requests: 40, verify: 5 };
  const line = 'sandforge dataops verify --backup set-1';

  it('is said before the run when the bound may not hold it too, with what holds both', () => {
    expect(verificationMayNotFit(44, plan)).toBe(
      '--verify: --max-requests 44 may not hold it too: the run takes about 40 requests and its ' +
        'verification about 5 more, 45 in all.',
    );
    expect(verificationMayNotFit(45, plan)).toBeUndefined();
    expect(verificationMayNotFit(undefined, plan)).toBeUndefined();
    expect(verificationMayNotFit(20, { requests: 40 })).toBeUndefined();
    expect(verificationMayNotFit(20, undefined)).toBeUndefined();
    // Without a bound, a verification stops at one of its own.
    expect(verificationMayNotFit(undefined, { requests: 9000, verify: 5200 })).toBe(
      '--verify: it takes about 5200 requests, and stops at 1000 without --max-requests: 14200 ' +
        'or more holds the run and its verification.',
    );
  });

  it('names the line that makes it when the bound left no room for it, or stopped it part way', () => {
    expect(verificationPastBoundLine(40, { line, takes: 5 })).toBe(
      '--verify: not made, the run having sent the 40 requests of --max-requests, which hold it ' +
        `too, and it takes about 5. ${line} makes it, with requests of its own.`,
    );
    expect(verificationPastBoundLine(42, { line, takes: 5, stoppedAt: 2 })).toBe(
      '--verify: stopped at 2 request(s), what the run left of --max-requests 42, and it takes ' +
        `about 5. ${line} reads every record, with requests of its own.`,
    );
    expect(verificationPastBoundLine(undefined, { line, takes: 1200, stoppedAt: 1000 })).toContain(
      '--verify: stopped at 1000 request(s), and it takes about 1200. ',
    );
  });

  it('gives that line a bound of its own where its default would stop it too', () => {
    expect(verifyBound(undefined)).toBe('');
    expect(verifyBound(950)).toBe('');
    expect(verifyBound(951)).toBe(' --max-requests 1100');
    expect(verifyBound(5200)).toBe(' --max-requests 5300');
  });
});

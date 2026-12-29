import { describe, expect, it } from 'vitest';

import type { MaskingHistoryObject, SlicePlan } from '@sandforge/shared';
import { RequestTally } from '../src/core/connection/requestTally.js';
import {
  boundRefusal,
  planWithTheRest,
  purgeRequests,
  verificationPastBoundLine,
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
    planWithTheRest(plan, { readSince: 0, purge: { history: [historyOf()], masked } });

    const deletes = purgeRequests(historyOf(), 250);
    expect(plan).toMatchObject({ requests: 40 + deletes, firstSlice: 28 });
    expect(plan.parts.updates).toBe(15 + deletes);
  });
});

describe('purgeRequests', () => {
  it('counts of each two hundred records their lines read, those lines deleted, and what is left counted', () => {
    // A thousand lines the org keeps, and one each of the two fields masked adds.
    expect(purgeRequests(historyOf(), 250)).toBe(2 * 2 + Math.ceil((1000 + 500) / 200));
    // As many deletes as reads at least: a batch holds the lines of its own records.
    expect(purgeRequests(historyOf({ rows: 0, trackedFields: ['Email'] }), 400)).toBe(2 * 2 + 2);
  });

  it('counts nothing for no record, nor for a history that holds no value', () => {
    expect(purgeRequests(historyOf(), 0)).toBe(0);
    expect(purgeRequests(historyOf({ rows: 0, trackedFields: [] }), 250)).toBe(0);
  });
});

describe('verificationPastBoundLine', () => {
  it('names the line that makes the verification the bound left no room for', () => {
    expect(verificationPastBoundLine(40, 'sandforge dataops verify --backup set-1')).toBe(
      '--verify: not made, the run having sent the 40 requests of --max-requests or nearly, ' +
        'which hold it too. sandforge dataops verify --backup set-1 makes it, with requests of ' +
        'its own.',
    );
  });
});

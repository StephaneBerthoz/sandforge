import { describe, expect, it, vi } from 'vitest';
import { takingChanged } from '../engine/sameSentTwice.js';
import { changedBetweenJobs, type AskedBetweenJobs } from './changedBetweenJobs.js';

const A = '003000000000001AAA';
const B = '003000000000002AAA';
const RUN_USER = '005000000000001AAA';
const COLLEAGUE = '005000000000002AAA';
const SENT_AT = Date.parse('2026-12-30T10:00:00.500Z');

/** A record changed at `at`, by the org's clock, by `by`. */
const row = (Id: string, at: string, by: string | null = COLLEAGUE) => ({
  Id,
  LastModifiedDate: `2026-12-30T${at}.000+0000`,
  ...(by === null ? {} : { LastModifiedById: by }),
});

/** An org that answers `rows`, its clock `ahead` milliseconds ahead of this machine's. */
function orgOf(rows: unknown[], ahead?: number) {
  const query = vi.fn((_soql: string) =>
    Promise.resolve({ totalSize: rows.length, records: rows }),
  );
  return {
    query,
    userId: async () => RUN_USER,
    ...(ahead === undefined
      ? {}
      : { serverTime: async () => new Date(Date.now() + ahead).toISOString() }),
  } satisfies AskedBetweenJobs;
}
const refusal = (errorCode: string) =>
  Object.assign(new Error(`${errorCode}: no`), { name: errorCode, errorCode });
const keys = async (org: AskedBetweenJobs, sentAt = SENT_AT) => [
  ...(await changedBetweenJobs(org, 'Contact', [A, B], () => sentAt)).keys(),
];

describe('changedBetweenJobs', () => {
  it('gives the records someone changed since they were first sent, with when and who', async () => {
    const org = orgOf([row(A, '10:00:30'), row(B, '09:59:00')]);
    const changed = await changedBetweenJobs(org, 'Contact', [A, B], () => SENT_AT);
    expect([...changed]).toEqual([
      [A.slice(0, 15), { at: Date.parse('2026-12-30T10:00:30.000Z'), by: COLLEAGUE }],
    ]);
  });

  it('looks from the first send of each record', async () => {
    const org = orgOf([row(A, '10:00:30'), row(B, '10:00:30')]);
    const later = SENT_AT + 60_000;
    const changed = await changedBetweenJobs(org, 'Contact', [A, B], (id) =>
      id === A ? SENT_AT : later,
    );
    expect([...changed.keys()]).toEqual([A.slice(0, 15)]);
  });

  it('counts one changed about the second it was first sent, which the org dates to the second', async () => {
    expect(await keys(orgOf([row(A, '10:00:00'), row(B, '09:59:59')]))).toHaveLength(2);
    expect(await keys(orgOf([row(A, '09:59:58')]))).toEqual([]);
  });

  it('reads the dates by the clock of the org', async () => {
    const twoMinutes = 120_000;
    // Changed after the send: the org's clock, two minutes behind, dates it before.
    expect(await keys(orgOf([row(A, '09:58:30')], -twoMinutes))).toHaveLength(1);
    // Changed before it: the org's clock, two minutes ahead, dates it after.
    expect(await keys(orgOf([row(A, '10:01:30')], twoMinutes))).toEqual([]);
  });

  it('leaves out what the user of the run changed', async () => {
    const org = orgOf([row(A, '10:00:30', RUN_USER.slice(0, 15)), row(B, '10:00:30')]);
    expect(await keys(org)).toEqual([B.slice(0, 15)]);
  });

  it('counts a change of an object that names nobody', async () => {
    const org = orgOf([row(A, '10:00:30', null)]);
    org.query.mockRejectedValueOnce(refusal('INVALID_FIELD'));
    expect(await keys(org)).toEqual([A.slice(0, 15)]);
    expect(org.query.mock.calls.map(([soql]) => soql.includes('LastModifiedById'))).toEqual([
      true,
      false,
    ]);
  });

  it('gives none of an object that dates no change', async () => {
    const org = orgOf([]);
    org.query.mockRejectedValue(refusal('INVALID_FIELD'));
    expect(await keys(org)).toEqual([]);
  });

  it('gives none, unread, when the deletes take what changed', async () => {
    const org = orgOf([row(A, '10:00:30')]);
    expect(await takingChanged(() => keys(org))).toEqual([]);
    expect(org.query).not.toHaveBeenCalled();
  });

  it('throws when the org does not answer: nothing is known of the records', async () => {
    const org = orgOf([]);
    org.query.mockRejectedValue(refusal('INVALID_SESSION_ID'));
    await expect(keys(org)).rejects.toThrow('INVALID_SESSION_ID');
  });
});

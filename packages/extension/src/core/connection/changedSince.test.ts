import { describe, expect, it } from 'vitest';
import { ownTo, touchedSince } from './changedSince.js';
import type { Carry, Org } from './seenInTheOrg.js';

const API = 'https://org.example.com/services/data/v66.0/';
const USER = '005000000000001AAA';
const A = '001000000000001AAA';
const B = '001000000000002AAA';

/** An org on this machine's clock, whose reads answer `rows`; the columns `lacking` refused. */
function reading(
  rows: ReadonlyArray<Record<string, unknown>>,
  lacking: readonly string[] = [],
): { org: Org; asked: string[] } {
  const asked: string[] = [];
  const carry: Carry = async ({ url }) => {
    const read = decodeURIComponent(url.slice(API.length));
    asked.push(read);
    const missing = lacking.some((column) => read.includes(column));
    const identity = `https://login.salesforce.com/id/00D000000000001AAA/${USER}`;
    return {
      statusCode: missing ? 400 : 200,
      headers: {},
      body: JSON.stringify(
        missing ? [{ errorCode: 'INVALID_FIELD', message: 'No.' }] : { records: rows, identity },
      ),
    };
  };
  return { org: { carry, request: { method: 'PATCH', url: API }, api: API }, asked };
}

const SENT = Date.parse('2026-12-30T10:00:10.400Z');
const before = { resends: 1, answerLost: true, firstSentAt: SENT, went: true };
const changed = (Id: string, at: string, by: string = USER) => ({
  Id,
  LastModifiedDate: `2026-12-30T${at}.000+0000`,
  LastModifiedById: by,
  SystemModstamp: `2026-12-30T${at}.000+0000`,
});

describe('what someone changed between two sends', () => {
  it('is what the org dates from the second of the first one, by whom, and maybe the sender’s own that second', async () => {
    const { org } = reading([changed(A, '10:00:10'), changed(B, '10:00:11')]);
    const touched = await touchedSince(org, 'Account', [A, B], before);
    expect([...touched].map(([key, { by, own }]) => [key, by, own])).toEqual([
      [A.slice(0, 15), USER, true],
      [B.slice(0, 15), USER, false],
    ]);
    expect(
      await touchedSince(reading([changed(A, '10:00:09')]).org, 'Account', [A], before),
    ).toEqual(new Map());
  });

  it('is maybe the sender’s own again once it went on to other calls', async () => {
    const { org } = reading([changed(A, '10:00:20')]);
    for (const [wentOnAt, own] of [
      [SENT + 5_000, true],
      [SENT + 60_000, false],
    ] as const) {
      const touched = await touchedSince(org, 'Account', [A], { ...before, wentOnAt });
      expect(touched.get(A.slice(0, 15))?.own).toBe(own);
    }
  });

  it('may be what the send did whose answer was lost, up to when it broke, and never of one that did not leave', async () => {
    const { org } = reading([changed(A, '10:00:13'), changed(B, '10:00:20')]);
    const landedOf = async (over: object): Promise<boolean[]> =>
      [...(await touchedSince(org, 'Account', [A, B], { ...before, ...over })).values()].map(
        ({ landed }) => landed,
      );
    expect(await landedOf({ lostAt: SENT + 5_000 })).toEqual([true, false]);
    // Its sender alone knows of the send, and not when it broke.
    expect(await landedOf({})).toEqual([true, true]);
    expect(await landedOf({ answerLost: false })).toEqual([false, false]);
  });

  it('counts a record the org stamped alone when asked to, as one brought back', async () => {
    const back = { ...changed(A, '09:00:00'), SystemModstamp: '2026-12-30T10:00:20.000+0000' };
    const { org } = reading([back]);
    expect((await touchedSince(org, 'Account', [A], before)).size).toBe(0);
    expect((await touchedSince(org, 'Account', [A], before, true)).size).toBe(1);
  });

  it('is read by the date alone where the object names nobody, and is nothing where it dates none', async () => {
    const names = reading([changed(A, '10:00:20')], ['LastModifiedById']);
    expect((await touchedSince(names.org, 'Account', [A], before)).size).toBe(1);
    expect(names.asked).toHaveLength(2);
    const dates = reading([changed(A, '10:00:20')], ['LastModifiedDate']);
    expect((await touchedSince(dates.org, 'Account', [A], before)).size).toBe(0);
  });

  it('asks who the sender is only for a change that may be its own, and once', async () => {
    const { org, asked } = reading([]);
    const own = ownTo(org);
    const change = { at: SENT, by: USER, landed: false };
    expect(await own({ ...change, own: false })).toBe(false);
    expect(await own(undefined)).toBe(false);
    expect(asked).toHaveLength(0);
    expect(await own({ ...change, own: true })).toBe(true);
    expect(await own({ ...change, by: '005000000000002AAA', own: true })).toBe(false);
    expect(asked).toHaveLength(1);
  });
});

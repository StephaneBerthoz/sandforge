import { describe, expect, it, vi } from 'vitest';
import { TIED_PAST_BOUND, type SlicePlan } from '@sandforge/shared';

import type { RequestTally } from '../../core/connection/requestTally.js';
import { TiedCounts } from './tiedCounts.js';

const HOUR = 60 * 60_000;

/** An org with four tasks, a case and three emails tied to its contacts. */
function org(): Parameters<TiedCounts['count']>[0] & { sent: string[] } {
  const sent: string[] = [];
  const query = async (soql: string) => {
    sent.push(soql);
    if (soql.includes('FROM EmailMessageRelation')) {
      return { totalSize: 1, done: true, records: [{ tied: 3 }] };
    }
    const size = soql.includes('FROM Task') ? 4 : soql.includes('FROM Case') ? 1 : 0;
    return { totalSize: size, done: true, records: [] };
  };
  return {
    sent,
    conn: { query } as unknown as Parameters<TiedCounts['count']>[0]['conn'],
    described: { describe: vi.fn(async () => ({ childRelationships: [] })) },
  };
}

const CONTACTS = [{ objectName: 'Contact' }];
const TIED = [
  { objectApiName: 'Task', records: 4 },
  { objectApiName: 'Case', records: 1 },
  { objectApiName: 'EmailMessage', records: 3, neverChanged: true },
];
const roomFor = (left: number, most: number | undefined = undefined) => ({
  most,
  has: (requests: number) => requests <= left,
});
const FREE = roomFor(Infinity);
const FILTERED = [{ objectName: 'Contact', where: "LastName = 'Stone'" }];

describe('TiedCounts', () => {
  it('gives a run the counts of its preview, and asks the org nothing more', async () => {
    const counts = new TiedCounts();
    const preview = org();
    expect(await counts.count(preview, 'org-1', CONTACTS)).toEqual(TIED);

    const run = org();
    const atEnd = await counts.ofRun(run, 'org-1', CONTACTS, roomFor(0, 10));
    expect(await atEnd(false)).toEqual(TIED);
    expect(run.sent).toEqual([]);
  });

  it('counts them for a run of other rows than the preview, of another org, or a while after it', async () => {
    let now = 0;
    const counts = new TiedCounts(() => now);
    await counts.count(org(), 'org-1', CONTACTS);
    const filtered = org();
    await counts.ofRun(filtered, 'org-1', FILTERED, FREE);
    expect(filtered.sent.length).toBeGreaterThan(0);

    await counts.count(org(), 'org-1', CONTACTS);
    const other = org();
    await (
      await counts.ofRun(other, 'org-2', CONTACTS, FREE)
    )(false);
    expect(other.sent.length).toBeGreaterThan(0);

    now = HOUR + 1;
    const later = org();
    await (
      await counts.ofRun(later, 'org-1', CONTACTS, FREE)
    )(false);
    expect(later.sent.length).toBeGreaterThan(0);
  });

  it('counts those of a filter before the run writes, and those of whole objects once it ended', async () => {
    const counts = new TiedCounts();
    // What the run writes takes its records out of its own filter.
    const filtered = org();
    await counts.ofRun(filtered, 'org-1', FILTERED, FREE);
    expect(filtered.sent.length).toBeGreaterThan(0);

    const whole = org();
    const atEnd = await counts.ofRun(whole, 'org-1', CONTACTS, FREE);
    expect(whole.sent).toEqual([]);
    expect(await atEnd(false)).toEqual(TIED);
  });

  it('keeps a preview waiting no longer than it says, and gives the run the counts that came after', async () => {
    vi.useFakeTimers();
    try {
      const counts = new TiedCounts();
      const slow = org();
      const { query } = slow.conn;
      slow.conn.query = (async (soql: string) => {
        await new Promise((resolve) => setTimeout(resolve, 90_000));
        return query(soql);
      }) as unknown as typeof query;

      const asked = counts.count(slow, 'org-1', CONTACTS, { withinMs: 45_000 });
      await vi.advanceTimersByTimeAsync(45_000);
      const said = await asked;
      expect(said.map(({ objectApiName }) => objectApiName)).toContain('Task');
      expect(said.every((one) => one.records === null && one.unread === 'COUNT_TIMED_OUT')).toBe(
        true,
      );

      await vi.advanceTimersByTimeAsync(45_000);
      const run = org();
      expect(await (await counts.ofRun(run, 'org-1', CONTACTS, FREE))(false)).toEqual(TIED);
      expect(run.sent).toEqual([]);

      // Those that come in time leave no timer behind.
      expect(await counts.count(org(), 'org-1', CONTACTS, { withinMs: 45_000 })).toEqual(TIED);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stands for one run alone: the next one counts what the first left', async () => {
    const counts = new TiedCounts();
    await counts.count(org(), 'org-1', CONTACTS);
    await counts.ofRun(org(), 'org-1', CONTACTS, FREE);
    const next = org();
    await (
      await counts.ofRun(next, 'org-1', CONTACTS, FREE)
    )(false);
    expect(next.sent.length).toBeGreaterThan(0);
  });

  it('asks the org nothing more once a run stopped short', async () => {
    const run = org();
    const atEnd = await new TiedCounts().ofRun(run, 'org-1', CONTACTS, FREE);
    expect(await atEnd(true)).toEqual([]);
    expect(run.sent).toEqual([]);
  });

  it('counts none past the bound of a run, and says of each object that it did not', async () => {
    const counts = new TiedCounts();
    const run = org();
    for (const work of [CONTACTS, FILTERED]) {
      const said = await (await counts.ofRun(run, 'org-1', work, roomFor(2, 40)))(false);
      expect(said.map(({ objectApiName }) => objectApiName)).toContain('EmailMessage');
      expect(said.every((one) => one.records === null && one.unread === TIED_PAST_BOUND)).toBe(
        true,
      );
    }
    expect(run.sent).toEqual([]);
  });

  describe('of a command that counts what it sends', () => {
    /** A plan of `requests` for the run, and a tally of what was sent, `left` of its bound. */
    const heldTo = (requests: number, left: number | undefined, reads: { sent: string[] }) => {
      const plan = { requests, parts: { snapshots: 1, updates: 1, reads: 3 } } as SlicePlan;
      const tally = { sent: () => reads.sent.length, left: () => left } as unknown as RequestTally;
      return { plan, requests: tally };
    };

    it('adds what the counts send to the plan of the run', async () => {
      const reads = org();
      const held = heldTo(20, undefined, reads);
      expect(await new TiedCounts().count(reads, 'org-1', CONTACTS, held)).toEqual(TIED);
      expect(held.plan.requests).toBe(20 + reads.sent.length);
      expect(held.plan.parts.reads).toBe(3 + reads.sent.length);
    });

    it('makes those of a filter its bound holds past the run, and none that it does not', async () => {
      const reads = org();
      const short = heldTo(20, 21, reads);
      expect(await new TiedCounts().count(reads, 'org-1', FILTERED, short)).toEqual([]);
      expect(reads.sent).toEqual([]);
      expect(short.plan.requests).toBe(20);

      const ample = heldTo(20, 100, reads);
      expect(await new TiedCounts().count(reads, 'org-1', FILTERED, ample)).toEqual(TIED);
    });

    it('leaves those of whole objects to the end of the run a bound holds', async () => {
      const reads = org();
      const held = heldTo(20, 100, reads);
      const counts = new TiedCounts();
      expect(await counts.count(reads, 'org-1', CONTACTS, held)).toEqual([]);
      expect(reads.sent).toEqual([]);
      const atEnd = await counts.ofRun(reads, 'org-1', CONTACTS, roomFor(100, 100));
      expect(await atEnd(false)).toEqual(TIED);
    });
  });

  it('counts them still where the org does not describe the object masked', async () => {
    const reads = org();
    reads.described.describe = vi.fn(async () => {
      throw new Error('INSUFFICIENT_ACCESS');
    });
    expect(await new TiedCounts().count(reads, 'org-1', CONTACTS)).toEqual(TIED);
  });
});

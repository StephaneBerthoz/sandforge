import { describe, expect, it, vi } from 'vitest';
import type { ForgeRunObjectRecords } from '@sandforge/shared';

import type { ForgeRunJournal } from './ForgeRunJournal.js';
import { runRecordsOf } from './ForgeRunRemoval.js';
import { leftOfOtherPart, type PartBeside } from './leftOfOtherPart.js';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const key = (prefix: string, n: number): string => id(prefix, n).slice(0, 15);
const AT = new Date('2026-10-01T10:05:00.000Z');

const ITEMS = { objectApiName: 'OrderItem', ids: [id('802', 1), id('802', 2)] };
const ACCOUNT = { objectApiName: 'Account', ids: [id('001', 1)] };

/** A part of a run whose records left are `plan`. */
const partOf = (plan: ForgeRunObjectRecords[], more: Partial<PartBeside> = {}): PartBeside => ({
  forgeId: 'run-resumed',
  plan,
  records: plan.reduce((sum, { ids }) => sum + ids.length, 0),
  ...more,
});

/** The journal the part wrote last, `calls` of its calls without an answer; what is left is counted. */
const journalOf = (calls = 0, lastEnd = 'run-resumed') => {
  const kept: ForgeRunObjectRecords[] = [];
  const keepLeftPages: ForgeRunJournal['keepLeftPages'] = async (_journalId, _part, pages) => {
    for await (const { objectApiName, ids } of pages) {
      if (ids.length > 0) kept.push({ objectApiName, ids: [...ids] });
    }
    return kept.map(({ objectApiName, ids }) => ({ objectApiName, count: ids.length }));
  };
  return {
    kept,
    lastEnd: async () => ({ status: 'interrupted' as const, forgeId: lastEnd }),
    callsInFlight: () => calls,
    keepLeftPages: vi.fn(keepLeftPages),
  };
};

const noFault = (reason: unknown): void => {
  throw reason;
};

describe('leftOfOtherPart', () => {
  it('says nothing of a part none of whose records went', async () => {
    expect(await leftOfOtherPart(partOf([ITEMS]), [], AT, undefined, noFault)).toBeUndefined();
  });

  it('names the records left of a part some of whose records went, and marks it as removed only once none is', async () => {
    const took = [key('802', 1), key('802', 2)];

    expect(await leftOfOtherPart(partOf([ITEMS, ACCOUNT]), took, AT, undefined, noFault)).toEqual({
      ids: ACCOUNT.ids,
    });
    expect(await leftOfOtherPart(partOf([ITEMS]), took, AT, undefined, noFault)).toEqual({
      ids: [],
      mark: { removedAt: AT.toISOString(), deleted: 2, alreadyGone: 0, kept: 0, refused: 0 },
    });
  });

  it('keeps beside its journal what is left of a part whose ids are there, and counts it', async () => {
    const journal = journalOf();
    const part = partOf([ITEMS, ACCOUNT], {
      plan: runRecordsOf([ITEMS, ACCOUNT]),
      inJournal: { journalId: 'run-cut', part: 1 },
    });

    expect(await leftOfOtherPart(part, [key('802', 1)], AT, journal, noFault)).toEqual({
      counts: [
        { objectApiName: 'OrderItem', count: 1 },
        { objectApiName: 'Account', count: 1 },
      ],
    });
    expect(journal.keepLeftPages).toHaveBeenCalledWith('run-cut', 1, expect.anything());
    expect(journal.kept).toEqual([{ objectApiName: 'OrderItem', ids: [id('802', 2)] }, ACCOUNT]);
  });

  it('says why what is left could not be written, and leaves the part as it was', async () => {
    const journal = {
      ...journalOf(),
      keepLeftPages: vi.fn(async () => {
        throw new Error('no space left');
      }),
    };
    const said: unknown[] = [];
    const part = partOf([ITEMS], { inJournal: { journalId: 'run-cut', part: 1 } });

    expect(
      await leftOfOtherPart(part, [key('802', 1)], AT, journal, (reason) => said.push(reason)),
    ).toBeUndefined();
    expect(said).toEqual([new Error('no space left')]);
  });

  /*
   * A part killed during a call is removed from its own entry, which looks in
   * the org for what that call wrote: with nothing said left, it is offered no
   * removal, and those records would stay.
   */
  describe('a part with none left, a call of its journal without an answer', () => {
    const took = [key('802', 1), key('802', 2)];
    const killed = partOf([ITEMS], { journalId: 'run-cut' });

    it('stays as it was when it was the last to write the journal', async () => {
      expect(await leftOfOtherPart(killed, took, AT, journalOf(1), noFault)).toBeUndefined();
    });

    it.each<[string, PartBeside, ReturnType<typeof journalOf>]>([
      ['the call another part’s', killed, journalOf(1, 'run-later')],
      ['every call answered', killed, journalOf(0)],
      [
        'its own removal having run already',
        {
          ...killed,
          undo: {
            removedAt: '2026-10-01T10:04:00.000Z',
            deleted: 0,
            alreadyGone: 1,
            kept: 2,
            refused: 0,
          },
        },
        journalOf(1),
      ],
    ])('is said to have none left, %s', async (_when, part, journal) => {
      expect(await leftOfOtherPart(part, took, AT, journal, noFault)).toMatchObject({
        ids: [],
        mark: { deleted: 2, kept: 0 },
      });
    });
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ForgeExecutionResult, ForgeRemovalPlan } from '@sandforge/shared';
import * as removal from '../../modules/forge/ForgeRunRemoval.js';
import type { RemovalOrg, RunPartAlongside } from '../../modules/forge/ForgeRunRemoval.js';
import {
  forgeRemovalPlanCreated,
  rowsUnderOtherParts,
  undoBesidePayloadSchema,
  type PartAskedAbout,
  type PartReads,
} from './undoBeside.js';

const QUOTE = '0Q0000000000001AAA';
const RUN_USER = '005000000000001AAA';
const org = {} as RemovalOrg;

const plan = (over: Partial<ForgeRemovalPlan> = {}): ForgeRemovalPlan =>
  ({
    forgeId: 'run-resumed',
    targetOrgId: 'org-target',
    timestamp: '2026-01-05T10:03:00.000Z',
    duration: 1000,
    status: 'success',
    objects: [{ objectApiName: 'Quote', ids: [QUOTE] }],
    ...over,
  }) as ForgeRemovalPlan;

const cut: RunPartAlongside = {
  plan: [{ objectApiName: 'Opportunity', ids: ['006000000000001AAA'] }],
  span: {},
};

function asked(over: Partial<PartAskedAbout>): PartAskedAbout {
  return {
    forgeId: 'run-resumed',
    again: false,
    includeChanged: false,
    signal: new AbortController().signal,
    closes: [],
    ...over,
  };
}

function reads(over: Partial<PartReads> = {}): PartReads & { closed: string[] } {
  const closed: string[] = [];
  return {
    closed,
    org,
    journalRecords: vi.fn(async () => ({
      records: [{ objectApiName: 'Quote', ids: [QUOTE] }],
      close: () => void closed.push('journal'),
    })),
    datedByJournal: vi.fn(async () => undefined),
    otherParts: async () => ({
      parts: [{ alongside: cut }],
      spans: [],
      laterParts: [],
      close: () => void closed.push('others'),
    }),
    alongside: async (records) => ({ plan: records, span: { runDurationMs: 1000 } }),
    ...over,
  };
}

afterEach(() => vi.restoreAllMocks());

describe('what the question before removing a part of a run counts', () => {
  it('takes the run, whether what an earlier removal took is asked for again, and whether the changed records go', () => {
    expect(
      undoBesidePayloadSchema.parse({ forgeId: 'a', again: true, includeChanged: true, more: 1 }),
    ).toEqual({ forgeId: 'a', again: true, includeChanged: true });
    expect(undoBesidePayloadSchema.safeParse({ forgeId: '' }).success).toBe(false);
  });

  it('counts by object what the run of a kept plan created', () => {
    expect(forgeRemovalPlanCreated(plan())).toEqual([{ objectApiName: 'Quote', count: 1 }]);
  });

  it("asks of the part what its removal takes, against the other parts' records", async () => {
    const found = {
      under: [{ objectApiName: 'Quote', count: 1, objects: ['Opportunity'] }],
      unread: [],
    };
    const count = vi.spyOn(removal, 'underOtherPartsOf').mockResolvedValue(found);
    const its = reads();

    expect(await rowsUnderOtherParts(asked({ kept: plan(), includeChanged: true }), its)).toEqual(
      found,
    );

    expect(count).toHaveBeenCalledWith(
      org,
      [{ objectApiName: 'Quote', ids: [QUOTE] }],
      expect.objectContaining({
        runDurationMs: 1000,
        ofPart: { part: 'run-resumed', created: [{ objectApiName: 'Quote', count: 1 }] },
        otherParts: [cut],
        includeChanged: true,
        readWhoChanged: true,
      }),
    );
    expect(its.journalRecords).not.toHaveBeenCalled();
  });

  it('reads the ids of a run its entry does not hold from its journal, and leaves both files to be let go', async () => {
    vi.spyOn(removal, 'underOtherPartsOf').mockResolvedValue({ under: [], unread: [] });
    const its = reads();
    const entry = {
      forgeId: 'run-resumed',
      targetOrgId: 'org-target',
      timestamp: '2026-01-05T10:03:00.000Z',
      duration: 1000,
      remapInJournal: true,
      journalId: 'journal-1',
      journalPart: 2,
      runUserId: RUN_USER,
      results: [],
    } as unknown as ForgeExecutionResult;
    const of = asked({ entry, again: true });

    await rowsUnderOtherParts(of, its);

    expect(its.journalRecords).toHaveBeenCalledWith(
      { journalId: 'journal-1', part: 2 },
      undefined,
      true,
    );
    expect(its.datedByJournal).toHaveBeenCalledWith({ journalId: 'journal-1', part: 2 });
    expect(vi.mocked(removal.underOtherPartsOf).mock.calls[0]?.[2]).toMatchObject({
      runUserId: RUN_USER,
      includeChanged: false,
    });
    expect(its.closed).toEqual([]);
    for (const close of of.closes) close();
    expect(its.closed).toEqual(['journal', 'others']);
  });

  it('says why the ids are gone, with no read of the org', async () => {
    const count = vi.spyOn(removal, 'underOtherPartsOf');
    const its = reads({ journalRecords: async () => ({ gone: 'The journal is gone.' }) });

    await expect(
      rowsUnderOtherParts(
        asked({ kept: plan({ inJournal: { journalId: 'journal-1', part: 2, left: [] } }) }),
        its,
      ),
    ).rejects.toThrow('The journal is gone.');
    expect(count).not.toHaveBeenCalled();
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BaseMessage, ForgeExecutionResult, ForgeRemovalPlan } from '@sandforge/shared';
import * as removal from '../../modules/forge/ForgeRunRemoval.js';
import type { RemovalOrg, RunPartAlongside } from '../../modules/forge/ForgeRunRemoval.js';
import type { HandlerDeps } from './HandlerTypes.js';
import {
  answerUndoBeside,
  forgeRemovalPlanCreated,
  rowsUnderOtherParts,
  undoBesidePayloadSchema,
  type PartAskedAbout,
  type PartReads,
  type PartsKept,
} from './undoBeside.js';
import { inboundRequest } from '../../test/mockFactories.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({ getJsforceConnection: vi.fn() }));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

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

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(getJsforceConnection).mockReset();
});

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

describe('the answer to the question before removing a part of a run', () => {
  /** What the panel is answered, asked of a run whose other parts left records of `others`. */
  async function answered(
    its: ReturnType<typeof reads>,
    others: string[],
    forgeId = 'run-resumed',
  ) {
    const posted: unknown[] = [];
    const deps = {
      broker: { postToWebview: (message: unknown) => void posted.push(message) },
      log: vi.fn(),
      nextId: () => 'answer-1',
    } as unknown as HandlerDeps;
    const runs: PartsKept = {
      entryOf: () => undefined,
      keptPlan: async (asked) => (asked === 'run-resumed' ? plan() : undefined),
      otherPartObjects: async () => others,
      readsOn: () => its,
    };
    await answerUndoBeside(
      deps,
      inboundRequest({
        id: 'req-1',
        type: 'forge:undo-beside:request',
        timestamp: 1,
        payload: { forgeId },
      } as BaseMessage),
      runs,
    );
    return posted;
  }

  it('says by object what goes from under the other parts, and lets go of what was opened', async () => {
    const under = [{ objectApiName: 'Quote', count: 1, objects: ['Opportunity'] }];
    vi.spyOn(removal, 'underOtherPartsOf').mockResolvedValue({ under, unread: [] });
    const its = reads();

    expect(await answered(its, ['Opportunity'])).toEqual([
      expect.objectContaining({
        type: 'forge:undo-beside:response',
        payload: { forgeId: 'run-resumed', under, unread: [] },
      }),
    ]);
    expect(its.closed).toEqual(['others']);
  });

  it.each([
    ['a run of one part', 'run-resumed'],
    ['a run nothing is kept of', 'run-forgotten'],
  ])('answers of %s that nothing does, with no connection to the org', async (_, forgeId) => {
    expect(await answered(reads(), [], forgeId)).toEqual([
      expect.objectContaining({ payload: { forgeId, under: [], unread: [] } }),
    ]);
    expect(getJsforceConnection).not.toHaveBeenCalled();
  });

  it('says a read the org refused as an error, never as nothing, and lets go of what was opened', async () => {
    vi.spyOn(removal, 'underOtherPartsOf').mockRejectedValue(new Error('INSUFFICIENT_ACCESS'));
    const its = reads();

    expect(await answered(its, ['Opportunity'])).toEqual([
      expect.objectContaining({
        type: 'forge:undo-beside:error',
        payload: expect.objectContaining({ code: 'QUERY_ERROR' }) as unknown,
      }),
    ]);
    expect(its.closed).toEqual(['others']);
  });
});

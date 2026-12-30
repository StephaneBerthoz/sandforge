import { describe, expect, it, vi } from 'vitest';
import type { ForgeExecutionResult, ForgeRemovalPlan } from '@sandforge/shared';
import type { ForgeRunJournalIds } from '../../modules/forge/ForgeRunJournal.js';
import { clonesOn, type ClonesKept } from './clonesOn.js';

const ORG = 'org-target';
const WRITTEN = { first: '2026-10-20T10:00:00.000Z', last: '2026-10-20T10:05:00.000Z' };
const DURING = { first: '2026-10-20T10:01:00.000Z', last: '2026-10-20T10:02:00.000Z' };
const BEFORE = { first: '2026-10-20T06:00:00.000Z', last: '2026-10-20T06:10:00.000Z' };
const KEPT = '003000000000001AAA';
const IN_JOURNAL = '003000000000002AAA';

const clone = (forgeId: string, over: Partial<ForgeExecutionResult> = {}): ForgeExecutionResult =>
  ({
    forgeId,
    targetOrgId: ORG,
    status: 'success',
    timestamp: DURING.last,
    duration: 60_000,
    writtenBetween: DURING,
    ...over,
  }) as ForgeExecutionResult;

const big = (forgeId: string, over: Partial<ForgeExecutionResult> = {}): ForgeExecutionResult =>
  clone(forgeId, { remapInJournal: true, journalId: `j-${forgeId}`, journalPart: 0, ...over });

const IDS: ForgeRunJournalIds = {
  table: { '003000000000099AAA': IN_JOURNAL },
  createdByObject: [{ objectApiName: 'Contact', sourceIds: ['003000000000099AAA'] }],
  existing: [],
};

const kept = (over: Partial<ClonesKept>): ClonesKept => ({
  history: [],
  plans: undefined,
  journals: {
    openCallsAt: () => [],
    pathOf: (journalId) => `/kept/${journalId}.ndjson`,
    idsOf: vi.fn(async () => IDS),
  },
  ...over,
});

describe('clonesOn', () => {
  it('gives what each clone of the org created, from the history, its journal or its plan, but the run told', async () => {
    const plan = {
      ...clone('dropped'),
      objects: [{ objectApiName: 'Contact', ids: [KEPT] }],
    } as unknown as ForgeRemovalPlan;
    const from = kept({
      history: [big('in-journal'), clone('told'), clone('elsewhere', { targetOrgId: 'org-2' })],
      plans: { list: async () => [plan], unreadPlans: async () => [] },
    });

    const runs = await clonesOn(ORG, WRITTEN, from, 'told');

    expect(runs.map(({ ids, idsUntold }) => ({ ids, idsUntold }))).toEqual([
      { ids: [IN_JOURNAL], idsUntold: undefined },
      { ids: [KEPT], idsUntold: undefined },
    ]);
  });

  it('reads no journal of a clone that wrote at another time', async () => {
    const from = kept({ history: [big('before', { writtenBetween: BEFORE })] });

    expect(await clonesOn(ORG, WRITTEN, from)).toMatchObject([{ ids: [] }]);
    expect(from.journals?.idsOf).not.toHaveBeenCalled();
  });

  it.each([
    ['is gone', async () => undefined, []],
    ['cannot be read', async () => Promise.reject(new Error('EACCES')), []],
    [
      'holds a line that does not read',
      async () => ({ ...IDS, linesUnread: true as const }),
      [IN_JOURNAL],
    ],
  ])('names not all that a clone created whose journal %s', async (_what, idsOf, ids) => {
    const { journals } = kept({});
    const from = kept({
      history: [big('in-journal')],
      journals: { ...(journals as NonNullable<typeof journals>), idsOf },
    });

    expect(await clonesOn(ORG, WRITTEN, from)).toMatchObject([
      { ids, idsUntold: true, action: 'forge_execute' },
    ]);
  });

  it('tells of a clone whose plan does not read', async () => {
    const plans = {
      list: async () => [],
      unreadPlans: async () => [{ file: '/kept/plans.json', timestamp: DURING.last }],
    };

    expect(await clonesOn(ORG, WRITTEN, kept({ plans }))).toMatchObject([
      { ids: [], idsUntold: true, notRead: '/kept/plans.json', to: Date.parse(DURING.last) },
    ]);
  });
});

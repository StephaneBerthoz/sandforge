import { describe, it, expect, vi } from 'vitest';

import type { StatusCategories } from '../../../core/common/platformRecords.js';
import {
  draftsLeftByAStop,
  statusesToGiveBackNote,
  stillDrafts,
  type StatusOwed,
} from './DraftStatuses.js';

const owedTo = (count: number, objectApiName = 'Order'): StatusOwed[] =>
  Array.from({ length: count }, (_, i) => ({
    objectApiName,
    id: `${objectApiName}-${String(i + 1)}`,
    status: 'Activated',
  }));

describe('draftsLeftByAStop', () => {
  it('counts every record left a draft and names three of them with the status owed', () => {
    const report = draftsLeftByAStop('Order', 12, owedTo(12));

    expect(report).toMatchObject({ failedCount: 12, attemptedCount: 12, leftDraft: true });
    expect(report.samples.map(({ recordSummary }) => recordSummary)).toEqual([
      'Order Order-1 Status=Activated',
      'Order Order-2 Status=Activated',
      'Order Order-3 Status=Activated',
    ]);
  });
});

describe('stillDrafts', () => {
  const known: StatusCategories = {
    draft: 'Draft',
    categoryOf: new Map([
      ['Draft', 'Draft'],
      ['Being written', 'Draft'],
      ['Activated', 'Activated'],
    ]),
  };
  const holding = (statuses: Record<string, string>) => ({
    targetOrgId: 'tgt',
    queryRecords: vi.fn(async () =>
      Object.entries(statuses).map(([Id, Status]) => ({ Id, Status })),
    ),
  });

  it('owes their status to the records any draft status still holds, and to no other', async () => {
    const org = holding({ 'Order-1': 'Draft', 'Order-2': 'Activated', 'Order-3': 'Being written' });

    // The fourth is no longer in the target.
    const { drafts, unread } = await stillDrafts(org, 'Order', owedTo(4), known);

    expect(drafts.map(({ id }) => id)).toEqual(['Order-1', 'Order-3']);
    expect(unread).toBeUndefined();
  });

  it('reports those the target would not tell of, and owes them nothing', async () => {
    const org = {
      targetOrgId: 'tgt',
      queryRecords: async () => {
        throw new Error('SERVER_UNAVAILABLE: later');
      },
    };

    const { drafts, unread } = await stillDrafts(org, 'Order', owedTo(5), known);

    expect(drafts).toEqual([]);
    expect(unread).toMatchObject({ failedCount: 5, attemptedCount: 5, leftDraft: true });
    expect(unread?.samples).toHaveLength(3);
    expect(unread?.samples[0]?.messages[0]).toContain('SERVER_UNAVAILABLE: later');
  });

  it('asks nothing when no status is owed', async () => {
    const org = holding({});
    expect(await stillDrafts(org, 'Order', [], known)).toEqual({ drafts: [] });
    expect(org.queryRecords).not.toHaveBeenCalled();
  });
});

describe('statusesToGiveBackNote', () => {
  it('counts the drafts without calling them failures', () => {
    expect(statusesToGiveBackNote('Order', 2)).toMatchObject({
      failedCount: 0,
      stage: 'scope',
      samples: [{ recordSummary: 'Order (2 left as drafts)' }],
    });
  });
});

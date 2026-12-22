import { describe, it, expect, vi } from 'vitest';

import type { StatusCategories } from '../../../core/common/platformRecords.js';
import {
  draftsAgain,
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

const known: StatusCategories = {
  draft: 'Draft',
  categoryOf: new Map([
    ['Draft', 'Draft'],
    ['Being written', 'Draft'],
    ['Activated', 'Activated'],
  ]),
};

describe('stillDrafts', () => {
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

describe('draftsAgain', () => {
  const run = async (
    update: Parameters<typeof draftsAgain>[0]['update'],
    statuses: Record<string, string>,
    ids = Object.keys(statuses),
  ) => {
    const owed: string[] = [];
    const released: string[] = [];
    const done = await draftsAgain({
      org: {
        targetOrgId: 'tgt',
        queryRecords: async () => Object.entries(statuses).map(([Id, Status]) => ({ Id, Status })),
      },
      update,
      objectApiName: 'Order',
      childApiName: 'OrderItem',
      ids,
      known,
      dryRun: false,
      owe: ({ id, status }) => owed.push(`${id} ${status}`),
      release: ({ id }) => released.push(id),
    });
    return { ...done, owed, released };
  };

  it('asks only those past Draft, and owes each its status before the call', async () => {
    const update = vi.fn(async (_org: string, _object: string, rows: Record<string, unknown>[]) =>
      rows.map((row) => ({ id: String(row['Id']), success: true, errors: [] })),
    );

    // The last status is one the target does not list: nothing says it is past Draft.
    const done = await run(update, { a: 'Activated', b: 'Being written', c: 'Unlisted' });

    expect(update).toHaveBeenCalledExactlyOnceWith('tgt', 'Order', [{ Id: 'a', Status: 'Draft' }]);
    expect(done).toEqual({ count: 1, owed: ['a Activated'], released: [] });
  });

  it('keeps owing the statuses of a call that threw, which may have been applied', async () => {
    const done = await run(
      async () => {
        throw new Error('ECONNRESET');
      },
      { a: 'Activated' },
    );

    expect(done).toEqual({ count: 0, owed: ['a Activated'], released: [] });
  });

  it('releases each the target refused, and says its reason and what to do', async () => {
    const done = await run(
      async (_org, _object, rows) =>
        rows.map(({ Id }) => ({ id: String(Id), success: Id === 'a', errors: ['LOCKED: no'] })),
      { a: 'Activated', b: 'Activated' },
    );

    expect(done).toMatchObject({ count: 1, released: ['b'] });
    expect(done.report?.samples).toEqual([
      {
        recordSummary: 'Order b Status=Activated',
        messages: ['LOCKED: no', expect.stringContaining('set it to Draft in the target, retry')],
      },
    ]);
  });
});

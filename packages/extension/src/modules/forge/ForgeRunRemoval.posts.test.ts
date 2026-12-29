import { describe, expect, it, vi } from 'vitest';
import type { ForgeRunObjectRecords } from '@sandforge/shared';
import { removeRunRecords, type RunRemovalOptions } from './ForgeRunRemoval.js';
import { MEMORY_ORG_USER, MemoryRemovalOrg } from '../../test/memoryRemovalOrg.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The tracked changes the platform posted on a run's records after the run,
 * as its removal meets them. Run for real: a sync made two accounts, a second
 * one wrote over them and was taken back, and the removal of the first kept
 * both, "records that stay depend on them", where its preview had said two to
 * delete. What held them was four posts of the platform's own, one a write.
 */

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const account = (n: number): string => fakeId('001', n);
const COLLEAGUE = fakeId('005', 2);

const minutesAgo = (minutes: number): string =>
  new Date(Date.now() - minutes * 60_000).toISOString();

const PLAN: ForgeRunObjectRecords[] = [{ objectApiName: 'Account', ids: [account(2), account(1)] }];
const OPTIONS: RunRemovalOptions = {
  runStartedAt: new Date(Date.now() - 11 * 60_000),
  runEndedAt: new Date(Date.now() - 9 * 60_000),
  runUserId: MEMORY_ORG_USER,
  includeChanged: false,
};

/** The run's two accounts, ten minutes old, with two tracked changes each, of a write after it and of its removal. */
function writtenOverSince(more: Record<string, unknown> = {}): MemoryRemovalOrg {
  const org = new MemoryRemovalOrg({
    Account: [{ childSObject: 'FeedItem', field: 'ParentId', cascadeDelete: true }],
  });
  for (const n of [1, 2]) {
    org.add('Account', { Id: account(n) }, minutesAgo(10));
    for (const [of, minutes] of [
      [0, 6],
      [1, 5],
    ]) {
      org.add(
        'FeedItem',
        {
          Id: fakeId('0D5', n * 10 + of),
          ParentId: account(n),
          Type: 'TrackedChange',
          CommentCount: 0,
          LikeCount: 0,
          CreatedById: MEMORY_ORG_USER,
          ...(n === 1 && of === 0 ? more : {}),
        },
        minutesAgo(minutes),
      );
    }
  }
  return org;
}

/** What a preview counts of the accounts, then what the removal does. */
async function previewedThenRemoved(
  org: MemoryRemovalOrg,
  options: Partial<RunRemovalOptions> = {},
) {
  const previewed = await removeRunRecords(org, PLAN, {
    ...OPTIONS,
    ...options,
    previewOnly: true,
    previewHeld: true,
  });
  const [preview] = previewed.preview?.objects ?? [];
  const { objects } = await removeRunRecords(org, PLAN, { ...OPTIONS, ...options });
  return { preview, removal: objects[0] };
}

describe('the tracked changes on a run’s records, posted after it', () => {
  it('go with the records when nobody answered them, as the preview counts', async () => {
    const org = writtenOverSince();

    const { preview, removal } = await previewedThenRemoved(org);

    expect(preview).toMatchObject({ toDelete: 2 });
    expect(preview.keptDependents ?? 0).toBe(0);
    expect(removal).toMatchObject({ deleted: 2, keptDependents: 0, heldBy: [] });
    expect(org.all('Account')).toEqual([]);
    expect(org.all('FeedItem')).toEqual([]);
  });

  it.each([
    ['commented', { CommentCount: 1 }],
    ['liked', { LikeCount: 1 }],
    ['one of a status changed, which may hold words', { Type: 'ChangeStatusPost' }],
    ['a post of someone', { Type: 'TextPost', CreatedById: COLLEAGUE }],
  ])(
    'keep the record under one %s, the preview saying so, until what was added since is asked for',
    async (_, more) => {
      const org = writtenOverSince(more);

      const { preview, removal } = await previewedThenRemoved(org);

      expect(preview).toMatchObject({ toDelete: 1, keptDependents: 1, heldBy: ['FeedItem'] });
      expect(removal).toMatchObject({ deleted: 1, keptDependents: 1, heldBy: ['FeedItem'] });
      expect(org.all('Account').map((row) => row.Id)).toEqual([account(1)]);

      const asked = await previewedThenRemoved(org, { includeChanged: true });

      expect(asked.preview).toMatchObject({ toDelete: 1 });
      expect(asked.removal).toMatchObject({ deleted: 1, keptDependents: 0 });
      expect(org.all('Account')).toEqual([]);
    },
  );

  it('keep it as before where the org does not say who answered them, asked once', async () => {
    const org = writtenOverSince();
    org.missingFields.set('FeedItem', new Set(['LikeCount']));
    const query = vi.spyOn(org, 'query');

    const { removal } = await previewedThenRemoved(org);

    expect(removal).toMatchObject({ deleted: 0, keptDependents: 2, heldBy: ['FeedItem'] });
    const reads = query.mock.calls
      .map(([soql]) => soql)
      .filter((soql) => /FROM FeedItem/.test(soql));
    // Once by the preview, once by the removal.
    expect(reads.filter((soql) => soql.includes('LikeCount'))).toHaveLength(2);
  });
});

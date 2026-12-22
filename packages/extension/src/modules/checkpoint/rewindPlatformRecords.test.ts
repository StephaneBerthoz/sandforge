import { describe, expect, it, vi } from 'vitest';

import { id } from '../../test/rewindTestOrg.js';
import { platformRecordsOf, type PlatformRecordsOrg } from './rewindPlatformRecords.js';
import { Recreated } from './snapshotIndex.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/*
 * The records the platform wrote among a batch a rewind makes again; the
 * whole path, on the memory org, is in rewindOrg.platformRecords.test.ts.
 */

const RELATION = 'AccountContactRelation';
const account = id('001', 1);
const contact = (n: number): string => id('003', n);
const written = (n: number): string => id('07k', n);

const batch = [
  { AccountId: account, ContactId: contact(1), Roles: 'Decision Maker' },
  { AccountId: account, ContactId: contact(2), Roles: 'Influencer' },
];

/** An org that answers every query with `records`. */
const answering = (records: Array<Record<string, unknown>>) => {
  const query = vi.fn(async () => ({ done: true, records }));
  return { query, queryMore: vi.fn() } as unknown as PlatformRecordsOrg & {
    query: typeof query;
  };
};

describe('platformRecordsOf', () => {
  const direct = [{ Id: written(1), AccountId: account, ContactId: contact(1) }];

  it('asks the org nothing of an object the platform writes no record of', async () => {
    const org = answering([]);
    const theirs = await platformRecordsOf(org, 'Case', [{ Subject: 'Help' }], Recreated.none);

    expect(org.query).not.toHaveBeenCalled();
    expect(theirs.others(['a'])).toEqual(['a']);
  });

  it('sets the platform’s relation apart from those an insert makes, each answer at its record’s place', async () => {
    const theirs = await platformRecordsOf(answering(direct), RELATION, batch, Recreated.none);

    expect(theirs.others(batch)).toEqual([batch[1]]);
    expect(theirs.among([{ success: true, id: written(2) }])).toEqual([
      { success: true, id: written(1) },
      { success: true, id: written(2) },
    ]);
    expect(theirs.holds(written(1))).toBe(true);
    expect(theirs.holds(written(2))).toBe(false);
  });

  it('gives values back to a relation whose contact the pass made, and leaves another to the pass that keeps its values first', async () => {
    const theirs = await platformRecordsOf(answering(direct), RELATION, batch, Recreated.none);

    expect(theirs.values(['Roles'], () => true)).toEqual([
      { Id: written(1), Roles: 'Decision Maker' },
    ]);
    expect(theirs.values(['Roles'], () => false)).toEqual([]);
    expect(theirs.values([], () => true)).toEqual([]);
  });

  it('leaves out a relation that already stands for a record of the checkpoint', async () => {
    const made = Recreated.of([{ from: id('07k', 9), to: written(1) }]);
    const theirs = await platformRecordsOf(answering(direct), RELATION, batch, made);

    expect(theirs.others(batch)).toEqual(batch);
  });

  it('has the whole batch inserted when the org would not say, with why', async () => {
    const org = answering([]);
    org.query.mockRejectedValue(new Error('No such column'));
    const theirs = await platformRecordsOf(org, RELATION, batch, Recreated.none);

    expect(theirs.others(batch)).toEqual(batch);
    expect(theirs.unread).toContain('No such column');
  });
});

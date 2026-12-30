import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { removeRunRecords, type RunRemovalOptions } from './ForgeRunRemoval.js';
import { shortWaits } from '../../test/droppingOrg.js';
import { DroppedDeletesOrg, type DroppedDelete } from '../../test/droppedDeletes.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A removal whose delete the network breaks while someone changes one of its
 * records: the delete went again as it was, and took the record with their
 * change.
 */

const COLLEAGUE = '005000000000002AAA';
const ACCOUNT = '001000000000001AAA';
const OTHER = '001000000000002AAA';
const CONTACTS = ['003000000000001AAA', '003000000000002AAA'];
const PLAN = [
  { objectApiName: 'Account', ids: [ACCOUNT, OTHER] },
  { objectApiName: 'Contact', ids: CONTACTS },
];

/** Two accounts, a contact under each, a run wrote ten minutes ago. */
function target(...drops: DroppedDelete[]): DroppedDeletesOrg {
  const org = new DroppedDeletesOrg({
    Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
  });
  const at = new Date(Date.now() - 10 * 60_000).toISOString();
  org.add('Account', { Id: ACCOUNT }, at);
  org.add('Account', { Id: OTHER }, at);
  org.add('Contact', { Id: CONTACTS[0], AccountId: ACCOUNT }, at);
  org.add('Contact', { Id: CONTACTS[1], AccountId: OTHER }, at);
  org.drops = drops;
  org.meanwhile = () => org.edit('Contact', CONTACTS[0], { Title: 'By hand' }, COLLEAGUE);
  return org;
}

const removed = (
  org: DroppedDeletesOrg,
  more: Partial<RunRemovalOptions> = {},
): ReturnType<typeof removeRunRecords> =>
  removeRunRecords(org, PLAN, {
    runStartedAt: new Date(Date.now() - 11 * 60_000),
    runEndedAt: new Date(Date.now() - 9 * 60_000),
    includeChanged: false,
    ...more,
  });

const leftIn = (org: DroppedDeletesOrg): string[] =>
  ['Account', 'Contact'].flatMap((name) => org.all(name).map(({ Id }) => Id));

describe('a removal whose delete the network breaks while someone changes a record', () => {
  beforeEach(() => vi.stubGlobal('setTimeout', shortWaits()));
  afterEach(() => vi.unstubAllGlobals());

  it.each<[string, DroppedDelete[]]>([
    ['for a moment', ['before']],
    // The connection gives up, and the removal's second try finds the change.
    ['until the second try', ['before', 'before', 'before', 'before']],
  ])('keeps it, with its account, and says so, the network gone %s', async (_, drops) => {
    const org = target(...drops);
    const told: unknown[] = [];
    const { objects } = await removed(org, {
      onKept: (objectApiName, id, { by }) => told.push([objectApiName, id, by]),
    });

    expect(leftIn(org)).toEqual([ACCOUNT, CONTACTS[0]]);
    expect(org.all('Contact')[0]['Title']).toBe('By hand');
    expect(objects).toMatchObject([
      { objectApiName: 'Contact', deleted: 1, keptChanged: 1, refused: 0 },
      { objectApiName: 'Account', deleted: 1, keptDependents: 1, heldBy: ['Contact'] },
    ]);
    expect(told).toEqual([['Contact', CONTACTS[0], COLLEAGUE]]);
  });

  it('takes it where what changed is included', async () => {
    const org = target('before');
    const { objects } = await removed(org, { includeChanged: true });

    expect(leftIn(org)).toEqual([]);
    expect(objects).toMatchObject([
      { objectApiName: 'Contact', deleted: 2, keptChanged: 0 },
      { objectApiName: 'Account', deleted: 2, keptChanged: 0 },
    ]);
  });

  it('counts deleted what the org deleted all the same, however late the second try', async () => {
    const org = target('after', 'before', 'before', 'before');
    org.meanwhile = undefined;
    const { objects, gone } = await removed(org);

    expect(leftIn(org)).toEqual([]);
    expect(objects).toMatchObject([
      { objectApiName: 'Contact', deleted: 2, alreadyGone: 0 },
      { objectApiName: 'Account', deleted: 2, alreadyGone: 0 },
    ]);
    expect(gone).toHaveLength(4);
  });
});

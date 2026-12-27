/**
 * The undo of a rewind whose records someone else changed while the rewind
 * was still writing: what a colleague did stays, counted; what the org's own
 * automation dated anew holds nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({ getJsforceConnection: vi.fn() }));
vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { MEMORY_ORG_USER } from '../../test/memoryRemovalOrg.js';
import {
  account,
  changedSince,
  clock,
  COLLEAGUE,
  contact,
  liveIds,
  previewed,
  removeTaken,
  resultOf,
  rewound,
  SINCE,
  T0,
  taken,
  undone,
  type RewindTestOrg,
  type Taken,
} from '../../test/rewindTestOrg.js';
import { readRewindJournal } from './rewindJournal.js';

const INTEGRATION = '005000000000066AAA';

/** Someone's change of a record a second after the rewind last wrote it: while it was still writing. */
function changedMeanwhile(
  org: RewindTestOrg,
  objectApiName: string,
  id: string,
  values: Record<string, unknown>,
  by: string,
): void {
  const row = org.all(objectApiName).find((held) => held.Id === id);
  if (!row) throw new Error(`The org holds no live ${objectApiName} ${id}`);
  const at = Date.parse(String(row.LastModifiedDate)) + 1_000;
  org.edit(objectApiName, id, values, by);
  org.touch(objectApiName, id, new Date(at).toISOString());
}

/** The rewind of `t` to its checkpoint, once previewed: its id. */
async function rewindOf(t: Taken): Promise<string> {
  const diff = await previewed(t);
  const { rewindId, status } = resultOf(await rewound(t, diff.previewId));
  if (rewindId === undefined) throw new Error('the rewind wrote nothing');
  expect(status).toBe('success');
  return rewindId;
}

describe('the undo of a rewind whose records someone changed while it wrote', () => {
  beforeEach(() => {
    clock.now = T0;
  });
  afterEach(removeTaken);

  /** Twenty-four accounts of the checkpoint, deleted since. */
  const MANY = Array.from({ length: 24 }, (_, n) => account(n + 1));
  async function manyBroughtBack(): Promise<{ t: Taken; rewindId: string }> {
    const t = await taken((org) => {
      // Brought in by the integration, as the accounts of many orgs are.
      const CreatedById = INTEGRATION;
      for (const Id of MANY) org.add('Account', { Id, CreatedById, Name: Id, Industry: 'Energy' });
    });
    clock.now = SINCE;
    for (const Id of MANY) t.org.trash('Account', Id, COLLEAGUE);
    return { t, rewindId: await rewindOf(t) };
  }
  const users = (org: RewindTestOrg): void => {
    for (const [Id, Name] of [
      [MEMORY_ORG_USER, 'Rewind'],
      [COLLEAGUE, 'Colleague'],
      [INTEGRATION, 'Integration'],
    ]) {
      if (!org.all('User').some((user) => user.Id === Id)) {
        org.add('User', { Id, UserType: 'Standard', Name });
      }
    }
  };

  it('keeps the account a colleague changed as it came back, twice, and sends the others back', async () => {
    const { t, rewindId } = await manyBroughtBack();
    users(t.org);
    changedMeanwhile(t.org, 'Account', MANY[0], { Industry: 'Retail' }, COLLEAGUE);

    const first = await undone(t, rewindId);

    expect(first.status).toBe('partial');
    expect(first.deleted).toEqual([
      expect.objectContaining({
        objectApiName: 'Account',
        deleted: 23,
        keptChanged: 1,
        keptChangedDuring: 1,
      }),
    ]);
    expect(liveIds(t.org, 'Account')).toEqual([MANY[0]]);

    // Alone among what is left, it is still theirs: counted by the first undo.
    const second = await undone(t, rewindId);
    expect(second.deleted).toEqual([
      expect.objectContaining({ deleted: 0, keptChanged: 1, keptChangedDuring: 1 }),
    ]);
    expect(t.org.all('Account')[0]).toMatchObject({ Id: MANY[0], Industry: 'Retail' });
  });

  it('keeps an account the rewind brought back for the contact that came with it, once a colleague changed that contact', async () => {
    const t = await taken();
    changedSince(t.org);
    const rewindId = await rewindOf(t);
    users(t.org);
    changedMeanwhile(t.org, 'Contact', contact(1), { LastName: 'Theirs' }, COLLEAGUE);

    const outcome = await undone(t, rewindId);

    expect(outcome.status).toBe('partial');
    expect(outcome.deleted).toContainEqual(
      expect.objectContaining({ objectApiName: 'Account', deleted: 0, keptDependents: 1 }),
    );
    expect(liveIds(t.org, 'Account')).toContain(account(2));
    expect(t.org.all('Contact').find((row) => row.Id === contact(1))?.LastName).toBe('Theirs');
  });

  it('sends back everything an integration dated anew, and names it', async () => {
    const { t, rewindId } = await manyBroughtBack();
    users(t.org);
    for (const id of MANY) changedMeanwhile(t.org, 'Account', id, { Synced: true }, INTEGRATION);

    const outcome = await undone(t, rewindId);

    expect(outcome.status).toBe('success');
    expect(outcome.deleted).toEqual([
      expect.objectContaining({
        deleted: 24,
        keptChanged: 0,
        redatedByAutomation: { count: 24, users: [INTEGRATION] },
      }),
    ]);
    expect(t.org.all('Account')).toEqual([]);
  });

  it('sends back at the next undo what an integration dated anew of one that left most of them', async () => {
    const { t, rewindId } = await manyBroughtBack();
    users(t.org);
    for (const id of MANY) changedMeanwhile(t.org, 'Account', id, { Synced: true }, INTEGRATION);
    for (const id of MANY.slice(0, 20)) t.org.refuse.set(id, 'ENTITY_IS_LOCKED: approval pending');

    const first = await undone(t, rewindId);
    expect(first.deleted).toEqual([expect.objectContaining({ deleted: 4, refused: 20 })]);
    // What the first counted is kept with when it ran, for the next.
    const { undo } = await readRewindJournal(t.folder, rewindId);
    expect(undo.removalSpans?.[0]?.counted?.parts).toEqual([rewindId]);

    // Left to itself, the last of them alone would read as somebody's.
    for (const id of MANY.slice(1, 20)) t.org.refuse.delete(id);
    await undone(t, rewindId);
    t.org.refuse.clear();
    const last = await undone(t, rewindId);

    expect(last.status).toBe('success');
    expect(t.org.all('Account')).toEqual([]);
  });
});

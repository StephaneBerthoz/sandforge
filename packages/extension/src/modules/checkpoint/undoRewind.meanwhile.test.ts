/**
 * The undo of a rewind whose records someone else changed while the rewind
 * was still writing: what a colleague did stays, counted; what the org's own
 * automation dated anew holds nothing.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({ getJsforceConnection: vi.fn() }));
vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { MEMORY_ORG_USER } from '../../test/memoryRemovalOrg.js';
import {
  account,
  asLookedAt,
  changedSince,
  CHILDREN,
  clock,
  COLLEAGUE,
  contact,
  liveIds,
  opportunity,
  previewed,
  removeTaken,
  resultOf,
  rewound,
  SINCE,
  T0,
  taken,
  undone,
  RewindTestOrg,
  type Taken,
} from '../../test/rewindTestOrg.js';
import { CLOCK_LEEWAY_MS } from '../forge/ForgeRunRemoval.js';
import { rewindDirOf } from './OrgCheckpointStore.js';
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

/** The users who changed the records, as the org names them. */
function users(org: RewindTestOrg): void {
  for (const [Id, Name] of [
    [MEMORY_ORG_USER, 'Rewind'],
    [COLLEAGUE, 'Colleague'],
    [INTEGRATION, 'Integration'],
  ]) {
    if (!org.all('User').some((user) => user.Id === Id)) {
      org.add('User', { Id, UserType: 'Standard', Name });
    }
  }
}

/** Twenty-four accounts the integration brought in long before the checkpoint. */
const MANY = Array.from({ length: 24 }, (_, n) => account(n + 1));
const manyAccounts = (org: RewindTestOrg): void => {
  for (const Id of MANY) {
    org.add('Account', { Id, CreatedById: INTEGRATION, Name: Id, Industry: 'Energy' });
  }
};

describe('the undo of a rewind whose records someone changed while it wrote', () => {
  beforeEach(() => {
    clock.now = T0;
  });
  afterEach(removeTaken);

  /** A rewind that brought back the accounts, deleted since the checkpoint. */
  async function manyBroughtBack(): Promise<{ t: Taken; rewindId: string }> {
    const t = await taken(manyAccounts);
    clock.now = SINCE;
    for (const Id of MANY) t.org.trash('Account', Id, COLLEAGUE);
    return { t, rewindId: await rewindOf(t) };
  }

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
    expect(first.keptAsChanged).toEqual([
      { objectApiName: 'Account', count: 1, records: [{ id: MANY[0], by: COLLEAGUE }] },
    ]);
    expect(first.userNames).toEqual({ [COLLEAGUE]: 'Grace Tester' });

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

  it('keeps the account and the contact a colleague changes right before its first delete, with the account of that contact', async () => {
    // Deleted since the checkpoint and brought back: a deal, whose delete goes
    // first, an account with its contacts, and one with nothing under it.
    const t = await taken();
    clock.now = SINCE;
    t.org.trash('Opportunity', opportunity(1), COLLEAGUE);
    for (const n of [2, 3]) t.org.trash('Account', account(n), COLLEAGUE);
    const rewindId = await rewindOf(t);
    users(t.org);
    asLookedAt(t.org, 'Opportunity', () => {
      t.org.edit('Account', account(3), { Industry: 'Theirs' }, COLLEAGUE);
      t.org.edit('Contact', contact(1), { LastName: 'Theirs' }, COLLEAGUE);
    });

    const outcome = await undone(t, rewindId);

    expect(outcome.status).toBe('partial');
    expect(liveIds(t.org, 'Opportunity')).toEqual([]);
    expect(liveIds(t.org, 'Account')).toEqual([1, 2, 3].map(account));
    expect(liveIds(t.org, 'Contact')).toContain(contact(1));
    expect(outcome.deleted).toContainEqual(
      expect.objectContaining({
        objectApiName: 'Account',
        deleted: 0,
        keptChanged: 1,
        keptDependents: 1,
      }),
    );
    expect(outcome.keptAsChanged).toContainEqual({
      objectApiName: 'Account',
      count: 1,
      records: [{ id: account(3), by: COLLEAGUE }],
    });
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

describe('the undo of a rewind that wrote over records someone changed while it wrote', () => {
  beforeEach(() => {
    clock.now = T0;
  });
  afterEach(removeTaken);

  /** A rewind that gave the accounts their industry back, changed since the checkpoint. */
  async function manyGivenBack(
    since: (org: RewindTestOrg) => void = () => undefined,
  ): Promise<{ t: Taken; rewindId: string }> {
    const t = await taken(manyAccounts);
    clock.now = SINCE;
    for (const Id of MANY) t.org.edit('Account', Id, { Industry: 'Since' }, COLLEAGUE);
    since(t.org);
    const rewindId = await rewindOf(t);
    users(t.org);
    return { t, rewindId };
  }
  const industry = (org: RewindTestOrg, id: string): unknown =>
    org.all('Account').find((row) => row.Id === id)?.Industry;

  it('leaves the account a colleague changed as they made it, twice, and gives the others back', async () => {
    const { t, rewindId } = await manyGivenBack();
    changedMeanwhile(t.org, 'Account', MANY[0], { Industry: 'Theirs' }, COLLEAGUE);

    const first = await undone(t, rewindId);

    expect(first.status).toBe('partial');
    expect(first.restored).toEqual([
      expect.objectContaining({
        objectApiName: 'Account',
        planned: 24,
        restored: 23,
        keptChanged: 1,
        keptChangedDuring: 1,
      }),
    ]);
    expect(industry(t.org, MANY[0])).toBe('Theirs');
    expect(industry(t.org, MANY[1])).toBe('Since');
    expect(first.keptAsChanged).toEqual([
      { objectApiName: 'Account', count: 1, records: [{ id: MANY[0], by: COLLEAGUE }] },
    ]);

    // Alone among what is left, it is still theirs: counted by the first undo.
    const second = await undone(t, rewindId);
    expect(second.restored).toEqual([
      expect.objectContaining({ planned: 1, restored: 0, keptChanged: 1, keptChangedDuring: 1 }),
    ]);
    expect(industry(t.org, MANY[0])).toBe('Theirs');
  });

  it('leaves the account a colleague changes as its update is on its way, twice, and gives the others of the call back', async () => {
    const { t, rewindId } = await manyGivenBack();
    const update = t.org.update.bind(t.org);
    let theirs = false;
    t.org.update = async (...call) => {
      if (!theirs) {
        theirs = true;
        clock.now += 1_000;
        t.org.edit('Account', MANY[0], { Industry: 'Theirs' }, COLLEAGUE);
      }
      return update(...call);
    };

    const first = await undone(t, rewindId);

    expect(theirs).toBe(true);
    expect(first.status).toBe('partial');
    expect(first.restored).toEqual([
      expect.objectContaining({ planned: 24, restored: 23, keptChanged: 1 }),
    ]);
    expect(industry(t.org, MANY[0])).toBe('Theirs');
    expect(industry(t.org, MANY[1])).toBe('Since');

    const second = await undone(t, rewindId);
    expect(second.restored).toEqual([
      expect.objectContaining({ planned: 1, restored: 0, keptChanged: 1 }),
    ]);
    expect(industry(t.org, MANY[0])).toBe('Theirs');
  });

  it('gives back everything an integration dated anew, and names it', async () => {
    const { t, rewindId } = await manyGivenBack();
    for (const id of MANY) changedMeanwhile(t.org, 'Account', id, { Synced: true }, INTEGRATION);

    const outcome = await undone(t, rewindId);

    expect(outcome.status).toBe('success');
    expect(outcome.restored).toEqual([
      expect.objectContaining({
        restored: 24,
        keptChanged: 0,
        redatedByAutomation: { count: 24, users: [INTEGRATION] },
      }),
    ]);
    expect(outcome.userNames).toEqual({ [INTEGRATION]: 'Integration' });
    expect(MANY.map((id) => industry(t.org, id))).toEqual(MANY.map(() => 'Since'));
  });

  it('gives back at the next undo what an integration dated anew of one that left most of them', async () => {
    const { t, rewindId } = await manyGivenBack();
    for (const id of MANY) changedMeanwhile(t.org, 'Account', id, { Synced: true }, INTEGRATION);
    for (const id of MANY.slice(2)) {
      t.org.refuseUpdate.set(id, { statusCode: 'ENTITY_IS_LOCKED', message: 'approval pending' });
    }
    expect((await undone(t, rewindId)).restored).toEqual([
      expect.objectContaining({ restored: 2, refused: 22 }),
    ]);

    // What the first counted is kept, though it sent nothing to the bin.
    const { undo } = await readRewindJournal(t.folder, rewindId);
    expect(undo.removalSpans?.[0]?.counted).toMatchObject({
      parts: [rewindId],
      lastModified: [{ objectApiName: 'Account', records: 24 }],
    });

    // Left to themselves, the last of them would read as somebody's.
    t.org.refuseUpdate.clear();
    for (const id of MANY.slice(0, 2)) t.org.trash('Account', id, COLLEAGUE);
    const last = await undone(t, rewindId);
    expect(last.status).toBe('success');
    expect(last.restored).toEqual([expect.objectContaining({ restored: 22, keptChanged: 0 })]);
  });

  it('takes for the rewind’s own what the user it wrote as changed within ten seconds of its last write, as the undo says before it asks, and leaves what they changed later', async () => {
    const { t, rewindId } = await manyGivenBack();
    const { lastWriteAt, orgAheadMs = Number.NaN } = await readRewindJournal(t.folder, rewindId);
    // On the org's clock, which dates the records.
    const lastWrite = Date.parse(String(lastWriteAt)) + orgAheadMs;
    const within = lastWrite + CLOCK_LEEWAY_MS - 1_000;
    const later = lastWrite + CLOCK_LEEWAY_MS + 1_000;
    for (const [at, id] of [within, later].map((when, n) => [when, MANY[n]] as const)) {
      t.org.edit('Account', id, { Industry: 'Worked on' }, MEMORY_ORG_USER);
      t.org.touch('Account', id, new Date(at).toISOString());
    }

    const outcome = await undone(t, rewindId);

    expect(CLOCK_LEEWAY_MS).toBe(10_000);
    expect(industry(t.org, MANY[0])).toBe('Since');
    expect(industry(t.org, MANY[1])).toBe('Worked on');
    expect(outcome.restored).toEqual([
      expect.objectContaining({ planned: 24, restored: 23, keptChanged: 1 }),
    ]);
  });

  it('counts for the next undo what it wrote over with what it brought back', async () => {
    const { t, rewindId } = await manyGivenBack((org) => {
      org.trash('Account', MANY[23], COLLEAGUE);
    });
    changedMeanwhile(t.org, 'Account', MANY[23], { Industry: 'Theirs' }, COLLEAGUE);

    const outcome = await undone(t, rewindId);

    expect(outcome.deleted).toEqual([expect.objectContaining({ deleted: 0, keptChanged: 1 })]);
    const { undo } = await readRewindJournal(t.folder, rewindId);
    expect(undo.removalSpans?.[0]?.counted).toEqual({
      parts: [rewindId],
      lastModified: [
        { objectApiName: 'Account', records: 1, by: [expect.objectContaining({ records: 1 })] },
        {
          objectApiName: 'Account',
          records: 23,
          by: [expect.objectContaining({ userId: MEMORY_ORG_USER, records: 23 })],
        },
      ],
    });
  });

  it('knows the colleague’s contact though its own undelete dates it anew as the undo’s user', async () => {
    const boss = contact(9);
    const org = new RewindTestOrg({
      children: { ...CHILDREN, Contact: [{ childSObject: 'Contact', field: 'ReportsToId' }] },
    });
    const t = await taken(undefined, org);
    clock.now = SINCE;
    org.add('Contact', { Id: boss, LastName: 'Boss', LastModifiedById: COLLEAGUE });
    // The rewind deletes the boss and gives the contact its name back; the
    // lookup, which the checkpoint does not compare, comes back with the boss.
    org.edit('Contact', contact(1), { LastName: 'Since', ReportsToId: boss }, COLLEAGUE);
    const rewindId = await rewindOf(t);
    users(org);
    changedMeanwhile(org, 'Contact', contact(1), { LastName: 'Theirs' }, COLLEAGUE);
    const theirs = (): unknown => org.all('Contact').find((row) => row.Id === contact(1));

    const first = await undone(t, rewindId);

    expect(first.undeleted).toEqual([expect.objectContaining({ undeleted: 1 })]);
    expect(theirs()).toMatchObject({ LastModifiedById: MEMORY_ORG_USER, ReportsToId: boss });
    expect(first.restored).toEqual([expect.objectContaining({ keptChangedDuring: 1 })]);
    // Named as the undo found it, before its own undelete dated it.
    expect(first.keptAsChanged).toEqual([
      { objectApiName: 'Contact', count: 1, records: [{ id: contact(1), by: COLLEAGUE }] },
    ]);
    expect(first.userNames).toEqual({ [COLLEAGUE]: 'Grace Tester' });

    // Nor does the next one take that date for an undo's own doing alone, nor
    // for who changed the record: it names the colleague still.
    const second = await undone(t, rewindId);
    expect(theirs()).toMatchObject({ LastName: 'Theirs', LastModifiedById: MEMORY_ORG_USER });
    expect(second.keptAsChanged).toEqual(first.keptAsChanged);
    expect(second.userNames).toEqual({ [COLLEAGUE]: 'Grace Tester' });

    // Until someone changes it again, the user the undo wrote as included.
    clock.now += 60_000;
    org.edit('Contact', contact(1), { LastName: 'Ours' }, MEMORY_ORG_USER);
    const third = await undone(t, rewindId);
    expect(third.keptAsChanged).toEqual([
      { objectApiName: 'Contact', count: 1, records: [{ id: contact(1), by: MEMORY_ORG_USER }] },
    ]);
  });

  it('says nobody of a record its own undelete dated anew once the journal no longer says who changed it', async () => {
    const boss = contact(9);
    const org = new RewindTestOrg({
      children: { ...CHILDREN, Contact: [{ childSObject: 'Contact', field: 'ReportsToId' }] },
    });
    const t = await taken(undefined, org);
    clock.now = SINCE;
    org.add('Contact', { Id: boss, LastName: 'Boss', LastModifiedById: COLLEAGUE });
    org.edit('Contact', contact(1), { LastName: 'Since', ReportsToId: boss }, COLLEAGUE);
    const rewindId = await rewindOf(t);
    users(org);
    changedMeanwhile(org, 'Contact', contact(1), { LastName: 'Theirs' }, COLLEAGUE);
    await undone(t, rewindId);

    // As an undo of an earlier version left its line.
    const file = join(rewindDirOf(t.folder, rewindId), 'journal.ndjson');
    const lines = readFileSync(file, 'utf8').split('\n');
    const bare = lines.map((text) => {
      if (text === '') return text;
      const line = JSON.parse(text) as Record<string, unknown>;
      delete line.keptAs;
      return JSON.stringify(line);
    });
    writeFileSync(file, bare.join('\n'));

    const second = await undone(t, rewindId);

    expect(second.keptAsChanged).toEqual([
      { objectApiName: 'Contact', count: 1, records: [{ id: contact(1) }] },
    ]);
    expect(second.userNames).toBeUndefined();
  });

  it('names who changed each of the fifty it names, whatever the order the org answers its reads in', async () => {
    const boss = contact(900);
    const theirs = Array.from({ length: 120 }, (_, n) => contact(n + 1));
    /** An org that answers the reads of contacts by their Ids last one first. */
    class BackwardsOrg extends RewindTestOrg {
      backwards = false;
      override async query(...asked: Parameters<RewindTestOrg['query']>) {
        const page = await super.query(...asked);
        if (this.backwards && /FROM Contact WHERE Id IN/.test(asked[0])) page.records.reverse();
        return page;
      }
    }
    const org = new BackwardsOrg({
      children: { ...CHILDREN, Contact: [{ childSObject: 'Contact', field: 'ReportsToId' }] },
    });
    const t = await taken((built) => {
      for (const Id of theirs) built.add('Contact', { Id, LastName: Id });
    }, org);
    clock.now = SINCE;
    org.add('Contact', { Id: boss, LastName: 'Boss', LastModifiedById: COLLEAGUE });
    for (const Id of theirs) {
      org.edit('Contact', Id, { LastName: 'Since', ReportsToId: boss }, COLLEAGUE);
    }
    const rewindId = await rewindOf(t);
    users(org);
    clock.now += 60_000;
    for (const Id of theirs) org.edit('Contact', Id, { LastName: 'Theirs' }, COLLEAGUE);
    org.backwards = true;

    const outcome = await undone(t, rewindId);

    expect(outcome.undeleted).toEqual([expect.objectContaining({ undeleted: 1 })]);
    const [kept] = outcome.keptAsChanged ?? [];
    expect(kept).toMatchObject({ objectApiName: 'Contact', count: 120 });
    expect(kept.records).toHaveLength(50);
    expect(new Set(kept.records.map(({ by }) => by))).toEqual(new Set([COLLEAGUE]));
  });
});

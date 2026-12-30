import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({ getJsforceConnection: vi.fn() }));
vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  CHANGED_SINCE_SENT,
  MAY_BE_WRITTEN_THEN_CHANGED,
} from '../../core/common/changedSinceSent.js';
import { changedAsItWrote } from '../../core/engine/changedAsItWrote.js';
import { inItsOwnRun } from '../../core/engine/runStop.js';
import {
  changedOn,
  connectionTo,
  DroppingOrg,
  LATER,
  RUN_USER,
  shortWaits,
} from '../../test/droppingOrg.js';
import { MEMORY_ORG_USER } from '../../test/memoryRemovalOrg.js';
import {
  account,
  clock,
  COLLEAGUE,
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
import { GivenBack, givenBackOfRewind } from './givenBack.js';
import { readRewindJournal } from './rewindJournal.js';

/*
 * A call of a rewind the network broke waits for the connection to come back,
 * and someone signed in as the user the rewind writes as changes one of its
 * records meanwhile. The connection leaves that record, refuses its row and
 * tells the rewind; the org names the rewind's own user on the change.
 */

const IDS = Array.from({ length: 6 }, (_, n) => account(n + 1));
const [THEIRS, ...OTHERS] = IDS;

/** Accounts long before the checkpoint. */
const accounts = (org: RewindTestOrg): void => {
  for (const Id of IDS) org.add('Account', { Id, Name: Id, Industry: 'Energy' });
};

beforeEach(() => {
  clock.now = T0;
});
afterEach(() => {
  vi.unstubAllGlobals();
  removeTaken();
});

const industries = (org: RewindTestOrg): Record<string, unknown> =>
  Object.fromEntries(org.all('Account').map((row) => [String(row.Id), row.Industry]));
const all = (ids: readonly string[], value: unknown): Record<string, unknown> =>
  Object.fromEntries(ids.map((id) => [id, value]));

/** What the connection answers of a record someone changed while its call waited. */
const refused = (statusCode: string): unknown => ({
  id: THEIRS,
  success: false,
  errors: [{ statusCode, message: 'This record was changed in the org', fields: [] }],
});

/** The rewind's user gives {@link THEIRS} `industry` while a call waits, and the connection says so. */
function theyWrite(org: RewindTestOrg, industry: string | null): void {
  clock.now += 2_000;
  org.edit('Account', THEIRS, { Industry: industry }, MEMORY_ORG_USER);
  changedAsItWrote('Account', [THEIRS]);
}

/** Has the answer to the first update of `org` lost, and {@link theyWrite} before it goes again. */
function updateCut(org: RewindTestOrg, industry: string | null): void {
  const update = org.update.bind(org);
  org.update = async (objectApiName, records, condition) => {
    org.update = update;
    const answers = (await update(objectApiName, records, condition)) as unknown[];
    theyWrite(org, industry);
    return records.map(({ Id }, at) =>
      Id === THEIRS ? refused(MAY_BE_WRITTEN_THEN_CHANGED) : answers[at],
    );
  };
}

/**
 * Sends the first update of `org` over a connection of the product, which has
 * its answer lost, and the rewind's user names {@link THEIRS} before it goes
 * again: a field no call of the rewind carries by then.
 */
function updateCutOnTheWay(org: RewindTestOrg): void {
  const update = org.update.bind(org);
  org.update = async (objectApiName, records, condition) => {
    org.update = update;
    vi.stubGlobal('setTimeout', shortWaits());
    const there = new DroppingOrg(...records.map(({ Id }) => ({ Id })));
    there.drops = ['after'];
    there.meanwhile = (held) => {
      held.set(THEIRS, { ...held.get(THEIRS), Name: 'By hand', ...changedOn(LATER, RUN_USER) });
      clock.now += 2_000;
      org.edit('Account', THEIRS, { Name: 'By hand' }, MEMORY_ORG_USER);
    };
    const { conn, close } = await connectionTo(there);
    try {
      await update(objectApiName, records, condition);
      return await conn.sobject(objectApiName).update(records as Array<{ Id: string }>);
    } finally {
      close();
    }
  };
}

/** Has the first delete of `org` never leave, and {@link theyWrite} before it goes again. */
function deleteCut(org: RewindTestOrg, industry: string): void {
  const destroy = org.destroy.bind(org);
  org.destroy = async (objectApiName, ids) => {
    org.destroy = destroy;
    theyWrite(org, industry);
    const left = ids.filter((id) => id !== THEIRS);
    const answers = (await destroy(objectApiName, left)) as unknown[];
    return ids.map((id) =>
      id === THEIRS ? refused(CHANGED_SINCE_SENT) : answers[left.indexOf(id)],
    );
  };
}

/** The rewind of `t`, previewed first, run as a message of the panel runs it. */
async function rewind(t: Taken): Promise<ReturnType<typeof resultOf> & { rewindId: string }> {
  const { previewId } = await previewed(t);
  const result = resultOf(await inItsOwnRun(async () => rewound(t, previewId)));
  if (result.rewindId === undefined) throw new Error('the rewind wrote nothing');
  return { ...result, rewindId: result.rewindId };
}

const AS_IT_RAN = {
  objectApiName: 'Account',
  reason: 'changedDuringRewind',
  count: 1,
  ids: [THEIRS],
  by: MEMORY_ORG_USER,
  byName: 'Ada Admin',
};

describe('a rewind whose own user changes a record while a call of it waits for the connection', () => {
  /** Their industry changed since the checkpoint, given back by an update the network breaks. */
  async function givenBack(
    industry: string | null = null,
  ): Promise<{ t: Taken; result: Awaited<ReturnType<typeof rewind>> }> {
    const t = await taken(accounts);
    clock.now = SINCE;
    for (const Id of IDS) t.org.edit('Account', Id, { Industry: 'Since' }, COLLEAGUE);
    updateCut(t.org, industry);
    return { t, result: await rewind(t) };
  }

  it('leaves what they emptied, its second pass included, and says it changed as it ran', async () => {
    const { t, result } = await givenBack();

    expect(industries(t.org)).toEqual({ ...all(OTHERS, 'Energy'), [THEIRS]: null });
    expect(result.status).toBe('unstable');
    expect(result.residual).toEqual([AS_IT_RAN]);
  });

  it.each([
    ['emptied', null],
    ['typed again as the checkpoint holds it', 'Energy'],
  ])(
    'tells the removal of the run that made its records that what they %s is theirs',
    async (_, industry) => {
      const { t, result } = await givenBack(industry);

      const list = await GivenBack.read(givenBackOfRewind(t.folder, result.rewindId));

      expect(list?.size).toBe(OTHERS.length);
      expect(list?.spans).toMatchObject([{ userId: MEMORY_ORG_USER, changedAsItWrote: [THEIRS] }]);
    },
  );

  it('is undone but for that record, twice, which the undo counts and names', async () => {
    const { t, result } = await givenBack();

    expect((await readRewindJournal(t.folder, result.rewindId)).changedAsItWrote).toEqual([THEIRS]);
    for (const [planned, restored] of [
      [6, 5],
      [1, 0],
    ]) {
      const undo = await undone(t, result.rewindId);
      expect(undo.restored).toEqual([
        expect.objectContaining({ objectApiName: 'Account', planned, restored, keptChanged: 1 }),
      ]);
      expect(undo.keptAsChanged).toEqual([
        { objectApiName: 'Account', count: 1, records: [{ id: THEIRS, by: MEMORY_ORG_USER }] },
      ]);
      expect(industries(t.org)).toEqual({ ...all(OTHERS, 'Since'), [THEIRS]: null });
    }
  });

  it('leaves a name they typed on a record whose update the org had taken, its second pass and its undo too', async () => {
    const t = await taken(accounts);
    clock.now = SINCE;
    for (const Id of IDS) t.org.edit('Account', Id, { Industry: 'Since' }, COLLEAGUE);
    updateCutOnTheWay(t.org);
    const theirs = (): unknown => t.org.all('Account').find(({ Id }) => Id === THEIRS);

    const result = await rewind(t);

    expect(industries(t.org)).toEqual(all(IDS, 'Energy'));
    expect(theirs()).toMatchObject({ Name: 'By hand' });
    expect(result.status).toBe('unstable');
    expect(result.residual).toEqual([AS_IT_RAN]);

    const undo = await undone(t, result.rewindId);

    expect(undo.restored).toEqual([
      expect.objectContaining({ objectApiName: 'Account', restored: 5, keptChanged: 1 }),
    ]);
    expect(theirs()).toMatchObject({ Name: 'By hand', Industry: 'Energy' });
  });

  it('leaves an account made since the checkpoint that they worked on as its delete waited', async () => {
    const before = account(50);
    const t = await taken((org) => void org.add('Account', { Id: before, Name: 'Before' }));
    clock.now = SINCE;
    accounts(t.org);
    deleteCut(t.org, 'Theirs');

    const result = await rewind(t);

    expect(liveIds(t.org, 'Account')).toEqual([THEIRS, before]);
    expect(industries(t.org)[THEIRS]).toBe('Theirs');
    expect(result.residual).toEqual([AS_IT_RAN]);
  });

  it('is undone but for the account it brought back and they changed, which stays out of the bin', async () => {
    const t = await taken(accounts);
    clock.now = SINCE;
    for (const Id of IDS) {
      t.org.edit('Account', Id, { Industry: 'Since' }, COLLEAGUE);
      t.org.trash('Account', Id, COLLEAGUE);
    }
    updateCut(t.org, 'Theirs');
    const { rewindId } = await rewind(t);

    const undo = await undone(t, rewindId);

    expect(undo.deleted).toEqual([
      expect.objectContaining({ objectApiName: 'Account', deleted: 5, keptChanged: 1 }),
    ]);
    expect(industries(t.org)).toEqual({ [THEIRS]: 'Theirs' });
  });
});

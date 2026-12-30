import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import {
  asLookedAt,
  CHILDREN,
  COLLEAGUE,
  RewindTestOrg,
  SINCE,
  T0,
  account,
  clock,
  contact,
  id,
  liveIds,
  opportunity,
  previewed,
  removeTaken,
  request,
  resultOf,
  rewound,
  taken,
  type Taken,
} from '../../test/rewindTestOrg.js';
import { readRewindLedger, rewindLedgerBeside } from './rewindLedger.js';
import { undoCheckpoint } from './undoCheckpoint.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * What someone else does to a record between the rewind's read of it and its
 * write of it: the values of up to 2,000 records are read together, then
 * written 200 at a time, so the last ones wait for every write before them.
 */

beforeEach(() => {
  clock.now = T0;
});

afterEach(() => {
  removeTaken();
  vi.mocked(getJsforceConnection).mockReset();
});

const COUNT = 450;

/** Accounts long before the checkpoint, more than two updates of 200 hold. */
function manyAccounts(org: RewindTestOrg): void {
  for (let n = 1; n <= COUNT; n++) {
    org.add('Account', { Id: account(n), Name: `Account ${n}`, Industry: 'Energy' });
  }
}

/** Every account renamed since, by the user who rewinds: the preview names no one else. */
function renamed(org: RewindTestOrg): void {
  clock.now = SINCE;
  for (let n = 1; n <= COUNT; n++) org.edit('Account', account(n), { Name: `Renamed ${n}` });
}

/** Runs `then` once, as `org` is asked for the `nth` update, before it makes it. */
function asUpdate(org: RewindTestOrg, nth: number, then: () => void): void {
  const update = org.update.bind(org);
  let asked = 0;
  org.update = async (objectApiName, records, condition) => {
    if (++asked === nth) {
      clock.now += 1_000;
      then();
    }
    return update(objectApiName, records, condition);
  };
}

/** Runs `then` once, as `org` has answered the first read of the values of its accounts by their Ids. */
function onceRead(org: RewindTestOrg, then: () => void): void {
  const query = org.query.bind(org);
  let done = false;
  org.query = async (soql, options) => {
    const answer = await query(soql, options);
    if (
      !done &&
      /^SELECT Id, LastModifiedDate, LastModifiedById, .*Name.* FROM Account WHERE Id IN/.test(soql)
    ) {
      done = true;
      clock.now += 1_000;
      then();
    }
    return answer;
  };
}

const industryOf = (t: Taken, n: number): unknown =>
  t.org.all('Account').find((row) => row.Id === account(n))?.Industry;

/** Whether the line the histories mark their runs by says the rewind left records that differ. */
const ledgerSaysLeft = async (t: Taken): Promise<unknown> => {
  const { records } = await readRewindLedger(rewindLedgerBeside(t.folder));
  return records.map((line) => line.kind === 'rewind' && line.stillDiffers);
};

describe('a rewind, while someone else works in the org', () => {
  it('leaves as they made it a record someone changes while the rewind writes the 200 before it, and names them, whom the preview had not read', async () => {
    const t = await taken(manyAccounts);
    renamed(t.org);
    const diff = await previewed(t);
    expect(diff.userNames).not.toHaveProperty(COLLEAGUE);
    asUpdate(t.org, 1, () => {
      t.org.edit('Account', account(COUNT), { Industry: 'Mining' }, COLLEAGUE);
      t.org.edit('Account', account(COUNT - 1), { Name: 'Theirs' }, COLLEAGUE);
    });

    const result = resultOf(await rewound(t, diff.previewId));

    expect(industryOf(t, COUNT)).toBe('Mining');
    expect(t.org.all('Account').find((row) => row.Id === account(COUNT - 1))?.Name).toBe('Theirs');
    expect(result.status).toBe('unstable');
    expect(result.residual).toEqual([
      {
        objectApiName: 'Account',
        reason: 'changedDuringRewind',
        by: COLLEAGUE,
        byName: 'Grace Tester',
        count: 2,
        ids: [account(COUNT - 1), account(COUNT)],
      },
    ]);
    // The others are back at the checkpoint, and no undo sets out to take
    // back what was not written.
    expect(t.org.all('Account').filter((row) => /^Renamed/.test(String(row.Name)))).toHaveLength(1);
    expect(result.restored).toEqual([
      expect.objectContaining({ planned: COUNT, restored: COUNT - 2, keptChanged: 2 }),
    ]);
    expect(await ledgerSaysLeft(t)).toEqual([true]);
  });

  it('leaves one changed between the read of its values and the write right after it', async () => {
    const t = await taken();
    clock.now = SINCE;
    t.org.edit('Account', account(1), { Name: 'Renamed' });
    const diff = await previewed(t);
    onceRead(t.org, () => {
      t.org.edit('Account', account(1), { Industry: 'Mining' }, COLLEAGUE);
    });

    const result = resultOf(await rewound(t, diff.previewId));

    expect(industryOf(t, 1)).toBe('Mining');
    expect(result.status).toBe('unstable');
    expect(result.residual).toEqual([
      expect.objectContaining({ reason: 'changedDuringRewind', by: COLLEAGUE, count: 1 }),
    ]);
  });

  it('writes nothing it could not read again, and says why', async () => {
    const t = await taken();
    clock.now = SINCE;
    t.org.edit('Account', account(1), { Name: 'Renamed' });
    const diff = await previewed(t);
    const query = t.org.query.bind(t.org);
    t.org.query = async (soql, options) => {
      if (/^SELECT Id, LastModifiedDate, LastModifiedById FROM Account WHERE Id IN/.test(soql)) {
        throw new Error('SERVER_UNAVAILABLE: try again');
      }
      return query(soql, options);
    };

    const result = resultOf(await rewound(t, diff.previewId));

    expect(t.org.updates).toEqual([]);
    expect(result.status).toBe('failure');
    expect(result.residual).toEqual([
      expect.objectContaining({
        reason: 'refused',
        count: 1,
        message: expect.stringMatching(
          /^Whether someone changed these 1 Account record\(s\) since they were read could not be read \(SERVER_UNAVAILABLE: try again\)/,
        ) as string,
      }),
    ]);
  });
});

describe('a rewind, while someone changes what it deletes', () => {
  /*
   * Made since the checkpoint: a deal of an account of before, which goes
   * first; an account with a contact, one with nothing under it, and two with
   * a deal each. The delete of a deal dates its account anew, as the user who
   * rewinds.
   */
  const [WITH_CONTACT, BARE, WITH_DEAL, OTHER_DEAL] = [11, 12, 13, 14].map(account);
  const OF_BEFORE = [1, 2, 3].map(account);

  async function madeSince(): Promise<{ t: Taken; previewId: string }> {
    const t = await taken();
    t.org.datesAbove.set('Opportunity', ['AccountId']);
    clock.now = SINCE;
    for (const Id of [WITH_CONTACT, BARE, WITH_DEAL, OTHER_DEAL]) {
      t.org.add('Account', { Id, Name: Id });
    }
    t.org.add('Contact', { Id: contact(11), LastName: 'New', AccountId: WITH_CONTACT });
    [OF_BEFORE[1], WITH_DEAL, OTHER_DEAL].forEach((AccountId, n) =>
      t.org.add('Opportunity', { Id: opportunity(11 + n), Name: 'New', AccountId }),
    );
    return { t, previewId: (await previewed(t)).previewId };
  }

  it('leaves the records a colleague changed right before its first delete, the one that delete dated anew among them, with what they hang from', async () => {
    const { t, previewId } = await madeSince();
    asLookedAt(t.org, 'Opportunity', () => {
      t.org.edit('Account', BARE, { Industry: 'Theirs' }, COLLEAGUE);
      t.org.edit('Account', WITH_DEAL, { Industry: 'Theirs' }, COLLEAGUE);
      t.org.edit('Contact', contact(11), { LastName: 'Theirs' }, COLLEAGUE);
    });

    const result = resultOf(await rewound(t, previewId));

    expect(liveIds(t.org, 'Opportunity')).toEqual([opportunity(1)]);
    expect(liveIds(t.org, 'Contact')).toContain(contact(11));
    expect(liveIds(t.org, 'Account')).toEqual([...OF_BEFORE, WITH_CONTACT, BARE, WITH_DEAL]);
    expect(result.deleted).toContainEqual(
      expect.objectContaining({
        objectApiName: 'Account',
        deleted: 1,
        keptChanged: 2,
        keptDependents: 1,
        heldBy: ['Contact'],
      }),
    );
    // The command exits 4 for it, not the 3 of what is partial.
    expect(result.status).toBe('unstable');
    expect(result.residual).toContainEqual(
      expect.objectContaining({
        objectApiName: 'Account',
        reason: 'changedDuringRewind',
        by: COLLEAGUE,
        ids: [BARE, WITH_DEAL],
      }),
    );
  });

  it('takes them all where nobody changed them, whatever its own deletes dated anew', async () => {
    const { t, previewId } = await madeSince();

    const result = resultOf(await rewound(t, previewId));

    expect(result.status).toBe('success');
    expect(liveIds(t.org, 'Account')).toEqual(OF_BEFORE);
  });
});

/** An org that keeps the field history of its accounts, as their describe lists it. */
const withHistory = (): RewindTestOrg =>
  new RewindTestOrg({
    children: {
      ...CHILDREN,
      Account: [
        ...CHILDREN.Account,
        { childSObject: 'AccountHistory', field: 'AccountId', cascadeDelete: true },
      ],
    },
  });

/** The line the org adds to an account's history as `by` changes `Field` now. */
function historyLine(org: RewindTestOrg, n: number, Field: string, by: string): void {
  org.add('AccountHistory', {
    Id: id('017', org.all('AccountHistory').length + 1),
    AccountId: account(n),
    Field,
    CreatedById: by,
    // To the second, as the org dates it.
    CreatedDate: new Date(Math.floor(clock.now / 1_000) * 1_000).toISOString(),
  });
}

describe('a rewind, when someone changes a record as its update is on its way', () => {
  it('leaves it as they made it, refused by the org, and names it', async () => {
    const t = await taken(undefined, withHistory());
    clock.now = SINCE;
    t.org.edit('Account', account(1), { Name: 'Renamed', Industry: 'Retail' });
    t.org.edit('Account', account(2), { Name: 'Renamed too' });
    const diff = await previewed(t);
    asUpdate(t.org, 1, () => {
      t.org.edit('Account', account(1), { Industry: 'Mining' }, COLLEAGUE);
      historyLine(t.org, 1, 'Industry', COLLEAGUE);
    });

    const result = resultOf(await rewound(t, diff.previewId));

    expect(t.org.all('Account').find((row) => row.Id === account(1))).toMatchObject({
      Name: 'Renamed',
      Industry: 'Mining',
    });
    // The other record of the call is written.
    expect(t.org.all('Account').find((row) => row.Id === account(2))?.Name).toBe('Account two');
    expect(result.status).toBe('unstable');
    expect(result.residual).toEqual([
      expect.objectContaining({
        reason: 'changedDuringRewind',
        by: COLLEAGUE,
        count: 1,
        ids: [account(1)],
      }),
    ]);
    expect(result.restored).toEqual([
      expect.objectContaining({ planned: 2, restored: 1, refused: 0, keptChanged: 1 }),
    ]);
    // Nothing was written over.
    expect(result.writtenOver).toBeUndefined();
  });
});

describe('a rewind, once it wrote over what someone changed in the moment before', () => {
  /** An org that does not hold an update to the date it carries. */
  const withoutCondition = (): RewindTestOrg => {
    const org = withHistory();
    org.takesConditions = false;
    return org;
  };

  /** An account renamed since, the colleague's industry set as the rewind's update goes. */
  async function overwritten(field = 'Industry'): Promise<{
    t: Taken;
    result: ReturnType<typeof resultOf>;
  }> {
    const t = await taken(undefined, withoutCondition());
    clock.now = SINCE;
    t.org.edit('Account', account(1), { Name: 'Renamed', Industry: 'Retail' });
    historyLine(t.org, 1, 'Name', COLLEAGUE);
    const diff = await previewed(t);
    asUpdate(t.org, 1, () => {
      t.org.edit('Account', account(1), { Industry: 'Mining' }, COLLEAGUE);
      historyLine(t.org, 1, field, COLLEAGUE);
      historyLine(t.org, 2, field, COLLEAGUE);
    });
    return { t, result: resultOf(await rewound(t, diff.previewId)) };
  }

  it('names who changed the record, told by its field history, and is not a success', async () => {
    const { t, result } = await overwritten();

    // Written over: the change is gone.
    expect(industryOf(t, 1)).toBe('Energy');
    expect(result.residual).toEqual([]);
    expect(result.status).toBe('unstable');
    expect(result.writtenOver).toEqual([
      {
        objectApiName: 'Account',
        by: COLLEAGUE,
        byName: 'Grace Tester',
        count: 1,
        ids: [account(1)],
      },
    ]);
    // Nothing differs: no history sends anyone to look for what is left.
    expect(await ledgerSaysLeft(t)).toEqual([false]);
  });

  it('says, stopped before it read that history, that a change it wrote over would not be named, and so does the rewind that takes it up', async () => {
    const t = await taken(undefined, withoutCondition());
    clock.now = SINCE;
    t.org.edit('Account', account(1), { Name: 'Renamed', Industry: 'Retail' });
    const diff = await previewed(t);
    const controller = new AbortController();
    asUpdate(t.org, 1, () => {
      t.org.edit('Account', account(1), { Industry: 'Mining' }, COLLEAGUE);
      historyLine(t.org, 1, 'Industry', COLLEAGUE);
      controller.abort();
    });

    const stopped = await rewound(t, diff.previewId, { deps: { signal: controller.signal } });

    expect(resultOf(stopped)).toMatchObject({ status: 'cancelled', historyUnread: ['Account'] });
    expect(resultOf(stopped).writtenOver).toBeUndefined();
    expect(stopped.rewound && stopped.notes).toEqual([
      expect.stringMatching(
        /^The rewind was stopped before it read the field history of the Account records .* would not be named\./,
      ),
    ]);

    clock.now += 60_000;
    const again = await rewound(t, (await previewed(t)).previewId);

    expect(industryOf(t, 1)).toBe('Energy');
    expect(resultOf(again)).toMatchObject({ status: 'success', historyUnread: ['Account'] });
    expect(again.rewound && again.notes).toEqual([
      expect.stringMatching(/^This rewind takes up one stopped part way, .* would not be named\./),
    ]);
  });

  it('names no one for a field it does not give back', async () => {
    const { result } = await overwritten('Rating');

    expect(result.writtenOver).toBeUndefined();
    expect(result.status).toBe('success');
  });
});

describe('the undo of a rewind, while someone else works in the org', () => {
  it('leaves as they made it a record someone changes while it writes the 200 before it', async () => {
    const t = await taken(manyAccounts);
    renamed(t.org);
    const diff = await previewed(t);
    const { rewindId, status } = resultOf(await rewound(t, diff.previewId));
    expect(status).toBe('success');
    const read = await t.store.read(t.checkpoint.checkpointId);
    if (!read?.checkpoint) throw new Error('the checkpoint is gone');
    clock.now += 60_000;
    asUpdate(t.org, 1, () => {
      t.org.edit('Account', account(COUNT), { Industry: 'Mining' }, COLLEAGUE);
    });

    const outcome = await undoCheckpoint(
      { org: t.org, undelete: (ids) => t.org.undelete(ids), store: t.store },
      { ...request(t), checkpoint: read.checkpoint, rewindId, acceptAutomation: false },
    );

    if (!outcome.undone) throw new Error(outcome.refusal.message);
    expect(t.org.all('Account').find((row) => row.Id === account(COUNT))).toMatchObject({
      Name: `Account ${COUNT}`,
      Industry: 'Mining',
    });
    expect(outcome.result.restored).toEqual([
      expect.objectContaining({ planned: COUNT, restored: COUNT - 1, keptChanged: 1 }),
    ]);
    expect(outcome.result.status).toBe('partial');
  });
});

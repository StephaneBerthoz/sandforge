import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import {
  COLLEAGUE,
  SINCE,
  T0,
  account,
  clock,
  contact,
  opportunity,
  previewed,
  removeTaken,
  resultOf,
  rewound,
  taken,
  undone,
  automationOf,
  CHILDREN,
  FIELDS,
  RewindTestOrg,
  writable,
  type Taken,
} from '../../test/rewindTestOrg.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A record brought back or deleted dates its parent anew, and signs it as the
 * user who rewinds, its values as they were: what a colleague had just typed
 * in that parent then reads as the rewind's own.
 */

beforeEach(() => {
  clock.now = T0;
});

afterEach(() => {
  removeTaken();
  vi.mocked(getJsforceConnection).mockReset();
});

const heldBy = (t: Taken, n: number): Record<string, unknown> => {
  const row = t.org.all('Account').find((one) => one.Id === account(n));
  if (!row) throw new Error(`no account ${n}`);
  return row;
};

/** Four accounts long before the checkpoint, an opportunity under the first and the second. */
function accountsWithOpportunities(org: RewindTestOrg): void {
  for (let n = 1; n <= 4; n++) {
    org.add('Account', { Id: account(n), Name: `Account ${n}`, Industry: 'Energy' });
  }
  org.datesAbove.set('Opportunity', ['AccountId']);
  for (const n of [1, 2]) {
    org.add('Opportunity', { Id: opportunity(n), Name: `Deal ${n}`, AccountId: account(n) });
  }
}

/** What a rewind that ran says: its result, and its notes. */
type Ran = ReturnType<typeof resultOf> & { notes: readonly string[] };

const ranOf = (outcome: Awaited<ReturnType<typeof rewound>>): Ran => ({
  ...resultOf(outcome),
  notes: outcome.rewound ? outcome.notes : [],
});

/** The rewind of `t`, `then` once as `method` is called for the `nth` time, before the org does it. */
async function rewoundWhile(
  t: Taken,
  previewId: string,
  method: 'undelete' | 'destroy',
  nth: number,
  then: () => void,
  request: Parameters<typeof rewound>[2] = {},
): Promise<Ran> {
  let asked = 0;
  const passing = (): void => {
    if (++asked !== nth) return;
    clock.now += 1_000;
    then();
    clock.now += 1_000;
  };
  if (method === 'destroy') {
    const destroy = t.org.destroy.bind(t.org);
    t.org.destroy = async (...sent) => {
      passing();
      return destroy(...sent);
    };
  }
  return ranOf(
    await rewound(t, previewId, {
      ...request,
      deps: {
        ...request.deps,
        undelete: async (ids) => {
          if (method === 'undelete') passing();
          return t.org.undelete(ids);
        },
      },
    }),
  );
}

/** A trigger that runs as a deal comes back, and may write to its account. */
const TRIGGER_ON_DEALS = {
  objectApiName: 'Opportunity',
  flows: [],
  triggers: [{ name: 'DealTrigger', events: ['afterUndelete' as const] }],
};

/** `then` before each request that reads what others changed, and `after` once it is answered. */
function beforeItReadsWhatOthersChanged(
  t: Taken,
  then: () => void,
  after: () => void = () => undefined,
): void {
  const passing = async <A>(asked: unknown, send: () => Promise<A>): Promise<A> => {
    if (!/NOT(%20|\+| )IN/.test(JSON.stringify(asked))) return send();
    then();
    try {
      return await send();
    } finally {
      after();
    }
  };
  // A rewind reads the org in composites, an undo a statement a call.
  const request = t.org.request.bind(t.org);
  t.org.request = (asked) => passing(asked, () => request(asked));
  const query = t.org.query.bind(t.org);
  t.org.query = (soql, options) => passing(soql, () => query(soql, options));
}

describe('a rewind that signs anew a record a colleague changes as it goes', () => {
  it('leaves an account as they typed it, though the opportunities it brings back sign it, and names them', async () => {
    const t = await taken(accountsWithOpportunities);
    clock.now = SINCE;
    for (const n of [1, 2, 3]) t.org.edit('Account', account(n), { Name: `Renamed ${n}` });
    t.org.trash('Opportunity', opportunity(1));
    t.org.trash('Opportunity', opportunity(2));
    t.org.trash('Account', account(4));
    const { previewId } = await previewed(t);

    // The account comes back first, the opportunities in the call after it.
    const result = await rewoundWhile(t, previewId, 'undelete', 1, () => {
      for (const n of [1, 2, 3]) {
        t.org.edit('Account', account(n), { Industry: 'Mining' }, COLLEAGUE);
      }
    });

    for (const n of [1, 2, 3]) {
      expect(heldBy(t, n)).toMatchObject({ Name: `Renamed ${n}`, Industry: 'Mining' });
    }
    // Signed by the rewind since, the first two all the same.
    expect(heldBy(t, 1).LastModifiedById).not.toBe(COLLEAGUE);
    expect(result.status).toBe('unstable');
    expect(result.residual).toEqual([
      {
        objectApiName: 'Account',
        reason: 'changedDuringRewind',
        by: COLLEAGUE,
        byName: 'Grace Tester',
        count: 3,
        ids: [account(1), account(2), account(3)],
      },
    ]);
    expect(result.restored).toEqual([
      expect.objectContaining({
        objectApiName: 'Account',
        planned: 3,
        restored: 0,
        keptChanged: 3,
      }),
    ]);
  });

  it('leaves one nobody had changed since the checkpoint, which its second pass would have taken for its own', async () => {
    const t = await taken(accountsWithOpportunities);
    clock.now = SINCE;
    t.org.trash('Opportunity', opportunity(1));
    t.org.trash('Account', account(4));
    const { previewId } = await previewed(t);

    const result = await rewoundWhile(t, previewId, 'undelete', 1, () => {
      t.org.edit('Account', account(1), { Industry: 'Mining' }, COLLEAGUE);
    });

    expect(heldBy(t, 1).Industry).toBe('Mining');
    expect(result.status).toBe('unstable');
    expect(result.residual).toEqual([
      expect.objectContaining({
        reason: 'changedDuringRewind',
        by: COLLEAGUE,
        count: 1,
        ids: [account(1)],
      }),
    ]);
  });

  it('leaves one changed before the opportunities made since go, which signs it', async () => {
    const t = await taken(accountsWithOpportunities);
    clock.now = SINCE;
    t.org.add('Opportunity', { Id: opportunity(8), Name: 'Made since', AccountId: account(1) });
    t.org.add('Contact', { Id: contact(8), LastName: 'Made since', AccountId: account(2) });
    const { previewId } = await previewed(t);

    // The contacts go in the call before the opportunities, or after it: the edit is under the first.
    const result = await rewoundWhile(t, previewId, 'destroy', 1, () => {
      t.org.edit('Account', account(1), { Industry: 'Mining' }, COLLEAGUE);
    });

    expect(heldBy(t, 1).Industry).toBe('Mining');
    expect(t.org.all('Opportunity').map((row) => row.Id)).not.toContain(opportunity(8));
    expect(result.residual).toEqual([
      expect.objectContaining({ reason: 'changedDuringRewind', by: COLLEAGUE, count: 1 }),
    ]);
  });

  it('gives back an account the opportunities it brings back sign, when nobody changed it', async () => {
    const t = await taken(accountsWithOpportunities);
    clock.now = SINCE;
    t.org.edit('Account', account(1), { Name: 'Renamed' }, COLLEAGUE);
    t.org.trash('Opportunity', opportunity(1), COLLEAGUE);
    t.org.trash('Account', account(4), COLLEAGUE);
    const { previewId } = await previewed(t);

    const result = resultOf(await rewound(t, previewId));

    expect(heldBy(t, 1).Name).toBe('Account 1');
    expect(result.status).toBe('success');
    expect(result.residual).toEqual([]);
  });

  /** The rewind of an account renamed and of its deal deleted since, `edits` as that deal comes back. */
  async function changedAsItsDealComesBack(
    automation: ReturnType<typeof automationOf>,
  ): Promise<{ t: Taken; result: Ran }> {
    const t = await taken(accountsWithOpportunities);
    clock.now = SINCE;
    t.org.edit('Account', account(1), { Name: 'Renamed' });
    t.org.trash('Opportunity', opportunity(1));
    const { previewId } = await previewed(t);
    // Its one undelete: what others changed was read already, and the org signs the account next.
    const result = await rewoundWhile(
      t,
      previewId,
      'undelete',
      1,
      () => t.org.edit('Account', account(1), { Industry: 'Mining' }, COLLEAGUE),
      { deps: { readAutomation: automation }, request: { acceptAutomation: true } },
    );
    return { t, result };
  }

  it('leaves an account as someone typed it in the moment the org signed it, told by its values, where nothing of the org runs as it writes', async () => {
    const { t, result } = await changedAsItsDealComesBack(automationOf());

    expect(heldBy(t, 1)).toMatchObject({ Name: 'Renamed', Industry: 'Mining' });
    expect(result.status).toBe('unstable');
    // Signed by the rewind: no date and no user of the org tells of them.
    expect(result.residual).toEqual([
      {
        objectApiName: 'Account',
        reason: 'changedDuringRewind',
        count: 1,
        ids: [account(1)],
      },
    ]);
  });

  it('gives it back, and says that it may have been someone’s, where a trigger of the org may have changed it', async () => {
    const { t, result } = await changedAsItsDealComesBack(
      automationOf({ objects: [TRIGGER_ON_DEALS], objectsRead: ['Opportunity'] }),
    );

    expect(heldBy(t, 1)).toMatchObject({ Name: 'Account 1', Industry: 'Energy' });
    expect(result.notes).toEqual([
      expect.stringMatching(
        /^1 Account record\(s\) no longer held what the rewind had read in them .*undoing the rewind gives them back/,
      ),
    ]);
  });

  describe('stamped anew under the date of a change hours old, a roll-up recalculated say', () => {
    const LOCKED = { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: 'Name is locked' };

    /** Its rewind, of an account a colleague renamed three hours before the preview, which the org locked. */
    async function renamedHoursBefore(): Promise<{ t: Taken; previewId: string }> {
      const t = await taken(accountsWithOpportunities);
      clock.now = SINCE;
      t.org.edit('Account', account(3), { Name: 'Renamed' }, COLLEAGUE);
      t.org.trash('Opportunity', opportunity(1));
      clock.now += 3 * 3_600_000;
      const { previewId } = await previewed(t);
      t.org.refuseUpdate.set(account(3), LOCKED);
      beforeItReadsWhatOthersChanged(t, () => {
        heldBy(t, 3).SystemModstamp = new Date(clock.now).toISOString();
      });
      return { t, previewId };
    }

    it('says why the org refused the account its values, and not that someone changed it as the rewind ran', async () => {
      const { t, previewId } = await renamedHoursBefore();

      const result = ranOf(await rewound(t, previewId));

      expect(result.residual).toEqual([
        {
          objectApiName: 'Account',
          reason: 'refused',
          count: 1,
          ids: [account(3)],
          message: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Name is locked',
        },
      ]);
      expect(result.status).toBe('partial');
    });

    it('gives it its values in the second pass, when the org takes them by then', async () => {
      const { t, previewId } = await renamedHoursBefore();
      const update = t.org.update.bind(t.org);
      t.org.update = async (...sent) => {
        const answer = await update(...sent);
        t.org.refuseUpdate.delete(account(3));
        return answer;
      };

      const result = ranOf(await rewound(t, previewId));

      expect(heldBy(t, 3).Name).toBe('Account 3');
      expect(result.residual).toEqual([]);
      expect(result.status).toBe('success');
    });
  });

  it('leaves the accounts, with why, when the org will not say what others changed in them, to the rewind it asks for', async () => {
    const t = await taken(accountsWithOpportunities);
    clock.now = SINCE;
    t.org.edit('Account', account(1), { Name: 'Renamed' });
    t.org.trash('Opportunity', opportunity(1));
    const { previewId } = await previewed(t);
    let answers = false;
    beforeItReadsWhatOthersChanged(
      t,
      () => {
        if (answers) return;
        t.org.refuseRead.set('Account', { errorCode: 'QUERY_TIMEOUT', message: 'too long' });
      },
      () => t.org.refuseRead.delete('Account'),
    );

    const result = ranOf(await rewound(t, previewId));

    expect(heldBy(t, 1).Name).toBe('Renamed');
    expect(result.residual).toEqual([
      expect.objectContaining({ objectApiName: 'Account', count: 1, ids: [account(1)] }),
    ]);
    expect(result.notes).toContainEqual(
      expect.stringMatching(
        /^What others changed in Account as the rewind wrote could not be read .*Rewind again to undo it\.$/,
      ),
    );

    answers = true;
    clock.now += 60_000;
    const again = ranOf(await rewound(t, (await previewed(t)).previewId));

    expect(heldBy(t, 1).Name).toBe('Account 1');
    expect(again.status).toBe('success');
  });
});

describe('the undo of a rewind that signs anew a record a colleague changes as it goes', () => {
  it('leaves the account as they typed it, though a contact it brings back signs it by a second lookup, and counts it', async () => {
    // A contact made since names the account by a lookup a roll-up of the org reads.
    const org = new RewindTestOrg({
      fields: {
        ...FIELDS,
        Contact: [
          ...FIELDS.Contact,
          writable('Partner__c', 'reference', { referenceTo: ['Account'] }),
        ],
      },
      children: {
        ...CHILDREN,
        Account: [...CHILDREN.Account, { childSObject: 'Contact', field: 'Partner__c' }],
      },
    });
    org.datesAbove.set('Contact', ['Partner__c']);
    const t = await taken(accountsWithOpportunities, org);
    clock.now = SINCE;
    for (const n of [1, 2]) t.org.edit('Account', account(n), { Name: `Renamed ${n}` });
    t.org.add('Contact', { Id: contact(8), LastName: 'Made since', Partner__c: account(1) });
    const { previewId } = await previewed(t);
    const { rewindId } = resultOf(await rewound(t, previewId));
    expect(t.org.all('Contact')).toEqual([]);
    expect(heldBy(t, 1).Name).toBe('Account 1');
    clock.now += 60_000;
    let edited = false;
    beforeItReadsWhatOthersChanged(t, () => {
      if (edited) return;
      edited = true;
      clock.now += 1_000;
      t.org.edit('Account', account(1), { Industry: 'Mining' }, COLLEAGUE);
      clock.now += 1_000;
    });

    const outcome = await undone(t, String(rewindId));

    expect(edited).toBe(true);
    expect(t.org.all('Contact')).toHaveLength(1);
    expect(heldBy(t, 1)).toMatchObject({ Name: 'Account 1', Industry: 'Mining' });
    expect(heldBy(t, 1).LastModifiedById).not.toBe(COLLEAGUE);
    expect(heldBy(t, 2).Name).toBe('Renamed 2');
    expect(outcome.status).toBe('partial');
    expect(outcome.restored).toEqual([
      expect.objectContaining({
        objectApiName: 'Account',
        planned: 2,
        restored: 1,
        keptChanged: 1,
      }),
    ]);
  });
});

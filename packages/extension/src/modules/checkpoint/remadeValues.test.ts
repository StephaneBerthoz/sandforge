import { describe, expect, it, vi } from 'vitest';

import { monotonicNow } from '../../core/common/monotonic.js';
import { OrgClock } from '../../core/common/orgClock.js';
import { MEMORY_ORG_USER } from '../../test/memoryRemovalOrg.js';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg.js';
import { id } from '../../test/rewindTestOrg.js';
import { giveOwedValues } from './remadeValues.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/** What the org's clock says first. */
const ORG_BEGAN = Date.parse('2026-11-05T09:00:00.000Z');
const COLLEAGUE = id('005', 77);
const RELATION = 'AccountContactRelation';
const order = (n: number): string => id('801', n);
const account = (n: number): string => id('001', n);
const relation = (n: number): string => id('07k', n);

/** An org whose clock goes on with the time that passes, `then` made in it as its nth update goes. */
function orgWith(
  add: (org: MemoryRestoreOrg) => void,
  then: (org: MemoryRestoreOrg) => void = () => undefined,
): { org: MemoryRestoreOrg; clock: OrgClock } {
  const began = monotonicNow();
  const org = new MemoryRestoreOrg({}, { now: () => ORG_BEGAN + (monotonicNow() - began) });
  add(org);
  const update = org.update.bind(org);
  let asked = false;
  org.update = async (...call) => {
    if (!asked) {
      asked = true;
      then(org);
    }
    return update(...call);
  };
  return { org, clock: new OrgClock(org) };
}

const BY_REWIND = { CreatedById: MEMORY_ORG_USER, LastModifiedById: MEMORY_ORG_USER };

const drafts = (org: MemoryRestoreOrg): void => {
  for (const n of [1, 2]) org.add('Order', { Id: order(n), Status: 'Draft', ...BY_REWIND });
};
const owedStatus = [1, 2].map((n) => ({
  id: order(n),
  values: { Status: 'Activated' },
  left: { Status: 'Draft' },
}));

describe('giveOwedValues', () => {
  it('gives each record what it is owed, 200 an update', async () => {
    const { org, clock } = orgWith((at) => {
      for (let n = 1; n <= 201; n++) at.add('Order', { Id: order(n), Status: 'Draft' });
    });
    const owed = Array.from({ length: 201 }, (_, n) => ({
      id: order(n + 1),
      values: { Status: 'Activated' },
      left: { Status: 'Draft' },
    }));

    const said = await giveOwedValues(org, 'Order', 'status', owed, clock);

    expect(said).toEqual(owed.map(() => undefined));
    expect(org.updates.map(({ records }) => records.length)).toEqual([200, 1]);
    expect(new Set(org.all('Order').map((row) => row.Status))).toEqual(new Set(['Activated']));
  });

  it('leaves a status someone gave an order between the read of it and its write, and says so', async () => {
    const { org, clock } = orgWith(drafts, (at) =>
      at.edit('Order', order(2), { Status: 'Superseded' }, COLLEAGUE),
    );

    const said = await giveOwedValues(org, 'Order', 'status', owedStatus, clock);

    expect(org.all('Order').map((row) => row.Status)).toEqual(['Activated', 'Superseded']);
    expect(said).toEqual([
      undefined,
      expect.stringMatching(/^Made again as a draft, then given another status/),
    ]);
  });

  it('gives its status to an order someone changed otherwise meanwhile, and keeps their change', async () => {
    const { org, clock } = orgWith(drafts, (at) =>
      at.edit('Order', order(2), { Description: 'Theirs' }, COLLEAGUE),
    );

    const said = await giveOwedValues(org, 'Order', 'status', owedStatus, clock);

    expect(said).toEqual([undefined, undefined]);
    expect(org.all('Order')[1]).toMatchObject({ Status: 'Activated', Description: 'Theirs' });
  });

  it('says nothing of a record someone gave the very value it was owed, nor writes it', async () => {
    const { org, clock } = orgWith((at) => {
      drafts(at);
      at.edit('Order', order(1), { Status: 'Activated' }, COLLEAGUE);
    });

    const said = await giveOwedValues(org, 'Order', 'status', owedStatus, clock);

    expect(said).toEqual([undefined, undefined]);
    expect(org.updates.map(({ records }) => records.map((record) => record.Id))).toEqual([
      [order(2)],
    ]);
  });

  it('leaves a lookup someone filled in with another record', async () => {
    const { org, clock } = orgWith(
      (at) => {
        for (const n of [1, 2, 3]) at.add('Account', { Id: account(n), ParentId: null });
      },
      (at) => at.edit('Account', account(1), { ParentId: account(3) }, COLLEAGUE),
    );

    const said = await giveOwedValues(
      org,
      'Account',
      'lookup',
      [{ id: account(1), values: { ParentId: account(2) }, left: { ParentId: null } }],
      clock,
    );

    expect(org.all('Account')[0].ParentId).toBe(account(3));
    expect(said).toEqual([
      expect.stringMatching(/^Made again, then a lookup to a record made after it filled in/),
    ]);
  });

  it('leaves a record the platform wrote that someone changed since, told by who changed it last', async () => {
    const { org, clock } = orgWith(
      (at) => {
        for (const n of [1, 2]) at.add(RELATION, { Id: relation(n), Roles: null, ...BY_REWIND });
      },
      (at) => at.edit(RELATION, relation(2), { Roles: 'Theirs' }, COLLEAGUE),
    );

    const said = await giveOwedValues(
      org,
      RELATION,
      'platform',
      [1, 2].map((n) => ({ id: relation(n), values: { Roles: 'Decision Maker' } })),
      clock,
    );

    expect(org.all(RELATION).map((row) => row.Roles)).toEqual(['Decision Maker', 'Theirs']);
    expect(said).toEqual([
      undefined,
      expect.stringMatching(/^Written by the platform with the record it hangs from/),
    ]);
  });

  it('leaves one the rewind’s own user changed as its update waited for the connection to come back', async () => {
    const { org, clock } = orgWith((at) => {
      for (const n of [1, 2]) at.add(RELATION, { Id: relation(n), Roles: null, ...BY_REWIND });
    });
    const update = org.update.bind(org);
    vi.spyOn(org, 'update').mockImplementationOnce(async (object, [first, second], condition) => {
      const [answer] = (await update(object, [first], condition)) as unknown[];
      org.edit(RELATION, String(second.Id), { Roles: 'Theirs' }, MEMORY_ORG_USER);
      const errors = [{ statusCode: 'CHANGED_SINCE_SENT', message: 'changed', fields: [] }];
      return [answer, { id: second.Id, success: false, errors }];
    });

    const said = await giveOwedValues(
      org,
      RELATION,
      'platform',
      [1, 2].map((n) => ({ id: relation(n), values: { Roles: 'Decision Maker' } })),
      clock,
    );

    expect(org.all(RELATION).map((row) => row.Roles)).toEqual(['Decision Maker', 'Theirs']);
    expect(said).toEqual([undefined, expect.stringMatching(/then changed by someone before/)]);
  });

  it('leaves empty a lookup someone may have emptied, the answer to its update lost, and says nothing of one that holds it', async () => {
    const { org, clock } = orgWith((at) => {
      for (const n of [1, 2, 3, 4]) {
        at.add('Account', { Id: account(n), ParentId: null, ...BY_REWIND });
      }
    });
    const update = org.update.bind(org);
    vi.spyOn(org, 'update').mockImplementationOnce(async (...call) => {
      const answers = (await update(...call)) as unknown[];
      // Its answer lost, a colleague changes two of the three before it can go again.
      org.edit('Account', account(1), { ParentId: null }, COLLEAGUE);
      org.edit('Account', account(2), { Phone: 'Theirs' }, COLLEAGUE);
      const errors = [{ statusCode: 'MAY_BE_WRITTEN_THEN_CHANGED', message: 'lost', fields: [] }];
      return answers.map((answer, at) => (at < 2 ? { success: false, errors } : answer));
    });

    const said = await giveOwedValues(
      org,
      'Account',
      'lookup',
      [1, 2, 3].map((n) => ({
        id: account(n),
        values: { ParentId: account(4) },
        left: { ParentId: null },
      })),
      clock,
    );

    expect(org.all('Account').map((row) => row.ParentId)).toEqual([
      null,
      account(4),
      account(4),
      null,
    ]);
    expect(said).toEqual([
      expect.stringMatching(
        /^Made again, but the answer to the update .* was lost, .* the lookup was left so\. Fill it in/,
      ),
      undefined,
      undefined,
    ]);
  });

  it('says the org’s words for one it refuses, and why when the records could not be read', async () => {
    const { org, clock } = orgWith(drafts);
    org.refuseUpdate.set(order(1), { statusCode: 'FAILED_ACTIVATION', message: 'Not now.' });

    expect(await giveOwedValues(org, 'Order', 'status', owedStatus, clock)).toEqual([
      'Made again as a draft, but its status was refused: FAILED_ACTIVATION: Not now.',
      undefined,
    ]);

    const unread = orgWith(drafts);
    unread.org.query = async () => Promise.reject(new Error('the read timed out'));
    expect(await giveOwedValues(unread.org, 'Order', 'status', owedStatus, unread.clock)).toEqual([
      'Made again as a draft, but its status was refused: not written, its values not read: the read timed out',
      'Made again as a draft, but its status was refused: not written, its values not read: the read timed out',
    ]);
    expect(unread.org.updates).toEqual([]);
  });

  it('throws what an update that never answered threw', async () => {
    const { org, clock } = orgWith(drafts, () => {
      throw new Error('socket hang up');
    });

    await expect(giveOwedValues(org, 'Order', 'status', owedStatus, clock)).rejects.toThrow(
      'socket hang up',
    );
  });

  it('asks nothing for no record', async () => {
    const { org, clock } = orgWith(drafts);
    const query = vi.spyOn(org, 'query');

    expect(await giveOwedValues(org, 'Order', 'status', [], clock)).toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });
});

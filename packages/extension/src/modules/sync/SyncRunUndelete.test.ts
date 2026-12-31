import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { undeleteLeftOver, undeleteRunDeletions } from './SyncRunUndelete';
import { KEPT_IN_BIN_WORDS, NOT_UNDELETABLE_WORDS } from '../../core/removal/recycleBin';
import { connectionTo, DroppingOrg, shortWaits } from '../../test/droppingOrg';
import { MemoryRemovalOrg } from '../../test/memoryRemovalOrg';
import type { CallGoing } from './callsOut';
import type { NotedCall } from './sessionCallsOut';
import { OthersMeanwhile } from '../forge/changedMeanwhile';
import { RULE_WORDS, RULE_WORDS_SAID } from '../../test/refusalSaid';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const C1 = fakeId('003', 1);
const C2 = fakeId('003', 2);
const C3 = fakeId('003', 3);
const C4 = fakeId('003', 4);

/** The target once a delta run deleted four contacts the source had deleted. */
function target(): MemoryRemovalOrg {
  const org = new MemoryRemovalOrg();
  for (const id of [C1, C2, C3, C4]) {
    org.add('Contact', { Id: id, LastName: `Held ${id.slice(-6, -3)}` });
    org.trash('Contact', id);
  }
  return org;
}

describe('undeleteRunDeletions', () => {
  it('sends each undelete through what notes the calls of a removal', async () => {
    const org = target();
    const calls: CallGoing[] = [];
    const noted: NotedCall = (call, send) => {
      calls.push(call);
      return send();
    };

    const outcome = await undeleteRunDeletions({
      org: Object.assign(org, { noted }),
      plan: [{ objectApiName: 'Contact', ids: [C1, C2] }],
      undelete: (ids) => org.undelete(ids),
    });

    // Named, for the removal after it to say whether the org ran the call.
    const sent = [C1, C2].map((id) => ({ id, fields: [], digest: '' }));
    expect(calls).toEqual([{ doing: 'undelete', objectApiName: 'Contact', rows: 2, sent }]);
    expect(outcome.objects[0].undeleted).toBe(2);
  });

  it('notes an undelete once what others change is read, right before it goes: a run killed at that read leaves no call to wait for', async () => {
    const org = target();
    const order: string[] = [];
    const noted: NotedCall = (_call, send) => {
      order.push('noted');
      return send();
    };

    await undeleteRunDeletions({
      org: Object.assign(org, { noted }),
      plan: [{ objectApiName: 'Contact', ids: [C1] }],
      undelete: (ids) => {
        order.push('sent');
        return org.undelete(ids);
      },
      others: new OthersMeanwhile({
        reads: async (reads) => {
          order.push('read');
          return reads.map(() => ({ rows: [] }));
        },
        own: [fakeId('005', 1)],
        objects: () => ['Account'],
        since: Date.now(),
        now: () => Date.now(),
      }),
    });

    expect(order).toEqual(['read', 'noted', 'sent']);
  });

  it('brings back from the recycle bin what the run deleted, and counts what it could not', async () => {
    const org = target();
    // Since the run: one emptied from the bin, one brought back by someone.
    org.purge(C3);
    await org.undelete([C4]);

    const outcome = await undeleteRunDeletions({
      org,
      plan: [{ objectApiName: 'Contact', ids: [C1, C2, C3, C4] }],
      undelete: (ids) => org.undelete(ids),
    });

    expect(outcome.objects).toEqual([
      {
        objectApiName: 'Contact',
        planned: 4,
        undeleted: 2,
        alreadyBack: 1,
        goneForGood: 1,
        refused: 0,
        reasons: [],
      },
    ]);
    expect(outcome.left).toEqual([]);
    // Named, not only counted: of all that is no longer to bring back, it
    // alone is not in the org.
    expect(outcome.gone).toEqual([C3]);
    expect(outcome.wrote).toBe(true);
    expect(
      org
        .all('Contact')
        .map((row) => row.Id)
        .sort(),
    ).toEqual([C1, C2, C4]);
    expect(undeleteLeftOver(outcome.objects[0])).toBe(1);
  });

  it('keeps what the org refused to bring back for the next removal, with why', async () => {
    const org = target();

    const outcome = await undeleteRunDeletions({
      org,
      plan: [{ objectApiName: 'Contact', ids: [C1, C2] }],
      undelete: async (ids) =>
        ids.map((id) =>
          id === C2
            ? {
                success: false,
                errors: [{ statusCode: 'UNDELETE_FAILED', message: RULE_WORDS_SAID }],
              }
            : { success: true },
        ),
    });

    expect(outcome.objects[0]).toMatchObject({
      undeleted: 1,
      refused: 1,
      reasons: [`UNDELETE_FAILED: ${RULE_WORDS}`],
    });
    expect(outcome.left).toEqual([C2]);
  });

  it('says back the date it gives the records an earlier run names, for that run to read as no change since it', async () => {
    const org = target();

    const outcome = await undeleteRunDeletions({
      org,
      plan: [{ objectApiName: 'Contact', ids: [C1, C2] }],
      undelete: (ids) => org.undelete(ids),
      stampsFor: (id) => id === C1,
    });

    const back = org.all('Contact').find((row) => row.Id === C1);
    expect(outcome.stamps).toEqual({ [C1]: back?.LastModifiedDate });
  });

  it('brings back nothing once stopped, and keeps it all for the next removal', async () => {
    const org = target();
    const stop = new AbortController();
    stop.abort();

    const outcome = await undeleteRunDeletions({
      org,
      plan: [{ objectApiName: 'Contact', ids: [C1, C2] }],
      undelete: (ids) => org.undelete(ids),
      signal: stop.signal,
    });

    expect(outcome).toMatchObject({ cancelled: true, wrote: false, left: [C1, C2] });
    expect(outcome.objects[0]).toMatchObject({ undeleted: 0, notReached: 2 });
    expect(org.all('Contact')).toEqual([]);
  });

  it('takes no record for back whose delete the org may still be running, and touches none a job runs over', async () => {
    const org = target();
    await org.undelete([C2, C3]);

    const outcome = await undeleteRunDeletions({
      org,
      plan: [{ objectApiName: 'Contact', ids: [C1, C2, C3, C4] }],
      undelete: (ids) => org.undelete(ids),
      stillRunning: [
        {
          call: { objectApiName: 'Contact', ids: [C1, C2], at: '2026-12-01T08:00:00Z' },
          why: 'a call',
          retryAt: '2026-12-01T08:10:00Z',
        },
        {
          call: { objectApiName: 'Contact', ids: [C4], at: '2026-12-01T08:00:00Z', job: 'J' },
          why: 'a job',
        },
      ],
    });

    // In the bin already, what the call deleted comes back; what it has not
    // deleted yet stays to bring back, as all the job runs over does.
    expect(outcome.objects).toEqual([
      {
        objectApiName: 'Contact',
        planned: 4,
        undeleted: 1,
        alreadyBack: 1,
        goneForGood: 0,
        refused: 0,
        underway: 2,
        retryAt: '2026-12-01T08:10:00Z',
        reasons: ['a job', 'a call'],
      },
    ]);
    expect(outcome.left).toEqual([C4, C2]);
    expect(undeleteLeftOver(outcome.objects[0])).toBe(2);
    expect(
      org
        .all('Contact')
        .map((row) => row.Id)
        .sort(),
    ).toEqual([C1, C2, C3]);
  });

  describe('told to settle what the org answers is not in the recycle bin', () => {
    const A1 = fakeId('001', 1);
    const PLAN = [{ objectApiName: 'Contact', ids: [C1, C2] }];

    /** An account in the bin with the contact its delete took along. */
    function cascade(): MemoryRemovalOrg {
      const org = new MemoryRemovalOrg({
        Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
      });
      org.add('Account', { Id: A1, Name: 'Held' });
      org.add('Contact', { Id: C1, LastName: 'Under it', AccountId: A1 });
      org.trash('Account', A1);
      return org;
    }

    it('counts gone for good a record emptied from the bin the org still lists as deleted', async () => {
      const org = target();
      org.empty(C2);
      // As the org shows it, right after: deleted, as one it would bring back.
      const listed = await org.queryDeleted(
        `SELECT Id FROM Contact WHERE Id IN ('${C2}') AND IsDeleted = true`,
      );
      expect(listed.records).toHaveLength(1);

      const outcome = await undeleteRunDeletions({
        org,
        plan: PLAN,
        undelete: (ids) => org.undelete(ids),
        settleNotInBin: true,
      });

      expect(outcome.objects).toEqual([
        {
          objectApiName: 'Contact',
          planned: 2,
          undeleted: 1,
          alreadyBack: 0,
          goneForGood: 1,
          refused: 0,
          reasons: [KEPT_IN_BIN_WORDS],
        },
      ]);
      // Nothing left for the next removal to try again.
      expect(outcome.left).toEqual([]);
      expect(outcome.gone).toEqual([C2]);
    });

    it('counts brought back one that came back with the record it hangs from, sent after it', async () => {
      const org = cascade();

      const outcome = await undeleteRunDeletions({
        org,
        plan: [
          { objectApiName: 'Contact', ids: [C1] },
          { objectApiName: 'Account', ids: [A1] },
        ],
        undelete: (ids) => org.undelete(ids),
        stampsFor: () => true,
        settleNotInBin: true,
      });

      expect(outcome.objects).toEqual([
        expect.objectContaining({
          undeleted: 1,
          alreadyBack: 0,
          goneForGood: 0,
          refused: 0,
          reasons: [],
        }),
        expect.objectContaining({ undeleted: 1, refused: 0 }),
      ]);
      expect(outcome).toMatchObject({ left: [], gone: [] });
      // Dated anew by the undelete, as the account is.
      expect(Object.keys(outcome.stamps).sort()).toEqual([A1, C1]);
    });

    it('counts brought back one that came back with the record it hangs from, sent before it, and apart one someone brought back before', async () => {
      let now = Date.parse('2026-12-01T09:00:00.000Z');
      const [A1, EMAIL, TASK_OF_EMAIL] = [fakeId('001', 1), fakeId('02s', 1), fakeId('00T', 1)];
      const org = new MemoryRemovalOrg(
        { Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }] },
        { now: () => now },
      );
      org.add('Account', { Id: A1, Name: 'Held' });
      org.add('Contact', { Id: C1, LastName: 'Under it', AccountId: A1 });
      org.add('Contact', { Id: C2, LastName: 'On its own' });
      org.add('Task', { Id: TASK_OF_EMAIL, Subject: 'Email: hello' });
      org.add('EmailMessage', { Id: EMAIL, Subject: 'hello', ActivityId: TASK_OF_EMAIL });
      org.trash('Contact', C2);
      org.trash('Account', A1);
      org.trash('EmailMessage', EMAIL);
      await org.undelete([C2]);
      now += 60_000;

      const outcome = await undeleteRunDeletions({
        org,
        plan: [
          { objectApiName: 'Account', ids: [A1] },
          { objectApiName: 'EmailMessage', ids: [EMAIL] },
          { objectApiName: 'Contact', ids: [C1, C2] },
          { objectApiName: 'Task', ids: [TASK_OF_EMAIL] },
        ],
        undelete: (ids) => org.undelete(ids),
        settleNotInBin: true,
      });

      expect(
        outcome.objects.map(({ objectApiName, undeleted, alreadyBack }) => ({
          [objectApiName]: [undeleted, alreadyBack],
        })),
      ).toEqual([
        { Account: [1, 0] },
        { EmailMessage: [1, 0] },
        { Contact: [1, 1] },
        { Task: [1, 0] },
      ]);
      expect(outcome).toMatchObject({ left: [], gone: [] });
    });

    it('ends on relations of contacts Salesforce never restores on their own: back with their contact, or gone for good', async () => {
      const relation = (n: number): string => fakeId('07k', n);
      const account = (n: number): string => fakeId('001', n);
      const contact = (n: number): string => fakeId('003', n);
      const CASES = [1, 2].map((n) => fakeId('500', n));
      const org = new MemoryRemovalOrg({
        Account: [
          { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
          { childSObject: 'AccountContactRelation', field: 'AccountId', cascadeDelete: true },
          { childSObject: 'Case', field: 'AccountId', restrictedDelete: true },
        ],
        Contact: [
          { childSObject: 'AccountContactRelation', field: 'ContactId', cascadeDelete: true },
        ],
      });
      for (let n = 1; n <= 5; n++) org.add('Account', { Id: account(n) });
      for (let n = 1; n <= 9; n++) {
        const own = account(((n - 1) % 5) + 1);
        org.add('Contact', { Id: contact(n), LastName: `Held ${n}`, AccountId: own });
        org.add('AccountContactRelation', {
          Id: relation(n),
          ContactId: contact(n),
          AccountId: own,
        });
      }
      // The tenth names another account than its contact's, and Salesforce
      // deletes neither while it stands: a run deletes it first, on its own.
      org.add('AccountContactRelation', {
        Id: relation(10),
        ContactId: contact(1),
        AccountId: account(2),
      });
      for (const id of CASES) org.add('Case', { Id: id, AccountId: account(1) });
      for (const id of CASES) org.trash('Case', id);
      org.trash('AccountContactRelation', relation(10));
      for (let n = 1; n <= 5; n++) org.trash('Account', account(n));

      const many = (ids: (n: number) => string, count: number): string[] =>
        Array.from({ length: count }, (_, at) => ids(at + 1));
      const plan = [
        { objectApiName: 'AccountContactRelation', ids: many(relation, 10) },
        { objectApiName: 'Case', ids: CASES },
        { objectApiName: 'Contact', ids: many(contact, 9) },
        { objectApiName: 'Account', ids: many(account, 5) },
      ];
      const outcome = await undeleteRunDeletions({
        org,
        plan,
        undelete: (ids) => org.undelete(ids),
        settleNotInBin: true,
      });

      expect(outcome.objects).toEqual([
        {
          objectApiName: 'AccountContactRelation',
          planned: 10,
          undeleted: 9,
          alreadyBack: 0,
          goneForGood: 1,
          refused: 0,
          reasons: [NOT_UNDELETABLE_WORDS],
        },
        expect.objectContaining({ goneForGood: 2, refused: 0, reasons: [KEPT_IN_BIN_WORDS] }),
        expect.objectContaining({ undeleted: 9, goneForGood: 0, refused: 0, reasons: [] }),
        expect.objectContaining({ undeleted: 5, refused: 0 }),
      ]);
      // Nothing left: the next removal has none to try again.
      expect(outcome.left).toEqual([]);
      expect([...(outcome.gone ?? [])].sort()).toEqual([relation(10), ...CASES].sort());
    });

    it('keeps it for the next removal while another record is still to bring back: it may come back with it', async () => {
      const org = cascade();

      const outcome = await undeleteRunDeletions({
        org,
        plan: [
          { objectApiName: 'Contact', ids: [C1] },
          { objectApiName: 'Account', ids: [A1] },
        ],
        undelete: async (ids) =>
          ids.includes(A1)
            ? [{ success: false, errors: [{ statusCode: 'UNABLE_TO_LOCK_ROW', message: 'busy' }] }]
            : org.undelete(ids),
        settleNotInBin: true,
      });

      expect(outcome.objects).toEqual([
        expect.objectContaining({ goneForGood: 0, refused: 1, reasons: [KEPT_IN_BIN_WORDS] }),
        expect.objectContaining({ refused: 1, reasons: ['UNABLE_TO_LOCK_ROW: busy'] }),
      ]);
      expect(outcome.left).toEqual([C1, A1]);
      expect(outcome.gone).toEqual([]);
    });

    it('keeps it refused, in the words of the org, when whether it came back cannot be read', async () => {
      const org = target();
      org.empty(C2);
      let reads = 0;

      const outcome = await undeleteRunDeletions({
        org: {
          queryDeleted: (soql) => org.queryDeleted(soql),
          query: async (soql) => {
            // The read before the undelete answers, the one after it does not.
            if (++reads > 1) throw new Error('QUERY_TIMEOUT: too long');
            return org.query(soql);
          },
        },
        plan: PLAN,
        undelete: (ids) => org.undelete(ids),
        settleNotInBin: true,
      });

      expect(outcome.objects[0]).toMatchObject({
        undeleted: 1,
        goneForGood: 0,
        refused: 1,
        reasons: ['UNDELETE_FAILED: Entity is not in the recycle bin'],
      });
      expect(outcome).toMatchObject({ left: [C2], gone: [] });
    });

    it('settles nothing of a bring-back stopped part way', async () => {
      const org = target();
      org.empty(C1);
      const stop = new AbortController();

      const outcome = await undeleteRunDeletions({
        org,
        plan: [...PLAN, { objectApiName: 'Contact', ids: [C3] }],
        undelete: async (ids) => {
          stop.abort();
          return org.undelete(ids);
        },
        signal: stop.signal,
        settleNotInBin: true,
      });

      expect(outcome).toMatchObject({ cancelled: true, left: [C1, C3], gone: [] });
      expect(outcome.objects[0]).toMatchObject({ undeleted: 1, refused: 1, goneForGood: 0 });
    });
  });

  it('leaves what the org answers is not in the bin refused unless told to settle it', async () => {
    const org = target();
    org.empty(C2);

    const outcome = await undeleteRunDeletions({
      org,
      plan: [{ objectApiName: 'Contact', ids: [C2] }],
      undelete: (ids) => org.undelete(ids),
    });

    expect(outcome.objects[0]).toMatchObject({ refused: 1, goneForGood: 0 });
    expect(outcome.left).toEqual([C2]);
  });
});

describe('undeleteRunDeletions, over a connection that drops', () => {
  let close: (() => void) | undefined;
  beforeEach(() => vi.stubGlobal('setTimeout', shortWaits()));
  afterEach(() => {
    vi.unstubAllGlobals();
    close?.();
  });

  it.each(['before', 'after'] as const)(
    'names gone the record the bin was emptied of, its undelete dropped %s the org had it',
    async (drop) => {
      const [emptied, held] = [fakeId('001', 1), fakeId('001', 2)];
      const org = new DroppingOrg();
      for (const Id of [emptied, held]) org.bin.set(Id, { Id });
      org.emptied.add(emptied);
      org.drops = [drop];
      const to = await connectionTo(org);
      ({ close } = to);
      const { conn } = to;

      const outcome = await undeleteRunDeletions({
        org: {
          query: async (soql) => conn.query(soql),
          queryDeleted: async (soql) => conn.query(soql, { scanAll: true }),
        },
        plan: [{ objectApiName: 'Account', ids: [emptied, held] }],
        undelete: (ids) => conn.soap.undelete(ids),
        settleNotInBin: true,
      });

      // Said back, it would be made again by nobody.
      expect(outcome).toMatchObject({ gone: [emptied], left: [] });
      expect(outcome.objects[0]).toMatchObject({ undeleted: 1, goneForGood: 1 });
      expect([...org.records.keys()]).toEqual([held]);
    },
  );
});

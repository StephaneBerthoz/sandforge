import type { Connection } from 'jsforce';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  changedOn,
  COLLEAGUE,
  connectionTo,
  DroppingOrg,
  LATER,
  RUN_USER,
  shortWaits,
  type Drop,
  type Row,
} from '../../test/droppingOrg.js';
import { listensForChanges } from '../engine/changedAsItWrote.js';
import { inItsOwnRun } from '../engine/runStop.js';
import { sentSince, takingChanged } from '../engine/sameSentTwice.js';

const A = '001000000000001AAA';
const B = '001000000000002AAA';

/** What someone does to B while the connection is down. */
const renames =
  (change: Row = changedOn(LATER)) =>
  (records: Map<string, Row>): void => {
    records.set(B, { ...records.get(B), Name: 'By hand', ...change });
  };

describe('a delete that goes again after someone worked on a record', () => {
  let close: (() => void) | undefined;
  beforeEach(() => vi.stubGlobal('setTimeout', shortWaits()));
  afterEach(() => {
    vi.unstubAllGlobals();
    close?.();
  });

  const accounts = (conn: Connection) => conn.sobject('Account');
  async function deleting(org: DroppingOrg): Promise<ReturnType<typeof accounts>> {
    const to = await connectionTo(org);
    ({ close } = to);
    return accounts(to.conn);
  }
  const deletes = (org: DroppingOrg): string[] =>
    org.calls.filter((call) => call.startsWith('DELETE'));

  it.each<Drop>(['before', 'unavailable'])(
    'leaves the record they changed, says so, and deletes the others, the first one %s',
    async (drop) => {
      const org = new DroppingOrg({ Id: A }, { Id: B });
      org.drops = [drop];
      org.meanwhile = renames();
      const answers = await (await deleting(org)).destroy([A, B]);
      expect(answers).toMatchObject([
        { id: A, success: true },
        {
          id: B,
          success: false,
          errors: [
            {
              statusCode: 'CHANGED_SINCE_SENT',
              message:
                'This record was changed in the org before its call could go again: it was not ' +
                'deleted. Look at what changed, and delete it if it is to go.',
              changedBy: COLLEAGUE,
              changedAt: expect.any(Number),
            },
          ],
        },
      ]);
      expect([...org.records.values()]).toMatchObject([{ Id: B, Name: 'By hand' }]);
      expect(deletes(org)).toEqual([`DELETE ${A} ${B}`, `DELETE ${A}`]);
    },
  );

  it('leaves the one record of a call under the same code', async () => {
    const org = new DroppingOrg({ Id: B });
    org.drops = ['before'];
    org.meanwhile = renames();
    const held = await deleting(org);
    await expect(held.destroy(B)).rejects.toMatchObject({ errorCode: 'CHANGED_SINCE_SENT' });
    expect(org.records.has(B)).toBe(true);
    expect(deletes(org)).toHaveLength(1);
  });

  it('tells the run which record someone changed, its own user included, and of no other', async () => {
    const told: string[] = [];
    const deleted = await inItsOwnRun(async () => {
      listensForChanges((type, ids) => told.push(...ids.map((id) => `${type} ${id}`)));
      const org = new DroppingOrg({ Id: A }, { Id: B });
      org.drops = ['before'];
      org.meanwhile = renames(changedOn(LATER, RUN_USER));
      return (await deleting(org)).destroy([A, B]);
    });
    expect(deleted.map(({ success }) => success)).toEqual([true, false]);
    expect(told).toEqual([`Account ${B}`]);
  });

  it('sends none of a call taken together or not at all', async () => {
    const org = new DroppingOrg({ Id: A }, { Id: B });
    org.drops = ['before'];
    org.meanwhile = renames();
    const answers = await (await deleting(org)).destroy([A, B], { allOrNone: true });
    expect(answers).toMatchObject([
      { success: false, errors: [{ statusCode: 'ALL_OR_NONE_OPERATION_ROLLED_BACK' }] },
      { success: false, errors: [{ statusCode: 'CHANGED_SINCE_SENT' }] },
    ]);
    expect(org.records.size).toBe(2);
  });

  it('leaves one they changed in the same second, and one the run’s own user changed later', async () => {
    for (const change of [changedOn(0), changedOn(LATER, RUN_USER)]) {
      const org = new DroppingOrg({ Id: B });
      org.drops = ['before'];
      org.meanwhile = renames(change);
      expect(await (await deleting(org)).destroy([B])).toMatchObject([{ success: false }]);
      close?.();
    }
  });

  it('deletes the record the run itself wrote the moment before', async () => {
    const org = new DroppingOrg({ Id: B, ...changedOn(0, RUN_USER) });
    org.drops = ['before'];
    expect(await (await deleting(org)).destroy([B])).toMatchObject([{ success: true }]);
  });

  it('deletes it where the request takes what changed', async () => {
    const org = new DroppingOrg({ Id: A }, { Id: B });
    org.drops = ['before'];
    org.meanwhile = renames();
    const held = await deleting(org);
    const answers = await takingChanged(() => held.destroy([A, B]));
    expect(answers.map(({ success }) => success)).toEqual([true, true]);
    expect(org.records.size).toBe(0);
  });

  it('goes again as it is where the object dates no change', async () => {
    const org = new DroppingOrg({ Id: B });
    org.lacking = ['LastModifiedDate', 'LastModifiedById'];
    org.drops = ['before'];
    org.meanwhile = renames();
    expect(await (await deleting(org)).destroy([B])).toMatchObject([{ success: true }]);
  });

  it('leaves the record someone brought back after the delete whose answer was lost', async () => {
    const org = new DroppingOrg({ Id: A }, { Id: B });
    org.drops = ['after'];
    org.meanwhile = (records) => {
      const { LastModifiedDate, LastModifiedById } = changedOn(-LATER);
      records.set(B, { Id: B, ...changedOn(LATER), LastModifiedDate, LastModifiedById });
      org.bin.delete(B);
    };
    const answers = await (await deleting(org)).destroy([A, B]);
    expect(answers).toMatchObject([
      { id: A, success: true },
      { id: B, success: false, errors: [{ statusCode: 'CHANGED_SINCE_SENT' }] },
    ]);
    expect([...org.records.keys()]).toEqual([B]);
  });

  it('is not sent again unseen: a read the org refuses leaves the records in it', async () => {
    const org = new DroppingOrg({ Id: B });
    org.drops = ['before'];
    org.refusedReads = [[401, 'INVALID_SESSION_ID']];
    const held = await deleting(org);
    org.meanwhile = () => {
      org.refusedReads = Array.from({ length: 9 }, () => [500, 'UNKNOWN_EXCEPTION']);
    };
    await expect(held.destroy([B])).rejects.toThrow(/UNKNOWN_EXCEPTION/);
    expect(org.records.has(B)).toBe(true);
    expect(deletes(org)).toHaveLength(1);
  });

  describe('sent again by its sender, after all its sends', () => {
    const at = Date.now();

    it('leaves what someone changed since the first', async () => {
      const org = new DroppingOrg({ Id: A }, { Id: B, ...changedOn(LATER) });
      const held = await deleting(org);
      const answers = await sentSince({ firstSentAt: at, wentOnAt: at }, () =>
        held.destroy([A, B]),
      );
      expect(answers.map(({ success }) => success)).toEqual([true, false]);
    });

    it('takes what its own user changed once it had gone on to other calls, and not before', async () => {
      for (const [wentOnAt, goes] of [
        [at, true],
        [at + 2 * LATER, false],
      ] as const) {
        const org = new DroppingOrg({ Id: B, ...changedOn(LATER, RUN_USER) });
        const held = await deleting(org);
        const [answer] = await sentSince({ firstSentAt: at, wentOnAt }, () => held.destroy([B]));
        expect(answer.success).toBe(goes);
        close?.();
      }
    });

    it('says deleted what one of them took whose answer was lost, and gone what none did', async () => {
      for (const answerLost of [true, false]) {
        const org = new DroppingOrg();
        org.bin.set(B, { Id: B, ...changedOn(0, RUN_USER) });
        const held = await deleting(org);
        const [answer] = await sentSince({ firstSentAt: at, answerLost }, () => held.destroy([B]));
        expect(answer.success).toBe(answerLost);
        close?.();
      }
    });
  });
});

describe('an undelete that goes again after someone deleted a record again', () => {
  let close: (() => void) | undefined;
  beforeEach(() => vi.stubGlobal('setTimeout', shortWaits()));
  afterEach(() => {
    vi.unstubAllGlobals();
    close?.();
  });

  it.each([
    ['one of them', [A, B]],
    ['the only one', [B]],
  ])('leaves in the bin %s, and says so', async (_, ids) => {
    const org = new DroppingOrg();
    for (const id of ids) org.bin.set(id, { Id: id, ...changedOn(-LATER) });
    org.drops = ['after'];
    org.meanwhile = (records) => {
      records.delete(B);
      org.bin.set(B, { Id: B, ...changedOn(LATER) });
    };
    const to = await connectionTo(org);
    ({ close } = to);
    const told: string[] = [];
    const answers = await inItsOwnRun(async () => {
      listensForChanges((type, theirs) => told.push(...theirs.map((id) => `${type} ${id}`)));
      return to.conn.soap.undelete([...ids]);
    });
    expect(told).toEqual([`Account ${B}`]);
    expect(answers.map(({ success }) => success)).toEqual(ids.map((id) => id === A));
    expect(JSON.stringify(answers.at(-1))).toContain('CHANGED_SINCE_SENT');
    expect([...org.bin.keys()]).toEqual([B]);
  });
});

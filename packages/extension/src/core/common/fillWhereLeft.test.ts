import { describe, expect, it, vi } from 'vitest';
import { COLLEAGUE, dated, idOf, manager, NINE, RUN, SharedOrg } from '../../test/sharedOrg.js';
import { CHANGED_SINCE_SENT } from './changedSinceSent.js';
import {
  asThePlatformLeft,
  asThePlatformMade,
  FILLED_PER_CALL,
  fillWhereLeft,
  OrgToFill,
  whatIsLeftToFill,
  type RowToFill,
  type WhereLeft,
} from './fillWhereLeft.js';

const owing = (...ids: number[]): RowToFill[] =>
  ids.map((n) => ({ Id: idOf(n), ReportsToId: manager(n) }));
const fill = (org: SharedOrg, rows: RowToFill[], left: WhereLeft = {}, read = org.org) =>
  fillWhereLeft({
    objectApiName: org.objectApiName,
    rows,
    org: read,
    send: org.send,
    ...left,
  });

describe('the values a run gives the records it made', () => {
  it('go where the record still lacks them, in one read a call, held to that read', async () => {
    const org = new SharedOrg(3);
    const rows = owing(1, 2, 3);
    const came = await fill(org, rows);

    expect(org.asked).toEqual([
      `SELECT Id, ReportsToId, LastModifiedDate, LastModifiedById, CreatedDate, CreatedById ` +
        `FROM Contact WHERE Id IN ('${idOf(1)}', '${idOf(2)}', '${idOf(3)}')`,
    ]);
    expect(org.sent).toEqual(owing(1, 2, 3));
    expect(org.conditions).toEqual([{ unmodifiedSince: expect.any(Number) }]);
    expect(rows.map((row) => came.get(row))).toEqual(
      rows.map(() => ({ answer: { success: true, errors: [] } })),
    );
  });

  it('leave what someone set since, and tell it', async () => {
    const org = new SharedOrg(2);
    org.edit(idOf(1), { ReportsToId: manager(9) });
    const kept = vi.fn();
    const rows = owing(1, 2);
    const came = await fill(org, rows, { kept });

    expect(org.sent).toEqual(owing(2));
    expect(org.records.get(idOf(1))).toMatchObject({ ReportsToId: manager(9) });
    expect(kept.mock.calls).toEqual([[rows[0], 'ReportsToId', manager(9)]]);
    expect(came.get(rows[0])).toEqual({ theirs: 'nothing left' });
  });

  it('leave what someone set between the read and the write, the org refusing that record alone', async () => {
    const org = new SharedOrg(2);
    org.afterRead = () => {
      org.afterRead = undefined;
      org.edit(idOf(1), { ReportsToId: manager(9) });
    };
    const kept = vi.fn();
    await fill(org, owing(1, 2), { kept });

    expect(org.records.get(idOf(1))).toMatchObject({ ReportsToId: manager(9) });
    expect(org.records.get(idOf(2))).toMatchObject({ ReportsToId: manager(2) });
    expect(kept).toHaveBeenCalledTimes(1);
  });

  it('go beside what someone typed in another field of the record, told of as it was before', async () => {
    const org = new SharedOrg(2);
    org.edit(idOf(1), { Title: 'Head of sales' });
    const writesOver = vi.fn();
    const told = new OrgToFill(org.query, org.clock, writesOver);
    const rows = owing(1, 2);
    await fill(org, rows, { matched: ({ Id }) => Id === idOf(2) }, told);

    expect(org.records.get(idOf(1))).toMatchObject({
      Title: 'Head of sales',
      ReportsToId: manager(1),
    });
    // Read again where the org dates the change with the second of the call;
    // the one the org held before the run, apart.
    expect(writesOver.mock.calls.slice(-2)).toEqual([
      ['Contact', [expect.objectContaining({ Id: idOf(1), LastModifiedById: COLLEAGUE })]],
      ['Contact', [expect.objectContaining({ Id: idOf(2) })], true],
    ]);
  });

  it('give of a record only the fields nobody set', async () => {
    const org = new SharedOrg(1);
    org.edit(idOf(1), { ReportsToId: manager(9), Second__c: null });
    await fill(org, [{ Id: idOf(1), ReportsToId: manager(1), Second__c: manager(2) }]);
    expect(org.sent).toEqual([{ Id: idOf(1), Second__c: manager(2) }]);
  });

  it('are not sent again where the record holds them already, by an Id of either length', async () => {
    const org = new SharedOrg(1);
    org.edit(idOf(1), { ReportsToId: manager(1).slice(0, 15) }, RUN);
    const [kept, already] = [vi.fn(), vi.fn()];
    const rows = owing(1);
    await fill(org, rows, { kept, already });
    expect(org.sent).toEqual([]);
    expect(kept).not.toHaveBeenCalled();
    expect(already.mock.calls).toEqual([[rows[0], 'ReportsToId']]);
  });

  it("go over a default the org's own automation gave as the record was made", async () => {
    const org = new SharedOrg(1);
    Object.assign(org.records.get(idOf(1)) ?? {}, { ReportsToId: manager(9) });
    await fill(org, owing(1));
    expect(org.sent).toEqual(owing(1));
  });

  describe('of a record the org held before the run, which wrote over it', () => {
    const matched = (): boolean => true;
    /** Each record's manager as the run wrote it, but for one nobody read. */
    const heldThen =
      (values: Readonly<Record<string, unknown>>) =>
      ({ Id }: RowToFill): unknown =>
        values[String(Id)];

    it('go over the value it held then, whoever changed another field since', async () => {
      const org = new SharedOrg(3);
      for (const n of [1, 2, 3]) org.edit(idOf(n), { ReportsToId: manager(8) }, RUN);
      org.edit(idOf(2), { Phone: '0102030405' });
      org.edit(idOf(3), { Phone: '0102030405', LastModifiedById: null });
      const [kept, unsure] = [vi.fn(), vi.fn()];
      const then = heldThen(Object.fromEntries([1, 2, 3].map((n) => [idOf(n), manager(8)])));
      await fill(org, owing(1, 2, 3), { matched, heldThen: then, kept, unsure });
      expect(org.sent).toEqual(owing(1, 2, 3));
      expect(kept).not.toHaveBeenCalled();
      expect(unsure).not.toHaveBeenCalled();
    });

    it('stay off another one, given by a colleague or by the user the run writes as, and off one emptied', async () => {
      const org = new SharedOrg(4);
      org.edit(idOf(1), { ReportsToId: manager(9) });
      org.edit(idOf(2), { ReportsToId: manager(9) }, RUN);
      org.edit(idOf(3), { ReportsToId: manager(9) });
      org.edit(idOf(4), { ReportsToId: null });
      const kept = vi.fn();
      // The third held nothing as the run wrote it.
      const then = heldThen({
        [idOf(1)]: manager(8),
        [idOf(2)]: manager(8),
        [idOf(3)]: null,
        [idOf(4)]: manager(8),
      });
      await fill(org, owing(1, 2, 3, 4), { matched, heldThen: then, kept });
      expect(org.sent).toEqual([]);
      expect(kept.mock.calls.map(([{ Id }, field, held]) => [Id, field, held])).toEqual([
        ...[1, 2, 3].map((n) => [idOf(n), 'ReportsToId', manager(9)]),
        [idOf(4), 'ReportsToId', null],
      ]);
    });

    it('stay off a value given while its update waited for the connection, by the run’s own user', async () => {
      const org = new SharedOrg(2);
      for (const n of [1, 2]) org.edit(idOf(n), { ReportsToId: manager(8) }, RUN);
      const kept = vi.fn();
      let waited = false;
      await fillWhereLeft({
        objectApiName: 'Contact',
        rows: owing(1, 2),
        org: org.org,
        matched,
        heldThen: () => manager(8),
        kept,
        send: async (rows, condition) => {
          if (waited) return org.send(rows, condition);
          waited = true;
          org.edit(idOf(1), { ReportsToId: manager(9) }, RUN);
          const [, second] = await org
            .send([rows[1]], condition)
            .then((came) => [undefined, ...came]);
          return [{ success: false, errors: [{ statusCode: CHANGED_SINCE_SENT }] }, second];
        },
      });
      expect(org.records.get(idOf(1))).toMatchObject({ ReportsToId: manager(9) });
      expect(org.records.get(idOf(2))).toMatchObject({ ReportsToId: manager(2) });
      expect(kept.mock.calls).toEqual([[{ Id: idOf(1) }, 'ReportsToId', manager(9)]]);
    });

    it('are not said set since where nobody read what it held then, unless it holds nothing or the run’s', async () => {
      const org = new SharedOrg(3);
      org.edit(idOf(1), { ReportsToId: manager(9) }, RUN);
      org.edit(idOf(2), { ReportsToId: manager(2) });
      org.edit(idOf(3), { Phone: '0102030405' });
      const [kept, already, unsure] = [vi.fn(), vi.fn(), vi.fn()];
      await fill(org, owing(1, 2, 3), { matched, kept, already, unsure });
      expect(org.sent).toEqual(owing(3));
      expect(kept).not.toHaveBeenCalled();
      expect(already.mock.calls).toEqual([[{ Id: idOf(2) }, 'ReportsToId']]);
      expect(unsure.mock.calls).toEqual([[{ Id: idOf(1) }, 'ReportsToId']]);
    });
  });

  it('go where the field still holds what the run left there, when that is not nothing', async () => {
    const org = new SharedOrg(3, 'Order');
    org.edit(idOf(1), { Status: 'Draft' }, RUN);
    org.edit(idOf(2), { Status: 'Cancelled' });
    org.edit(idOf(3), { Status: null });
    const kept = vi.fn();
    const rows = [1, 2, 3].map((n) => ({ Id: idOf(n), Status: 'Activated' }));
    await fill(org, rows, { asLeft: (held) => held === 'Draft', kept });
    expect(org.sent).toEqual([{ Id: idOf(1), Status: 'Activated' }]);
    expect(kept.mock.calls.map(([row, , held]) => [row['Id'], held])).toEqual([
      [idOf(2), 'Cancelled'],
      [idOf(3), null],
    ]);
  });

  it('are not sent to a record the org would not say of', async () => {
    const org = new SharedOrg(1);
    org.refuses = new Error('socket hang up');
    const rows = owing(1);
    const came = await fill(org, rows);
    expect(org.sent).toEqual([]);
    expect(came.get(rows[0])).toMatchObject({ unread: org.refuses });
  });

  it('are sent to a record the org no longer shows, whose refusal says why', async () => {
    const org = new SharedOrg(1);
    const rows = owing(1, 7);
    org.records.delete(idOf(7));
    const came = await fill(org, rows);
    expect(came.get(rows[1])).toMatchObject({ answer: { success: true } });
  });

  it('are read without the dates an object does not keep, asked once', async () => {
    const org = new SharedOrg(2);
    org.lacks = ['CreatedDate', 'CreatedById', 'LastModifiedById'];
    await fill(org, owing(1));
    await fill(org, owing(2));
    expect(org.sent).toEqual(owing(1, 2));
    expect(org.asked).toHaveLength(3);
    expect(org.asked[2]).toContain('SELECT Id, ReportsToId, LastModifiedDate FROM Contact');
  });
});

describe('the rows of a job, which no date can hold', () => {
  it('are looked at a call at a time, and only those with something left go', async () => {
    const org = new SharedOrg(450);
    org.edit(idOf(1), { ReportsToId: manager(9) });
    org.edit(idOf(2), { ReportsToId: manager(2) }, RUN);
    const rows = owing(...Array.from({ length: 450 }, (_, i) => i + 1));
    const [kept, already] = [vi.fn(), vi.fn()];
    const left = await whatIsLeftToFill({
      objectApiName: 'Contact',
      rows,
      org: org.org,
      kept,
      already,
    });
    expect(org.asked).toHaveLength(Math.ceil(450 / FILLED_PER_CALL));
    expect(left.toSend).toEqual(rows.slice(2));
    expect(left.nothingLeft).toEqual(rows.slice(0, 2));
    expect(left.unread).toEqual([]);
    expect(kept).toHaveBeenCalledTimes(1);
    expect(already).toHaveBeenCalledTimes(1);
  });

  it('give back those the org would not say of, and why', async () => {
    const org = new SharedOrg(2);
    org.refuses = new Error('socket hang up');
    const rows = owing(1, 2);
    expect(await whatIsLeftToFill({ objectApiName: 'Contact', rows, org: org.org })).toEqual({
      toSend: [],
      nothingLeft: [],
      unread: rows,
      why: org.refuses,
    });
  });
});

it('waits for the second under way to be over, once a run is about to read what it just wrote', async () => {
  const org = new SharedOrg(1);
  const before = org.now();
  await org.org.pastWhatWasJustWritten();
  expect(Math.floor(org.now() / 1_000)).toBeGreaterThan(Math.floor(before / 1_000));
});

it('takes what the platform leaves in a record of its own for nothing: no value, or a box not ticked', () => {
  expect(
    [null, undefined, '', false, true, 'Buyer'].map((held) => asThePlatformLeft(held)),
  ).toEqual([true, true, true, true, false, false]);
});

it('takes for the platform’s what a record nobody had written to held when the run read it, and no more', () => {
  const made = { CreatedDate: dated(NINE), LastModifiedDate: dated(NINE), Quantity: 2 };
  const reads: Record<string, Record<string, unknown>> = {
    [idOf(1)]: made,
    [idOf(2)]: { ...made, LastModifiedDate: dated(NINE + 60_000) },
  };
  const asLeft = asThePlatformMade((id) => reads[String(id)]);
  const left = (n: number, held: unknown): boolean => asLeft(held, 'Quantity', { Id: idOf(n) });

  expect([left(1, 2), left(1, 3), left(1, null)]).toEqual([true, false, true]);
  expect([left(2, 2), left(3, 2), left(3, false)]).toEqual([false, false, true]);
});

it('takes for the platform’s the answer of an invitee that has not come', () => {
  expect([asThePlatformLeft('New', 'Status'), asThePlatformLeft('New', 'Name')]).toEqual([
    true,
    false,
  ]);
});

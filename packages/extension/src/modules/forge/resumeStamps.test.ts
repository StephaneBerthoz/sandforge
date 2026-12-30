import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StampsRead } from './changedAtResume';
import { BulkJobLostError } from './forgeBulkWrite';
import {
  datesReadRequests,
  ResumeStamps,
  type ResumedJournal,
  type StampedTarget,
} from './resumeStamps';

const RUN_USER = '005000000000001AAA';
const COLLEAGUE = '005000000000002AAA';
const TARGET = 'TGT';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const ACCOUNT = id('001', 1);
const ORDER = id('801', 1);
const at = (time: string): string => `2026-12-22T${time}.000+0000`;

interface Row {
  object: string;
  LastModifiedDate: string;
  LastModifiedById: string;
  AccountId?: string;
  ParentId?: string;
}

describe('what a part that takes a run up keeps of how its writes find and leave the records before it', () => {
  /** The records of the parts before, as the org holds them now. */
  let held: Map<string, Row>;
  let lines: string[];
  /** What was asked of the target, and sent to it, in order. */
  let done: string[];
  let gone: boolean;
  let refused: Set<string>;
  /** How long each read takes. */
  let readsTake: number;
  /** What a write does in the org. */
  let landed: () => void;
  let answer: () => Promise<unknown>;
  let stamps: ResumeStamps;

  const target: StampedTarget = {
    queryRecords: async (_org, soql) => {
      const object = / FROM (\w+) /.exec(soql)?.[1] ?? '';
      const [, from, but, limit] =
        / WHERE SystemModstamp >= YESTERDAY AND SystemModstamp >= (\S+) AND LastModifiedById != '(\w+)' LIMIT (\d+)$/.exec(
          soql,
        ) ?? [];
      done.push(`${from === undefined ? 'read' : 'changes of'} ${object}`);
      if (refused.has(object)) throw new Error('INVALID_FIELD: No such column');
      if (readsTake > 0) await new Promise((resolve) => setTimeout(resolve, readsTake));
      const rows = [...held].flatMap(([Id, { object: of, ...values }]) =>
        of === object ? [{ Id, ...values }] : [],
      );
      return from === undefined
        ? rows.filter(({ Id }) => soql.includes(Id))
        : rows
            .filter(({ LastModifiedById: by }) => by !== but)
            .filter(({ LastModifiedDate: dated }) => Date.parse(dated) >= Date.parse(from))
            .slice(0, Number(limit));
    },
    describeFields: async (_org, object) =>
      object === 'Order'
        ? [
            { name: 'AccountId', isReference: true, referenceTo: ['Account'] },
            { name: 'OwnerId', isReference: true, referenceTo: ['User'] },
          ]
        : [],
    runningUser: async () => RUN_USER,
  };
  const journal = (over: Partial<ResumedJournal> = {}): ResumedJournal => ({
    createdBefore: new Set(['Account', 'Order']),
    createdEarlier: (target) => held.get(target)?.object,
    keepStamps: (line) => {
      done.push(line.startsWith('["m"') ? 'before' : 'after');
      lines.push(line);
    },
    ...over,
  });
  const deps = {
    insertRecords: async (org: string, object: string, _rows: unknown[]): Promise<unknown> => {
      done.push(`insert ${object}${org === TARGET ? '' : ` in ${org}`}`);
      landed();
      return answer();
    },
    describeFields: async (): Promise<unknown> => [],
  };
  const insertItem = (OrderId = ORDER): Promise<unknown> =>
    stamps.watching(deps).insertRecords(TARGET, 'OrderItem', [{ Quantity: 1, OrderId }]);
  const dated = (record: string, time: string, by = RUN_USER): void => {
    Object.assign(held.get(record) as Row, { LastModifiedDate: at(time), LastModifiedById: by });
  };
  /** What a removal reads of the lines kept. */
  const kept = () => {
    const read = new StampsRead();
    for (const line of lines) read.take(line);
    return read.stamps;
  };
  const order = { id: ORDER, from: at('10:00:02'), by: RUN_USER };
  const account = { id: ACCOUNT, from: at('10:00:01'), by: RUN_USER, to: at('10:00:01') };

  beforeEach(async () => {
    const byRun = { LastModifiedById: RUN_USER };
    held = new Map<string, Row>([
      [ACCOUNT, { object: 'Account', LastModifiedDate: at('10:00:01'), ...byRun }],
      [ORDER, { object: 'Order', LastModifiedDate: at('10:00:02'), ...byRun, AccountId: ACCOUNT }],
    ]);
    lines = [];
    done = [];
    gone = false;
    refused = new Set();
    readsTake = 0;
    landed = () => dated(ORDER, '10:02:01');
    answer = async () => ['ok'];
    stamps = new ResumeStamps(() => gone);
    await stamps.begin(journal(), target, TARGET);
    done = [];
  });
  afterEach(() => vi.useRealTimers());

  it('reads those a write names, and those they hang from, before it goes and after its answer', async () => {
    expect(await insertItem()).toEqual(['ok']);

    expect(done).toEqual([
      'read Order',
      'read Account',
      'before',
      'insert OrderItem',
      'read Order',
      'read Account',
      'after',
    ]);
    expect(kept()).toEqual([{ ...order, to: at('10:02:01') }, account]);
  });

  it('says of the ones someone changed since what they had when found', async () => {
    dated(ORDER, '10:01:00', COLLEAGUE);
    await insertItem();

    expect(kept()?.[0]).toEqual({
      id: ORDER,
      from: at('10:01:00'),
      by: COLLEAGUE,
      to: at('10:02:01'),
    });
  });

  it('does not take for its own the date of someone who changed one as the write went', async () => {
    landed = () => {
      dated(ORDER, '10:02:01');
      dated(ORDER, '10:02:02', COLLEAGUE);
    };
    await insertItem();

    expect(kept()?.[0]).toEqual({ ...order, to: at('10:00:02') });
  });

  /** An insert under `orders` that lasts 70 s, `during` happening 29 s in; the org dates the orders again at its end. */
  const insertThatLasts = async (during: () => void, orders = [ORDER]): Promise<unknown> => {
    vi.useFakeTimers();
    let ended = (): void => undefined;
    landed = () => dated(ORDER, '10:02:01');
    answer = () => new Promise((resolve) => (ended = () => resolve(['ok'])));
    const rows = orders.map((OrderId) => ({ OrderId }));
    const written = stamps.watching(deps).insertRecords(TARGET, 'OrderItem', rows);
    await vi.advanceTimersByTimeAsync(29_000);
    during();
    await vi.advanceTimersByTimeAsync(41_000);
    for (const one of orders) dated(one, '10:03:10');
    ended();
    await vi.runAllTimersAsync();
    return written;
  };

  it('asks again as a write lasts what others changed, for a change the end of it would cover', async () => {
    expect(await insertThatLasts(() => dated(ORDER, '10:02:20', COLLEAGUE))).toEqual(['ok']);
    expect(kept()?.[0]).toEqual({ ...order, to: at('10:00:02') });
  });

  it('takes for its own the last date it gave one nobody changed as it lasted', async () => {
    await insertThatLasts(() => undefined);
    expect(kept()?.[0]).toEqual({ ...order, to: at('10:03:10') });
  });

  it('dates by its own last one that someone had changed before a write that lasts', async () => {
    dated(ORDER, '10:01:00', COLLEAGUE);
    answer = async () => ['ok'];
    landed = () => undefined;
    await insertThatLasts(() => undefined);

    expect(kept()?.[0]).toMatchObject({ from: at('10:01:00'), by: COLLEAGUE });
    expect(kept()?.[0]).toMatchObject({ to: at('10:03:10') });
  });

  it('asks one request an object each half minute a write lasts, whatever the number of its records', async () => {
    const orders = Array.from({ length: 1_000 }, (_, n) => id('801', n + 1));
    for (const one of orders) held.set(one, { ...(held.get(ORDER) as Row) });

    await insertThatLasts(() => dated(orders[700] as string, '10:02:20', COLLEAGUE), orders);

    const during = done.slice(done.indexOf('insert OrderItem') + 1);
    expect(during.slice(0, 4)).toEqual([
      'changes of Order',
      'changes of Account',
      'changes of Order',
      'changes of Account',
    ]);
    expect(during.filter((one) => one === 'read Order')).toHaveLength(5);
    const own = kept()?.filter(({ to }) => to === at('10:03:10'));
    expect(own).toHaveLength(999);
    expect(own).not.toContainEqual(expect.objectContaining({ id: orders[700] }));
  });

  it.each<[string, () => void]>([
    ['one of these reads fails', () => refused.add('Order')],
    [
      'more records were changed by others than one of them names',
      () => {
        const byColleague = { LastModifiedDate: at('10:02:15'), LastModifiedById: COLLEAGUE };
        for (let n = 10; n < 2_010; n++)
          held.set(id('801', n), { object: 'Order', ...byColleague });
      },
    ],
  ])('takes no date of an object for its own once %s', async (_what, during) => {
    await insertThatLasts(() => {
      during();
      setTimeout(() => refused.clear(), 2_000);
    });

    // Its account was read all along, and nothing dated it.
    expect(kept()).toEqual([{ ...order, to: at('10:00:02') }, account]);
  });

  const sleep = (): void => void vi.setSystemTime(Date.now() + 5 * 60_000);
  it.each<[string, () => void]>([
    ['this machine slept between two of them', () => sleep()],
    ['it slept between the last of them and the answer', () => setTimeout(sleep, 36_000)],
    [
      'one of them took three minutes',
      () => {
        readsTake = 3 * 60_000;
        setTimeout(() => (readsTake = 0), 2_000);
      },
    ],
  ])('takes no date for its own once %s', async (_what, during) => {
    await insertThatLasts(() => {
      during();
      dated(ACCOUNT, '10:02:50');
    });

    expect(kept()).toEqual([{ ...order, to: at('10:00:02') }, account]);
  });

  it('keeps when the answer of a write was lost, and what had landed by then', async () => {
    const lost = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    answer = async () => Promise.reject(lost);

    await expect(insertItem()).rejects.toBe(lost);
    expect(kept()?.[0]).toEqual({ ...order, to: at('10:02:01') });
    expect(kept()?.[1]).toEqual({ ...account, unanswered: expect.stringMatching(/^\d{4}-/) });
  });

  it('closes a write the org refused whole, which left nothing', async () => {
    landed = () => undefined;
    const refusal = Object.assign(new Error('no'), { errorCode: 'INVALID_FIELD' });
    answer = async () => Promise.reject(refusal);

    await expect(insertItem()).rejects.toBe(refusal);
    expect(kept()).toEqual([{ ...order, to: at('10:00:02') }, account]);
  });

  it('leaves open the write of a job lost once closed, which the org goes on with', async () => {
    landed = () => undefined;
    answer = async () => Promise.reject(new BulkJobLostError('750000000000001AAA', 'no answer'));

    await expect(insertItem()).rejects.toBeInstanceOf(BulkJobLostError);
    expect(kept()?.[0]).toEqual({ ...order, to: at('10:00:02'), unanswered: true });
  });

  it('sends the write all the same when the org refuses to be read, and says nothing of that object', async () => {
    refused.add('Order');

    expect(await insertItem()).toEqual(['ok']);
    expect(done).toEqual(['read Order', 'insert OrderItem']);
    expect(kept()).toEqual([]);
  });

  it('stops reading an object the writes of another leave as it is', async () => {
    const orders = Array.from({ length: 200 }, (_, n) => id('801', n + 1));
    for (const one of orders) held.set(one, { ...(held.get(ORDER) as Row) });
    const rows = orders.map((OrderId) => ({ OrderId }));
    landed = () => orders.forEach((one) => dated(one, `10:02:${String(done.length + 10)}`));
    await stamps.watching(deps).insertRecords(TARGET, 'OrderItem', rows);
    for (let n = 0; n < 199; n++) await insertItem();
    done = [];

    await insertItem();

    // Its orders are dated anew at each item, their account never was.
    expect(done).toEqual(['read Order', 'before', 'insert OrderItem', 'read Order', 'after']);
  });

  it('stops after five writes in a row that left alone the few records they were read for', async () => {
    for (let n = 0; n < 5; n++) {
      done = [];
      await insertItem();
      expect(done).toContain('read Account');
    }
    done = [];
    await insertItem();

    expect(done).toEqual(['read Order', 'before', 'insert OrderItem', 'read Order', 'after']);
  });

  it('counts none of the records it could not follow as left alone', async () => {
    for (let n = 0; n < 6; n++) {
      await insertThatLasts(() => {
        refused.add('Account');
        setTimeout(() => refused.clear(), 2_000);
      });
      vi.useRealTimers();
    }
    answer = async () => ['ok'];
    done = [];
    await insertItem();

    expect(done).toContain('read Account');
  });

  it('names for its gate the objects before it whose records a write dates, or may', async () => {
    const lookup = (name: string, to: string) => ({ name, isReference: true, referenceTo: [to] });
    const fields: Record<string, ReturnType<typeof lookup>[]> = {
      OrderItem: [
        lookup('OrderId', 'Order'),
        lookup('PricebookEntryId', 'PricebookEntry'),
        lookup('OwnerId', 'User'),
      ],
      Order: [lookup('AccountId', 'Account'), lookup('OriginalOrderId', 'Order')],
      Contact: [lookup('AccountId', 'Account')],
    };
    const describing: StampedTarget = {
      ...target,
      describeFields: async (_org, object) => fields[object] ?? [],
    };
    const before = new Set(['Account', 'Order', 'PricebookEntry']);
    await stamps.begin(journal({ createdBefore: before }), describing, TARGET);
    const written = ['OrderItem', 'Order', 'Contact', 'Product2'].map((objectApiName) => ({
      objectApiName,
      rows: [],
    }));

    // Its order and its price; the account of that order, and the one it reduces; theirs.
    expect(await stamps.withDatesRead(written)).toEqual([
      { objectApiName: 'OrderItem', rows: [], datesRead: 6 },
      { objectApiName: 'Order', rows: [], datesRead: 6 },
      { objectApiName: 'Contact', rows: [], datesRead: 1 },
      { objectApiName: 'Product2', rows: [] },
    ]);
  });

  it('counts for its gate each lookup of an object to one before it: both may name two hundred of its records', async () => {
    const lookup = (name: string, ...referenceTo: string[]) => ({
      name,
      isReference: true,
      referenceTo,
    });
    const fields: Record<string, ReturnType<typeof lookup>[]> = {
      Case: [lookup('AccountId', 'Account'), lookup('PaidBy__c', 'Account')],
      Task: [lookup('WhatId', 'Account', 'Order', 'Product2')],
    };
    const describing: StampedTarget = {
      ...target,
      describeFields: async (_org, object) => fields[object] ?? [],
    };
    const before = new Set(['Account', 'Order']);
    await stamps.begin(journal({ createdBefore: before }), describing, TARGET);

    const written = [{ objectApiName: 'Case' }, { objectApiName: 'Task' }];
    expect(await stamps.withDatesRead(written)).toEqual([
      { objectApiName: 'Case', datesRead: 2 },
      // Its accounts and its orders, each read apart; not the products no part created.
      { objectApiName: 'Task', datesRead: 2 },
    ]);
  });

  it('counts for its gate the reads around a call of so many rows, and none of a part that takes nothing up', async () => {
    const lookup = (name: string, ...referenceTo: string[]) => ({
      name,
      isReference: true,
      referenceTo,
    });
    const fields: Record<string, ReturnType<typeof lookup>[]> = {
      Order: [lookup('AccountId', 'Account'), lookup('PaidBy__c', 'Account')],
      Account: [lookup('ParentId', 'Account'), lookup('RegionId__c', 'Region__c')],
    };
    const describing: StampedTarget = {
      ...target,
      describeFields: async (_org, object) => fields[object] ?? [],
    };
    const before = new Set(['Account', 'Order']);
    await stamps.begin(journal({ createdBefore: before }), describing, TARGET);

    // The order, its accounts, theirs; then the order and every account at once.
    expect(await stamps.readsAroundACall(['Order'], 1)).toBe(1 + 1 + 1 + (1 + 1));
    // Two accounts an order at each level: four hundred of two hundred orders.
    expect(await stamps.readsAroundACall(['Order'], 200)).toBe(1 + 2 + 2 + (1 + 4));
    // Nothing of what no part before created.
    expect(await stamps.readsAroundACall(['Region__c'], 200)).toBe(0);
    // No more of an object than those parts wrote: two accounts, whatever the orders.
    const wrote = new Map([['Account', 2]]);
    const counted = journal({
      createdBefore: before,
      earlierRecordsOf: (object) => wrote.get(object) ?? 1_000,
    });
    await stamps.begin(counted, describing, TARGET);
    expect(await stamps.readsAroundACall(['Order'], 200)).toBe(1 + 1 + 1 + (1 + 1));
    // Those the runs retried created among them.
    const ids = Array.from({ length: 199 }, (_, at) => id('001', 500 + at));
    await stamps.begin(counted, describing, TARGET, [{ objectApiName: 'Account', ids }]);
    expect(await stamps.readsAroundACall(['Order'], 200)).toBe(1 + 2 + 2 + (1 + 2));
    expect(stamps.objectsOf([ORDER, ACCOUNT, id('003', 9)])).toEqual(new Set(['Order', 'Account']));

    await stamps.begin(journal({ createdBefore: new Set() }), describing, TARGET);
    expect(await stamps.readsAroundACall(['Order'], 1)).toBe(0);
    expect(stamps.objectsOf([ORDER])).toEqual(new Set());
  });

  it.each<[string, (account: number) => Partial<Row>, number, number]>([
    ['accounts', () => ({}), 20, 20],
    // Its accounts, then their parents, and both after it: at one more level, theirs may be read.
    ['accounts, each under another', (n) => ({ ParentId: id('001', 10_000 + n) }), 40, 60],
  ])(
    'reads no more than its gate counted, each write dating anew what its rows hang from: %s',
    async (_what, above, read, counted) => {
      const lookup = (name: string) => [{ name, isReference: true, referenceTo: ['Account'] }];
      const nested = Object.keys(above(1)).length > 0;
      const describing: StampedTarget = {
        ...target,
        describeFields: async (_org, object) =>
          object === 'Contact' ? lookup('AccountId') : nested ? lookup('ParentId') : [],
      };
      await stamps.begin(journal(), describing, TARGET);
      const numbers = Array.from({ length: 2_000 }, (_, n) => n + 1);
      const { object, ...byRun } = held.get(ACCOUNT) as Row;
      for (const n of numbers) {
        held.set(id('001', n), { object, ...byRun, ...above(n) });
        if (nested) held.set(id('001', 10_000 + n), { object, ...byRun });
      }
      done = [];
      for (let from = 0; from < numbers.length; from += 200) {
        const accounts = numbers.slice(from, from + 200).map((n) => id('001', n));
        landed = () => accounts.forEach((one) => dated(one, '10:02:01'));
        const rows = accounts.map((AccountId) => ({ AccountId }));
        await stamps.watching(deps).insertRecords(TARGET, 'Contact', rows);
      }

      expect(done.filter((one) => one === 'read Account')).toHaveLength(read);
      const [{ datesRead = 0 }] = await stamps.withDatesRead([{ objectApiName: 'Contact' }]);
      expect(datesReadRequests({ jobs: [], rest: numbers.length }, datesRead)).toBe(counted);
    },
  );

  it('asks nothing for a write that names no record before it, nor one to another org', async () => {
    await insertItem(id('801', 9));
    await stamps.watching(deps).insertRecords('SRC', 'OrderItem', [{ OrderId: ORDER }]);
    gone = true;
    await insertItem();

    expect(done).toEqual(['insert OrderItem', 'insert OrderItem in SRC', 'insert OrderItem']);
  });

  it.each<[string, () => [ResumedJournal | undefined, StampedTarget]]>([
    ['takes no run up', () => [journal({ createdBefore: new Set() }), target]],
    ['keeps no journal', () => [undefined, target]],
    [
      'does not know as whom it writes',
      () => [journal(), { ...target, runningUser: async () => Promise.reject(new Error('no')) }],
    ],
  ])('keeps nothing of a part that %s', async (_what, of) => {
    lines = [];
    await stamps.begin(...of(), TARGET);
    await insertItem();

    expect(done).toEqual(['insert OrderItem']);
    expect(kept()).toBeUndefined();
    const objects = [{ objectApiName: 'OrderItem' }];
    expect(await stamps.withDatesRead(objects)).toEqual(objects);
  });
});

describe('the requests the reads of those dates are counted for', () => {
  it.each([
    // 50 before a job of ten thousand and 50 after, and one each half minute it lasts.
    ['a job under accounts', { jobs: [10_000], rest: 0 }, 1, 106],
    ['a job under orders and accounts', { jobs: [10_000], rest: 0 }, 2, 212],
    // Two a call of 200 rows, every call: each may date the accounts anew.
    ['calls under accounts', { jobs: [], rest: 10_000 }, 1, 100],
    ['a hundred thousand rows under accounts', { jobs: [], rest: 100_000 }, 1, 1_000],
    ['calls under orders and accounts', { jobs: [], rest: 2_000 }, 2, 40],
    ['no write', { jobs: [], rest: 0 }, 2, 0],
  ])('counts %s', (_what, writes, above, requests) => {
    expect(datesReadRequests(writes, above)).toBe(requests);
  });
});

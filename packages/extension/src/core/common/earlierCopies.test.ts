import { describe, expect, it, vi } from 'vitest';
import {
  EARLIER_COPIES_CHECKED,
  countInTargetOver,
  earlierCopiesCount,
  earlierCopiesFound,
  runsStillThere,
} from './earlierCopies.js';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const run = (startedAt: string, ...ids: string[]) => ({
  startedAt,
  left: [{ objectApiName: 'Account', ids }],
});

describe('runsStillThere', () => {
  it('passes over a run whose every record was deleted by hand, to one that left some', async () => {
    const found = await runsStillThere(
      [run('newest', fakeId('001', 3)), run('older', fakeId('001', 1), fakeId('001', 2))],
      ({ left }) => left,
      () => true,
      async (_object, ids) => ids.filter((id) => id !== fakeId('001', 3)).length,
    );

    expect(found).toMatchObject([
      { run: { startedAt: 'older' }, objects: [{ objectApiName: 'Account', count: 2 }] },
    ]);
  });

  it('reads no older run once one left some of what is asked for', async () => {
    const leftOf = vi.fn(({ left }: ReturnType<typeof run>) => left);

    await runsStillThere(
      [run('newest', fakeId('001', 1)), run('older', fakeId('001', 2))],
      leftOf,
      () => true,
      async (_object, ids) => ids.length,
    );

    expect(leftOf).toHaveBeenCalledTimes(1);
  });
});

describe('an older run behind one that left none of what is asked for', () => {
  const opportunity = { objectApiName: 'Opportunity', ids: [fakeId('006', 1)] };
  const account = { objectApiName: 'Account', ids: [fakeId('001', 1)] };
  const kept = (startedAt: string, ...left: Array<typeof account>) => ({
    startedAt,
    left,
    takeBack: `remove ${startedAt}`,
  });
  const asked = (name: string): boolean => name === 'Opportunity';

  it('is found, and both are said, each with its date and what deletes it', async () => {
    const count = vi.fn(async (_object: string, ids: readonly string[]) => ids.length);

    const found = await earlierCopiesFound(
      [kept('newest', account), kept('middle', account), kept('older', opportunity, account)],
      ({ left }) => left,
      asked,
      count,
    );

    // The account alone was said, and the opportunity went in a second time.
    expect(found).toEqual({
      startedAt: 'newest',
      objects: [{ objectApiName: 'Account', count: 1 }],
      takeBack: 'remove newest',
      asked: true,
      olderRuns: [
        {
          startedAt: 'older',
          objects: [
            { objectApiName: 'Opportunity', count: 1 },
            { objectApiName: 'Account', count: 1 },
          ],
          takeBack: 'remove older',
        },
      ],
    });
    // The one between holds none of it: the target is asked nothing of it.
    expect(count).toHaveBeenCalledTimes(3);
  });

  it('is looked for no more once deleted from the target, and stops nothing', async () => {
    const found = await earlierCopiesFound(
      [kept('newest', account), kept('older', opportunity)],
      ({ left }) => left,
      asked,
      async (object, ids) => (object === 'Opportunity' ? 0 : ids.length),
    );

    expect(found).toMatchObject({ startedAt: 'newest', asked: false });
    expect(found).not.toHaveProperty('olderRuns');
  });
});

describe('a run that sent records no answer came for', () => {
  const lost = [
    { objectApiName: 'Contact', rows: 200 },
    { objectApiName: 'Contact', rows: 50 },
    { objectApiName: 'Case', rows: 0 },
  ];

  it('is told though it left nothing else', async () => {
    const found = await earlierCopiesFound(
      [run('newest')],
      ({ left }) => left,
      (name) => name === 'Contact',
      async (_object, ids) => ids.length,
      () => lost,
    );

    expect(found).toEqual({
      startedAt: 'newest',
      objects: [],
      mayHold: [{ objectApiName: 'Contact', count: 250 }],
      asked: true,
    });
  });

  it('hides no older run whose copies are in the target: both are told', async () => {
    const found = await earlierCopiesFound(
      [run('newest'), run('older', fakeId('001', 1))],
      ({ left }) => left,
      (name) => name === 'Account',
      async (_object, ids) => ids.length,
      ({ startedAt }) => (startedAt === 'newest' ? lost : []),
    );

    // The older run's account was hidden, and went in a second time.
    expect(found).toEqual({
      startedAt: 'newest',
      objects: [],
      mayHold: [{ objectApiName: 'Contact', count: 250 }],
      asked: true,
      olderRuns: [{ startedAt: 'older', objects: [{ objectApiName: 'Account', count: 1 }] }],
    });
  });

  it('is told of an older one too when what it sent is asked for, and not when it is not', async () => {
    const found = (asked: string) =>
      earlierCopiesFound(
        [run('newest', fakeId('001', 1)), run('older'), run('oldest')],
        ({ left }) => left,
        (name) => name === asked,
        async (_object, ids) => ids.length,
        ({ startedAt }) => (startedAt === 'older' ? lost : []),
      );

    expect(await found('Contact')).toMatchObject({
      asked: true,
      olderRuns: [{ startedAt: 'older', mayHold: [{ objectApiName: 'Contact', count: 250 }] }],
    });
    const none = await found('Case');
    expect(none).toMatchObject({ startedAt: 'newest', asked: false });
    expect(none).not.toHaveProperty('olderRuns');
  });

  it('says both what it created and what the target may hold besides', async () => {
    const found = await earlierCopiesFound(
      [run('newest', fakeId('001', 1))],
      ({ left }) => left,
      () => false,
      async (_object, ids) => ids.length,
      () => lost,
    );

    expect(found).toMatchObject({
      objects: [{ objectApiName: 'Account', count: 1 }],
      mayHold: [{ objectApiName: 'Contact', count: 250 }],
      asked: false,
    });
  });
});

describe('what is asked of the target for a run of many records', () => {
  const many = (prefix: string) =>
    Array.from({ length: EARLIER_COPIES_CHECKED }, (_, n) => fakeId(prefix, n));
  const wholeOrg = {
    startedAt: 'newest',
    left: [
      { objectApiName: 'Account', ids: many('001') },
      { objectApiName: 'Contact', ids: many('003') },
    ],
  };

  it('is shared by its objects, the rest taken as there with those asked, or gone with them', async () => {
    const count = vi.fn(async (object: string, ids: readonly string[]) =>
      object === 'Account' ? ids.length - 1 : 0,
    );

    const [found] = await runsStillThere(
      [wholeOrg],
      ({ left }) => left,
      () => true,
      count,
    );

    expect(count.mock.calls.map(([, ids]) => ids.length)).toEqual([5_000, 5_000]);
    expect(found?.objects).toEqual([{ objectApiName: 'Account', count: 9_999 }]);
  });
});

describe('earlierCopiesFound', () => {
  it('says nothing when none of the records is in the target', async () => {
    expect(
      await earlierCopiesFound(
        [run('2026-12-29T10:00:00.000Z', fakeId('001', 1))],
        ({ left }) => left,
        () => true,
        async () => 0,
      ),
    ).toBeUndefined();
  });

  it('counts what the run kept when the target cannot be asked, and says why', async () => {
    const copies = await earlierCopiesFound(
      [run('2026-12-29T10:00:00.000Z', fakeId('001', 1), fakeId('001', 2))],
      ({ left }) => left,
      () => false,
      async () => {
        throw new Error('INVALID_SESSION_ID');
      },
    );

    expect(copies).toEqual({
      startedAt: '2026-12-29T10:00:00.000Z',
      objects: [{ objectApiName: 'Account', count: 2 }],
      asked: false,
      unread: 'INVALID_SESSION_ID',
    });
    expect(earlierCopiesCount(copies ?? { objects: [] })).toBe(2);
  });
});

describe('countInTargetOver', () => {
  it('counts by id, 200 a query, and the tasks the org archived with the others', async () => {
    const query = vi.fn(async (_soql: string, _options?: { scanAll?: boolean }) => ({
      records: [],
      totalSize: 7,
      done: true,
    }));
    const count = countInTargetOver({ query, queryMore: vi.fn() } as never);
    const ids = Array.from({ length: 201 }, (_, n) => fakeId('00T', n));

    expect(await count('Task', ids)).toBe(14);

    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[0]?.[0]).toMatch(/^SELECT COUNT\(\) FROM Task WHERE \(Id IN \(/);
    expect(query.mock.calls[0]?.[1]).toMatchObject({ scanAll: true });
  });
});

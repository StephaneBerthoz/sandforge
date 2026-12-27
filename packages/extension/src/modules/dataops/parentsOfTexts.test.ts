import { afterEach, describe, expect, it, vi } from 'vitest';
import { ParentsOfTexts, type ParentObject } from './parentsOfTexts.js';

type Row = Record<string, unknown>;

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** A run's parents: the cases and the contacts of an org, and what was asked of it. */
function parentsOf(
  over: Partial<ParentObject> = {},
  { asks, stopped = () => false }: { asks?: (id: string) => boolean; stopped?: () => boolean } = {},
) {
  const asked: string[][] = [];
  const tied: unknown[] = [];
  const taken: unknown[] = [];
  const refused: string[] = [];
  const open = vi.fn(async (objectApiName: string): Promise<ParentObject | undefined> =>
    objectApiName === 'User'
      ? undefined
      : {
          prefix: objectApiName === 'Case' ? '500' : '003',
          atOnce: 2,
          read: async (ids) => {
            asked.push([...ids]);
            return ids.map((Id) => ({ Id }));
          },
          take: (rows) => void taken.push(...rows.map(({ Id }) => Id)),
          ...over,
        },
  );
  const parents = new ParentsOfTexts(
    { tie: ({ Id }) => void tied.push(Id) },
    open,
    (objectApiName) => void refused.push(objectApiName),
    stopped,
    asks,
  );
  return { parents, open, asked, tied, taken, refused };
}

const PARENT = [{ field: 'ParentId', objects: ['Case'] }];
const comment = (n: number, parent: number): Row => ({
  Id: id('00a', n),
  ParentId: id('500', parent),
});

describe('ParentsOfTexts', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads each record the rows point at once, as many at a time as a request takes', async () => {
    const { parents, asked, tied, taken, open } = parentsOf();
    parents.note([{ Id: id('500', 1) }]);

    await parents.readFor(
      [1, 2, 2, 3, 4].map((parent, n) => comment(n, parent)),
      PARENT,
    );
    await parents.readFor([comment(9, 4), comment(10, 5)], PARENT);

    expect(asked).toEqual([[id('500', 2), id('500', 3)], [id('500', 4)], [id('500', 5)]]);
    // Their names, then what they point at, noted for the rows that point at them.
    expect(taken).toEqual([2, 3, 4, 5].map((n) => id('500', n)));
    expect(tied).toEqual([1, 2, 3, 4, 5].map((n) => id('500', n)));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('reads again no parent among the rows the run holds, those without a text included', async () => {
    const { parents, asked } = parentsOf();
    const child = { Id: id('500', 1), ParentId: id('500', 2) };
    const withoutAText = { Id: id('500', 2), ParentId: id('500', 3) };

    await parents.readFor([child], PARENT, [child, withoutAText]);
    expect(asked).toEqual([]);

    // Of rows that are all the run holds, it is one to read.
    await parents.readFor([child], PARENT);
    expect(asked).toEqual([[id('500', 2)]]);
  });

  it('tells by its prefix which of the objects a lookup names a record is of', async () => {
    const { parents, asked } = parentsOf();
    await parents.readFor(
      [
        { Id: id('00T', 1), WhatId: id('500', 1) },
        { Id: id('00T', 2), WhatId: id('003', 1) },
        { Id: id('00T', 3), WhatId: id('006', 1) },
        { Id: id('00T', 4), WhatId: null },
      ],
      [{ field: 'WhatId', objects: ['Case', 'Contact', 'User'] }],
    );

    expect(asked).toEqual([[id('500', 1)], [id('003', 1)]]);
  });

  it('reads no record that is one of the rows, nor one the run does not ask for', async () => {
    const own = parentsOf();
    await own.parents.readFor(
      [1, 2].map((n) => ({ Id: id('500', n), ParentId: id('500', 1) })),
      PARENT,
    );
    expect(own.asked).toEqual([]);

    const some = parentsOf({}, { asks: (each) => each === id('500', 2) });
    await some.parents.readFor([comment(1, 1), comment(2, 2)], PARENT);
    expect(some.asked).toEqual([[id('500', 2)]]);
  });

  it('asks again a read the connection dropped, and no more an object the source refused, which it says', async () => {
    vi.useFakeTimers();
    const read = vi.fn(async (ids: readonly string[]) => ids.map((Id) => ({ Id })));
    read.mockRejectedValueOnce(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }));
    const again = parentsOf({ read });
    const reading = again.parents.readFor([comment(1, 1)], PARENT);
    await vi.runAllTimersAsync();
    await reading;
    expect(read).toHaveBeenCalledTimes(2);
    expect(again.refused).toEqual([]);

    const no = vi.fn(async () =>
      Promise.reject(Object.assign(new Error('No such column'), { errorCode: 'INVALID_FIELD' })),
    );
    const bad = parentsOf({ read: no });
    await bad.parents.readFor([comment(1, 1), comment(2, 2), comment(3, 3)], PARENT);
    await bad.parents.readFor([comment(4, 4)], PARENT);
    expect(no).toHaveBeenCalledTimes(1);
    expect(bad.refused).toEqual(['Case']);
  });

  it('says a record the source left out of its answer, once, and none another object of the lookup answered for', async () => {
    const seen = vi.fn(async (ids: readonly string[]) =>
      ids.filter((each) => each !== id('500', 2)).map((Id) => ({ Id })),
    );
    const one = parentsOf({ read: seen });
    await one.parents.readFor([comment(1, 1)], PARENT);
    expect(one.refused).toEqual([]);
    await one.parents.readFor([comment(2, 2), comment(3, 3)], PARENT);
    await one.parents.readFor([comment(4, 2)], PARENT);
    expect(one.refused).toEqual(['Case']);
    expect(one.tied).toEqual([id('500', 1), id('500', 3)]);

    // No prefix says of which object it is: both are asked, and the case answers.
    const read = vi.fn(async (ids: readonly string[]) => ids.map((Id) => ({ Id })));
    read.mockResolvedValueOnce([]);
    const either = parentsOf({ prefix: null, read });
    await either.parents.readFor(
      [{ Id: id('00T', 1), WhatId: id('500', 1) }],
      [{ field: 'WhatId', objects: ['Contact', 'Case'] }],
    );
    expect(read).toHaveBeenCalledTimes(2);
    expect(either.refused).toEqual([]);
  });

  it('reads nothing once the run is stopped', async () => {
    const { parents, asked } = parentsOf({}, { stopped: () => true });
    await parents.readFor([comment(1, 1)], PARENT);
    expect(asked).toEqual([]);
  });
});

import { describe, expect, it, vi } from 'vitest';

import { withUserNames } from './residualNames.js';

const GRACE = '005000000000003AAA';
const NINA = '005000000000004AAA';

/** An org whose users are `names`, by Id. */
const orgOf = (names: Record<string, string>) => ({
  query: vi.fn(async (_soql: string) => {
    const records = Object.entries(names).map(([Id, Name]) => ({ Id, Name }));
    return { totalSize: records.length, done: true, records };
  }),
});

describe('withUserNames', () => {
  it('names each user from what is known already, and asks the org nothing then', async () => {
    const org = orgOf({});

    const named = await withUserNames(
      org,
      [{ by: GRACE, count: 1 }, { by: NINA.slice(0, 15), count: 2 }, { count: 3 }],
      { [GRACE]: 'Grace Tester' },
      { [NINA]: 'Nina Other' },
    );

    expect(named).toEqual([
      { by: GRACE, byName: 'Grace Tester', count: 1 },
      { by: NINA.slice(0, 15), byName: 'Nina Other', count: 2 },
      { count: 3 },
    ]);
    expect(org.query).not.toHaveBeenCalled();
  });

  it('reads the names it lacks from the org, once', async () => {
    const org = orgOf({ [NINA]: 'Nina Other' });

    const named = await withUserNames(org, [{ by: NINA }, { by: NINA }, { by: GRACE }], {
      [GRACE]: 'Grace Tester',
    });

    expect(named.map(({ byName }) => byName)).toEqual(['Nina Other', 'Nina Other', 'Grace Tester']);
    expect(org.query).toHaveBeenCalledTimes(1);
  });

  it('leaves a user the org does not name, or whose name cannot be read, by their Id', async () => {
    const failing = {
      query: vi.fn((_soql: string) => Promise.reject(new Error('INSUFFICIENT_ACCESS'))),
    };

    expect(await withUserNames(orgOf({}), [{ by: GRACE }], undefined)).toEqual([{ by: GRACE }]);
    expect(await withUserNames(failing, [{ by: GRACE }])).toEqual([{ by: GRACE }]);
  });
});

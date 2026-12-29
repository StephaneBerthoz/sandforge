import { describe, expect, it } from 'vitest';

import { RequestTally } from '../../core/connection/requestTally.js';
import { sharingBound } from './boundOfBothOrgs.js';

describe('sharingBound', () => {
  it('gives each org half of what the command left of its bound, the odd one to the target', async () => {
    const shares = await sharingBound({ most: 40, already: 9 }, ({ source, target }) =>
      Promise.resolve([source.most, target.most]),
    );

    expect(shares).toEqual([15, 16]);
    expect(
      await sharingBound({ most: 5, already: 9 }, ({ source, target }) =>
        Promise.resolve([source.has(1), target.has(1)]),
      ),
    ).toEqual([false, false]);
  });

  it('holds what an org was sent, counted where it is, and the statements asked otherwise', async () => {
    const source = new RequestTally();
    source.add(3);

    await sharingBound({ most: 8, tallies: { source, target: new RequestTally() } }, (shares) => {
      expect(shares.source.sent()).toBe(3);
      expect(shares.source.has(1)).toBe(true);
      expect(shares.source.has(2)).toBe(false);
      return Promise.resolve();
    });
    await sharingBound({ most: 4 }, ({ target }) => {
      target.ask();
      expect(target.sent()).toBe(1);
      expect(target.has(1)).toBe(true);
      expect(target.has(2)).toBe(false);
      return Promise.resolve();
    });
  });

  it('holds the connections it counts no more once the verification is over, failed or not', async () => {
    const target = new RequestTally();
    const tallies = { source: new RequestTally(), target };
    const conn = {
      instanceUrl: 'https://example.my.salesforce.com',
      request: () => Promise.resolve('answered'),
    } as unknown as Parameters<RequestTally['count']>[0];
    target.count(conn);

    await expect(
      sharingBound({ most: 0, tallies }, async () => {
        await conn.request('/services/data/v66.0/limits');
      }),
    ).rejects.toThrow('not sent: it would go past the 0 requests');

    await expect(conn.request('/services/data/v66.0/limits')).resolves.toBe('answered');
  });
});

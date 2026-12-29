import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import {
  COLLEAGUE,
  PICKED,
  PREVIEWED,
  SINCE,
  T0,
  account,
  baseRecords,
  clock,
  contact,
  liveIds,
  opportunity,
  removeTaken,
  request,
  resultOf,
  rewound,
  taken,
  type Taken,
} from '../../test/rewindTestOrg.js';
import { paced } from '../../test/runnerPace.js';
import { previewCheckpoint } from './previewCheckpoint.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A rewind that deletes an account under which more hangs than one read of the
 * org takes. Live, one that carried 2,000 opportunities outside the checkpoint
 * was announced deleted with them, then kept, its records said to be ones the
 * rewind did not delete; at 1,999 all of it went.
 */

beforeEach(() => {
  clock.now = T0;
});

afterEach(() => {
  removeTaken();
  vi.mocked(getJsforceConnection).mockReset();
});

/** A checkpoint of accounts and contacts, then the accounts `under` names, each with that many opportunities. */
async function accountsWithDeals(under: readonly number[]): Promise<Taken> {
  const t = await taken(baseRecords, undefined, ['Account', 'Contact']);
  clock.now = SINCE;
  let made = 100;
  under.forEach((deals, n) => {
    t.org.add('Account', { Id: account(10 + n), Name: 'Made since', LastModifiedById: COLLEAGUE });
    for (let deal = 0; deal < deals; deal++) {
      t.org.add('Opportunity', {
        Id: opportunity(made++),
        Name: 'Made since',
        AccountId: account(10 + n),
        LastModifiedById: COLLEAGUE,
      });
    }
  });
  return t;
}

/** The rewind of `t`, what it deletes outside the checkpoint accepted, with what its preview estimated. */
async function rewind(t: Taken) {
  clock.now = PREVIEWED;
  const preview = await previewCheckpoint(
    { org: t.org, store: t.store },
    { ...request(t), acceptOutside: true, reusesPreview: true },
  );
  if (!preview.previewed) throw new Error(preview.refusal.message);
  const result = resultOf(
    await rewound(t, preview.diff.previewId, {
      request: { acceptOutside: true, acceptNoUndo: true, reusesPreview: preview.diff },
    }),
  );
  return { preview, result };
}

describe('a rewind that deletes an account under which more hangs than one read takes', () => {
  it.each([
    ['one account and 1,999 opportunities', [1_999]],
    ['one account and 2,000 opportunities', [2_000]],
    ['one account and 10,000 opportunities', [10_000]],
    ['an account of 2,000 opportunities beside one of four', [2_000, 4]],
    ['200 accounts of ten opportunities each', Array.from({ length: 200 }, () => 10)],
  ])(
    'deletes it with them, as its preview says, and sends no more than its estimate: %s',
    async (_name, under) => {
      const t = await accountsWithDeals(under);
      const deals = under.reduce((sum, count) => sum + count, 0);

      const { preview, result } = await rewind(t);

      expect(
        preview.diff.objects.find((object) => object.objectApiName === 'Account')?.outside,
      ).toEqual([{ objectApiName: 'Opportunity', count: deals, parents: under.length }]);
      expect(result.residual).toEqual([]);
      expect(result.status).toBe('success');
      expect(result.deleted).toEqual([
        expect.objectContaining({
          objectApiName: 'Account',
          deleted: under.length,
          keptDependents: 0,
        }),
      ]);
      expect(result.outsideWent).toEqual({ Opportunity: deals });
      expect(t.org.all('Opportunity').map((row) => row.Id)).toEqual([opportunity(1)]);
      expect(preview.estimate.apiRequests).toBeGreaterThanOrEqual(result.apiRequests.used);
      // What it says it sends stays near what it sends.
      expect(preview.estimate.apiRequests - result.apiRequests.used).toBeLessThanOrEqual(3);
    },
    paced(120_000),
  );

  it(
    'deletes it with 2,100 contacts of the checkpoint’s own objects made since, which go with it',
    async () => {
      const t = await taken(baseRecords, undefined, PICKED);
      clock.now = SINCE;
      t.org.add('Account', { Id: account(10), Name: 'Made since', LastModifiedById: COLLEAGUE });
      for (let n = 0; n < 2_100; n++) {
        t.org.add('Contact', {
          Id: contact(100 + n),
          LastName: 'Made since',
          AccountId: account(10),
          LastModifiedById: COLLEAGUE,
        });
      }

      const { preview, result } = await rewind(t);

      expect(result.residual).toEqual([]);
      expect(result.status).toBe('success');
      expect(t.org.all('Contact')).toHaveLength(3);
      expect(preview.estimate.apiRequests).toBeGreaterThanOrEqual(result.apiRequests.used);
    },
    paced(120_000),
  );

  it(
    'keeps it, and says the org did not give all that hangs from it, when a page of its 2,500 opportunities is refused',
    async () => {
      const t = await accountsWithDeals([2_500]);
      clock.now = PREVIEWED;
      const preview = await previewCheckpoint(
        { org: t.org, store: t.store },
        { ...request(t), acceptOutside: true, reusesPreview: true },
      );
      if (!preview.previewed) throw new Error(preview.refusal.message);
      const read = t.org.query.bind(t.org);
      let refused = 0;
      // The org gives the first page of what hangs from the account, then no more.
      t.org.query = (soql, options) => {
        if (/ FROM Opportunity WHERE AccountId IN .* AND Id > /.test(soql)) {
          refused++;
          return Promise.reject(
            new Error('QUERY_TIMEOUT: Your query request was running too long.'),
          );
        }
        return read(soql, options);
      };

      const result = resultOf(
        await rewound(t, preview.diff.previewId, {
          request: { acceptOutside: true, acceptNoUndo: true, reusesPreview: preview.diff },
        }),
      );

      expect(refused).toBeGreaterThan(0);
      expect(t.org.all('Account').map((row) => row.Id)).toContain(account(10));
      expect(t.org.all('Opportunity')).toHaveLength(2_501);
      const said = JSON.stringify(result.residual);
      expect(said).toContain('did not give all the Opportunity records that hang from them');
      expect(said).toContain('QUERY_TIMEOUT');
      expect(said).not.toContain('records it does not delete hang from it');
    },
    paced(120_000),
  );

  it(
    'says of the accounts it keeps that a record holds them or that what hangs from them could not all be read, when both kept some',
    async () => {
      const t = await accountsWithDeals([2_500, 1]);
      clock.now = PREVIEWED;
      const preview = await previewCheckpoint(
        { org: t.org, store: t.store },
        { ...request(t), acceptOutside: true, reusesPreview: true },
      );
      if (!preview.previewed) throw new Error(preview.refusal.message);
      const read = t.org.query.bind(t.org);
      t.org.query = (soql, options) =>
        / FROM Opportunity WHERE AccountId IN .* AND Id > /.test(soql)
          ? Promise.reject(new Error('QUERY_TIMEOUT: Your query request was running too long.'))
          : read(soql, options);

      const result = resultOf(
        await rewound(t, preview.diff.previewId, {
          request: { acceptOutside: true, acceptNoUndo: true, reusesPreview: preview.diff },
          deps: {
            onProgress: ({ phase }) => {
              // On the first page by its id, under the second account.
              if (phase !== 'deleting' || liveIds(t.org, 'Opportunity').includes(opportunity(50)))
                return;
              t.org.add('Opportunity', {
                Id: opportunity(50),
                Name: 'Made during the rewind',
                AccountId: account(11),
                CreatedById: COLLEAGUE,
                LastModifiedById: COLLEAGUE,
              });
            },
          },
        }),
      );

      expect(result.deleted).toEqual([
        expect.objectContaining({
          objectApiName: 'Account',
          keptDependents: 2,
          heldBy: ['Opportunity'],
          heldUnread: 1,
        }),
      ]);
      expect(result.residual.filter(({ objectApiName }) => objectApiName === 'Account')).toEqual([
        {
          objectApiName: 'Account',
          reason: 'kept',
          count: 2,
          ids: [account(10), account(11)],
          message:
            'Kept: records it does not delete hang from it (Opportunity), or what hangs from it ' +
            'could not all be read, and its deletion would delete them too.',
        },
      ]);
    },
    paced(120_000),
  );
});

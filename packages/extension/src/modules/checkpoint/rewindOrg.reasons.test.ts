import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RewindResidual } from '@sandforge/shared';

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import {
  COLLEAGUE,
  SINCE,
  T0,
  account,
  clock,
  contact,
  id,
  opportunity,
  previewed,
  removeTaken,
  resultOf,
  rewound,
  taken,
  type RewindTestOrg,
  type Taken,
} from '../../test/rewindTestOrg.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The records a rewind leaves because the org refused them whole, on the
 * memory org the bricks run on: each named with what the org answered of it.
 * The first answer of an object was said of all its records, and a person
 * went to correct on one what the org had refused another for.
 */

beforeEach(() => {
  clock.now = T0;
});

afterEach(() => {
  removeTaken();
  vi.mocked(getJsforceConnection).mockReset();
});

const LOCKED = 'UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record';
const RULE = 'FIELD_CUSTOM_VALIDATION_EXCEPTION: A phone is required';

const saveError = (words: string): { statusCode: string; message: string } => {
  const [statusCode, ...message] = words.split(': ');
  return { statusCode, message: message.join(': ') };
};

/** What the rewind named of an object as refused: the records, and why. */
const refusedOf = (residual: readonly RewindResidual[], object: string): Record<string, string[]> =>
  Object.fromEntries(
    residual
      .filter(({ objectApiName, reason }) => objectApiName === object && reason === 'refused')
      .map(({ ids, message }) => [message ?? '', ids]),
  );

/** What is left of the checkpoint once the org was changed, and refused what it is told to. */
async function leftOf(
  change: (org: RewindTestOrg, t: Taken) => void,
  asked: Parameters<typeof rewound>[2] = {},
): Promise<readonly RewindResidual[]> {
  const t = await taken();
  clock.now = SINCE;
  change(t.org, t);
  const { residual } = resultOf(await rewound(t, (await previewed(t)).previewId, asked));
  return residual;
}

describe('the records the org refused a rewind whole, each for a reason of its own', () => {
  it('names those it would not give their values back with what it said of each', async () => {
    const residual = await leftOf((org) => {
      for (const n of [1, 2]) {
        org.edit('Contact', contact(n), { LastName: `Renamed ${n}` }, COLLEAGUE);
      }
      org.refuseUpdate.set(contact(1), saveError(LOCKED));
      org.refuseUpdate.set(contact(2), saveError(RULE));
    });

    expect(refusedOf(residual, 'Contact')).toEqual({
      [LOCKED]: [contact(1)],
      [RULE]: [contact(2)],
    });
  });

  it('names those it would not delete with what it said of each', async () => {
    const [first, second] = [id('003', 71), id('003', 72)];
    const residual = await leftOf((org) => {
      for (const [n, made] of [first, second].entries()) {
        org.add('Contact', { Id: made, LastName: `New ${n}` });
      }
      org.refuse.set(first, 'It is named by an approval');
      org.refuse.set(second, 'A package holds it');
    });

    const refused = refusedOf(residual, 'Contact');
    expect(Object.values(refused)).toEqual([[first], [second]]);
    expect(Object.keys(refused)).toEqual([
      expect.stringMatching(
        /^Refused again once the rest had gone\. DELETE_FAILED: It is named by an approval$/,
      ),
      expect.stringMatching(
        /^Refused again once the rest had gone\. DELETE_FAILED: A package holds it$/,
      ),
    ]);
  });

  it('names those it would not make again with what it said of each', async () => {
    const residual = await leftOf(
      (org) => {
        org.trash('Account', account(2), COLLEAGUE);
        org.purge(account(2));
        org.refuseCreate = (objectApiName, record) =>
          objectApiName !== 'Contact'
            ? undefined
            : saveError(record.LastName === 'Two' ? RULE : LOCKED);
      },
      { request: { acceptRecreate: true } },
    );

    const refused = refusedOf(residual, 'Contact');
    expect(refused[RULE]).toEqual([contact(2)]);
    expect(refused[LOCKED]).toHaveLength(1);
  });

  it('names those it would not bring back from the recycle bin with what it said of each', async () => {
    const said: Record<string, string> = { [contact(1)]: LOCKED, [contact(2)]: RULE };
    const residual = await leftOf(
      (org) => {
        for (const n of [1, 2]) org.trash('Contact', contact(n), COLLEAGUE);
      },
      {
        deps: {
          undelete: async (ids: string[]) =>
            ids.map((each) => ({
              id: each,
              success: false,
              errors: [saveError(said[`${each.slice(0, 15)}AAA`])],
            })),
        },
      },
    );

    expect(refusedOf(residual, 'Contact')).toEqual({
      [LOCKED]: [contact(1)],
      [RULE]: [contact(2)],
    });
  });

  it('names one it kept for a record that stays as kept, beside one the org refused', async () => {
    const [refused, holding] = [id('001', 71), id('001', 72)];
    const residual = await leftOf((org) => {
      org.add('Account', { Id: refused, Name: 'Held by a package' });
      org.add('Account', { Id: holding, Name: 'Holds a deal' });
      org.edit('Opportunity', opportunity(1), { AccountId: holding }, COLLEAGUE);
      // The deal stays where the colleague put it: a delete of that account would take it along.
      org.refuseUpdate.set(opportunity(1), saveError(LOCKED));
      org.refuse.set(refused, 'A package holds it');
    });

    expect(refusedOf(residual, 'Account')).toEqual({
      'Refused again once the rest had gone. DELETE_FAILED: A package holds it': [refused],
    });
    expect(residual).toContainEqual(
      expect.objectContaining({
        objectApiName: 'Account',
        reason: 'kept',
        ids: [holding],
        message: expect.stringContaining('hang from it (Opportunity)'),
      }),
    );
  });
});

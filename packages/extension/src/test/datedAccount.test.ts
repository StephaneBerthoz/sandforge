import { describe, expect, it, vi } from 'vitest';
import { DATED_ACCOUNT, DATED_LINE, DATED_ORG, datesKept, withDatedAccount } from './datedAccount';
import { othersNotedIn } from '../modules/forge/storageWritten';

const DATES = 'SELECT Id, LastModifiedDate, LastModifiedById FROM Account WHERE Id IN';

describe('an org whose account every write dates anew', () => {
  const dateOf = async (connection: object): Promise<unknown> => {
    const { query } = connection as { query: (soql: string) => Promise<{ records: unknown[] }> };
    return (await query(`${DATES} ('${DATED_ACCOUNT}')`)).records;
  };

  it('dates it at a record write and at a file’s, and hands every call on', async () => {
    const create = vi.fn(async () => [{ success: true }]);
    const request = vi.fn(async () => ({ id: 'x' }));
    const org = withDatedAccount({
      sobject: () => ({ create }),
      request,
      query: async () => ({ records: ['its own'] }),
    });
    const was = [
      { Id: DATED_ACCOUNT, LastModifiedDate: DATED_LINE.was, LastModifiedById: DATED_LINE.wasBy },
    ];
    const now = [{ ...was[0], LastModifiedDate: DATED_LINE.now }];

    expect(await dateOf(org)).toEqual(was);
    await org.request();
    expect(await dateOf(org)).toEqual(was);
    await org.sobject().create();
    expect(create).toHaveBeenCalledTimes(1);
    expect(await dateOf(org)).toEqual(now);
    expect(await org.query()).toEqual({ records: ['its own'] });

    const files = withDatedAccount({ request });
    await (files.request as (asked: object) => Promise<unknown>)({ method: 'POST' });
    expect(await dateOf(files)).toEqual(now);
  });

  it('says the rows written were saved as it was dated, under it', async () => {
    const org = withDatedAccount({ sobject: () => ({ create: async () => [] }) });
    const { query, sobject } = org as unknown as {
      query: (soql: string) => Promise<{ records: unknown[] }>;
      sobject: () => { create: () => Promise<unknown> };
    };
    await sobject().create();

    const rows = 'SELECT Id, CreatedDate, LastModifiedDate, AccountId FROM Contact WHERE Id IN';
    expect((await query(`${rows} ('003000000000001AAA')`)).records).toEqual([
      {
        Id: '003000000000001AAA',
        CreatedDate: DATED_LINE.now,
        LastModifiedDate: DATED_LINE.now,
        AccountId: DATED_ACCOUNT,
      },
    ]);
  });

  it('is one another run wrote to, with no date kept yet', () => {
    withDatedAccount({});
    expect(othersNotedIn(DATED_ORG, 'mine').objects.has('Account')).toBe(true);
    expect(datesKept()).toEqual([]);
  });
});

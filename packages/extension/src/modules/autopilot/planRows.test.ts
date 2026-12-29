import { describe, expect, it } from 'vitest';
import { fitConnection, fitOrg } from '../../test/fitOrg';
import { planRowsOf, ROWS_READ_AHEAD } from './planRows.js';

const id = (n: number): string => `001${String(n).padStart(12, '0')}AAA`;
const ACCOUNTS = Array.from({ length: 450 }, (_, n) => ({ Id: id(n + 1), Name: `A${n + 1}` }));

describe('planRowsOf', () => {
  it('reads the first records by Id a table is copied to, each request counted', async () => {
    const source = fitConnection(fitOrg({ Account: ACCOUNTS }));
    const rows = planRowsOf(source.conn, {
      recordCounts: new Map([['Account', 3]]),
      parentIds: new Map(),
    });

    const read = await rows.rowsOf('Account', ['Name']);

    expect(read.map((row) => row['Id'])).toEqual([id(1), id(2), id(3)]);
    expect(rows.requests()).toBe(1);
    expect(rows.requests()).toBe(source.total());
  });

  it('reads by their ids the parents a plan copies, two hundred a request', async () => {
    const source = fitConnection(fitOrg({ Account: ACCOUNTS }));
    const ids = ACCOUNTS.slice(0, 401).map((row) => row.Id);
    const rows = planRowsOf(source.conn, {
      recordCounts: new Map([['Account', ids.length]]),
      parentIds: new Map([['Account', ids]]),
    });

    expect(await rows.rowsOf('Account', [])).toHaveLength(401);
    expect(rows.requests()).toBe(3);
  });

  it('reads nothing of an object past its bound, and says so', async () => {
    const source = fitConnection(fitOrg({ Account: ACCOUNTS }));
    const rows = planRowsOf(source.conn, {
      recordCounts: new Map([['Account', ROWS_READ_AHEAD + 1]]),
      parentIds: new Map(),
    });

    await expect(rows.rowsOf('Account', ['Name'])).rejects.toThrow(
      '50001 records, more than the 50000 read for it',
    );
    expect(source.total()).toBe(0);
  });
});

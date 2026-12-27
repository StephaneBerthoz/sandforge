import { describe, expect, it, vi } from 'vitest';

import { articleReads, isArticleFilterRefusal, isArticleVersionObject } from './articleReads.js';

/** What an org that reads versions by their ids or one status answers any other statement. */
const REFUSAL = Object.assign(
  new Error(
    'Implementation restriction: When querying or searching the Knowledge__kav object, you must ' +
      "filter using the following syntax: Id = [single ID], Id IN [list of ID's] or " +
      'PublishStatus = [status]. In addition PublishStatus is only permitted in a top-level AND ' +
      'condition.',
  ),
  { errorCode: 'MALFORMED_QUERY' },
);

type Row = Record<string, unknown>;
interface Page {
  totalSize: number;
  done: boolean;
  nextRecordsUrl?: string;
  records: Row[];
}

/**
 * An org's reads: `rows` of each status, `perPage` at a time, a statement
 * that names no status refused as such an org refuses it. It reads a status
 * at the top of the condition alone, and an order by Id with its limit.
 */
function org(rows: Partial<Record<string, readonly string[]>>, perPage = 2) {
  const asked: string[] = [];
  const cursors = new Map<string, Row[]>();
  const page = (left: Row[], totalSize: number): Page => {
    if (left.length <= perPage) return { totalSize, done: true, records: left };
    const nextRecordsUrl = `/query/01g${cursors.size}`;
    cursors.set(nextRecordsUrl, left.slice(perPage));
    return { totalSize, done: false, nextRecordsUrl, records: left.slice(0, perPage) };
  };
  return {
    asked,
    query: vi.fn(async (soql: string, _options?: Record<string, unknown>): Promise<Page> => {
      asked.push(soql);
      const status = / WHERE PublishStatus = '(\w+)'(?: AND \(.*\))?(?: ORDER| LIMIT|$)/.exec(soql);
      if (status === null) throw REFUSAL;
      let found = (rows[status[1]] ?? []).map((Id): Row => ({ Id }));
      const past = /\bId > '(\w+)'/.exec(soql)?.[1];
      if (past !== undefined) found = found.filter(({ Id }) => String(Id) > past);
      if (/^SELECT COUNT\(\)/.test(soql))
        return { totalSize: found.length, done: true, records: [] };
      if (/ ORDER BY Id/.test(soql)) found.sort((a, b) => (String(a.Id) < String(b.Id) ? -1 : 1));
      if (/ ORDER BY Id DESC/.test(soql)) found.reverse();
      const limit = / LIMIT (\d+)$/.exec(soql)?.[1];
      if (limit !== undefined) found = found.slice(0, Number(limit));
      return page(found, found.length);
    }),
    queryMore: vi.fn(async (locator: string): Promise<Page> => page(cursors.get(locator) ?? [], 0)),
  };
}

/** Every id a statement gives, its pages followed as every read of the product follows them. */
async function idsOf(
  conn: Pick<ReturnType<typeof org>, 'query' | 'queryMore'>,
  soql: string,
): Promise<unknown[]> {
  let page = await conn.query(soql);
  const ids = page.records.map(({ Id }) => Id);
  while (!page.done && page.nextRecordsUrl) {
    page = await conn.queryMore(page.nextRecordsUrl);
    ids.push(...page.records.map(({ Id }) => Id));
  }
  return ids;
}

describe('isArticleVersionObject', () => {
  it('is the version object of a Knowledge base, never its article', () => {
    expect(['Knowledge__kav', 'FAQ__KAV'].every(isArticleVersionObject)).toBe(true);
    expect(['Knowledge__ka', 'Account', 'Kav__c'].some(isArticleVersionObject)).toBe(false);
  });
});

describe('isArticleFilterRefusal', () => {
  it('tells the org’s refusal of a read by no id and no status from any other', () => {
    expect(isArticleFilterRefusal(REFUSAL)).toBe(true);
    expect(isArticleFilterRefusal(REFUSAL.message)).toBe(true);
    expect(isArticleFilterRefusal(new Error('INVALID_FIELD: No such column PublishStatus'))).toBe(
      false,
    );
    expect(
      isArticleFilterRefusal(
        'Implementation restriction: When filtering by isLatestVersion=false, you also filter by ' +
          "PublishStatus = 'archived'",
      ),
    ).toBe(false);
  });
});

describe('articleReads', () => {
  it('reads every version a status at a time where the org refuses the statement, page after page', async () => {
    const conn = org({ Draft: ['a1', 'a2', 'a3'], Online: ['b1', 'b2', 'b3', 'b4', 'b5'] });

    const first = await articleReads(conn).query('SELECT Id FROM Knowledge__kav');
    expect(first.totalSize).toBe(8);
    await expect(idsOf(articleReads(conn), 'SELECT Id FROM Knowledge__kav')).resolves.toEqual([
      'a1',
      'a2',
      'a3',
      'b1',
      'b2',
      'b3',
      'b4',
      'b5',
    ]);
    // Refused once, the org is not asked the statement again.
    expect(conn.asked.filter((soql) => !soql.includes('PublishStatus'))).toHaveLength(1);
  });

  it('counts the versions of every status', async () => {
    const conn = org({ Draft: ['a1'], Online: ['b1', 'b2'], Archived: ['c1'] });

    const { totalSize } = await articleReads(conn).query('SELECT COUNT() FROM Knowledge__kav');

    expect(totalSize).toBe(4);
  });

  it('keeps the condition as one, past the status the org takes at the top alone', async () => {
    const conn = org({});

    await articleReads(conn).query(
      "SELECT Id FROM Knowledge__kav WHERE Title = 'a' OR Title = 'b' ORDER BY Id LIMIT 5",
    );

    expect(conn.asked[1]).toBe(
      "SELECT Id FROM Knowledge__kav WHERE PublishStatus = 'Draft' AND (Title = 'a' OR Title = " +
        "'b') ORDER BY Id LIMIT 5",
    );
  });

  it('sends as it is written a statement that names ids or a status, whatever the org refused before', async () => {
    const query = vi.fn(async (soql: string): Promise<Page> => {
      if (!/ WHERE (?:Id IN|PublishStatus =) /.test(soql)) throw REFUSAL;
      return { totalSize: 0, done: true, records: [] };
    });
    const reads = articleReads({ query });
    await reads.query('SELECT COUNT() FROM Knowledge__kav');
    query.mockClear();

    const byIds = "SELECT Id FROM Knowledge__kav WHERE Id IN ('b1')";
    const online = "SELECT Id FROM Knowledge__kav WHERE PublishStatus = 'Online' AND Title = 'a'";
    await reads.query(byIds);
    await reads.query(online);

    expect(query.mock.calls).toEqual([[byIds], [online]]);
  });

  it('holds an order and its limit over the statuses together, so that a read by Id goes on past its last row', async () => {
    const conn = org({ Draft: ['a1', 'a5', 'a7'], Online: ['a2', 'a3', 'a4'], Archived: ['a6'] });
    const reads = articleReads(conn);

    const read = await reads.query('SELECT Id FROM Knowledge__kav ORDER BY Id LIMIT 3');
    const next = await reads.query(
      "SELECT Id FROM Knowledge__kav WHERE Id > 'a3' ORDER BY Id LIMIT 3",
    );
    const last = await reads.query('SELECT Id FROM Knowledge__kav ORDER BY Id DESC LIMIT 1');

    expect(read).toMatchObject({ done: true, records: [{ Id: 'a1' }, { Id: 'a2' }, { Id: 'a3' }] });
    expect(next.records).toEqual([{ Id: 'a4' }, { Id: 'a5' }, { Id: 'a6' }]);
    expect(last.records).toEqual([{ Id: 'a7' }]);
  });

  it('gives once a version published while the statuses are read', async () => {
    const conn = org({ Draft: ['a1', 'a2'], Online: ['a2', 'b1'] });

    await expect(idsOf(articleReads(conn), 'SELECT Id FROM Knowledge__kav')).resolves.toEqual([
      'a1',
      'a2',
      'b1',
    ]);
  });

  it('goes on with the next status after a page that failed is asked again', async () => {
    const conn = org({ Draft: ['a1', 'a2', 'a3'], Online: ['b1'] });
    const reads = articleReads(conn);
    const first = await reads.query('SELECT Id FROM Knowledge__kav');
    conn.queryMore.mockRejectedValueOnce(new Error('socket hang up'));

    await expect(reads.queryMore(first.nextRecordsUrl ?? '')).rejects.toThrow('socket hang up');
    const again = await reads.queryMore(first.nextRecordsUrl ?? '');
    const last = await reads.queryMore(again.nextRecordsUrl ?? '');

    expect(again.records).toEqual([{ Id: 'a3' }]);
    expect(last).toMatchObject({ done: true, records: [{ Id: 'b1' }] });
  });

  it('answers as the org does where it takes the statement: one request, its options with it', async () => {
    const page: Page = { totalSize: 1, done: true, records: [{ Id: 'a1' }] };
    const query = vi.fn(async (_soql: string, _options?: Record<string, unknown>) => page);

    await expect(
      articleReads({ query }).query('SELECT Id FROM Knowledge__kav', { scanAll: true }),
    ).resolves.toBe(page);
    await articleReads({ query }).query('SELECT Id FROM Account');

    expect(query.mock.calls).toEqual([
      ['SELECT Id FROM Knowledge__kav', { scanAll: true }],
      ['SELECT Id FROM Account'],
    ]);
  });

  it('leaves to the caller a statement it cannot put back together, and any other refusal', async () => {
    const conn = org({ Online: ['b1'] });
    for (const soql of [
      'SELECT Title k, COUNT(Id) n FROM Knowledge__kav GROUP BY Title',
      'SELECT Id FROM Knowledge__kav ORDER BY Title',
      'SELECT Id FROM Knowledge__kav ORDER BY Title, Id LIMIT 5',
    ]) {
      await expect(articleReads(conn).query(soql)).rejects.toBe(REFUSAL);
    }
    expect(conn.asked).toHaveLength(3);

    const down = new Error('REQUEST_LIMIT_EXCEEDED');
    const query = vi.fn(async (_soql: string): Promise<Page> => Promise.reject(down));
    await expect(articleReads({ query }).query('SELECT Id FROM Knowledge__kav')).rejects.toBe(down);
    expect(query).toHaveBeenCalledTimes(1);
  });
});

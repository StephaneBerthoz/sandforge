import { describe, expect, it, vi } from 'vitest';

import type { PagedReads } from '../../core/common/soqlQueryHelper.js';
import { idPage, maskingPage, pageEnd, rowsOfTheRun } from './maskingPages.js';

const idOf = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;

/** An org that answers every statement with these records, and keeps what it was asked. */
function orgOf(records: Array<Record<string, unknown>>): {
  conn: PagedReads;
  query: ReturnType<typeof vi.fn>;
} {
  const query = vi.fn(async () => ({ records, done: true, totalSize: records.length }));
  return { conn: { query, queryMore: vi.fn() } as unknown as PagedReads, query };
}

describe('maskingPage', () => {
  it('reads the first records by Id, past the last one of the page before, under the filter', async () => {
    const { conn, query } = orgOf([{ Id: idOf(1) }]);

    await maskingPage(conn, 'Contact', 'Id, Email', 2, undefined);
    await maskingPage(conn, 'Contact', 'Id, Email', 2, idOf(1), "Email != null OR Name = 'A'");

    expect(query.mock.calls.map(([soql]: unknown[]) => soql)).toEqual([
      'SELECT Id, Email FROM Contact ORDER BY Id LIMIT 2',
      `SELECT Id, Email FROM Contact WHERE (Email != null OR Name = 'A') AND Id > '${idOf(1)}' ` +
        'ORDER BY Id LIMIT 2',
    ]);
  });

  it('says a page that came back full may have more behind it, and a short one has not', async () => {
    const full = orgOf([{ Id: idOf(1) }, { Id: idOf(2) }]);
    const short = orgOf([{ Id: idOf(1) }]);

    expect((await maskingPage(full.conn, 'Contact', 'Id', 2, undefined)).truncated).toBe(true);
    expect((await maskingPage(short.conn, 'Contact', 'Id', 2, undefined)).truncated).toBe(false);
  });

  it('reads an object of eight hundred texts in groups of columns, none longer than the org takes, each row whole', async () => {
    const fields = Array.from({ length: 800 }, (_, n) => `Reference_Of_The_Line_${n}__c`);
    // A page of more records than one read by Id names, and a record behind it.
    const pageSize = 600;
    const rows = Array.from({ length: pageSize + 1 }, (_, n) => ({
      Id: idOf(n),
      ...Object.fromEntries(fields.map((field, at) => [field, `${at} of ${n}`])),
    }));
    const asked: string[] = [];
    const conn = {
      query: async (soql: string) => {
        asked.push(soql);
        const [, select] = /^SELECT (.+?) FROM /.exec(soql)!;
        const named = select!.split(', ');
        const byId = / Id IN \(/.test(soql);
        const ids = new Set(soql.match(/003\d{12}AAA/g));
        const some = byId ? rows.filter(({ Id }) => ids.has(Id)) : rows;
        const records = some
          .slice(0, pageSize)
          .map((row) =>
            Object.fromEntries(named.map((n) => [n, (row as Record<string, unknown>)[n]])),
          );
        return { records, done: true, totalSize: records.length };
      },
      queryMore: vi.fn(),
    } as unknown as PagedReads;

    const select = ['Id', ...fields].join(', ');
    const page = await maskingPage(conn, 'Contact', select, pageSize, undefined);

    // Its reads by Id are short of a page: the first one alone says more rows follow.
    expect(page.truncated).toBe(true);
    expect(page.records).toHaveLength(pageSize);
    expect(page.records).toEqual(rows.slice(0, pageSize));
    expect(asked.filter((soql) => / Id IN \(/.test(soql)).length).toBeGreaterThan(1);
    for (const soql of asked) expect(encodeURIComponent(soql).length).toBeLessThan(14_000);
  });

  it('reads the archived tasks with the others, the deleted ones left out', async () => {
    const { conn, query } = orgOf([]);

    await maskingPage(conn, 'Task', 'Id', 2, undefined);

    expect(query).toHaveBeenCalledWith(
      'SELECT Id FROM Task WHERE (IsDeleted = false) ORDER BY Id LIMIT 2',
      expect.objectContaining({ scanAll: true }),
    );
  });
});

describe('idPage', () => {
  const since = '2026-11-04T12:00:00.900Z';

  it('reads the Ids alone, under the filter, of what was created since a moment, past a record and up to another', async () => {
    const { conn, query } = orgOf([]);

    await idPage(conn, 'Contact', undefined, {}, 2);
    await idPage(
      conn,
      'Contact',
      "Email != null OR Name = 'A'",
      { createdSince: since, afterId: idOf(1), untilId: idOf(9) },
      2,
    );

    const [all, some] = query.mock.calls.map(([soql]: unknown[]) => String(soql));
    expect(all).toBe('SELECT Id FROM Contact ORDER BY Id LIMIT 2');
    expect(some).toMatch(/^SELECT Id FROM Contact WHERE \(Email != null OR Name = 'A'\) AND /);
    for (const bound of [
      // The org keeps no fraction of a second.
      'CreatedDate >= 2026-11-04T12:00:00Z',
      `Id > '${idOf(1)}'`,
      `Id <= '${idOf(9)}'`,
    ]) {
      expect(some).toContain(bound);
    }
  });

  it('says where the next page starts after a full one, and that a short one is the last', async () => {
    const full = orgOf([{ Id: idOf(1) }, { Id: idOf(2) }]);
    const short = orgOf([{ Id: idOf(1) }]);

    expect((await idPage(full.conn, 'Contact', undefined, {}, 2)).next).toBe(idOf(2));
    expect(await idPage(short.conn, 'Contact', undefined, {}, 2)).toEqual({
      rows: [{ Id: idOf(1) }],
    });
  });
});

describe('rowsOfTheRun', () => {
  it('keeps every row without a filter, and refuses one that does more than filter', () => {
    expect(rowsOfTheRun(undefined, undefined)).toBe('');
    expect(rowsOfTheRun('  ', undefined)).toBe('');
    expect(() => rowsOfTheRun("Name = 'A') OR (Id != null", undefined)).toThrow();
  });
});

describe('pageEnd', () => {
  it('gives the last record of a page', () => {
    expect(pageEnd([{ Id: idOf(1) }, { Id: idOf(2) }], undefined, 'Contact')).toBe(idOf(2));
  });

  it('stops on a page that does not go past the one before, or whose last record has no Id', () => {
    expect(() => pageEnd([{ Id: idOf(1) }], idOf(1), 'Contact')).toThrow('does not end past');
    expect(() => pageEnd([{ Email: 'a@corp-sample.test' }], undefined, 'Contact')).toThrow(
      'a page of Contact',
    );
  });
});

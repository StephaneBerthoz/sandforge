import { describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';

import {
  archiveOf,
  archivedAmong,
  archivedAsked,
  archivedIn,
  archivedReadOf,
  archivedRowsOf,
  archivedWords,
  archivesRows,
  byIdReadsOf,
  byIdReads,
  countArchived,
  maskedRowsOf,
  rowsById,
  throughArchive,
  withArchivedActivities,
} from './archivedActivities.js';

/** A connection whose calls are kept. */
function connection(totalSize: unknown = 0) {
  const query = vi.fn(async (_soql: string, _options?: unknown) => ({
    records: [],
    done: true,
    totalSize,
  }));
  const queryMore = vi.fn(async (_locator: string) => ({ records: [], done: true, totalSize: 0 }));
  return { query, queryMore, conn: { query, queryMore } as unknown as Connection };
}

describe('archivedActivities', () => {
  it('knows a task and an event, whatever their case, and no other object', () => {
    expect(['Task', 'event', 'TASK'].every(archivesRows)).toBe(true);
    expect(['Contact', 'Task__c', 'EventRelation'].some(archivesRows)).toBe(false);
    expect([...archivedAmong(['Contact', 'Task', 'Event'])]).toEqual(['Task', 'Event']);
  });

  it('counts the archived rows among those of an activity alone', () => {
    const rows = [{ IsArchived: true }, { IsArchived: false }, {}];
    expect(archivedIn('Task', rows)).toBe(1);
    // A product has a flag of that name too, which hides it from no query.
    expect(archivedIn('Product2', rows)).toBe(0);
  });

  it('has a backup of every field read them after the live ones, and a slice with them', () => {
    const ask = { everyField: true, scanAll: false, slice: false };
    expect(archivedReadOf('Task', ask)).toBe('after');
    expect(archivedReadOf('Event', { ...ask, slice: true })).toBe('with');
    expect(archivedReadOf('Task', { ...ask, everyField: false })).toBe('none');
    expect(archivedReadOf('Contact', ask)).toBe('none');
    // A read asked through the recycle bin holds them already.
    expect(archivedReadOf('Task', { ...ask, everyField: false, scanAll: true })).toBe('with');
  });

  it('keeps the read of the archived rows to the filter of the backup', () => {
    expect(archivedRowsOf(undefined)).toBe('IsArchived = true');
    expect(archivedRowsOf(' ')).toBe('IsArchived = true');
    expect(archivedRowsOf("Status = 'Completed'")).toBe(
      "(Status = 'Completed') AND IsArchived = true",
    );
  });

  it('reads a task through queryAll, with the options it was given, and follows its pages', async () => {
    const { conn, query, queryMore } = connection();
    const through = throughArchive(conn, 'Task');

    await through.query('SELECT Id FROM Task', { maxFetch: 10 });
    await through.queryMore('/query/next');

    expect(query).toHaveBeenCalledWith('SELECT Id FROM Task', { maxFetch: 10, scanAll: true });
    expect(queryMore).toHaveBeenCalledWith('/query/next');
  });

  it('leaves the reads of any other object as they were', () => {
    const { conn } = connection();
    expect(throughArchive(conn, 'Contact')).toBe(conn);
    expect(maskedRowsOf('Contact', "Name = 'x'")).toBe("Name = 'x'");
    expect(maskedRowsOf('Contact')).toBeUndefined();
  });

  it('reads by Id the archived ones too, and no deleted one; any other object as before', async () => {
    const { conn, query } = connection();
    await rowsById(conn, 'Event', 'SELECT Id FROM Event WHERE Id IN (1)');
    await byIdReads(query, 'Task').query('SELECT Id FROM Task WHERE Id IN (1)');
    await rowsById(conn, 'Contact', 'SELECT Id FROM Contact WHERE Id IN (1)');
    await byIdReads(query, 'Contact').query('SELECT Id FROM Contact WHERE Id IN (1)');
    expect(query.mock.calls).toEqual([
      ['SELECT Id FROM Event WHERE Id IN (1) AND IsDeleted = false', { scanAll: true }],
      ['SELECT Id FROM Task WHERE Id IN (1) AND IsDeleted = false', { scanAll: true }],
      ['SELECT Id FROM Contact WHERE Id IN (1)'],
      ['SELECT Id FROM Contact WHERE Id IN (1)'],
    ]);
  });

  it('reads by Id a record of hundreds of texts in groups of columns, held to the write its stamp says', async () => {
    const task = '00T000000000001AAA';
    const fields = Array.from({ length: 400 }, (_, n) => `Reference_Of_The_Line_${n}__c`);
    const asked: string[] = [];
    let stamp = 1;
    const conn = {
      query: async (soql: string) => {
        asked.push(soql);
        const named = /^SELECT (.+?) FROM /.exec(soql)![1]!.split(', ');
        // Someone writes it between the first group and the next, once.
        if (asked.length === 2) stamp = 2;
        const row = Object.fromEntries(
          named.map((name) => [
            name,
            name === 'Id' ? task : name === 'LastModifiedDate' ? stamp : `${name} at ${stamp}`,
          ]),
        );
        return { records: [row], done: true, totalSize: 1 };
      },
    } as never;

    const [row] = await rowsById(
      conn,
      'Task',
      `SELECT ${['Id', ...fields].join(', ')}, LastModifiedDate FROM Task WHERE Id IN ('${task}')`,
    );

    expect(row).toMatchObject({ Id: task, LastModifiedDate: 2 });
    expect(new Set(fields.map((name) => row![name]))).toEqual(
      new Set(fields.map((name) => `${name} at 2`)),
    );
    for (const soql of asked) {
      expect(soql).toContain('IsDeleted = false');
      expect(encodeURIComponent(soql).length).toBeLessThan(14_000);
    }
  });

  it('keeps a read of tasks out of the recycle bin, whatever its filter says', () => {
    expect(maskedRowsOf('Task')).toBe('IsDeleted = false');
    expect(maskedRowsOf('Task', "Status = 'a' OR Status = 'b'")).toBe(
      "(Status = 'a' OR Status = 'b') AND IsDeleted = false",
    );
  });

  it('reads a task by its Id through queryAll, live rows alone, and any other object through a plain query', async () => {
    const org = {
      query: vi.fn(async (soql: string) => `query ${soql}`),
      queryAll: vi.fn(async (soql: string) => `queryAll ${soql}`),
    };
    const byId = "WHERE Id IN ('a')";
    await expect(byIdReadsOf(org, 'Task').query(`SELECT Id FROM Task ${byId}`)).resolves.toBe(
      `queryAll SELECT Id FROM Task ${byId} AND IsDeleted = false`,
    );
    await expect(byIdReadsOf(org, 'Contact').query(`SELECT Id FROM Contact ${byId}`)).resolves.toBe(
      `query SELECT Id FROM Contact ${byId}`,
    );
    // An org given with no such read is asked the one it has.
    await expect(
      byIdReadsOf({ query: org.query }, 'Task').query(`SELECT Id FROM Task ${byId}`),
    ).resolves.toBe(`query SELECT Id FROM Task ${byId} AND IsDeleted = false`);
  });

  it('asks a statement of tasks or events for the archived ones too, whatever its condition', () => {
    const asked = (soql: string) => archivedAsked(soql).soql;
    expect(asked('SELECT COUNT() FROM Task')).toBe(
      'SELECT COUNT() FROM Task WHERE IsDeleted = false',
    );
    expect(asked("SELECT Id, Owner.Name FROM Event WHERE Id = 'a' OR WhatId = 'b'")).toBe(
      "SELECT Id, Owner.Name FROM Event WHERE (Id = 'a' OR WhatId = 'b') AND IsDeleted = false",
    );
    expect(
      asked(
        "SELECT Id FROM Task WHERE Subject = 'Call ORDER BY Id LIMIT 2' ORDER BY CreatedDate DESC, Id LIMIT 10",
      ),
    ).toBe(
      "SELECT Id FROM Task WHERE (Subject = 'Call ORDER BY Id LIMIT 2') AND IsDeleted = false ORDER BY CreatedDate DESC, Id LIMIT 10",
    );
    expect(asked('SELECT WhatId FROM Task GROUP BY WhatId LIMIT 1')).toBe(
      'SELECT WhatId FROM Task WHERE IsDeleted = false GROUP BY WhatId LIMIT 1',
    );
    expect(
      asked("SELECT Id FROM Task WHERE Id IN (SELECT TaskId FROM TaskRelation WHERE Id = 'c')"),
    ).toBe(
      "SELECT Id FROM Task WHERE (Id IN (SELECT TaskId FROM TaskRelation WHERE Id = 'c')) AND IsDeleted = false",
    );
  });

  it('sends as it is a statement of another object, one already through the bin, one it cannot read', async () => {
    const { conn, query, queryMore } = connection();
    const reads = withArchivedActivities(conn);
    const contacts = 'SELECT Id, (SELECT Id FROM Tasks) FROM Contact';
    await reads.query(contacts);
    await reads.query('SELECT COUNT() FROM Task__c', { maxFetch: 1 });
    await reads.query('SELECT Id FROM Task', { scanAll: true });
    await reads.query('SELECT COUNT(Id) n FROM Task');
    await reads.query('SELECT Id FROM Task', { maxFetch: 1 });
    await reads.queryMore('/query/next');
    expect(query.mock.calls).toEqual([
      [contacts],
      ['SELECT COUNT() FROM Task__c', { maxFetch: 1 }],
      ['SELECT Id FROM Task', { scanAll: true }],
      ['SELECT COUNT(Id) n FROM Task'],
      ['SELECT Id FROM Task WHERE IsDeleted = false', { maxFetch: 1, scanAll: true }],
    ]);
    expect(queryMore).toHaveBeenCalledWith('/query/next');
  });

  it('sends every statement through queryAll for a caller that names the live rows itself', async () => {
    const { conn, query } = connection();
    await archiveOf(conn).query('SELECT COUNT() FROM Event WHERE IsDeleted = false');
    expect(query).toHaveBeenCalledWith('SELECT COUNT() FROM Event WHERE IsDeleted = false', {
      scanAll: true,
    });
  });

  it('counts the archived rows under the filter, and says nothing the org did not', async () => {
    const { conn, query } = connection(12);
    await expect(countArchived(conn, 'Task', "Status = 'a'")).resolves.toBe(12);
    expect(query).toHaveBeenCalledWith(
      "SELECT COUNT() FROM Task WHERE (Status = 'a') AND IsDeleted = false AND IsArchived = true",
      { scanAll: true },
    );
    await expect(countArchived(conn, 'Contact')).resolves.toBeUndefined();
    await expect(countArchived(connection(null).conn, 'Task')).resolves.toBeNull();
    const refused = { query: vi.fn(async () => Promise.reject(new Error('QUERY_TIMEOUT'))) };
    await expect(countArchived(refused as unknown as Connection, 'Task')).resolves.toBeNull();
  });

  it('says how many a run masks with the others, and nothing when there are none', () => {
    expect(archivedWords(3)).toBe('3 of them archived by the org, which a run masks too');
    expect(archivedWords(null)).toBe('those the org archived among them, which it would not count');
    expect(archivedWords(0)).toBeUndefined();
    expect(archivedWords(undefined)).toBeUndefined();
  });
});

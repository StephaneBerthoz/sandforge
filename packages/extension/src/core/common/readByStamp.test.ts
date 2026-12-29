import { describe, expect, it, vi } from 'vitest';

import { datedByStamp, readingByStamp } from './readByStamp.js';

const RELATION = {
  objectApiName: 'EmailMessageRelation',
  fields: ['Id', 'SystemModstamp', 'CreatedDate', 'CreatedById', 'RelationId'],
};
const TASK = {
  objectApiName: 'Task',
  fields: [
    'Id',
    'SystemModstamp',
    'CreatedDate',
    'CreatedById',
    'LastModifiedDate',
    'LastModifiedById',
  ],
};
const ROW = { Id: '0CZ1', SystemModstamp: '2026-10-22', CreatedById: '005A' };

/** An org that answers `pages`, and what it was asked. */
function orgOf(pages: Array<{ records: unknown[]; nextRecordsUrl?: string }>) {
  const asked: string[] = [];
  const next = (soql: string, _options?: { scanAll?: boolean }) => {
    asked.push(soql);
    return Promise.resolve({ done: true, records: [], ...pages.shift() });
  };
  return { asked, org: { name: 'an org', query: vi.fn(next), queryMore: vi.fn(next) } };
}

describe('readingByStamp', () => {
  it('reads a record that keeps no last change by its system stamp and who made it, under the names asked', async () => {
    const { asked, org } = orgOf([{ records: [ROW] }]);

    const { records } = await readingByStamp(org, [RELATION, TASK]).query(
      'SELECT Id, SystemModstamp, LastModifiedDate, LastModifiedById FROM EmailMessageRelation ' +
        'WHERE SystemModstamp >= 2026-10-22T14:00:00Z',
      { scanAll: true },
    );

    expect(asked).toEqual([
      'SELECT Id, SystemModstamp, CreatedById FROM EmailMessageRelation ' +
        'WHERE SystemModstamp >= 2026-10-22T14:00:00Z',
    ]);
    expect(org.query.mock.calls[0][1]).toEqual({ scanAll: true });
    expect(records).toEqual([{ ...ROW, LastModifiedDate: '2026-10-22', LastModifiedById: '005A' }]);
  });

  it('answers the next pages of such a read as its first', async () => {
    const { org } = orgOf([
      { records: [ROW], nextRecordsUrl: '/next-1' },
      { records: [ROW], nextRecordsUrl: '/next-2' },
      { records: [ROW] },
    ]);
    const read = readingByStamp(org, [RELATION]);
    await read.query('SELECT Id, LastModifiedDate FROM EmailMessageRelation');

    for (const url of ['/next-1', '/next-2']) {
      const { records } = await read.queryMore(url);
      expect(records).toEqual([{ ...ROW, LastModifiedDate: '2026-10-22' }]);
    }
  });

  it('leaves the reads of the other objects, and those that ask for no last change, as they are', async () => {
    const { asked, org } = orgOf([{ records: [ROW] }, { records: [ROW] }, { records: [ROW] }]);
    const read = readingByStamp(org, [RELATION, TASK]);
    const statements = [
      'SELECT Id, LastModifiedDate FROM Task',
      'SELECT Id FROM EmailMessageRelation',
      'SELECT COUNT() FROM EmailMessageRelation',
    ];

    for (const soql of statements) {
      expect((await read.query(soql)).records).toEqual([ROW]);
    }
    expect(asked).toEqual(statements);
    expect(read.name).toBe('an org');
  });

  it('is the org itself when every object says when it was last changed', () => {
    const { org } = orgOf([]);
    expect(readingByStamp(org, [TASK])).toBe(org);
  });
});

describe('datedByStamp', () => {
  it('dates the relation of an email by its system stamp, and lets the org refuse who changed it', async () => {
    const { asked, org } = orgOf([{ records: [ROW] }, { records: [ROW] }]);
    const read = datedByStamp(org, 'EmailMessageRelation');

    const { records } = await read.query('SELECT Id, LastModifiedDate FROM EmailMessageRelation');
    await read.query('SELECT Id, LastModifiedDate, LastModifiedById FROM EmailMessageRelation');

    expect(records).toEqual([{ ...ROW, LastModifiedDate: '2026-10-22' }]);
    expect(asked).toEqual([
      'SELECT Id, SystemModstamp FROM EmailMessageRelation',
      'SELECT Id, SystemModstamp, LastModifiedById FROM EmailMessageRelation',
    ]);
  });

  it('is the org itself for an object that keeps the date', () => {
    const { org } = orgOf([]);
    expect(datedByStamp(org, 'Task')).toBe(org);
  });
});

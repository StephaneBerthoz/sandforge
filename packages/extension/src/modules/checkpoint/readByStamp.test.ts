import { describe, expect, it, vi } from 'vitest';

import type { CompositeLane, CompositeReader } from './compositeQueries.js';
import { readerByStamp, readingByStamp } from './readByStamp.js';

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

describe('readerByStamp', () => {
  it('reads each lane so, and passes what the lane is asked for', async () => {
    const { asked, org } = orgOf([{ records: [ROW] }]);
    const lane = { ...org, close: vi.fn() } as unknown as CompositeLane;
    const reader: CompositeReader = {
      lane: vi.fn(() => lane),
      describe: vi.fn(() => Promise.resolve({ body: {} })),
      tooling: vi.fn(() => Promise.resolve({ done: true, records: [] })),
      calls: () => 3,
    };
    const read = readerByStamp(reader, [RELATION]);
    const opened = read.lane({ oneRow: true });
    await opened.query('SELECT LastModifiedDate FROM EmailMessageRelation');
    opened.close();

    expect(asked).toEqual(['SELECT SystemModstamp FROM EmailMessageRelation']);
    expect(reader.lane).toHaveBeenCalledWith({ oneRow: true });
    expect(lane.close).toHaveBeenCalled();
    expect(read.calls()).toBe(3);
    await read.describe('Task', 'since');
    expect(reader.describe).toHaveBeenCalledWith('Task', 'since');
    await read.tooling('SELECT Id FROM ApexClass');
    expect(reader.tooling).toHaveBeenCalled();
    expect(readerByStamp(reader, [TASK])).toBe(reader);
  });
});

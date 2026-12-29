import { describe, expect, it, vi } from 'vitest';

import type { CompositeLane, CompositeReader } from './compositeQueries.js';
import { readerByStamp } from './readerByStamp.js';

const RELATION = {
  objectApiName: 'EmailMessageRelation',
  fields: ['Id', 'SystemModstamp', 'CreatedDate', 'CreatedById', 'RelationId'],
};
const TASK = {
  objectApiName: 'Task',
  fields: ['Id', 'SystemModstamp', 'CreatedById', 'LastModifiedDate', 'LastModifiedById'],
};

describe('readerByStamp', () => {
  it('reads each lane so, and passes what the lane is asked for', async () => {
    const asked: string[] = [];
    const query = (soql: string) => {
      asked.push(soql);
      return Promise.resolve({ done: true, records: [{ SystemModstamp: '2026-10-22' }] });
    };
    const lane = { query, close: vi.fn() } as unknown as CompositeLane;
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

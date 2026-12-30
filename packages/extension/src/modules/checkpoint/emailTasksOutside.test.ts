import { describe, expect, it } from 'vitest';

import type { CompositeReader } from './compositeQueries.js';
import { emailTasksOutside } from './emailTasksOutside.js';

const EMAIL = '02s000000000001';
const TASK = '00T000000000001';
const FROM = '2026-12-29T10:00:00.000Z';
const NAMED = new Map([
  [TASK, EMAIL],
  ['00T000000000002', '02s000000000002'],
]);

/** An org that answers each statement with `tasks`, or the words it refuses it with. */
function readerOf(tasks: string[] | string): { reader: CompositeReader; statements: string[] } {
  const statements: string[] = [];
  const lane = {
    query: (soql: string) => {
      statements.push(soql);
      if (typeof tasks === 'string') return Promise.reject(new Error(tasks));
      const records = tasks.map((Id) => ({ Id }));
      return Promise.resolve({ totalSize: records.length, done: true, records });
    },
    queryMore: () => Promise.reject(new Error('One page holds them all.')),
    close: () => undefined,
  };
  return {
    reader: { lane: () => lane, calls: () => statements.length } as unknown as CompositeReader,
    statements,
  };
}

describe('emailTasksOutside', () => {
  it('names each task made since that an email to delete names, with that email', async () => {
    const { reader, statements } = readerOf([`${TASK}AAA`]);

    expect(await emailTasksOutside(reader, NAMED, FROM)).toEqual([{ task: TASK, email: EMAIL }]);
    expect(statements).toHaveLength(1);
    expect(statements[0]).toContain(`CreatedDate >= ${FROM} AND IsDeleted = false`);
  });

  it('asks nothing when no email names one', async () => {
    const { reader, statements } = readerOf([]);

    expect(await emailTasksOutside(reader, new Map(), FROM)).toEqual([]);
    expect(statements).toEqual([]);
  });

  it('says what the org refused, rather than count none', async () => {
    const { reader } = readerOf('INSUFFICIENT_ACCESS: no access');

    await expect(emailTasksOutside(reader, NAMED, FROM)).rejects.toThrow(
      /The Task records its deletion would delete too could not be read: .*no access/,
    );
  });
});

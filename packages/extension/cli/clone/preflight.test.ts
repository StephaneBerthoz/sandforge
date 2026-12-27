import { describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';
import { sayTargetRowCounts } from './preflight.js';

describe('sayTargetRowCounts', () => {
  const conn = (counts: Record<string, number>) => ({
    query: vi.fn(async (soql: string) => {
      const totalSize = counts[soql.replace('SELECT COUNT() FROM ', '')];
      if (totalSize === undefined) throw new Error('INVALID_TYPE');
      return { totalSize };
    }) as unknown as Connection['query'],
  });
  const said = async (counts: Record<string, number>, names: string[]): Promise<string[]> => {
    const lines: string[] = [];
    await sayTargetRowCounts(conn(counts), names, (line) => lines.push(line));
    return lines;
  };

  it('says the objects the target holds records of, the most first, and passes over one it cannot count', async () => {
    const lines = await said({ Account: 12, Contact: 4000, Case: 0 }, [
      'Account',
      'Contact',
      'Case',
      'Gone__c',
    ]);
    expect(lines).toEqual([
      '\npreflight (target row counts)…',
      '  2/4 sampled objects have existing rows. Top 10:',
      `    ${'Contact'.padEnd(40)}     4000  ⚠`,
      `    ${'Account'.padEnd(40)}       12`,
    ]);
  });

  it('says a target that holds none, and how many objects it counted of a large graph', async () => {
    expect(await said({ Account: 0 }, ['Account'])).toContain(
      '  target is empty for all sampled objects.',
    );
    const names = Array.from({ length: 40 }, (_, i) => `Object${i}__c`);
    const lines = await said(Object.fromEntries(names.map((name) => [name, 1])), names);
    expect(lines).toHaveLength(13);
    expect(lines.at(-1)).toBe('  (sampled first 30/40 nodes; --skip-preflight to bypass)');
  });
});

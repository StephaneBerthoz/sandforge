import { describe, expect, it, vi } from 'vitest';
import type { ForgeGraphNode } from '@sandforge/shared';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import { foundAtResumeOf } from './changedAtResume.js';
import { ForgeExecutor } from './ForgeExecutor.js';
import type { FieldInfo, ForgeExecutorDeps } from './ForgeExecutor.js';
import { ForgeRunStore, memoryRunFile } from './ForgeRunStore.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A clone taken up reads, before it writes, which records of the part before
 * it changed since: once it has written under them, the org dates them anew
 * and nothing tells a person's change any more.
 */

const FIRST = { source: '001S00000000001AAA', target: '001T00000000001AAA' };
const COLLEAGUE = '005000000000077AAA';

const field = (name: string): FieldInfo => ({
  name,
  queryable: true,
  createable: name !== 'Id',
  updateable: name !== 'Id',
  isReference: false,
});

const node: ForgeGraphNode = {
  objectApiName: 'Account',
  recordCount: 2,
  fieldCount: 2,
  status: 'idle',
  progress: 0,
  included: true,
  piiFields: [],
  anonymizeFields: [],
  level: 0,
  successCount: 0,
  failureCount: 0,
  errors: [],
  createableFieldCount: 1,
  estimatedSizeMB: 0,
  estimatedApiCalls: 1,
  batchStrategy: 'rest',
};

/** Run a clone of two accounts over `journal`; what it asked and wrote of the target, in order. */
async function clone(journal: ReturnType<typeof memoryRunFile>): Promise<string[]> {
  const done: string[] = [];
  const rows = [
    { Id: FIRST.source, Name: 'First' },
    { Id: '001S00000000002AAA', Name: 'Second' },
  ];
  const deps: ForgeExecutorDeps = {
    describeFields: async () => [field('Id'), field('Name')],
    queryRecords: async (org, soql) => {
      if (org === 'tgt') {
        done.push(soql);
        return soql.includes('LastModifiedById FROM Account')
          ? [
              {
                Id: FIRST.target,
                CreatedDate: '2026-12-22T10:00:00.000+0000',
                LastModifiedDate: '2026-12-22T10:01:00.000+0000',
                LastModifiedById: COLLEAGUE,
              },
            ]
          : [];
      }
      const statement = parseSoql(soql);
      return selectFrom(statement.object === 'Account' ? rows : [], statement);
    },
    insertRecords: async (_org, object, list) => {
      done.push(`insert ${object}`);
      return list.map((_, n) => ({ id: `001T0000000001${n}AAA`, success: true, errors: [] }));
    },
  };
  await new ForgeExecutor(deps).execute(
    {
      nodes: [node],
      edges: [],
      totalRecords: 2,
      estimatedSizeMB: 0,
      estimatedDurationSeconds: 0,
    },
    'src',
    'tgt',
    () => undefined,
    { stream: { store: ForgeRunStore.open(journal) } },
  );
  return done;
}

const HEAD = `${JSON.stringify({ run: { journalId: 'j', targetOrgId: 'tgt', startedAt: '2026-12-22T10:00:00.000Z' } })}\n`;

describe('ForgeExecutor, a run taken up', () => {
  it('keeps in its journal, before its first write, what changed since the part before it', async () => {
    const journal = memoryRunFile(
      HEAD +
        [
          { part: { n: 0, startedAt: '2026-12-22T10:00:00.000Z' } },
          ['c', FIRST.source, FIRST.target, 'Account'],
        ]
          .map((line) => `${JSON.stringify(line)}\n`)
          .join(''),
    );

    const done = await clone(journal);

    const read = done.findIndex((step) => step.includes('LastModifiedById FROM Account'));
    expect(read).toBeGreaterThanOrEqual(0);
    expect(done.indexOf('insert Account')).toBeGreaterThan(read);
    const lines = journal.text().split('\n');
    const found = lines.findIndex((line) => foundAtResumeOf(line) !== undefined);
    expect(foundAtResumeOf(lines[found])).toEqual({
      objectApiName: 'Account',
      from: '2026-12-22T09:50:00.000Z',
      changed: [{ id: FIRST.target, at: '2026-12-22T10:01:00.000+0000', by: COLLEAGUE }],
    });
    // In the part that found it, before the first call it sends.
    expect(found).toBeGreaterThan(lines.findIndex((line) => line.startsWith('{"part":{"n":1')));
    expect(found).toBeLessThan(lines.findIndex((line) => line.startsWith('["x"')));
  });

  it('reads nothing of the kind when it is the run’s first part', async () => {
    const done = await clone(memoryRunFile(HEAD));

    expect(done).toContain('insert Account');
    expect(done.filter((step) => step.includes('LastModifiedById FROM Account'))).toEqual([]);
  });
});

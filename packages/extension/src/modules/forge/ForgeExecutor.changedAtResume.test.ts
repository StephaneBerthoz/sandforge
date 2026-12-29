import { describe, expect, it, vi } from 'vitest';
import type { ForgeGraphNode } from '@sandforge/shared';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import { StampsRead } from './changedAtResume.js';
import { ForgeExecutor } from './ForgeExecutor.js';
import type {
  ExecuteOptions,
  FieldInfo,
  ForgeExecutorDeps,
  ForgeWriteBoundary,
} from './ForgeExecutor.js';
import { ForgeRunStore, memoryRunFile } from './ForgeRunStore.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A clone taken up reads, right before each of its writes and right after,
 * how the org dates the records of the part before it that the write goes
 * under: the org dates them anew, and nothing tells a person's change then.
 */

const FIRST = { source: '001S00000000001AAA', target: '001T00000000001AAA' };
const RUN_USER = '005000000000001AAA';
const COLLEAGUE = '005000000000077AAA';

const field = (name: string, referenceTo?: string[]): FieldInfo => ({
  name,
  queryable: true,
  createable: name !== 'Id',
  updateable: name !== 'Id',
  isReference: referenceTo !== undefined,
  ...(referenceTo ? { referenceTo } : {}),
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

/** Whether `step` reads how the target dates the records of the part before. */
const isRead = (step: string): boolean => step.includes('LastModifiedDate, LastModifiedById');

/** Run a clone of an account and one under it over `journal`; what it asked and wrote of the target, in order. */
async function clone(
  journal: ReturnType<typeof memoryRunFile>,
  options: ExecuteOptions = {},
): Promise<string[]> {
  const done: string[] = [];
  const rows = [
    { Id: FIRST.source, Name: 'First', ParentId: null },
    { Id: '001S00000000002AAA', Name: 'Second', ParentId: FIRST.source },
  ];
  /** When the target says the first account was modified, and by whom: the second dates it anew. */
  let modified = ['2026-12-22T10:01:00.000+0000', COLLEAGUE];
  const deps: ForgeExecutorDeps = {
    describeFields: async () => [field('Id'), field('Name'), field('ParentId', ['Account'])],
    runningUser: async () => RUN_USER,
    queryRecords: async (org, soql) => {
      if (org === 'tgt') {
        done.push(soql);
        return isRead(soql)
          ? [
              {
                Id: FIRST.target,
                LastModifiedDate: modified[0],
                LastModifiedById: modified[1],
              },
            ]
          : [];
      }
      const statement = parseSoql(soql);
      return selectFrom(statement.object === 'Account' ? rows : [], statement);
    },
    insertRecords: async (_org, object, list) => {
      done.push(`insert ${object}`);
      modified = ['2026-12-22T10:02:00.000+0000', RUN_USER];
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
    { ...options, stream: { store: ForgeRunStore.open(journal) } },
  );
  return done;
}

const HEAD = `${JSON.stringify({ run: { journalId: 'j', targetOrgId: 'tgt', startedAt: '2026-12-22T10:00:00.000Z' } })}\n`;

/** The journal of a run stopped once its first account was written. */
const stoppedRun = (): ReturnType<typeof memoryRunFile> =>
  memoryRunFile(
    HEAD +
      [
        { part: { n: 0, startedAt: '2026-12-22T10:00:00.000Z' } },
        ['c', FIRST.source, FIRST.target, 'Account'],
      ]
        .map((line) => `${JSON.stringify(line)}\n`)
        .join(''),
  );

describe('ForgeExecutor, a run taken up', () => {
  it('keeps in its journal, around a write, how it found and left the record of the part before it', async () => {
    const journal = stoppedRun();
    const done = await clone(journal);

    const steps = done.filter((step) => isRead(step) || step === 'insert Account');
    expect(steps.map((step) => (isRead(step) ? 'read' : step))).toEqual([
      'read',
      'insert Account',
      'read',
    ]);
    const lines = journal.text().split('\n');
    const read = new StampsRead();
    const said = lines.flatMap((line, n) => (read.take(line) ? [n] : []));
    expect(read.stamps).toEqual([
      {
        id: FIRST.target,
        from: '2026-12-22T10:01:00.000+0000',
        by: COLLEAGUE,
        to: '2026-12-22T10:02:00.000+0000',
      },
    ]);
    // Kept in the part that wrote, how it found it before the answer.
    expect(said).toHaveLength(3);
    expect(said[0]).toBeGreaterThan(lines.findIndex((line) => line.startsWith('{"part":{"n":1')));
    const answered = lines.findIndex((line) => line.startsWith('["c","001S00000000002AAA"'));
    expect(said[1]).toBeLessThan(answered);
  });

  it('reads nothing of the kind when it is the run’s first part', async () => {
    const journal = memoryRunFile(HEAD);
    const done = await clone(journal);

    expect(done).toContain('insert Account');
    expect(done.filter(isRead)).toEqual([]);
    expect(journal.text()).not.toContain('["m"');
  });

  it('keeps it in the journal of a retry too, of a record the run it retries wrote and of none it only linked to', async () => {
    const written = { writtenBefore: { [FIRST.source]: FIRST.target } };
    const journal = memoryRunFile(HEAD);
    await clone(journal, {
      ...written,
      retried: { created: [{ objectApiName: 'Account', ids: [FIRST.target] }] },
    });

    const read = new StampsRead();
    for (const line of journal.text().split('\n')) read.take(line);
    expect(read.stamps).toEqual([
      {
        id: FIRST.target,
        from: '2026-12-22T10:01:00.000+0000',
        by: COLLEAGUE,
        to: '2026-12-22T10:02:00.000+0000',
      },
    ]);
    const linkedTo = memoryRunFile(HEAD);
    const done = await clone(linkedTo, { ...written, retried: { linkedOnly: [FIRST.source] } });
    expect(done.filter(isRead)).toEqual([]);
    expect(linkedTo.text()).not.toContain('["m"');
  });

  it.each<[string, ExecuteOptions]>([
    ['of whole tables', {}],
    ['from a record', { rootRecordId: FIRST.source, rootObjectApiName: 'Account' }],
  ])('names for the gate of a clone %s what its writes read the dates of', async (_what, roots) => {
    const datesReadOf = async (journal: ReturnType<typeof memoryRunFile>) => {
      const asked: ForgeWriteBoundary[] = [];
      const beforeWrite = async (boundary: ForgeWriteBoundary): Promise<void> => {
        asked.push(boundary);
      };
      await clone(journal, { ...roots, beforeWrite });
      return asked.flatMap(({ objects }) => objects.map(({ datesRead }) => datesRead));
    };

    // Its parent, and those two and three levels up.
    expect(await datesReadOf(stoppedRun())).toEqual([3]);
    expect(await datesReadOf(memoryRunFile(HEAD))).toEqual([undefined]);
  });
});

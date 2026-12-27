import { describe, it, expect, vi } from 'vitest';
import type { ForgeGraph } from '@sandforge/shared';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import { ForgeExecutor } from './ForgeExecutor.js';
import type {
  FieldInfo,
  ForgeExecutorDeps,
  ForgeProgressEvent,
  InsertResult,
  UpdateResult,
} from './ForgeExecutor.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * Rows the target refuses because it could not lock a record their write
 * needed. Run for real, a Bulk API job of 2 206 rows under one parent had
 * 2 006 of them refused so: they went again and were written, and the run
 * said nothing of it.
 */

type Row = Record<string, unknown>;

const OBJECT = 'Bowl__c';
const LOCKED = 'UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record';
const src = (n: number): string => `a02S${String(n).padStart(11, '0')}AAA`;

const field = (name: string, overrides: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: name !== 'Id',
  updateable: name !== 'Id',
  isReference: false,
  ...overrides,
});

const FIELDS: FieldInfo[] = [
  field('Id'),
  field('Name'),
  field('Stacked_On__c', { isReference: true, referenceTo: [OBJECT] }),
];

function graphOf(rows: readonly Row[]): ForgeGraph {
  return {
    nodes: [
      {
        objectApiName: OBJECT,
        recordCount: rows.length,
        fieldCount: FIELDS.length,
        status: 'idle',
        progress: 0,
        included: true,
        piiFields: [],
        anonymizeFields: [],
        level: 0,
        successCount: 0,
        failureCount: 0,
        errors: [],
        createableFieldCount: 2,
        estimatedSizeMB: 0,
        estimatedApiCalls: 1,
        batchStrategy: 'auto',
      },
    ],
    edges: [],
    totalRecords: rows.length,
    estimatedSizeMB: 0,
    estimatedDurationSeconds: 0,
  };
}

/**
 * Clone `rows` into a target that refuses for a lock the rows named in
 * `inserts` and the updates of the rows named in `updates`, each as many
 * times as its number says.
 */
async function run(
  rows: readonly Row[],
  {
    inserts = {},
    updates = {},
  }: { inserts?: Record<string, number>; updates?: Record<string, number> },
) {
  let created = 0;
  const names = new Map<string, string>();
  const left = { inserts: { ...inserts }, updates: { ...updates } };
  const deps = {
    describeFields: vi.fn(async () => FIELDS),
    queryRecords: vi.fn(async (org: string, soql: string) => {
      if (org !== 'src') return [];
      const statement = parseSoql(soql);
      const selected = selectFrom(statement.object === OBJECT ? [...rows] : [], statement);
      if (statement.columns === null) return [{ expr0: selected.length }];
      const columns = statement.columns;
      return selected.map((row) =>
        Object.fromEntries(columns.map((name) => [name, row[name] ?? null])),
      );
    }),
    insertRecords: vi.fn(
      async (_org: string, _object: string, list: Row[]): Promise<InsertResult[]> =>
        list.map((row): InsertResult => {
          const name = String(row['Name']);
          if ((left.inserts[name] ?? 0) > 0) {
            left.inserts[name]--;
            return { id: '', success: false, errors: [LOCKED] };
          }
          const id = `a02T${String(created++).padStart(11, '0')}AAA`;
          names.set(id, name);
          return { id, success: true, errors: [] };
        }),
    ),
    updateRecords: vi.fn(
      async (_org: string, _object: string, list: Row[]): Promise<UpdateResult[]> =>
        list.map((row) => {
          const id = String(row['Id']);
          const name = names.get(id) ?? '';
          if ((left.updates[name] ?? 0) === 0) return { id, success: true, errors: [] };
          left.updates[name]--;
          return { id, success: false, errors: [LOCKED] };
        }),
    ),
  } satisfies ForgeExecutorDeps;
  const events: ForgeProgressEvent[] = [];
  vi.useFakeTimers();
  try {
    const running = new ForgeExecutor(deps).execute(graphOf(rows), 'src', 'tgt', (event) =>
      events.push(event),
    );
    await vi.runAllTimersAsync();
    const summary = await running;
    const line = events.filter((e) => e.objectName === OBJECT && e.status === 'done').at(-1);
    return { summary, line: line?.message ?? '' };
  } finally {
    vi.useRealTimers();
  }
}

const bowls = (n: number): Row[] =>
  Array.from({ length: n }, (_, i) => ({ Id: src(i), Name: `Bowl ${i}` }));

describe('ForgeExecutor, rows the target refuses for a record lock', () => {
  it('says on the object’s line and in the result how many went again, how many times, and that they were written', async () => {
    const { summary, line } = await run(bowls(5), {
      inserts: { 'Bowl 0': 1, 'Bowl 1': 2, 'Bowl 2': 2 },
    });

    expect(summary.successCount).toBe(5);
    expect(summary.failedCount).toBe(0);
    expect(line).toContain(
      ', 3 refused for a record lock and sent again, up to 2 times: 3 written',
    );
    expect(summary.sentAgainForALock).toEqual([
      { objectApiName: OBJECT, write: 'insert', rows: 3, written: 3, stillLocked: 0, tries: 2 },
    ]);
  });

  it('says those the lock still held after the last send, which are among the failures', async () => {
    const { summary, line } = await run(bowls(4), { inserts: { 'Bowl 0': 9, 'Bowl 1': 1 } });

    expect(summary.failedCount).toBe(1);
    expect(line).toContain(
      ', 2 refused for a record lock and sent again, up to 3 times: 1 written, 1 still refused ' +
        'for the lock',
    );
  });

  it('counts the lookups of the second pass sent again, as updates', async () => {
    const rows = bowls(2);
    // Each stacked on the other: one of them owes its lookup to the second pass.
    rows[0] = { ...rows[0], Stacked_On__c: src(1) };
    rows[1] = { ...rows[1], Stacked_On__c: src(0) };

    const { summary, line } = await run(rows, { updates: { 'Bowl 0': 1 } });

    expect(line).not.toContain('record lock');
    expect(summary.sentAgainForALock).toEqual([
      { objectApiName: OBJECT, write: 'update', rows: 1, written: 1, stillLocked: 0, tries: 1 },
    ]);
  });

  it('says nothing of a run that met no lock', async () => {
    const { summary, line } = await run(bowls(2), {});

    expect(line).not.toContain('record lock');
    expect(summary).not.toHaveProperty('sentAgainForALock');
  });
});

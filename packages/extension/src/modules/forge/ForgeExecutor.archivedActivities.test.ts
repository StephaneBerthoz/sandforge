import { describe, expect, it, vi } from 'vitest';
import type { ForgeConfig } from '@sandforge/shared';
import { ForgeExecutor, type FieldInfo, type ForgeExecutorDeps } from './ForgeExecutor.js';
import { GraphDiscoveryService } from './GraphDiscoveryService.js';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The tasks an org archived, a year after they were done: a query no longer
 * answers them, `queryAll` does, with the recycle bin. A clone of an account
 * took its recent tasks, left its old ones out and said success; one whose
 * tasks were all archived drew none.
 */

const field = (name: string, createable = true): FieldInfo => ({
  name,
  queryable: true,
  createable,
  isReference: false,
});
const lookup = (name: string, target: string): FieldInfo => ({
  ...field(name),
  isReference: true,
  referenceTo: [target],
  nillable: true,
});

const FIELDS: Record<string, FieldInfo[]> = {
  Account: [field('Id', false), field('Name')],
  Task: [
    field('Id', false),
    field('Subject'),
    lookup('WhatId', 'Account'),
    field('IsArchived', false),
    field('IsDeleted', false),
  ],
};
const ACCOUNT = '001000000000001AAA';

const task = (n: number, subject: string, state: Partial<FakeRow> = {}): FakeRow => ({
  Id: `00T00000000000${n}AAA`,
  Subject: subject,
  WhatId: ACCOUNT,
  IsArchived: false,
  IsDeleted: false,
  ...state,
});

/** The rows the org answers: `query` leaves out the archived and the deleted, `queryAll` neither. */
function answer(tasks: readonly FakeRow[], soql: string, all: boolean): FakeRow[] {
  const Task = all ? tasks : tasks.filter((t) => t['IsArchived'] !== true && !t['IsDeleted']);
  return selectRows({ Account: [{ Id: ACCOUNT, Name: 'Old' }], Task }, soql);
}

const config = (extra: Partial<ForgeConfig> = {}): ForgeConfig => ({
  sourceOrgId: 'src',
  targetOrgId: 'tgt',
  inputMode: 'record',
  recordId: ACCOUNT,
  depth: 'full',
  anonymizePII: false,
  skipEmpty: true,
  batchSize: 'auto',
  ...extra,
});

/** Discover then clone the account and what is under it. */
async function clone(
  tasks: readonly FakeRow[],
  {
    filter,
    cursor = true,
    dryRun = false,
  }: { filter?: string; cursor?: boolean; dryRun?: boolean } = {},
) {
  const inserted: string[] = [];
  const graph = await new GraphDiscoveryService({
    describeObject: async (_org, object) => ({
      name: object,
      fields: (FIELDS[object] ?? []).map((f) => ({
        name: f.name,
        type: f.name === 'Id' ? 'id' : f.isReference ? 'reference' : 'string',
        referenceTo: [...(f.referenceTo ?? [])],
        relationshipName: f.isReference ? f.name.replace(/Id$/, '') : null,
        isMasterDetail: false,
        nillable: true,
        createable: f.createable,
        updateable: f.createable,
      })),
      childRelationships:
        object === 'Account'
          ? [
              {
                childSObject: 'Task',
                field: 'WhatId',
                relationshipName: 'Tasks',
                isCascadeDelete: true,
              },
            ]
          : [],
    }),
    queryCount: async (_org, soql, _signal, options) =>
      answer(tasks, soql, options?.all === true).length,
    detectPII: () => [],
    describeGlobal: async () => [
      { name: 'Account', keyPrefix: '001' },
      { name: 'Task', keyPrefix: '00T' },
    ],
  }).discover(config());
  const deps: ForgeExecutorDeps = {
    describeFields: async (_org, object) => FIELDS[object] ?? [],
    queryRecords: async (org, soql) => (org === 'src' ? answer(tasks, soql, false) : []),
    ...(cursor
      ? {
          queryPages: async function* (org: string, soql: string, options?: { all?: true }) {
            if (org === 'src') yield answer(tasks, soql, options?.all === true);
          },
        }
      : {}),
    insertRecords: async (_org, object, rows) =>
      rows.map((row, i) => {
        inserted.push(`${object}:${String(row['Name'] ?? row['Subject'])}`);
        return { id: `00TT0000000000${i}AAA`, success: true, errors: [] };
      }),
    updateRecords: async (_org, _object, rows) =>
      rows.map((row) => ({ id: String(row['Id']), success: true, errors: [] })),
  };
  const summary = await new ForgeExecutor(deps).execute(graph, 'src', 'tgt', () => {}, {
    rootRecordId: ACCOUNT,
    rootObjectApiName: 'Account',
    ...(filter ? { objectSoqlFilters: { Task: filter } } : {}),
    ...(dryRun ? { dryRun: true } : {}),
  });
  const notes = summary.errors.flatMap((e) => e.samples.flatMap((s) => s.messages));
  return { graph, inserted, summary, notes };
}

const ARCHIVED = { IsArchived: true };

describe('a clone of a record whose tasks the org archived', () => {
  it('takes the archived tasks with the others, never the deleted, and says how many', async () => {
    const { inserted, notes, summary } = await clone([
      task(1, 'recent'),
      task(2, 'old', ARCHIVED),
      task(3, 'binned', { IsDeleted: true }),
    ]);

    expect(inserted).toEqual(['Account:Old', 'Task:recent', 'Task:old']);
    expect(notes).toContain(
      '1 of the 2 Task records read is archived in the source org, and copied with the others. ' +
        'A filter on Task, IsArchived = false, leaves it out.',
    );
    expect(summary.failedCount).toBe(0);
  });

  it('says in a simulation that it would copy them, and writes none', async () => {
    const { inserted, notes } = await clone([task(1, 'recent'), task(2, 'old', ARCHIVED)], {
      dryRun: true,
    });

    expect(inserted).toEqual([]);
    expect(notes).toContain(
      '1 of the 2 Task records read is archived in the source org, and would be copied with the ' +
        'others. A filter on Task, IsArchived = false, leaves it out.',
    );
  });

  it('draws and takes the tasks of an account that has none but archived', async () => {
    const { graph, inserted } = await clone([task(1, 'old', ARCHIVED)]);

    expect(graph.nodes.find((n) => n.objectApiName === 'Task')).toMatchObject({
      recordCount: 1,
      included: true,
    });
    expect(inserted).toEqual(['Account:Old', 'Task:old']);
  });

  it('leaves them out under the filter its note names', async () => {
    const { inserted, notes } = await clone([task(1, 'recent'), task(2, 'old', ARCHIVED)], {
      filter: 'IsArchived = false',
    });

    expect(inserted).toEqual(['Account:Old', 'Task:recent']);
    expect(notes.join(' ')).not.toContain('archived');
  });

  it('reads what a query answers where the org cannot be read through a cursor', async () => {
    const { inserted } = await clone([task(1, 'recent'), task(2, 'old', ARCHIVED)], {
      cursor: false,
    });

    expect(inserted).toEqual(['Account:Old', 'Task:recent']);
  });
});

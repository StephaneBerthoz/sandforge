import { describe, expect, it, vi } from 'vitest';
import type { ForgeGraphNode } from '@sandforge/shared';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import { ForgeExecutor } from './ForgeExecutor.js';
import type { ExecuteOptions, FieldInfo, ForgeExecutorDeps } from './ForgeExecutor.js';
import { ForgeRunStore, memoryRunFile } from './ForgeRunStore.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The statuses a run gives back at its end, to the contracts it wrote as
 * drafts, on a target whose trigger refuses a large call for a Salesforce
 * limit: the calls went out at 200 whatever was refused, and left every
 * contract of them a draft.
 */

type Row = Record<string, unknown>;

const LIMIT =
  'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: Contract_Trigger: System.LimitException: Too many SOQL queries: 101';

const field = (name: string): FieldInfo => ({
  name,
  queryable: true,
  createable: name !== 'Id',
  updateable: name !== 'Id',
  isReference: false,
});

const contracts = (n: number): Row[] =>
  Array.from({ length: n }, (_, i) => ({
    Id: `800S${String(i).padStart(11, '0')}AAA`,
    Description: `Contract ${i}`,
    Status: 'Activated',
  }));

const node: ForgeGraphNode = {
  objectApiName: 'Contract',
  recordCount: 120,
  fieldCount: 3,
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
  batchStrategy: 'rest',
};

/** Clone `rows` into a target that takes no more than `most` updates a call. */
async function clone(
  rows: readonly Row[],
  most: number,
  options: ExecuteOptions = {},
  asSent: (list: readonly Row[]) => void = () => undefined,
) {
  const held = new Map<string, Row>();
  const deps: ForgeExecutorDeps = {
    describeFields: async () => [field('Id'), field('Description'), field('Status')],
    queryRecords: async (org, soql) => {
      const statement = parseSoql(soql);
      if (org === 'tgt') {
        return statement.object === 'ContractStatus'
          ? [
              { ApiName: 'Draft', StatusCode: 'Draft' },
              { ApiName: 'Activated', StatusCode: 'Activated' },
            ]
          : [];
      }
      const selected = selectFrom(statement.object === 'Contract' ? [...rows] : [], statement);
      return selected.map((row) =>
        Object.fromEntries((statement.columns ?? []).map((name) => [name, row[name] ?? null])),
      );
    },
    insertRecords: async (_org, _object, list) =>
      list.map((row) => {
        const id = `800T${String(held.size).padStart(11, '0')}AAA`;
        held.set(id, { ...row });
        return { id, success: true, errors: [] };
      }),
    updateRecords: async (_org, _object, list) => {
      asSent(list);
      return list.map(({ Id, ...sent }) => {
        if (list.length > most) return { id: String(Id), success: false, errors: [LIMIT] };
        Object.assign(held.get(String(Id)) ?? {}, sent);
        return { id: String(Id), success: true, errors: [] };
      });
    },
  };
  const summary = await new ForgeExecutor(deps).execute(
    {
      nodes: [node],
      edges: [],
      totalRecords: rows.length,
      estimatedSizeMB: 0,
      estimatedDurationSeconds: 0,
    },
    'src',
    'tgt',
    () => undefined,
    options,
  );
  return { summary, statuses: new Set([...held.values()].map((row) => row['Status'])), held };
}

/** A run's journal, which keeps the statuses it owes. */
function journal(
  file = memoryRunFile(
    `${JSON.stringify({ run: { journalId: 'j', targetOrgId: 'tgt', startedAt: '2026-12-01T08:00:00.000Z' } })}\n`,
  ),
): ForgeRunStore {
  const store = ForgeRunStore.open(file);
  store.beginPart(new Date('2026-12-01T08:00:00.000Z'));
  return store;
}

describe('ForgeExecutor, the statuses given back to a target that refuses a large call for a limit', () => {
  it.each([
    ['kept in memory', (): ExecuteOptions => ({})],
    ['owed by the journal', (): ExecuteOptions => ({ stream: { store: journal() } })],
  ])('go again in smaller calls, %s', async (_how, options) => {
    const { summary, statuses, held } = await clone(contracts(120), 40, options());

    expect(held.size).toBe(120);
    expect([...statuses]).toEqual(['Activated']);
    expect(summary).toMatchObject({ successCount: 120 });
  });

  it('are each in the journal as their call goes, for the removal of a run killed during it', async () => {
    const file = memoryRunFile(
      `${JSON.stringify({ run: { journalId: 'j', targetOrgId: 'tgt', startedAt: '2026-12-01T08:00:00.000Z' } })}\n`,
    );
    const kept: boolean[] = [];

    await clone(contracts(3), 40, { stream: { store: journal(file) } }, (list) => {
      const last = file.text().trimEnd().split('\n').at(-1) ?? '';
      const statuses = list.map((row) => [row['Id'], row['Status']]);
      kept.push(last.startsWith(`["r","Contract",${JSON.stringify(statuses)},"`));
    });

    expect(kept).toEqual([true]);
  });
});

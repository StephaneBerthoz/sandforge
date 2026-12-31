import { describe, expect, it, vi } from 'vitest';
import type { ForgeExecutionResult, ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import { ForgeExecutor } from './ForgeExecutor.js';
import type { ExecuteOptions, FieldInfo, ForgeExecutorDeps } from './ForgeExecutor.js';
import { ForgeRunStore, memoryRunFile } from './ForgeRunStore.js';
import { finishedRunStatus, forgeRunResult } from './runResult.js';
import { whatTheLineLeft } from './runRetried.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A retry reads the records of the run it goes on from anew. One deleted from
 * the source in between was in none of its counts: the retry of a clone whose
 * opportunity had been refused, the opportunity deleted since, ended a
 * success with nothing written and nothing said.
 */

const ACCOUNT = '001S00000000001AAA';
const DEAL = '006S00000000001AAA';

const field = (name: string, referenceTo?: string[]): FieldInfo => ({
  name,
  queryable: true,
  createable: name !== 'Id',
  updateable: name !== 'Id',
  isReference: referenceTo !== undefined,
  ...(referenceTo ? { referenceTo } : {}),
});

const FIELDS: Record<string, FieldInfo[]> = {
  Account: [field('Id'), field('Name')],
  Opportunity: [field('Id'), field('Name'), field('AccountId', ['Account'])],
};

const node = (objectApiName: string, level: number): ForgeGraphNode => ({
  objectApiName,
  recordCount: 1,
  fieldCount: 2,
  status: 'idle',
  progress: 0,
  included: true,
  piiFields: [],
  anonymizeFields: [],
  level,
  successCount: 0,
  failureCount: 0,
  errors: [],
  createableFieldCount: 1,
  estimatedSizeMB: 0,
  estimatedApiCalls: 1,
  batchStrategy: 'rest',
});

const GRAPH: ForgeGraph = {
  nodes: [node('Account', 0), node('Opportunity', 1)],
  edges: [
    {
      sourceObject: 'Account',
      targetObject: 'Opportunity',
      relationshipName: 'Opportunities',
      type: 'lookup',
    },
  ],
  totalRecords: 2,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

/** The two orgs: the target refuses the deal while `refuses`; the source cuts the reads `cut` picks. */
function orgs() {
  const source = new Map<string, Array<Record<string, unknown>>>([
    ['Account', [{ Id: ACCOUNT, Name: 'Energy One' }]],
    ['Opportunity', [{ Id: DEAL, Name: 'Deal 1', AccountId: ACCOUNT }]],
  ]);
  const state = { refuses: true, inserted: [] as string[], cut: (_soql: string): boolean => false };
  const deps: ForgeExecutorDeps = {
    describeFields: async (_org, object) => FIELDS[object] ?? [],
    queryRecords: async (org, soql) => {
      if (org === 'tgt') return [];
      if (state.cut(soql)) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
      const statement = parseSoql(soql);
      return selectFrom(source.get(statement.object) ?? [], statement);
    },
    insertRecords: async (_org, object, list) => {
      if (object === 'Opportunity' && state.refuses) {
        return list.map(() => ({
          id: '',
          success: false,
          errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: no'],
        }));
      }
      state.inserted.push(object);
      const prefix = object === 'Account' ? '001' : '006';
      return list.map(() => ({ id: `${prefix}T00000000001AAA`, success: true, errors: [] }));
    },
  };
  return { source, state, deps };
}

/** Clone the account, or retry `before`; the run's entry, as the history keeps it. */
async function clone(
  deps: ForgeExecutorDeps,
  before?: ForgeExecutionResult,
): Promise<ForgeExecutionResult> {
  const options: ExecuteOptions = {
    rootRecordId: ACCOUNT,
    rootObjectApiName: 'Account',
    beforeWrite: async () => undefined,
    stream: { store: ForgeRunStore.open(memoryRunFile()) },
    ...(before
      ? { writtenBefore: before.idRemapTable ?? {}, retried: whatTheLineLeft([before]) }
      : {}),
  };
  const summary = await new ForgeExecutor(deps).execute(
    GRAPH,
    'src',
    'tgt',
    () => undefined,
    options,
  );
  return forgeRunResult(summary, GRAPH, {
    startedAt: Date.now(),
    status: finishedRunStatus(summary),
  });
}

/** Per object, what a run says is gone from the source. */
const goneIn = (run: ForgeExecutionResult): Record<string, unknown> =>
  Object.fromEntries(
    (run.errors ?? []).flatMap(({ objectApiName, goneFromSource }) =>
      goneFromSource ? [[objectApiName, goneFromSource]] : [],
    ),
  );

describe('ForgeExecutor, a retry whose source lost records since', () => {
  it('names the row the run before it could not write, and the run ends partial', async () => {
    const { source, state, deps } = orgs();
    const first = await clone(deps);
    expect(first.rowsLeft).toEqual([{ objectApiName: 'Opportunity', sourceIds: [DEAL] }]);
    state.refuses = false;
    source.set('Opportunity', []);

    const retry = await clone(deps, first);

    expect(goneIn(retry)).toEqual({ Opportunity: { rows: 1, ids: [DEAL] } });
    expect(retry.status).toBe('partial');
    expect(state.inserted).toEqual(['Account']);
  });

  it('keeps it for the next retry, which copies it once it is back', async () => {
    const { source, state, deps } = orgs();
    const deals = source.get('Opportunity') ?? [];
    const first = await clone(deps);
    state.refuses = false;
    source.set('Opportunity', []);
    const second = await clone(deps, first);
    expect(second.rowsLeft).toEqual(first.rowsLeft);
    source.set('Opportunity', deals);

    const third = await clone(deps, second);

    expect(state.inserted).toEqual(['Account', 'Opportunity']);
    expect(goneIn(third)).toEqual({});
    expect(third.rowsLeft).toBeUndefined();
    expect(third.status).toBe('success');
  });

  it('names the record the clone starts from, and copies what is left under it', async () => {
    const { source, state, deps } = orgs();
    const first = await clone(deps);
    state.refuses = false;
    source.set('Account', []);

    const retry = await clone(deps, first);

    expect(goneIn(retry)).toEqual({ Account: { rows: 0, ids: [], startedFrom: [ACCOUNT] } });
    expect(retry.status).toBe('partial');
    expect(state.inserted).toEqual(['Account', 'Opportunity']);
  });

  it('writes nothing, and says no record gone, when the source does not answer whether it holds it', async () => {
    const { source, state, deps } = orgs();
    const first = await clone(deps);
    state.refuses = false;
    source.set('Opportunity', []);
    state.cut = (soql) => soql === `SELECT Id FROM Opportunity WHERE Id IN ('${DEAL}')`;

    await expect(clone(deps, first)).rejects.toThrow('socket hang up');

    expect(state.inserted).toEqual(['Account']);
  });

  it('says nothing of a run whose every record is there', async () => {
    const { deps } = orgs();
    const first = await clone(deps);

    const retry = await clone(deps, first);

    expect(goneIn(retry)).toEqual({});
    expect(retry.status).toBe('partial');
  });
});

import { describe, it, expect, vi } from 'vitest';
import type { Connection } from 'jsforce';
import type { ApiName, AutopilotEdge, ExecutionPlan } from '@sandforge/shared';
import {
  AutopilotExecutor,
  type AutopilotRunOptions,
  type ExecutionResult,
  type QueryFn,
} from './AutopilotExecutor.js';
import { autopilotWrites } from './autopilotWrites.js';
import { DependencyGraphBuilder } from './DependencyGraphBuilder.js';
import { RecordIdRemapper } from './RecordIdRemapper.js';
import type { SmartAnonymizer } from './SmartAnonymizer.js';
import { limitTriggerOrg, type LimitTriggerOrg } from '../../test/limitTriggerOrg.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A target whose trigger runs a query per record. Autopilot sent its records
 * 200 a call, once: the trigger passed the 100 queries a transaction allows,
 * Salesforce rolled the call back, and the object was written none of.
 */

/** A fake id: the object's prefix, then a counter. */
const id = (n: number): string => `001${String(n).padStart(12, '0')}AAA`;

/** Accounts in the order of their ids, each under the next one: a lookup its second pass fills. */
const accounts = (count: number): Record<string, unknown>[] =>
  Array.from({ length: count }, (_, i) => ({
    Id: id(i + 1),
    Name: `Account ${i + 1}`,
    ParentId: i + 1 < count ? id(i + 2) : null,
  }));

const PARENT_ID: AutopilotEdge = {
  from: 'Account' as ApiName,
  to: 'Account' as ApiName,
  fieldApiName: 'ParentId',
  relationshipType: 'hierarchical',
  required: false,
};

const PLAN: ExecutionPlan = {
  waves: [{ order: 0, objects: ['Account' as ApiName], dependsOn: [] }],
  totalRecords: 250,
  estimatedDurationSec: 1,
  estimatedApiCalls: 2,
  complianceFramework: 'none',
  anonymizationSummary: {
    totalPiiFields: 0,
    totalFieldsToAnonymize: 0,
    methodBreakdown: {
      fake: 0,
      mask: 0,
      hash: 0,
      nullify: 0,
      redact: 0,
      shuffle: 0,
      truncate: 0,
      preserve_format: 0,
      age_band: 0,
      generalize: 0,
      constant: 0,
    },
    objectsWithPii: [],
  },
  cycleResolutions: [],
};

/** Copy `rows` into `org`, 200 a page, through the writes both hosts give a run. */
async function copy(
  rows: Record<string, unknown>[],
  org: LimitTriggerOrg,
  options: AutopilotRunOptions = {},
  signal?: AbortSignal,
  edges: AutopilotEdge[] = [],
): Promise<ExecutionResult> {
  const query: QueryFn = async (_objectApiName, afterId, limit) => {
    const start = afterId === undefined ? 0 : rows.findIndex((row) => row['Id'] === afterId) + 1;
    return rows.slice(start, start + limit).map((row) => ({ ...row }));
  };
  const executor = new AutopilotExecutor({
    query,
    ...autopilotWrites(org.connection as unknown as Connection, {
      noted: (_call, send) => send(),
    }),
    anonymizer: { anonymize: (records: unknown[]) => records } as unknown as SmartAnonymizer,
    remapper: new RecordIdRemapper(),
    batchSize: 200,
  });
  return executor.execute(
    PLAN,
    edges,
    [],
    new Map([['Account', rows.length]]),
    signal,
    undefined,
    options,
  );
}

describe('AutopilotExecutor — an object whose trigger passes a Salesforce limit', () => {
  it('writes every record, each once, in smaller calls, and says what the limit cost', async () => {
    const org = limitTriggerOrg({ above: 50 });

    const result = await copy(accounts(250), org);

    expect(result).toMatchObject({
      totalSuccess: 250,
      totalFailure: 0,
      completedObjects: ['Account'],
    });
    expect(new Set(org.written.map(({ row }) => row['Name'])).size).toBe(250);
    expect(org.written).toHaveLength(250);
    expect(result.smallerCalls).toEqual([
      {
        objectApiName: 'Account',
        write: 'insert',
        notes: [
          expect.stringContaining(
            'Ledger_Trigger hit Too many SOQL queries on a call of 200: sent 50 at a time',
          ),
        ],
        cost: expect.objectContaining({ from: 200, size: 50 }),
      },
    ]);
    // Every call that wrote is counted, those sent again smaller too, and the
    // two pages read of the source.
    expect(result.apiCallsUsed).toBe(org.rest.length + 2);
  });

  it('gives the second pass the same: every lookup filled, in smaller updates', async () => {
    const org = limitTriggerOrg({ above: 50 });

    const result = await copy(accounts(120), org, {}, undefined, [PARENT_ID]);

    expect(result.lookups).toEqual({ Account: { filled: 119, refusals: [] } });
    expect(result.smallerCalls?.map(({ write }) => write)).toEqual(['insert', 'update']);
    expect(result.apiCallsUsed).toBe(org.rest.length + 1);
  });

  it('takes the calls its graph expected: each batch read, written, then given its links', async () => {
    const parent = {
      name: 'ParentId',
      type: 'reference',
      nillable: true,
      referenceTo: ['Account'],
      relationshipName: 'Parent',
    };
    const graph = new DependencyGraphBuilder().build(
      new Map([['Account', { name: 'Account', fields: [parent] }]]),
      new Map([['Account', 250]]),
      200,
    );

    const result = await copy(accounts(250), limitTriggerOrg({ above: 500 }), {}, undefined, [
      PARENT_ID,
    ]);

    expect(result.apiCallsUsed).toBe(6);
    expect(graph.stats.totalEstimatedApiCalls).toBe(6);
  });

  it('sends no smaller call past what its gate allows, and says why the records were refused', async () => {
    const org = limitTriggerOrg({ above: 50 });

    const result = await copy(accounts(120), org, { splitAllowance: 0 });

    expect(org.rest).toEqual([120]);
    expect(result).toMatchObject({ totalSuccess: 0, totalFailure: 120 });
    expect(result.objectOutcomes?.['Account'].refusals).toEqual([
      expect.objectContaining({ statusCode: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY', count: 120 }),
    ]);
    expect(result.smallerCalls?.[0].notes.join(' ')).toContain('120 not sent in smaller calls');
  });

  it('counts as not sent the records of a call the stop came before, and as refused those the limit refused', async () => {
    const org = limitTriggerOrg({ above: 50 });
    const stop = new AbortController();
    const { create } = org.connection.sobject('Account');
    // The second page goes 50 at a time from the start: the stop comes while
    // its first call is under way.
    const page = accounts(400);
    const stopping: LimitTriggerOrg = {
      ...org,
      connection: {
        ...org.connection,
        sobject: (name) => ({
          ...org.connection.sobject(name),
          create: async (rows) => {
            const answers = await create(rows);
            if (rows.some((row) => row['Name'] === 'Account 201')) stop.abort();
            return answers;
          },
        }),
      },
    };

    const result = await copy(page, stopping, {}, stop.signal);

    expect(result.stopped).toBe(true);
    expect(result.stoppedObjects).toEqual(['Account']);
    expect(result.objectOutcomes?.['Account']).toMatchObject({
      written: 250,
      failed: 0,
      notSent: 150,
    });
    expect(org.written).toHaveLength(250);
  });

  it('says the target may hold a record when a smaller call lost its answer and the user stopped', async () => {
    const org = limitTriggerOrg({ above: 50 });
    const stop = new AbortController();
    const { create } = org.connection.sobject('Account');
    // The record sent on its own is written, its answer lost, as the user stops.
    const losing: LimitTriggerOrg = {
      ...org,
      connection: {
        ...org.connection,
        sobject: (name) => ({
          ...org.connection.sobject(name),
          create: async (rows) => {
            const answers = await create(rows);
            if (rows.length > 50) return answers;
            stop.abort();
            throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
          },
        }),
      },
    };

    const result = await copy(accounts(120), losing, {}, stop.signal);

    expect(org.written).toHaveLength(1);
    // Without it, the checkpoint taken first was deleted as a run's that wrote nothing.
    expect(result).toMatchObject({ stopped: true, totalSuccess: 0, mayHaveWritten: true });
    expect(result.objectOutcomes?.['Account']).toMatchObject({ written: 0, mayHaveWritten: true });
  });

  it('says nothing of smaller calls when no limit refused one', async () => {
    const org = limitTriggerOrg({ above: 200 });

    const result = await copy(accounts(250), org);

    expect(org.rest).toEqual([200, 50]);
    expect(result.smallerCalls).toBeUndefined();
  });
});

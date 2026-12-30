import { describe, it, expect, vi } from 'vitest';
import type {
  ApiName,
  AutopilotEdge,
  AutopilotNodeFailedEvent,
  ExecutionPlan,
} from '@sandforge/shared';
import {
  AutopilotExecutor,
  type AutopilotExecutorDeps,
  type InsertFn,
  type QueryFn,
} from './AutopilotExecutor.js';
import { autopilotRunStatus, recordsOfRun } from './autopilotRunStatus.js';
import { RecordIdRemapper } from './RecordIdRemapper.js';
import type { SmartAnonymizer } from './SmartAnonymizer.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * An object whose read or call the org refuses whole, the run going on: the
 * records it kept from the target are of the plan, and a run that wrote 3 of 9
 * counted out of what it had written read "3 of 3".
 */

const LIMIT = 'LIMIT_EXCEEDED: too many requests';

const rowsOf = (prefix: string, count: number): Record<string, unknown>[] =>
  Array.from({ length: count }, (_, i) => ({
    Id: `${prefix}${String(i + 1).padStart(12, '0')}AAA`,
    LastName: `R${i + 1}`,
  }));

const planOf = (objects: string[]): ExecutionPlan => ({
  waves: objects.map((name, order) => ({ order, objects: [name as ApiName], dependsOn: [] })),
  totalRecords: 9,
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
});

/** A copy of `rows`, three records a call, with what stands in for the org's own answers. */
async function copy(
  rows: Record<string, Record<string, unknown>[]>,
  given: {
    deps?: Partial<AutopilotExecutorDeps>;
    edges?: AutopilotEdge[];
    signal?: AbortSignal;
  } = {},
) {
  let made = 0;
  const written: string[] = [];
  const insert: InsertFn = async (objectApiName, records) =>
    records.map(() => {
      written.push(objectApiName);
      return { id: `TGT${String(++made).padStart(12, '0')}AAA`, success: true, errors: [] };
    });
  const query: QueryFn = async (objectApiName, afterId, limit) => {
    const list = rows[objectApiName] ?? [];
    const start = afterId === undefined ? 0 : list.findIndex((row) => row['Id'] === afterId) + 1;
    return list.slice(start, start + limit).map((row) => ({ ...row }));
  };
  const executor = new AutopilotExecutor({
    query: given.deps?.query ?? query,
    insert,
    anonymizer: { anonymize: (records: unknown[]) => records } as unknown as SmartAnonymizer,
    remapper: new RecordIdRemapper(),
    batchSize: 3,
    ...given.deps,
  });
  const failed: AutopilotNodeFailedEvent[] = [];
  executor.on('node-failed', (event) => failed.push(event));
  const objects = Object.keys(rows);
  const result = await executor.execute(
    planOf(objects),
    given.edges ?? [],
    [],
    new Map(objects.map((name) => [name, rows[name].length])),
    given.signal,
  );
  return { result, failed, written };
}

/** The org's answer to every call but the nth of `objectApiName`, which `thrown` ends. */
const refusingCall = (objectApiName: string, nth: number, thrown: Error): InsertFn => {
  let calls = 0;
  let made = 0;
  return async (name, records) => {
    if (name === objectApiName && ++calls === nth) throw thrown;
    return records.map(() => ({
      id: `TGT${String(++made).padStart(12, '0')}AAA`,
      success: true,
      errors: [],
    }));
  };
};

describe('AutopilotExecutor: an object cut short by what its read or its call threw', () => {
  it('counts the records a call the org refused whole kept from the target, those after it with them', async () => {
    const { result, failed } = await copy(
      { Contact: rowsOf('003', 9) },
      { deps: { insert: refusingCall('Contact', 2, new Error(LIMIT)) } },
    );

    expect(result.objectOutcomes?.['Contact']).toMatchObject({
      written: 3,
      failed: 0,
      notSent: 6,
      threw: LIMIT,
    });
    expect(result.totalNotSent).toBe(6);
    expect(recordsOfRun(result)).toBe(9);
    expect(failed.map((event) => [event.partialSuccessCount, event.notSent])).toEqual([[3, 6]]);
    // The object failed, and the run was neither stopped nor did it die.
    expect(result.failedObjects).toEqual(['Contact']);
    expect(result).not.toHaveProperty('stopped');
    expect(result).not.toHaveProperty('stoppedObjects');
    expect(autopilotRunStatus(result)).toBe('partial');
  });

  it('counts the records of a call no answer came for refused, the org holding them or not, and those after it not sent', async () => {
    const lost = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });

    const { result } = await copy(
      { Contact: rowsOf('003', 9) },
      { deps: { insert: refusingCall('Contact', 2, lost) } },
    );

    expect(result.objectOutcomes?.['Contact']).toMatchObject({
      written: 3,
      failed: 3,
      refusals: [{ count: 3, message: 'read ECONNRESET' }],
      notSent: 3,
      mayHaveWritten: true,
      unanswered: 3,
    });
    expect(result.totalFailure).toBe(3);
    expect(recordsOfRun(result)).toBe(9);
  });

  it('counts the whole object when the target would not say what it takes of it', async () => {
    const { result, failed } = await copy(
      { Account: rowsOf('001', 2), Contact: rowsOf('003', 4) },
      {
        deps: {
          describeCreateableFields: async (objectApiName) => {
            if (objectApiName === 'Contact') throw new Error('UNKNOWN_EXCEPTION: try again');
            return new Set(['LastName']);
          },
        },
      },
    );

    expect(result.objectOutcomes?.['Contact']).toMatchObject({ written: 0, notSent: 4 });
    expect(result.objectOutcomes?.['Contact']?.threw).toContain('did not describe Contact');
    expect(failed.map((event) => event.notSent)).toEqual([4]);
    expect(recordsOfRun(result)).toBe(6);
  });

  it('counts an object cut short before a stop among what the run stopped never sent', async () => {
    const stop = new AbortController();
    const refusing = refusingCall('Account', 2, new Error(LIMIT));
    const { result } = await copy(
      { Account: rowsOf('001', 9), Contact: rowsOf('003', 6), Lead: rowsOf('00Q', 2) },
      {
        signal: stop.signal,
        deps: {
          insert: async (objectApiName, records) => {
            if (objectApiName === 'Contact') stop.abort();
            return refusing(objectApiName, records);
          },
        },
      },
    );

    // Three accounts and three contacts of the seventeen records of its plan.
    expect(result).toMatchObject({ stopped: true, totalSuccess: 6, totalNotSent: 11 });
    expect(result.stoppedObjects).toEqual(['Contact', 'Lead']);
    expect(recordsOfRun(result)).toBe(17);
  });

  it('counts once the emails that wait for their tasks when the read of the others threw', async () => {
    const CASE = '500000000000001AAA';
    const TASK = '00T000000000001AAA';
    const emails = rowsOf('02s', 6).map(({ Id }, i) => ({
      Id,
      Subject: `Mail ${i + 1}`,
      ParentId: CASE,
      ActivityId: TASK,
    }));
    const rows: Record<string, Record<string, unknown>[]> = {
      Case: [{ Id: CASE, Subject: 'Broken' }],
      EmailMessage: emails,
      Task: [{ Id: TASK, Subject: 'Call', WhatId: CASE }],
    };
    const { result } = await copy(rows, {
      edges: [
        ['Case', 'EmailMessage', 'ParentId'],
        ['Task', 'EmailMessage', 'ActivityId'],
        ['Case', 'Task', 'WhatId'],
      ].map(([from, to, fieldApiName]) => ({
        from: from as ApiName,
        to: to as ApiName,
        fieldApiName,
        relationshipType: 'lookup' as const,
        required: false,
      })),
      deps: {
        query: async (objectApiName, afterId, limit) => {
          if (objectApiName === 'EmailMessage' && afterId !== undefined) {
            throw new Error('QUERY_TIMEOUT: Your query request was running for too long.');
          }
          return (rows[objectApiName] ?? []).slice(0, limit).map((row) => ({ ...row }));
        },
      },
    });

    // Three were read and went in once the task had; three were never read.
    expect(result.objectOutcomes?.['EmailMessage']).toMatchObject({ written: 3, notSent: 3 });
    expect(result.failedObjects).toEqual(['EmailMessage']);
    expect(recordsOfRun(result)).toBe(8);
  });
});

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ForgeExecutionResult } from '@sandforge/shared';
import type { ExecutionSummary } from '../../modules/forge/ForgeExecutor.js';
import { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import { listForgeRunEnded, listForgeRunStopped } from './forgeRunListed.js';

const RUN = 'run-1';

/** Accounts and contacts written, a deal refused, and an account the target already held. */
const WROTE = [
  { objectApiName: 'Account', created: 10, linked: 1 },
  { objectApiName: 'Contact', created: 200, updated: 3, linked: 0 },
];
const REFUSED = [
  { objectApiName: 'Opportunity', stage: 'insert', failedCount: 1, message: 'refused' },
];

let tracker: LiveOperationTracker;
beforeEach(() => {
  tracker = new LiveOperationTracker();
  tracker.register(RUN, 'forge', 'Executing forge operation');
  // The objects it was through, as its last progress counted them.
  tracker.updateProgress(RUN, 50, 10, 0, 'Inserting Contact');
});
afterEach(() => tracker.dispose());

describe('listForgeRunEnded', () => {
  const ended = (status: ForgeExecutionResult['status']): ForgeExecutionResult =>
    ({
      status,
      idRemapByObject: WROTE,
      errors: REFUSED,
      linkedExistingCount: 1,
    }) as unknown as ForgeExecutionResult;

  it.each([
    ['success', 'completed'],
    ['partial', 'partial'],
    ['failure', 'failed'],
  ] as const)(
    'lists a run that ended %s as %s, with every record it went through',
    (as, listed) => {
      listForgeRunEnded(tracker, RUN, ended(as), false);

      expect(tracker.get(RUN)).toMatchObject({ status: listed, atEnd: { records: 215 } });
    },
  );

  it('says of a simulation, which writes nothing, no record handled', () => {
    listForgeRunEnded(tracker, RUN, ended('success'), true);

    expect(tracker.get(RUN)?.status).toBe('completed');
    expect(tracker.get(RUN)).not.toHaveProperty('atEnd');
  });
});

describe('listForgeRunStopped', () => {
  const partial = {
    remapByObject: WROTE,
    errors: REFUSED,
    linkedCount: 1,
  } as unknown as ExecutionSummary;

  it('counts what a cancelled run had written of the object it was at, and offers to take it up', () => {
    listForgeRunStopped(tracker, RUN, { cancelled: true, error: undefined }, partial, 'forge-9');

    expect(tracker.get(RUN)).toMatchObject({
      status: 'cancelled',
      atEnd: { records: 215 },
      processedRecords: 215,
      resumeRun: 'forge-9',
    });
  });

  it('says why a run failed, with what it had written', () => {
    const error = new Error('INVALID_SESSION_ID');
    listForgeRunStopped(tracker, RUN, { cancelled: false, error }, partial, undefined);

    expect(tracker.get(RUN)).toMatchObject({
      status: 'failed',
      error: 'INVALID_SESSION_ID',
      atEnd: { records: 215 },
    });
    expect(tracker.get(RUN)).not.toHaveProperty('resumeRun');
  });

  it('counts nothing for a run that says nothing of what it did', () => {
    const error = new Error('refused');
    listForgeRunStopped(tracker, RUN, { cancelled: false, error }, undefined, undefined);

    expect(tracker.get(RUN)).not.toHaveProperty('atEnd');
    expect(tracker.get(RUN)?.processedRecords).toBe(10);
  });
});

import { describe, it, expect } from 'vitest';
import type {
  ForgeExecutionError,
  ForgeExecutionResult,
  ForgeGraph,
  ForgeGraphNode,
} from '@sandforge/shared';
import {
  failuresOf,
  graphAsRan,
  isRunNote,
  leftToWrite,
  retryInHistory,
  stoppedPartWay,
} from './runLeft';
import {
  RUN_NOTES,
  SECOND_PASS_REPORT,
  SKIPPED_WHOLE,
  TRAP_REFUSALS,
  UNMATCHED_REFERENCE_DATA,
} from './testing/forgeRunReports';

/** A report of the run, failing one record at insert unless told otherwise. */
function report(
  objectApiName: string,
  fields: Partial<ForgeExecutionError> = {},
): ForgeExecutionError {
  return {
    objectApiName,
    stage: 'insert',
    failedCount: 1,
    attemptedCount: 1,
    samples: [],
    ...fields,
  };
}

function node(objectApiName: string, fields: Partial<ForgeGraphNode> = {}): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 3,
    fieldCount: 12,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 10,
    estimatedSizeMB: 0.1,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
    ...fields,
  };
}

const GRAPH: ForgeGraph = {
  nodes: [node('Account'), node('Contact')],
  edges: [],
  totalRecords: 6,
  estimatedSizeMB: 0.2,
  estimatedDurationSeconds: 1,
};

/** A partial run as the history keeps it: its accounts in, one contact refused. */
const PARTIAL: ForgeExecutionResult = {
  forgeId: 'forge-1',
  status: 'partial',
  graph: GRAPH,
  duration: 1000,
  timestamp: '2026-10-01T08:00:00.000Z',
  idRemapCount: 1,
  idRemapTable: { '001000000000001AAA': '001000000000101AAA' },
  errors: [report('Contact')],
  sourceOrgId: 'org-src',
  targetOrgId: 'org-tgt',
  config: {
    inputMode: 'record',
    recordId: '001000000000001AAA',
    depth: 'direct',
    anonymizePII: false,
    skipEmpty: false,
    batchSize: 'auto',
  },
};

/** The mark a removal of the run's records leaves on its entry. */
const REMOVED = {
  removedAt: '2026-10-02T08:00:00.000Z',
  deleted: 1,
  alreadyGone: 0,
  kept: 0,
  refused: 0,
};

describe('which reports of the run are notes', () => {
  it('takes a scope report that fails and skips nothing, and reference data whatever it counts', () => {
    for (const note of RUN_NOTES) expect(isRunNote(note)).toBe(true);
    expect(isRunNote(UNMATCHED_REFERENCE_DATA)).toBe(true);
  });

  it('leaves out a report that failed a record, one at another stage and an object skipped whole', () => {
    for (const refusal of TRAP_REFUSALS) expect(isRunNote(refusal)).toBe(false);
    expect(isRunNote(report('Opportunity', { stage: 'scope', failedCount: 3 }))).toBe(false);
    expect(isRunNote(report('Contact', { stage: 'query', failedCount: 0 }))).toBe(false);
    expect(isRunNote(SKIPPED_WHOLE)).toBe(false);
    expect(isRunNote(SECOND_PASS_REPORT)).toBe(false);
  });

  it('keeps the failures alone of a run that took both', () => {
    expect(failuresOf([...RUN_NOTES, SKIPPED_WHOLE, UNMATCHED_REFERENCE_DATA])).toEqual([
      SKIPPED_WHOLE,
    ]);
  });
});

describe('a run that stopped before its end', () => {
  it('is one cancelled, one its window closed under, and one an error ended', () => {
    expect(stoppedPartWay({ ...PARTIAL, cancelled: true })).toBe(true);
    expect(stoppedPartWay({ ...PARTIAL, interrupted: true })).toBe(true);
    // Notes say nothing of why it failed: an error ended it.
    expect(stoppedPartWay({ ...PARTIAL, status: 'failure', errors: [...RUN_NOTES] })).toBe(true);
  });

  it('is none that went to its end and says what failed, a record or a read', () => {
    expect(stoppedPartWay(PARTIAL)).toBe(false);
    expect(stoppedPartWay({ ...PARTIAL, status: 'failure' })).toBe(false);
    expect(
      stoppedPartWay({ ...PARTIAL, status: 'failure', errors: [], failedReads: ['Account'] }),
    ).toBe(false);
    expect(stoppedPartWay({ ...PARTIAL, status: 'success', errors: [] })).toBe(false);
  });

  it('is no simulation, which wrote nothing', () => {
    expect(stoppedPartWay({ ...PARTIAL, dryRun: true, cancelled: true })).toBe(false);
    expect(leftToWrite({ ...PARTIAL, dryRun: true })).toBe(false);
  });
});

describe('what a run left to write', () => {
  it('is a row refused, a read that failed, what an earlier part of it lost, or what its source no longer held', () => {
    expect(leftToWrite(PARTIAL)).toBe(true);
    expect(leftToWrite({ ...PARTIAL, errors: [], failedReads: ['Case'] })).toBe(true);
    const earlier = report('Contact', {
      stage: 'scope',
      failedCount: 0,
      refusedEarlier: { rows: 2, codes: ['REQUIRED_FIELD_MISSING'] },
    });
    expect(leftToWrite({ ...PARTIAL, errors: [earlier] })).toBe(true);
    const gone = report('Contact', {
      stage: 'scope',
      failedCount: 0,
      goneFromSource: { rows: 1, ids: ['003000000000001AAA'] },
    });
    expect(leftToWrite({ ...PARTIAL, errors: [gone] })).toBe(true);
  });

  it('is nothing of a run that wrote it all, whatever it noted', () => {
    expect(leftToWrite({ ...PARTIAL, status: 'success', errors: [...RUN_NOTES] })).toBe(false);
  });
});

describe('the retry the history offers', () => {
  it('is offered of a partial run that kept what it wrote', () => {
    expect(retryInHistory(PARTIAL, [PARTIAL])).toEqual({ offers: 'retry' });
  });

  it.each<[string, Partial<ForgeExecutionResult>]>([
    ['nothing is left to write', { status: 'success', errors: [] }],
    ['it can be taken up where it stopped instead', { resumable: true }],
    ['it kept no configuration', { config: undefined }],
    ['it kept no record of what it wrote', { idRemapTable: undefined }],
    ['the journal of its ids is gone', { journalGone: true }],
    ['its records were deleted', { undo: REMOVED }],
  ])('is not when %s', (_why, fields) => {
    const run: ForgeExecutionResult = { ...PARTIAL, ...fields };
    expect(retryInHistory(run, [run])).toBeUndefined();
  });

  it('is offered of the last run of a clone alone: from an earlier one, what the later wrote goes in twice', () => {
    const retry: ForgeExecutionResult = {
      ...PARTIAL,
      forgeId: 'forge-2',
      retryOf: 'forge-1',
      timestamp: '2026-10-01T09:00:00.000Z',
    };
    expect(retryInHistory(PARTIAL, [retry, PARTIAL])).toBeUndefined();
    expect(retryInHistory(retry, [retry, PARTIAL])).toEqual({ offers: 'retry' });
  });

  it('is not of a run built on one whose records were deleted since', () => {
    const removed: ForgeExecutionResult = { ...PARTIAL, undo: REMOVED };
    const retry = { ...PARTIAL, forgeId: 'forge-2', retryOf: 'forge-1' };
    expect(retryInHistory(retry, [retry, removed])).toBeUndefined();
  });

  it('is to delete and clone again for the whole org, whose entry lost the relations a run orders its writes by', () => {
    const wholeOrg: ForgeExecutionResult = { ...PARTIAL, graph: { ...GRAPH, withoutEdges: true } };
    expect(retryInHistory(wholeOrg, [wholeOrg])).toEqual({ offers: 'cloneAgain' });
    // Its journal taken up since, the later part is the one that says it.
    const later: ForgeExecutionResult = {
      ...wholeOrg,
      forgeId: 'forge-2',
      retryOf: 'forge-1',
      timestamp: '2026-10-01T09:00:00.000Z',
    };
    expect(retryInHistory(wholeOrg, [later, wholeOrg])).toBeUndefined();
    expect(retryInHistory(later, [later, wholeOrg])).toEqual({ offers: 'cloneAgain' });
    for (const fields of [
      { errors: [], status: 'success' },
      { resumable: true },
      { undo: REMOVED },
      { journalGone: true },
    ] satisfies Array<Partial<ForgeExecutionResult>>) {
      const run: ForgeExecutionResult = { ...wholeOrg, ...fields };
      expect(retryInHistory(run, [run])).toBeUndefined();
    }
  });

  it('comes back to the run before once the later one is gone, and waits while some of it may be left', () => {
    const at = '2026-10-02T09:00:00.000Z';
    const retry: ForgeExecutionResult = {
      ...PARTIAL,
      forgeId: 'forge-2',
      retryOf: 'forge-1',
      timestamp: '2026-10-01T09:00:00.000Z',
    };
    const runs = [retry, PARTIAL];
    const taken = (whole: boolean) => (run: ForgeExecutionResult) =>
      run.forgeId === 'forge-2' ? { whole, at } : undefined;
    expect(retryInHistory(PARTIAL, runs, taken(true))).toEqual({ offers: 'retry' });
    expect(retryInHistory(retry, runs, taken(true))).toBeUndefined();
    expect(retryInHistory(PARTIAL, runs, taken(false))).toEqual({
      offers: 'deleteFirst',
      run: retry,
    });
    const some = { ...retry, undo: { ...REMOVED, kept: 1 } };
    expect(retryInHistory(PARTIAL, [some, PARTIAL])).toEqual({ offers: 'deleteFirst', run: some });
  });
});

describe('the graph of a run of the history, as it left each object', () => {
  const statuses = (run: ForgeExecutionResult): Record<string, string> =>
    Object.fromEntries(graphAsRan(run).nodes.map((n) => [n.objectApiName, n.status]));

  it('says what was written, what failed whole and what was skipped, where the entry kept each to start', () => {
    const run: ForgeExecutionResult = {
      ...PARTIAL,
      graph: {
        ...GRAPH,
        nodes: ['Account', 'Contact', 'Case', 'Invoice__c', 'Lead', 'Task'].map((name) =>
          node(name, { included: name !== 'Task' }),
        ),
      },
      readByObject: [
        { objectApiName: 'Account', read: 1 },
        { objectApiName: 'Contact', read: 1 },
      ],
      idRemapByObject: [{ objectApiName: 'Account', created: 1, linked: 0 }],
      errors: [report('Contact'), report('Invoice__c', { skipped: true, failedCount: 0 })],
      failedReads: ['Case'],
    };
    expect(statuses(run)).toEqual({
      Account: 'done',
      Contact: 'error',
      Case: 'error',
      Invoice__c: 'skipped',
      Lead: 'skipped',
      Task: 'skipped',
    });
  });

  it('leaves to start what a run that stopped never reached', () => {
    const run: ForgeExecutionResult = {
      ...PARTIAL,
      cancelled: true,
      errors: [],
      idRemapByObject: [{ objectApiName: 'Account', created: 1, linked: 0 }],
    };
    expect(statuses(run)).toEqual({ Account: 'done', Contact: 'idle' });
  });

  it('shows done an object some of whose rows went in', () => {
    const run: ForgeExecutionResult = {
      ...PARTIAL,
      idRemapByObject: [
        { objectApiName: 'Account', created: 1, linked: 0 },
        { objectApiName: 'Contact', created: 2, linked: 0 },
      ],
    };
    expect(statuses(run)).toEqual({ Account: 'done', Contact: 'done' });
  });
});

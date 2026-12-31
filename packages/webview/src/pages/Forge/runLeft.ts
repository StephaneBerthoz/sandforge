/**
 * What a run left to write, read from its result alone: the results of a run
 * just ended and its line in the history offer the same retry by it. The
 * history offered none: a window reloaded, or the results left, took the
 * retry of a partial run away, and cloning it again wrote it twice.
 */
import { forgeCutInItsLine, forgeWentOnSince } from '@sandforge/shared';
import type {
  ForgeExecutionError,
  ForgeExecutionResult,
  ForgeGraph,
  ForgeNodeStatus,
  ForgeRewoundOf,
} from '@sandforge/shared';

/**
 * Whether a report of the run is a note: one at the `scope` stage that counts
 * no failed record and does not skip its object — a lookup left empty because
 * its record is not in the clone, rows the platform writes itself, a check of
 * the target that could not be made. The run's status and its audit entry
 * read its reports the same way (`forgeAuditObjects`). A read that failed
 * counts no row either in a record-scoped run, which never learned how many
 * its scope held, and is a failure; so is an object skipped whole, whose
 * report may count none. Reference data the target holds no match for is a
 * note whatever it counts: never meant to be written, its rows are neither
 * written nor failed, as the run's totals and the audit trail count them, and
 * listed with the failures they swelled the panel's count of failed records.
 */
export function isRunNote(error: ForgeExecutionError): boolean {
  if (error.referenceData === true) return true;
  return error.stage === 'scope' && error.failedCount === 0 && error.skipped !== true;
}

/** The reports that are failures: neither notes nor reference data the target has no match for. */
export function failuresOf(reports: readonly ForgeExecutionError[]): ForgeExecutionError[] {
  return reports.filter((report) => !isRunNote(report));
}

/**
 * Whether a run stopped before its end, as its entry says it: on a cancel, on
 * a window closed under it, or on an error — which no report of a record and
 * no object unread says, where a run that went to its end and failed has one.
 */
export function stoppedPartWay(run: ForgeExecutionResult): boolean {
  if (run.dryRun) return false;
  return (
    run.cancelled === true ||
    run.interrupted === true ||
    (run.status === 'failure' &&
      failuresOf(run.errors ?? []).length === 0 &&
      (run.failedReads ?? []).length === 0)
  );
}

/**
 * Whether a run left something for a retry to write: it stopped before its
 * end, failed a row, a read or an object, or an earlier part of it did, which
 * a retry writes too; or its source no longer held a record it was to copy,
 * which a retry writes once it is back.
 */
export function leftToWrite(run: ForgeExecutionResult): boolean {
  if (run.dryRun) return false;
  const reports = run.errors ?? [];
  return (
    stoppedPartWay(run) ||
    failuresOf(reports).length > 0 ||
    reports.some(
      (report) => report.refusedEarlier !== undefined || report.goneFromSource !== undefined,
    ) ||
    (run.failedReads ?? []).length > 0
  );
}

/** What the history says of a retry of a run that left something to write. */
export type RetryInHistory =
  /** Offered: what is left is written from here. */
  | { offers: 'retry' }
  /**
   * Not while `run`, which went on from it, may have records left: it can be
   * gone on with no more, records of its line having been deleted or rewound,
   * and what is left of it would be written a second time.
   */
  | { offers: 'deleteFirst'; run: ForgeExecutionResult }
  /**
   * None to offer: a clone of the whole org is kept without the relations a
   * retry orders its writes by, and is deleted, then cloned again.
   */
  | { offers: 'cloneAgain' };

/**
 * The retry the history offers of `run`, or what is to do first: something is
 * left to write, and what a retry links to is kept, no record of its line
 * deleted or rewound. Of the runs of one clone, the last alone: retried from
 * an earlier one, what the later wrote goes in twice, unless its records are
 * gone too. A run taken up where it stopped is offered that instead.
 *
 * @param runs - The entries of the history.
 * @param rewound - What the rewinds of the target did of each.
 */
export function retryInHistory(
  run: ForgeExecutionResult,
  runs: readonly ForgeExecutionResult[],
  rewound?: ForgeRewoundOf,
): RetryInHistory | undefined {
  if (
    !leftToWrite(run) ||
    run.resumable === true ||
    run.config === undefined ||
    run.journalGone === true ||
    forgeCutInItsLine(run, runs, rewound) !== undefined
  ) {
    return undefined;
  }
  const since = forgeWentOnSince(run, runs, rewound);
  if (since !== undefined && forgeCutInItsLine(since, runs, rewound) === undefined) {
    return undefined;
  }
  if (run.graph.withoutEdges === true) return { offers: 'cloneAgain' };
  if (run.idRemapTable === undefined) return undefined;
  return since === undefined ? { offers: 'retry' } : { offers: 'deleteFirst', run: since };
}

/** How `run` left an object of its graph, from what its entry says of it. */
function endedAs(
  { objectApiName, included, status }: ForgeGraph['nodes'][number],
  run: ForgeExecutionResult,
): ForgeNodeStatus {
  if (!included) return status === 'idle' ? 'skipped' : status;
  if (run.failedReads?.includes(objectApiName)) return 'error';
  const failed = failuresOf(run.errors ?? []).filter((r) => r.objectApiName === objectApiName);
  if (failed.some((report) => report.skipped === true)) return 'skipped';
  const read = run.readByObject?.find((r) => r.objectApiName === objectApiName);
  const wrote = (run.idRemapByObject ?? []).some(
    (o) => o.objectApiName === objectApiName && o.created + o.linked + (o.updated ?? 0) > 0,
  );
  if (failed.some((report) => report.failedCount > 0) && !wrote) return 'error';
  if (read || wrote) return 'done';
  return stoppedPartWay(run) ? 'idle' : 'skipped';
}

/**
 * The graph of a run of the history with each object as the run left it. The
 * entry keeps the graph as the run was sent it, every object still to start:
 * its results, opened from the history, said that none had been.
 */
export function graphAsRan(run: ForgeExecutionResult): ForgeGraph {
  return {
    ...run.graph,
    nodes: run.graph.nodes.map((node) => ({ ...node, status: endedAs(node, run) })),
  };
}

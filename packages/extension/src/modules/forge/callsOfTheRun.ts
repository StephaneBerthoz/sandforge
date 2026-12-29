/**
 * What a run says of the calls it sent besides one per 200 of its rows: those
 * a limit of the target's automation made smaller, and, beside the requests
 * it sent in all, those it sent again and why.
 */

import type { CallsSentAgainFor } from '../../core/common/callsSentAgain.js';
import {
  allowedFor,
  notSplitNote,
  smallerCallsNote,
  type CallOp,
  type LimitSplitting,
  type SmallerCalls,
} from '../../core/common/governorLimit.js';
import type { ExecutionObjectError } from './ForgeExecutor.js';

/** The operations of a run's writes, its lookups' updates among them. */
const RUN_OPS: readonly CallOp[] = ['insert', 'upsert', 'update'];

/**
 * The run's note of an object a limit of the target's automation refused a
 * call of, among its notes as the panel, the report and the command line read
 * them (`stage: 'scope'`, no row failed by it — the rows still refused are
 * among the object's failures already, each with its sentence): how many
 * records went at what size, or were refused for the limit, then which
 * automation hit which limit on a call of what size, and what it cost in
 * calls. Its message starts with no code: no error's help hangs on it.
 */
function smallerCallsReportOf(report: SmallerCalls, allowed: number): ExecutionObjectError {
  const { objectApiName } = report;
  const what = report.op === 'update' ? 'lookup updates' : 'records';
  const refused = report.alone + report.notSplit + report.keptWhole;
  const summary =
    report.to < report.from && report.rows > 0
      ? `${objectApiName}: ${report.rows} ${what} sent ${report.to} at a time`
      : `${objectApiName}: ${refused} ${what} refused for a Salesforce limit`;
  return {
    objectApiName,
    stage: 'scope',
    failedCount: 0,
    attemptedCount: report.rows,
    samples: [
      {
        recordSummary: summary,
        messages: [
          smallerCallsNote(report),
          ...(report.notSplit > 0 ? [notSplitNote(report.notSplit, allowed, 'run')] : []),
        ],
      },
    ],
  };
}

/**
 * The run's notes of the objects a limit refused a call of, once per object
 * and operation, whichever nodes and passes wrote them: see
 * `smallerCallsReportOf`. An object refused but neither sent smaller nor
 * left refused — the run stopped before its smaller calls — has no note: it
 * would say 0 records.
 */
export function smallerCallsReports(splitting: LimitSplitting): ExecutionObjectError[] {
  return RUN_OPS.flatMap((op) =>
    splitting.sizes
      .reports(op)
      .filter((report) => report.rows + report.alone + report.notSplit + report.keptWhole > 0)
      .map((report) =>
        smallerCallsReportOf(
          report,
          allowedFor(splitting.allowance, { objectApiName: report.objectApiName, op }),
        ),
      ),
  );
}

/**
 * The requests a run sent, as its summary says them (`apiCalls`), and those of
 * its calls it sent again (`callsSentAgain`): nothing of either where its deps
 * count none, or nothing went again.
 *
 * @param now - The requests its deps have counted by now.
 */
export function requestsOfTheRun(
  run: { requestsBefore?: number; splitting: LimitSplitting },
  now: number | undefined,
): { apiCalls?: number; callsSentAgain?: readonly CallsSentAgainFor[] } {
  const { sizes, again } = run.splitting;
  const smaller = sizes.reports().reduce((calls, { extraCalls }) => calls + extraCalls, 0);
  const callsSentAgain = again.list(smaller);
  return {
    ...(run.requestsBefore !== undefined && now !== undefined
      ? { apiCalls: now - run.requestsBefore }
      : {}),
    ...(callsSentAgain.length > 0 ? { callsSentAgain } : {}),
  };
}

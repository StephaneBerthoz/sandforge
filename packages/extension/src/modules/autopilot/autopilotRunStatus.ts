import type { AutopilotRunStatus, LinkedWithoutField } from '@sandforge/shared';
import {
  directRelationsFell,
  type DirectRelationsSaid,
} from '../../core/common/directRelations.js';
import { ACCOUNT_CONTACT_RELATION } from '../../core/common/platformRecords.js';
import type { ExecutionResult } from './AutopilotExecutor.js';

/**
 * How a run ended: the one reading of its result that its exit code, `--json`,
 * the panel and the audit trail all give — but for a stopped run, which the
 * audit trail records stopped, or cancelled once it wrote or had a record
 * refused. A failure when it died or produced
 * only failures. Partial when the target refused some of what it wrote, an
 * object of it failed, a record it wrote stands without a lookup it tried to
 * fill or at the draft status it was born with, the relation the platform makes
 * of a contact with its account lacks what the source holds of it, the target
 * having refused the update, a relation of an event was linked without its
 * invitation or its answer, it could not read the names
 * of an object it copies, which a text it wrote may still say, or it was
 * stopped.
 *
 * A lookup or a status refused after the waves counts in none of the run's
 * totals: the record is written. Read from the totals alone, such a run ended
 * a success, its records in the target without the links between them, or
 * orders left drafts. A record the run linked to is a record it found its
 * place for, as Forge and Seed count it: a refusal beside linked records is
 * no run that produced only failures.
 *
 * Apart from the executor, which the extension loads once its services are up:
 * the handler, loaded with the extension, reads it too.
 */
export function autopilotRunStatus(
  result: Pick<
    ExecutionResult,
    | 'fatalError'
    | 'totalSuccess'
    | 'totalLinked'
    | 'totalFailure'
    | 'failedObjects'
    | 'stopped'
    | 'lookups'
    | 'statuses'
    | 'namesInTexts'
    | 'objectOutcomes'
  >,
): AutopilotRunStatus {
  if (result.fatalError !== undefined) return 'failure';
  if (result.totalFailure > 0 || result.failedObjects.length > 0) {
    return result.totalSuccess + (result.totalLinked ?? 0) > 0 ? 'partial' : 'failure';
  }
  const leftUnfinished = [
    ...Object.values(result.lookups ?? {}),
    ...Object.values(result.statuses ?? {}),
  ].some((outcome) => outcome.refusals.length > 0);
  const namesUnread = (result.namesInTexts?.unread ?? []).length > 0;
  const relationsFell = Object.values(result.objectOutcomes ?? {}).some(
    (outcome) =>
      directRelationsFell(outcome.directRelations) || outcome.linkedWithout !== undefined,
  );
  return leftUnfinished || relationsFell || namesUnread || result.stopped === true
    ? 'partial'
    : 'success';
}

/** Say on a run's result how many records of its plan a stop, or what cut the run or an object short, kept from the target. */
export function sayNotSent(result: ExecutionResult): void {
  const notSent = Object.values(result.objectOutcomes ?? {}).reduce(
    (sum, outcome) => sum + (outcome.notSent ?? 0),
    0,
  );
  if (notSent > 0) result.totalNotSent = notSent;
}

/**
 * The records its page counts what a run wrote out of. Those of a run
 * stopped, that died, or an object of which was cut short, are its plan's:
 * counted out of what it went through, one stopped at 26 of its 35 records
 * read "26 of 26", as one that wrote all.
 */
export function recordsOfRun(
  result: Pick<
    ExecutionResult,
    | 'totalSuccess'
    | 'totalFailure'
    | 'totalSkipped'
    | 'totalLinked'
    | 'totalNotSent'
    | 'stopped'
    | 'fatalError'
  >,
): number {
  const wentThrough = result.totalSuccess + result.totalFailure + result.totalSkipped;
  const cut =
    result.stopped === true ||
    result.fatalError !== undefined ||
    result.totalNotSent !== undefined;
  return cut ? wentThrough + (result.totalLinked ?? 0) + (result.totalNotSent ?? 0) : wentThrough;
}

/**
 * The relations of contacts with their own accounts the run linked to the
 * platform's, and what they were given, for the page. Nothing when none was.
 */
export function directRelationsOfRun(result: Pick<ExecutionResult, 'objectOutcomes'>): {
  directRelations?: DirectRelationsSaid;
} {
  const said = result.objectOutcomes?.[ACCOUNT_CONTACT_RELATION]?.directRelations;
  return said ? { directRelations: said } : {};
}

/**
 * The relations of events the run linked without a field of the source's, by
 * their object, for the page. Nothing when none was.
 */
export function linkedWithoutOfRun(result: Pick<ExecutionResult, 'objectOutcomes'>): {
  linkedWithout?: Array<LinkedWithoutField & { objectApiName: string }>;
} {
  const said = Object.entries(result.objectOutcomes ?? {}).flatMap(([objectApiName, outcome]) =>
    (outcome.linkedWithout ?? []).map((left) => ({ objectApiName, ...left })),
  );
  return said.length > 0 ? { linkedWithout: said } : {};
}

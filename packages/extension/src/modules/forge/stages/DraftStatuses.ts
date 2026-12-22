/**
 * The statuses of the orders and contracts a run writes as drafts.
 *
 * The platform takes no order born past Draft, and no product on one that is:
 * they are written as drafts, and each is owed the status it has in the
 * source until every record under it is written.
 */
import type { ExecutionErrorSample, ExecutionObjectError } from '../ForgeExecutor.js';

/** A status a record written as a draft is owed: the one it has in the source. */
export interface StatusOwed {
  objectApiName: string;
  /** The record's id in the target. */
  id: string;
  status: string;
}

/** The records of an object left drafts, as the run reports them. */
export function leftDraft(
  objectApiName: string,
  failedCount: number,
  attemptedCount: number,
  samples: ExecutionErrorSample[],
): ExecutionObjectError {
  // Marked: these records are in the target, and counted among the created.
  // Without the mark, a run that left every order a draft ended a success.
  return {
    objectApiName,
    stage: 'insert',
    failedCount,
    attemptedCount,
    samples,
    leftDraft: true,
  };
}

/** How a sample names a record left a draft, with the status it is owed. */
const named = ({ objectApiName, id, status }: StatusOwed): string =>
  `${objectApiName} ${id} Status=${status}`;

/**
 * The report of an object's records a run that stopped before its end wrote
 * as drafts and never gave their status back.
 *
 * @param count - How many they are.
 * @param some - Some of them, to name.
 */
export function draftsLeftByAStop(
  objectApiName: string,
  count: number,
  some: readonly Omit<StatusOwed, 'objectApiName'>[],
): ExecutionObjectError {
  return leftDraft(
    objectApiName,
    count,
    count,
    some.slice(0, 3).map(({ id, status }) => ({
      recordSummary: named({ objectApiName, id, status }),
      messages: [
        'Written as a draft, and the run stopped before giving it this status back: it stays a draft.',
      ],
    })),
  );
}

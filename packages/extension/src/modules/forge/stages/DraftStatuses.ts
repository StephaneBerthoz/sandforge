/**
 * The statuses of the orders and contracts a run writes as drafts.
 *
 * The platform takes no order born past Draft, and no product on one that is:
 * they are written as drafts, and each is owed the status it has in the
 * source until every record under it is written.
 */
import type { StatusCategories } from '../../../core/common/platformRecords.js';
import type {
  ExecutionErrorSample,
  ExecutionObjectError,
  ForgeExecutorDeps,
} from '../ForgeExecutor.js';
import { heldInTheTarget } from './RetriedRows.js';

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

/**
 * Of records the run a retry retries wrote as drafts, those the target still
 * holds as drafts: the ones owed their status. One past Draft has it back
 * already, or someone moved it on, and is left as it is. Those the target
 * would not tell of are reported, and given nothing.
 */
export async function stillDrafts(
  org: { queryRecords: ForgeExecutorDeps['queryRecords']; targetOrgId: string },
  objectApiName: string,
  owed: readonly StatusOwed[],
  known: StatusCategories,
): Promise<{ drafts: StatusOwed[]; unread?: ExecutionObjectError }> {
  if (owed.length === 0) return { drafts: [] };
  const { held, unread, why } = await heldInTheTarget(
    org,
    objectApiName,
    owed.map(({ id }) => id),
    ['Status'],
  );
  const drafts = owed.filter(
    ({ id }) => known.categoryOf.get(String(held.get(id.slice(0, 15))?.['Status'])) === 'Draft',
  );
  if (unread.size === 0) return { drafts };
  const notSaid = owed.filter(({ id }) => unread.has(id.slice(0, 15)));
  return {
    drafts,
    unread: leftDraft(
      objectApiName,
      notSaid.length,
      owed.length,
      notSaid.slice(0, 3).map((entry) => ({
        recordSummary: named(entry),
        messages: [
          `Written as a draft by the run retried, and the target did not say whether it still is (${why ?? 'no reason given'}): ` +
            'it was not given this status back. Retry once it answers.',
        ],
      })),
    ),
  };
}

/** What a dry run says of the drafts a retry would give their status back. */
export function statusesToGiveBackNote(objectApiName: string, count: number): ExecutionObjectError {
  return {
    objectApiName,
    stage: 'scope',
    failedCount: 0,
    attemptedCount: 0,
    samples: [
      {
        recordSummary: `${objectApiName} (${count} left as ${count === 1 ? 'a draft' : 'drafts'})`,
        messages: [
          'Written by the run retried, which never gave them back the status they have in the source: a retry does.',
        ],
      },
    ],
  };
}

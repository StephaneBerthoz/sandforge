/**
 * Of what hangs outside a checkpoint from the records a rewind deletes, what
 * Salesforce wrote of its own about them, told apart from what someone made:
 * it goes with those records, and asks for nothing they do not.
 *
 * - The posts of their creation and of a change to a field their feed follows,
 *   that nobody commented or liked (`core/common/platformPosts.ts`).
 * - The items in which a duplicate rule reported them (`DuplicateRecordItem`),
 *   as a removal of a run reads them (`PLATFORM_ADDED`). The sets those are in
 *   are read apart (`rewindDuplicateSets.ts`).
 * - The copies of an event in the calendars of the users it invites, which go
 *   with it: the event is counted, once.
 *
 * Counted as records made since outside the checkpoint, they kept what they
 * are about: the rewind line a run printed left 627 cases of that run, with
 * the accounts they name, for the posts of their creation, and two contacts
 * for the items that reported them alike, where nobody else had written.
 */

import {
  POST_COLUMNS,
  POST_OBJECT,
  unansweredPlatformPost,
} from '../../core/common/platformPosts.js';
import { COPY_FLAG, EVENT, isCopyForAnInvitee } from '../../core/common/calendarRows.js';
import { RECORD_CREATED_POST } from '../../core/common/platformRecords.js';

/** How a read of a child object tells what Salesforce wrote of its own. */
export interface PlatformRowsRead {
  /** The columns it takes beside the record's id and its parent. */
  readonly columns: readonly string[];
  /** Whether a row read with them is one Salesforce wrote. */
  isPlatform(row: Readonly<Record<string, unknown>>): boolean;
}

/** By the child object and its lookup to the record, how each is told. */
const TOLD: ReadonlyMap<string, PlatformRowsRead> = new Map([
  [
    `${POST_OBJECT}.${RECORD_CREATED_POST.parent}`,
    { columns: POST_COLUMNS, isPlatform: unansweredPlatformPost },
  ],
  ['DuplicateRecordItem.RecordId', { columns: [], isPlatform: () => true }],
]);

/** An event names an account, a contact or a deal by one lookup or another: its copies name what it names. */
const COPIES: PlatformRowsRead = {
  columns: [COPY_FLAG],
  isPlatform: (row) => isCopyForAnInvitee(EVENT, row),
};

/** How to tell what Salesforce wrote among the `child` records that name a record in `field`; none for any other object. */
export function platformRowsUnder(child: string, field: string): PlatformRowsRead | undefined {
  return child === EVENT ? COPIES : TOLD.get(`${child}.${field}`);
}

/** Records of an object outside the checkpoint, and those they hang from, by key. */
export interface OutsideHeld {
  records: Set<string>;
  parents: Set<string>;
}

/** What was held per object, as a diff counts it, in the order of the objects' names. */
export function countsOf(
  held: ReadonlyMap<string, OutsideHeld>,
): Array<{ objectApiName: string; count: number; parents: number }> {
  return [...held]
    .filter(([, { records }]) => records.size > 0)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([objectApiName, { records, parents }]) => ({
      objectApiName,
      count: records.size,
      parents: parents.size,
    }));
}

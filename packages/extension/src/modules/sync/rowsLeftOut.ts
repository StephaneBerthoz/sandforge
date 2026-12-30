/**
 * The rows a Sync reads and does not write, over the objects of one run: those
 * no copy sends (`notSentByACopy`), of what an insert or an upsert reads, and
 * the copies of an event in the calendars of its invitees, of what an update
 * reads — Salesforce lets their reminder alone be set, and carries to them
 * what changes in their event.
 *
 * Read by the objects in the order they are written, a row that hangs from one
 * left out is left out with it: the relations of a series, whose event the
 * target never holds.
 *
 * Salesforce makes those copies as it takes the relations of the events to the
 * users: a run that creates no `EventRelation` invites nobody there.
 */

import type { SyncObjectConfig } from '@sandforge/shared';
import {
  COPIES_FOR_INVITEES,
  EVENT,
  EVENT_RELATION,
  invitesNobody,
} from '../../core/common/calendarRows.js';
import { RowsLeftToThePlatform, notSentByACopy } from '../../core/common/platformRecords.js';

/** What a run leaves out of its objects, noted as it reads them. */
export function rowsLeftOutOf(objects: readonly SyncObjectConfig[]): RowsLeftToThePlatform {
  const updated = new Set(
    objects
      .filter(({ operation }) => operation === 'update')
      .map(({ objectApiName }) => objectApiName),
  );
  const relations = objects.some(
    ({ objectApiName, operation }) =>
      objectApiName === EVENT_RELATION && (operation === 'insert' || operation === 'upsert'),
  );
  return new RowsLeftToThePlatform(
    (objectApiName, row) => {
      if (!updated.has(objectApiName)) return notSentByACopy(objectApiName, row);
      return objectApiName === EVENT && row['IsChild'] === true ? COPIES_FOR_INVITEES : undefined;
    },
    invitesNobody({ relations, users: true }),
  );
}

/**
 * Whether the read of an object leaves rows out: one that creates records, and
 * the update of events. Of another object's update the target says whether it
 * takes a row, and a delete sends ids alone.
 */
export function leavesRowsOut({ objectApiName, operation }: SyncObjectConfig): boolean {
  if (operation === 'update') return objectApiName === EVENT;
  return operation === 'insert' || operation === 'upsert';
}

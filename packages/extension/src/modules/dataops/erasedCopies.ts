/**
 * What became of the copies of an event, in the calendars of the users it
 * invites, once an erasure in place wrote over the event.
 *
 * Salesforce takes no update of a copy but of its reminder, and writes it with
 * its event. Each copy was sent all the same, refused, and the request ended
 * in part though nobody's data was left. They are read again instead, once the
 * events are written: those that hold nothing of what was erased are done, and
 * one that still does — its event was not among the records erased — is
 * counted as refused, with what erases it.
 */

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { byIdReads } from './archivedActivities.js';
import { isFilledValue } from './personalDataFields.js';
import { readRecordsById, type OrgSession, type WriteCounts } from './RecordRemoval.js';

type Row = Record<string, unknown>;

/** What is said of `count` copies that still hold what was erased. */
function stillHold(count: number): string {
  const one = count === 1;
  return (
    `${count} ${one ? "copy of an event in an invitee's calendar" : "copies of events in invitees' calendars"} ` +
    `still ${one ? 'holds' : 'hold'} what was erased: Salesforce writes ${one ? 'it' : 'them'} with the event ` +
    `alone. Erase the event itself, or delete ${one ? 'the copy' : 'the copies'}.`
  );
}

/**
 * Count the `copies` of events as an erasure leaves them.
 *
 * @param copies - The copies, as read before anything was written.
 * @param fields - The fields the erasure wrote over on their events.
 */
export async function copiesErased(
  conn: Pick<OrgSession, 'query'>,
  objectApiName: string,
  copies: readonly Row[],
  fields: readonly string[],
): Promise<WriteCounts> {
  if (copies.length === 0) return { done: 0, failed: 0, errors: [] };
  const left = (count: number, message: string): WriteCounts => ({
    done: copies.length - count,
    failed: count,
    errors: count > 0 ? [{ objectApiName, message }] : [],
  });
  let now: Map<unknown, Row>;
  try {
    const rows = await readRecordsById(
      byIdReads((soql, options) => conn.query(soql, options), objectApiName),
      objectApiName,
      fields,
      copies.map((copy) => String(copy['Id'])),
    );
    now = new Map(rows.map((row) => [row['Id'], row]));
  } catch (err: unknown) {
    return left(
      copies.length,
      `The copies of events in invitees' calendars could not be read again (${extractErrorMessage(err)}): ` +
        'search for the person again to see whether one still holds their data.',
    );
  }
  const holding = copies.filter((copy) => {
    // One the org no longer gives holds nothing.
    const row = now.get(copy['Id']);
    return (
      row !== undefined &&
      fields.some((field) => isFilledValue(copy[field]) && row[field] === copy[field])
    );
  });
  return left(holding.length, stillHold(holding.length));
}

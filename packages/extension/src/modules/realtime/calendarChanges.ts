/**
 * The changes of a calendar a session does not write.
 *
 * Salesforce publishes a change of each copy it keeps of an event in the
 * calendars of the users it invites, beside the event's own. Written, a copy
 * became an event of its own in the target, next to the one Salesforce made
 * there; its deletion, an invite taken back, found the event by the key the
 * copy shares with it. The row of a series makes its occurrences again when it
 * is inserted, beside those the session writes.
 *
 * A change says the fields it changed alone, so whether its record is a copy
 * is read in the source.
 */

import {
  calendarFlags,
  calendarRowNotSent,
  isCopyForAnInvitee,
} from '../../core/common/calendarRows.js';

/** One change, as far as this reads it. */
interface CalendarChange {
  readonly recordId: string;
  readonly values: Readonly<Record<string, unknown>>;
}

/** Why a change of a calendar is not written. */
export type NotWritten = 'event-copy' | 'series';

/**
 * Of `changes`, the records no session creates, by the source record's id. A
 * read the source refuses leaves each change to what it says of its record.
 *
 * @param read - Reads the named fields of source records, by id.
 */
export async function calendarChangesNotWritten(
  objectApiName: string,
  changes: readonly CalendarChange[],
  read: (ids: string[], select: string) => Promise<ReadonlyMap<string, Record<string, unknown>>>,
): Promise<Map<string, NotWritten>> {
  const found = new Map<string, NotWritten>();
  const flags = calendarFlags(objectApiName);
  if (flags.length === 0) return found;
  const unsaid = changes.filter(({ values }) => flags.some((flag) => !(flag in values)));
  const rows =
    unsaid.length > 0
      ? await read(
          unsaid.map(({ recordId }) => recordId),
          ['Id', ...flags].join(', '),
        ).catch(() => new Map<string, Record<string, unknown>>())
      : new Map<string, Record<string, unknown>>();
  for (const { recordId, values } of changes) {
    const row = { ...rows.get(recordId), ...values };
    if (isCopyForAnInvitee(objectApiName, row)) found.set(recordId, 'event-copy');
    else if (calendarRowNotSent(objectApiName, row)) found.set(recordId, 'series');
  }
  return found;
}

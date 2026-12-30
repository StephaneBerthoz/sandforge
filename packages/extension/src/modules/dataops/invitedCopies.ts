/**
 * The copies of an event in the calendars of the users it invites, as a
 * masking, a restore and an erasure go over them.
 *
 * Salesforce keeps one row of the event in each of those calendars, `IsChild`,
 * and writes it with the event: it takes no update of it but of its reminder.
 * A masking that read three rows sent three updates, had two refused, and
 * counted one meeting three times. So the event alone is written, and the
 * copies are counted apart, then read again once the events are written
 * (`copiesReadAgain.ts`). They stay in the snapshot of a masking: its
 * verification reads them too, and says the one that kept a value.
 */

import { COPY_FLAG, EVENT, isCopyForAnInvitee } from '../../core/common/calendarRows.js';
import type { PagedReads } from '../../core/common/soqlQueryHelper.js';
import { archivedWords, countArchived, liveRowsOf, throughArchive } from './archivedActivities.js';
import { sameObject } from './maskedRows.js';

type Row = Readonly<Record<string, unknown>>;

/** Whether a row of an object is a copy, which goes with its event. */
export function followsItsEvent(objectApiName: string, row: Row): boolean {
  return sameObject(objectApiName, EVENT) && isCopyForAnInvitee(EVENT, row);
}

/** What a masking reads beside the fields it masks, to tell the copies: their flag, on an event. */
export function copyFlagRead(objectApiName: string, masked: readonly string[]): string[] {
  return sameObject(objectApiName, EVENT) && masked.length > 0 ? [COPY_FLAG] : [];
}

/** The rows of a preview's page: the events, which it shows as they would be, and none of their copies. */
export function eventsThemselves(
  objectApiName: string,
  where: string | undefined,
): string | undefined {
  if (!sameObject(objectApiName, EVENT)) return where;
  const own = `${COPY_FLAG} = false`;
  return where === undefined ? own : `(${where}) AND ${own}`;
}

/** Of the rows a masking counts of an object, those said apart. */
export interface CountedApart {
  /** Of a task or an event, those the org archived; null when it would not say. */
  archived?: number | null;
  /** Of an event, the copies in invitees' calendars; null when the org would not say. */
  copies?: number | null;
  /** Set when there may be some and a filter holds the masking: it may leave out the event of one. */
  copiesUnderFilter?: true;
}

/** Count {@link CountedApart} of an object, under the filter a masking holds it to. */
export async function countedApart(
  conn: PagedReads,
  objectApiName: string,
  where?: string,
): Promise<CountedApart> {
  const archived = await countArchived(conn, objectApiName, where);
  if (!sameObject(objectApiName, EVENT)) return archived === undefined ? {} : { archived };
  const copies = await throughArchive(conn, objectApiName)
    .query(
      `SELECT COUNT() FROM ${objectApiName} WHERE ${liveRowsOf(where)} AND ${COPY_FLAG} = true`,
    )
    .then(
      ({ totalSize }) => (typeof totalSize === 'number' ? totalSize : null),
      // The run tells them as it reads them: only this figure is missing.
      () => null,
    );
  return {
    ...(archived === undefined ? {} : { archived }),
    copies,
    ...(where !== undefined && copies !== 0 ? { copiesUnderFilter: true as const } : {}),
  };
}

/** `count` copies, in words. */
const inWords = (count: number): string =>
  count === 1
    ? "copy of an event in an invitee's calendar"
    : "copies of events in invitees' calendars";

/** `2 copies of events in invitees' calendars`. */
export const copiesOf = (count: number): string => `${count} ${inWords(count)}`;

/** What a dry run says of the copies among the rows it counts; nothing when there are none. */
function copiesWords({ copies, copiesUnderFilter }: CountedApart): string | undefined {
  // No row says which event a copy is of: which of them the filter leaves out is not known.
  const kept = copiesUnderFilter
    ? 'one whose event the filter leaves out keeps what it holds: mask the event itself, or ' +
      'widen the filter'
    : undefined;
  if (copies === null) {
    return (
      "the copies of events in invitees' calendars among them, which it would not count" +
      (kept ? `, and ${kept}` : '')
    );
  }
  if (copies === undefined || copies <= 0) return undefined;
  return (
    `${copies} of them ${inWords(copies)}, which a run does not write: ` +
    `Salesforce writes ${copies === 1 ? 'it' : 'them'} with the event` +
    (kept ? `, and ${kept}` : '')
  );
}

/** What a dry run says of the rows it counts with the others, archived or copies; nothing when none is. */
export function apartWords(apart: CountedApart): string | undefined {
  const said = [archivedWords(apart.archived), copiesWords(apart)].filter(
    (words) => words !== undefined,
  );
  return said.length > 0 ? said.join(', ') : undefined;
}

/** What the end of a run says of the `count` copies it read and did not write. */
export function copiesNotWritten(count: number): string {
  return (
    `${copiesOf(count)} ${count === 1 ? 'was' : 'were'} not written: ` +
    `Salesforce writes ${count === 1 ? 'it' : 'them'} with the event`
  );
}

/**
 * The batches of a backup without the copies in them, for what is said of each
 * record: said of its copies too, what one event keeps was three records'.
 */
export async function* withoutCopies<T extends Row>(
  objectApiName: string,
  batches: AsyncIterable<T[]>,
): AsyncGenerator<T[]> {
  for await (const batch of batches) {
    const own = batch.filter((row) => !followsItsEvent(objectApiName, row));
    if (own.length > 0) yield own;
  }
}

/** The copies a restore read and did not write, counted for its message. */
export class CopiesLeftToTheirEvent {
  private count = 0;

  /** The rows of a batch that are written, the copies counted apart. */
  among<T extends Row>(objectApiName: string, rows: readonly T[]): T[] {
    const own = rows.filter((row) => !followsItsEvent(objectApiName, row));
    this.count += rows.length - own.length;
    return own;
  }

  /** What the message of a restore says of them, after its counts; empty when there were none. */
  sentence(): string {
    return this.count === 0 ? '' : `; ${copiesNotWritten(this.count)}`;
  }
}

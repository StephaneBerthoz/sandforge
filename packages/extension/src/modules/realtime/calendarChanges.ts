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
 * is read in the source: the flags its describe lists, for one field the user
 * does not see has the whole read refused. A copy the source does not tell
 * from its event is neither written nor deleted: found by the key they share,
 * the record of the target would be the event.
 */

import {
  COPY_FLAG,
  EVENT,
  calendarFlags,
  calendarRowNotSent,
  isCopyForAnInvitee,
} from '../../core/common/calendarRows.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { Say } from '../../core/common/say.js';
import { SESSION_TEXTS } from './sessionTexts.js';

/** One change, as far as this reads it. */
interface CalendarChange {
  readonly recordId: string;
  readonly values: Readonly<Record<string, unknown>>;
}

/** Why a change of a calendar is not written. */
export type NotWritten = 'event-copy' | 'series';

/**
 * What the source did not tell of a record, a copy of an event or the row of a
 * series, and why: a flag its user does not see, or the read it refused.
 */
export interface Untold {
  readonly about: 'copy' | 'series';
  readonly hidden?: string;
  readonly refused?: string;
}

/** What the source says of the records of some changes, by their id. */
export interface CalendarChangesRead {
  /** Those no session creates. */
  readonly notWritten: ReadonlyMap<string, NotWritten>;
  /** Those it did not tell from one of these. */
  readonly untold: ReadonlyMap<string, Untold>;
}

/** What is asked of the source. */
export interface CalendarSource {
  /** The names of the fields of the object its user sees. */
  fields(): Promise<ReadonlySet<string>>;
  /** The named fields of source records, by id. */
  read(ids: string[], select: string): Promise<ReadonlyMap<string, Record<string, unknown>>>;
}

/** What the source records of some changes are, each change's own values before what is read. */
export async function calendarChangesNotWritten(
  objectApiName: string,
  changes: readonly CalendarChange[],
  source: CalendarSource,
): Promise<CalendarChangesRead> {
  const notWritten = new Map<string, NotWritten>();
  const untold = new Map<string, Untold>();
  const flags = calendarFlags(objectApiName);
  if (flags.length === 0) return { notWritten, untold };
  const unsaid = changes.filter(({ values }) => flags.some((flag) => !(flag in values)));
  let rows: ReadonlyMap<string, Record<string, unknown>> = new Map();
  let why: Omit<Untold, 'about'> | undefined;
  if (unsaid.length > 0) {
    try {
      const seen = await source.fields();
      const shown = flags.filter((flag) => seen.has(flag));
      if (shown.length > 0) {
        rows = await source.read(
          unsaid.map(({ recordId }) => recordId),
          ['Id', ...shown].join(', '),
        );
      }
      // Of a series, one field hidden from the user is hidden from every change: its
      // row is then written as any other, as a run copies it.
      if (objectApiName === EVENT && !seen.has(COPY_FLAG)) why = { hidden: COPY_FLAG };
    } catch (err: unknown) {
      why = { refused: extractErrorMessage(err) };
    }
  }
  for (const { recordId, values } of changes) {
    const row = { ...rows.get(recordId), ...values };
    const missing = flags.filter((flag) => !(flag in row));
    if (isCopyForAnInvitee(objectApiName, row)) notWritten.set(recordId, 'event-copy');
    else if (why !== undefined && missing.includes(COPY_FLAG)) {
      untold.set(recordId, { about: 'copy', ...why });
    } else if (calendarRowNotSent(objectApiName, row)) notWritten.set(recordId, 'series');
    else if (why?.refused !== undefined && missing.length > 0) {
      untold.set(recordId, { about: 'series', ...why });
    }
  }
  return { notWritten, untold };
}

/** Why a change the source did not tell enough of was not written. */
export function untoldWords(
  objectApiName: string,
  { about, hidden, refused = '' }: Untold,
  say: Say,
): string {
  if (hidden !== undefined) {
    return say(SESSION_TEXTS.copyHidden, { object: objectApiName, field: hidden });
  }
  return say(about === 'copy' ? SESSION_TEXTS.copyUntold : SESSION_TEXTS.seriesUntold, {
    reason: refused,
  });
}

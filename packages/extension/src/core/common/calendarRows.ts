/**
 * The rows of a calendar a copy must not send as it reads them, or the target
 * holds one meeting several times.
 *
 * An event that invites users is one row in its owner's calendar and one more
 * in the calendar of each user invited: `IsChild` is true on those, no insert
 * sets it, and Salesforce makes them from the event's relations
 * (`EventRelation`). Run for real, the clone of an account with one event and
 * two users invited wrote three events of the same subject, the copies as
 * events of their own. A run that writes no relation of an event to a user
 * invites nobody in the target, which makes no copy then: {@link invitesNobody}.
 *
 * A series of events made in Salesforce Classic, or of tasks, is a row of its
 * own, `IsRecurrence`, beside the row of each occurrence. Inserted, it makes
 * every occurrence, next to those the copy writes. The occurrences are what a
 * calendar shows, each with its date, its status and its files, so they are
 * written, and the series is not.
 *
 * An event of a series made in Lightning Experience has no such row: each
 * event carries the pattern itself (`Recurrence2PatternText`), and an insert
 * with a pattern makes the whole series. Ten events read made ten series.
 */

import type { EventInvitesNobody } from '@sandforge/shared';
import type { PlatformWrittenRows } from './platformRecords.js';

/** A meeting of a calendar. */
export const EVENT = 'Event';

/** An event's relation to its who, to its what, and to each of its invitees. */
export const EVENT_RELATION = 'EventRelation';

/** What tells the copy of an event in the calendar of a user it invites: no insert and no update sets it. */
export const COPY_FLAG = 'IsChild';

/** The copies of an event in the calendars of the users it invites. */
export const COPIES_FOR_INVITEES: PlatformWrittenRows = {
  field: COPY_FLAG,
  value: true,
  noun: "copy in an invitee's calendar",
  plural: "copies in invitees' calendars",
  from: 'the relations of the users invited',
};

/**
 * Why a run invites no user in the target, of what it writes: the relations of
 * events, and in them the users the source's name. Nothing when it invites
 * them, and the platform makes the copies.
 */
export function invitesNobody(writes: {
  readonly relations: boolean;
  readonly users: boolean;
}): EventInvitesNobody | undefined {
  if (writes.relations) return writes.users ? undefined : 'owners';
  return writes.users ? 'relations' : 'ownersAndRelations';
}

/** Of a run that invites no user, why, and what has them invited. */
const INVITES_NOBODY: Readonly<Record<EventInvitesNobody, string>> = {
  owners:
    'it gives its records to the user it writes as. To invite them, clone with --owners same, ' +
    'and --owner-map for one the target lacks',
  relations: `it does not take ${EVENT_RELATION}. To invite them, add ${EVENT_RELATION} to its objects`,
  ownersAndRelations:
    `it does not take ${EVENT_RELATION}, and gives its records to the user it writes as. To ` +
    `invite them, add ${EVENT_RELATION} and clone with --owners same, and --owner-map for one ` +
    'the target lacks',
  never: 'it copies none. Invite them there, or clone the events with --owners same',
};

/** What a run that invites no user in the target does not do, why, and the way out, in words. */
export function invitesNobodyInWords(why: EventInvitesNobody): string {
  return `invites no user in the target: ${INVITES_NOBODY[why]}`;
}

/** What becomes in the target of the copies a run leaves out, in words. */
export function copiesInWords(why?: EventInvitesNobody): string {
  return why === undefined
    ? 'the platform makes one for each user invited in the target'
    : `the run ${invitesNobodyInWords(why)}`;
}

/** The row that says how an object's records repeat: a person made it, and the platform its occurrences. */
const seriesOf = (repeats: string): readonly PlatformWrittenRows[] => [
  { field: 'IsRecurrence', value: true, noun: 'series', plural: 'series', repeats },
];

/** Per object, the rows that are a series, whose occurrences are rows of their own. */
export const SERIES: Readonly<Record<string, readonly PlatformWrittenRows[]>> = {
  [EVENT]: seriesOf('an event of its own'),
  Task: seriesOf('a task of its own'),
};

/** Why `count` series are left out, in words, each occurrence written as `repeats`. */
export function repeatedAs(count: number, repeats: string): string {
  return (
    `the platform would make ${count === 1 ? 'its' : 'their'} occurrences a second time, ` +
    `and each one read is written as ${repeats}`
  );
}

/**
 * The rows of an object a copy may send, as SOQL conditions on the fields the
 * org lists: what a read that draws rows, or counts them, is held to, so that
 * no copy of an event nor any series is among them.
 *
 * @param lists - Whether the org's describe holds a field of the object.
 */
export function calendarRowsSent(
  objectApiName: string,
  lists: (field: string) => boolean,
): string[] {
  return calendarFlags(objectApiName)
    .filter(lists)
    .map((flag) => `${flag} = false`);
}

/** Whether a row of an object is the copy of an event in the calendar of a user it invites. */
export function isCopyForAnInvitee(
  objectApiName: string,
  row: Readonly<Record<string, unknown>>,
): boolean {
  return objectApiName === EVENT && row[COPY_FLAG] === true;
}

/** Which row of a calendar no copy sends `row` is, or nothing when it may be sent. */
export function calendarRowNotSent(
  objectApiName: string,
  row: Readonly<Record<string, unknown>>,
): PlatformWrittenRows | undefined {
  if (isCopyForAnInvitee(objectApiName, row)) return COPIES_FOR_INVITEES;
  return SERIES[objectApiName]?.find(({ field }) => field !== undefined && row[field] === true);
}

/** The flags that tell the rows of an object's calendar no copy sends from those it does. */
export function calendarFlags(objectApiName: string): string[] {
  return [
    ...(objectApiName === EVENT ? [COPIES_FOR_INVITEES] : []),
    ...(SERIES[objectApiName] ?? []),
  ].flatMap(({ field }) => field ?? []);
}

/** What a run that counts before it reads finds it will not write of an object, by why. */
export interface CalendarRowsNotSent {
  /** Copies of an event in the calendars of the users it invites. */
  readonly eventCopies?: number;
  /** Why the run invites none of those users in the target; absent when it does. */
  readonly invitesNobody?: EventInvitesNobody;
  /** Series of events or tasks, or the relations of one, which go with it. */
  readonly series?: number;
}

/**
 * Per object, how a count finds a series, or what hangs from one: the
 * relations of a series name it, and are not written either.
 */
const OF_A_SERIES: Readonly<Record<string, string>> = {
  [EVENT]: 'IsRecurrence = true',
  Task: 'IsRecurrence = true',
  EventRelation: 'Event.IsRecurrence = true',
  TaskRelation: 'Task.IsRecurrence = true',
};

/**
 * How many rows of an object's table a run will read and not write, counted
 * before it reads any; no more than `most`, the rows it reads. A count the
 * org does not give is none, and the end of the run says what was left out.
 *
 * @param count - Counts the table's rows under a condition.
 */
export async function calendarRowsNotSent(
  objectApiName: string,
  most: number,
  count: (condition: string) => Promise<number | undefined>,
): Promise<CalendarRowsNotSent> {
  const ofASeries = OF_A_SERIES[objectApiName];
  if (ofASeries === undefined || most <= 0) return {};
  const copies = objectApiName === EVENT ? await count('IsChild = true') : 0;
  const eventCopies = Math.min(copies ?? 0, most);
  const series = Math.min((await count(ofASeries)) ?? 0, most - eventCopies);
  return {
    ...(eventCopies > 0 ? { eventCopies } : {}),
    ...(series > 0 ? { series } : {}),
  };
}

/**
 * Of a table a run counts before it reads it, the rows left to write once the
 * others are counted out, and what those are, where there are any: written
 * before, linked to the target's own, a copy of an event, a series.
 *
 * @param counted - The rows `read`, of them those counted out already, and
 *   how many more the table holds.
 * @param count - As {@link calendarRowsNotSent} takes it.
 */
export async function rowsSent(
  objectApiName: string,
  counted: {
    readonly read: number;
    readonly writtenBefore: number;
    readonly linkedToTarget: number;
    /** The rows of the table past those: some may be of those no run sends. */
    readonly unread?: number;
    /** Why the run invites no user in the target, when it does not. */
    readonly by?: { readonly invitesNobody?: EventInvitesNobody };
  },
  count: (condition: string) => Promise<number | undefined>,
): Promise<{
  rows: number;
  leftOut?: CalendarRowsNotSent & { writtenBefore?: number; linkedToTarget?: number };
}> {
  const { read, writtenBefore, linkedToTarget, unread = 0, by } = counted;
  const left = read - writtenBefore - linkedToTarget;
  // Of a table read in part, those surely among the rows read: never fewer than the run writes.
  const notSent = await calendarRowsNotSent(objectApiName, left, async (condition) => {
    const rows = await count(condition);
    return rows === undefined ? undefined : Math.max(0, rows - unread);
  });
  const rows = left - (notSent.eventCopies ?? 0) - (notSent.series ?? 0);
  if (rows === read) return { rows };
  return {
    rows,
    leftOut: {
      ...(writtenBefore > 0 ? { writtenBefore } : {}),
      ...(linkedToTarget > 0 ? { linkedToTarget } : {}),
      ...notSent,
      ...(notSent.eventCopies && by?.invitesNobody ? { invitesNobody: by.invitesNobody } : {}),
    },
  };
}

/**
 * The relations of an event or a task that belong to no series, as a SOQL
 * condition, or nothing for another object. Through the relation's own path:
 * SOQL takes no semi-join on Event or Task. An org that would refuse it is
 * asked first, and counts them all.
 */
export function relationsOfNoSeries(objectApiName: string): string | undefined {
  const ofASeries = objectApiName.endsWith('Relation') ? OF_A_SERIES[objectApiName] : undefined;
  return ofASeries?.replace(' = true', ' = false');
}

/** What `rows` of an object left out as a series are, in words. */
export function seriesInWords(objectApiName: string): string {
  const repeats = SERIES[objectApiName]?.[0]?.repeats;
  return repeats === undefined
    ? 'which name a series the run does not write, its occurrences being written on their own'
    : 'the row of a series: the platform would make its occurrences a second time, and the run ' +
        `writes each one it reads as ${repeats}`;
}

/**
 * Per object, the fields that tie one of its rows to a series no copy writes:
 * the pattern, from which an insert makes the whole series, and the flag of an
 * event that departs from it.
 */
const TIES_TO_A_SERIES: Readonly<Record<string, readonly string[]>> = {
  [EVENT]: ['Recurrence2PatternText', 'IsRecurrence2Exception'],
};

/** Whether a field of an object ties a row to a series, which a row written on its own goes without. */
export function tiesToASeries(objectApiName: string, field: string): boolean {
  return TIES_TO_A_SERIES[objectApiName]?.includes(field) ?? false;
}

/** `row` as a copy writes it, on its own: without what would have the platform make its series from it. */
export function withoutItsSeries<T extends Record<string, unknown>>(
  objectApiName: string,
  row: T,
): T {
  const ties = (TIES_TO_A_SERIES[objectApiName] ?? []).filter((field) => field in row);
  if (ties.length === 0) return row;
  const alone: Record<string, unknown> = { ...row };
  for (const field of ties) delete alone[field];
  return alone as T;
}

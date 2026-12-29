/**
 * The rows of a calendar a cleanup goes over: the events and the tasks a
 * person sees, each once.
 *
 * The copies of an event in its invitees' calendars carry its subject and were
 * made after it. A cleanup that grouped events by subject read them as
 * duplicates of the event, kept the newest, a copy, and deleted the event:
 * its copies went with it, the one kept included, and the meeting was gone.
 * The row of a series takes every occurrence along when it is deleted, those
 * the cleanup kept too. So neither is counted, listed nor deleted by one: a
 * copy goes with its event.
 */

import { calendarRowsSent } from '../../core/common/calendarRows.js';
import type { DescribedObject } from './DataQualityScanner.js';
import type { OrgSession } from './RecordRemoval.js';

/** What a cleanup reads an org with. */
export type CleanupReads = Pick<OrgSession, 'describe' | 'query'>;

/**
 * A statement of a cleanup, in the parts a condition goes between. What
 * follows its `WHERE` holds no quote, so none of it is read in a value the
 * condition compares with.
 */
const STATEMENT =
  /^(SELECT .+? FROM \w+)(?: WHERE (.+?))?((?: GROUP BY [\w., ]+?)?(?: HAVING [\w()> ]+?)?(?: ORDER BY [\w.,() ]+?)?(?: LIMIT \d+)?)$/is;

/** `soql`, its rows held to `conditions` beside its own. */
export function heldTo(soql: string, conditions: readonly string[]): string {
  if (conditions.length === 0) return soql;
  const parts = STATEMENT.exec(soql);
  if (!parts) throw new Error(`Not a statement a cleanup holds to a condition: ${soql}`);
  const [, head, where, tail] = parts;
  const held = conditions.join(' AND ');
  return `${head} WHERE ${where === undefined ? held : `(${where}) AND ${held}`}${tail}`;
}

/** `conn` as a cleanup reads `object` through it: see the head of the file. */
export function cleanedRows(
  conn: CleanupReads,
  object: Pick<DescribedObject, 'name' | 'fields'>,
): CleanupReads {
  const conditions = calendarRowsSent(object.name, (flag) =>
    object.fields.some((field) => field.name === flag),
  );
  if (conditions.length === 0) return conn;
  return {
    describe: (name) => conn.describe(name),
    query: (soql, options) => conn.query(heldTo(soql, conditions), options),
  };
}

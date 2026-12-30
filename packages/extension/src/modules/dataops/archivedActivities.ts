/**
 * The tasks and events an org archived, as a masking and a backup read them.
 *
 * Salesforce archives activities by their age and leaves them out of a plain
 * query: a masking of every task masked the live ones alone, said it had
 * masked every record, and its verification, which read the same rows,
 * confirmed it; a backup of tasks held the live ones and said it held every
 * record. They are read through `queryAll`, which answers for the recycle bin
 * too: each statement keeps to the live rows.
 */
import type { Connection } from 'jsforce';

import { articleReads, isArticleVersionObject } from '../../core/common/articleReads.js';
import { ARCHIVED_ACTIVITIES } from '../../core/common/archivedObjects.js';
import { assertSoqlWhere } from '../../core/common/soqlValidator.js';
import { queryAll, type PagedReads } from '../../core/common/soqlQueryHelper.js';
import { readColumnsApart } from '../../core/common/wideRead.js';

/** What a read through the recycle bin keeps to: the live rows. */
export const LIVE_ROWS = 'IsDeleted = false';

/** The rows of {@link LIVE_ROWS} the org archived. */
const ARCHIVED_ROWS = 'IsArchived = true';

const ARCHIVED = new Set([...ARCHIVED_ACTIVITIES].map((name) => name.toLowerCase()));

/** Whether the org archives rows of `objectApiName`, which a plain query then leaves out. */
export function archivesRows(objectApiName: string): boolean {
  return ARCHIVED.has(objectApiName.toLowerCase());
}

/** Of `objects`, those a masking's snapshot reads through `queryAll`. */
export function archivedAmong(objects: Iterable<string>): ReadonlySet<string> {
  return new Set([...objects].filter(archivesRows));
}

/** How a backup reads the rows the org archived: not at all, with the live ones, or after them. */
export type ArchivedRead = 'none' | 'with' | 'after';

/**
 * How a backup of an object reads the rows the org archived. A read of every
 * field of a task or an event holds them, after the live ones: a mature org
 * archives many more than it keeps live, and read in one statement they took
 * the room a cap leaves before the live rows a plain query held. A slice,
 * which holds every row of its range by Id, reads both at once, as a read
 * asked through the recycle bin does.
 */
export function archivedReadOf(
  objectApiName: string,
  ask: { everyField: boolean; scanAll: boolean; slice: boolean },
): ArchivedRead {
  if (ask.scanAll) return 'with';
  if (!ask.everyField || !archivesRows(objectApiName)) return 'none';
  return ask.slice ? 'with' : 'after';
}

/** `where` kept to the archived rows, which a read through the recycle bin then keeps to the live ones. */
export function archivedRowsOf(where: string | undefined): string {
  const filter = where?.trim();
  return filter ? `(${filter}) AND ${ARCHIVED_ROWS}` : ARCHIVED_ROWS;
}

/** How many of `rows` of `objectApiName` the org has archived. */
export function archivedIn(
  objectApiName: string,
  rows: ReadonlyArray<Record<string, unknown>>,
): number {
  if (!archivesRows(objectApiName)) return 0;
  return rows.filter((row) => row.IsArchived === true).length;
}

/** `where`, kept to the live rows of a read through the recycle bin. */
export function liveRowsOf(where: string | undefined): string {
  const filter = where?.trim();
  return filter ? `(${assertSoqlWhere(filter)}) AND ${LIVE_ROWS}` : LIVE_ROWS;
}

/** The filter of a masking's read of `objectApiName`, sent through {@link throughArchive}. */
export function maskedRowsOf(objectApiName: string, where?: string): string | undefined {
  return archivesRows(objectApiName) ? liveRowsOf(where) : where;
}

/**
 * `conn` as a masking reads `objectApiName` through it: every statement sent
 * through `queryAll` for a task or an event, a status at a time for article
 * versions an org reads no other way, as it is for any other object. The
 * statement holds {@link maskedRowsOf} itself.
 */
export function throughArchive(conn: PagedReads, objectApiName: string): PagedReads {
  if (isArticleVersionObject(objectApiName)) return articleReads(conn);
  if (!archivesRows(objectApiName)) return conn;
  return {
    query: ((soql: string, options?: Record<string, unknown>) =>
      conn.query(soql, { ...options, scanAll: true })) as Connection['query'],
    queryMore: ((locator: string) => conn.queryMore(locator)) as Connection['queryMore'],
  };
}

/** `conn`, every statement sent through `queryAll`: a statement names the live rows itself. */
export function archiveOf(conn: PagedReads): PagedReads {
  return throughArchive(conn, 'Task');
}

/**
 * A statement of tasks or events, in the parts a condition goes between: its
 * fields or its count, its `WHERE`, and what follows it. What follows holds no
 * quote, so none of it is read in a text the condition compares with.
 */
const ACTIVITY_STATEMENT =
  /^(SELECT (?:COUNT\(\)|[\w., ]+) FROM (\w+))(?: WHERE (.+?))?((?: GROUP BY [\w., ]+?)?(?: ORDER BY [\w., ]+?)?(?: LIMIT \d+)?)$/is;

/**
 * How a statement goes for the tasks and events the org archived to be among
 * its answers, as every row of any other object is: through `queryAll`, kept
 * to the live rows. A statement of another object, already sent through the
 * recycle bin, or not written as this reads one, goes as it is.
 */
export function archivedAsked<O extends { scanAll?: boolean }>(
  soql: string,
  options?: O,
): { soql: string; options?: O | (O & { scanAll: true }) } {
  const [, head, objectApiName, where, tail] = ACTIVITY_STATEMENT.exec(soql) ?? [];
  if (options?.scanAll || objectApiName === undefined || !archivesRows(objectApiName)) {
    return { soql, ...(options && { options }) };
  }
  const live = where === undefined ? LIVE_ROWS : `(${where}) AND ${LIVE_ROWS}`;
  return {
    soql: `${head} WHERE ${live}${tail}`,
    options: { ...options, scanAll: true } as O & { scanAll: true },
  };
}

/**
 * `conn`, its statements of tasks or events answered with those the org
 * archived ({@link archivedAsked}).
 *
 * For what reads back records a run wrote, whose statements are written by
 * many hands: an org archives an old task within the hour it was written, and
 * a plain query then says it is not there.
 */
export function withArchivedActivities(conn: PagedReads): PagedReads {
  return {
    query: ((statement: string, given?: { scanAll?: boolean }) => {
      const { soql, options } = archivedAsked(statement, given);
      return options === undefined ? conn.query(soql) : conn.query(soql, options);
    }) as Connection['query'],
    queryMore: ((locator: string) => conn.queryMore(locator)) as Connection['queryMore'],
  };
}

/** `query`, a statement of tasks or events answered with those the org archived ({@link archivedAsked}). */
export function askedWithArchived<R>(
  query: (soql: string, options?: { scanAll?: boolean }) => Promise<R>,
): (soql: string) => Promise<R> {
  return (statement) => {
    const { soql, options } = archivedAsked<{ scanAll?: boolean }>(statement);
    return options === undefined ? query(soql) : query(soql, options);
  };
}

/** A statement that ends with its `Id IN` condition, kept to the live rows of a task or an event. */
function liveById(objectApiName: string, soql: string): string {
  return archivesRows(objectApiName) ? `${soql} AND ${LIVE_ROWS}` : soql;
}

/** The stamp a masking reads a record again with, to tell whether someone wrote it since. */
const LAST_MODIFIED = 'LastModifiedDate';

/** A statement whose select list names {@link LAST_MODIFIED}. */
const NAMES_THE_STAMP = /^SELECT [\w., ]*\bLastModifiedDate\b[\w., ]* FROM /i;

/**
 * The rows a statement ending with its `Id IN` condition names, the archived
 * ones among them. Its fields go in column groups where one statement takes
 * too few of them (`wideRead`): a masking of everything names each text of
 * one line of its object, a few hundred on a wide one. A row read with its
 * stamp is held to one write.
 */
export function rowsById(
  conn: PagedReads,
  objectApiName: string,
  soql: string,
): Promise<Array<Record<string, unknown>>> {
  const reads = throughArchive(conn, objectApiName);
  return readColumnsApart(
    liveById(objectApiName, soql),
    (statement) => queryAll<Record<string, unknown>>(reads, statement),
    NAMES_THE_STAMP.test(soql)
      ? {
          stamp: LAST_MODIFIED,
          ...(archivesRows(objectApiName) ? { idsWhere: LIVE_ROWS } : {}),
        }
      : undefined,
  );
}

/** `query`, for the statements of a read by Id (`readRecordsById`): as {@link rowsById} reads. */
export function byIdReads<R>(
  query: (soql: string, options?: { scanAll?: boolean }) => Promise<R>,
  objectApiName: string,
): { query: (soql: string) => Promise<R> } {
  return {
    query: (soql) =>
      archivesRows(objectApiName)
        ? query(liveById(objectApiName, soql), { scanAll: true })
        : query(soql),
  };
}

/**
 * `org`, for the reads by Id of `objectApiName` a verification makes of it: as
 * {@link byIdReads} asks them, a task or an event through its `queryAll`.
 */
export function byIdReadsOf<R>(
  org: { query(soql: string): Promise<R>; queryAll?(soql: string): Promise<R> },
  objectApiName: string,
): { query: (soql: string) => Promise<R> } {
  return byIdReads(
    (soql, options) =>
      options?.scanAll === true && org.queryAll ? org.queryAll(soql) : org.query(soql),
    objectApiName,
  );
}

/**
 * How many of the rows a masking of `objectApiName` writes the org archived:
 * undefined for an object it archives none of, null when it would not say.
 */
export async function countArchived(
  conn: Pick<Connection, 'query'>,
  objectApiName: string,
  where?: string,
): Promise<number | null | undefined> {
  if (!archivesRows(objectApiName)) return undefined;
  try {
    const answer = await conn.query(
      `SELECT COUNT() FROM ${objectApiName} WHERE ${liveRowsOf(where)} AND ${ARCHIVED_ROWS}`,
      { scanAll: true },
    );
    return typeof answer.totalSize === 'number' ? answer.totalSize : null;
  } catch {
    // The run counts and masks them all the same; only this figure is missing.
    return null;
  }
}

/** What a dry run says of the archived rows a run masks with the others; nothing when it has none. */
export function archivedWords(archived: number | null | undefined): string | undefined {
  if (archived === null) return 'those the org archived among them, which it would not count';
  return archived !== undefined && archived > 0
    ? `${archived} of them archived by the org, which a run masks too`
    : undefined;
}

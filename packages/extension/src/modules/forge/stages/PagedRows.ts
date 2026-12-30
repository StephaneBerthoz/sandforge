/**
 * The rows of a run of whole tables, a page at a time.
 *
 * A run held every row it read of an object until it had cleaned and written
 * them, and its reads stopped at a bound so that a table of millions would
 * not go into the extension host's memory whole. Read page by page, each
 * page written before the next is asked for, a run holds a page whatever the
 * table holds: what grows with the table is what the run keeps of what it
 * wrote, never the rows.
 */

import {
  oneStampOf,
  pagesColumnsApart,
  readOtherColumns,
  readOtherColumnsAtOneStamp,
  wideStatement,
} from '../../../core/common/wideRead.js';
import { askedWithArchived } from '../../dataops/archivedActivities.js';

/** A row as the source org answers it. */
export type SourceRow = Record<string, unknown>;

/**
 * The pages of `pages`, cut to `size` rows each — the last one shorter —
 * holding no more than one page of the source and one of the answer at once.
 * Without a size, each page as the source gave it. At least one page, empty
 * when the source had no row: the caller hears the read was made.
 *
 * The size is the run's window of rows written at a time
 * (`ForgeStreamOptions.writeWindow`) — pages of the org gathered into a job's
 * worth for a run that writes through the Bulk API — or a test seam: an org
 * answers a cursor in pages of up to 2 000 rows and takes no page smaller
 * than 200, while a run's paging is proved with pages of a few rows.
 */
export async function* inPagesOf<T>(pages: AsyncIterable<T[]>, size?: number): AsyncGenerator<T[]> {
  const cut = size !== undefined && Number.isFinite(size) && size >= 1 ? Math.floor(size) : 0;
  let given = 0;
  let held: T[] = [];
  for await (const page of pages) {
    if (cut === 0) {
      if (page.length === 0 && given > 0) continue;
      given++;
      yield page;
      continue;
    }
    held = held.length === 0 ? [...page] : [...held, ...page];
    while (held.length >= cut) {
      given++;
      yield held.slice(0, cut);
      held = held.slice(cut);
    }
  }
  if (held.length > 0 || given === 0) yield held;
}

/** How a statement is read: see `ReadOptions` of the executor. */
interface PagedReadOptions {
  all?: true;
}

/** What reading a node page by page needs of the run's deps. */
export interface PagedReadDeps {
  /** Each page of a statement as the org answers it; see `ForgeExecutorDeps.queryPages`. */
  queryPages?: (
    orgId: string,
    soql: string,
    options?: PagedReadOptions,
  ) => AsyncIterable<SourceRow[]>;
  /** Every row of a statement at once: what a run reads with when the deps give no pages. */
  queryRecords: (orgId: string, soql: string, onTruncated?: () => void) => Promise<SourceRow[]>;
}

/**
 * The pages of `soql`, `size` rows each: through the org's cursor when the
 * deps give one, so that no more than a page is held; otherwise read whole
 * and cut, which holds the table as a run always did and pages its writes
 * all the same — the path of deps that answer a statement at once.
 *
 * `options.all` reads through the org's `queryAll`, which only the cursor
 * does: deps without one have no read of the archived rows, and a read that
 * leaves them out would say nothing of it, so they are refused one.
 */
export function pagesOfStatement(
  deps: PagedReadDeps,
  orgId: string,
  soql: string,
  size?: number,
  onTruncated?: () => void,
  options?: PagedReadOptions,
): AsyncGenerator<SourceRow[]> {
  const { queryPages } = deps;
  if (queryPages) {
    return inPagesOf(
      options?.all ? queryPages(orgId, soql, options) : queryPages(orgId, soql),
      size,
    );
  }
  if (options?.all) {
    throw new Error('The deps read no archived row: no cursor to read through queryAll.');
  }
  return inPagesOf(
    (async function* whole(): AsyncGenerator<SourceRow[]> {
      yield await deps.queryRecords(orgId, soql, onTruncated);
    })(),
    size,
  );
}

/**
 * Every row of `soql`, gathered, for a statement that bounds its own rows: not
 * held to the most rows a run reads of an object where the deps give the org's
 * cursor. Without one, `onTruncated` says that the read stopped there.
 */
export function rowsOfStatement(
  deps: PagedReadDeps,
  orgId: string,
  soql: string,
  onTruncated?: () => void,
): Promise<SourceRow[]> {
  return everyRowOf(pagesOfStatement(deps, orgId, soql, undefined, onTruncated));
}

/**
 * What reads the rows an org holds, the tasks and the events it archived among
 * them: a plain query leaves those out, and a target asked so for the task an
 * email names said it held none. They are read through the org's cursor, which
 * alone has a `queryAll`; without one, as a plain query answers.
 */
export function rowsHeldBy(
  deps: PagedReadDeps,
  orgId: string,
): (soql: string) => Promise<SourceRow[]> {
  const plain = (soql: string): Promise<SourceRow[]> => deps.queryRecords(orgId, soql);
  if (!deps.queryPages) return plain;
  return askedWithArchived((soql, options) =>
    options?.scanAll
      ? everyRowOf(pagesOfStatement(deps, orgId, soql, undefined, undefined, { all: true }))
      : plain(soql),
  );
}

/**
 * `deps`, reading a statement too wide for one query URI in column groups
 * (`core/common/wideRead`): the statement as written naming its first group,
 * the others read by the ids it returned. Every read of a run goes through
 * these two — the stages' too, which are handed the run's deps — so none
 * sends a statement past the URI an org accepts: an Account of eight hundred
 * fields failed its root read with ERROR_HTTP_431 before a row was read. A
 * statement that fits goes to `deps` as it was given.
 *
 * A row is held to one write (`oneStampOf`): every group carries the record's
 * `SystemModstamp` when the statement names it — a read of every field of an
 * object that has one — and a row a later group answers with another stamp
 * is read again, one it no longer finds dropped. Merged as they were read, a
 * record saved between two groups was copied to the target with the values
 * of two saves, and one deleted between them with the first group's alone.
 *
 * Everything else is `deps`' own, read when it is called, as `deps` itself
 * would be.
 */
export function readingInColumnGroups<D extends PagedReadDeps>(deps: D): D {
  const queryRecords: PagedReadDeps['queryRecords'] = async (...args) => {
    const [orgId, soql, ...rest] = args;
    const oneStamp = oneStampOf(soql);
    const wide = wideStatement(soql, oneStamp === undefined ? undefined : ['Id', oneStamp.stamp]);
    if (!wide) return deps.queryRecords(...args);
    const first = await deps.queryRecords(orgId, wide.first, ...rest);
    const byIds = (statement: string): Promise<SourceRow[]> => deps.queryRecords(orgId, statement);
    return oneStamp === undefined
      ? readOtherColumns(first, wide, byIds)
      : readOtherColumnsAtOneStamp(first, wide, byIds, oneStamp);
  };
  // A read through `queryAll` reads every group so: the others, by the ids the
  // first returned, through the cursor's `queryAll` as well, its pages
  // gathered. Read through `queryRecords`, which has no `queryAll`, an
  // archived row the org did not answer again kept the first group's fields
  // alone (`readOtherColumns`), and was written so without a word: a task or
  // an event an org gave hundreds of custom fields.
  const queryPages = (
    orgId: string,
    soql: string,
    options?: PagedReadOptions,
  ): AsyncIterable<SourceRow[]> =>
    pagesColumnsApart(
      soql,
      (statement) =>
        (options?.all
          ? deps.queryPages?.(orgId, statement, options)
          : deps.queryPages?.(orgId, statement)) ?? noPages(),
      options?.all
        ? (statement) => everyRowOf(deps.queryPages?.(orgId, statement, options) ?? noPages())
        : (statement) => deps.queryRecords(orgId, statement),
      oneStampOf(soql),
    );
  return new Proxy(deps, {
    get(target, property, receiver) {
      if (property === 'queryRecords') return queryRecords;
      if (property === 'queryPages') return target.queryPages ? queryPages : undefined;
      return Reflect.get(target, property, receiver);
    },
  });
}

/** Every row of `pages`, gathered. */
async function everyRowOf(pages: AsyncIterable<SourceRow[]>): Promise<SourceRow[]> {
  const rows: SourceRow[] = [];
  for await (const page of pages) {
    for (const row of page) rows.push(row);
  }
  return rows;
}

/** No page at all: what a cursor gone from the deps since gives. */
async function* noPages(): AsyncGenerator<SourceRow[]> {}

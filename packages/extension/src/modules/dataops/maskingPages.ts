/**
 * The pages a masking of whole objects reads its records in: their statement,
 * and where the next one starts.
 */

import {
  queryAllBounded,
  type BoundedRecords,
  type PagedReads,
} from '../../core/common/soqlQueryHelper.js';
import { assertSoqlWhere } from '../../core/common/soqlValidator.js';
import { readColumnsApart } from '../../core/common/wideRead.js';
import { maskedRowsOf, throughArchive } from './archivedActivities.js';
import { sliceStatement, type SliceBounds } from './slices/sliceStatement.js';

type Rows = Array<Record<string, unknown>>;

/** A record id, as the last row of a page hands it on: 15 or 18 letters and digits. */
export const RECORD_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/**
 * One page of the rows a masking run reads: the first `pageSize` by Id after
 * `afterId`, or from the first.
 *
 * By Id rather than down one cursor followed with `queryMore`: each page is a
 * statement of its own, so no query locator stays open on the org while the
 * page before is masked and written back — an org keeps a few per user and
 * drops the oldest, and one left idle expires — and each page starts after the
 * last row of the one before, whatever was written in between.
 * `queryAllBounded`, which the backup reads with, reads the page whole,
 * following the batches the org splits a wide one into, and says when it came
 * back full: only then can more rows follow. Fields past what one statement
 * names are read in column groups (`wideRead`), those after the first by the
 * ids of the page: a masking of everything names each text of one line, and an
 * object of a few hundred made a statement the org refuses for its length.
 *
 * @param afterId - The last row of the page before, as {@link pageEnd} checked
 *   it: letters and digits only, so it goes into the statement as it is.
 * @param where - The run's filter, as the payload schema let it through.
 */
export async function maskingPage(
  conn: PagedReads,
  objectApiName: string,
  fields: string,
  pageSize: number,
  afterId: string | undefined,
  where?: string,
): Promise<BoundedRecords<Record<string, unknown>>> {
  const rows = rowsOfTheRun(maskedRowsOf(objectApiName, where), afterId);
  const reads = throughArchive(conn, objectApiName);
  let page: BoundedRecords<Record<string, unknown>> | undefined;
  const records = await readColumnsApart(
    `SELECT ${fields} FROM ${objectApiName}${rows} ORDER BY Id LIMIT ${pageSize}`,
    async (statement) => {
      const read = await queryAllBounded<Record<string, unknown>>(reads, statement, pageSize);
      page ??= read;
      return read.records;
    },
  );
  return { records, truncated: page?.truncated ?? false };
}

/**
 * The WHERE of a masking run's statements: its filter, and past the row it
 * reached. The filter goes in parentheses, so an `OR` in it does not reach
 * past the row the run reached; it is checked again here, as every builder of
 * a filter checks it, for one that leaves a parenthesis open or goes on past
 * the condition.
 *
 * @param where - The run's filter; absent or blank for every row.
 * @param afterId - The last row handled, letters and digits only.
 * @throws When the filter does more than filter.
 */
export function rowsOfTheRun(where: string | undefined, afterId: string | undefined): string {
  const filter = where?.trim();
  const conditions = [
    ...(filter ? [`(${assertSoqlWhere(filter)})`] : []),
    ...(afterId === undefined ? [] : [`Id > '${afterId}'`]),
  ];
  return conditions.length === 0 ? '' : ` WHERE ${conditions.join(' AND ')}`;
}

/**
 * Where the next page of a masking run starts: after the last row of this one.
 *
 * @throws When that row carries no record id, or the one the page started
 *   after: the org did not move past it, and going on would write the same
 *   rows again and never reach the end.
 */
export function pageEnd(
  records: ReadonlyArray<Record<string, unknown>>,
  afterId: string | undefined,
  objectApiName: string,
): string {
  const lastId = records[records.length - 1]?.Id;
  if (typeof lastId !== 'string' || !RECORD_ID.test(lastId) || lastId === afterId) {
    throw new Error(
      `The org answered a page of ${objectApiName} that does not end past the page before it: ` +
        'masking stopped there rather than write the same rows again.',
    );
  }
  return lastId;
}

/** A page of an object's records, by Id, and where the next one starts when one may follow. */
export interface IdPage {
  rows: Rows;
  next?: string;
}

/**
 * One page of the Ids of the records of an object a run holds to, within
 * `bounds`: past a record, up to another, created since a moment.
 *
 * @param where - The run's filter, as {@link maskingPage} takes it.
 * @param fields - What it reads of them, their Id among it.
 */
export async function idPage(
  conn: PagedReads,
  objectApiName: string,
  where: string | undefined,
  bounds: SliceBounds,
  pageSize: number,
  fields = 'Id',
): Promise<IdPage> {
  const { records, truncated } = await queryAllBounded<Record<string, unknown>>(
    throughArchive(conn, objectApiName),
    sliceStatement(objectApiName, fields, maskedRowsOf(objectApiName, where), bounds, pageSize),
    pageSize,
  );
  return {
    rows: records,
    ...(truncated ? { next: pageEnd(records, bounds.afterId, objectApiName) } : {}),
  };
}

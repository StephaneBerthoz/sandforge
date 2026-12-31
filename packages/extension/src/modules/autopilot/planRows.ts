/**
 * The records a plan copies of an object, read from the source ahead of the
 * run for the fields a dry run or a Review judges them by: the object's table
 * by Id, as far as the run reads it, or the parents the plan reads by id.
 */

import {
  assertSoqlIdentifier,
  assertSoqlWhere,
  sanitizeSoqlValue,
} from '../../core/common/soqlValidator.js';
import { queryAllPages, type QueryPage } from '../forge/queryAllPages.js';
import { IDS_PER_READ, type SchemaScanResult } from './SchemaScanner.js';

/** The records of an object read ahead at most: past them, nothing is told of its records. */
export const ROWS_READ_AHEAD = 50_000;

/** The source's reads, as jsforce gives them. */
export interface PlanSource {
  query: (
    soql: string,
  ) => PromiseLike<QueryPage<Record<string, unknown>> & { readonly totalSize?: number }>;
  queryMore?: (url: string) => PromiseLike<QueryPage<Record<string, unknown>>>;
}

/** Reads a plan's records, each request counted. */
export interface PlanRows {
  /**
   * The rows of an object the run copies, with their id and `fields`: its
   * table's first by Id, or those read by id.
   *
   * @throws When the object holds more than {@link ROWS_READ_AHEAD}, or a read fails.
   */
  rowsOf: (
    objectApiName: string,
    fields: readonly string[],
  ) => Promise<Array<Record<string, unknown>>>;
  /** How many records of an object's whole table a condition holds for, in one request. */
  countWhere: (objectApiName: string, condition: string) => Promise<number>;
  /**
   * The same of a condition written here, never one a person typed: a list of
   * ids is longer than a filter may be, and a filter holds no subquery.
   */
  countOf: (objectApiName: string, condition: string) => Promise<number>;
  /**
   * Those records, with their id and `fields`, by Id.
   *
   * @throws When there are more than {@link ROWS_READ_AHEAD}, or a read fails.
   */
  rowsWhere: (
    objectApiName: string,
    fields: readonly string[],
    condition: string,
  ) => Promise<Array<Record<string, unknown>>>;
  /**
   * The ids of those records.
   *
   * @throws When there are more than {@link ROWS_READ_AHEAD}, or a read fails.
   */
  idsWhere: (objectApiName: string, condition: string) => Promise<string[]>;
  /** The requests sent to the source so far. */
  requests: () => number;
}

/** The reader of the records of the plan `scan` counted. */
export function planRowsOf(
  source: PlanSource,
  scan: Pick<SchemaScanResult, 'recordCounts' | 'parentIds'>,
): PlanRows {
  let requests = 0;
  const paged = {
    query: async (soql: string) => {
      requests++;
      return source.query(soql);
    },
    queryMore: async (url: string) => {
      if (!source.queryMore) throw new Error('the source gave no way to its next page');
      requests++;
      return source.queryMore(url);
    },
  };
  const selectOf = (name: string, fields: readonly string[]): string =>
    `SELECT ${[...new Set(['Id', ...fields])].map(assertSoqlIdentifier).join(', ')} ` +
    `FROM ${assertSoqlIdentifier(name)}`;
  const rowsWhere: PlanRows['rowsWhere'] = async (name, fields, condition) => {
    const { records, truncated } = await queryAllPages(
      paged,
      `${selectOf(name, fields)} WHERE ${assertSoqlWhere(condition)} ORDER BY Id`,
      ROWS_READ_AHEAD,
    );
    if (truncated) throw new Error(`more records than the ${ROWS_READ_AHEAD} read for it`);
    return records;
  };
  const countOf: PlanRows['countOf'] = async (name, condition) => {
    const { totalSize } = await paged.query(
      `SELECT COUNT() FROM ${assertSoqlIdentifier(name)} WHERE ${condition}`,
    );
    if (typeof totalSize !== 'number') throw new Error('the source gave no count');
    return totalSize;
  };
  return {
    requests: () => requests,
    rowsWhere,
    countWhere: async (name, condition) => countOf(name, assertSoqlWhere(condition)),
    countOf,
    idsWhere: async (name, condition) =>
      (await rowsWhere(name, [], condition)).map((record) => String(record['Id'])),
    rowsOf: async (name, fields) => {
      const copied = scan.recordCounts.get(name) ?? 0;
      if (copied > ROWS_READ_AHEAD) {
        throw new Error(`${copied} records, more than the ${ROWS_READ_AHEAD} read for it`);
      }
      const select = selectOf(name, fields);
      const ids = scan.parentIds.get(name);
      if (!ids) return (await queryAllPages(paged, `${select} ORDER BY Id`, copied)).records;
      const rows: Record<string, unknown>[] = [];
      for (let at = 0; at < ids.length; at += IDS_PER_READ) {
        const list = ids.slice(at, at + IDS_PER_READ).map((id) => `'${sanitizeSoqlValue(id)}'`);
        const read = await queryAllPages(paged, `${select} WHERE Id IN (${list.join(', ')})`);
        for (const row of read.records) rows.push(row);
      }
      return rows;
    },
  };
}

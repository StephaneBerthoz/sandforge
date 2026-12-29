/**
 * The column that tells an emptying which of an object's records were there
 * when its preview read the org, and which came after: an emptying never
 * deletes more than was confirmed.
 *
 * `CreatedDate` where the object has it. An object without one — a file's
 * link has none, seen on real describes — is told by the stamp of its last
 * change, `SystemModstamp`, else `LastModifiedDate`: a record made since has a
 * later one. So has a record changed since, which is then left as well, and
 * said to be. An object with none of the three is not emptied at all: nothing
 * would tell what someone made of it since from what was confirmed.
 */

import type { DataOpsEmptyChangeColumn } from '@sandforge/shared';
import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';

/** The columns that date a record, the one read first where an object has several. */
export const DATING_COLUMNS = ['CreatedDate', 'SystemModstamp', 'LastModifiedDate'] as const;

/** A column that dates a record. */
export type DatingColumn = (typeof DATING_COLUMNS)[number];

/** The column `fields`' object is dated by; nothing when it has none. */
export function datedByOf(fields: ReadonlyArray<{ name: string }>): DatingColumn | undefined {
  const names = new Set(fields.map((field) => field.name));
  return DATING_COLUMNS.find((column) => names.has(column));
}

/** `column` where it dates a change rather than the creation: what a preview, a run and its journal keep. */
export function changeColumnOf(
  column: DatingColumn | undefined,
): { datedBy: DataOpsEmptyChangeColumn } | Record<string, never> {
  return column === undefined || column === 'CreatedDate' ? {} : { datedBy: column };
}

/** The columns to read by, `first` first: the org may refuse one a journal of an earlier version never named. */
export function columnsFrom(first: DatingColumn): readonly DatingColumn[] {
  return DATING_COLUMNS.slice(DATING_COLUMNS.indexOf(first));
}

/**
 * Whether the org refused a read for `column` itself: "No such column
 * 'CreatedDate' on entity …", "field 'CreatedDate' can not be filtered …".
 * Another refusal may quote the statement, the column in it.
 */
export function refusedFor(err: unknown, column: DatingColumn): boolean {
  return new RegExp(`\\b(?:no such column|field) '${column}'`, 'i').test(extractErrorMessage(err));
}

/** Why the records of an object nothing dates are left. */
export const UNDATED =
  'none of CreatedDate, SystemModstamp and LastModifiedDate dates its records, so nothing tells ' +
  'those the simulation counted from those made since: none was deleted';

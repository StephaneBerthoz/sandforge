/**
 * What hangs from some records of a removal, read to its end.
 *
 * One read of a relationship takes {@link DEPENDENTS_READ_LIMIT} rows. One
 * that fills it tells nothing of the rest: read again from the first id, a
 * page after the other, every row is told. Taken for one that holds, live, an
 * account a rewind had announced deleted with its 2,000 opportunities was
 * kept for them, and for good: each rewind after it read as many and kept it
 * too.
 */
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { idLists, type OrgSession } from '../dataops/RecordRemoval.js';

/**
 * Rows one read of an object's dependents takes: a page of the org's. One
 * that fills it may hold more than were read.
 */
export const DEPENDENTS_READ_LIMIT = 2_000;

/** A relationship, as its rows are read: the columns, `Id` among them, the object and its lookup. */
export interface DependentsRead {
  columns: readonly string[];
  child: string;
  field: string;
}

/** How {@link everyDependent} goes. */
export interface DependentsReading {
  /**
   * The records whose dependents are still to read, asked before each page:
   * one known to stay needs no more of them. None ends the read.
   */
  open(): readonly string[];
  stopped(): boolean;
  /** Told each page's rows, in the order of their ids, and awaited before the next. */
  page(rows: readonly unknown[]): Promise<void>;
}

/** Whether an answer of `rows` may hold less than all there is. */
export function mayHoldMore(answer: { records: readonly unknown[]; totalSize?: number }): boolean {
  const { records, totalSize } = answer;
  // The org may answer in a page shorter than it was asked for.
  return records.length >= DEPENDENTS_READ_LIMIT || records.length < (totalSize ?? 0);
}

/**
 * Read every row of `read` that points at one of the records still open, by
 * id, a page at a time.
 *
 * @returns The org's words when it would not give a page: the rows told until
 *   then are not all there is.
 */
export async function everyDependent(
  org: Pick<OrgSession, 'query'>,
  { columns, child, field }: DependentsRead,
  reading: DependentsReading,
): Promise<{ unread?: string }> {
  let after = '';
  for (let open = reading.open(); open.length > 0 && !reading.stopped(); open = reading.open()) {
    let answer: { records: unknown[]; totalSize?: number };
    try {
      answer = await org.query(
        `SELECT ${columns.join(', ')} FROM ${child} ` +
          `WHERE ${field} IN (${idLists(open, open.length)[0]})${after} ` +
          `ORDER BY Id LIMIT ${DEPENDENTS_READ_LIMIT}`,
      );
    } catch (err: unknown) {
      return { unread: extractErrorMessage(err) };
    }
    const { records } = answer;
    await reading.page(records);
    if (records.length === 0 || !mayHoldMore(answer)) return {};
    const last = (records.at(-1) as { Id?: unknown } | null)?.Id;
    if (typeof last !== 'string') return { unread: 'The org gave a record without its Id.' };
    after = ` AND Id > '${last}'`;
  }
  return {};
}

/**
 * Why records are kept when the org did not give every record of `child` that
 * hangs from them: none is known to hold them, and they are not deleted unread.
 */
export function dependentsUnreadWords(child: string, reason: string): string {
  return (
    `Kept: the org did not give all the ${child} records that hang from them (${reason}), and ` +
    'one that must stay could go with them. Run the same again to have them read again.'
  );
}

/**
 * Why records are kept when the org did not say what hangs from the `object`
 * records their delete would take: as {@link dependentsUnreadWords}, of an
 * object it would not describe.
 */
export function dependentsUnsaidWords(object: string, reason: string): string {
  return (
    `Kept: the org did not say what hangs from ${object} records (${reason}), and one that must ` +
    'stay could go with them. Run the same again to have it read again.'
  );
}

/**
 * Requests past the first a read of dependents takes when `rows` of them hang
 * from the records of `reads` reads, at most: a read that fills its limit is
 * taken again from the first id, a page of {@link DEPENDENTS_READ_LIMIT} after
 * the other and one that ends them.
 */
export function pagesPastTheFirst(rows: number, reads: number): number {
  const full = Math.floor(rows / DEPENDENTS_READ_LIMIT);
  return full + Math.min(full, reads);
}

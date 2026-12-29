/**
 * The records that came, during a masking, into an object that held none when
 * the run counted it.
 *
 * Such an object is neither checked nor read: its fields, the user's access
 * and what the org runs as it is written are looked up for the objects that
 * hold records alone. One a data load filled meanwhile kept its real values,
 * and the run ended in success without its name. Read again as the run ends,
 * what came with a value to mask (`lateRecords.ts`) is counted and named, and
 * not masked: none of those checks was made for it. A resume counts the object
 * again, and so does a new run.
 */

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { firstNamed, type HeldBySnapshot, type MaskedWork } from './heldBySnapshot.js';
import type { LateRecords } from './lateRecords.js';

type Rows = Array<Record<string, unknown>>;

/** How a run ends, and reads what came. */
export interface EndOfRun<T extends MaskedWork> {
  /** Whether it was stopped with records left: its resume counts the object again. */
  stopped: boolean;
  /** The records its snapshot holds, when it took one. */
  copies: HeldBySnapshot | undefined;
  /** Whether it was asked to keep the values first, a snapshot taken or not. */
  keeps: boolean;
  /** Which of the records that came are left with values, and who created them. */
  late: LateRecords;
  /** A page of an object, by Id, past `afterId`, and where the next one starts. */
  page(of: T, afterId: string | undefined, fields: string): Promise<{ rows: Rows; next?: string }>;
}

/**
 * Count and name what came into each object the run counted empty.
 *
 * @returns Why the first that could not be read again was not: any record that
 *   came into it keeps its values, and nothing else says so.
 */
export async function filledSince<T extends MaskedWork>(
  work: readonly T[],
  { stopped, copies, keeps, late, page }: EndOfRun<T>,
): Promise<string | undefined> {
  let unread: string | undefined;
  for (const of of work) {
    const { tally, progress } = of;
    if (tally.total > 0 || progress.done) continue;
    // Not read to its end until it is read again: its snapshot says so.
    tally.done = false;
    if (stopped) continue;
    try {
      await copies?.of(tally);
      let next: string | undefined = progress.afterId;
      let fields: string | undefined;
      let toMask: ((row: Record<string, unknown>) => boolean) | undefined;
      do {
        let read = await page(of, next, fields ?? 'Id');
        // What they hold is read once some came: an object still empty costs the one request.
        if (fields === undefined && read.rows.length > 0) {
          fields = await late.select(tally.objectApiName);
          toMask = await late.toMask(tally.objectApiName);
          if (fields !== 'Id') read = await page(of, next, fields);
        }
        const rows = toMask ? read.rows.filter(toMask) : read.rows;
        await late.countOwn(
          tally,
          rows.filter((row) => copies?.holds(String(row.Id)) !== true),
        );
        const resumed = copies ? copies.only(of, rows) : keeps ? [] : rows;
        if (!copies && keeps) leftWithNoSnapshot(of, rows);
        if (resumed.length > 0) tally.late = (tally.late ?? 0) + resumed.length;
        next = read.next;
      } while (next !== undefined);
      tally.done = true;
      progress.done = tally.late === undefined;
    } catch (err: unknown) {
      unread ??=
        `${tally.objectApiName} held no record when the run counted it, and could not be read ` +
        `again as it ended (${extractErrorMessage(err).replace(/\.$/, '')}): a record that came ` +
        'meanwhile keeps its values. Run it again once the org answers: a new run goes over ' +
        'every record.';
    }
  }
  return unread;
}

/** Of a run asked to keep the values first that found none to keep: no snapshot holds what came. */
function leftWithNoSnapshot({ tally }: MaskedWork, rows: Rows): void {
  if (rows.length === 0) return;
  tally.notInSnapshot = (tally.notInSnapshot ?? 0) + rows.length;
  tally.notInSnapshotIds = firstNamed([
    ...(tally.notInSnapshotIds ?? []),
    ...rows.map((row) => String(row.Id)),
  ]);
}

/**
 * What a masking's end says of the records that came into an object it had
 * counted empty, when it kept no value. Empty when there are none, and begun
 * with a space.
 *
 * @param resumable - Whether a resume masks them: a new run does otherwise.
 */
export function filledSinceSentence(work: readonly MaskedWork[], resumable: boolean): string {
  const filled = work.filter(({ tally }) => tally.total === 0 && (tally.late ?? 0) > 0);
  if (filled.length === 0) return '';
  const records = filled.reduce((sum, { tally }) => sum + (tally.late ?? 0), 0);
  const named = filled.map(({ tally }) => `${tally.objectApiName} ${tally.late}`).join(', ');
  return (
    ` ${records} record(s) came during the run into an object that held none when it counted ` +
    `it (${named}): they keep their values.${resumable ? '' : ' Run it again to mask them.'}`
  );
}

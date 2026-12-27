/**
 * What a run sent again for a record lock, counted: the rows the target
 * refused because it could not lock a record their write needed
 * (`UNABLE_TO_LOCK_ROW`), how many times they went again, and what became of
 * them.
 *
 * The run's log alone said it. Run for real, 2 006 of the 2 206 rows a Bulk
 * API job had under one parent were refused so, went again and were written,
 * and neither the object's line nor its result said that the target had
 * refused any: the next run, slower by those calls, met the same lock with
 * nothing to look for.
 *
 * Shared by what writes in a run: the calls of its nodes (`BatchWriter`), the
 * lookups of its second pass (`CycleFkPatcher`), and the statuses it gives
 * back (`StatusCalls`).
 */

import type { ForgeSentAgainForALock } from '@sandforge/shared';
import { LOCK_REFUSAL } from '../../../core/engine/lockedRows.js';

/**
 * What the target answered for a row: written; refused for a lock, to go
 * again (`again`) or not (`locked`); refused on something else and sent
 * again for that (`goes-on`), or not (`refused`).
 */
export type LockedRowAnswer = 'written' | 'again' | 'locked' | 'goes-on' | 'refused';

/** A row the target refused for a lock, whose last answer has not come. */
interface Followed {
  /** Times it went again for a lock, answered. */
  sends: number;
  /** Refused for a lock last, and to go again. */
  waiting: boolean;
}

/** The operation a row goes by. */
type WriteOp = ForgeSentAgainForALock['write'];

/** The count of one object, by one operation. */
interface Counted {
  readonly objectApiName: string;
  readonly write: WriteOp;
  rows: number;
  tries: number;
  written: number;
  stillLocked: number;
  readonly followed: Map<unknown, Followed>;
}

/** What is said of a count: see {@link LockedSends.note}. */
interface Said {
  rows: number;
  written: number;
  stillLocked: number;
}

/** The operations of an object's own write, whose rows its line says; an update is another's. */
const WRITES: readonly WriteOp[] = ['insert', 'upsert'];

/** "3 times", or "once". */
function times(tries: number): string {
  return tries === 1 ? 'once' : `up to ${tries} times`;
}

/** What became of rows sent again: "2006 written, 1 still refused for the lock". */
function outcomeOf({ rows, written, stillLocked }: Said): string {
  const otherwise = rows - written - stillLocked;
  return [
    `${written} written`,
    ...(stillLocked > 0 ? [`${stillLocked} still refused for the lock`] : []),
    ...(otherwise > 0 ? [`${otherwise} refused for another reason`] : []),
  ].join(', ');
}

/** What a count is kept under. */
function countId(objectApiName: string, write: WriteOp): string {
  return `${write}\u0000${objectApiName}`;
}

/** The rows a run sent again for a record lock: see the module's header. */
export class LockedSends {
  private readonly counts = new Map<string, Counted>();
  private readonly said = new Map<string, Said>();

  /**
   * Count what the target answered for `row`, a row of `objectApiName` sent
   * by `write`. One never refused for a lock is not counted.
   *
   * @param row - What the row is known by through all its sends: its id, or
   *   an object of its own.
   */
  answered(objectApiName: string, write: WriteOp, row: unknown, answer: LockedRowAnswer): void {
    const id = countId(objectApiName, write);
    let counted = this.counts.get(id);
    if (!counted) {
      if (answer !== 'again') return;
      const none = { rows: 0, tries: 0, written: 0, stillLocked: 0 };
      counted = { objectApiName, write, ...none, followed: new Map() };
      this.counts.set(id, counted);
    }
    const followed = counted.followed.get(row);
    if (followed?.waiting) {
      followed.waiting = false;
      if (++followed.sends === 1) counted.rows++;
      counted.tries = Math.max(counted.tries, followed.sends);
    }
    if (answer === 'again') {
      if (followed) followed.waiting = true;
      else counted.followed.set(row, { sends: 0, waiting: true });
      return;
    }
    if (!followed || answer === 'goes-on') return;
    counted.followed.delete(row);
    if (answer === 'written') counted.written++;
    else if (answer === 'locked') counted.stillLocked++;
  }

  /**
   * What an object's line says of its rows sent again for a lock since its
   * last line said them: ", 2006 refused for a record lock and sent again, up
   * to 2 times: 2006 written"; nothing when none were.
   */
  note(objectApiName: string): string {
    let note = '';
    for (const op of WRITES) {
      const id = countId(objectApiName, op);
      const counted = this.counts.get(id);
      if (!counted) continue;
      const now = soFar(counted);
      const said = this.said.get(id) ?? { rows: 0, written: 0, stillLocked: 0 };
      const since: Said = {
        rows: now.rows - said.rows,
        written: now.written - said.written,
        stillLocked: now.stillLocked - said.stillLocked,
      };
      if (since.rows <= 0) continue;
      this.said.set(id, now);
      note +=
        `, ${since.rows} refused for a record lock and sent again, ${times(counted.tries)}: ` +
        outcomeOf(since);
    }
    return note;
  }

  /** What the run's result says of them, per object and operation: nothing when no row went again. */
  summary(): { sentAgainForALock?: ForgeSentAgainForALock[] } {
    const sentAgainForALock = [...this.counts.values()]
      .filter(({ rows }) => rows > 0)
      .map((counted) => ({
        objectApiName: counted.objectApiName,
        write: counted.write,
        ...soFar(counted),
        tries: counted.tries,
      }));
    return sentAgainForALock.length > 0 ? { sentAgainForALock } : {};
  }
}

/**
 * A count as it stands: a row a cancel or a call that threw kept from going
 * once more is still refused for the lock, its last answer.
 */
function soFar({ rows, written, stillLocked, followed }: Counted): Said {
  const left = [...followed.values()].filter(({ sends, waiting }) => waiting && sends > 0).length;
  return { rows, written, stillLocked: stillLocked + left };
}

/** What the rows of each operation are, in the lines below. */
const WHAT: Readonly<Record<WriteOp, string>> = {
  insert: 'record(s)',
  upsert: 'record(s)',
  update: 'update(s)',
};

/**
 * The lines the command line ends on for the rows a run sent again for a
 * record lock, per object: nothing when there were none.
 */
export function sentAgainForALockLines(
  entries: readonly ForgeSentAgainForALock[] | undefined,
): string[] {
  if (!entries || entries.length === 0) return [];
  const objects = new Set(entries.map(({ objectApiName }) => objectApiName)).size;
  return [
    '',
    `refused because the target could not lock a record their write needed (${LOCK_REFUSAL}), ` +
      `and sent again (${objects} object(s)):`,
    ...entries.map(
      (entry) =>
        `  ${entry.objectApiName}  ${entry.rows} ${WHAT[entry.write]}, ` +
        `${times(entry.tries)}: ${outcomeOf(entry)}`,
    ),
  ];
}

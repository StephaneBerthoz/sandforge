/**
 * What someone wrote in the target once a run that settles its conflicts had
 * compared an object, and before the call that writes the record.
 *
 * A bidirectional run reads the target's records of an object whole, settles
 * what differs by the strategy picked, then writes them call by call: minutes
 * go by between that read and the last call of a large object. A phone a
 * person corrected in the target meanwhile was written over by a run under
 * "target wins", with the value both orgs held when it compared them, and by
 * one under "newest wins" with a value older than theirs.
 *
 * The values each call writes over are read right before it goes
 * (`syncOverwrites`), so what changed since the comparison is known then, at
 * no request more. A field that changed goes by the strategy again: target
 * wins leaves it, newest wins too when the target's record is dated later
 * than the source's, merge where the source has no value. Source wins writes
 * over whatever the target holds: it asks nothing of this. Field by field,
 * never the record whole: what the platform rolls up on a record as the run
 * writes others dates it anew, and changes no field the row carries.
 *
 * A flow an earlier call of the run set off can give a field a value too. The
 * org dates it later than the source's, by the user the run writes as: under
 * newest wins that date is the run's doing, no newer edit, and the source's
 * value goes. Taken for a colleague's, the flow's value stayed in the target,
 * and no later run wrote the source's until it was edited again.
 */

import type { ConflictRecord, SyncConflictStrategy } from '@sandforge/shared';
import type { ConflictsInput } from './syncConflicts.js';

type Row = Readonly<Record<string, unknown>>;

/**
 * Of a row about to be written over `held`, the record the target holds as
 * read right before the call, the fields the call leaves as the target has them.
 */
export type LeavesToTarget = (row: Row, held: Row) => readonly string[];

/** An object as a run compared it with the target. */
export interface ComparedObject {
  readonly strategy: SyncConflictStrategy;
  /** The field the write finds its record by, which the conflicts were matched on. */
  readonly keyField: string;
  /** The rows before the strategy settled anything. */
  readonly unsettled: readonly Record<string, unknown>[];
  /** What differed in the target, by those rows' keys. */
  readonly conflicts: readonly ConflictRecord[];
  /** The user the run writes as, whom its target's automation writes as too. Unknown: the dates alone tell. */
  readonly runUser?: string | undefined;
}

/** Whether a field holds nothing. */
export const isEmpty = (value: unknown): boolean => value === null || value === undefined;

/** Whether two readings of a field hold the same. */
export const same = (a: unknown, b: unknown): boolean =>
  a === b || (isEmpty(a) && isEmpty(b)) || JSON.stringify(a) === JSON.stringify(b);

/** Whether `held` is dated later than `read`: not told when either has no date. */
export function laterThan(held: unknown, read: unknown): boolean {
  if (typeof held !== 'string' || typeof read !== 'string') return false;
  return Date.parse(held) > Date.parse(read);
}

/** Whether `modifier` is `user`, whichever length each id is in: not told when either is unknown. */
function sameUser(modifier: unknown, user: string | undefined): boolean {
  return typeof modifier === 'string' && user?.slice(0, 15) === modifier.slice(0, 15);
}

/** See the module's comment. */
export class LateEdits {
  private readonly rows: ReadonlyMap<string, Row>;
  private readonly differed: ReadonlyMap<string, Row>;
  /** Of each record, by its key, the fields a call left as the target had them. */
  private readonly left = new Map<string, Set<string>>();

  private constructor(private readonly compared: ComparedObject) {
    this.rows = new Map(compared.unsettled.map((row) => [this.keyOf(row), row]));
    this.differed = new Map(compared.conflicts.map((one) => [one.recordId, one.targetValues]));
  }

  /** Of an object compared: nothing under source wins, which writes over what the target holds. */
  static of(compared: ComparedObject): LateEdits | undefined {
    return compared.strategy === 'source_wins' ? undefined : new LateEdits(compared);
  }

  /** The fields of `row` the call leaves as `held` has them, noted for {@link counted}. */
  readonly leaves: LeavesToTarget = (row, held) => {
    const key = this.keyOf(row);
    const read = this.rows.get(key);
    if (!read) return [];
    const before = this.differed.get(key);
    const fields = Object.keys(row).filter((field) => {
      if (field === 'Id' || field === this.compared.keyField || !(field in held)) return false;
      const compared = before && field in before ? before[field] : read[field];
      return !same(held[field], compared) && this.targetKeeps(field, read, held);
    });
    if (fields.length > 0) {
      this.left.set(key, new Set([...(this.left.get(key) ?? []), ...fields]));
    }
    return fields;
  };

  /**
   * What the run's conflicts are counted from (`conflictsSettledBy`), with
   * the fields the calls left: a conflict as those the comparison found, the
   * target's value kept.
   */
  counted<T extends ConflictsInput & { readonly written: readonly Record<string, unknown>[] }>(
    input: T,
  ): T {
    if (this.left.size === 0) return input;
    return {
      ...input,
      conflicts: input.conflicts.map((conflict) => {
        const fields = this.left.get(conflict.recordId);
        if (!fields) return conflict;
        return {
          ...conflict,
          conflictFields: [...new Set([...conflict.conflictFields, ...fields])],
        };
      }),
      written: input.written.map((row) => {
        const fields = this.left.get(this.keyOf(row));
        if (!fields) return row;
        return Object.fromEntries(Object.entries(row).filter(([field]) => !fields.has(field)));
      }),
    };
  }

  private targetKeeps(field: string, read: Row, held: Row): boolean {
    switch (this.compared.strategy) {
      case 'source_wins':
        return false;
      case 'target_wins':
        return true;
      case 'newest_wins':
        return (
          laterThan(held.LastModifiedDate, read.LastModifiedDate) &&
          !sameUser(held.LastModifiedById, this.compared.runUser)
        );
      case 'merge':
        return isEmpty(read[field]);
    }
  }

  private keyOf(row: Row): string {
    return String(row[this.compared.keyField] ?? '');
  }
}

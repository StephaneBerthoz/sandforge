/**
 * What someone changed in the target once a Real-Time session had read a
 * record there, and before the call that writes it.
 *
 * A session reads the record a change is for, settles the change by its
 * strategy when the target's record was edited after it, then writes. An edit
 * made between the two — a few seconds, longer for a burst sent in several
 * calls — was not seen, and the write went over it, whatever the strategy.
 *
 * The values each call writes over are read right before it goes
 * (`syncOverwrites`), and an update by Id is held to that reading: the org
 * refuses a record dated later, which is read again (`updateUnlessChanged`).
 * So what changed since the session read the record is known there, and the
 * change goes by the strategy again, whole, as one the session read in time
 * does: target wins and newest wins leave the record as it is, merge leaves
 * what the source cleared, manual leaves it all and the change is held. Source
 * wins writes over whatever the target holds: it asks nothing of this.
 *
 * An edit is told by a field the change writes, which holds something else
 * than the session read and than the change gives it, not by the record's
 * date: what the platform rolls up on a record as the session writes others
 * dates it anew, and an edit of the other fields is written over by nothing.
 */

import type { ConflictStrategy } from '@sandforge/shared';
import { isEmpty, laterThan, same, type LeavesToTarget } from '../sync/lateEdits.js';

type Row = Readonly<Record<string, unknown>>;

/** A change about to be written, and what it was settled from. */
export interface ChangeToWrite {
  /** What it writes, the key its record is found by included. */
  readonly record: Row;
  /** The target's record as the session read it; absent when the target held none. */
  readonly before?: Row | undefined;
  /** The Id of that record. */
  readonly targetId?: string | undefined;
}

/** What someone changed of a record since the session read it. */
export interface LateChange {
  /** The record as the target holds it, the fields the change writes and its stamps. */
  readonly held: Row;
  /** What of the change was written all the same; absent when nothing was. */
  readonly record?: Row;
}

/** A record by the first fifteen characters of its Id: the same, whichever length it is in. */
const idKey = (id: unknown): string => String(id).slice(0, 15);

/** A key as the org compares it: without regard to case. */
const foldedKey = (value: unknown): string => String(value).toLowerCase();

/** See the module's comment. */
export class LateChanges<T extends ChangeToWrite> {
  private readonly byId = new Map<string, T>();
  private readonly byKey = new Map<string, T>();
  private readonly found = new Map<T, LateChange>();
  private readonly held = new Map<T, Row>();

  /**
   * @param strategy - What a change comes to when its record was edited.
   * @param keyField - The field an upsert finds its record by.
   * @param changes - The changes of one write.
   */
  constructor(
    private readonly strategy: Exclude<ConflictStrategy, 'source_wins'>,
    private readonly keyField: string,
    changes: readonly T[],
  ) {
    for (const change of changes) {
      if (change.targetId !== undefined) this.byId.set(idKey(change.targetId), change);
      else this.byKey.set(foldedKey(change.record[keyField]), change);
    }
  }

  /** The fields of `row` its call leaves as `held` has them, noted for {@link of}. */
  readonly leaves: LeavesToTarget = (row, held) => {
    const updates = row['Id'] !== undefined;
    const change = updates
      ? this.byId.get(idKey(row['Id']))
      : this.byKey.get(foldedKey(row[this.keyField]));
    if (!change) return [];
    this.held.set(change, held);
    // An upsert without its key would create a record in place of finding one.
    const written = Object.keys(row).filter(
      (field) => field !== 'Id' && (updates || field !== this.keyField),
    );
    if (!editedSince(written, row, change.before, held)) return [];
    const left =
      this.strategy === 'merge' ? written.filter((field) => isEmpty(row[field])) : written;
    const kept = written.filter((field) => !left.includes(field));
    this.found.set(change, {
      held,
      ...(kept.length > 0
        ? { record: Object.fromEntries(kept.map((field) => [field, row[field]])) }
        : {}),
    });
    return left;
  };

  /** The record a change was last about to write over; undefined when none was read. */
  lastHeld(change: T): Row | undefined {
    return this.held.get(change);
  }

  /** What someone changed of a change's record since it was read; undefined when nobody did. */
  of(change: T): LateChange | undefined {
    return this.found.get(change);
  }
}

/**
 * Whether someone edited one of `fields` once the record was read as `before`:
 * it holds another value, and not the one `row` gives it. A write of the
 * session's own whose answer was lost left that one.
 */
function editedSince(
  fields: readonly string[],
  row: Row,
  before: Row | undefined,
  held: Row,
): boolean {
  return fields.some((field) => {
    if (field in held && same(held[field], row[field])) return false;
    // Made since, by someone else: the target held none.
    if (!before) return true;
    return field in held && field in before
      ? !same(held[field], before[field])
      : // One of the two readings could not give it: the date tells, for want of better.
        laterThan(held['LastModifiedDate'], before['LastModifiedDate']);
  });
}

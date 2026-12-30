/**
 * What a session wrote of a record since a change of it was held.
 *
 * A held change is written as it was held, so a field a later change wrote
 * would go back to an older value. The whole decision was refused for one such
 * field, and the others, which nothing wrote since, could not reach the target.
 */

import type { ConflictStrategy, FieldResolution } from '@sandforge/shared';
import type { HeldChange, LeftByDecision } from './RealtimeApplier.js';

/** One record a change wrote, with what it carried. */
export interface WrittenChange {
  /** The source record. */
  recordId: string;
  /** The latest change written. */
  replayId: number;
  /**
   * The target's fields the change carried, those the target refused
   * included: an older value of one is no better. Absent when the record was
   * deleted.
   */
  fields?: string[];
  /** What its write did in the target; absent when it sent none, the record deleted there already. */
  did?: 'created' | 'updated' | 'deleted';
}

/** A decision on a held change, as far as later writes let it go. */
export type StillToWrite =
  | { refused: true }
  | {
      refused: false;
      /** The change without the fields a later one wrote. */
      change: HeldChange;
      /** The fields the decision asked for and goes without. */
      overtaken: string[];
    };

/**
 * Whether the pick made on a field writes it: one for the target's value
 * leaves the field as the target holds it, which may have changed since the
 * page showed it.
 */
export function pickWrites(pick: FieldResolution | undefined): boolean {
  return pick !== undefined && pick.source !== 'target';
}

/**
 * A change held of a record a decision on another one wrote, as the record
 * stands since: what it is decided on. Compared with what the page had shown,
 * the session's own write read as someone's edit, and the decision on the newer
 * of two changes was refused, the older one's value left in the target.
 *
 * An edit someone made before that write, which the page did not show, still
 * refuses the next decision: its field is not among those written, and the
 * change keeps the date it was shown with, by which a deletion tells it.
 */
export function heldAfter(change: HeldChange, left: LeftByDecision): HeldChange {
  const shown = Object.keys(change.targetValues);
  if (left.deleted) {
    if (!restores(change)) return change;
    const none = Object.fromEntries(shown.map((field) => [field, null]));
    return { ...change, targetValues: none, targetDeleted: true };
  }
  const written = shown.filter((field) => field in left.values);
  const held = {
    ...change,
    targetId: left.targetId,
    targetValues: {
      ...change.targetValues,
      ...Object.fromEntries(written.map((field) => [field, left.values[field] ?? null])),
    },
  };
  delete held.targetDeleted;
  if (left.at !== undefined && left.editedAt <= Date.parse(change.targetLastModified)) {
    held.targetLastModified = new Date(left.at).toISOString();
  }
  return held;
}

/** Whether a change holds the whole record, which the target is given again once it was deleted there. */
function restores({ kind, changeType }: HeldChange): boolean {
  return kind === 'upsert' && /^(GAP_|CREATE$|UNDELETE$)/.test(changeType);
}

/** The latest change that wrote each field of the records held changes are about. */
export class LaterWrites {
  private readonly records = new Map<string, { deleted: number; fields: Map<string, number> }>();

  /** Note a change written of `record`: see {@link WrittenChange}. */
  note(record: string, { replayId, fields }: Omit<WrittenChange, 'recordId'>): void {
    const known = this.records.get(record) ?? { deleted: 0, fields: new Map<string, number>() };
    if (fields === undefined) known.deleted = Math.max(known.deleted, replayId);
    for (const field of fields ?? []) {
      known.fields.set(field, Math.max(known.fields.get(field) ?? 0, replayId));
    }
    this.records.set(record, known);
  }

  /** Forget every record. */
  clear(): void {
    this.records.clear();
  }

  /**
   * What a decision on a held change can still write: the change less the
   * fields a later one wrote. Refused when none is left of those it asks for,
   * when the record was deleted since, and for a deletion once anything of the
   * record was written. A `merge` or a `manual` one that asks for no field
   * writes nothing, and is never refused; the source wins by the record
   * alone where the target has no field of the change, and a deleted record
   * takes no write.
   *
   * @param record - The record, as {@link note} was given it.
   * @param change - The change as it was held.
   * @param resolution - A decision that writes.
   * @param picks - The fields of a `manual` one.
   */
  stillToWrite(
    record: string,
    change: HeldChange,
    resolution: ConflictStrategy,
    picks?: Record<string, FieldResolution>,
  ): StillToWrite {
    const known = this.records.get(record);
    const later = (replayId: number | undefined): boolean => (replayId ?? 0) > change.replayId;
    if (known === undefined) return { refused: false, change, overtaken: [] };
    if (change.kind === 'delete') {
      return later(known.deleted) || [...known.fields.values()].some(later)
        ? { refused: true }
        : { refused: false, change, overtaken: [] };
    }
    const asked = Object.keys(change.targetValues).filter((field) =>
      resolution === 'manual'
        ? pickWrites(picks?.[field])
        : resolution !== 'merge' || change.record[field] !== null,
    );
    const writes = asked.length > 0 || resolution === 'source_wins';
    if (writes && later(known.deleted)) return { refused: true };
    const overtaken = asked.filter((field) => later(known.fields.get(field)));
    if (overtaken.length === 0) return { refused: false, change, overtaken };
    if (overtaken.length === asked.length) return { refused: true };
    return {
      refused: false,
      change: {
        ...change,
        record: Object.fromEntries(
          Object.entries(change.record).filter(([field]) => !overtaken.includes(field)),
        ),
      },
      overtaken,
    };
  }
}

/**
 * What an undo keeps in the org for what hangs from it: a record the rewind
 * brought back or made again, that a record changed or added since hangs
 * from. Its delete would take that record too, so the undo leaves it. Seen
 * live: an email the rewind had brought back stayed, kept for its task, and
 * the undo said its reasons were below when nothing was.
 */

import { heldUnreadOf, type ForgeUndoObjectResult, type RewindResidual } from '@sandforge/shared';

/** Records of one object an undo kept for what hangs from them. */
export interface HeldOnUndo {
  objectApiName: string;
  /** How many. */
  count: number;
  /** Of those, the ones kept as what hangs from them could not be read. */
  unread: number;
  /** Of those too, the ones that go with a record of the rewind the org refused, and of which objects. */
  withRefused: number;
  refusedHolders: string[];
  /** The objects of the records that hang from the others. */
  heldBy: string[];
  /** Their ids, the first of them; empty where they cannot be told from others it left. */
  ids: string[];
}

/** What an undo's delete left of one object, by id, but for what it kept as changed since. */
export type LeftOfObject = (objectApiName: string) => { count: number; ids: string[] } | undefined;

/**
 * Of what an undo deleted, per object, the records it kept for what hangs from
 * them. Their ids are told when nothing else of the object was left: what the
 * org refused, or what it could not see, is counted apart and not by id.
 */
export function heldOnUndo(
  deleted: readonly ForgeUndoObjectResult[],
  leftOf: LeftOfObject,
): HeldOnUndo[] {
  return deleted.flatMap((object) => {
    if (object.keptDependents === 0) return [];
    const left = leftOf(object.objectApiName);
    return [
      {
        objectApiName: object.objectApiName,
        count: object.keptDependents,
        unread: heldUnreadOf(object),
        withRefused: object.heldByRefused ?? 0,
        refusedHolders: [...(object.refusedHolders ?? [])],
        heldBy: [...object.heldBy],
        ids: left?.count === object.keptDependents ? [...left.ids] : [],
      },
    ];
  });
}

/** Why an undo kept records that others hang from: the objects of those. */
export const heldOnUndoWords = (heldBy: readonly string[]): string =>
  `Kept: records changed or added since the rewind hang from them (${heldBy.join(', ')}), and ` +
  'Undo deletes none of those.';

/** Why it kept them, where the org would not say all that hangs from them. */
export const HELD_UNREAD_ON_UNDO_WORDS =
  'Kept: what hangs from them could not be read, so Undo did not delete them.';

/** Why it kept them, as the org refused the delete of a record they go with. */
export const heldByRefusedOnUndoWords = (holders: readonly string[]): string =>
  `Kept: they go with records the org refused to delete (${holders.join(', ')}).`;

/** What an undo kept for what hangs from it, as what still differs from before the rewind. */
export function heldResidual(held: readonly HeldOnUndo[]): RewindResidual[] {
  return held.flatMap(({ objectApiName, count, ids, ...why }) => {
    const { unread, heldBy, withRefused, refusedHolders } = why;
    const said = [
      {
        of: count - unread - withRefused,
        message: heldBy.length > 0 ? heldOnUndoWords(heldBy) : undefined,
      },
      { of: withRefused, message: heldByRefusedOnUndoWords(refusedHolders) },
      { of: unread, message: HELD_UNREAD_ON_UNDO_WORDS },
    ].filter(({ of }) => of > 0);
    return said.map(({ of, message }) => ({
      objectApiName,
      reason: 'kept' as const,
      count: of,
      ids: said.length === 1 ? [...ids] : [],
      ...(message !== undefined ? { message } : {}),
    }));
  });
}

import type { SyncLinkedToCopies } from '../types/sync.types.js';

/**
 * Of `count` records linked rather than written, those linked to a record
 * the target held of its own: what is left once those linked to a copy an
 * earlier run created are said by that run's date.
 */
export function linkedPastCopies(
  count: number,
  copies: readonly SyncLinkedToCopies[] | undefined,
): number {
  return Math.max(0, count - (copies ?? []).reduce((sum, { records }) => sum + records, 0));
}

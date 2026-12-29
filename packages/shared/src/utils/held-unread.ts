/** What a removal, its preview or a sweep counts of one object's records kept for what hangs from them. */
export interface KeptForWhatHangs {
  keptDependents?: number | undefined;
  heldBy?: readonly string[] | undefined;
  heldUnread?: number | undefined;
}

/**
 * Of the records of one object kept for what hangs from them, how many were as
 * the org did not say all that does, rather than for a record known to stay:
 * no option of the removal takes them, only the same removal once the org
 * answers. A result made before they were counted names nothing that holds
 * them when it read none of it.
 */
export function heldUnreadOf({
  keptDependents = 0,
  heldBy = [],
  heldUnread = heldBy.length === 0 ? keptDependents : 0,
}: KeptForWhatHangs): number {
  return Math.min(keptDependents, heldUnread);
}

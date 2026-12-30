import type { ForgeUndoObjectResult } from '@sandforge/shared';

/**
 * Of the records a removal keeps for records that stay, those kept because
 * the org refused one of the run's own: an activated order it would not give
 * back to a draft keeps its items, their prices and their products. Told
 * apart, as taking what changed since the run too deletes none of them: live,
 * the removal of such an order said `--include-changed` deletes the ten
 * records it kept, and the same removal with it kept the ten.
 */

/** Of an object's result, what is kept for a record of the run the org refused. */
export type HeldByRefused = Pick<ForgeUndoObjectResult, 'heldByRefused' | 'refusedHolders'>;

/**
 * By the key of each record held, the objects of the run's records the org
 * refused that it is kept for, whether that one hangs from it or from
 * another held for it in turn.
 *
 * @param held - By the key of each record held, the keys of the run's own
 *   records that hold it.
 * @param refusedObjectOf - The object of a record of the run the org refused,
 *   by its key; nothing for any other.
 */
export function heldForRefusals(
  held: Iterable<readonly [string, ReadonlySet<string> | undefined]>,
  refusedObjectOf: (key: string) => string | undefined,
): Map<string, Set<string>> {
  /** By the key of a record that holds others, the keys of those. */
  const heldBy = new Map<string, string[]>();
  for (const [key, holders] of held) {
    for (const holder of holders ?? []) {
      const under = heldBy.get(holder);
      if (under) under.push(key);
      else heldBy.set(holder, [key]);
    }
  }
  /** The records the org refused that hold others, by their object. */
  const refused = new Map<string, string[]>();
  for (const holder of heldBy.keys()) {
    const object = refusedObjectOf(holder);
    if (object === undefined) continue;
    const ofObject = refused.get(object);
    if (ofObject) ofObject.push(holder);
    else refused.set(object, [holder]);
  }
  const found = new Map<string, Set<string>>();
  for (const [object, holders] of refused) {
    // Each record once: two prices of a product may hold one another's holders.
    const seen = new Set(holders);
    const next = [...holders];
    for (let holder = next.pop(); holder !== undefined; holder = next.pop()) {
      for (const key of heldBy.get(holder) ?? []) {
        if (seen.has(key)) continue;
        seen.add(key);
        next.push(key);
        const objects = found.get(key);
        if (objects) objects.add(object);
        else found.set(key, new Set([object]));
      }
    }
  }
  return found;
}

/** What an object's result says of those of its records held, by key, that `refusals` names. */
export function heldByRefusedOf(
  held: Iterable<string>,
  refusals: ReadonlyMap<string, ReadonlySet<string>>,
): HeldByRefused {
  let count = 0;
  const holders = new Set<string>();
  for (const key of held) {
    const objects = refusals.get(key);
    if (!objects) continue;
    count++;
    for (const object of objects) holders.add(object);
  }
  return count === 0 ? {} : { heldByRefused: count, refusedHolders: [...holders] };
}

/**
 * Add what `from` says is kept for a refusal to `into`, two results of one
 * object's records, each kept record counted in one of them.
 *
 * @param into - The result added to, its `keptDependents` its own still.
 */
export function addHeldByRefused(
  into: HeldByRefused & Pick<ForgeUndoObjectResult, 'keptDependents'>,
  from: HeldByRefused,
): void {
  // Those `into` no longer keeps, sent again since, are for `from` to say.
  const earlier = Math.min(into.heldByRefused ?? 0, into.keptDependents);
  const count = earlier + (from.heldByRefused ?? 0);
  if (count === 0) {
    delete into.heldByRefused;
    delete into.refusedHolders;
    return;
  }
  into.heldByRefused = count;
  into.refusedHolders = [
    ...new Set([
      ...(earlier > 0 ? (into.refusedHolders ?? []) : []),
      ...(from.refusedHolders ?? []),
    ]),
  ];
}

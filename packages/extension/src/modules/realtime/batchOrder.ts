/**
 * Where the deletions of a batch go, a record left to go with the one it
 * hangs from.
 *
 * Salesforce brings back from the recycle bin a record deleted with the one it
 * hangs from as that one comes back. One deleted on its own first, then the
 * record it hangs from, stays in the bin for good (`deletionsCarried.ts`,
 * which orders a run's deletions so). Written in the order their changes came,
 * the two deletions of one batch left the detail out of what the session's
 * removal brings back. Written after the parent's, the detail is gone with it
 * already, and its deletion finds nothing left to do; under a parent the
 * target keeps, it goes on its own, as it did.
 */

/** What the order of a batch is read from. */
export interface BatchDeletions {
  /** Whether some changes of the object are deletions the session applies. */
  some: (objectApiName: string) => boolean;
  /**
   * Whether every change of the object is one. An object with others keeps its
   * place: a record moved to another parent moves before its old one goes.
   */
  only: (objectApiName: string) => boolean;
  /** The objects whose records the target deletes with a record of this one. */
  takenAlong: (objectApiName: string) => Promise<ReadonlySet<string>>;
}

/**
 * The objects of a batch, those of which it only holds deletions moved after
 * the ones whose deletions take their records along. Every other object keeps
 * its place. Nothing is read of a batch with no such pair to look for.
 */
export async function deletionsAfterTheirParents<T>(
  order: ReadonlyArray<readonly [string, T]>,
  deletions: BatchDeletions,
): Promise<Array<readonly [string, T]>> {
  const names = order.map(([name]) => name);
  const children = names.filter((name) => deletions.only(name));
  /** Per object that only holds deletions, those that take its records along. */
  const parents = new Map(children.map((name) => [name, new Set<string>()]));
  for (const parent of names) {
    if (!deletions.some(parent) || children.every((name) => name === parent)) continue;
    const taken = await deletions.takenAlong(parent);
    for (const child of children)
      if (child !== parent && taken.has(child)) parents.get(child)?.add(parent);
  }

  const placed: Array<readonly [string, T]> = [];
  const waiting = new Map<string, readonly [string, T]>();
  const place = (entry: readonly [string, T]): void => {
    placed.push(entry);
    waiting.delete(entry[0]);
    // Those that waited for this one alone, in the order their changes came.
    for (const next of [...waiting.values()])
      if (waiting.has(next[0]) && free(next[0])) place(next);
  };
  const free = (name: string): boolean =>
    [...(parents.get(name) ?? [])].every((parent) => placed.some(([done]) => done === parent));
  for (const entry of order) {
    if (free(entry[0])) place(entry);
    else waiting.set(entry[0], entry);
  }
  // Objects that take each other's records along keep the order they came in.
  return [...placed, ...waiting.values()];
}

/**
 * The ids of what a run wrote, as its journal names them and as the run says
 * them itself, in its summary or its history entry: what the disk refused as
 * the journal was written is in the second alone. Read from the journal alone,
 * a removal left those records in the target, and said the run had created none.
 */

/** Ids of an object: the source ids a run created records for, or records it wrote. */
type IdsOfObject = readonly [objectApiName: string, ids: readonly string[]];

/** `lists` with the ids of `more` after its own: an object `more` alone names goes last, as written last. */
export function idsTogether(
  lists: readonly IdsOfObject[],
  more: readonly IdsOfObject[],
): Array<[string, string[]]> {
  const byObject = new Map(lists.map(([object, ids]) => [object, [...ids]]));
  for (const [object, ids] of more) {
    if (ids.length > 0) byObject.set(object, [...(byObject.get(object) ?? []), ...ids]);
  }
  return [...byObject];
}

/** The source ids a run created records for, by object, those of `more` that are `unnamed` added. */
export function createdTogether(
  lists: ReadonlyArray<{ objectApiName: string; sourceIds: readonly string[] }>,
  more: ReadonlyArray<{ objectApiName: string; sourceIds: readonly string[] }>,
  unnamed: (sourceId: string) => boolean,
): Array<{ objectApiName: string; sourceIds: string[] }> {
  return idsTogether(
    lists.map(({ objectApiName, sourceIds }) => [objectApiName, sourceIds]),
    more.map(({ objectApiName, sourceIds }) => [objectApiName, sourceIds.filter(unnamed)]),
  ).map(([objectApiName, sourceIds]) => ({ objectApiName, sourceIds }));
}

/** The records jobs wrote that no row was matched to, those of `more` nothing in `table` or `lists` names added. */
export function unattributedTogether(
  lists: ReadonlyArray<{ objectApiName: string; ids: readonly string[] }>,
  more: ReadonlyArray<{ objectApiName: string; ids: readonly string[] }>,
  table: Readonly<Record<string, string>>,
): Array<{ objectApiName: string; ids: string[] }> {
  // A record a job wrote that a row was matched to since is that row's.
  const keyOf = (id: string): string => id.slice(0, 15);
  const known = new Set([...Object.values(table), ...lists.flatMap(({ ids }) => ids)].map(keyOf));
  return idsTogether(
    lists.map(({ objectApiName, ids }) => [objectApiName, ids]),
    more.map(({ objectApiName, ids }) => [
      objectApiName,
      ids.filter((id) => !known.has(keyOf(id))),
    ]),
  ).map(([objectApiName, ids]) => ({ objectApiName, ids }));
}

/**
 * A picklist value as the list that holds it spells it. Two orgs may write
 * one value in two cases, `east` and `East`: it is the same word, and a copy
 * that took it for one the target lacks left it out, or wrote the first value
 * of the list in its place. Written as the list has it, it goes in whatever
 * the target makes of the case of a value.
 */

/** Each list met, by its values in lower case. A list is never changed once made. */
const BY_LOWER_CASE = new WeakMap<ReadonlySet<string>, ReadonlyMap<string, string>>();

/** `value` as `listed` spells it; undefined when the list does not hold it, in any case. */
export function asListed(value: string, listed: ReadonlySet<string>): string | undefined {
  if (listed.has(value)) return value;
  let byLowerCase = BY_LOWER_CASE.get(listed);
  if (!byLowerCase) {
    const spelled = new Map<string, string>();
    for (const each of listed) {
      const key = each.toLowerCase();
      if (!spelled.has(key)) spelled.set(key, each);
    }
    byLowerCase = spelled;
    BY_LOWER_CASE.set(listed, spelled);
  }
  return byLowerCase.get(value.toLowerCase());
}

/**
 * Write the picklist values of rows about to be sent as the lists of the
 * target spell them, each value of a multi-select on its own; one no list
 * holds stays as it is. Changes the rows in place.
 *
 * @param lists - The values of each picklist, by the name the rows write it under.
 * @param asRead - The fields left as they were read: those the rows are matched on.
 */
export function spellAsListed(
  rows: readonly Record<string, unknown>[],
  lists: ReadonlyMap<string, ReadonlySet<string>>,
  asRead: readonly string[] = [],
): void {
  for (const [field, listed] of lists) {
    if (asRead.includes(field)) continue;
    for (const row of rows) {
      const value = row[field];
      if (typeof value !== 'string' || listed.has(value)) continue;
      row[field] =
        asListed(value, listed) ??
        value
          .split(';')
          .map((part) => asListed(part, listed) ?? part)
          .join(';');
    }
  }
}

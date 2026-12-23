/**
 * Which source field's value a record goes with under each name of the
 * target, once `--map` renames some and `--exclude` leaves some out: what the
 * writer picks the key of an upsert among. Read by the command, which names
 * the keys before the run, by the read that judges them over a whole table,
 * and by the write itself, so that the three say the same of a name two
 * fields could go under.
 */

/** What a run changes of an object's fields. */
export interface FieldChoices {
  /** The fields it leaves out, by source name: left out first, renamed or not. */
  readonly excluded: ReadonlySet<string>;
  /** Source to target field names. */
  readonly renamed: Readonly<Record<string, string>>;
}

/**
 * Per name of the target, the fields of the source a rename writes under it,
 * in the alphabet's order: one left out of the run writes nothing there, nor
 * does one the source does not hold.
 *
 * @param fields - The names the source holds, or those a record was read with.
 */
export function mappedUnder(
  fields: { has(name: string): boolean },
  { excluded, renamed }: FieldChoices,
): ReadonlyMap<string, readonly string[]> {
  const under = new Map<string, string[]>();
  for (const [from, to] of Object.entries(renamed)) {
    if (!to || excluded.has(from) || !fields.has(from)) continue;
    under.set(to, [...(under.get(to) ?? []), from].sort());
  }
  return under;
}

/**
 * The source fields a record goes with under `name`: those a rename writes
 * there, which take the place of the field's own value, else the field itself
 * when the run neither leaves it out nor writes it under another name. None,
 * the record goes without that name.
 *
 * @param mapped - What `mappedUnder` found of the object.
 */
export function writtenUnder(
  name: string,
  mapped: ReadonlyMap<string, readonly string[]>,
  { excluded, renamed }: FieldChoices,
): readonly string[] {
  const from = mapped.get(name);
  if (from) return from;
  return excluded.has(name) || renamed[name] ? [] : [name];
}

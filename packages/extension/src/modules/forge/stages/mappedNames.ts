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

/**
 * The value a row goes with under a name, of the fields written there
 * (`writtenUnder`): of several, the last the row was read with that holds
 * one, as the writer lays each over the one before.
 */
export function valueSent(
  row: Readonly<Record<string, unknown>>,
  from: readonly string[],
): unknown {
  if (from.length === 1) return row[from[0] ?? ''];
  return Object.entries(row)
    .filter(([field, value]) => from.includes(field) && value !== null && value !== undefined)
    .at(-1)?.[1];
}

/**
 * Whether a field's own value goes nowhere on a row, another being written
 * under its name: one a rename puts there that holds a value on it. Every one
 * of them empty, the name keeps the value it had: sent without it, an account
 * whose legal name was empty went without its name and was refused, with the
 * cases under it. Not a name `--upsert` may match by: the target's records
 * would be matched by a value the map replaces.
 *
 * @param fields - The object's fields, as the source describes them.
 * @param choices.upserts - Whether the run upserts.
 */
export function ownValueReplaced(
  fields: ReadonlyArray<{
    readonly name: string;
    readonly queryable?: boolean;
    readonly externalId?: boolean;
  }>,
  choices: FieldChoices & { readonly upserts: boolean },
): (name: string, row: Readonly<Record<string, unknown>>) => boolean {
  const mapped = mappedUnder(
    new Set(fields.filter((field) => field.queryable !== false).map((field) => field.name)),
    choices,
  );
  const keys = new Set(
    choices.upserts ? fields.filter((field) => field.externalId).map((field) => field.name) : [],
  );
  return (name, row) => {
    const from = mapped.get(name);
    if (from === undefined || choices.renamed[name]) return false;
    return keys.has(name) || from.some((field) => row[field] !== null && row[field] !== undefined);
  };
}

/** A field as the source describes it, as much as a key is picked by. */
interface DescribedField {
  readonly name: string;
  readonly externalId?: boolean;
  readonly createable: boolean;
  readonly queryable: boolean;
}

/**
 * The names an upsert may match an object's records by, each with the field
 * whose value the records go with under it: what the values of a whole table
 * are judged on before its first page. Judged on the name's own values, a key
 * `--map` writes another field under was taken for unique on values the run
 * never sent. A name several fields are mapped under is none.
 */
export function keysByValueSent<F extends DescribedField>(
  fields: readonly F[],
  choices: FieldChoices,
): Array<{ name: string; from: F }> {
  const byName = new Map(fields.map((field) => [field.name, field]));
  const mapped = mappedUnder(byName, choices);
  return fields.flatMap(({ name, externalId, createable }) => {
    if (externalId !== true || !createable) return [];
    const sources = writtenUnder(name, mapped, choices);
    const from = sources.length === 1 ? byName.get(sources[0] ?? '') : undefined;
    return from?.queryable === true ? [{ name, from }] : [];
  });
}

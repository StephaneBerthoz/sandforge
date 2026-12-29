/**
 * The record types a seed's line gives its objects (`--record-type`), where
 * an object may be given more than once: `Account=Partner` gives every entry
 * of it that type, `Account:2=Partner` its second one alone. Two `--object`
 * of accounts differ by nothing else, and one word for both could not write a
 * customer beside a partner.
 */

/** What a `--record-type` names: an object, or one entry of it by its place, from 1. */
const NAMED = /^([A-Za-z][A-Za-z0-9_]{0,79})(?::([1-9][0-9]{0,3}))?$/;

/** The record types a line gives, by what each names (`Account`, `Account:2`), by API name. */
export type SeedRecordTypes = Readonly<Record<string, readonly string[]>>;

type Entry = { objectApiName: string };

/** One `--record-type`, read: what it names, and the record types; nothing when it does not hold. */
export function recordTypeArgOf(pair: string): { named: string; names: string[] } | undefined {
  const at = pair.indexOf('=');
  const named = pair.slice(0, Math.max(0, at));
  const names = pair.slice(at + 1).split(',');
  if (!NAMED.test(named)) return undefined;
  if (!names.every((name) => /^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(name))) return undefined;
  return { named, names: [...new Set(names)] };
}

/** The object a `--record-type` names, without the place of its entry. */
export function objectOfRecordTypeArg(named: string): string {
  return named.split(':')[0];
}

/** The places of an object's entries among `objects`, in order. */
function placesOf(objects: readonly Entry[], objectApiName: string): number[] {
  return objects.flatMap((object, at) => (object.objectApiName === objectApiName ? [at] : []));
}

/** The entries among `objects` a `--record-type` names, by their place there; none when it names none. */
export function entriesOfRecordTypeArg(named: string, objects: readonly Entry[]): number[] {
  const [, objectApiName = '', place] = NAMED.exec(named) ?? [];
  const places = placesOf(objects, objectApiName);
  return place === undefined ? places : places.slice(Number(place) - 1, Number(place));
}

/** The record types the line gives the entry at `at`: its own, before its object's. */
export function recordTypesOfEntry(
  recordTypes: SeedRecordTypes,
  objects: readonly Entry[],
  at: number,
): readonly string[] | undefined {
  const { objectApiName } = objects[at];
  const place = placesOf(objects, objectApiName).indexOf(at) + 1;
  return recordTypes[`${objectApiName}:${place}`] ?? recordTypes[objectApiName];
}

/**
 * Why a `--record-type` names no entry of `objects`, or nothing: a place past
 * the entries its object has. An object given nowhere is the caller's to say.
 */
export function entryNotGiven(
  named: string,
  objects: readonly Entry[],
  given: string,
): string | undefined {
  const objectApiName = objectOfRecordTypeArg(named);
  const times = placesOf(objects, objectApiName).length;
  if (times === 0 || entriesOfRecordTypeArg(named, objects).length > 0) return undefined;
  return (
    `--record-type ${named}: ${given} ${objectApiName} ${times === 1 ? 'once' : `${times} times`}: ` +
    `name one of them by its place, from ${objectApiName}:1, or ${objectApiName} for every one.`
  );
}

/**
 * The record types the entries of a resource give, as its line names them:
 * by the object where each of its entries gives the same, by each one's
 * place where they do not.
 */
export function recordTypesByEntry(
  entries: ReadonlyArray<Entry & { recordTypes?: readonly string[] }>,
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [at, { objectApiName, recordTypes }] of entries.entries()) {
    if (recordTypes === undefined) continue;
    const places = placesOf(entries, objectApiName);
    const same = places.every((other) => entries[other].recordTypes?.join() === recordTypes.join());
    const named = same ? objectApiName : `${objectApiName}:${places.indexOf(at) + 1}`;
    out[named] = [...new Set(recordTypes)];
  }
  return out;
}

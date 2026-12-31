/**
 * The names of the fields an object's records hold, all of them together,
 * where no describe is at hand: an export leaves out of a record the fields it
 * holds nothing in.
 */
export function fieldNamesOf(records: Iterable<Readonly<Record<string, unknown>>>): string[] {
  const names = new Set<string>();
  for (const record of records) for (const name of Object.keys(record)) names.add(name);
  return [...names];
}

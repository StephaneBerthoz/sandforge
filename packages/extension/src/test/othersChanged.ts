/**
 * The read an act makes of what others changed before each of its writes
 * (`changedMeanwhile.ts`), answered from the rows of a small org a test wrote
 * by hand, which answers the statements it knows one by one.
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

type Row = Readonly<Record<string, unknown>>;

const ASKED =
  /^SELECT .+ FROM (\w+) WHERE SystemModstamp >= (\S+) AND LastModifiedById NOT IN \(([^)]*)\)(?: AND Id > '(\w+)')?(?: ORDER BY Id(?: LIMIT \d+)?)?$/;

/** A record's id by its first fifteen characters, as the org compares two. */
const keyOf = (id: unknown): string => String(id).slice(0, 15);

/**
 * The rows `soql` asks for, by Id, when it is that read; undefined of any
 * other statement.
 *
 * @param rowsOf - The records of an object the org holds.
 */
export function othersChanged<T extends Row>(
  soql: string,
  rowsOf: (objectApiName: string) => readonly T[],
): T[] | undefined {
  const asked = ASKED.exec(soql);
  if (!asked) return undefined;
  const [, objectApiName, from, list, after = ''] = asked;
  const own = new Set(list.split(', ').map((quoted) => keyOf(quoted.slice(1, -1))));
  return rowsOf(objectApiName)
    .filter(
      (row) =>
        // From the day before, the org's clock not read.
        (from === 'YESTERDAY' ||
          Date.parse(String(row.SystemModstamp ?? row.LastModifiedDate)) >= Date.parse(from)) &&
        !own.has(keyOf(row.LastModifiedById)) &&
        String(row.Id) > after,
    )
    .sort((a, b) => (String(a.Id) < String(b.Id) ? -1 : 1));
}

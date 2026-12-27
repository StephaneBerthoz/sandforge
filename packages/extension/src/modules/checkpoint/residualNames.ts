/**
 * The names of the users a rewind or its undo says changed records as it ran.
 *
 * The page and the command line name a user by what the confirmed preview
 * read of them, which knows those who had changed something before it only:
 * someone who changed their first record during the rewind was said by an Id.
 */

import { userNamesOf } from '../forge/changedWhileWriting.js';

/** What names a user, by Id. */
interface ByUser {
  by?: string;
}

/** The names a read gave, by user Id, whichever length it wrote it in. */
function nameIn(names: Readonly<Record<string, string>>, id: string): string | undefined {
  return (
    names[id] ?? Object.entries(names).find(([key]) => key.slice(0, 15) === id.slice(0, 15))?.[1]
  );
}

/**
 * `entries`, each with the name of the user it names (`byName`): from the
 * names `known` already, or read from the org, once, when they lack one. A
 * user the org does not name keeps their Id alone.
 */
export async function withUserNames<T extends ByUser>(
  org: Parameters<typeof userNamesOf>[0],
  entries: readonly T[],
  ...known: ReadonlyArray<Readonly<Record<string, string>> | undefined>
): Promise<Array<T & { byName?: string }>> {
  const names: Record<string, string> = Object.assign({}, ...known);
  const unnamed = entries.flatMap(({ by }) =>
    by !== undefined && nameIn(names, by) === undefined ? [by] : [],
  );
  Object.assign(names, await userNamesOf(org, unnamed));
  return entries.map((entry) => {
    const name = entry.by === undefined ? undefined : nameIn(names, entry.by);
    return name === undefined ? { ...entry } : { ...entry, byName: name };
  });
}

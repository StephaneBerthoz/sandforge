/**
 * Which records of a run of `sandforge users` the org still holds, read
 * again by their ids: what a run and its removal both ask before they say an
 * access gone already.
 *
 * Salesforce takes a permission set license back itself with the last
 * permission set that needs it, and then answers the delete of it
 * `INVALID_CROSS_REFERENCE_KEY` (scratch org, 03/12), the code it answers a
 * delete with for other reasons too: a code alone never says a record gone,
 * a read does.
 */

import { inChunks, soqlList, type UsersAccessObject, type UsersOrg } from './usersOrg.js';
import { idKey } from './usersResolve.js';

/** The ids of `object` among `ids` the org holds, by their first 15 characters, 200 a read. */
export async function presentOf(
  org: Pick<UsersOrg, 'query'>,
  object: UsersAccessObject,
  ids: readonly string[],
): Promise<Set<string>> {
  const there = new Set<string>();
  for (const part of inChunks(ids, 200)) {
    for (const row of await org.query(`SELECT Id FROM ${object} WHERE Id IN ${soqlList(part)}`)) {
      there.add(idKey(String(row['Id'])));
    }
  }
  return there;
}

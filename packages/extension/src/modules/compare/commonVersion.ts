import { newestApiVersion } from '../monitor/OrgInfoFetcher.js';

/** A connection as a comparison sets it: the version it speaks, and a REST call. */
export interface VersionedConnection {
  version: string;
  request(url: string): PromiseLike<unknown>;
}

/** The newest version an org serves, or the one its connection holds when it does not say. */
async function servedVersion(conn: VersionedConnection): Promise<string> {
  try {
    return newestApiVersion(await conn.request('/services/data'));
  } catch {
    return conn.version;
  }
}

/**
 * Two orgs read at one Metadata API version: the newest both serve, as each
 * says under `GET /services/data`.
 *
 * A connection speaks the version stored when its org was added, never raised
 * since: the instance's version that day for an import from the Salesforce
 * CLI, 62.0 for an org added by username and password. Read at two stored
 * versions, the same component held what one has and the other not, and was
 * called modified; read at the lower one, both hid what every later version
 * added, and a validation packed the source without it.
 *
 * An org that does not answer keeps its stored version, which it served when
 * it was added. Both connections are set: each is made for its call
 * (`getJsforceConnection` builds a new one), so nothing else reads them.
 *
 * @returns The version both now read at; the first one's, changed in
 *   neither, when a version does not read as one.
 */
export async function readAtCommonVersion(
  a: VersionedConnection,
  b: VersionedConnection,
): Promise<string> {
  const [first, second] = await Promise.all([servedVersion(a), servedVersion(b)]);
  if (first === '' || second === '' || !Number.isFinite(Number(first) + Number(second))) {
    return a.version;
  }
  const common = Number(first) <= Number(second) ? first : second;
  a.version = common;
  b.version = common;
  return common;
}

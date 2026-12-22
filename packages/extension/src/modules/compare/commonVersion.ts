/**
 * Two orgs read at one Metadata API version: the lower of the two their
 * connections hold.
 *
 * Each org is stored at the version it was imported or reconnected with,
 * and one added by username and password at 62.0. The same org read at 67.0
 * lists and holds elements 66.0 does not have: a comparison of two orgs
 * stored at different versions called a component modified that differed by
 * nothing but the version, and a validation packed the source's version for
 * a target stored at a lower one.
 *
 * Both connections are set: each is made for its call
 * (`getJsforceConnection` builds a new one), so nothing else reads them.
 *
 * @returns The version both now read at; the first one's, changed in
 *   neither, when a version does not read as one.
 */
export function readAtCommonVersion(a: { version: string }, b: { version: string }): string {
  const first = Number(a.version);
  const second = Number(b.version);
  if (!Number.isFinite(first) || !Number.isFinite(second) || a.version === '' || b.version === '') {
    return a.version;
  }
  const common = first <= second ? a.version : b.version;
  a.version = common;
  b.version = common;
  return common;
}

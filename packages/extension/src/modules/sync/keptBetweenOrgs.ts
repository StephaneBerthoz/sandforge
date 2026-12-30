/**
 * What the store of a saved configuration keeps between two orgs —
 * watermarks, copied files, the dates of its writes, the names it awaits —,
 * as a run that names these orgs by aliases reads it.
 *
 * Each entry was found by the names of its two orgs alone. Under another
 * alias of the same orgs a run found none: it copied every file a second
 * time, read whole what a delta run reads the changes of, and looked for no
 * record the source had deleted since. Each entry keeps the Organization Ids
 * too, and is handed to the run under the names that run gives the orgs, so
 * what reads it goes on comparing names.
 */

import type { OrganizationIds } from './replacedOrgs.js';
import { betweenSameOrgs, idsBesideNames, sameNames, type RunOrgs } from './runOrganization.js';

/** Whether an entry says the Organization Id of both its orgs. */
const saysIds = (entry: RunOrgs): boolean =>
  entry.sourceOrganizationId !== undefined && entry.targetOrganizationId !== undefined;

/**
 * `entries` as `run` reads them: those between its two orgs under the names
 * it gives them, then those of other orgs. One of another org that had one of
 * these names is left out, the alias naming another org since; kept
 * (`replaced`), for what tells a run so, where nothing else stands for it.
 *
 * @param keyOf - What an entry is of, between two orgs: of two of the same,
 *   one found by its ids and one by the names an earlier version kept alone,
 *   the first is the run's. Without it, every one is.
 */
export function asNamedBy<T extends RunOrgs>(
  entries: readonly T[],
  run: RunOrgs,
  { keyOf, replaced = false }: { keyOf?: (entry: T) => string; replaced?: boolean } = {},
): T[] {
  const theirs = entries
    .filter((entry) => betweenSameOrgs(entry, run))
    .map((entry) => ({ ...entry, sourceOrgId: run.sourceOrgId, targetOrgId: run.targetOrgId }));
  const byKey = new Map<string, T>();
  if (keyOf) {
    for (const entry of theirs) {
      const other = byKey.get(keyOf(entry));
      if (!other || saysIds(entry) || !saysIds(other)) byKey.set(keyOf(entry), entry);
    }
  }
  const others = entries.filter(
    (entry) =>
      !betweenSameOrgs(entry, run) &&
      (!sameNames(entry, run) || (replaced && keyOf !== undefined && !byKey.has(keyOf(entry)))),
  );
  return [...(keyOf ? byKey.values() : theirs), ...others];
}

/** `entry` as `run` keeps it: with the Organization Ids the run knows, those the entry says first. */
export function withIdsOf<T extends RunOrgs>(entry: T, run: OrganizationIds): T {
  return { ...idsBesideNames(run), ...entry };
}

/**
 * `entries` with the Organization Ids of `run` on those an earlier version
 * kept under the names it gives its orgs alone, which it takes for its own:
 * another alias of these orgs finds them from then on. The same `entries`
 * when there are none.
 */
export function saidBy<T extends RunOrgs>(entries: readonly T[], run: RunOrgs): readonly T[] {
  const ids = { source: run.sourceOrganizationId, target: run.targetOrganizationId };
  let said = false;
  const known = entries.map((entry) => {
    if (!sameNames(entry, run) || !betweenSameOrgs(entry, run)) return entry;
    const whole = withIdsOf(entry, ids);
    if (
      whole.sourceOrganizationId === entry.sourceOrganizationId &&
      whole.targetOrganizationId === entry.targetOrganizationId
    ) {
      return entry;
    }
    said = true;
    return whole;
  });
  return said ? known : entries;
}

/**
 * The orgs a run's file says the run wrote to and read, by Organization Id.
 *
 * A run of the command line keeps the Id beside the alias it was given
 * (`targetOrganizationId`). A run of the page keeps, beside the registry's id
 * of the org, the one the org answers with. Before 1.96.0 it kept the
 * registry's alone, the Organization Id the org was registered with: compared
 * with the alias typed, a seed of the page was refused its removal and its
 * verification from a terminal, with "give --target 00D…" for the only way.
 */

import { ORGANIZATION_ID, type OrganizationIds } from './replacedOrgs.js';
import type { SyncRunKept } from './SyncRunCreations.js';

/**
 * That Id, or nothing for a file the command line wrote before it kept one,
 * whose `targetOrgId` is the alias it was given.
 */
export function organizationIdOfRun(
  run: Pick<SyncRunKept, 'targetOrgId' | 'targetOrganizationId'>,
): string | undefined {
  return (
    run.targetOrganizationId ??
    (ORGANIZATION_ID.test(run.targetOrgId) ? run.targetOrgId : undefined)
  );
}

/**
 * Whether a run of the page wrote to the org its sandbox was before a refresh,
 * whose records went with it: told by the Id the run kept (`keptId`).
 *
 * The registered Id says it alone of a run made since 1.96.0. An earlier
 * version kept it, or none, of a run made once the sandbox had been seen
 * refreshed too: such a file is told by when the run last wrote. Of a refresh
 * no one dated, one that kept no Id is taken to have written to the org there
 * is now: said gone, what it left there would go unsaid.
 *
 * @param writtenAt - When the run last wrote, on this machine's clock.
 * @param org - The ids the panel registered the org under, the one it answers
 *   as now, and when it was first seen to.
 */
export function wroteBeforeRefresh(
  { keptId, writtenAt }: { keptId: string | undefined; writtenAt: string },
  org: { registeredIds: readonly string[]; organizationId?: string; refreshedAt?: string },
): boolean {
  const { organizationId, refreshedAt } = org;
  if (organizationId === undefined) return false;
  const isKept = (id: string): boolean => keptId?.slice(0, 15) === id.slice(0, 15);
  if (isKept(organizationId)) return false;
  if (keptId !== undefined && !org.registeredIds.some(isKept)) return true;
  return refreshedAt === undefined
    ? keptId !== undefined
    : Date.parse(writtenAt) < Date.parse(refreshedAt);
}

/**
 * Whether a run is one of a page, in VS Code: its file names the target by the
 * registry's id of the org, the Organization Id it was registered with, where
 * the command line's keep the alias it was given. What VS Code keeps in its
 * own store — the configuration the run was of, the list of the backups — is
 * out of every command's reach.
 */
export function isPageRun(
  run: Pick<SyncRunKept, 'targetOrgId' | 'targetAlias' | 'configStore'>,
): boolean {
  return (
    run.targetAlias === undefined &&
    run.configStore === undefined &&
    ORGANIZATION_ID.test(run.targetOrgId)
  );
}

/**
 * An org as a run, or what is kept of one, names it: an alias, or the id the
 * page's registry knows it by, its Organization Id beside it where known. The
 * registry's id is the Organization Id the org was first registered with, and
 * stays its name there once a refresh gave it another.
 */
export interface OrgNamed {
  name: string;
  id: string | undefined;
}

/** The Organization Id an org goes by among other names: the one kept beside its name, or the name itself where it is one. */
function idOf({ name, id }: OrgNamed): string | undefined {
  return id ?? (ORGANIZATION_ID.test(name) ? name : undefined);
}

/**
 * Whether two names are of one org: by its Organization Id when both say it;
 * by the name itself where both give it one, and either no id beside it. An
 * org has as many aliases as one gives it, and the alias of a sandbox
 * refreshed since names another org. The registry's name of an org is no id
 * to hold against the one the org answers with: read as one, the page had
 * two orgs of each sandbox refreshed since it was registered.
 */
export function sameOrg(a: OrgNamed, b: OrgNamed): boolean {
  if (a.name === b.name && (a.id === undefined || b.id === undefined)) return true;
  const [first, second] = [idOf(a), idOf(b)];
  return first !== undefined && second !== undefined && first.slice(0, 15) === second.slice(0, 15);
}

/**
 * Whether what is kept under two names of a target is of one org:
 * {@link sameOrg}, or one org of the page's registry, whichever ids it
 * answered with. A refresh marks, or forgets, what was kept of it before
 * (`SyncConfigStore.forgetOrg`).
 */
function sameTarget(a: OrgNamed, b: OrgNamed): boolean {
  return sameOrg(a, b) || (a.name === b.name && ORGANIZATION_ID.test(a.name));
}

/** A run's source, by the names its file gives it. */
export type SourceNamed = Pick<SyncRunKept, 'sourceOrgId' | 'sourceOrganizationId'>;

/** A run's source, with what it was to the runs before it, where that is known. */
type RunSource = SourceNamed & Pick<RunOrgs, 'sourcesBefore'>;

/**
 * Whether two runs read the same source: the same org, whatever aliases it
 * was given, or the one an alias names now in place of the one before. A
 * sandbox refreshed holds the records of the org it copies under their ids:
 * those an earlier run copied are among those it reads, and their copies stand
 * in the target. Taken for another source, it had every one of them copied a
 * second time.
 */
export function sameSourceOrg(a: RunSource, b: RunSource): boolean {
  return sourcesOf(a).some((one) =>
    sourcesOf(b).some((other) => one.name === other.name || sameOrg(one, other)),
  );
}

const sourceOf = ({ sourceOrgId, sourceOrganizationId }: SourceNamed): OrgNamed => ({
  name: sourceOrgId,
  id: sourceOrganizationId,
});

const sourcesOf = (run: RunSource): OrgNamed[] => [run, ...(run.sourcesBefore ?? [])].map(sourceOf);

/**
 * The two orgs a saved configuration ran between, by the names the run gave
 * them, with their Organization Ids where known: what its pairs, watermarks
 * and copied files are kept under, and found again by.
 */
export interface RunOrgs {
  sourceOrgId: string;
  sourceOrganizationId?: string;
  targetOrgId: string;
  targetOrganizationId?: string;
  /**
   * Of a run about to begin, or a removal: what its source was to the runs of
   * the configuration before it, its other aliases and the orgs these named
   * ({@link withSourcesBefore}). Never kept.
   */
  sourcesBefore?: readonly SourceNamed[];
}

const targetOf = ({ targetOrgId, targetOrganizationId }: RunOrgs): OrgNamed => ({
  name: targetOrgId,
  id: targetOrganizationId,
});

/**
 * Whether two runs went from the same source ({@link sameSourceOrg}) to the
 * very same target. Told by their names alone, a configuration run again under
 * another alias of its two orgs found nothing of what its runs had written,
 * and wrote it all a second time.
 */
export function betweenSameOrgs(a: RunOrgs, b: RunOrgs): boolean {
  return sameSourceOrg(a, b) && sameTarget(targetOf(a), targetOf(b));
}

/**
 * `orgs` with what their source was before, as `kept` tells it of the runs
 * into the same target: each alias the org had, each org an alias of it named,
 * and theirs in turn. A source refreshed under one alias, then named by
 * another, is found by what the runs between the two said. `orgs` itself when
 * there is nothing to add.
 */
export function withSourcesBefore(orgs: RunOrgs, kept: readonly RunOrgs[]): RunOrgs {
  const left = new Set(kept.filter((one) => sameTarget(targetOf(one), targetOf(orgs))));
  let known = orgs;
  for (let size = -1; size !== left.size;) {
    size = left.size;
    for (const one of left) {
      if (!sameSourceOrg(known, one)) continue;
      left.delete(one);
      const { name, id } = sourceOf(one);
      if (sourcesOf(known).some((source) => source.name === name && source.id === id)) continue;
      const before = { sourceOrgId: name, ...idsBesideNames({ source: id }) };
      known = { ...known, sourcesBefore: [...(known.sourcesBefore ?? []), before] };
    }
  }
  return known;
}

/**
 * Whether what is kept between two orgs may be what a removal of a run
 * between `run`'s took: the same target, and a source not known to be another
 * one, the run's file or its summary having kept its Organization Id since
 * 1.96.0 alone. A removal goes by the ids of the target's records, gone from
 * it whatever their source is called.
 */
export function mayBeOfRemoval(kept: RunOrgs, run: RunOrgs): boolean {
  if (!sameTarget(targetOf(kept), targetOf(run))) return false;
  const known = idOf(sourceOf(kept)) !== undefined && idOf(sourceOf(run)) !== undefined;
  return !known || sameSourceOrg(kept, run);
}

/** Whether two runs named their orgs alike, whichever orgs these were. */
export function sameNames(a: RunOrgs, b: RunOrgs): boolean {
  return a.sourceOrgId === b.sourceOrgId && a.targetOrgId === b.targetOrgId;
}

/** `ids` as they are kept beside the names of the two orgs: none for one not known. */
export function idsBesideNames(
  ids: OrganizationIds,
): Pick<RunOrgs, 'sourceOrganizationId' | 'targetOrganizationId'> {
  return {
    ...(ids.source !== undefined ? { sourceOrganizationId: ids.source } : {}),
    ...(ids.target !== undefined ? { targetOrganizationId: ids.target } : {}),
  };
}

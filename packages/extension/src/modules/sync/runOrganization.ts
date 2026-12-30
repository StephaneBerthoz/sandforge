/**
 * The orgs a run's file says the run wrote to and read, by Organization Id.
 *
 * A run of the command line keeps the Id beside the alias it was given
 * (`targetOrganizationId`). A run of the page names its org by the
 * registry's id, which is the Organization Id, and by nothing else: compared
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
 * Whether what is kept under two names is of one org: {@link sameOrg}, or one
 * org of the page's registry, whichever ids it answered with. A refresh marks,
 * or forgets, what was kept of it before (`SyncConfigStore.forgetOrg`).
 */
function keptOfOne(a: OrgNamed, b: OrgNamed): boolean {
  return sameOrg(a, b) || (a.name === b.name && ORGANIZATION_ID.test(a.name));
}

/** A run's source, by the names its file gives it. */
type RunSource = Pick<SyncRunKept, 'sourceOrgId' | 'sourceOrganizationId'>;

/**
 * Whether two runs read the same org: the records a run copied from an org
 * under one alias are those another run reads from it under a second one.
 */
export function sameSourceOrg(a: RunSource, b: RunSource): boolean {
  return sameOrg(sourceOf(a), sourceOf(b));
}

const sourceOf = ({ sourceOrgId, sourceOrganizationId }: RunSource): OrgNamed => ({
  name: sourceOrgId,
  id: sourceOrganizationId,
});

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
}

const targetOf = ({ targetOrgId, targetOrganizationId }: RunOrgs): OrgNamed => ({
  name: targetOrgId,
  id: targetOrganizationId,
});

/**
 * Whether two runs went from the same org to the same org ({@link keptOfOne}
 * of each). Told by their names alone, a configuration run again under another
 * alias of its two orgs found nothing of what its runs had written, and wrote
 * it all a second time.
 */
export function betweenSameOrgs(a: RunOrgs, b: RunOrgs): boolean {
  return keptOfOne(sourceOf(a), sourceOf(b)) && keptOfOne(targetOf(a), targetOf(b));
}

/**
 * Whether what is kept between two orgs may be what a removal of a run
 * between `run`'s took: the same target, and a source not known to be another
 * org, the run's file or its summary having kept its Organization Id since
 * 1.96.0 alone. A removal goes by the ids of the target's records, gone from
 * it whatever their source is called.
 */
export function mayBeOfRemoval(kept: RunOrgs, run: RunOrgs): boolean {
  if (!keptOfOne(targetOf(kept), targetOf(run))) return false;
  const [source, removed] = [sourceOf(kept), sourceOf(run)];
  const known = idOf(source) !== undefined && idOf(removed) !== undefined;
  return !known || keptOfOne(source, removed);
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

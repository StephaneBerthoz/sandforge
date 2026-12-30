/**
 * The orgs a run's file says the run wrote to and read, by Organization Id.
 *
 * A run of the command line keeps the Id beside the alias it was given
 * (`targetOrganizationId`). A run of the page names its org by the
 * registry's id, which is the Organization Id, and by nothing else: compared
 * with the alias typed, a seed of the page was refused its removal and its
 * verification from a terminal, with "give --target 00D…" for the only way.
 */

import { ORGANIZATION_ID } from './replacedOrgs.js';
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

/** A run's source, by the names its file gives it. */
type RunSource = Pick<SyncRunKept, 'sourceOrgId' | 'sourceOrganizationId'>;

/** The source's Organization Id: the one the file keeps, or the registry's id of a run of the page. */
function sourceOrganizationIdOf(run: RunSource): string | undefined {
  return (
    run.sourceOrganizationId ??
    (ORGANIZATION_ID.test(run.sourceOrgId) ? run.sourceOrgId : undefined)
  );
}

/**
 * Whether two runs read the same org: by its Organization Id when both say
 * it; by the name they give it otherwise. The records a run copied from an
 * org under one alias are those another run reads from it under a second one,
 * and an alias of a sandbox refreshed since names another org.
 */
export function sameSourceOrg(a: RunSource, b: RunSource): boolean {
  const [first, second] = [sourceOrganizationIdOf(a), sourceOrganizationIdOf(b)];
  return first !== undefined && second !== undefined
    ? first.slice(0, 15) === second.slice(0, 15)
    : a.sourceOrgId === b.sourceOrgId;
}

/**
 * The org a run's file says the run wrote to, by its Organization Id.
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

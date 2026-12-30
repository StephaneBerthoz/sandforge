/**
 * The Organization Id a registered org answers with now.
 *
 * The registry keeps the Id an org had when it was registered: a refresh gives
 * the sandbox another, which the panel sees at its next connection. A run of
 * the panel that named its org by the registry alone named one the org no
 * longer answers with, and the command line, which reads the org's own Id
 * before it deletes or verifies anything, refused the run its own org.
 */

import type { ForgeExecutionResult } from '@sandforge/shared';

import { asId18 } from '../../core/common/salesforceId.js';
import { ORGANIZATION_ID } from '../../modules/sync/replacedOrgs.js';
import { wroteBeforeRefresh } from '../../modules/sync/runOrganization.js';

/** Whether two Ids, of 15 or 18 characters, are one. */
const sameId = (a: string, b: string): boolean => a.slice(0, 15) === b.slice(0, 15);

/** What says which org a registered one is: the registry, and the sandboxes' own answers. */
export interface OrgsAnswering {
  orgManager: {
    getOrg(orgId: string): { orgId?: string } | undefined;
    getAllOrgs?(): ReadonlyArray<{ id: string }>;
  };
  sandboxRefreshes?:
    | {
        organizationIdOf(orgId: string): string | undefined;
        refreshesOf?(orgId: string): ReadonlyArray<{ detectedAt: string; organizationId?: string }>;
      }
    | undefined;
}

/**
 * That Id, of 18 characters, or nothing for an org the registry does not hold
 * or holds under no such Id. What the sandbox answered last comes first; the
 * registry's stands for an org never seen to be another.
 */
export function organizationIdNowOf(deps: OrgsAnswering, orgId: string): string | undefined {
  const id = deps.sandboxRefreshes?.organizationIdOf(orgId) ?? deps.orgManager.getOrg(orgId)?.orgId;
  return id !== undefined && ORGANIZATION_ID.test(id) ? asId18(id) : undefined;
}

/** The orgs registered here, each with that Id, or its own where a command line registered it under it. */
export function orgsNowOf(deps: OrgsAnswering): Array<{ id: string; organizationId: string }> {
  return (deps.orgManager.getAllOrgs?.() ?? []).map(({ id }) => ({
    id,
    organizationId: organizationIdNowOf(deps, id) ?? id,
  }));
}

/** The two orgs of a run, as its file names them beside the registry's ids. */
export function organizationIdsNowOf(
  deps: OrgsAnswering,
  { sourceOrgId, targetOrgId }: { sourceOrgId?: string; targetOrgId: string },
): { sourceOrganizationId?: string; targetOrganizationId?: string } {
  const source = sourceOrgId === undefined ? undefined : organizationIdNowOf(deps, sourceOrgId);
  const target = organizationIdNowOf(deps, targetOrgId);
  return {
    ...(source !== undefined ? { sourceOrganizationId: source } : {}),
    ...(target !== undefined ? { targetOrganizationId: target } : {}),
  };
}

/** When a sandbox was first seen as the org it answers as now; nothing of one never seen refreshed. */
export function refreshSeenAt(deps: OrgsAnswering, orgId: string): string | undefined {
  const now = organizationIdNowOf(deps, orgId);
  return deps.sandboxRefreshes
    ?.refreshesOf?.(orgId)
    .find(
      ({ organizationId }) =>
        now !== undefined && organizationId !== undefined && sameId(organizationId, now),
    )?.detectedAt;
}

/**
 * Whether a run begun at `startedAt`, which kept `keptId` as the Id of one of
 * its orgs, ran with another org than the one the registered entry answers
 * with now (`wroteBeforeRefresh`): none of what it wrote is there, or it is
 * not what it read. Not told of a run that kept no Id, nor of an org whose Id
 * is not known now.
 */
export function wroteToAnotherOrg(
  deps: OrgsAnswering,
  orgId: string,
  { keptId, startedAt }: { keptId: string | undefined; startedAt: string },
): boolean {
  return keptId !== undefined && isAnotherNow(deps, orgId, { keptId, startedAt });
}

/** The same, of a run that kept no Id too: told then by when the org was seen refreshed. */
function isAnotherNow(
  deps: OrgsAnswering,
  orgId: string,
  { keptId, startedAt }: { keptId: string | undefined; startedAt: string },
): boolean {
  const [organizationId, refreshedAt] = [
    organizationIdNowOf(deps, orgId),
    refreshSeenAt(deps, orgId),
  ];
  return wroteBeforeRefresh(
    { keptId, writtenAt: startedAt },
    {
      // An org imported again once refreshed has its new Id under the id it was registered by.
      registeredIds: [orgId, deps.orgManager.getOrg(orgId)?.orgId ?? orgId],
      ...(organizationId !== undefined ? { organizationId } : {}),
      ...(refreshedAt !== undefined ? { refreshedAt } : {}),
    },
  );
}

/** A run as the history keeps it, for {@link orgReplacedSince}. */
type RunOfHistory = Pick<
  ForgeExecutionResult,
  | 'sourceOrgId'
  | 'targetOrgId'
  | 'sourceOrganizationId'
  | 'targetOrganizationId'
  | 'timestamp'
  | 'duration'
>;

/**
 * Which org of a run in the history is another since, refreshed or replaced:
 * the one it wrote to first, which holds nothing of it any more. A retry of
 * it, asked from the history days later, links what it writes to records that
 * are gone, or copies the rest from an org the run never read.
 */
export function orgReplacedSince(
  deps: OrgsAnswering,
  run: RunOfHistory,
): 'target' | 'source' | undefined {
  const ended = Date.parse(run.timestamp);
  const startedAt = Number.isNaN(ended)
    ? run.timestamp
    : new Date(ended - (run.duration || 0)).toISOString();
  const another = (orgId: string | undefined, keptId: string | undefined): boolean =>
    orgId !== undefined && isAnotherNow(deps, orgId, { keptId, startedAt });
  if (another(run.targetOrgId, run.targetOrganizationId)) return 'target';
  return another(run.sourceOrgId, run.sourceOrganizationId) ? 'source' : undefined;
}

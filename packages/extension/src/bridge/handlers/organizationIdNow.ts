/**
 * The Organization Id a registered org answers with now.
 *
 * The registry keeps the Id an org had when it was registered: a refresh gives
 * the sandbox another, which the panel sees at its next connection. A run of
 * the panel that named its org by the registry alone named one the org no
 * longer answers with, and the command line, which reads the org's own Id
 * before it deletes or verifies anything, refused the run its own org.
 */

import { asId18 } from '../../core/common/salesforceId.js';
import { ORGANIZATION_ID } from '../../modules/sync/replacedOrgs.js';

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

/**
 * Whether a run begun at `startedAt`, which kept `keptId` as its org's, wrote
 * to another org than the one the registered entry answers with now: none of
 * what it wrote is there. Not told of an org whose Id is not known now.
 *
 * Before 1.96.0 a run kept the registry's Id, in a sandbox refreshed since it
 * was registered too: begun after the sandbox was seen to be another org, the
 * run that kept it is one of the org that answers now.
 */
export function wroteToAnotherOrg(
  deps: OrgsAnswering,
  orgId: string,
  { keptId, startedAt }: { keptId: string | undefined; startedAt: string },
): boolean {
  const now = organizationIdNowOf(deps, orgId);
  if (keptId === undefined || now === undefined || sameId(keptId, now)) return false;
  const registered = deps.orgManager.getOrg(orgId)?.orgId;
  if (registered === undefined || !sameId(keptId, registered)) return true;
  const answeredSince = deps.sandboxRefreshes
    ?.refreshesOf?.(orgId)
    .find(({ organizationId }) => organizationId !== undefined && sameId(organizationId, now));
  return (
    answeredSince === undefined || Date.parse(startedAt) < Date.parse(answeredSince.detectedAt)
  );
}

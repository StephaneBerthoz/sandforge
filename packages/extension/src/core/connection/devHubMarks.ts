import type { SalesforceOrg, UUID } from '@sandforge/shared';
import type { OrgManager } from './OrgManager';
import type { OrgRegistry } from './OrgRegistry';
import { registeredIn, type CliOrgOnFile } from './sfCliOrgs.js';

/**
 * Whether a file of the CLI says `org` is a Dev Hub, by Organization Id or by
 * username: an org the launcher, Home and the tour offer no fill of while
 * another is connected.
 */
export function isDevHubOnFile(
  org: Pick<SalesforceOrg, 'orgId' | 'username'>,
  onFile: readonly CliOrgOnFile[],
): boolean {
  const sameOrg = registeredIn([org]);
  return onFile.some((file) => file.devHub === true && sameOrg(file));
}

/** What {@link markDevHubs} reads and keeps the mark in. */
export interface DevHubMarkDeps {
  orgManager: Pick<OrgManager, 'getAllOrgs' | 'getOrg'>;
  orgRegistry: Pick<OrgRegistry, 'updateOrgMetadata'>;
  /** The orgs the CLI holds, read from its files: no process, no org called. */
  listCliOrgs: () => Promise<CliOrgOnFile[]>;
}

/**
 * Mark the registered orgs a file of the CLI says are Dev Hubs, as an import
 * and a sign-in mark the org they bring in: one registered by an earlier
 * version holds no mark, and selecting it had the launcher offer to fill the
 * developer's own work with demo data. A mark is never taken off: Salesforce
 * does not turn a Dev Hub back.
 */
export async function markDevHubs(deps: DevHubMarkDeps): Promise<void> {
  const onFile = await deps.listCliOrgs();
  // Read once the files are: an org may have been renamed or let go meanwhile.
  for (const { id } of deps.orgManager.getAllOrgs()) {
    const org = deps.orgManager.getOrg(id as UUID);
    if (!org || org.devHub === true || !isDevHubOnFile(org, onFile)) continue;
    deps.orgRegistry.updateOrgMetadata({ ...org, devHub: true });
  }
}

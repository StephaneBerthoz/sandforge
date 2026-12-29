import type { SalesforceOrg } from '@sandforge/shared';
import { holdsProductionCopy, isDevelopmentOrg, registeredOrgType } from '@sandforge/shared';

/** The fields of an org this rule reads: the launcher holds orgs as the extension sends them. */
type OrgFacts = Pick<
  SalesforceOrg,
  'id' | 'status' | 'orgType' | 'devHub' | 'sandboxType' | 'staging'
> & {
  metadata?: { edition?: unknown };
};

/**
 * Whether an org is one a one-click seed may fill: connected, and a sandbox,
 * a scratch org or a Developer Edition by the rule every guard reads.
 */
export function canFill(org: OrgFacts): boolean {
  return org.status === 'connected' && isDevelopmentOrg(org);
}

/**
 * Whether an org is a sandbox whose kind was not read: nothing says yet
 * whether it copies production's records.
 */
export function kindUnread(org: OrgFacts): boolean {
  return (
    registeredOrgType(org.orgType, org.metadata?.edition) === 'Sandbox' &&
    org.sandboxType === undefined
  );
}

/**
 * The orgs demo data is proposed for, in the order given: the ones a seed may
 * fill, but a copy of production, a sandbox whose kind is not known, which
 * may be one, and a Dev Hub, which holds the developer's own work.
 */
export function orgsToFill<T extends OrgFacts>(orgs: readonly T[]): T[] {
  return orgs.filter(
    (org) => canFill(org) && org.devHub !== true && !holdsProductionCopy(org) && !kindUnread(org),
  );
}

/**
 * The org "Fill it with demo data" fills: the selected org when it is one to
 * fill, otherwise the first of {@link orgsToFill}, else the one org connected,
 * whose kind may still be to read, else a Dev Hub. A sandbox whose kind is not
 * read is none to fill beside another org, selected or not. None when every
 * connected org is a production org or a copy of one, or none is connected: no
 * call to action offers to seed those.
 *
 * @param orgs - The orgs the panel knows.
 * @param selectedOrgId - The org selected in the panel, if any.
 */
export function orgToFill<T extends OrgFacts>(
  orgs: readonly T[],
  selectedOrgId: string | null | undefined,
): T | undefined {
  const alone = orgs.filter((org) => org.status === 'connected').length === 1;
  const fillable = orgs.filter(
    (org) => canFill(org) && !holdsProductionCopy(org) && (alone || !kindUnread(org)),
  );
  return (
    fillable.find((org) => org.id === selectedOrgId) ??
    orgsToFill(fillable)[0] ??
    fillable.find((org) => alone || org.devHub === true)
  );
}

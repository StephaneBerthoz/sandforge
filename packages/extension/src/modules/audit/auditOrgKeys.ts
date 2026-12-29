/**
 * The ids the runs of one org are filed under in this machine's audit trail,
 * and how an entry is matched to them: what Home, the launcher's Activity
 * line and Reports ask the trail for when they show one org's runs.
 *
 * Two kinds of id meet in the trail:
 * - a run of the panel is recorded under the registry's id of the org it
 *   wrote to (`SalesforceOrg.id`): the Organization Id the org had when it
 *   was registered, kept for good;
 * - a run of the command line, of an MCP tool or of a pipeline step is
 *   recorded under the Organization Id the command read as it ran
 *   (`Organization.Id`), whatever name of the org it was asked for by
 *   ({@link runOrgIdOf}).
 *
 * They are the same id until a sandbox is refreshed. A refresh makes a new
 * org, with a new Organization Id, behind the same registry entry (see
 * `SandboxRefreshDetector`): from then on the command line files its runs
 * under an id the registry never held, and the views that asked for the
 * registry id alone listed none of them.
 *
 * The keys of a registered org are, in this order:
 * 1. its registry id;
 * 2. the Organization Id the registry holds for it;
 * 3. every Organization Id the sandbox answered as, the last first, then
 *    those it had before each refresh.
 *
 * An Organization Id is matched on its first fifteen characters, the last
 * three of the eighteen only encoding the case of the others; any other id
 * is matched whole. An id that is not a registered org's has itself alone
 * for key: an org the command line wrote to and the panel never registered.
 */

import type { AuditFacets, SalesforceOrg } from '@sandforge/shared';

/** What the keys of an org are read from: the window's registry and refresh detector. */
export interface AuditOrgSources {
  /** The registered orgs, by registry id. */
  orgManager: {
    getOrg(id: string): Pick<SalesforceOrg, 'orgId'> | undefined;
  };
  /** Every org a registered sandbox was seen as; absent, none but what the registry holds. */
  sandboxRefreshes?: { organizationIdsOf(id: string): readonly string[] } | undefined;
}

/** An Organization Id, 15 or 18 characters. */
const ORGANIZATION_ID = /^00D[0-9A-Za-z]{12}(?:[0-9A-Za-z]{3})?$/;

/** Whether an id is an Organization Id, in either form: an alias, or a username, is not one. */
export function isOrganizationId(id: string): boolean {
  return ORGANIZATION_ID.test(id);
}

/**
 * The id a run on an org is filed under, in the audit trail and where it is
 * noted as it begins (`storageWritten.ts`): the Organization Id the org
 * answered with, when the run was asked for by another name of it. The
 * DataOps commands name an org by its alias, which their snapshots are kept
 * under: filed so, a restore was seen by no removal of a clone it wrote
 * beside, which deleted what a person made meanwhile. A name whose Organization
 * Id was not read stays as it is.
 *
 * @param orgId - What the run names its org by: an id, or an alias.
 */
export function runOrgIdOf(
  orgId: string,
  orgManager: { getOrg(id: string): Partial<Pick<SalesforceOrg, 'orgId'>> | undefined },
): string {
  if (isOrganizationId(orgId)) return orgId;
  const answered = orgManager.getOrg(orgId)?.orgId;
  return answered !== undefined && isOrganizationId(answered) ? answered : orgId;
}

/**
 * Whether two ids an entry or a view gives name the same org: equal, or two
 * forms of one Organization Id.
 */
export function sameAuditOrg(a: string, b: string): boolean {
  if (a === b) return true;
  return ORGANIZATION_ID.test(a) && ORGANIZATION_ID.test(b) && a.slice(0, 15) === b.slice(0, 15);
}

/**
 * The ids the runs of an org are filed under, as the module's doc lists them,
 * each once.
 *
 * @param orgId - The registry id of the org a view shows, or any id the trail holds.
 */
export function auditOrgKeysOf(orgId: string, sources: AuditOrgSources): string[] {
  const keys: string[] = [];
  const add = (id: string | undefined): void => {
    if (id === undefined || id === '') return;
    if (!keys.some((key) => sameAuditOrg(key, id))) keys.push(id);
  };
  add(orgId);
  add(sources.orgManager.getOrg(orgId)?.orgId);
  for (const id of sources.sandboxRefreshes?.organizationIdsOf(orgId) ?? []) add(id);
  return keys;
}

/** Whether an entry's org is one of `keys` ({@link auditOrgKeysOf}). */
export function isOfOrg(entryOrgId: string | undefined, keys: readonly string[]): boolean {
  return entryOrgId !== undefined && keys.some((key) => sameAuditOrg(key, entryOrgId));
}

/**
 * The orgs a trail's filter offers, each registered org once, under its
 * registry id: the alias of a refreshed sandbox was offered twice, once for
 * the panel's runs and once for those the command line filed under its new
 * Organization Id, each choice listing half of them. Kept in the order given,
 * each under the alias its newest entry named it with.
 *
 * @param orgs - The orgs of the trail, newest first (`AuditFacets.orgs`).
 * @param registered - The registry ids of the window's orgs.
 */
export function orgFacetsOf(
  orgs: AuditFacets['orgs'],
  registered: readonly string[],
  sources: AuditOrgSources,
): AuditFacets['orgs'] {
  const keysOf = registered.map((id) => ({ id, keys: auditOrgKeysOf(id, sources) }));
  const offered = new Map<string, AuditFacets['orgs'][number]>();
  for (const org of orgs) {
    const orgId = keysOf.find(({ keys }) => isOfOrg(org.orgId, keys))?.id ?? org.orgId;
    if (offered.has(orgId)) continue;
    offered.set(orgId, org.orgAlias !== undefined ? { orgId, orgAlias: org.orgAlias } : { orgId });
  }
  return [...offered.values()];
}

/**
 * The orgs a delta configuration's watermarks were recorded between, against
 * those that answer now.
 *
 * A watermark names its orgs as the run names them: a registered id in the
 * panel, the alias of the line on the command line. A sandbox refresh puts
 * another org behind the same name. The panel notices one and marks the
 * watermarks (`SyncConfigStore.forgetOrg`); on the command line nothing did,
 * and a delta run read what the source changed since the watermark, wrote
 * that into an org holding none of the rest, and ended in success. Each
 * watermark keeps the Organization Id of both orgs, compared at the next run.
 */

import type { SyncDeltaState, SyncWatermark } from './SyncDelta.js';

/** The Organization Ids of a run's two orgs, each absent when its org did not say. */
export interface OrganizationIds {
  source?: string;
  target?: string;
}

/** An Organization Id, in either length. */
export const ORGANIZATION_ID = /^00D[0-9A-Za-z]{12}(?:[0-9A-Za-z]{3})?$/;

/** Whether both are known and name two orgs, whichever length each is written in. */
const differ = (recorded: string | undefined, now: string | undefined): boolean =>
  recorded !== undefined && now !== undefined && recorded.slice(0, 15) !== now.slice(0, 15);

/**
 * `state` with the watermarks between these two orgs marked where another org
 * answers for one of them: its next run reads the object whole, and says why
 * (`planObjectRead`). A marked one takes the new org's id, so that it is told
 * once; one recorded without ids says nothing of its orgs and stays as it is.
 *
 * @param at - When it was noticed.
 * @returns The same `state` when no org was replaced.
 */
export function withReplacedOrgs(
  state: SyncDeltaState,
  between: Pick<SyncWatermark, 'sourceOrgId' | 'targetOrgId'>,
  now: OrganizationIds,
  at: string,
): { state: SyncDeltaState; targetReplaced: boolean } {
  let [marked, targetReplaced] = [false, false];
  const entries = state.entries.map((entry) => {
    if (entry.sourceOrgId !== between.sourceOrgId || entry.targetOrgId !== between.targetOrgId) {
      return entry;
    }
    const source = differ(entry.sourceOrganizationId, now.source);
    const target = differ(entry.targetOrganizationId, now.target);
    if (!source && !target) return entry;
    marked = true;
    targetReplaced ||= target;
    return {
      ...entry,
      ...(source ? { sourceRefreshedAt: at, sourceOrganizationId: now.source } : {}),
      ...(target ? { refreshedAt: at, targetOrganizationId: now.target } : {}),
    };
  });
  return { state: marked ? { ...state, entries } : state, targetReplaced };
}

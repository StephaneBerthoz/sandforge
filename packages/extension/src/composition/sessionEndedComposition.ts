import { orgDisplayName } from '@sandforge/shared';
import type { HandlerDeps } from '../bridge/handlers/HandlerTypes';
import { sendNotification } from '../bridge/handlers/HandlerTypes';
import type { OrgManager } from '../core/connection/OrgManager';

/** The code the panels word the notice by, and offer the org's Reconnect on. */
export const ORG_SESSION_ENDED = 'ORG_SESSION_ENDED';

/**
 * Offer, in the panels, the Reconnect of an org that refused its session in
 * the middle of an operation, whichever module met it. Compare alone offered
 * it: every other module leaves its error on its page, worded its own way.
 *
 * @param orgManager - The registered orgs, told of each refusal by the
 *   connection it came to (`ConnectionHelper.ts`).
 * @param deps - What a notification is posted with.
 * @returns What stops the offers.
 */
export function wireSessionEndedOffer(
  orgManager: OrgManager,
  deps: Pick<HandlerDeps, 'broker' | 'nextId' | 'log'>,
): { dispose(): void } {
  const stop = orgManager.onOrgChange(({ type, orgId, org }) => {
    if (type !== 'sessionEnded') return;
    const name = orgDisplayName(org, orgId);
    sendNotification(
      deps,
      'warning',
      'Session expired',
      `The session with ${name} has expired. Reconnect it to go on.`,
      { autoDismissMs: null, code: ORG_SESSION_ENDED, params: { orgId, org: name } },
    );
  });
  return { dispose: stop };
}

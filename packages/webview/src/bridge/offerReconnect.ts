import i18n from 'i18next';
import { useAppStore } from '../stores/useAppStore';
import { useNotificationStore } from '../stores/useNotificationStore';
import { useOrgStore } from '../stores/useOrgStore';
import { orgDisplayName, type SalesforceOrg } from '@sandforge/shared';
import { panelRefusalWords } from '../utils/runCheckpoint';

/**
 * The org of each sentence a page says of an ended session and of nothing
 * else, as the hook that sent the request words it.
 */
const endedSessions = new Map<string, string>();

/** The org whose session ended, when a page's error says that and nothing else. */
export function endedSessionOrg(message: string | null): string | undefined {
  return message === null ? undefined : endedSessions.get(message);
}

/**
 * Notify a page's failure, but for an ended session whose Reconnect is on the
 * screen: the same fact stood in two notices, and the page's stayed once the
 * org was reconnected.
 */
export function noticeFailure(title: string, message: string): void {
  const { notifications, addNotification } = useNotificationStore.getState();
  const org = endedSessionOrg(message);
  if (org !== undefined && notifications.some(({ reconnectOrgId }) => reconnectOrgId === org)) {
    return;
  }
  addNotification({ level: 'error', title, message });
}

/**
 * Offer Reconnect where a run met an expired session: a toast naming the org,
 * whose button opens Organizations on that org's Reconnect. Nothing for an
 * error of anything else.
 *
 * The host words an expired session that the CLI could not renew as
 * `ORG_AUTH_EXPIRED`, with the org's id. Every module showed it as an English
 * sentence that sent the user to "the Orgs page (SFDX import)", by names the
 * UI does not use, or to a terminal command, and the only Reconnect button was
 * on Organizations, behind the launcher. A run the session left part way says
 * under its own code what it had done, and `sessionEnded` beside it.
 *
 * Offered once for each org, however many requests its session fails: the
 * preview and the run of Compare each left theirs. It goes as the org is
 * reconnected ({@link withdrawReconnect}). Called from one place, whichever
 * page the error is of (`useReconnectOffers`).
 *
 * @param payload - The error's payload, as the host sent it.
 */
export function offerReconnect(payload: Record<string, unknown> | undefined): void {
  if (!i18n.isInitialized) return;
  if (payload?.code !== 'ORG_AUTH_EXPIRED' && payload?.sessionEnded !== true) return;
  const { orgId } = payload;
  if (typeof orgId !== 'string' || orgId === '') return;
  if (payload.code === 'ORG_AUTH_EXPIRED') {
    const words = panelRefusalWords(payload.code, payload, (key, options) => i18n.t(key, options));
    if (words !== undefined) endedSessions.set(words, orgId);
  }
  const { notifications, addNotification } = useNotificationStore.getState();
  if (notifications.some((notification) => notification.reconnectOrgId === orgId)) return;
  const org = useOrgStore.getState().orgs.find((candidate) => candidate.id === orgId);
  const name = org ? orgDisplayName(org) : orgId;
  addNotification({
    level: 'warning',
    reconnectOrgId: orgId,
    title: i18n.t('bridge.sessionExpired.title'),
    message: i18n.t('bridge.sessionExpired.message', { org: name }),
    actions: [
      {
        label: i18n.t('bridge.sessionExpired.reconnect'),
        command: 'org-reconnect',
        onAction: () => useAppStore.getState().navigate('orgs', { reconnectOrgId: orgId }),
      },
    ],
  });
}

/**
 * Take back the Reconnect offered of each org connected since, or no longer
 * registered: pressed, it opened Organizations on an org with nothing to renew.
 *
 * @param now - The orgs as they are.
 * @param before - The orgs as they were. An error can come before the panel is
 *   told the org's new status: only an org that comes back is one reconnected.
 */
export function withdrawReconnect(
  now: readonly SalesforceOrg[],
  before: readonly SalesforceOrg[],
): void {
  const { notifications, removeNotification } = useNotificationStore.getState();
  for (const { id, reconnectOrgId } of notifications) {
    if (reconnectOrgId === undefined) continue;
    const was = before.find((org) => org.id === reconnectOrgId);
    const is = now.find((org) => org.id === reconnectOrgId);
    const cameBack = is?.status === 'connected' && was?.status !== 'connected';
    if (was !== undefined && (is === undefined || cameBack)) removeNotification(id);
  }
}

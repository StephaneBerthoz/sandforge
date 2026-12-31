import { useEffect, useMemo, useRef } from 'react';
import type { BaseMessage } from '@sandforge/shared';
import { offerReconnect, withdrawReconnect } from '../bridge/offerReconnect';
import { isRequestFromHere } from '../bridge/sendBridgeMessage';
import { useOrgStore } from '../stores/useOrgStore';
import { endedSessionOrg } from '../utils/endedSessions';
import { useLatestRef } from './useLatestRef';

/** What a Real-Time session that did not start, or could not be reopened, is said by: no error. */
const SESSION_SAID: ReadonlySet<string> = new Set(['realtime:started', 'realtime:status:response']);

/**
 * Offers the Reconnect of an org whose session ended, for every page of the
 * panel, and takes it back once the org is reconnected.
 *
 * Read off the errors themselves, whatever their domain: offered by the hooks
 * that send a request, it was missing from each page that listens to its own
 * errors, a clone's among them. A copy of records says its failure as the end
 * of an operation alone, which is named by the request that started it. An
 * error is broadcast to every open panel: one that answers another panel's
 * request is offered there.
 */
export function useReconnectOffers(): void {
  useEffect(() => {
    const hear = (event: MessageEvent): void => {
      if (event.origin && !event.origin.startsWith('vscode-webview://')) return;
      const data = event.data as (BaseMessage & { payload?: unknown }) | undefined;
      const payload = data?.payload as Record<string, unknown> | undefined;
      const ended = data?.type === 'operation:failed';
      if (typeof data?.type !== 'string') return;
      if (!ended && !data.type.endsWith(':error') && !SESSION_SAID.has(data.type)) return;
      const request = ended ? payload?.operationId : data.correlationId;
      if (typeof request === 'string' && request !== '' && !isRequestFromHere(request)) return;
      offerReconnect(payload);
    };
    window.addEventListener('message', hear);
    const stopWatching = useOrgStore.subscribe(({ orgs }, before) => {
      if (orgs !== before.orgs) withdrawReconnect(orgs, before.orgs);
    });
    return () => {
      window.removeEventListener('message', hear);
      stopWatching();
    };
  }, []);
}

/**
 * Takes down a page's banner that says a session ended once its org is
 * connected again: it went on telling to reconnect an org that was.
 *
 * @param error - What the banner says, or null.
 * @param clear - Takes it down, or reads again what the session refused.
 */
export function useClearsOnReconnect(error: string | null, clear: () => void): void {
  // As the error was heard: the sentence is the same for another org after it.
  const org = useMemo(() => endedSessionOrg(error), [error]);
  const connected = useOrgStore((s) => s.orgs.find(({ id }) => id === org)?.status === 'connected');
  // An error can come before the panel is told the org's new status: only an
  // org that comes back is one reconnected.
  const goneAs = useRef<string | null>(null);
  const cleared = useLatestRef(clear);
  useEffect(() => {
    if (org === undefined) goneAs.current = null;
    else if (!connected) goneAs.current = error;
    else if (goneAs.current === error) {
      goneAs.current = null;
      cleared.current();
    }
  }, [org, connected, error, cleared]);
}

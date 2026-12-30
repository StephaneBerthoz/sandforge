import { useEffect } from 'react';
import type { BaseMessage } from '@sandforge/shared';
import { offerReconnect, withdrawReconnect } from '../bridge/offerReconnect';
import { isRequestFromHere } from '../bridge/sendBridgeMessage';
import { useOrgStore } from '../stores/useOrgStore';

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

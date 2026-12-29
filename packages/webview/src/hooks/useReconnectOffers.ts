import { useEffect } from 'react';
import type { BaseMessage } from '@sandforge/shared';
import { offerReconnect, withdrawReconnect } from '../bridge/offerReconnect';
import { isRequestFromHere } from '../bridge/sendBridgeMessage';
import { useOrgStore } from '../stores/useOrgStore';

/**
 * Offers the Reconnect of an org whose session ended, for every page of the
 * panel, and takes it back once the org is reconnected.
 *
 * Read off the errors themselves, whatever their domain: offered by the hooks
 * that send a request, it was missing from each page that listens to its own
 * errors, a clone's among them. An error is broadcast to every open panel: one
 * that answers another panel's request is offered there.
 */
export function useReconnectOffers(): void {
  useEffect(() => {
    const hear = (event: MessageEvent): void => {
      if (event.origin && !event.origin.startsWith('vscode-webview://')) return;
      const data = event.data as (BaseMessage & { payload?: unknown }) | undefined;
      if (typeof data?.type !== 'string' || !data.type.endsWith(':error')) return;
      if (data.correlationId && !isRequestFromHere(data.correlationId)) return;
      offerReconnect(data.payload as Record<string, unknown> | undefined);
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

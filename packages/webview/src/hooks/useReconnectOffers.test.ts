import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import '../i18n';
import type { SalesforceOrg } from '@sandforge/shared';
import { sendBridgeMessage } from '../bridge/sendBridgeMessage';
import { useNotificationStore } from '../stores/useNotificationStore';
import { useOrgStore } from '../stores/useOrgStore';
import { useClearsOnReconnect, useReconnectOffers } from './useReconnectOffers';
import { offerReconnect } from '../bridge/offerReconnect';
import { handlerErrorWords } from './useMessageResponse';

vi.mock('./useVSCodeApi', () => {
  const api = { postMessage: vi.fn(), getState: () => undefined, setState: () => undefined };
  return { useVSCodeApi: () => api, getVscodeApi: () => api };
});

const org = (id: string, status: string) =>
  ({ id, alias: id, username: `${id}@example.com`, status }) as SalesforceOrg;

const ended = { code: 'ORG_AUTH_EXPIRED', orgId: 'uat', sessionEnded: true };

function posted(type: string, correlationId: string | undefined, payload: unknown): void {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { id: 'm', type, timestamp: 1, correlationId, payload },
      }),
    );
  });
}

const offered = () =>
  useNotificationStore.getState().notifications.map((toast) => toast.reconnectOrgId);

describe('useReconnectOffers', () => {
  beforeEach(() => {
    useNotificationStore.setState({ notifications: [] });
    useOrgStore.setState({ orgs: [org('uat', 'connected'), org('dev', 'connected')] });
  });

  it.each([
    'forge:execute:error',
    'autopilot:error',
    'seed:clone:error',
    'realtime:error',
    'frozen:load:error',
    'compare:error',
  ])('offers Reconnect on the org a request of this panel failed on: %s', (type) => {
    renderHook(() => useReconnectOffers());

    posted(type, sendBridgeMessage('some:request'), ended);

    expect(offered()).toEqual(['uat']);
  });

  it('offers it for a copy of records, whose failure is the end of its operation alone', () => {
    renderHook(() => useReconnectOffers());

    posted('operation:failed', undefined, { ...ended, operationId: 'asked-by-another-panel' });
    expect(offered()).toEqual([]);
    posted('operation:failed', undefined, {
      ...ended,
      code: 'CLONE_FAILED',
      operationId: sendBridgeMessage('seed:clone:execute'),
    });
    expect(offered()).toEqual(['uat']);
  });

  it('offers it for a Real-Time session that did not start, or could not be reopened', () => {
    renderHook(() => useReconnectOffers());

    posted('realtime:started', 'asked-by-another-panel', { ...ended, success: false });
    expect(offered()).toEqual([]);
    posted('realtime:started', sendBridgeMessage('realtime:start'), { ...ended, success: false });
    expect(offered()).toEqual(['uat']);

    act(() => useNotificationStore.setState({ notifications: [] }));
    posted('realtime:status:response', undefined, { ...ended, status: 'error' });
    expect(offered()).toEqual(['uat']);
  });

  it('offers nothing for the request of another panel, nor for an answer that is no error', () => {
    renderHook(() => useReconnectOffers());

    posted('compare:error', 'asked-by-another-panel', ended);
    posted('compare:run:response', sendBridgeMessage('compare:run'), ended);

    expect(offered()).toEqual([]);
  });

  it('takes the offer back as the org is reconnected, and stops with the panel', () => {
    const { unmount } = renderHook(() => useReconnectOffers());
    posted('compare:error', sendBridgeMessage('compare:run'), ended);
    act(() => useOrgStore.getState().setOrgs([org('uat', 'expired'), org('dev', 'connected')]));
    expect(offered()).toEqual(['uat']);

    act(() => useOrgStore.getState().setOrgs([org('uat', 'connected'), org('dev', 'connected')]));
    expect(offered()).toEqual([]);

    unmount();
    posted('compare:error', sendBridgeMessage('compare:run'), ended);
    expect(offered()).toEqual([]);
  });
});

describe('useClearsOnReconnect', () => {
  const said = handlerErrorWords('compare:execute', 'compare:error', ended).words;
  const orgs = (uat: string) =>
    act(() => useOrgStore.setState({ orgs: [org('uat', uat), org('dev', 'expired')] }));

  /** A page whose banner says `error`, and what takes it down. */
  function banner(error: string | null) {
    const clear = vi.fn();
    const page = renderHook(({ shown }) => useClearsOnReconnect(shown, clear), {
      initialProps: { shown: error },
    });
    return { clear, page };
  }

  beforeEach(() => {
    useNotificationStore.setState({ notifications: [] });
    orgs('connected');
    offerReconnect(ended);
  });

  it('takes the banner down once the org is connected again, and once', () => {
    const { clear } = banner(said);
    // Heard before the panel was told the org's new status: nothing came back yet.
    expect(clear).not.toHaveBeenCalled();

    orgs('expired');
    expect(clear).not.toHaveBeenCalled();
    orgs('connected');
    orgs('connected');

    expect(clear).toHaveBeenCalledTimes(1);
  });

  it('keeps the org the banner was of when the session of another ends after it', () => {
    const { clear } = banner(said);
    orgs('expired');
    offerReconnect({ ...ended, orgId: 'dev' });

    orgs('connected');

    expect(clear).toHaveBeenCalledTimes(1);
  });

  it('leaves a banner that says anything else', () => {
    const { clear, page } = banner('The comparison ran out of time.');
    orgs('expired');
    orgs('connected');
    page.rerender({ shown: null });
    orgs('expired');
    orgs('connected');

    expect(clear).not.toHaveBeenCalled();
  });
});

import { describe, it, expect, beforeEach } from 'vitest';
import { act } from '@testing-library/react';
import '../i18n';
import { offerReconnect, withdrawReconnect } from './offerReconnect';
import { useNotificationStore } from '../stores/useNotificationStore';
import { useAppStore } from '../stores/useAppStore';
import { useOrgStore } from '../stores/useOrgStore';
import type { SalesforceOrg } from '@sandforge/shared';

beforeEach(() => {
  useNotificationStore.setState({ notifications: [] });
  useAppStore.setState({ currentRoute: 'sync', navigationIntent: null });
  useOrgStore.setState({ orgs: [], selectedOrgId: null });
});

/** The orgs the notifications there offer to reconnect, the last one first. */
const offered = () =>
  useNotificationStore.getState().notifications.map(({ reconnectOrgId }) => reconnectOrgId);

describe('offerReconnect', () => {
  it('names the org whose session expired, and reconnects it from Organizations', () => {
    useOrgStore.setState({
      orgs: [{ id: 'org-1', alias: 'uat', username: 'admin@example.com' }] as never,
    });

    offerReconnect({ code: 'ORG_AUTH_EXPIRED', orgId: 'org-1' });

    const [toast] = useNotificationStore.getState().notifications;
    expect(toast.level).toBe('warning');
    expect(toast.message).toBe('The session with uat has expired. Reconnect it to go on.');
    expect(toast.actions?.[0].label).toBe('Reconnect');
    act(() => toast.actions?.[0].onAction?.());
    expect(useAppStore.getState().navigationIntent).toEqual({
      route: 'orgs',
      reconnectOrgId: 'org-1',
    });
  });

  it('offers it beside an error that keeps its own words, said to be of an ended session', () => {
    offerReconnect({ code: 'UNKNOWN', orgId: 'org-1', sessionEnded: true });

    expect(useNotificationStore.getState().notifications).toHaveLength(1);
  });

  it('offers nothing when the error names no org, or is of another failure', () => {
    offerReconnect({ code: 'ORG_AUTH_EXPIRED' });
    offerReconnect({ sessionEnded: true });
    offerReconnect({ code: 'SCRATCH_ORG_EXPIRED', orgId: 'org-1' });
    offerReconnect(undefined);

    expect(useNotificationStore.getState().notifications).toHaveLength(0);
  });

  it('leaves one notification for each org, however many requests its session fails', () => {
    offerReconnect({ code: 'ORG_AUTH_EXPIRED', orgId: 'org-1' });
    offerReconnect({ code: 'UNKNOWN', orgId: 'org-1', sessionEnded: true });
    offerReconnect({ code: 'ORG_AUTH_EXPIRED', orgId: 'org-2' });

    expect(offered()).toEqual(['org-2', 'org-1']);
  });

  it('offers it again once the one before was dismissed', () => {
    offerReconnect({ code: 'ORG_AUTH_EXPIRED', orgId: 'org-1' });
    const [{ id }] = useNotificationStore.getState().notifications;
    useNotificationStore.getState().removeNotification(id);
    offerReconnect({ code: 'ORG_AUTH_EXPIRED', orgId: 'org-1' });

    expect(offered()).toEqual(['org-1']);
  });
});

describe('withdrawReconnect', () => {
  const org = (id: string, status: string) => ({ id, status }) as SalesforceOrg;

  beforeEach(() => {
    offerReconnect({ code: 'ORG_AUTH_EXPIRED', orgId: 'org-1' });
    offerReconnect({ code: 'ORG_AUTH_EXPIRED', orgId: 'org-2' });
    useNotificationStore
      .getState()
      .addNotification({ level: 'info', title: 'Import', message: '' });
  });

  it('takes back the offer of the org reconnected, and no other notification', () => {
    withdrawReconnect(
      [org('org-1', 'connected'), org('org-2', 'expired')],
      [org('org-1', 'expired'), org('org-2', 'expired')],
    );

    expect(offered()).toEqual([undefined, 'org-2']);
  });

  it('keeps the offer of an org the panel has not yet been told is expired', () => {
    const asBefore = [org('org-1', 'connected'), org('org-2', 'connected')];
    withdrawReconnect(asBefore, asBefore);

    expect(offered()).toEqual([undefined, 'org-2', 'org-1']);
  });

  it('takes back the offer of an org disconnected since', () => {
    withdrawReconnect(
      [org('org-2', 'expired')],
      [org('org-1', 'expired'), org('org-2', 'expired')],
    );

    expect(offered()).toEqual([undefined, 'org-2']);
  });
});

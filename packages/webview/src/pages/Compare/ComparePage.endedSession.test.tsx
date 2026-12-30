import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { OrgSafetyTier } from '@sandforge/shared';
import type { BaseMessage, SalesforceOrg } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { useNotificationStore } from '../../stores/useNotificationStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { ComparePage } from './ComparePage';

/*
 * The page with its real bridge hooks, in French: what the extension sends of
 * a comparison whose org ended the session while it was read.
 */
const mockPostMessage = vi.fn();
const api = { postMessage: mockPostMessage, getState: () => undefined, setState: () => undefined };

vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => api,
  getVscodeApi: () => api,
}));

function org(id: string, alias: string): SalesforceOrg {
  return {
    id,
    alias,
    username: `${alias.toLowerCase()}@example.com`,
    instanceUrl: `https://${alias.toLowerCase()}.example.com`,
    orgId: id,
    orgType: 'Sandbox',
    authMethod: 'sfdx_import',
    safetyTier: OrgSafetyTier.LOW,
    appearance: { color: '#4a9eff', icon: 'cloud', position: 0 },
    metadata: { apiVersion: '62.0', edition: 'Enterprise Edition' },
    status: 'connected',
    lastConnected: '2026-01-01T00:00:00Z',
    tags: [],
  };
}

/** Compares the two orgs, and answers with the error of `payload`. */
function comparedTo(payload: Record<string, unknown>): string {
  render(<ComparePage />);
  fireEvent.change(screen.getByLabelText(i18n.t('compareParts.source')), {
    target: { value: 'org-src' },
  });
  fireEvent.change(screen.getByLabelText(i18n.t('compareParts.target')), {
    target: { value: 'org-tgt' },
  });
  fireEvent.click(screen.getByTestId('cat-ApexTrigger'));
  fireEvent.click(screen.getByTestId('run-compare-btn'));
  const sent = mockPostMessage.mock.calls
    .map(([envelope]) => (envelope as { payload: BaseMessage }).payload)
    .find((message) => message.type === 'compare:execute');
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          id: 'reply-1',
          type: 'compare:error',
          timestamp: Date.now(),
          correlationId: sent?.id,
          payload: { orgId: 'org-tgt', sessionEnded: true, connection: { org: 'TGT' }, ...payload },
        },
      }),
    );
  });
  return screen.getByTestId('compare-error').textContent ?? '';
}

const SAID =
  'La session avec TGT a expiré. Reconnectez-la depuis la page Organisations (Reconnecter, sur sa carte).';

describe('ComparePage — a session that ends while the orgs are read', () => {
  beforeAll(async () => {
    i18n.addResourceBundle('fr', 'translation', fr);
    await i18n.changeLanguage('fr');
  });
  afterAll(async () => {
    await i18n.changeLanguage('en');
  });
  beforeEach(() => {
    mockPostMessage.mockClear();
    useNotificationStore.setState({ notifications: [] });
    useOrgStore.setState({
      orgs: [org('org-src', 'SRC'), org('org-tgt', 'TGT')],
      selectedOrgId: null,
    });
  });

  it('says it once in the language of the page, with the button its card has', () => {
    const said = comparedTo({
      code: 'ORG_AUTH_EXPIRED',
      message:
        'ORG_AUTH_EXPIRED: The session with "TGT" expired while it was used. Reconnect it on the ' +
        'Organizations page (Try Reconnect on its card).',
    });

    expect(said).toContain(SAID);
    expect(said).not.toMatch(/Try Reconnect|expired/);
    expect(fr.common.tryReconnect).toBe('Reconnecter');
    expect(useNotificationStore.getState().notifications.map(({ message }) => message)).toEqual([
      SAID,
    ]);
  });

  it('says it after what the comparison was doing, when the error says that too', () => {
    const said = comparedTo({
      code: 'UNKNOWN',
      message:
        'ApexTrigger could not be listed: Session expired or invalid. The session with "TGT" ' +
        'expired while it was used. Reconnect it on the Organizations page (Try Reconnect on its card).',
      said: 'ApexTrigger could not be listed: Session expired or invalid.',
    });

    expect(said).toContain(`ApexTrigger could not be listed: Session expired or invalid. ${SAID}`);
    expect(said).not.toContain('Try Reconnect');
  });
});

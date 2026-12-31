import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { AlertInstance } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { AlertsPanel } from './AlertsPanel';

/* ------------------------------------------------------------------ */
/* Mock bridge hooks                                                   */
/* ------------------------------------------------------------------ */
const mockAlertsRefetch = vi.fn();
const mockAcknowledgeMutate = vi.fn();
const mockAcknowledgeReset = vi.fn();
const mockDismissMutate = vi.fn();
const mockDismissReset = vi.fn();

/** The extension's answer to each mutation, as the panel sees it. */
const mutationReplies: {
  acknowledge: { success: boolean } | null;
  dismiss: { success: boolean } | null;
} = { acknowledge: null, dismiss: null };

/** Why a mutation came to nothing: none unless set. */
const mutationErrors = { acknowledge: null as string | null, dismiss: null as string | null };

vi.mock('../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: () => ({
    data: null,
    loading: false,
    error: null,
    refetch: mockAlertsRefetch,
  }),
}));

vi.mock('../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: (type: string) => {
    if (type === 'monitor:alert:acknowledge') {
      return {
        mutate: mockAcknowledgeMutate,
        data: mutationReplies.acknowledge,
        loading: false,
        error: mutationErrors.acknowledge,
        reset: mockAcknowledgeReset,
      };
    }
    if (type === 'monitor:alert:dismiss') {
      return {
        mutate: mockDismissMutate,
        data: mutationReplies.dismiss,
        loading: false,
        error: mutationErrors.dismiss,
        reset: mockDismissReset,
      };
    }
    return { mutate: vi.fn(), data: null, loading: false, error: null, reset: vi.fn() };
  },
}));

const mockAlerts: AlertInstance[] = [
  {
    id: 'a1',
    definitionId: 'd1',
    severity: 'critical',
    status: 'active',
    message: 'API usage above 90%',
    currentValue: 92,
    threshold: 90,
    orgId: 'org-1',
    triggeredAt: '2024-01-01T12:00:00Z',
  },
  {
    id: 'a2',
    definitionId: 'd2',
    severity: 'warning',
    status: 'acknowledged',
    message: 'Storage usage above 70%',
    currentValue: 75,
    threshold: 70,
    orgId: 'org-1',
    triggeredAt: '2024-01-01T11:00:00Z',
    acknowledgedAt: '2024-01-01T11:05:00Z',
  },
  {
    id: 'a3',
    definitionId: 'd3',
    severity: 'info',
    status: 'resolved',
    message: 'Resolved alert',
    currentValue: 10,
    threshold: 50,
    orgId: 'org-1',
    triggeredAt: '2024-01-01T10:00:00Z',
    resolvedAt: '2024-01-01T10:30:00Z',
  },
];

describe('AlertsPanel', () => {
  it('should render the alerts title', () => {
    render(<AlertsPanel alerts={mockAlerts} />);
    expect(screen.getByText('Alerts')).toBeDefined();
  });

  it('should show active alert count (active + acknowledged)', () => {
    render(<AlertsPanel alerts={mockAlerts} />);
    expect(screen.getByText('2 active')).toBeDefined();
  });

  it('should render active and acknowledged alerts', () => {
    render(<AlertsPanel alerts={mockAlerts} />);
    expect(screen.getByTestId('alert-a1')).toBeDefined();
    expect(screen.getByTestId('alert-a2')).toBeDefined();
  });

  it('lists an alert whose stored time is not a date, and says it is unknown', () => {
    // Formatting it threw "Invalid time value", and no alert showed.
    render(<AlertsPanel alerts={[{ ...mockAlerts[0], triggeredAt: 'not a date' }]} />);
    expect(screen.getByTestId('alert-a1').textContent).toContain('unknown');
  });

  it('should not render resolved alerts', () => {
    render(<AlertsPanel alerts={mockAlerts} />);
    expect(screen.queryByTestId('alert-a3')).toBeNull();
  });

  it('should display alert message', () => {
    render(<AlertsPanel alerts={mockAlerts} />);
    expect(screen.getByText('API usage above 90%')).toBeDefined();
  });

  it('should display current value and threshold', () => {
    render(<AlertsPanel alerts={mockAlerts} />);
    expect(screen.getByText(/Value: 92%.*threshold: 90%/)).toBeDefined();
  });

  it('says which limit an alert is about, in the language of the page', async () => {
    // It showed "API Requests Critical: DailyApiRequests is 92 (threshold:
    // 90)", the extension's own words.
    const limit = { ...mockAlerts[0], definitionId: 'alert-api-critical', message: 'Host words' };
    const { unmount } = render(<AlertsPanel alerts={[limit]} />);
    expect(screen.getByText('Daily API requests: 92% of the limit')).toBeDefined();
    unmount();

    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      render(<AlertsPanel alerts={[limit]} />);
      const said = screen.getByTestId('alert-a1').textContent ?? '';
      expect(said).toContain('Requêtes API quotidiennes : 92 % de la limite');
      expect(said).not.toContain('Host words');
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('should show severity badges', () => {
    render(<AlertsPanel alerts={mockAlerts} />);
    expect(screen.getByText('Critical')).toBeDefined();
    expect(screen.getByText('Warning')).toBeDefined();
  });

  it('says the severity and the value of each alert in French in a French panel', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      render(<AlertsPanel alerts={mockAlerts} />);
      // The space before a colon or a percent sign does not break there.
      const said = (id: string): string =>
        (screen.getByTestId(id).textContent ?? '').replace(/\s/gu, ' ');
      const first = said('alert-a1');
      expect(first).toContain('Critique');
      expect(first).toContain('Valeur : 92 % (seuil : 90 %)');
      const second = said('alert-a2');
      expect(second).toContain('Avertissement');
      expect(second).toContain('Valeur : 75 % (seuil : 70 %)');
      // Of no limit SandForge watches: its own words stand.
      expect(second).toContain('Storage usage above 70%');
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('should call onAcknowledge prop for active alerts when provided', () => {
    const handler = vi.fn();
    render(<AlertsPanel alerts={mockAlerts} onAcknowledge={handler} />);
    fireEvent.click(screen.getByText('Acknowledge'));
    expect(handler).toHaveBeenCalledWith('a1');
  });

  it('should call bridge mutation for acknowledge when no prop provided', () => {
    render(<AlertsPanel alerts={mockAlerts} />);
    fireEvent.click(screen.getByText('Acknowledge'));
    expect(mockAcknowledgeMutate).toHaveBeenCalledWith({ alertId: 'a1' });
  });

  it('should call onDismiss prop when dismiss is clicked and prop provided', () => {
    const handler = vi.fn();
    render(<AlertsPanel alerts={mockAlerts} onDismiss={handler} />);
    const dismissBtns = screen.getAllByText('Dismiss');
    fireEvent.click(dismissBtns[0]);
    expect(handler).toHaveBeenCalledWith('a1');
  });

  it('should call bridge mutation for dismiss when no prop provided', () => {
    render(<AlertsPanel alerts={mockAlerts} />);
    const dismissBtns = screen.getAllByText('Dismiss');
    fireEvent.click(dismissBtns[0]);
    expect(mockDismissMutate).toHaveBeenCalledWith({ alertId: 'a1' });
  });

  it('should show no alerts message when empty', () => {
    render(<AlertsPanel alerts={[]} />);
    expect(screen.getByText('No active alerts')).toBeDefined();
  });

  it.each(['acknowledge', 'dismiss'] as const)(
    'says why the %s came to nothing, over the alerts left as they were',
    (action) => {
      mutationErrors[action] = 'The alert is no longer there.';
      render(<AlertsPanel alerts={mockAlerts} />);
      mutationErrors[action] = null;
      expect(screen.getByTestId('alerts-action-error').textContent).toContain(
        'The alert is no longer there.',
      );
      expect(screen.getByText('API usage above 90%')).toBeDefined();
    },
  );

  describe('after an acknowledge or dismiss succeeds', () => {
    // Given its alerts, the panel's own query is skipped: refetching it would
    // reach nobody, and the history panel fed by the same owner would keep the
    // old status. The owner is the one asked to read the alerts again.
    beforeEach(() => {
      mockAlertsRefetch.mockClear();
      mutationReplies.acknowledge = null;
      mutationReplies.dismiss = null;
    });

    it.each(['acknowledge', 'dismiss'] as const)(
      'asks the owner of the alerts to read them again after a %s',
      (action) => {
        const onAlertsChanged = vi.fn();
        const { rerender } = render(
          <AlertsPanel alerts={mockAlerts} onAlertsChanged={onAlertsChanged} />,
        );
        expect(onAlertsChanged).not.toHaveBeenCalled();

        mutationReplies[action] = { success: true };
        rerender(<AlertsPanel alerts={[...mockAlerts]} onAlertsChanged={onAlertsChanged} />);

        expect(onAlertsChanged).toHaveBeenCalledTimes(1);
        expect(mockAlertsRefetch).not.toHaveBeenCalled();
      },
    );

    it('refetches its own query when nobody else owns the alerts', () => {
      const { rerender } = render(<AlertsPanel />);
      mutationReplies.acknowledge = { success: true };
      rerender(<AlertsPanel className="changed" />);
      expect(mockAlertsRefetch).toHaveBeenCalledTimes(1);
    });
  });
});

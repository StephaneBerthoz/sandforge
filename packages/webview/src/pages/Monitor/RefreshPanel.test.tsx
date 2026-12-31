import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import '../../i18n';
import { useOrgStore } from '../../stores/useOrgStore';
import { useAppStore } from '../../stores/useAppStore';
import { RefreshPanel } from './RefreshPanel';
import type { SandboxRefreshData } from './RefreshPanel';

let mockData: Record<string, unknown> | null = null;
let mockLoading = false;

/** The panel as the page renders it, with the answer it read for the org shown. */
function Panel() {
  return <RefreshPanel data={mockData as SandboxRefreshData | null} loading={mockLoading} />;
}

describe('RefreshPanel', () => {
  beforeEach(() => {
    mockData = null;
    mockLoading = false;
    useOrgStore.setState({ selectedOrgId: 'org-1', orgs: [] });
  });

  it('renders loading skeleton when loading', () => {
    mockLoading = true;
    render(<Panel />);
    expect(screen.getByTestId('refresh-panel-loading')).toBeDefined();
  });

  it('renders empty state when no refreshes', () => {
    mockData = { success: true, supported: true, refreshes: [], inProgress: false };
    render(<Panel />);
    expect(screen.getByTestId('refresh-panel-empty')).toBeDefined();
    expect(screen.getByText('Sandbox Refreshes')).toBeDefined();
  });

  it('says the org cannot be asked instead of showing the empty state', () => {
    // A sandbox org has no SandboxProcess to query: the same empty list used
    // to read as "this org has had no refresh".
    mockData = { success: true, supported: false, refreshes: [], inProgress: false };
    render(<Panel />);
    expect(screen.queryByTestId('refresh-panel-empty')).toBeNull();
    expect(screen.getByTestId('refresh-panel-unsupported').textContent).toMatch(
      /manages sandboxes/i,
    );
  });

  it('names the org that keeps the refresh history, and opens Organizations to connect it', () => {
    // On a sandbox, the panel said there was nothing to read, and stopped there.
    const navigate = vi.fn();
    useAppStore.setState({ navigate });
    mockData = { success: true, supported: false, refreshes: [], inProgress: false };
    render(<Panel />);

    expect(screen.getByTestId('refresh-panel-unsupported').textContent).toContain(
      'Only the production org that manages sandboxes keeps their refresh history: connect it ' +
        'in Organizations (reading it is enough), then pick it here.',
    );
    fireEvent.click(screen.getByTestId('refresh-panel-open-orgs'));
    expect(navigate).toHaveBeenCalledWith('orgs');
  });

  it('renders refresh rows with status badges', () => {
    mockData = {
      success: true,
      refreshes: [
        {
          orgId: 'org-1',
          sandboxName: 'DevSandbox',
          refreshDate: '2026-03-20T10:00:00Z',
          status: 'Processing',
        },
        {
          orgId: 'org-2',
          sandboxName: 'QASandbox',
          refreshDate: '2026-03-19T08:00:00Z',
          status: 'Completed',
          sourceOrg: 'Production',
        },
      ],
      inProgress: false,
    };
    render(<Panel />);

    expect(screen.getByTestId('refresh-panel')).toBeDefined();
    expect(screen.getByTestId('refresh-row-DevSandbox')).toBeDefined();
    expect(screen.getByTestId('refresh-row-QASandbox')).toBeDefined();
    expect(screen.getByText('Processing')).toBeDefined();
    expect(screen.getByText('Completed')).toBeDefined();
  });

  it('lists a refresh whose date is not a date, and says it is unknown', () => {
    // Formatting it threw "Invalid time value", and no refresh showed.
    mockData = {
      success: true,
      refreshes: [
        {
          orgId: 'org-1',
          sandboxName: 'DevSandbox',
          refreshDate: 'not a date',
          status: 'Completed',
        },
      ],
      inProgress: false,
    };
    render(<Panel />);
    expect(screen.getByTestId('refresh-row-DevSandbox').textContent).toContain('unknown');
  });

  it('styles every status of a copy still under way as one, and a stopped copy as failed', () => {
    // The rows knew Pending and Processing only: a copy being sampled or
    // activated, or waiting for an admin, looked like a finished one. Their
    // red went to `Failed`, a status Salesforce does not have.
    const statuses = [
      'Sampling',
      'Pending',
      'Processing',
      'Suspended',
      'Pending Activation',
      'Activating',
      'Stopped',
      'Completed',
      'Discarding',
      'Locked',
    ];
    mockData = {
      success: true,
      supported: true,
      refreshes: statuses.map((status, i) => ({
        orgId: 'org-1',
        sandboxName: `sandbox${i}`,
        refreshDate: '2026-03-20T10:00:00Z',
        status,
      })),
      inProgress: true,
    };
    render(<Panel />);

    const styleOf = (status: string): string => {
      const said = status === 'Pending Activation' ? 'Pending activation' : status;
      const className = screen.getByText(said, { selector: 'span' }).className;
      const variant = /\bbg-status-(success|warning|error)\b/.exec(className);
      return variant ? variant[1] : 'default';
    };
    expect(Object.fromEntries(statuses.map((status) => [status, styleOf(status)]))).toEqual({
      Sampling: 'warning',
      Pending: 'warning',
      Processing: 'warning',
      Suspended: 'warning',
      'Pending Activation': 'warning',
      Activating: 'warning',
      Stopped: 'error',
      Completed: 'success',
      Discarding: 'default',
      Locked: 'default',
    });
  });

  describe('refreshes SandForge noticed on the org itself', () => {
    /** A refresh as the host sends it: the org answered with another org id. */
    const noticed = {
      detectedAt: '2026-09-22T09:00:00.000Z',
      evidence: 'connection',
      previousOrganizationId: '00DXX00000AbCdE',
      organizationId: '00Dxx00000FgHiJ',
      previousInstanceName: 'EU42S',
      instanceName: 'EU44S',
    };

    it('shows on a sandbox the refresh it revealed, under the note that it keeps no history', () => {
      // A sandbox cannot list its refreshes: this is the only one it can show.
      mockData = {
        success: true,
        supported: false,
        refreshes: [],
        inProgress: false,
        detected: [noticed],
      };
      render(<Panel />);

      expect(screen.getByTestId('refresh-panel-unsupported')).toBeDefined();
      const row = screen.getByTestId('refresh-detected-row').textContent ?? '';
      expect(row).toContain('Noticed when SandForge connected to it');
      expect(row).toContain('Was org 00DXX00000AbCdE, now org 00Dxx00000FgHiJ');
      expect(row).toContain('Moved from instance EU42S to EU44S');
    });

    it('shows a refresh noticed at a time that is not a date, and says it is unknown', () => {
      mockData = {
        success: true,
        supported: false,
        refreshes: [],
        inProgress: false,
        detected: [{ ...noticed, detectedAt: 'not a date' }],
      };
      render(<Panel />);
      expect(screen.getByTestId('refresh-detected-row').textContent).toContain('unknown');
    });

    it('names the production org whose history reported the refresh', () => {
      useOrgStore.setState({
        selectedOrgId: 'org-1',
        orgs: [{ id: '00Dxx00000KlMnO4C3', alias: 'PROD' } as never],
      });
      mockData = {
        success: true,
        supported: false,
        refreshes: [],
        inProgress: false,
        detected: [
          {
            detectedAt: '2026-09-22T09:00:00.000Z',
            evidence: 'production',
            reportedBy: '00Dxx00000KlMnO4C3',
          },
        ],
      };
      render(<Panel />);

      const row = screen.getByTestId('refresh-detected-row').textContent ?? '';
      expect(row).toContain('Reported by the refresh history of PROD');
      // The new org id is not known until the sandbox answers.
      expect(row).not.toContain('Was org');
    });

    it('shows them under an empty history as well', () => {
      mockData = {
        success: true,
        supported: true,
        refreshes: [],
        inProgress: false,
        detected: [noticed],
      };
      render(<Panel />);

      expect(screen.getByTestId('refresh-panel-empty')).toBeDefined();
      expect(screen.getByTestId('refresh-detected')).toBeDefined();
    });

    it('offers on the newest refresh noticed the ways on, and on no older one', () => {
      // The row said the data was gone, and offered nothing after it.
      const navigate = vi.fn();
      useAppStore.setState({ navigate });
      mockData = {
        success: true,
        supported: false,
        refreshes: [],
        inProgress: false,
        detected: [noticed, { ...noticed, detectedAt: '2026-08-01T09:00:00.000Z' }],
      };
      render(<Panel />);

      const [newest, older] = screen.getAllByTestId('refresh-detected-row');
      expect(within(newest).getByTestId('refresh-detected-bring-back').textContent).toBe(
        'Bring back into service…',
      );
      expect(within(older).queryByTestId('refresh-detected-bring-back')).toBeNull();
      expect(within(older).queryByTestId('refresh-detected-automate')).toBeNull();

      fireEvent.click(within(newest).getByTestId('refresh-detected-bring-back'));
      expect(navigate).toHaveBeenLastCalledWith('recovery');
      fireEvent.click(within(newest).getByTestId('refresh-detected-automate'));
      expect(navigate).toHaveBeenLastCalledWith('automation', {
        automationTemplateId: 'tpl-sandbox-refresh',
      });
    });

    it('adds nothing when no refresh was noticed', () => {
      mockData = {
        success: true,
        supported: false,
        refreshes: [],
        inProgress: false,
        detected: [],
      };
      render(<Panel />);

      expect(screen.queryByTestId('refresh-detected')).toBeNull();
    });
  });

  it('shows in-progress indicator when refresh is active', () => {
    mockData = {
      success: true,
      refreshes: [
        {
          orgId: 'org-1',
          sandboxName: 'DevSandbox',
          refreshDate: '2026-03-20T10:00:00Z',
          status: 'Processing',
        },
      ],
      inProgress: true,
    };
    render(<Panel />);

    expect(screen.getByTestId('refresh-in-progress')).toBeDefined();
    expect(screen.getByText('Refresh in progress')).toBeDefined();
  });

  const refresh = {
    orgId: 'org-1',
    sandboxName: 'DevSandbox',
    refreshDate: '2026-03-20T10:00:00Z',
    status: 'Completed',
  };

  it('says the list stops where the read did when older refreshes were left unread', () => {
    mockData = {
      success: true,
      supported: true,
      refreshes: [refresh],
      inProgress: false,
      truncated: true,
    };
    render(<Panel />);

    expect(screen.getByTestId('refresh-list-cap').textContent).toBe(
      'Only the 1 most recent are read here: the list and its counts stop there.',
    );
  });

  it('says nothing of a bound when the list is complete', () => {
    mockData = {
      success: true,
      supported: true,
      refreshes: [refresh],
      inProgress: false,
      truncated: false,
    };
    render(<Panel />);

    expect(screen.queryByTestId('refresh-list-cap')).toBeNull();
  });
});

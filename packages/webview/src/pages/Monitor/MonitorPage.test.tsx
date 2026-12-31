import { beforeAll, describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, within, cleanup } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { ORG_TYPE_STYLES } from '../../theme/orgStyles';
import { useOrgStore } from '../../stores/useOrgStore';
import { useNotificationStore, resetNotificationCounter } from '../../stores/useNotificationStore';
import { MonitorPage } from './MonitorPage';
import type { AlertInstance, SalesforceOrg } from '@sandforge/shared';
import { keyboardWentOnTo } from '../../test/keyboardFocus';
import { loadHintWords } from '../../hooks/useHintWords';

const mockNavigate = vi.fn();
vi.mock('../../stores/useAppStore', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ navigate: mockNavigate, currentRoute: 'monitor', panelVisible: true }),
}));

/* Mock recharts ResponsiveContainer for TrendCharts and TrendChart */
vi.mock('recharts', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('recharts');
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
      <div data-testid="responsive-container" style={{ width: 400, height: 200 }}>
        {children}
      </div>
    ),
  };
});

/* ------------------------------------------------------------------ */
/* Mock bridge hooks                                                   */
/* ------------------------------------------------------------------ */
const mockRefetch = vi.fn();
const mockOpenApexJobsMutate = vi.fn();

/** Mutable query state — tests mutate this before rendering. */
let mockMonitorQueryState = {
  data: null as Record<string, unknown> | null,
  loading: false,
  error: null as string | null,
  refetch: mockRefetch,
};

/** Mutable `monitor:open-apex-jobs` state — the host's answer, as the page sees it. */
let mockOpenApexJobsState = {
  data: null as { status: 'opened' } | { status: 'error'; message: string } | null,
  loading: false,
  error: null as string | null,
};

/** What `monitor:sandbox-refresh` answers in the current test. */
let mockSandboxRefreshData: Record<string, unknown> | null = null;

/** What `recovery:status` answers in the current test, and the requests made for it. */
let mockRecoveryData: Record<string, unknown> | null = null;
const recoveryQueries: { payload: unknown; skip: boolean }[] = [];

/** `monitor:alerts` messages sent by mounted, non-skipped queries. */
const alertQueries = vi.hoisted(() => ({ sent: 0 }));

/** Every request a mounted, non-skipped query of the page sent. */
const sentQueries = vi.hoisted(() => new Set<string>());

/** What `monitor:alerts:result` answers in the current test. */
let mockAlertsData: { alerts: AlertInstance[]; history: AlertInstance[] } = {
  alerts: [],
  history: [],
};

vi.mock('../../hooks/useBridgeQuery', async () => {
  const { useEffect } = await import('react');
  return {
    useBridgeQuery: (type: string, payload?: unknown, options?: { skip?: boolean }) => {
      // The real hook sends its request from an effect, once per mounted query
      // that is not skipped; counting the same way counts the messages.
      const skip = options?.skip ?? false;
      useEffect(() => {
        if (type === 'monitor:alerts' && !skip) alertQueries.sent += 1;
        if (!skip) sentQueries.add(type);
      }, [type, skip]);
      if (type === 'recovery:status') recoveryQueries.push({ payload, skip });
      return bridgeQueryAnswer(type);
    },
  };
});

function bridgeQueryAnswer(type: string) {
  if (type === 'monitor:refresh') {
    return mockMonitorQueryState;
  }
  if (type === 'monitor:alerts') {
    return { data: mockAlertsData, loading: false, error: null, refetch: vi.fn() };
  }
  if (type === 'monitor:sandbox-refresh') {
    return { data: mockSandboxRefreshData, loading: false, error: null, refetch: vi.fn() };
  }
  if (type === 'recovery:status') {
    return { data: mockRecoveryData, loading: false, error: null, refetch: vi.fn() };
  }
  // New panels — return empty data by default
  if (type === 'monitor:storage') {
    return {
      data: { success: true, objects: [], totalRecords: 0 },
      loading: false,
      error: null,
      refetch: vi.fn(),
    };
  }
  if (type === 'monitor:deployments') {
    return {
      data: { success: true, deployments: [] },
      loading: false,
      error: null,
      refetch: vi.fn(),
    };
  }
  if (type === 'monitor:api-usage') {
    return {
      data: { success: true, categories: [] },
      loading: false,
      error: null,
      refetch: vi.fn(),
    };
  }
  return { data: null, loading: false, error: null, refetch: vi.fn() };
}

/** The last anomaly scan's answer, as the page sees it. */
let mockAnomalyScanData: Record<string, unknown> | null = null;

vi.mock('../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: (type: string) => {
    if (type === 'monitor:open-apex-jobs') {
      return { ...mockOpenApexJobsState, mutate: mockOpenApexJobsMutate, reset: vi.fn() };
    }
    if (type === 'ai:anomaly-scan') {
      return {
        mutate: vi.fn(),
        data: mockAnomalyScanData,
        loading: false,
        error: null,
        reset: vi.fn(),
      };
    }
    // AlertsPanel mutations
    return { mutate: vi.fn(), data: null, loading: false, error: null, reset: vi.fn() };
  },
}));

/** Helper to create a mock SalesforceOrg. */
function createMockOrg(overrides: Partial<SalesforceOrg> = {}): SalesforceOrg {
  return {
    id: 'org-1',
    alias: 'DevSandbox',
    username: 'admin@dev.sandbox',
    instanceUrl: 'https://dev-sandbox.salesforce.com',
    orgId: '00D000000000001',
    orgType: 'Sandbox',
    authMethod: 'oauth',
    safetyTier: 'low',
    appearance: { color: '#3B82F6', icon: 'cloud' },
    metadata: { apiVersion: '59.0', lastRefreshed: '2024-01-01T00:00:00Z' },
    status: 'connected',
    lastConnected: '2024-01-01T00:00:00Z',
    tags: [],
    ...overrides,
  } as SalesforceOrg;
}

/** Standard monitor:data payload for tests. */
const standardMonitorPayload = {
  limits: [
    { name: 'DailyApiRequests', max: 15000, remaining: 2550, usedPercent: 83 },
    { name: 'DataStorageMB', max: 5120, remaining: 1843, usedPercent: 64 },
    { name: 'DailyAsyncApexExecutions', max: 50000, remaining: 41100, usedPercent: 18 },
    { name: 'HourlyTimeBasedWorkflow', max: 500, remaining: 480, usedPercent: 4 },
  ],
  jobs: [
    {
      id: 'job-1',
      jobType: 'Bulk Query',
      status: 'Completed',
      objectType: 'Account',
      createdBy: 'admin@dev.sandbox',
      createdDate: '2024-01-01T12:00:00Z',
      totalRecords: 5000,
      processedRecords: 5000,
      failedRecords: 0,
    },
    {
      id: 'job-2',
      jobType: 'Bulk Upsert',
      status: 'Processing',
      objectType: 'Contact',
      createdBy: 'admin@dev.sandbox',
      createdDate: '2024-01-01T12:15:00Z',
      totalRecords: 10000,
      processedRecords: 3500,
      failedRecords: 12,
    },
  ],
  healthScore: 78,
  lastUpdated: new Date().toISOString(),
};

// The words of a hint, fetched by the first one shown, are in.
beforeAll(async () => {
  await loadHintWords();
});

describe('MonitorPage', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    useOrgStore.setState({ selectedOrgId: null, orgs: [] });
    resetNotificationCounter();
    useNotificationStore.setState({ notifications: [] });
    mockRefetch.mockClear();
    mockOpenApexJobsMutate.mockClear();
    // Reset to default idle state
    mockMonitorQueryState = {
      data: null,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    mockOpenApexJobsState = { data: null, loading: false, error: null };
    mockAnomalyScanData = null;
    alertQueries.sent = 0;
    sentQueries.clear();
    mockAlertsData = { alerts: [], history: [] };
    mockSandboxRefreshData = null;
    mockRecoveryData = null;
    recoveryQueries.length = 0;
    mockNavigate.mockClear();
  });

  describe('one score, and no panel that invents or reads what nothing uses', () => {
    /** The Org Health Check of a refresh, as the extension sends it. */
    function healthStatus(overall: string, score: number | null): Record<string, unknown> {
      return {
        orgId: 'org-1',
        overall,
        score,
        apiLimitsStatus: 'ok',
        storageStatus: 'warning',
        failedJobs: 1,
        failedJobsOutOf: 50,
        recentErrorLogs: 2,
        lastChecked: new Date().toISOString(),
      };
    }

    function renderDashboard(data: Record<string, unknown>): void {
      mockMonitorQueryState = { data, loading: false, error: null, refetch: mockRefetch };
      useOrgStore.setState({ selectedOrgId: 'org-1', orgs: [createMockOrg()] });
      render(<MonitorPage />);
    }

    it('shows the Org Health Check’s score in the KPI row, with its status, and no other', () => {
      // The tile showed a second score, which counted the org's custom
      // objects and Apex classes, above a health check that said another.
      renderDashboard({
        ...standardMonitorPayload,
        healthScore: 66,
        orgHealthStatus: healthStatus('degraded', 66),
        healthReport: {
          overallScore: 91,
          overallStatus: 'healthy',
          factors: [],
          summary: 'Metadata complexity is manageable',
          topRisks: [],
        },
      });

      const tile = screen.getByTestId('monitor-health-tile');
      expect(within(tile).getByTestId('health-gauge').textContent).toContain('66');
      expect(tile.textContent).toContain('Degraded');
      expect(screen.queryByTestId('health-score-card')).toBeNull();
      expect(screen.queryByText('Metadata complexity is manageable')).toBeNull();
    });

    it('says the score was not read when no signal could be read, where it drew a gauge', () => {
      renderDashboard({
        ...standardMonitorPayload,
        healthScore: null,
        orgHealthStatus: healthStatus('unknown', null),
      });

      const tile = screen.getByTestId('monitor-health-tile');
      expect(within(tile).queryByTestId('health-gauge')).toBeNull();
      expect(tile.textContent).toContain('Not read');
    });

    it('asks nothing for sessions, Apex insights or governance, and shows none of them', () => {
      renderDashboard({ ...standardMonitorPayload, orgHealthStatus: healthStatus('healthy', 90) });

      expect(sentQueries.has('monitor:refresh')).toBe(true);
      for (const gone of [
        'monitor:sessions',
        'monitor:apex-insights',
        'governance:policies:list',
        'governance:templates',
      ]) {
        expect(sentQueries.has(gone)).toBe(false);
      }
      for (const panel of ['sessions-panel', 'apex-insights-panel', 'governance-panel']) {
        expect(document.querySelector(`[data-testid^="${panel}"]`)).toBeNull();
      }
    });
  });

  describe('after a refresh of the org shown', () => {
    /** The dashboard of a sandbox whose newest refresh was noticed `ago` ms before now. */
    function renderRefreshedSandbox(ago: number): void {
      mockSandboxRefreshData = {
        success: true,
        supported: false,
        refreshes: [],
        inProgress: false,
        detected: [
          {
            detectedAt: new Date(Date.now() - ago).toISOString(),
            evidence: 'connection',
            previousOrganizationId: '00Dxx0000000001',
            organizationId: '00Dxx0000000002',
          },
        ],
      };
      mockMonitorQueryState = {
        data: standardMonitorPayload,
        loading: false,
        error: null,
        refetch: mockRefetch,
      };
      useOrgStore.setState({ selectedOrgId: 'org-1', orgs: [createMockOrg()] });
      render(<MonitorPage />);
    }

    it('leads the dashboard with a refresh noticed this week, and the ways on from it', () => {
      // The refresh was said in the fourteenth panel of the page, below the
      // fold, and nothing led from it.
      renderRefreshedSandbox(2 * 86_400_000);

      const banner = screen.getByTestId('monitor-after-refresh');
      expect(banner.textContent).toContain('DevSandbox was refreshed 2 days ago');
      // Above the job insights and the KPIs: the first thing under the header.
      expect(
        banner.compareDocumentPosition(screen.getByTestId('monitor-job-insights-unknown')) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();

      fireEvent.click(within(banner).getByTestId('monitor-after-refresh-bring-back'));
      expect(mockNavigate).toHaveBeenLastCalledWith('recovery');
      fireEvent.click(within(banner).getByTestId('monitor-after-refresh-automate'));
      expect(mockNavigate).toHaveBeenLastCalledWith('automation', {
        automationTemplateId: 'tpl-sandbox-refresh',
      });
    });

    it('leads with nothing once the newest refresh is more than a week old', () => {
      renderRefreshedSandbox(8 * 86_400_000);

      expect(screen.queryByTestId('monitor-after-refresh')).toBeNull();
      // The panel still lists it, with the ways on.
      expect(screen.getByTestId('refresh-detected-bring-back')).toBeDefined();
    });

    it('asks where the recovery stands only once a recent refresh leads, and of the org shown', () => {
      renderRefreshedSandbox(8 * 86_400_000);
      expect(recoveryQueries.every((query) => query.skip)).toBe(true);
      cleanup();
      recoveryQueries.length = 0;

      renderRefreshedSandbox(2 * 86_400_000);
      expect(recoveryQueries.at(-1)).toEqual({ payload: { orgId: 'org-1' }, skip: false });
    });

    it('leads with nothing once a person finished bringing the sandbox back into service', () => {
      // The band went on asking for the recovery a week long after Finish,
      // where Home and the launcher stop as soon as it is finished.
      mockRecoveryData = {
        status: { orgId: 'org-1', finishedAt: new Date().toISOString() },
      };
      renderRefreshedSandbox(2 * 86_400_000);

      expect(screen.queryByTestId('monitor-after-refresh')).toBeNull();
      expect(screen.getByTestId('refresh-detected-bring-back')).toBeDefined();
    });

    it('keeps the band while the recovery is not finished, or the answer is of another org', () => {
      mockRecoveryData = { status: { orgId: 'org-1' } };
      renderRefreshedSandbox(2 * 86_400_000);
      expect(screen.getByTestId('monitor-after-refresh')).toBeDefined();
      cleanup();

      mockRecoveryData = { status: { orgId: 'org-9', finishedAt: new Date().toISOString() } };
      renderRefreshedSandbox(2 * 86_400_000);
      expect(screen.getByTestId('monitor-after-refresh')).toBeDefined();
    });
  });

  it('says, above the anomalies a scan found, the sample they come from', () => {
    // The findings are about the records the scan read, not the whole object.
    mockAnomalyScanData = {
      success: true,
      anomalies: [{ field: 'Email', type: 'duplicate', description: 'Twice', severity: 'low' }],
      sample: { read: 200, limit: 200 },
    };
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({ selectedOrgId: 'org-1', orgs: [createMockOrg()] });

    render(<MonitorPage />);

    const results = screen.getByTestId('anomaly-scan-results');
    expect(within(results).getByTestId('anomaly-scan-sample').textContent).toBe(
      'Scanned 200 records; a scan reads at most 200.',
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // 1. Empty state (no org selected)
  it('should show EmptyState with module illustration when zero orgs', () => {
    render(<MonitorPage />);
    expect(screen.getByTestId('empty-state')).toBeDefined();
    expect(screen.getByTestId('illustration-monitor')).toBeDefined();
    expect(screen.getByTestId('empty-action-button')).toBeDefined();
  });

  it('should show the monitoring journey steps and connect CTA when zero orgs', () => {
    render(<MonitorPage />);
    expect(screen.getByText('Keep an eye on your org health')).toBeDefined();
    expect(screen.getByTestId('empty-step-0').textContent).toContain(
      'Connect an org: import it from the Salesforce CLI or log in with your browser',
    );
    expect(screen.getByTestId('empty-step-1').textContent).toContain('Pick the org to watch');
    expect(screen.getByTestId('empty-action-button').textContent).toBe('Connect an org');
  });

  it('says when Monitor reads the org, never that it watches it in real time', () => {
    // It promised "in real time" and alerts "before limits are hit", while the
    // org is read only on opening, on Refresh, or every 30 s with Auto-refresh,
    // off by default, and the thresholds are checked only during such a read.
    const { container } = render(<MonitorPage />);

    expect(container.textContent).not.toMatch(/real time|alerted before/i);
    expect(container.textContent).toContain(
      'Reads API limits, jobs and storage when you open Monitor or press Refresh; ' +
        'Auto-refresh reads again every 30 s while the page is open, and each read checks the ' +
        'alert thresholds.',
    );
    expect(screen.getByTestId('empty-step-3').textContent).toContain(
      'Turn on Auto-refresh to keep it current',
    );
  });

  it('should show org selector empty state when orgs exist but none selected', () => {
    useOrgStore.setState({
      selectedOrgId: null,
      orgs: [createMockOrg({ status: 'connected' })],
    });
    render(<MonitorPage />);
    expect(screen.getByTestId('monitor-empty')).toBeDefined();
    expect(screen.getByText('Select an org to monitor')).toBeDefined();
  });

  it('should show org selector in empty state when orgs exist', () => {
    useOrgStore.setState({
      selectedOrgId: null,
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);
    expect(screen.getByTestId('monitor-empty')).toBeDefined();
    expect(screen.getByText('DevSandbox')).toBeDefined();
  });

  // 2. Loading state
  it('should show skeleton loading when org is selected and no data yet', () => {
    mockMonitorQueryState = {
      data: null,
      loading: true,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);
    expect(screen.getByTestId('monitor-loading')).toBeDefined();
    const skeletons = screen.getAllByTestId('skeleton');
    expect(skeletons.length).toBeGreaterThanOrEqual(4);
  });

  it('heads its skeleton with the page’s heading, the org it watches, before the first read answers', () => {
    // Headed by nothing, the page left the focus a page change hands its
    // heading on the main landmark until the read answered.
    mockMonitorQueryState = { data: null, loading: true, error: null, refetch: mockRefetch };
    useOrgStore.setState({ selectedOrgId: 'org-1', orgs: [createMockOrg()] });
    render(<MonitorPage />);

    const heading = within(screen.getByTestId('monitor-loading')).getByRole('heading', {
      level: 1,
    });
    expect(heading.textContent).toBe(createMockOrg().alias);
    expect(heading.tabIndex).toBe(-1);
  });

  it('should render SkeletonTable and SkeletonPanel during loading', () => {
    mockMonitorQueryState = {
      data: null,
      loading: true,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);
    expect(screen.getByTestId('skeleton-table')).toBeDefined();
    expect(screen.getAllByTestId('skeleton-panel-section').length).toBeGreaterThanOrEqual(2);
  });

  // 3. Dashboard render with KPI row layout
  it('should render the monitor page with bento layout after receiving data', () => {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    expect(screen.getByTestId('monitor-page')).toBeDefined();
    // Header shows org name and refresh button
    expect(screen.getByRole('heading', { level: 1, name: 'DevSandbox' })).toBeDefined();
    expect(screen.getByTestId('refresh-btn')).toBeDefined();
    // KPI row is rendered
    expect(screen.getByTestId('kpi-row')).toBeDefined();
  });

  it('should show the last updated timestamp', () => {
    // The clock stands at the read: the shared payload is stamped when the
    // file loads, and a slow runner rendered it more than a second later.
    const readAt = new Date();
    vi.useFakeTimers({ now: readAt });
    mockMonitorQueryState = {
      data: { ...standardMonitorPayload, lastUpdated: readAt.toISOString() },
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    // Read just now, said in a sentence: "Data read now".
    expect(screen.getByTestId('monitor-read-age').textContent).toBe('Data read now');
  });

  it('says the age of the data once, in days past a day, in the header and on the stale badge alike', () => {
    // The header wrote "5555h ago" and the badge "Data is 333315m old": one
    // read, two units, neither of them days.
    mockMonitorQueryState = {
      data: {
        ...standardMonitorPayload,
        lastUpdated: new Date(Date.now() - 3 * 86_400_000 - 60_000).toISOString(),
      },
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({ selectedOrgId: 'org-1', orgs: [createMockOrg()] });
    render(<MonitorPage />);

    expect(screen.getByTestId('monitor-read-age').textContent).toBe('Data read 3 days ago');
    expect(screen.getByTestId('stale-data-badge').textContent).toBe(
      'Data read 3 days ago — Refresh now',
    );
  });

  it('says the age of the data in French in a French panel, through the catalogue', async () => {
    // French read "Données datent de 333315m", the placeholder filled by a
    // string replace and the unit English.
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      mockMonitorQueryState = {
        data: {
          ...standardMonitorPayload,
          lastUpdated: new Date(Date.now() - 3 * 86_400_000 - 60_000).toISOString(),
        },
        loading: false,
        error: null,
        refetch: mockRefetch,
      };
      useOrgStore.setState({ selectedOrgId: 'org-1', orgs: [createMockOrg()] });
      render(<MonitorPage />);

      expect(screen.getByTestId('stale-data-badge').textContent).toBe(
        'Données lues il y a 3 jours — Actualiser maintenant',
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('counts down to no reset: Salesforce counts API requests over a rolling 24 hours', () => {
    // "Reset in 08:39:11" counted down to midnight Pacific beside the API
    // calls, which nothing resets then.
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({ selectedOrgId: 'org-1', orgs: [createMockOrg()] });
    render(<MonitorPage />);

    expect(screen.queryByTestId('reset-countdown')).toBeNull();
    expect(screen.queryByText(/Reset in/)).toBeNull();
    const apiCard = screen
      .getAllByTestId('kpi-card')
      .find((card) => card.textContent?.includes('API calls, last 24 h'));
    expect(within(apiCard as HTMLElement).getByTestId('kpi-hint').textContent).toBe(
      'Salesforce counts API requests over a rolling 24-hour window.',
    );
  });

  // 4. Bento Row 1: HealthGauge + KPI cards + Alerts count
  it('should render health gauge in bento row 1', () => {
    mockMonitorQueryState = {
      data: {
        ...standardMonitorPayload,
        orgHealthStatus: {
          orgId: 'org-1',
          overall: 'degraded',
          score: 78,
          apiLimitsStatus: 'critical',
          storageStatus: 'ok',
          failedJobs: 0,
          recentErrorLogs: 0,
          lastChecked: new Date().toISOString(),
        },
      },
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    expect(screen.getByTestId('health-gauge')).toBeDefined();
    expect(screen.getByText('78')).toBeDefined();
  });

  it('should render KPI row with health, API, storage, and alerts tiles', () => {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    const kpiRow = screen.getByTestId('kpi-row');
    expect(kpiRow).toBeDefined();
    // KPI row contains 5 child tiles (health, api, data storage, file storage, alerts)
    expect(kpiRow.children.length).toBe(5);
  });

  it('should render alerts KPI in bento row 1', () => {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    // Alerts KPI shows the "Alerts" label text and count value
    expect(screen.getByText('Alerts')).toBeDefined();
    expect(screen.getByText('alerts')).toBeDefined();
  });

  it('should display correct API Calls KPI values', () => {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    // API Calls: used = 15000 - 2550 = 12,450
    // The KPI row renders the value and subtitle in the KPIStat component
    expect(screen.getByText('API calls, last 24 h')).toBeDefined();
    expect(screen.getByText(/12[,\s ]?450/)).toBeDefined();
    expect(screen.getByText(/\/\s?15[,\s ]?000/)).toBeDefined();
  });

  it('should still render dashboard with spinner when refreshing with existing data', () => {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: true,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    // When loading with existing data (lastUpdated present), it renders the dashboard, not skeletons.
    // The refresh button shows a spinning icon.
    expect(screen.getByTestId('monitor-page')).toBeDefined();
    expect(screen.getByTestId('refresh-btn')).toBeDefined();
  });

  // 5. Trends + Jobs columns
  it('should render the trends and jobs sections', () => {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    // Trends section header and no-data fallback message
    expect(screen.getByText('Trends')).toBeDefined();
    // Jobs section header
    expect(screen.getByText('Recent Apex Jobs')).toBeDefined();
  });

  // 6. Governor Limits section (collapsed by default, expand to see rows)
  it('should render the Governor Limits section and show data when expanded', () => {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    // Governor Limits header is visible
    expect(screen.getByText('Governor Limits')).toBeDefined();

    // Limits are collapsed by default -- expand via the toggle
    const limitsHeader = screen.getByText('Governor Limits');
    const toggleButton = limitsHeader.parentElement?.querySelector('button');
    expect(toggleButton).toBeDefined();
    fireEvent.click(toggleButton!);

    // Now limit names should be visible
    expect(screen.getByText('Daily API requests')).toBeDefined();
    expect(screen.getByText('Data storage')).toBeDefined();
    // Its API name alone said the unit of the storage read.
    expect(screen.getByTestId('limit-DataStorageMB').textContent).toContain('3.2 GB / 5.0 GB');
    expect(screen.getByText('HourlyTimeBasedWorkflow')).toBeDefined();
  });

  it('should show percentage badges in limits section when expanded', () => {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    // Expand the limits section
    const limitsHeader = screen.getByText('Governor Limits');
    const toggleButton = limitsHeader.parentElement?.querySelector('button');
    fireEvent.click(toggleButton!);

    // Percentages are rendered in badges: 83%, 64%, 18%, 4%
    expect(screen.getByText('83%')).toBeDefined();
    expect(screen.getByText('64%')).toBeDefined();
    expect(screen.getByText('18%')).toBeDefined();
    expect(screen.getByText('4%')).toBeDefined();
  });

  // 7. PredictionsTile (only renders when trends have predictedTimeToLimit)
  it('should render the predictions tile when trends have predictions', () => {
    const payloadWithPredictions = {
      ...standardMonitorPayload,
      trends: {
        DailyApiRequests: {
          sparklineData: [10, 20, 30],
          predictedTimeToLimit: 5,
        },
      },
    };
    mockMonitorQueryState = {
      data: payloadWithPredictions,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    expect(screen.getByTestId('predictions-tile')).toBeDefined();
  });

  // 8. Jobs Table (grouped by job type)
  it('should render the JobsTable with grouped job data', () => {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    expect(screen.getByTestId('job-group-Bulk Query')).toBeDefined();
    expect(screen.getByTestId('job-group-Bulk Upsert')).toBeDefined();
    expect(screen.getByTestId('job-filters')).toBeDefined();
  });

  it('should show placeholder rows rather than "No recent jobs" while an empty jobs list is re-read', () => {
    mockMonitorQueryState = {
      data: { ...standardMonitorPayload, jobs: [] },
      loading: true,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    expect(screen.getByTestId('jobs-loading').getAttribute('aria-busy')).toBe('true');
    expect(screen.queryByText(/No recent jobs/i)).toBeNull();
  });

  it('should show job details when group is expanded', () => {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    fireEvent.click(screen.getByTestId('group-toggle-Bulk Query'));
    // Scoped to the row: 'Account' also names an option of the anomaly scan
    // target picker, so a page-wide text query matches two elements.
    const jobRow = screen.getByTestId('job-row-job-1');
    expect(jobRow).toBeDefined();
    expect(within(jobRow).getByText('Account')).toBeDefined();
  });

  it('should show job progress with error count when expanded', () => {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    fireEvent.click(screen.getByTestId('group-toggle-Bulk Upsert'));
    expect(screen.getByText('(12 errors)')).toBeDefined();
  });

  // 9. Refresh button
  it('should call refetch when refresh button is clicked', () => {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    mockRefetch.mockClear();
    fireEvent.click(screen.getByTestId('refresh-btn'));
    expect(mockRefetch).toHaveBeenCalledOnce();
  });

  it('keeps the refresh button focusable while the read it started runs, and ignores a press', () => {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: true,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({ selectedOrgId: 'org-1', orgs: [createMockOrg()] });
    render(<MonitorPage />);

    const refresh = screen.getByTestId('refresh-btn') as HTMLButtonElement;
    expect(refresh.disabled).toBe(false);
    expect(refresh.getAttribute('aria-disabled')).toBe('true');
    mockRefetch.mockClear();
    fireEvent.click(refresh);
    expect(mockRefetch).not.toHaveBeenCalled();
  });

  // 10. Error handling
  it('says under the refresh banner what an error the catalogue knows means, and what to do', () => {
    // An org whose edition has no API refused the first call: the page said
    // "Failed to refresh", and the code only in a toast.
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error:
        'Connection failed for "Dev": API_DISABLED_FOR_ORG: API is not enabled for this Organization or Partner',
      refetch: mockRefetch,
    };
    useOrgStore.setState({ selectedOrgId: 'org-1', orgs: [createMockOrg()] });
    render(<MonitorPage />);

    expect(screen.getByTestId('error-hint').textContent).toContain(
      'This org does not allow API access',
    );
  });

  it('says nothing more under the refresh banner of an error the catalogue does not know', () => {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: 'Connection timeout',
      refetch: mockRefetch,
    };
    useOrgStore.setState({ selectedOrgId: 'org-1', orgs: [createMockOrg()] });
    render(<MonitorPage />);

    expect(screen.queryByTestId('error-hint')).toBeNull();
  });

  it('should show error retry banner on query error and add a notification', () => {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: 'Connection timeout',
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    expect(screen.getByTestId('monitor-error')).toBeDefined();
    // Error retry banner shows generic message, not raw error text
    expect(screen.getByText('Failed to refresh dashboard data')).toBeDefined();
    expect(screen.getByTestId('error-retry-btn')).toBeDefined();
    expect(screen.getByTestId('error-details-btn')).toBeDefined();
    expect(screen.getByTestId('monitor-page')).toBeDefined();

    const notifications = useNotificationStore.getState().notifications;
    expect(notifications.length).toBe(1);
    expect(notifications[0].level).toBe('error');
    expect(notifications[0].message).toBe('Connection timeout');
  });

  it('should show loading state when loading with no data', () => {
    mockMonitorQueryState = {
      data: null,
      loading: true,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    expect(screen.getByTestId('monitor-loading')).toBeDefined();
  });

  it('should dismiss the error banner when error is cleared on rerender', () => {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: 'Transient error',
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    const { rerender } = render(<MonitorPage />);

    expect(screen.getByTestId('monitor-error')).toBeDefined();
    // Error retry banner shows generic message
    expect(screen.getByText('Failed to refresh dashboard data')).toBeDefined();

    // When the error clears on next query cycle, banner disappears
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    rerender(<MonitorPage />);
    expect(screen.queryByTestId('monitor-error')).toBeNull();
  });

  // 11. Org selector change via store (header shows current org, no inline selector)
  it('should change org via store and show the selected org name', () => {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    const org1 = createMockOrg({ id: 'org-1', alias: 'DevSandbox' });
    const org2 = createMockOrg({ id: 'org-2', alias: 'QASandbox' });
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [org1, org2],
    });
    const { rerender } = render(<MonitorPage />);

    expect(screen.getByRole('heading', { level: 1, name: 'DevSandbox' })).toBeDefined();

    // Simulate switching org via store
    useOrgStore.setState({ selectedOrgId: 'org-2' });
    rerender(<MonitorPage />);
    expect(screen.getByRole('heading', { level: 1, name: 'QASandbox' })).toBeDefined();
    expect(useOrgStore.getState().selectedOrgId).toBe('org-2');
  });

  it('switches the org watched from the picker in its header, without going back to the list', () => {
    // The only way to watch another org was the launcher or the status bar:
    // DataOps and Checkpoints had a picker in their header, Monitor none.
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [
        createMockOrg({ id: 'org-1', alias: 'DevSandbox' }),
        createMockOrg({ id: 'org-2', alias: 'QASandbox' }),
      ],
    });
    render(<MonitorPage />);

    const picker = screen.getByTestId('monitor-org');
    expect(picker.getAttribute('aria-label') ?? picker.textContent).toBeTruthy();
    expect(picker.textContent).toContain('DevSandbox');
    fireEvent.click(picker);
    fireEvent.click(screen.getByTestId('monitor-org-option-org-2'));

    expect(useOrgStore.getState().selectedOrgId).toBe('org-2');
    expect(screen.getByRole('heading', { level: 1, name: 'QASandbox' })).toBeDefined();
  });

  // 12. Auto-refresh toggle
  it('should toggle auto-refresh on and off', () => {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    const toggleBtn = screen.getByTestId('auto-refresh-toggle');
    // Initially uses ghost variant (not active)
    expect(toggleBtn.className).toContain('bg-transparent');

    // Click to enable — switches to primary variant
    fireEvent.click(toggleBtn);
    expect(toggleBtn.className).not.toContain('bg-transparent');

    // Click again to disable — back to ghost
    fireEvent.click(toggleBtn);
    expect(toggleBtn.className).toContain('bg-transparent');
  });

  it('should auto-refresh every 30 seconds when enabled', () => {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    mockRefetch.mockClear();

    fireEvent.click(screen.getByTestId('auto-refresh-toggle'));

    act(() => {
      vi.advanceTimersByTime(30_000);
    });

    expect(mockRefetch).toHaveBeenCalled();

    mockRefetch.mockClear();
    act(() => {
      vi.advanceTimersByTime(30_000);
    });

    expect(mockRefetch).toHaveBeenCalled();
  });

  it('should show org identity in header when org is selected', () => {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    // Header shows the org alias and org type badge
    expect(screen.getByRole('heading', { level: 1, name: 'DevSandbox' })).toBeDefined();
    expect(screen.getByText('SANDBOX')).toBeDefined();
  });

  it('labels a Developer Edition an earlier build registered as production by its edition, as every other badge does', () => {
    // The header and the empty-state cards upper-cased the raw type: a
    // Developer Edition read PROD, in red, in every language.
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    const developerEdition = createMockOrg({
      orgType: 'Production',
      metadata: {
        apiVersion: '59.0',
        lastRefreshed: '2024-01-01T00:00:00Z',
        edition: 'Developer Edition',
      },
    } as Partial<SalesforceOrg>);
    useOrgStore.setState({ selectedOrgId: 'org-1', orgs: [developerEdition] });
    render(<MonitorPage />);

    const badge = screen.getByTestId('monitor-org-type');
    expect(badge.textContent).toBe('DEVELOPER');
    expect(badge.className).not.toContain(ORG_TYPE_STYLES.Production);
  });

  it('should render OrgInfoPanel when orgInfo is present in payload', () => {
    const orgInfo = {
      name: 'Acme Corp',
      orgId: '00D000000000001',
      type: 'Sandbox' as const,
      edition: 'Enterprise Edition',
      instanceName: 'NA100',
      apiVersion: '60.0',
      userCount: 150,
      customObjectCount: 45,
      apexClassCount: 230,
      flowCount: 18,
    };

    mockMonitorQueryState = {
      data: { ...standardMonitorPayload, orgInfo },
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    expect(screen.getByTestId('org-info-panel')).toBeDefined();
    // The panel shows org name as h3 and orgId as monospace span
    expect(screen.getByText('Acme Corp')).toBeDefined();
    expect(screen.getByText('00D000000000001')).toBeDefined();
    // Edition and instance are shown in the grid
    expect(screen.getByText('Enterprise Edition')).toBeDefined();
    expect(screen.getByText('NA100')).toBeDefined();
  });

  it("shows the org's namespace and creation date the refresh now sends", () => {
    mockMonitorQueryState = {
      data: {
        ...standardMonitorPayload,
        orgInfo: {
          name: 'Acme Corp',
          orgId: '00D000000000001',
          // Not a sandbox: the date a sandbox answers with is not its own,
          // and the bar leaves it out there (MonitorOrgInfoBar).
          type: 'Production' as const,
          edition: 'Enterprise Edition',
          instanceName: 'EU42S',
          apiVersion: '68.0',
          userCount: 19,
          customObjectCount: 5,
          apexClassCount: 22,
          flowCount: 109,
          namespacePrefix: 'acme',
          createdDate: '2026-04-24T10:20:51.000Z',
        },
      },
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({ selectedOrgId: 'org-1', orgs: [createMockOrg()] });
    render(<MonitorPage />);

    const panel = screen.getByTestId('org-info-panel');
    expect(panel.textContent).toContain('Namespace: acme');
    expect(panel.textContent).toContain(
      `Created: ${new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date('2026-04-24T10:20:51.000Z'))}`,
    );
    expect(panel.textContent).toContain('API v68.0');
  });

  it('says the job list stops at its window when the window came back full', () => {
    mockMonitorQueryState = {
      data: { ...standardMonitorPayload, jobsTruncated: true },
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({ selectedOrgId: 'org-1', orgs: [createMockOrg()] });
    render(<MonitorPage />);

    expect(screen.getByTestId('jobs-list-cap').textContent).toBe(
      'Only the 2 most recent are read here: the list and its counts stop there.',
    );
  });

  it('says nothing of a window when the job list holds every recent job', () => {
    mockMonitorQueryState = {
      data: { ...standardMonitorPayload, jobsTruncated: false },
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({ selectedOrgId: 'org-1', orgs: [createMockOrg()] });
    render(<MonitorPage />);

    expect(screen.queryByTestId('jobs-list-cap')).toBeNull();
  });

  // ── Dashboard Refresh UX ──

  it('should show panel overlays when refreshing with existing data', () => {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: true,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    // Panel overlays should be visible during refresh
    const overlays = screen.getAllByTestId('panel-overlay');
    expect(overlays.length).toBeGreaterThanOrEqual(1);
    // Dashboard content is still visible (not replaced by skeletons)
    expect(screen.getByTestId('monitor-page')).toBeDefined();
    expect(screen.getByTestId('kpi-row')).toBeDefined();
  });

  it('should show error retry banner with Retry and Details buttons on error', () => {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: 'Connection timeout',
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    expect(screen.getByTestId('monitor-error')).toBeDefined();
    expect(screen.getByTestId('error-retry-btn')).toBeDefined();
    expect(screen.getByTestId('error-details-btn')).toBeDefined();
    expect(screen.getByText('Failed to refresh dashboard data')).toBeDefined();
  });

  it('should call retryFailed when Retry button is clicked in error banner', () => {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: 'Server error',
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    mockRefetch.mockClear();
    fireEvent.click(screen.getByTestId('error-retry-btn'));
    expect(mockRefetch).toHaveBeenCalled();
  });

  it('keeps the failure and its Retry, with the keyboard on it, while the dashboard is read again, then goes on to it', async () => {
    // The banner went as Retry was pressed, and the keyboard with it.
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: 'Server error',
      refetch: mockRefetch,
    };
    useOrgStore.setState({ selectedOrgId: 'org-1', orgs: [createMockOrg()] });
    const { rerender } = render(<MonitorPage />);
    const retry = screen.getByTestId('error-retry-btn');
    retry.focus();

    mockMonitorQueryState = { ...mockMonitorQueryState, error: null, loading: true };
    rerender(<MonitorPage />);

    expect(screen.getByTestId('error-retry-btn')).toBe(retry);
    expect(document.activeElement).toBe(retry);
    expect(retry.getAttribute('aria-busy')).toBe('true');

    mockMonitorQueryState = { ...mockMonitorQueryState, loading: false };
    rerender(<MonitorPage />);
    expect(screen.queryByTestId('monitor-error')).toBeNull();
    await keyboardWentOnTo();
    expect(document.activeElement).not.toBe(document.body);
  });

  it('should show stale data indicator when data exceeds 2 minutes', () => {
    const twoMinutesAgo = new Date(Date.now() - 130_000).toISOString();
    mockMonitorQueryState = {
      data: { ...standardMonitorPayload, lastUpdated: twoMinutesAgo },
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    expect(screen.getByTestId('stale-data-indicator')).toBeDefined();
    expect(screen.getByTestId('stale-data-badge')).toBeDefined();
  });

  it('should trigger refresh when stale data badge is clicked', () => {
    const twoMinutesAgo = new Date(Date.now() - 130_000).toISOString();
    mockMonitorQueryState = {
      data: { ...standardMonitorPayload, lastUpdated: twoMinutesAgo },
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    mockRefetch.mockClear();
    fireEvent.click(screen.getByTestId('stale-data-badge'));
    expect(mockRefetch).toHaveBeenCalled();
  });

  it('should not show stale data indicator when data is fresh', () => {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    expect(screen.queryByTestId('stale-data-indicator')).toBeNull();
  });

  it('should render with empty limits and jobs gracefully', () => {
    mockMonitorQueryState = {
      data: {
        limits: [],
        jobs: [],
        healthScore: null,
        lastUpdated: new Date().toISOString(),
      },
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    expect(screen.getByTestId('monitor-page')).toBeDefined();
    // No health check came with it: the score is not read, not a gauge at 0.
    expect(screen.getByTestId('health-not-read')).toBeDefined();
    const zeroElements = screen.getAllByText('0');
    expect(zeroElements.length).toBeGreaterThanOrEqual(1);
  });

  // 13. New panels integration
  it('should render StorageBreakdownPanel in dashboard', () => {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    // StorageBreakdownPanel renders its empty state by default
    expect(screen.getByTestId('storage-panel-empty')).toBeDefined();
  });

  it('should render DeploymentTimeline in dashboard', () => {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    // DeploymentTimeline renders its container
    expect(screen.getByTestId('deployment-timeline')).toBeDefined();
  });

  it('should render ApiUsagePanel in dashboard', () => {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    // ApiUsagePanel renders its empty state by default
    expect(screen.getByTestId('api-usage-panel-empty')).toBeDefined();
  });

  it('should render LimitExportButton in Trends section', () => {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({
      selectedOrgId: 'org-1',
      orgs: [createMockOrg()],
    });
    render(<MonitorPage />);

    expect(screen.getByTestId('limit-export-btn')).toBeDefined();
    expect(screen.getByTestId('limit-export-btn').textContent).toContain('Export as CSV');
  });

  it('titles the Trends and jobs cards once each, with no title inside repeating it', () => {
    // "Trends" stood over "Trends", and "Jobs" over "Recent Apex Jobs".
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({ selectedOrgId: 'org-1', orgs: [createMockOrg()] });
    render(<MonitorPage />);

    const headings = screen.getAllByRole('heading').map((h) => h.textContent);
    expect(headings.filter((h) => h === 'Trends')).toHaveLength(1);
    expect(headings.filter((h) => h === 'Recent Apex Jobs')).toHaveLength(1);
    expect(headings).not.toContain('Jobs');
  });

  /* ---------------------------------------------------------------- */
  /* Alerts                                                            */
  /* ---------------------------------------------------------------- */

  function renderDashboard(): void {
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({ selectedOrgId: 'org-1', orgs: [createMockOrg()] });
    render(<MonitorPage />);
  }

  it('asks the extension for the alerts once, however many panels show them', () => {
    const activeAlert: AlertInstance = {
      id: 'alert-1',
      definitionId: 'def-1',
      severity: 'critical',
      status: 'active',
      message: 'API usage above 90%',
      currentValue: 92,
      threshold: 90,
      orgId: 'org-1',
      triggeredAt: '2026-03-20T14:30:00.000Z',
    };
    mockAlertsData = { alerts: [activeAlert], history: [activeAlert] };

    renderDashboard();

    // Both panels are on screen: the active list and the history timeline.
    expect(screen.getByTestId('alert-alert-1')).toBeDefined();
    expect(screen.getByTestId('history-entry-alert-1')).toBeDefined();
    expect(alertQueries.sent).toBe(1);
  });

  /* ---------------------------------------------------------------- */
  /* Job insights — every state told apart                             */
  /* ---------------------------------------------------------------- */

  // An empty band is the trap: "scanned, nothing wrong", "nothing ran" and
  // "nothing received" look identical when all three render zero rows. The
  // page says which one it is. Its one action is a link to Setup > Apex Jobs,
  // where an abort works: SandForge aborts nothing itself.

  /** A stall the extension proved: the batch counter did not move in an hour of watching. */
  const stalledInsight = {
    type: 'stuck',
    severity: 'critical',
    title: 'BatchApex job-2: no batch completed in 1h05m',
    detail: '3 of 10 batches processed, unchanged across 1h05m of observation.',
    affectedJobs: ['job-2'],
    recommendation: 'Check the job in Setup, then abort it if it is still at the same batch.',
  };

  /** Old but unproven: a warning, never an action. */
  const unfinishedInsight = {
    type: 'long_running',
    severity: 'warning',
    title: '1 job unfinished 3h10m after submission',
    detail: 'Queueable job-1 is Processing; this job type reports no progress.',
    affectedJobs: ['job-1'],
    recommendation: 'Keep watching.',
  };

  function renderWithInsights(jobInsights: unknown[]): void {
    mockMonitorQueryState = {
      data: { ...standardMonitorPayload, jobInsights },
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({ selectedOrgId: 'org-1', orgs: [createMockOrg()] });
    render(<MonitorPage />);
  }

  /** The stall row's action, by the name a reader sees. */
  function openApexJobsButton(): HTMLButtonElement {
    const row = screen.getByTestId('monitor-job-insight-critical');
    return within(row).getByRole('button', {
      name: 'Open Apex Jobs in Salesforce',
    }) as HTMLButtonElement;
  }

  it('says there was nothing to scan when the org ran no jobs', () => {
    mockMonitorQueryState = {
      data: { ...standardMonitorPayload, jobs: [], jobInsights: [] },
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({ selectedOrgId: 'org-1', orgs: [createMockOrg()] });
    render(<MonitorPage />);

    const idle = screen.getByTestId('monitor-job-insights-idle');
    expect(within(idle).getByText('No recent jobs')).toBeDefined();
    // Nothing ran is not the same claim as nothing is wrong.
    expect(within(idle).queryByText('No performance issues detected')).toBeNull();
    expect(screen.queryByTestId('monitor-job-insights-clear')).toBeNull();
    expect(screen.queryByTestId('monitor-job-insights-unknown')).toBeNull();
    expect(screen.queryByTestId('monitor-job-insights')).toBeNull();
  });

  it('says nothing is known, not that no job ran, when no payload ever arrived', () => {
    mockMonitorQueryState = {
      data: null,
      loading: false,
      error: 'INVALID_SESSION_ID',
      refetch: mockRefetch,
    };
    useOrgStore.setState({ selectedOrgId: 'org-1', orgs: [createMockOrg()] });
    render(<MonitorPage />);

    expect(screen.getByTestId('monitor-error')).toBeDefined();
    const unknown = screen.getByTestId('monitor-job-insights-unknown');
    // Named: a bare "No data available" sat above KPIs full of data.
    expect(unknown.textContent).toBe(
      "Apex job insights: not read yet. They appear after a refresh that reads the org's Apex jobs.",
    );
    expect(within(unknown).queryByText('No recent jobs')).toBeNull();
    expect(screen.queryByTestId('monitor-job-insights-idle')).toBeNull();
    expect(screen.queryByTestId('monitor-job-insights-clear')).toBeNull();
  });

  it('does not read a payload that carries no verdict as a clean scan', () => {
    // standardMonitorPayload has jobs but no jobInsights field.
    mockMonitorQueryState = {
      data: { ...standardMonitorPayload },
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    useOrgStore.setState({ selectedOrgId: 'org-1', orgs: [createMockOrg()] });
    render(<MonitorPage />);

    const unknown = screen.getByTestId('monitor-job-insights-unknown');
    expect(unknown.textContent).toContain('Apex job insights: not read yet.');
    expect(screen.queryByTestId('monitor-job-insights-clear')).toBeNull();
    expect(screen.queryByTestId('monitor-job-insights')).toBeNull();
  });

  // Silence has to be earned out loud: the clear line names how many jobs the
  // verdict covers.
  it('says the scan found nothing wrong, and over how many jobs', () => {
    renderWithInsights([]);

    const clear = screen.getByTestId('monitor-job-insights-clear');
    // standardMonitorPayload carries two jobs: the denominator is printed.
    expect(clear.textContent).toContain('2');
    expect(within(clear).getByText('No performance issues detected')).toBeDefined();
    expect(screen.queryByTestId('monitor-job-insights-idle')).toBeNull();
    expect(screen.queryByTestId('monitor-job-insights-unknown')).toBeNull();
    expect(screen.queryByTestId('monitor-job-insights')).toBeNull();
  });

  // A warning is not an emergency, and not an all-clear either.
  it('shows an unfinished-job warning without an action, and never the clear verdict', () => {
    renderWithInsights([unfinishedInsight]);

    const warning = screen.getByTestId('monitor-job-insight-warning');
    expect(within(warning).getByText(unfinishedInsight.title)).toBeDefined();
    expect(within(warning).queryByRole('button')).toBeNull();
    expect(screen.queryByTestId('monitor-job-insight-critical')).toBeNull();
    expect(screen.queryByTestId('monitor-job-insights-clear')).toBeNull();
  });

  it('bands critical insights in red, with the Apex Jobs link only on a proven stall', () => {
    const repeatedFailures = {
      type: 'frequent_failures',
      severity: 'critical',
      title: '3 BatchApex jobs failed',
      detail: '3 of the last 20 jobs are BatchApex failures.',
      affectedJobs: ['job-1'],
      recommendation: 'Read the most recent failure.',
    };
    renderWithInsights([stalledInsight, repeatedFailures, unfinishedInsight]);

    const criticalRows = screen.getAllByTestId('monitor-job-insight-critical');
    expect(criticalRows).toHaveLength(2);
    const stallRow = criticalRows.find((row) => row.textContent?.includes(stalledInsight.title));
    const failureRow = criticalRows.find((row) =>
      row.textContent?.includes(repeatedFailures.title),
    );
    expect(
      within(stallRow!).getByRole('button', { name: 'Open Apex Jobs in Salesforce' }),
    ).toBeDefined();
    // A way to the job, not an abort of it.
    expect(within(stallRow!).queryByRole('button', { name: /abort/i })).toBeNull();
    // Failed jobs are already finished: there is nothing to act on.
    expect(within(failureRow!).queryByRole('button')).toBeNull();
    const warningRow = screen.getByTestId('monitor-job-insight-warning');
    expect(within(warningRow).queryByRole('button')).toBeNull();
    expect(screen.queryByTestId('monitor-job-insights-clear')).toBeNull();
    expect(screen.queryByTestId('monitor-job-insights-idle')).toBeNull();
  });

  it('neither bands an info insight nor lets it hide the clear verdict', () => {
    renderWithInsights([
      {
        type: 'high_consumer',
        severity: 'info',
        title: 'Heavy job',
        detail: 'Reads many rows',
        affectedJobs: ['job-1'],
        recommendation: 'None',
      },
    ]);

    expect(screen.getByTestId('monitor-job-insights-clear')).toBeDefined();
    expect(screen.queryByText('Heavy job')).toBeNull();
  });

  // A navigation needs no confirmation: nothing in the org changes on click.
  it('asks for Apex Jobs of the selected org in one click, with no confirmation', () => {
    renderWithInsights([stalledInsight]);

    fireEvent.click(openApexJobsButton());

    expect(mockOpenApexJobsMutate).toHaveBeenCalledTimes(1);
    expect(mockOpenApexJobsMutate).toHaveBeenCalledWith({ orgId: 'org-1' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows a page the browser did not open as an error', () => {
    mockOpenApexJobsState = {
      data: { status: 'error', message: 'VS Code did not open the page.' },
      loading: false,
      error: null,
    };
    renderWithInsights([stalledInsight]);

    const alert = screen.getByTestId('monitor-open-apex-jobs-error');
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toContain('VS Code did not open the page.');
  });

  it('shows a refusal from the extension as an error', () => {
    mockOpenApexJobsState = {
      data: null,
      loading: false,
      error:
        'Cannot open Apex Jobs for "DevSandbox": its instance URL must use HTTPS, got "http:".',
    };
    renderWithInsights([stalledInsight]);

    expect(screen.getByTestId('monitor-open-apex-jobs-error').textContent).toContain(
      'must use HTTPS',
    );
  });

  it('shows no error once the page opened', () => {
    mockOpenApexJobsState = { data: { status: 'opened' }, loading: false, error: null };
    renderWithInsights([stalledInsight]);

    expect(openApexJobsButton()).toBeDefined();
    expect(screen.queryByTestId('monitor-open-apex-jobs-error')).toBeNull();
  });

  it('holds the link while an open is waiting for the host', () => {
    mockOpenApexJobsState = { data: null, loading: true, error: null };
    renderWithInsights([stalledInsight]);

    const button = openApexJobsButton();
    expect(button.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(button);
    expect(mockOpenApexJobsMutate).not.toHaveBeenCalled();
  });
});

describe('MonitorPage connection lost warning', () => {
  beforeEach(() => {
    useOrgStore.setState({ selectedOrgId: 'org-1', orgs: [createMockOrg()] });
    mockMonitorQueryState = {
      data: standardMonitorPayload,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
  });

  it('writes its message in the warning token, legible on light themes', () => {
    const { rerender } = render(<MonitorPage />);
    // Three refreshes in a row that each end on a new error.
    for (const error of ['Timed out (1)', 'Timed out (2)', 'Timed out (3)']) {
      mockMonitorQueryState = { ...mockMonitorQueryState, loading: true, error: null };
      rerender(<MonitorPage />);
      mockMonitorQueryState = { ...mockMonitorQueryState, loading: false, error };
      rerender(<MonitorPage />);
    }
    const message = within(screen.getByTestId('connection-lost-warning')).getByText(
      /Connection lost/,
    );
    expect(message.className).toContain('text-status-warning');
    expect(message.className).not.toMatch(/\btext-amber-\d+\b/);
  });
});

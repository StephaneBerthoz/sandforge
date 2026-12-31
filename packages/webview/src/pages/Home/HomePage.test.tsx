import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import i18n from '../../i18n';
import en from '../../i18n/locales/en.json';
import fr from '../../i18n/locales/fr.json';
import de from '../../i18n/locales/de.json';
import es from '../../i18n/locales/es.json';
import ptBR from '../../i18n/locales/pt-BR.json';
import ja from '../../i18n/locales/ja.json';
import { useOrgStore } from '../../stores/useOrgStore';
import { useAppStore } from '../../stores/useAppStore';
import { useRecentOpsStore } from '../../stores/useRecentOpsStore';
import { HomePage } from './HomePage';
import type { HeroHistory, HeroPending } from '../../navigation/heroFor';
import { OrgSafetyTier } from '@sandforge/shared';
import type {
  ApiLimit,
  AuditFacets,
  AuditLogEntry,
  RecoveryProgress,
  CheckpointListEntry,
  RecoveryStepId,
  SalesforceOrg,
  SmartActionRecommendation,
} from '@sandforge/shared';

/* ------------------------------------------------------------------ */
/* Mock bridge hooks                                                   */
/* ------------------------------------------------------------------ */
const mockRefetch = vi.fn();

let mockOrgListState = {
  data: null as { orgs: SalesforceOrg[] } | null,
  loading: false,
  error: null as string | null,
  refetch: mockRefetch,
};

/** Response state for the `monitor:refresh` query used by useOrgHealthSummary. */
let mockMonitorState = {
  data: null as { limits: ApiLimit[]; healthScore: number | null } | null,
  loading: false,
  error: null as string | null,
  refetch: mockRefetch,
};

/** Response state for the `checkpoint:list` query of the Checkpoints tile. */
let mockCheckpointListState = {
  data: null as { checkpoints: unknown[] } | null,
  loading: false,
  error: null as string | null,
  refetch: mockRefetch,
};

/** What `reports:audit` answers: the runs this machine's audit trail keeps. */
type AuditState = {
  data: { entries: AuditLogEntry[]; total: number; offset: number; facets: AuditFacets } | null;
  loading: boolean;
  error: string | null;
  refetch: () => void;
};

/** The answer to the tile's read of the newest runs. */
let mockRecentRunsState: AuditState;
/** The answer to the KPI's read of the last seven days (the request that gives `since`). */
let mockWeekRunsState: AuditState;

/** The trail's answer holding `entries`, `total` of them by default. */
function auditAnswer(entries: AuditLogEntry[], total = entries.length): AuditState {
  return {
    data: { entries, total, offset: 0, facets: { modules: [], orgs: [] } },
    loading: false,
    error: null,
    refetch: mockRefetch,
  };
}

/** A run as the audit trail keeps it. */
function auditEntry(over: Partial<AuditLogEntry> = {}): AuditLogEntry {
  return {
    id: 'e-1',
    action: 'seed_execute',
    module: 'seed',
    orgId: 'org-1',
    outcome: 'success',
    details: {},
    timestamp: new Date(Date.now() - 60_000).toISOString(),
    ...over,
  };
}

/** What `smart-action:analyze` answers: what was counted in the orgs. */
let mockAnalysisState = {
  data: null as { recommendation: SmartActionRecommendation } | null,
  loading: false,
  error: null as string | null,
  refetch: mockRefetch,
};

/** Request types seen by useBridgeQuery, in call order. */
const bridgeQueryCalls: Array<{ requestType: string; payload: unknown; skip: boolean }> = [];

vi.mock('../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: (
    requestType: string,
    payload?: Record<string, unknown>,
    options?: { skip?: boolean },
  ) => {
    bridgeQueryCalls.push({ requestType, payload, skip: options?.skip ?? false });
    if (requestType === 'checkpoint:list') return mockCheckpointListState;
    if (requestType === 'smart-action:analyze') return mockAnalysisState;
    if (requestType === 'reports:audit') {
      return payload?.['since'] !== undefined ? mockWeekRunsState : mockRecentRunsState;
    }
    return requestType === 'monitor:refresh' ? mockMonitorState : mockOrgListState;
  },
}));

/* ------------------------------------------------------------------ */
/* Simulated answers of `recovery:status`, as useRecoveryLeads reads them */
/* ------------------------------------------------------------------ */
let mockRecovery = {
  afterRefresh: [] as RecoveryProgress[],
  next: {} as Record<string, RecoveryStepId>,
};
/** The org lists Home asked the refreshes of, in render order. */
const recoveryAskedOf: Array<readonly SalesforceOrg[] | undefined> = [];

/**
 * What the org selected has received, as `useHeroHistory` says it; its reads
 * on the real bridge are proven in its own test and in HomePage.history.test.
 */
let mockHeroHistory: HeroHistory | HeroPending | undefined;
vi.mock('../../hooks/useHeroHistory', () => ({
  useHeroHistory: () => mockHeroHistory,
}));

vi.mock('./useRecoveryLeads', () => ({
  useRecoveryLeads: (orgs: readonly SalesforceOrg[] | undefined) => {
    recoveryAskedOf.push(orgs);
    return {
      afterRefresh: mockRecovery.afterRefresh,
      nextStepOf: (orgId: string) => mockRecovery.next[orgId],
    };
  },
}));

/** What Home posts to the extension outside its queries: the org it selects. */
const mockSendBridge = vi.fn();
vi.mock('../../bridge/sendBridgeMessage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../bridge/sendBridgeMessage')>()),
  sendBridgeMessage: (...args: unknown[]) => mockSendBridge(...args),
}));

/* ------------------------------------------------------------------ */
/* Mock framer-motion to avoid animation issues in tests               */
/* ------------------------------------------------------------------ */
const MOTION_KEYS = new Set([
  'variants',
  'initial',
  'animate',
  'whileHover',
  'whileTap',
  'transition',
  'exit',
]);

vi.mock('framer-motion', async () => {
  const React = await import('react');
  const makeMotion = <E extends keyof HTMLElementTagNameMap>(tag: E) =>
    React.forwardRef<HTMLElementTagNameMap[E], Record<string, unknown>>((props, ref) => {
      const filtered: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(props)) {
        if (!MOTION_KEYS.has(k)) filtered[k] = v;
      }
      return React.createElement(tag, { ...filtered, ref });
    });
  const mockDiv = makeMotion('div');
  return {
    m: {
      div: mockDiv,
      button: makeMotion('button'),
      tbody: makeMotion('tbody'),
      tr: makeMotion('tr'),
    },
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  };
});

/** Helper to create a mock SalesforceOrg. */
function createMockOrg(overrides: Partial<SalesforceOrg> = {}): SalesforceOrg {
  return {
    id: 'org-1',
    alias: 'DevSandbox',
    username: 'admin@dev.sandbox',
    instanceUrl: 'https://dev-sandbox.salesforce.com',
    orgId: '00D000000000001',
    orgType: 'Sandbox',
    authMethod: 'oauth_web',
    safetyTier: OrgSafetyTier.LOW,
    appearance: { color: '#3B82F6', icon: 'cloud', position: 0 },
    metadata: { apiVersion: '59.0', edition: 'Developer Edition' },
    status: 'connected',
    lastConnected: '2024-01-01T00:00:00Z',
    tags: [],
    ...overrides,
  };
}

/** A production org of a paid edition: the fixture's default edition is a Developer Edition's. */
const PRODUCTION = {
  orgType: 'Production' as const,
  metadata: { apiVersion: '59.0', edition: 'Enterprise Edition' },
};

describe('HomePage', () => {
  beforeEach(() => {
    useAppStore.setState({ currentRoute: 'home', navigationIntent: null });
    useOrgStore.setState({ orgs: [], selectedOrgId: null });
    useRecentOpsStore.setState({ ops: [] });
    bridgeQueryCalls.length = 0;
    mockOrgListState = {
      data: null,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    mockMonitorState = {
      data: null,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    mockCheckpointListState = {
      data: null,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    mockRecentRunsState = auditAnswer([]);
    mockWeekRunsState = auditAnswer([]);
    mockAnalysisState = {
      data: null,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    mockRecovery = { afterRefresh: [], next: {} };
    mockHeroHistory = undefined;
    recoveryAskedOf.length = 0;
    mockSendBridge.mockClear();
  });

  it('offers a checkpoint of the selected org, and none of a production org', () => {
    mockCheckpointListState.data = { checkpoints: [] };
    useOrgStore.setState({ orgs: [createMockOrg()], selectedOrgId: 'org-1' });
    const { unmount } = render(<HomePage />);
    expect(screen.getByTestId('checkpoint-tile-none').textContent).toBe(
      'Take a checkpoint of DevSandbox before your next test session',
    );
    expect(bridgeQueryCalls).toContainEqual({
      requestType: 'checkpoint:list',
      payload: { orgId: 'org-1' },
      skip: false,
    });
    unmount();

    useOrgStore.setState({ orgs: [createMockOrg(PRODUCTION)], selectedOrgId: 'org-1' });
    render(<HomePage />);
    expect(screen.queryByTestId('checkpoint-tile')).toBeNull();
  });

  /** Two connected orgs to copy between: what Forge needs, so Home leads with it. */
  function connectTwoOrgs(): void {
    useOrgStore.setState({
      orgs: [createMockOrg(), createMockOrg({ id: 'org-2', alias: 'QASandbox' })],
      selectedOrgId: 'org-1',
    });
  }

  it('should render the home page', () => {
    render(<HomePage />);
    expect(screen.getByTestId('home-page')).toBeDefined();
  });

  /* ---------------------------------------------------------------- */
  /* The hero, chosen by the orgs connected                            */
  /* ---------------------------------------------------------------- */

  it('leads with Getting started and its heading when no org is connected, not with Forge', () => {
    // Forge, which copies from one org into another, held the hero and the
    // page's only h1 with no org at all; the card that connects one was last.
    render(<HomePage />);

    const hero = screen.getByTestId('getting-started-card');
    expect(within(hero).getByRole('heading', { level: 1 }).textContent).toBe('Getting started');
    expect(screen.getByTestId('home-getting-started-next').textContent).toBe(
      'Then fill it with demo data from a Seed template, or clone a real record from another org with Forge.',
    );
    expect(screen.queryByTestId('forge-hero-card')).toBeNull();
    expect(hero.parentElement?.className).toContain('col-span-2');
  });

  it('draws, with no org, the card that connects one and nothing else', () => {
    // A counter of nothing, an empty orgs tile with a third connect button,
    // recent runs, the agent tile and every module: nineteen controls for the
    // one thing that could be done.
    render(<HomePage />);

    for (const part of [
      'home-kpi-row',
      'home-loading',
      'health-tile',
      'recent-ops-tile',
      'home-agent-tile',
      'quick-actions-tile',
      'env-file-tile',
    ]) {
      expect(screen.queryByTestId(part), part).toBeNull();
    }
    const page = screen.getByTestId('home-page');
    expect(
      within(page)
        .getAllByRole('button')
        .map((b) => b.getAttribute('data-testid')),
    ).toEqual(['home-import-cli-btn', 'home-login-web-btn']);
    expect(
      within(page)
        .getByRole('link', { name: /free Developer Edition/ })
        .getAttribute('href'),
    ).toBe('https://developer.salesforce.com/signup');
  });

  it('offers the two ways to connect by the names Organizations gives them, each starting there', () => {
    render(<HomePage />);

    const importButton = screen.getByTestId('home-import-cli-btn');
    expect(importButton.textContent).toBe('Import from Salesforce CLI');
    fireEvent.click(importButton);
    expect(useAppStore.getState().navigationIntent).toEqual({
      route: 'orgs',
      orgAction: 'import-cli',
    });

    fireEvent.click(screen.getByTestId('home-login-web-btn'));
    expect(screen.getByTestId('home-login-web-btn').textContent).toBe('Log in with your browser');
    expect(useAppStore.getState().navigationIntent).toEqual({
      route: 'orgs',
      orgAction: 'login-web',
    });
  });

  it('leads with filling the one org connected, as the side panel does, when it is one to fill', () => {
    useOrgStore.setState({
      orgs: [createMockOrg({ orgType: 'Developer' })],
      selectedOrgId: 'org-1',
    });
    render(<HomePage />);

    const hero = screen.getByTestId('fill-hero-card');
    expect(within(hero).getByRole('heading', { level: 1 }).textContent).toBe(
      'Fill DevSandbox with demo data',
    );
    // A template and one confirmation was said of a fill that opens the
    // wizard on the org's own empty objects.
    expect(hero.textContent).toContain('Your own empty objects first, else a Seed template');
    expect(screen.queryByTestId('forge-hero-card')).toBeNull();
    expect(screen.queryByTestId('getting-started-card')).toBeNull();
    // The hero offers the fill: the quick action does not say it twice.
    expect(screen.queryByTestId('fill-org-btn')).toBeNull();

    fireEvent.click(screen.getByTestId('fill-hero-btn'));
    // Seed reads the org's own objects, and opens its wizard on those that
    // hold no record, else its gallery.
    expect(useAppStore.getState().navigationIntent).toEqual({
      route: 'seed',
      seedMode: 'fill',
      targetOrgId: 'org-1',
    });
  });

  it('says why the org to fill comes first among several, counts it alone, and lets another be chosen', () => {
    // After an import of several orgs the first scratch org was offered its
    // fill, whatever it held, with no word of the others.
    const first = createMockOrg({ id: 'org-1', alias: 'first-scratch', orgType: 'Scratch' });
    const empty = createMockOrg({ id: 'org-2', alias: 'empty-scratch', orgType: 'Scratch' });
    useOrgStore.setState({ orgs: [first, empty], selectedOrgId: 'org-1' });
    mockHeroHistory = { orgId: 'org-1' };
    mockAnalysisState.data = {
      recommendation: {
        action: 'none',
        reasonKey: '',
        details: {
          targetOrgId: 'org-1',
          recordCounts: { Account: 900, Contact: 2000, Opportunity: 400, Case: 300, Lead: 120 },
        },
      },
    };
    render(<HomePage />);

    const hero = screen.getByTestId('fill-hero-card');
    expect(within(hero).getByTestId('home-hero-why').textContent).toContain(
      'first-scratch: 900 accounts, 2,000 contacts',
    );
    expect(within(hero).getByTestId('fill-org-why').textContent).toContain(
      'first-scratch comes first because it is the org selected.',
    );
    const asked = (): unknown =>
      bridgeQueryCalls.filter((call) => call.requestType === 'smart-action:analyze').at(-1)
        ?.payload;
    expect(asked()).toEqual({ targetOrgId: 'org-1' });

    fireEvent.change(within(hero).getByLabelText('Org to fill'), { target: { value: 'org-2' } });
    expect(within(hero).getByRole('heading', { level: 1 }).textContent).toBe(
      'Fill empty-scratch with demo data',
    );
    expect(asked()).toEqual({ targetOrgId: 'org-2' });
    // The counts of the first org are not said of the second.
    expect(within(hero).queryByTestId('home-hero-why')).toBeNull();

    fireEvent.click(within(hero).getByTestId('fill-hero-btn'));
    expect(useOrgStore.getState().selectedOrgId).toBe('org-2');
    expect(mockSendBridge).toHaveBeenCalledWith('org:select', { orgId: 'org-2' });
    expect(useAppStore.getState().navigationIntent).toEqual({
      route: 'seed',
      seedMode: 'fill',
      targetOrgId: 'org-2',
    });
  });

  it('leads a copy of production connected alone to Back into service, never to demo data', () => {
    // A Full copy holding production's people was offered "Fill DevSandbox
    // with demo data", as an empty Developer Edition org is.
    useOrgStore.setState({
      orgs: [
        createMockOrg({
          metadata: { apiVersion: '59.0', edition: 'Enterprise Edition' },
          sandboxType: 'Full',
          sandboxTypeFrom: 'storage',
        }),
      ],
      selectedOrgId: null,
    });
    render(<HomePage />);

    expect(screen.queryByTestId('fill-hero-card')).toBeNull();
    const hero = screen.getByTestId('home-copy-hero');
    expect(within(hero).getByRole('heading', { level: 1 }).textContent).toBe(
      "DevSandbox holds production's data",
    );
    expect(hero.textContent).toContain(
      'Mask it before you work in it: Back into service takes it there, step by step',
    );

    fireEvent.click(within(hero).getByRole('button', { name: 'Open Back into service' }));
    expect(useOrgStore.getState().selectedOrgId).toBe('org-1');
    expect(mockSendBridge).toHaveBeenCalledWith('org:select', { orgId: 'org-1' });
    expect(useAppStore.getState().currentRoute).toBe('recovery');
  });

  it('leads with Forge once two orgs are connected, one of them to fill', () => {
    connectTwoOrgs();
    render(<HomePage />);
    expect(screen.getByTestId('forge-hero-card')).toBeDefined();
    expect(screen.queryByTestId('fill-hero-card')).toBeNull();
  });

  it('leads a production org alone to the sandbox to add, not to a Forge that could only refuse', () => {
    // Forge copies from the production org into a sandbox, and there was none
    // to copy into: the hero offered it all the same.
    useOrgStore.setState({
      orgs: [createMockOrg({ ...PRODUCTION, alias: 'Live' })],
      selectedOrgId: 'org-1',
    });
    render(<HomePage />);

    expect(screen.queryByTestId('forge-hero-card')).toBeNull();
    const hero = screen.getByTestId('home-add-sandbox-hero');
    expect(within(hero).getByRole('heading', { level: 1 }).textContent).toBe(
      'Add the sandbox to fill',
    );
    expect(hero.textContent).toContain('Forge copies real records from Live into it');

    fireEvent.click(within(hero).getByRole('button', { name: 'Log in with your browser' }));
    expect(useAppStore.getState().navigationIntent).toEqual({
      route: 'orgs',
      orgAction: 'login-web',
    });
    fireEvent.click(within(hero).getByRole('button', { name: 'Import from Salesforce CLI' }));
    expect(useAppStore.getState().navigationIntent).toEqual({
      route: 'orgs',
      orgAction: 'import-cli',
    });
  });

  it('asks to reconnect the org whose session ended, rather than to connect a first one', () => {
    // Every session expired: Home said "Connect your first org" to a person
    // with two orgs registered, while the launcher offered Forge.
    useOrgStore.setState({
      orgs: [
        createMockOrg({ status: 'expired' }),
        createMockOrg({ id: 'org-2', alias: 'QASandbox', status: 'expired' }),
      ],
      selectedOrgId: 'org-2',
    });
    render(<HomePage />);

    expect(screen.queryByTestId('getting-started-card')).toBeNull();
    const hero = screen.getByTestId('home-reconnect-hero');
    expect(within(hero).getByRole('heading', { level: 1 }).textContent).toBe('Reconnect QASandbox');
    expect(hero.textContent).toContain('Its session has ended: connect it again');
    fireEvent.click(within(hero).getByRole('button', { name: 'Reconnect QASandbox' }));
    expect(useAppStore.getState().currentRoute).toBe('orgs');
    // The Reconnect of the org it names, not its page to look for the card on.
    expect(useAppStore.getState().navigationIntent).toEqual({
      route: 'orgs',
      reconnectOrgId: 'org-2',
    });
  });

  it('asks where every registered org stands after a refresh once the list is in, and not before', () => {
    mockOrgListState.loading = true;
    const { unmount } = render(<HomePage />);
    expect(recoveryAskedOf.at(-1)).toBeUndefined();
    unmount();

    mockOrgListState.loading = false;
    connectTwoOrgs();
    render(<HomePage />);
    expect(recoveryAskedOf.at(-1)?.map((org) => org.id)).toEqual(['org-1', 'org-2']);
  });

  describe('after a sandbox refresh', () => {
    const REFRESHED: RecoveryProgress = {
      orgId: 'org-2',
      alias: 'QASandbox',
      detectedAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
      done: 3,
      total: 9,
    };

    it('leads with bringing the sandbox back into service, how far it is and its next step', () => {
      connectTwoOrgs();
      mockRecovery = { afterRefresh: [REFRESHED], next: { 'org-2': 'masking' } };
      render(<HomePage />);

      expect(screen.queryByTestId('forge-hero-card')).toBeNull();
      const hero = screen.getByTestId('home-after-refresh-hero');
      expect(within(hero).getByRole('heading', { level: 1 }).textContent).toBe(
        'Bring QASandbox back into service',
      );
      expect(screen.getByTestId('home-after-refresh-progress').textContent).toBe(
        'Refreshed 2 hours ago · 3/9 steps',
      );
      // Read back as a browser writes it, to four decimals.
      const { width } = screen.getByTestId('home-after-refresh-bar').style;
      expect(width).toMatch(/%$/);
      expect(parseFloat(width)).toBeCloseTo((3 / 9) * 100, 3);
      expect(screen.getByTestId('home-after-refresh-next').textContent).toBe(
        'Next step: Mask the data copied from production',
      );
    });

    it('opens Back into service on the sandbox refreshed, selected here and in the extension', () => {
      connectTwoOrgs();
      mockRecovery = { afterRefresh: [REFRESHED], next: { 'org-2': 'users' } };
      render(<HomePage />);

      fireEvent.click(screen.getByRole('button', { name: 'Open Back into service' }));
      expect(useOrgStore.getState().selectedOrgId).toBe('org-2');
      expect(mockSendBridge).toHaveBeenCalledWith('org:select', { orgId: 'org-2' });
      expect(useAppStore.getState().currentRoute).toBe('recovery');
    });

    it('says no next step when every step left is done', () => {
      connectTwoOrgs();
      mockRecovery = { afterRefresh: [REFRESHED], next: {} };
      render(<HomePage />);
      expect(screen.getByTestId('home-after-refresh-hero')).toBeDefined();
      expect(screen.queryByTestId('home-after-refresh-next')).toBeNull();
    });

    it('leads with Forge again once the recovery is through', () => {
      connectTwoOrgs();
      mockRecovery = { afterRefresh: [{ ...REFRESHED, done: 9 }], next: {} };
      render(<HomePage />);
      expect(screen.queryByTestId('home-after-refresh-hero')).toBeNull();
      expect(screen.getByTestId('forge-hero-card')).toBeDefined();
    });
  });

  it('holds the hero while the org list is in flight, rather than calling the panel empty', () => {
    mockOrgListState.loading = true;
    render(<HomePage />);
    expect(screen.getByTestId('home-hero-loading')).toBeDefined();
    expect(screen.queryByTestId('getting-started-card')).toBeNull();
  });

  it('says nothing of the orgs connected until the list is in', () => {
    mockOrgListState.loading = true;
    render(<HomePage />);
    const tile = screen.getByTestId('health-tile');
    expect(within(tile).getByTestId('skeleton')).toBeDefined();
    expect(tile.textContent).toBe('Connected orgs');
    expect(within(tile).queryByRole('button')).toBeNull();
  });

  it('should show skeleton loading when orgs are loading', () => {
    mockOrgListState.loading = true;
    render(<HomePage />);
    expect(screen.getByTestId('home-loading')).toBeDefined();
    const skeletons = within(screen.getByTestId('home-loading')).getAllByTestId('skeleton');
    expect(skeletons).toHaveLength(2);
  });

  /* ---------------------------------------------------------------- */
  /* Connected orgs                                                    */
  /* ---------------------------------------------------------------- */

  it('should show connected orgs in health tile when available', () => {
    const mockOrg = createMockOrg();
    useOrgStore.setState({ orgs: [mockOrg] });
    render(<HomePage />);
    expect(screen.getByTestId('connected-orgs-card')).toBeDefined();
    expect(screen.getAllByText('DevSandbox').length).toBeGreaterThan(0);
  });

  it('names the org tile for what it lists, not a health it does not measure', () => {
    useOrgStore.setState({ orgs: [createMockOrg()] });
    render(<HomePage />);
    const tile = screen.getByTestId('health-tile');
    expect(within(tile).getAllByRole('heading', { level: 3 })[0].textContent).toBe(
      'Connected orgs',
    );
    expect(screen.queryByText('Sandbox Health')).toBeNull();
  });

  it('gives the org tile a way to connect one when every org registered has lost its session', () => {
    useOrgStore.setState({ orgs: [createMockOrg({ status: 'expired' })] });
    render(<HomePage />);
    const tile = screen.getByTestId('health-tile');
    // Not "yet": the hero beside it reconnects the one that was.
    expect(tile.textContent).toContain('No org connected');
    expect(tile.textContent).not.toContain('yet');
    const action = within(tile).getByRole('button', { name: 'Connect an org' });
    fireEvent.click(action);
    expect(useAppStore.getState().currentRoute).toBe('orgs');
  });

  it('keeps the org health in the KPI row, beside the runs of the week, and opens the Monitor from it', () => {
    // The score and the API usage sat in a row of their own at the foot of the
    // page, under a "Health summary" that said nothing, apart from the limit
    // warnings at its head; none of them led to the Monitor.
    useOrgStore.setState({ orgs: [createMockOrg()], selectedOrgId: 'org-1' });
    mockRecentRunsState = auditAnswer([auditEntry()]);
    render(<HomePage />);
    const row = screen.getByTestId('home-kpi-row');
    expect(row.children).toHaveLength(2);
    expect(within(row).getByTestId('kpi-card').textContent).toContain('Operations (7 days)');
    const health = within(row).getByTestId('home-org-health');
    expect(health.textContent).toContain('Org health');
    expect(screen.queryByTestId('health-summary')).toBeNull();

    fireEvent.click(health);
    expect(useAppStore.getState().currentRoute).toBe('monitor');
  });

  it('counts neither the orgs, listed beside the hero, nor the jobs, which only the runs seen here fed', () => {
    useOrgStore.setState({ orgs: [createMockOrg()], selectedOrgId: 'org-1' });
    render(<HomePage />);
    const row = screen.getByTestId('home-kpi-row');
    expect(row.textContent).not.toContain('Orgs connected');
    expect(row.textContent).not.toContain('Active jobs');
  });

  it('shows no org health while no org is connected, nothing being there to measure', () => {
    useOrgStore.setState({ orgs: [createMockOrg({ status: 'expired' })] });
    mockRecentRunsState = auditAnswer([auditEntry()]);
    render(<HomePage />);
    expect(screen.getByTestId('home-kpi-row').children).toHaveLength(1);
    expect(screen.queryByTestId('home-org-health')).toBeNull();
  });

  it('counts the runs of the week only once a run of the org is on record, under the hero', () => {
    // It led the page with a dash or a zero for someone who had run nothing.
    useOrgStore.setState({ orgs: [createMockOrg()], selectedOrgId: 'org-1' });
    const { unmount } = render(<HomePage />);
    const row = screen.getByTestId('home-kpi-row');
    expect(within(row).queryByText('Operations (7 days)')).toBeNull();
    expect(within(row).getByTestId('home-org-health')).toBeDefined();
    // Under the hero and its tiles.
    expect(
      screen.getByTestId('health-tile').compareDocumentPosition(row) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    unmount();

    mockRecentRunsState = auditAnswer([auditEntry()]);
    render(<HomePage />);
    expect(
      within(screen.getByTestId('home-kpi-row')).getByText('Operations (7 days)'),
    ).toBeDefined();
  });

  it('should not show getting started when orgs are connected', () => {
    useOrgStore.setState({ orgs: [createMockOrg()] });
    render(<HomePage />);
    expect(screen.queryByTestId('getting-started-card')).toBeNull();
  });

  /* ---------------------------------------------------------------- */
  /* All modules                                                       */
  /* ---------------------------------------------------------------- */

  it('lists every module by the launcher’s groups where three quick actions stood', () => {
    // Quick actions opened Forge, Monitor and Automation, and nothing else:
    // the page the launcher's Home button opens listed fewer modules than it.
    connectTwoOrgs();
    render(<HomePage />);
    const tile = screen.getByTestId('quick-actions-tile');
    expect(within(tile).getByRole('heading', { level: 3 }).textContent).toBe('All modules');
    expect(within(tile).getAllByRole('group')).toHaveLength(5);
    expect(screen.getByTestId('open-recovery-btn')).toBeDefined();
    expect(screen.queryByText('Open Automation')).toBeNull();

    fireEvent.click(screen.getByTestId('open-forge-btn'));
    expect(useAppStore.getState().currentRoute).toBe('forge');
  });

  it('lists Back into service once a sandbox is registered, as the launcher does', () => {
    useOrgStore.setState({
      orgs: [createMockOrg({ orgType: 'Developer' }), createMockOrg({ ...PRODUCTION, id: 'p' })],
    });
    render(<HomePage />);
    expect(screen.queryByTestId('open-recovery-btn')).toBeNull();
  });

  it('says how an AI agent reaches SandForge, in a tile of its own, once an org is registered', () => {
    // The MCP server's tools were reachable only by a person who found its
    // guide, while the panel offered a chat that sees no org.
    for (const orgs of [[createMockOrg()], [createMockOrg({ status: 'expired' })]]) {
      useOrgStore.setState({ orgs });
      const { unmount } = render(<HomePage />);
      const tile = screen.getByTestId('home-agent-tile');
      expect(within(tile).getByRole('heading', { level: 3 }).textContent).toBe(
        'Use SandForge from your AI agent',
      );
      expect(within(tile).getByTestId('home-agent-setup-line').textContent).toBe(
        'claude mcp add sandforge -- npx -y sandforge mcp',
      );
      expect(within(tile).getByRole('button', { name: 'Copy for .mcp.json' })).toBeDefined();
      expect(within(tile).getByRole('link', { name: 'How it works' })).toBeDefined();
      unmount();
    }
  });

  it('offers no Grappe, whose page is retired', () => {
    render(<HomePage />);
    expect(screen.queryByTestId('quick-grappe-btn')).toBeNull();
    expect(screen.queryByTestId('open-grappe-btn')).toBeNull();
  });

  it('says the fill once, in the hero, rather than again among the modules', () => {
    // "Fill DevSandbox with demo data" stood among the quick actions under a
    // hero that already offered it, or offered Forge.
    connectTwoOrgs();
    render(<HomePage />);
    expect(screen.queryByTestId('fill-org-btn')).toBeNull();
  });

  it('says nothing is empty that nothing measured: no banner over the page', () => {
    // "Your sandbox is empty" showed for any sandbox, a full copy marked
    // Staging included, beside the recommendation that did count.
    useOrgStore.setState({ orgs: [createMockOrg({ orgType: 'Sandbox', staging: true })] });
    render(<HomePage />);
    expect(screen.queryByTestId('sandbox-banner')).toBeNull();
    expect(screen.getByTestId('home-page').textContent).not.toContain('Your org is empty');
  });

  /* ---------------------------------------------------------------- */
  /* Recent operations                                                 */
  /* ---------------------------------------------------------------- */

  it('should render recent operations section', () => {
    // The runs are listed once an org is registered: with none, Home connects one.
    useOrgStore.setState({ orgs: [createMockOrg()] });
    render(<HomePage />);
    expect(screen.getByTestId('recent-ops-card')).toBeDefined();
  });

  it('should show empty state for recent operations when none exist', () => {
    useOrgStore.setState({ orgs: [createMockOrg()] });
    render(<HomePage />);
    expect(screen.getByText('No recent operations')).toBeDefined();
  });

  it('says an operation whose time is not a number happened at an unknown time', () => {
    useOrgStore.setState({ orgs: [createMockOrg()] });
    // Every sum on it was NaN: the row read "NaN h ago".
    useRecentOpsStore.setState({
      ops: [
        {
          id: 'op-1',
          type: 'sync',
          label: 'Sync Accounts',
          status: 'running',
          timestamp: '2026-09-23T10:00:00Z' as unknown as number,
        },
      ],
    });
    render(<HomePage />);

    const row = screen.getByTestId('recent-op-item');
    expect(row.textContent).toContain('unknown');
    expect(row.textContent).not.toContain('NaN');
  });

  it('opens the page of the module that ran an operation when its row is clicked', () => {
    useOrgStore.setState({ orgs: [createMockOrg()] });
    // A "Failed — Sync Contacts" row led nowhere: it was a plain line.
    mockRecentRunsState = auditAnswer([
      auditEntry({ action: 'sync_execute', module: 'sync', outcome: 'failure' }),
    ]);
    render(<HomePage />);

    const row = within(screen.getByTestId('recent-ops-card')).getByRole('button', {
      name: /Sync/,
    });
    expect(row).toBe(screen.getByTestId('recent-op-item'));
    expect(row.getAttribute('title')).toBe('Open Sync');
    fireEvent.click(row);
    expect(useAppStore.getState().currentRoute).toBe('sync');
  });

  it('names a run by its module and its status in the panel’s language, not by the extension’s English', async () => {
    useOrgStore.setState({ orgs: [createMockOrg()] });
    // "Succeeded · Executing forge operation": the extension's phrase, in
    // English and in the present, for a run that had ended.
    mockRecentRunsState = auditAnswer([auditEntry({ action: 'forge_execute', module: 'forge' })]);
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      render(<HomePage />);
      const row = screen.getByTestId('recent-op-item');
      expect(within(row).getByTestId('recent-op-module').textContent).toBe('Forge');
      expect(row.textContent).toContain('Réussie');
      expect(row.textContent).not.toContain('Executing');
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('should use bridge data when store is empty', () => {
    mockOrgListState.data = {
      orgs: [createMockOrg({ id: 'bridge-org', alias: 'BridgeOrg' })],
    };
    render(<HomePage />);
    expect(screen.getAllByText(/BridgeOrg/).length).toBeGreaterThan(0);
  });

  /* ---------------------------------------------------------------- */
  /* New bento layout tests                                            */
  /* ---------------------------------------------------------------- */

  it('should render the KPI row', () => {
    useOrgStore.setState({ orgs: [createMockOrg()] });
    render(<HomePage />);
    expect(screen.getByTestId('home-kpi-row')).toBeDefined();
  });

  it('should render the forge hero card', () => {
    connectTwoOrgs();
    render(<HomePage />);
    const hero = screen.getByTestId('forge-hero-card');
    expect(within(hero).getByText('Forge a sandbox')).toBeDefined();
    expect(
      within(hero).getByText('Copy a real record and everything around it into another org'),
    ).toBeDefined();
  });

  it('should navigate to forge on Start Forge click', () => {
    connectTwoOrgs();
    useOrgStore.setState({ selectedOrgId: null });
    render(<HomePage />);
    const startBtn = screen.getByTestId('start-forge-btn');
    expect(startBtn).toBeDefined();
    fireEvent.click(startBtn);
    expect(useAppStore.getState().currentRoute).toBe('forge');
    // Empty field -- the button is a plain CTA, it must not hand over a record.
    expect(useAppStore.getState().navigationIntent).toBeNull();
  });

  it('should render the health tile', () => {
    useOrgStore.setState({ orgs: [createMockOrg()] });
    render(<HomePage />);
    expect(screen.getByTestId('health-tile')).toBeDefined();
  });

  it('should render the recent ops tile', () => {
    useOrgStore.setState({ orgs: [createMockOrg()] });
    render(<HomePage />);
    expect(screen.getByTestId('recent-ops-tile')).toBeDefined();
  });

  it('should render the all modules tile', () => {
    useOrgStore.setState({ orgs: [createMockOrg()] });
    render(<HomePage />);
    expect(screen.getByTestId('quick-actions-tile')).toBeDefined();
  });

  it('should render the forge record input', () => {
    connectTwoOrgs();
    render(<HomePage />);
    expect(screen.getByTestId('forge-record-input')).toBeDefined();
  });

  /* ---------------------------------------------------------------- */
  /* Hero record-id wiring                                             */
  /* ---------------------------------------------------------------- */

  it('hands the typed record id and the selected org over to Forge with the navigation', () => {
    connectTwoOrgs();
    render(<HomePage />);
    fireEvent.change(screen.getByTestId('forge-record-input'), {
      target: { value: '0015g00000ABCDEAA3' },
    });
    fireEvent.click(screen.getByTestId('start-forge-btn'));

    expect(useAppStore.getState().navigationIntent).toEqual({
      route: 'forge',
      recordId: '0015g00000ABCDEAA3',
      sourceOrgId: 'org-1',
    });
    expect(useAppStore.getState().currentRoute).toBe('forge');
  });

  it('should extract the record id from a pasted Salesforce URL', () => {
    connectTwoOrgs();
    render(<HomePage />);
    fireEvent.change(screen.getByTestId('forge-record-input'), {
      target: {
        value: 'https://acme.lightning.force.com/lightning/r/Account/0015g00000ABCDEAA3/view',
      },
    });
    fireEvent.click(screen.getByTestId('start-forge-btn'));

    expect(useAppStore.getState().navigationIntent?.recordId).toBe('0015g00000ABCDEAA3');
  });

  it('hands the record id over when Enter is pressed in the record input', () => {
    connectTwoOrgs();
    render(<HomePage />);
    const input = screen.getByTestId('forge-record-input');
    fireEvent.change(input, { target: { value: '0015g00000ABCDEAA3' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(useAppStore.getState().navigationIntent?.recordId).toBe('0015g00000ABCDEAA3');
    expect(useAppStore.getState().currentRoute).toBe('forge');
  });

  it('should keep focus in the field and not navigate when the record id is unparseable', () => {
    connectTwoOrgs();
    render(<HomePage />);
    const input = screen.getByTestId('forge-record-input');
    fireEvent.change(input, { target: { value: 'not-an-id' } });
    fireEvent.click(screen.getByTestId('start-forge-btn'));

    expect(useAppStore.getState().currentRoute).toBe('home');
    expect(useAppStore.getState().navigationIntent).toBeNull();
    expect(document.activeElement).toBe(input);
    expect(screen.getByTestId('forge-record-error')).toBeDefined();
  });

  it('should size the forge hero tile to its content rather than spanning two rows', () => {
    connectTwoOrgs();
    render(<HomePage />);
    const tile = screen.getByTestId('forge-hero-card').parentElement;
    expect(tile?.className).toContain('col-span-2');
    expect(tile?.className).not.toContain('row-span-2');
  });

  /* ---------------------------------------------------------------- */
  /* Org health summary (sourced, never invented)                      */
  /* ---------------------------------------------------------------- */

  /** Reads the value of the org health figure `testId`. */
  function kpiValue(testId: string): string {
    return screen.getByTestId(testId).querySelector('[data-testid="kpi-value"]')?.textContent ?? '';
  }

  it('should skip the health query and show a dash when no org is selected', () => {
    useOrgStore.setState({ orgs: [createMockOrg()], selectedOrgId: null });
    render(<HomePage />);

    const monitorCall = bridgeQueryCalls.find((c) => c.requestType === 'monitor:refresh');
    expect(monitorCall?.skip).toBe(true);
    expect(kpiValue('home-limit-warnings')).toBe('—');
    expect(kpiValue('home-health-score')).toBe('—');
    expect(kpiValue('home-api-usage')).toBe('—');
  });

  it('should render limit warnings, health score and api usage from monitor data', () => {
    useOrgStore.setState({ orgs: [createMockOrg()], selectedOrgId: 'org-1' });
    mockMonitorState.data = {
      healthScore: 72,
      limits: [
        { name: 'DailyApiRequests', max: 100, remaining: 25, usedPercent: 75 },
        { name: 'DataStorageMB', max: 100, remaining: 38, usedPercent: 62 },
        { name: 'FileStorageMB', max: 100, remaining: 90, usedPercent: 10 },
      ],
    };
    render(<HomePage />);

    const monitorCall = bridgeQueryCalls.find((c) => c.requestType === 'monitor:refresh');
    expect(monitorCall?.payload).toEqual({ orgId: 'org-1' });
    expect(monitorCall?.skip).toBe(false);
    expect(kpiValue('home-limit-warnings')).toBe('2');
    expect(kpiValue('home-health-score')).toBe('72%');
    expect(kpiValue('home-api-usage')).toBe('75%');
  });

  it('says the health score was not read when the Monitor could read none of its signals', () => {
    // The score is the Org Health Check's, which has none when no signal was
    // read: the card showed the dash it shows before any answer, and the
    // score it replaced read 100 there.
    useOrgStore.setState({ orgs: [createMockOrg()], selectedOrgId: 'org-1' });
    mockMonitorState.data = {
      healthScore: null,
      limits: [{ name: 'DailyApiRequests', max: 100, remaining: 25, usedPercent: 75 }],
    };
    render(<HomePage />);

    expect(kpiValue('home-health-score')).toBe('Not read');
    expect(kpiValue('home-api-usage')).toBe('75%');
  });

  it('should show a skeleton instead of a health number while the query is in flight', () => {
    useOrgStore.setState({ orgs: [createMockOrg()], selectedOrgId: 'org-1' });
    mockMonitorState.loading = true;
    render(<HomePage />);

    const health = screen.getByTestId('home-org-health');
    expect(within(health).queryByTestId('kpi-value')).toBeNull();
    expect(within(health).getAllByTestId('skeleton')).toHaveLength(3);
  });

  it("lists the runs this machine's audit trail keeps of the org selected, which a reload does not empty", () => {
    // The tile read a store of the runs this panel had seen, gone at each
    // reload: "No recent operations" beside an org SandForge had just filled.
    useOrgStore.setState({ orgs: [createMockOrg()], selectedOrgId: 'org-1' });
    mockRecentRunsState = auditAnswer([auditEntry({ surface: 'cli' })]);
    render(<HomePage />);

    expect(screen.getByTestId('recent-op-module').textContent).toBe('Seed');
    expect(screen.getAllByTestId('recent-op-item').length).toBe(1);
    expect(screen.getByTestId('recent-ops-scope').textContent).toBe(
      'Runs that wrote to DevSandbox, recorded on this machine',
    );
    expect(bridgeQueryCalls).toContainEqual({
      requestType: 'reports:audit',
      payload: { orgId: 'org-1', writesOnly: true, limit: 5 },
      skip: false,
    });
  });

  it('leads with the runs in flight in this window, which no entry holds yet', () => {
    useOrgStore.setState({ orgs: [createMockOrg()] });
    useRecentOpsStore.setState({
      ops: [
        { id: 'op-2', type: 'sync', label: 'Sync', status: 'running', timestamp: Date.now() },
        { id: 'op-1', type: 'seed', label: 'Seed', status: 'success', timestamp: Date.now() },
      ],
    });
    mockRecentRunsState = auditAnswer([auditEntry({ module: 'forge', action: 'forge_execute' })]);
    render(<HomePage />);

    expect(screen.getAllByTestId('recent-op-module').map((cell) => cell.textContent)).toEqual([
      'Sync',
      'Forge',
    ]);
  });

  it('names the runs in flight apart, under no org: a run into another org was listed under the runs that wrote to the org selected', () => {
    useOrgStore.setState({ orgs: [createMockOrg()], selectedOrgId: 'org-1' });
    useRecentOpsStore.setState({
      ops: [
        { id: 'op-2', type: 'forge', label: 'Forge', status: 'running', timestamp: Date.now() },
      ],
    });
    mockRecentRunsState = auditAnswer([auditEntry({ module: 'sync', action: 'sync_execute' })]);
    render(<HomePage />);

    const running = screen.getByTestId('recent-ops-running');
    expect(running.textContent).toContain('Running in this window, whatever the org');
    expect(
      within(running)
        .getAllByTestId('recent-op-module')
        .map((cell) => cell.textContent),
    ).toEqual(['Forge']);
    const recorded = screen.getByTestId('recent-ops-recorded');
    expect(within(recorded).getByTestId('recent-ops-scope').textContent).toBe(
      'Runs that wrote to DevSandbox, recorded on this machine',
    );
    expect(
      within(recorded)
        .getAllByTestId('recent-op-module')
        .map((cell) => cell.textContent),
    ).toEqual(['Sync']);
  });

  it('says the recorded runs could not be read while a run is in flight', () => {
    useOrgStore.setState({ orgs: [createMockOrg()] });
    useRecentOpsStore.setState({
      ops: [{ id: 'op-2', type: 'sync', label: 'Sync', status: 'running', timestamp: Date.now() }],
    });
    mockRecentRunsState = { data: null, loading: false, error: 'boom', refetch: mockRefetch };
    render(<HomePage />);

    expect(
      within(screen.getByTestId('recent-ops-recorded')).getByText(/could not be read/),
    ).toBeDefined();
    expect(screen.getAllByTestId('recent-op-item')).toHaveLength(1);
  });

  it('says what each run of DataOps did, and to which org: they all read "DataOps"', () => {
    useOrgStore.setState({ orgs: [createMockOrg()] });
    useRecentOpsStore.setState({
      ops: [
        {
          id: 'op-2',
          type: 'dataops',
          label: 'Backup 2 object(s)',
          status: 'running',
          timestamp: Date.now(),
          action: 'backup_create',
          orgId: 'org-1',
        },
      ],
    });
    mockRecentRunsState = auditAnswer([
      auditEntry({ id: 'e-1', module: 'dataops', action: 'anonymize_execute' }),
      // An org removed from this machine since goes by the name its entry kept.
      auditEntry({
        id: 'e-2',
        module: 'dataops',
        action: 'backup_restore',
        orgId: 'org-gone',
        orgAlias: 'OLD-SB',
      }),
      auditEntry({ id: 'e-3', module: 'forge', action: 'cleanup_delete' }),
      auditEntry({ id: 'e-4', module: 'forge', action: 'forge_execute' }),
    ]);
    render(<HomePage />);

    const rows = screen
      .getAllByTestId('recent-op-item')
      .map((row) => [
        within(row).queryByTestId('recent-op-act')?.textContent,
        within(row).getByTestId('recent-op-module').textContent,
        within(row).queryByTestId('recent-op-org')?.textContent,
      ]);
    expect(rows).toEqual([
      ['Backup', 'DataOps', 'DevSandbox'],
      ['Masking', 'DataOps', 'DevSandbox'],
      ['Restore', 'DataOps', 'OLD-SB'],
      ['Deletion', 'Forge', 'DevSandbox'],
      [undefined, 'Forge', 'DevSandbox'],
    ]);
  });

  it('names a run of a module no page goes by as recorded, and opens Reports on it', () => {
    useOrgStore.setState({ orgs: [createMockOrg()] });
    mockRecentRunsState = auditAnswer([auditEntry({ module: 'cli', action: 'seed_execute' })]);
    render(<HomePage />);

    const row = screen.getByTestId('recent-op-item');
    expect(within(row).getByTestId('recent-op-module').textContent).toBe('cli');
    fireEvent.click(row);
    expect(useAppStore.getState().currentRoute).toBe('reports');
  });

  it('says the runs could not be read when the trail did not answer, and no zero in the KPI', () => {
    useOrgStore.setState({ orgs: [createMockOrg()], selectedOrgId: 'org-1' });
    mockRecentRunsState = { data: null, loading: false, error: 'boom', refetch: mockRefetch };
    mockWeekRunsState = { data: null, loading: false, error: 'boom', refetch: mockRefetch };
    const { unmount } = render(<HomePage />);

    expect(screen.getByText(/could not be read/)).toBeDefined();
    expect(screen.queryByText('No recent operations')).toBeNull();
    // No run known: no count of the week, rather than a zero.
    expect(
      within(screen.getByTestId('home-kpi-row')).queryByText('Operations (7 days)'),
    ).toBeNull();
    unmount();

    // A run on record, the week not read: a dash.
    mockRecentRunsState = auditAnswer([auditEntry()]);
    render(<HomePage />);
    expect(within(screen.getByTestId('kpi-card')).getAllByText('—').length).toBeGreaterThan(0);
  });

  it('counts in its KPI the runs that wrote to the org over seven days, as the trail counts them', () => {
    useOrgStore.setState({ orgs: [createMockOrg()], selectedOrgId: 'org-1' });
    mockRecentRunsState = auditAnswer([auditEntry()]);
    mockWeekRunsState = auditAnswer([auditEntry()], 12);
    render(<HomePage />);

    const kpi = within(screen.getByTestId('home-kpi-row'));
    expect(kpi.getByText('12')).toBeDefined();
    expect(kpi.getByText('Runs that wrote to DevSandbox, recorded on this machine')).toBeDefined();
    const week = bridgeQueryCalls.find(
      (call) =>
        call.requestType === 'reports:audit' &&
        call.payload !== undefined &&
        'since' in (call.payload as object),
    );
    const since = Date.parse((week?.payload as { since: string }).since);
    expect(Date.now() - since).toBeGreaterThanOrEqual(7 * 24 * 60 * 60 * 1000 - 5_000);
    expect(Date.now() - since).toBeLessThan(7 * 24 * 60 * 60 * 1000 + 5_000);
  });

  it('says a partial run was partial, and not a success', () => {
    useOrgStore.setState({ orgs: [createMockOrg()] });
    mockRecentRunsState = auditAnswer([auditEntry({ outcome: 'partial' })]);

    render(<HomePage />);

    const badge = within(screen.getByTestId('recent-op-item')).getByText('Partial');
    expect(badge.className).toContain('bg-status-warning');
  });

  it('says a run stopped before it wrote was stopped, as Reports says it', () => {
    useOrgStore.setState({ orgs: [createMockOrg()] });
    mockRecentRunsState = auditAnswer([auditEntry({ outcome: 'stopped' })]);

    render(<HomePage />);

    const badge = within(screen.getByTestId('recent-op-item')).getByText('Stopped');
    expect(badge.className).toContain('bg-status-warning');
  });

  it('says a cancelled run was cancelled, in the panel’s language and not as a success', async () => {
    useOrgStore.setState({ orgs: [createMockOrg()] });
    // A cancelled backup or Forge discovery used to read as a success here,
    // and every status was printed as stored, in English.
    mockRecentRunsState = auditAnswer([
      auditEntry({ id: 'e-2', module: 'dataops', action: 'backup_restore', outcome: 'cancelled' }),
      auditEntry({ id: 'e-1' }),
    ]);
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      render(<HomePage />);

      const [cancelled, succeeded] = screen.getAllByTestId('recent-op-item');
      const cancelledBadge = within(cancelled).getByText('Annulée');
      expect(cancelledBadge.className).not.toContain('bg-status-success');
      expect(within(succeeded).getByText('Réussie').className).toContain('bg-status-success');
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  /* ---------------------------------------------------------------- */
  /* One next step: the hero, and what it was read from                */
  /* ---------------------------------------------------------------- */

  /** What the analysis answers. */
  function recommend(recommendation: SmartActionRecommendation): void {
    mockAnalysisState.data = { recommendation };
  }

  const EMPTY_COUNTS = { Account: 0, Contact: 0, Opportunity: 0, Case: 0, Lead: 0 };

  /**
   * Where each button of the page leads, clicked in turn: its route and what
   * it asks the page it opens. The tiles that copy a line to the clipboard
   * are left out: they navigate nowhere.
   */
  function whereButtonsLead(): Array<{ testId: string | null; to: string }> {
    const page = screen.getByTestId('home-page');
    const buttons = [...page.querySelectorAll('button')].filter(
      (button) => !button.closest('[data-testid="home-agent-tile"], [data-testid="env-file-tile"]'),
    );
    return buttons.flatMap((button) => {
      useAppStore.setState({ currentRoute: 'home', navigationIntent: null });
      fireEvent.click(button);
      const { currentRoute, navigationIntent } = useAppStore.getState();
      if (currentRoute === 'home') return [];
      return [
        {
          testId: button.getAttribute('data-testid'),
          to: JSON.stringify({ ...navigationIntent, route: currentRoute }),
        },
      ];
    });
  }

  /** The destinations, with an intent, that more than one button leads to. */
  function twoCallsForOneIntent(): string[] {
    const seen = new Map<string, number>();
    for (const { to } of whereButtonsLead()) {
      if (Object.keys(JSON.parse(to) as object).length === 1) continue;
      seen.set(to, (seen.get(to) ?? 0) + 1);
    }
    return [...seen].filter(([, count]) => count > 1).map(([to]) => to);
  }

  /**
   * The one org to fill, filled by its last run, and its checkpoints as
   * listed: what the hero reads, and the Checkpoints tile beside it.
   */
  function filledOrg(checkpoints: CheckpointListEntry[]): void {
    useOrgStore.setState({ orgs: [createMockOrg()], selectedOrgId: 'org-1' });
    mockRecentRunsState = auditAnswer([auditEntry()]);
    mockCheckpointListState.data = { checkpoints };
    const [latest] = checkpoints;
    mockHeroHistory = {
      orgId: 'org-1',
      lastRun: {
        action: 'seed_execute',
        status: 'success',
        timestamp: Date.parse(auditEntry().timestamp),
      },
      ...(latest?.checkpoint
        ? {
            checkpoint: {
              checkpointId: latest.checkpointId,
              name: latest.checkpoint.name,
              takenAt: latest.checkpoint.takenAt,
            },
          }
        : {}),
    };
  }

  /** A checkpoint of the org a rewind reaches, its take begun `minutesAfterFill` after the fill ended. */
  function checkpointAfterFill(minutesAfterFill: number): CheckpointListEntry {
    const filledAt = Date.parse(auditEntry().timestamp);
    const began = new Date(filledAt + minutesAfterFill * 60_000).toISOString();
    return {
      // The store's id, from this machine's clock as the take begins (UTC).
      checkpointId: `ck-${began.slice(0, 10).replace(/-/g, '')}-${began.slice(11, 19).replace(/:/g, '')}-a1b2`,
      organizationId: '00D000000000001',
      valid: true,
      checkpoint: {
        name: 'After CRM Starter',
        takenAt: new Date(filledAt + minutesAfterFill * 60_000).toISOString(),
      } as NonNullable<CheckpointListEntry['checkpoint']>,
    };
  }

  /** The one empty org, which the analysis recommends filling. */
  function emptyOrgToFill(): void {
    useOrgStore.setState({ orgs: [createMockOrg()], selectedOrgId: 'org-1' });
    recommend({
      action: 'quick-seed',
      reasonKey: 'home.smartAction.reasonEmpty',
      details: { targetOrgId: 'org-1', recordCounts: EMPTY_COUNTS },
    });
  }

  it('offers the fill of an empty org once: the hero’s, with no second call above it', () => {
    // A "Recommended action" card above the hero said "Fill DevSandbox with
    // demo data" with a button of its own, over the hero that said it again.
    emptyOrgToFill();
    render(<HomePage />);

    expect(twoCallsForOneIntent()).toEqual([]);
    expect(
      whereButtonsLead().filter(({ to }) => (JSON.parse(to) as { seedMode?: string }).seedMode),
    ).toEqual([
      {
        testId: 'fill-hero-btn',
        to: JSON.stringify({ route: 'seed', seedMode: 'fill', targetOrgId: 'org-1' }),
      },
    ]);
  });

  it('says what was counted in the empty org as the fill’s why, under the hero', () => {
    emptyOrgToFill();
    render(<HomePage />);

    const why = within(screen.getByTestId('fill-hero-card')).getByTestId('home-hero-why');
    expect(why.textContent).toContain('Your org is empty — fill it with demo data');
    expect(why.textContent).toContain('DevSandbox: 0 accounts, 0 contacts');
    expect(screen.queryByTestId('smart-action-card')).toBeNull();
  });

  it('says what a clone was read from under Forge, and opens no copy of Seed, which masks nothing', () => {
    connectTwoOrgs();
    recommend({
      action: 'clone',
      reasonKey: 'home.smartAction.reasonClone',
      details: {
        targetOrgId: 'org-1',
        sourceOrgId: 'org-2',
        recordCounts: EMPTY_COUNTS,
        sourceRecordCounts: { Account: 900, Contact: 2000, Opportunity: 400, Case: 300, Lead: 120 },
      },
    });
    render(<HomePage />);

    const why = within(screen.getByTestId('forge-hero-card')).getByTestId('home-hero-why');
    expect(why.textContent).toContain('QASandbox: 900 accounts, 2,000 contacts');
    expect(screen.queryByTestId('smart-action-card')).toBeNull();
    const destinations = whereButtonsLead().map(({ to }) => JSON.parse(to) as object);
    expect(destinations).not.toContainEqual(expect.objectContaining({ seedMode: 'clone' }));
    expect(destinations).toContainEqual({ route: 'forge' });
  });

  it('says no why the hero does not act on: a sync, or a fill of another org than the hero’s', () => {
    connectTwoOrgs();
    recommend({
      action: 'sync',
      reasonKey: 'home.smartAction.reasonSync',
      details: { targetOrgId: 'org-1', sourceOrgId: 'org-2', recordCounts: { Account: 80 } },
    });
    const { unmount } = render(<HomePage />);
    expect(screen.getByTestId('forge-hero-card')).toBeDefined();
    expect(screen.queryByTestId('home-hero-why')).toBeNull();
    unmount();

    useOrgStore.setState({ orgs: [createMockOrg()], selectedOrgId: 'org-1' });
    recommend({
      action: 'quick-seed',
      reasonKey: 'home.smartAction.reasonEmpty',
      details: { targetOrgId: 'org-other', recordCounts: EMPTY_COUNTS },
    });
    render(<HomePage />);
    expect(screen.getByTestId('fill-hero-card')).toBeDefined();
    expect(screen.queryByTestId('home-hero-why')).toBeNull();
  });

  it('counts nothing in the org while the hero has no use for the counts', () => {
    filledOrg([]);
    render(<HomePage />);
    expect(screen.getByTestId('home-take-checkpoint-hero')).toBeDefined();
    const analyses = bridgeQueryCalls.filter((call) => call.requestType === 'smart-action:analyze');
    expect(analyses.length).toBeGreaterThan(0);
    expect(analyses.every((call) => call.skip)).toBe(true);
  });

  it('after a fill, leads with a checkpoint of the org before testing, said once on the page', () => {
    // The hero said "Fill DevSandbox with demo data" again on the second
    // visit, to the org SandForge had just filled.
    filledOrg([]);
    render(<HomePage />);

    const hero = screen.getByTestId('home-take-checkpoint-hero');
    expect(within(hero).getByRole('heading', { level: 1 }).textContent).toBe(
      'Take a checkpoint of DevSandbox before you test',
    );
    expect(screen.queryByTestId('fill-hero-card')).toBeNull();
    expect(screen.queryByTestId('checkpoint-tile-take')).toBeNull();
    expect(twoCallsForOneIntent()).toEqual([]);

    fireEvent.click(within(hero).getByTestId('home-take-checkpoint-btn'));
    expect(useAppStore.getState().navigationIntent).toEqual({
      route: 'checkpoint',
      takeCheckpoint: true,
    });
  });

  it('once the checkpoint is taken, says so on one line, with Rewind… and Fill again, each once', () => {
    // One entry: its id is read from the clock, which may turn a second between two.
    const afterFill = checkpointAfterFill(5);
    filledOrg([afterFill]);
    render(<HomePage />);

    const hero = screen.getByTestId('home-rewind-hero');
    expect(within(hero).getByRole('heading', { level: 1 }).textContent).toMatch(
      /^Checkpoint of DevSandbox taken /,
    );
    expect(hero.textContent).toContain('rewind to “After CRM Starter”');
    expect(screen.queryByTestId('checkpoint-tile-rewind')).toBeNull();
    expect(twoCallsForOneIntent()).toEqual([]);

    fireEvent.click(within(hero).getByTestId('home-rewind-btn'));
    expect(useAppStore.getState().navigationIntent).toEqual({
      route: 'checkpoint',
      previewCheckpointId: afterFill.checkpointId,
    });
    fireEvent.click(within(hero).getByTestId('home-fill-again-btn'));
    expect(useAppStore.getState().navigationIntent).toEqual({
      route: 'seed',
      seedMode: 'fill',
      targetOrgId: 'org-1',
      fillAgain: true,
    });
  });

  it('offers a new checkpoint after a fill that came after the last one, and keeps the rewind to that one', () => {
    // The tile hid its Rewind… to the older checkpoint, which the hero does
    // not offer: Home had no way back left.
    filledOrg([checkpointAfterFill(-60)]);
    render(<HomePage />);
    expect(screen.getByTestId('home-take-checkpoint-hero')).toBeDefined();
    expect(screen.getByTestId('checkpoint-tile-rewind')).toBeDefined();
    expect(screen.queryByTestId('checkpoint-tile-take')).toBeNull();
    expect(twoCallsForOneIntent()).toEqual([]);
  });

  it('waits, saying neither the fill nor its counts, while what the org received is read', () => {
    useOrgStore.setState({ orgs: [createMockOrg()], selectedOrgId: 'org-1' });
    mockHeroHistory = { orgId: 'org-1', pending: true };
    render(<HomePage />);
    expect(screen.getByTestId('home-hero-loading')).toBeDefined();
    expect(screen.queryByTestId('fill-hero-card')).toBeNull();
    const analyses = bridgeQueryCalls.filter((call) => call.requestType === 'smart-action:analyze');
    expect(analyses.every((call) => call.skip)).toBe(true);
  });
});

/*
 * Home words the side panel's and Organizations' acts from its own namespace,
 * since a page loads no other page's English: the same words, kept the same
 * in every language, so one act keeps one name.
 */
describe('Home and the side panel say one act in one set of words', () => {
  const LOCALES = { en, fr, de, es, 'pt-BR': ptBR, ja } as const;

  it.each(Object.entries(LOCALES))('in %s', (_locale, catalogue) => {
    expect(catalogue.home.fillOrg).toBe(catalogue.sidePanel.fillOrg);
    expect(catalogue.home.fillOrgAction).toBe(catalogue.sidePanel.fillOrgAction);
    expect(catalogue.home.fillOrgDesc).toBe(catalogue.sidePanel.fillOrgDesc);
    expect(catalogue.home.importFromCli).toBe(catalogue.auth.sfdxImport);
    expect(catalogue.home.importFromCli).toBe(catalogue.sidePanel.firstOrg.import);
    expect(catalogue.home.loginWeb).toBe(catalogue.auth.oauthWeb);
    expect(catalogue.home.loginWeb).toBe(catalogue.sidePanel.firstOrg.loginWeb);
  });
});

/*
 * Home's hero names the step a recovery is at from its own namespace, since
 * Home loads no other page's words: the step the page lists, by the same
 * name, in every language, so "Next step: …" points at a row the page has.
 */
describe('Home names the next step of Back into service as the page names it', () => {
  const LOCALES = { en, fr, de, es, 'pt-BR': ptBR, ja } as const;

  it.each(Object.entries(LOCALES))('in %s', (_locale, catalogue) => {
    expect(catalogue.home.afterRefresh.step).toEqual(catalogue.recovery.step);
    // Positive control: the ten steps are there to compare.
    expect(Object.keys(catalogue.recovery.step)).toHaveLength(10);
  });
});

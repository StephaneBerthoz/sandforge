import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import '../../i18n';
import { ForgePage } from './ForgePage';
import { useForgeRunGateStore } from './runGate';

/* ---- Mocks ---- */

let mockPhase = 'input';
/** Where the last run stopped, as the execution screen recorded it. */
let mockStoppedAt: number | null = null;
const mockSetStoppedAt = vi.fn();
/** Whether the run on screen was sent by Clone directly, past Review. */
let mockReviewSkipped = false;

// Only the store stands in: the helpers the screens import with it are its own.
/*
 * The input step's other panels come in chunks of their own
 * (forgeInputPanels.test.tsx); here they are drawn at once.
 */
vi.mock('./forgeInputPanels', async () => ({
  ForgeHistoryPanel: (await import('./ForgeHistoryPanel')).ForgeHistoryPanel,
  ForgeTemplatePanel: (await import('./ForgeTemplatePanel')).ForgeTemplatePanel,
  ForgeAIPanel: (await import('./ForgeAIPanel')).ForgeAIPanel,
}));

vi.mock('../../stores/useForgeStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../stores/useForgeStore')>();
  const defaultState = {
    get phase() {
      return mockPhase;
    },
    get stoppedAt() {
      return mockStoppedAt;
    },
    get reviewSkipped() {
      return mockReviewSkipped;
    },
    setStoppedAt: (...args: unknown[]) => mockSetStoppedAt(...args),
    config: null,
    templates: [],
    graph: null,
    // A discovery under way, for the discovery screen.
    discoveryId: 'wv-discover-1',
    result: null,
    history: [],
    plan: null,
    complianceReport: null,
    metadataDiffs: [],
    anonymizationRules: {
      email: 'fake',
      phone: 'mask',
      name: 'fake',
      address: 'fake',
      ssn_id: 'redact',
      financial: 'hash',
      other: 'nullify',
    },
    setConfig: vi.fn(),
    setPhase: vi.fn(),
    setGraph: vi.fn(),
    updateNodeStatus: vi.fn(),
    toggleNodeIncluded: vi.fn(),
    toggleAnonymizeField: vi.fn(),
    setNodesIncluded: vi.fn(),
    setAnonymizationRule: vi.fn(),
    removeTemplate: vi.fn(),
    addTemplate: vi.fn(),
    updateTemplate: vi.fn(),
    setPlan: vi.fn(),
    setComplianceReport: vi.fn(),
    setMetadataDiffs: vi.fn(),
    logs: [],
    addLog: vi.fn(),
    runError: null,
    runClock: null,
    stopRequestedAt: null,
    runsEnded: 0,
    forgeAgain: vi.fn(),
    reset: vi.fn(),
    fileCopy: { enabled: false, maxFileSizeMB: 10, acceptedAsIs: false },
    setFileCopy: vi.fn(),
    gapReads: {},
    // No clone of the whole org asked for again from its results.
    takeWholeOrgAgain: () => null,
    // No table handed over by Compare's Data section.
    takeHandedOverTable: () => null,
  };

  const store = Object.assign(
    (selector: (state: typeof defaultState) => unknown) => selector(defaultState),
    { getState: () => defaultState },
  );

  return { ...actual, useForgeStore: store };
});

let mockOrgState: Record<string, unknown> = {
  orgs: [{ id: 'org-1', alias: 'Dev' }],
  selectedOrgId: 'org-1',
};

vi.mock('../../stores/useOrgStore', () => ({
  useOrgStore: (selector: (state: Record<string, unknown>) => unknown) => selector(mockOrgState),
}));

const mockNavigate = vi.fn();
vi.mock('../../stores/useAppStore', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ navigate: mockNavigate, currentRoute: 'forge' }),
}));

/* The graph comes in a chunk of its own (lazyGraph.test.tsx); here it is drawn at once. */
vi.mock('../../components/graph/lazyGraph', async () => ({
  LiveGraph: (await import('../../components/graph/LiveGraph')).LiveGraph,
}));

/*
 * The steps past the input come in chunks of their own (forgeSteps.test.tsx);
 * here they are drawn at once, as the page draws them once loaded.
 */
/** The step whose chunk could not be fetched, as on a remote window that dropped. */
let mockUnreadableStep: string | null = null;
const mockPreloadStepsAfter = vi.fn();
vi.mock('./forgeSteps', async () => {
  const { ForgeExecution } = await import('./ForgeExecution');
  const { ForgeReview } = await import('./ForgeReview');
  const unreadable = (step: string): void => {
    if (mockUnreadableStep !== step) return;
    throw new TypeError(
      `Failed to fetch dynamically imported module: https://file+.vscode-resource.vscode-cdn.net/x/assets/chunks/${step}-a1.js`,
    );
  };
  return {
    ForgeDiscovery: (await import('./ForgeDiscovery')).ForgeDiscovery,
    ForgeReview: () => {
      unreadable('ForgeReview');
      return <ForgeReview />;
    },
    ForgeExecution: () => {
      unreadable('ForgeExecution');
      return <ForgeExecution />;
    },
    ForgeResults: (await import('./ForgeResults')).ForgeResults,
    preloadStepsAfter: (phase: string) => mockPreloadStepsAfter(phase),
  };
});

vi.mock('../../components/graph/LiveGraph', () => ({
  LiveGraph: ({ className }: { className?: string }) => (
    <div data-testid="live-graph" className={className}>
      LiveGraph mock
    </div>
  ),
}));

vi.mock('../../components/ui/SplitView', () => ({
  SplitView: ({ left, right }: { left: React.ReactNode; right: React.ReactNode }) => (
    <div data-testid="splitview">
      <div>{left}</div>
      <div>{right}</div>
    </div>
  ),
}));

/* ---- Tests ---- */

/** What scrolls the page: the panel's body. */
const PanelBody = ({ children }: { children: React.ReactNode }) => <main>{children}</main>;

describe('ForgePage', () => {
  beforeEach(() => {
    mockOrgState = { orgs: [{ id: 'org-1', alias: 'Dev' }], selectedOrgId: 'org-1' };
    mockNavigate.mockClear();
  });

  it('should show empty state when no org selected', () => {
    mockOrgState = { orgs: [], selectedOrgId: null };
    render(<ForgePage />);
    expect(screen.getByTestId('empty-state')).toBeDefined();
    expect(screen.getByTestId('illustration-forge')).toBeDefined();
    expect(screen.getByTestId('empty-action-button')).toBeDefined();
  });

  it('should navigate to orgs when empty state CTA clicked', () => {
    mockOrgState = { orgs: [], selectedOrgId: null };
    render(<ForgePage />);
    fireEvent.click(screen.getByTestId('empty-action-button'));
    expect(mockNavigate).toHaveBeenCalledWith('orgs');
  });

  it('should show the record-scoped journey steps in the empty state', () => {
    mockOrgState = { orgs: [], selectedOrgId: null };
    render(<ForgePage />);
    // Titled with the launcher's name, as every module's empty state is.
    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('Forge');
    expect(
      screen.getByText('Copy a real record and everything around it into another org'),
    ).toBeDefined();
    expect(screen.getByTestId('empty-steps')).toBeDefined();
    expect(screen.getByTestId('empty-step-0').textContent).toContain(
      'Connect an org: import it from the Salesforce CLI or log in with your browser',
    );
    expect(screen.getByTestId('empty-step-1').textContent).toContain(
      'Paste a root record ID (e.g. an Account from UAT)',
    );
    expect(screen.getByTestId('empty-step-4').textContent).toContain('IDs are remapped');
  });

  it('should offer the connect CTA when no orgs exist', () => {
    mockOrgState = { orgs: [], selectedOrgId: null };
    render(<ForgePage />);
    expect(screen.getByTestId('empty-action-button').textContent).toBe('Connect an org');
  });

  it('should offer the select CTA when orgs exist but none is selected', () => {
    mockOrgState = { orgs: [{ id: 'org-1', alias: 'Dev' }], selectedOrgId: null };
    render(<ForgePage />);
    expect(screen.getByTestId('empty-action-button').textContent).toBe('Select an Org');
    expect(screen.getByTestId('empty-step-0').textContent).toContain('Select a source org');
  });

  it('stays on screen once the org it opened on is removed, and leaves with the last org', () => {
    const others = [
      { id: 'org-2', alias: 'Uat' },
      { id: 'org-3', alias: 'Qa' },
    ];
    mockOrgState = { orgs: [{ id: 'org-1', alias: 'Dev' }, ...others], selectedOrgId: 'org-1' };
    const { rerender } = render(<ForgePage />);
    mockOrgState = { orgs: others, selectedOrgId: null };
    rerender(<ForgePage />);
    expect(screen.getByTestId('forge-page')).toBeDefined();
    mockOrgState = { orgs: [], selectedOrgId: null };
    rerender(<ForgePage />);
    expect(screen.queryByTestId('forge-page')).toBeNull();
  });

  it('should render with forge-page test id', () => {
    mockPhase = 'input';
    render(<ForgePage />);
    expect(screen.getByTestId('forge-page')).toBeDefined();
  });

  it('should render input phase by default', () => {
    mockPhase = 'input';
    render(<ForgePage />);
    expect(screen.getByTestId('forge-input')).toBeDefined();
  });

  it('should show discovery view when phase is discovery', async () => {
    mockPhase = 'discovery';
    render(<ForgePage />);
    // The mock's discovery has yet to answer, so ForgeDiscovery renders the
    // loading state, once its chunk has come.
    expect(await screen.findByTestId('forge-discovery-loading')).toBeDefined();
  });

  it.each([
    ['input', false],
    ['discovery', false],
    ['review', true],
    ['execution', true],
    ['results', true],
  ])('in the %s phase, shows the ribbon of the two orgs: %s', async (phase, shown) => {
    // The discovery keeps its own pickers: the ribbon comes once they are gone.
    mockPhase = phase as typeof mockPhase;
    render(<ForgePage />);
    if (shown) expect(await screen.findByTestId('org-ribbon')).toBeDefined();
    else expect(screen.queryByTestId('org-ribbon')).toBeNull();
  });

  it.each(['review', 'execution', 'results'])(
    'in the %s phase, names the two orgs over the How to, not under it',
    async (phase) => {
      // Under the How to, the ribbon came some 210 pixels before the run's
      // sentence on a 1280 by 800 panel.
      mockPhase = phase as typeof mockPhase;
      render(<ForgePage />);
      const ribbon = await screen.findByTestId('org-ribbon');
      const howTo = screen.getByTestId('how-to-forge');
      expect(ribbon.compareDocumentPosition(howTo) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
    },
  );

  it.each(['input', 'discovery', 'review', 'execution', 'results'])(
    'in the %s phase, marks it the current step of the run, over the ribbon and the How to',
    async (phase) => {
      // No step was said: from the graph, Review & Execute only opened Review.
      mockPhase = phase as typeof mockPhase;
      mockReviewSkipped = false;
      render(<ForgePage />);
      const steps = screen.getByTestId('forge-phase-steps');
      expect(screen.getByTestId(`forge-phase-step-${phase}`).getAttribute('aria-current')).toBe(
        'step',
      );
      expect(steps.querySelectorAll('[aria-current="step"]')).toHaveLength(1);
      const howTo = screen.getByTestId('how-to-forge');
      expect(steps.compareDocumentPosition(howTo) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
      if (phase === 'input' || phase === 'discovery') return;
      const ribbon = await screen.findByTestId('org-ribbon');
      expect(steps.compareDocumentPosition(ribbon) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
    },
  );

  it('says Review skipped on the steps of a run Clone directly sent', () => {
    mockPhase = 'execution';
    mockReviewSkipped = true;
    try {
      render(<ForgePage />);
      expect(screen.getByTestId('forge-phase-step-review').getAttribute('data-status')).toBe(
        'skipped',
      );
    } finally {
      mockReviewSkipped = false;
    }
  });

  it('draws no steps over the empty state, which has its own', () => {
    mockOrgState = { orgs: [], selectedOrgId: null };
    render(<ForgePage />);
    expect(screen.queryByTestId('forge-phase-steps')).toBeNull();
  });

  it('does not hold a step for the ribbon, whose chunk comes on its own', () => {
    mockPhase = 'review';
    render(<ForgePage />);
    expect(screen.getByTestId('forge-review')).toBeDefined();
  });

  it('should show review view when phase is review', () => {
    mockPhase = 'review';
    render(<ForgePage />);
    expect(screen.getByTestId('forge-review')).toBeDefined();
  });

  it('should show execution view when phase is execution', async () => {
    mockPhase = 'execution';
    render(<ForgePage />);
    expect(await screen.findByTestId('forge-execution')).toBeDefined();
  });

  it('should show results view when phase is results', async () => {
    mockPhase = 'results';
    render(<ForgePage />);
    expect(await screen.findByTestId('forge-results')).toBeDefined();
  });

  describe('a step whose chunk could not be fetched', () => {
    afterEach(() => {
      mockUnreadableStep = null;
    });

    it("says so in the step's place, that the run goes on and where to stop it, the page header up", () => {
      // The execution step's chunk is asked for once the run has started:
      // the page's boundary replaced the whole page, and the run went on
      // writing behind it with neither its progress nor its Abort.
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      mockUnreadableStep = 'ForgeExecution';
      mockPhase = 'execution';
      render(<ForgePage />);

      const failed = screen.getByTestId('forge-step-failed');
      expect(failed.textContent).toContain('This part did not load');
      expect(failed.textContent).toContain('Monitor lists it under Live Operations');
      expect(screen.getByTestId('forge-page')).toBeDefined();
      expect(screen.getByTestId('forge-step-failed-reload')).toBeDefined();
    });

    it('says nothing of a run on a step before it has started', () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      mockUnreadableStep = 'ForgeReview';
      mockPhase = 'review';
      render(<ForgePage />);

      const failed = screen.getByTestId('forge-step-failed');
      expect(failed.textContent).toContain('This part did not load');
      expect(failed.textContent).not.toContain('Live Operations');
    });
  });

  it('fetches the steps the run can reach next while each step is shown', () => {
    mockPreloadStepsAfter.mockClear();
    mockPhase = 'review';
    render(<ForgePage />);

    expect(mockPreloadStepsAfter).toHaveBeenCalledWith('review');
  });

  describe('a stopped run, told to a screen reader', () => {
    beforeEach(() => {
      mockStoppedAt = null;
      mockSetStoppedAt.mockClear();
    });

    it('says where the run stopped, from a region that outlives the screens', () => {
      // A finished run is spoken from the results screen. An aborted one went
      // back to the input screen in the same instant, and nothing said so; the
      // page's region says it whichever screen shows.
      mockPhase = 'input';
      mockStoppedAt = 75;
      render(<ForgePage />);

      const region = screen.getByTestId('forge-run-stopped-status');
      expect(region.getAttribute('role')).toBe('status');
      expect(region.textContent).toBe('Forge stopped at 75%.');
    });

    it('says nothing while no run has stopped', () => {
      mockPhase = 'input';
      render(<ForgePage />);
      expect(screen.getByTestId('forge-run-stopped-status').textContent).toBe('');
    });

    it('forgets the stopped run when the page closes, so coming back does not repeat it', () => {
      mockPhase = 'input';
      mockStoppedAt = 75;
      const { unmount } = render(<ForgePage />);
      unmount();
      expect(mockSetStoppedAt).toHaveBeenCalledWith(null);
    });
  });

  describe('from one phase to the next', () => {
    it('hands the phase drawn the focus the button that moved on dropped, named after it', () => {
      mockPhase = 'input';
      const { rerender } = render(<ForgePage />);
      // The first draw leaves the focus where it was.
      expect(document.activeElement).toBe(document.body);

      mockPhase = 'discovery';
      rerender(<ForgePage />);
      const phase = screen.getByRole('group', { name: 'Graph discovery' });
      expect(document.activeElement).toBe(phase);
      expect(phase).toBe(screen.getByTestId('forge-phase'));
    });

    it.each(['input', 'discovery'])(
      'opens Review at its top from the step %s, scrolled down',
      async (before) => {
        mockPhase = before;
        const { rerender } = render(<ForgePage />, { wrapper: PanelBody });
        const panel = screen.getByRole('main');
        panel.scrollTop = 300;

        mockPhase = 'review';
        rerender(<ForgePage />);
        await screen.findByTestId('forge-review');
        expect(panel.scrollTop).toBe(0);
      },
    );

    it('keeps the scroll of Review as its run starts, and as the run gives Review back', async () => {
      mockPhase = 'discovery';
      const { rerender } = render(<ForgePage />, { wrapper: PanelBody });
      mockPhase = 'review';
      rerender(<ForgePage />);
      await screen.findByTestId('forge-review');
      const panel = screen.getByRole('main');
      panel.scrollTop = 300;

      mockPhase = 'execution';
      rerender(<ForgePage />);
      await screen.findByTestId('forge-execution');
      expect(panel.scrollTop).toBe(300);

      mockPhase = 'review';
      rerender(<ForgePage />);
      await screen.findByTestId('forge-review');
      expect(panel.scrollTop).toBe(300);
    });

    it('leaves the focus on a control outside the page', () => {
      mockPhase = 'input';
      const { rerender } = render(
        <>
          <button data-testid="outside">outside</button>
          <ForgePage />
        </>,
      );
      screen.getByTestId('outside').focus();
      mockPhase = 'discovery';
      rerender(
        <>
          <button data-testid="outside">outside</button>
          <ForgePage />
        </>,
      );
      expect(document.activeElement).toBe(screen.getByTestId('outside'));
    });

    it('leaves the focus on the notice of a run stopped at its gate, back on Review, not on the phase', async () => {
      // The page hands the phase drawn the focus in its own effect; the notice
      // takes it a frame later, from inside the page, once Review is drawn.
      const scrollIntoView = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = vi.fn();
      try {
        act(() => useForgeRunGateStore.getState().clear());
        mockPhase = 'execution';
        const { rerender } = render(<ForgePage />);
        await screen.findByTestId('forge-execution');

        act(() => useForgeRunGateStore.getState().setStop({ code: 'STORAGE_EXCEEDED' }));
        mockPhase = 'review';
        rerender(<ForgePage />);

        const notice = await screen.findByTestId('forge-run-gate-notice');
        await waitFor(() => expect(document.activeElement).toBe(notice));
        expect(screen.getByTestId('forge-phase').contains(notice)).toBe(true);
      } finally {
        Element.prototype.scrollIntoView = scrollIntoView;
        act(() => useForgeRunGateStore.getState().clear());
      }
    });
  });
});

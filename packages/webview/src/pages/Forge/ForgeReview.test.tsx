import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen, fireEvent, act, within } from '@testing-library/react';
import '../../i18n';
import { ForgeReview } from './ForgeReview';
import type { ForgeGraphNode, ForgeGraph } from '../../stores/useForgeStore';
import { FORGE_GRAPH_MAX_OBJECTS, useForgeViewStore } from '../../stores/useForgeViewStore';
import type { MetadataDiffEntry } from '../../stores/useForgeStore';
import type {
  ForgeAnonymizationCategory,
  AnonymizationMethod,
  ForgeDefaultValue,
  ForgeGap,
  ForgeGapSource,
  SalesforceOrg,
} from '@sandforge/shared';
import { useForgeRunGateStore } from './runGate';
import { useOrgStore } from '../../stores/useOrgStore';
import { nextScreenTakesTheKeyboard, pressFromTheKeyboard } from '../../test/keyboardFocus';
import { CERTIFICATE_REFUSED, CERTIFICATE_REFUSED_SAID } from '../../test/orgNotReached';

/* ---- Mocks ---- */

const mockSetPhase = vi.fn();
const mockToggleNodeIncluded = vi.fn();
const mockSendBridgeMessage = vi.fn();
const mockSetExecutionRequestId = vi.fn();
const mockSetMetadataDiffs = vi.fn();
const mockSetGaps = vi.fn();
const mockMarkSimulation = vi.fn();
const mockSetAnonymizePII = vi.fn();

vi.mock('../../bridge/sendBridgeMessage', () => ({
  sendBridgeMessage: (...args: unknown[]) => mockSendBridgeMessage(...args),
  postEnvelopedMessage: vi.fn(),
}));

function makeNode(overrides: Partial<ForgeGraphNode> = {}): ForgeGraphNode {
  return {
    objectApiName: 'Account',
    recordCount: 100,
    fieldCount: 20,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 0,
    estimatedSizeMB: 0,
    estimatedApiCalls: 0,
    batchStrategy: 'auto',
    ...overrides,
  };
}

const defaultGraph: ForgeGraph = {
  nodes: [
    makeNode({ objectApiName: 'Account', piiFields: ['Email'], anonymizeFields: ['Email'] }),
    makeNode({
      objectApiName: 'Contact',
      piiFields: ['Phone', 'FirstName'],
      anonymizeFields: ['Phone', 'FirstName'],
    }),
  ],
  edges: [],
  totalRecords: 200,
  estimatedSizeMB: 2,
  estimatedDurationSeconds: 10,
  // Read already: a graph that was not makes Review read the source org's
  // classification of its fields as it opens, and hold the run meanwhile.
  classification: { requests: 2, refused: [] },
};

/** Only the ForgeConfig fields ForgeReview reads. */
interface MockConfig {
  anonymizePII: boolean;
  sourceOrgId: string;
  targetOrgId: string;
  applyAssignmentRules?: boolean;
  defaultValues?: ForgeDefaultValue[];
  maxRecordsPerObject?: number;
  objectSoqlFilters?: Record<string, string>;
  inputMode?: 'record' | 'org';
  depth?: 'all';
  recordId?: string;
  keepContactPoints?: boolean;
  /** A sample of the whole org rather than every record. */
  sample?: Record<string, unknown>;
}

const defaultConfig: MockConfig = {
  anonymizePII: true,
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
};

let mockGraph: ForgeGraph | null = defaultGraph;
let mockConfig: MockConfig | null = { ...defaultConfig };
let mockMetadataDiffs: MetadataDiffEntry[] = [];
/** The gaps the reads found, by read. */
let mockGaps: Record<ForgeGapSource, ForgeGap[]> = { metadata: [], simulation: [], rehearsal: [] };
/** The file choice Review holds. */
const NO_FILES = { enabled: false, maxFileSizeMB: 10, acceptedAsIs: false };
let mockFileCopy = { ...NO_FILES };
/** Why the plan could not be made, as the store holds it. */
let mockPlanError: string | null = null;
/** The template whose fields the run set aside, as the store names it. */
let mockTemplateSetAside: string | null = null;
/** Review's box that mutes the target's automation, as the store holds it. */
let mockMuteAutomation = false;
const mockSetMuteAutomation = vi.fn((mute: boolean) => {
  mockMuteAutomation = mute;
});
const mockAnonymizationRules: Record<ForgeAnonymizationCategory, AnonymizationMethod> = {
  email: 'fake',
  phone: 'mask',
  name: 'fake',
  address: 'fake',
  ssn_id: 'redact',
  financial: 'hash',
  other: 'nullify',
};

vi.mock('../../stores/useForgeStore', () => {
  const defaultState = {
    get graph() {
      return mockGraph;
    },
    get config() {
      return mockConfig;
    },
    get metadataDiffs() {
      return mockMetadataDiffs;
    },
    get gaps() {
      return mockGaps;
    },
    gapReads: {},
    get anonymizationRules() {
      return mockAnonymizationRules;
    },
    get fileCopy() {
      return mockFileCopy;
    },
    setFileCopy: vi.fn(),
    get muteAutomation() {
      return mockMuteAutomation;
    },
    setMuteAutomation: (mute: boolean) => mockSetMuteAutomation(mute),
    plan: null,
    // Asked for by the input step: what Review asks of it has its own test (forgePlanRequest).
    planAsked: { requestId: 'plan-1', readsFirst: false },
    awaitPlan: vi.fn(),
    complianceReport: null,
    setPhase: (...args: unknown[]) => mockSetPhase(...args),
    setExecutionRequestId: (...args: unknown[]) => mockSetExecutionRequestId(...args),
    markSimulation: () => mockMarkSimulation(),
    resetNodeStatuses: vi.fn(),
    toggleNodeIncluded: (...args: unknown[]) => mockToggleNodeIncluded(...args),
    get planError() {
      return mockPlanError;
    },
    setMetadataDiffs: (...args: unknown[]) => mockSetMetadataDiffs(...args),
    setGaps: (...args: unknown[]) => mockSetGaps(...args),
    setAnonymizationRule: vi.fn(),
    setAnonymizePII: (...args: unknown[]) => mockSetAnonymizePII(...args),
    applyOrgClassification: vi.fn(),
    get templateSetAside() {
      return mockTemplateSetAside;
    },
    anonymizationPresetId: '',
    setAnonymizationPresetId: vi.fn(),
    applyAnonymizationPreset: vi.fn(),
  };

  const store = Object.assign(
    (selector: (state: typeof defaultState) => unknown) => selector(defaultState),
    { getState: () => defaultState },
  );
  return { useForgeStore: store };
});

// The tab reads fields and users through the bridge; its own test answers them.
vi.mock('./ReviewControlsTab', () => ({
  ReviewControlsTab: () => <div data-testid="review-controls-tab" />,
  ReviewCheckpointFirst: () => <div data-testid="controls-checkpoint-first" />,
}));

/* The graph comes in a chunk of its own (lazyGraph.test.tsx); here it is drawn at once. */
vi.mock('../../components/graph/lazyGraph', async () => ({
  LiveGraph: (await import('../../components/graph/LiveGraph')).LiveGraph,
}));

vi.mock('../../components/graph/LiveGraph', () => ({
  LiveGraph: ({
    onIncludeToggle,
    highlighted,
    focus,
  }: {
    onIncludeToggle?: (name: string) => void;
    highlighted?: ReadonlySet<string>;
    focus?: string | null;
  }) => (
    <div
      data-testid="live-graph"
      data-highlighted={[...(highlighted ?? [])].join(',')}
      data-focus={focus ?? ''}
    >
      <button data-testid="mock-toggle-Account" onClick={() => onIncludeToggle?.('Account')}>
        Toggle Account
      </button>
    </div>
  ),
}));

/* ---- Tests ---- */

describe('ForgeReview', () => {
  beforeEach(() => {
    mockSetPhase.mockClear();
    mockToggleNodeIncluded.mockClear();
    // Reset, not cleared: a test may give the requests an id to answer.
    mockSendBridgeMessage.mockReset();
    mockSetGaps.mockClear();
    mockPlanError = null;
    mockTemplateSetAside = null;
    mockMarkSimulation.mockClear();
    mockSetMetadataDiffs.mockClear();
    mockSetAnonymizePII.mockClear();
    // jsdom has no modal dialog: what Execute asks opens as one.
    HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    });
    mockGraph = defaultGraph;
    mockConfig = { ...defaultConfig };
    mockMetadataDiffs = [];
    mockFileCopy = { ...NO_FILES };
    mockMuteAutomation = false;
    mockSetMuteAutomation.mockClear();
    useForgeViewStore.setState({ setting: 'auto', choice: null, choiceOnLarge: false });
    mockGaps = { metadata: [], simulation: [], rehearsal: [] };
  });

  /** Deliver an extension -> webview message the way the real bus does. */
  function sendFromExtension(type: string, payload: Record<string, unknown>): void {
    // act(): the listener sets React state, so the re-render has to be
    // flushed before asserting on the DOM.
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type, id: `resp-${type}`, timestamp: Date.now(), payload },
          origin: '',
        }),
      );
    });
  }

  it('should render with data-testid="forge-review"', () => {
    render(<ForgeReview />);
    expect(screen.getByTestId('forge-review')).toBeDefined();
  });

  it("lists Gaps, Plan, Personal data, Metadata and Automation, Controls in the run's column", () => {
    render(<ForgeReview />);
    const rows = [...screen.getByTestId('review-tabs').querySelectorAll('button[aria-expanded]')];
    expect(rows.map((row) => row.id)).toEqual([
      'tab-gaps',
      'tab-plan',
      'tab-anonymization',
      'tab-metadata',
      'tab-automation',
    ]);
    expect(screen.getByTestId('tab-anonymization').textContent).toContain('Personal data');
    expect(
      within(screen.getByTestId('review-run-column')).getByTestId('tab-controls'),
    ).toBeDefined();
  });

  it('marks in the graph the objects its search matches, and brings one into view', () => {
    render(<ForgeReview />);
    fireEvent.click(screen.getByTestId('tab-plan'));
    fireEvent.change(screen.getByTestId('review-graph-search-input'), {
      target: { value: 'acc' },
    });

    expect(screen.getByTestId('live-graph').getAttribute('data-highlighted')).toBe('Account');
    fireEvent.click(screen.getByTestId('review-graph-show'));
    expect(screen.getByTestId('live-graph').getAttribute('data-focus')).toBe('Account');
  });

  it('is made of buttons that open and close, several at once, not of tabs', () => {
    render(<ForgeReview />);
    expect(screen.queryAllByRole('tab')).toEqual([]);
    const plan = screen.getByTestId('tab-plan');
    const compliance = screen.getByTestId('tab-anonymization');
    expect(plan.tagName).toBe('BUTTON');
    expect(plan.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('plan-loading')).toBeNull();

    fireEvent.click(plan);
    fireEvent.click(compliance);

    expect(plan.getAttribute('aria-expanded')).toBe('true');
    expect(compliance.getAttribute('aria-expanded')).toBe('true');
    // ReviewPlanTab renders plan-loading when plan is null
    expect(screen.getByTestId('plan-loading')).toBeDefined();
    expect(screen.getByTestId('review-compliance-tab')).toBeDefined();

    fireEvent.click(plan);
    expect(plan.getAttribute('aria-expanded')).toBe('false');
    expect(document.getElementById('tabpanel-plan')?.hidden).toBe(true);
    expect(compliance.getAttribute('aria-expanded')).toBe('true');
  });

  it('asks for no more as Review opens than the texts that read as names, the diff, the automation and the gaps', () => {
    // Seven tabs read nothing until opened, the rows no more: Controls'
    // owners, drawn from the start, would read the target's users on every
    // Review.
    render(<ForgeReview />);
    const others = [
      'forge:metadata-diff:request',
      'forge:automation:request',
      'forge:gaps:request',
    ];
    expect(mockSendBridgeMessage.mock.calls.map(([type]) => type)).toEqual([
      'forge:texts-like-names:request',
      ...others,
    ]);
    expect(screen.queryByTestId('review-controls-tab')).toBeNull();

    // A run that does not anonymize has no text to look at.
    cleanup();
    mockSendBridgeMessage.mockClear();
    mockConfig = { ...defaultConfig, anonymizePII: false };
    render(<ForgeReview />);
    expect(mockSendBridgeMessage.mock.calls.map(([type]) => type)).toEqual(others);
  });

  it("reads the source org's classification as a run that anonymizes opens, and holds Execute and Simulate until it answers", () => {
    mockGraph = { ...defaultGraph, classification: undefined };
    render(<ForgeReview />);

    const asked = mockSendBridgeMessage.mock.calls.filter(
      ([type]) => type === 'forge:classification:request',
    );
    expect(asked.map(([, payload]) => payload)).toEqual([
      { sourceOrgId: 'src-org', objects: ['Account', 'Contact'] },
    ]);
    expect(screen.getByTestId('execute-button')).toHaveProperty('disabled', true);
    expect(screen.getByTestId('simulate-button')).toHaveProperty('disabled', true);
    expect(screen.getByTestId('forge-classification-execute-hint').textContent).toBe(
      "The run waits for the source org's classification of its fields, which it anonymizes too.",
    );
    expect(screen.getByTestId('execute-button').getAttribute('aria-describedby') ?? '').toContain(
      'forge-classification-execute-hint',
    );
  });

  it('reads no classification for a run that does not anonymize, nor holds it', () => {
    mockGraph = { ...defaultGraph, classification: undefined };
    mockConfig = { ...defaultConfig, anonymizePII: false };
    render(<ForgeReview />);

    expect(mockSendBridgeMessage.mock.calls.map(([type]) => type)).not.toContain(
      'forge:classification:request',
    );
    expect(screen.getByTestId('execute-button')).toHaveProperty('disabled', false);
    expect(screen.queryByTestId('forge-classification-execute-hint')).toBeNull();
  });

  it('keeps Checkpoint first beside Execute, and opens the controls of the run when asked', () => {
    render(<ForgeReview />);
    const column = within(screen.getByTestId('review-run-column'));
    expect(column.getByTestId('controls-checkpoint-first')).toBeDefined();
    expect(column.getByTestId('execute-button')).toBeDefined();
    expect(column.getByTestId('simulate-button')).toBeDefined();
    expect(column.getByTestId('rehearse-button')).toBeDefined();

    fireEvent.click(screen.getByTestId('tab-controls'));

    expect(column.getByTestId('review-controls-tab')).toBeDefined();
    expect(screen.getByTestId('tab-controls').getAttribute('aria-expanded')).toBe('true');
  });

  it('says on Controls, closed, how many settings it holds', () => {
    mockConfig = {
      ...defaultConfig,
      maxRecordsPerObject: 100,
      objectSoqlFilters: { Account: "Name = 'A'" },
    };
    render(<ForgeReview />);
    expect(screen.getByTestId('review-row-controls-summary').textContent).toBe(
      '2 settings on this run.',
    );
  });

  describe('the run in a sentence', () => {
    beforeEach(() => {
      useOrgStore.setState({
        orgs: [
          { id: 'src-org', alias: 'DevSandbox', username: 'dev@example.com' } as SalesforceOrg,
          { id: 'tgt-org', alias: 'QASandbox', username: 'qa@example.com' } as SalesforceOrg,
        ],
      });
    });

    afterEach(() => {
      useOrgStore.setState({ orgs: [] });
    });

    it('names the records it copies and the two orgs, by their aliases', () => {
      render(<ForgeReview />);
      expect(screen.getByTestId('review-sentence').textContent).toBe(
        'Copy 200 records from DevSandbox into QASandbox.',
      );
      expect(screen.getByTestId('review-sentence').tagName).toBe('H2');
    });

    it('holds to the cap Controls sets beside it, and says the count is a ceiling', () => {
      // A cap set after discovery: the graph still counts 100 of each object.
      mockConfig = { ...defaultConfig, maxRecordsPerObject: 10 };
      render(<ForgeReview />);
      expect(screen.getByTestId('review-sentence').textContent).toBe(
        'Copy at most 20 records from DevSandbox into QASandbox.',
      );
    });

    it("gives no count for a clone of one record, whose counts are the source tables'", () => {
      mockConfig = {
        ...defaultConfig,
        inputMode: 'record',
        recordId: '001000000000001AAA',
      };
      render(<ForgeReview />);
      expect(screen.getByTestId('review-sentence').textContent).toBe(
        'Copy one record and what it reaches in 2 objects, from DevSandbox into QASandbox.',
      );
    });

    it('names the template whose fields the run set aside, when it set some', () => {
      const { unmount } = render(<ForgeReview />);
      expect(screen.queryByTestId('forge-template-set-aside')).toBeNull();
      unmount();

      mockTemplateSetAside = 'Open cases';
      render(<ForgeReview />);
      expect(screen.getByTestId('forge-template-set-aside').textContent).toContain('“Open cases”');
    });

    it('says what is left, and that nothing is written before Execute', () => {
      render(<ForgeReview />);
      // While the gaps are on their way, "nothing to decide" is not known.
      expect(screen.getByTestId('review-left').textContent).toBe(
        'Reading what the target org holds against the rows… Nothing is written until you press Execute Forge.',
      );
    });
  });

  it('says one decision is left, and takes the files for one', () => {
    mockGaps = {
      metadata: [
        {
          id: 'gap-region',
          kind: 'required_field_missing',
          severity: 'blocking',
          source: 'metadata',
          objectApiName: 'Account',
          field: 'Region__c',
          rows: 0,
          decisions: ['set_default'],
        },
      ],
      simulation: [],
      rehearsal: [],
    };
    mockFileCopy = { enabled: true, maxFileSizeMB: 10, acceptedAsIs: false };
    render(<ForgeReview />);
    expect(screen.getByTestId('review-left').textContent).toContain('2 decisions are left.');
  });

  it('should render execute button', () => {
    render(<ForgeReview />);
    expect(screen.getByTestId('execute-button')).toBeDefined();
  });

  it('should call setPhase("discovery") when back button clicked', () => {
    render(<ForgeReview />);
    fireEvent.click(screen.getByTestId('back-button'));
    expect(mockSetPhase).toHaveBeenCalledWith('discovery');
  });

  it('should send forge:execute with the graph and config when execute button clicked', () => {
    mockSendBridgeMessage.mockImplementation((type: unknown) =>
      type === 'forge:execute' ? 'wv-forge-request' : 'wv-other-request',
    );
    render(<ForgeReview />);
    fireEvent.click(screen.getByTestId('execute-button'));
    // The phase switch alone is not the behaviour under test: without this
    // request the extension never starts the run (regression guard for the
    // wiring gap where the button only ever called setPhase).
    expect(mockSendBridgeMessage).toHaveBeenCalledWith('forge:execute', {
      graph: defaultGraph,
      config: mockConfig,
      anonymizationRules: mockAnonymizationRules,
    });
    expect(mockSetPhase).toHaveBeenCalledWith('execution');
    // Mission control reads it to ignore messages answering another run.
    expect(mockSetExecutionRequestId).toHaveBeenCalledWith('wv-forge-request');
  });

  it('simulates the run through the same request, beside Execute, its config asking for a simulation', () => {
    mockSendBridgeMessage.mockImplementation((type: unknown) =>
      type === 'forge:execute' ? 'wv-forge-request' : 'wv-other-request',
    );
    render(<ForgeReview />);

    fireEvent.click(screen.getByTestId('simulate-button'));

    expect(mockSendBridgeMessage).toHaveBeenCalledWith('forge:execute', {
      graph: defaultGraph,
      config: { ...mockConfig, dryRun: true },
      anonymizationRules: mockAnonymizationRules,
    });
    expect(mockMarkSimulation).toHaveBeenCalledTimes(1);
    expect(mockSetPhase).toHaveBeenCalledWith('execution');
    expect(screen.getByTestId('simulate-button').textContent).toBe('Simulate');
  });

  it.each(['execute-button', 'simulate-button'])(
    'hands the keyboard of %s, which goes with Review, to the screen of the run',
    (button) => {
      const { unmount } = render(<ForgeReview />);
      pressFromTheKeyboard(screen.getByTestId(button));
      unmount();
      expect(nextScreenTakesTheKeyboard()).toBe(true);
    },
  );

  it('says under Simulate what it does, and names the button by it', () => {
    // Beside Rehearse, the same outlined button, Simulate said nothing of
    // how the two differ.
    render(<ForgeReview />);
    const caption = screen.getByTestId('forge-simulate-caption');
    expect(caption.textContent).toBe('Checks every record here, sends nothing.');
    expect(screen.getByTestId('simulate-button').getAttribute('aria-describedby')).toBe(caption.id);
    expect(screen.getByTestId('forge-rehearse-caption').textContent).toBe(
      'The target tries a sample, rolled back; costs API calls.',
    );
  });

  it('sends the method chosen for each PII category with the run', () => {
    mockAnonymizationRules.phone = 'redact';
    try {
      render(<ForgeReview />);
      fireEvent.click(screen.getByTestId('execute-button'));

      const [, payload] = mockSendBridgeMessage.mock.calls.find(
        ([type]) => type === 'forge:execute',
      ) as [string, { anonymizationRules: Record<string, string> }];
      expect(payload.anonymizationRules.phone).toBe('redact');
    } finally {
      mockAnonymizationRules.phone = 'mask';
    }
  });

  // Which forgets it there: useForgeRunGateStore.test.ts, on the store itself.
  it('says why the last run stopped at its gate, and hands the next run to the store', () => {
    mockSetExecutionRequestId.mockClear();
    act(() => useForgeRunGateStore.getState().setStop({ code: 'WRITE_DECLINED' }));
    render(<ForgeReview />);

    expect(screen.getByTestId('forge-run-gate-notice').textContent).toContain(
      'You cancelled the run before it wrote anything.',
    );

    fireEvent.click(screen.getByTestId('execute-button'));

    expect(mockSetExecutionRequestId).toHaveBeenCalledTimes(1);
    act(() => useForgeRunGateStore.getState().clear());
    expect(screen.queryByTestId('forge-run-gate-notice')).toBeNull();
  });

  it('says before the run what the objects the user left out cost it', () => {
    mockGraph = {
      ...defaultGraph,
      nodes: [
        makeNode({ objectApiName: 'Opportunity' }),
        makeNode({ objectApiName: 'OpportunityLineItem', level: 1 }),
        makeNode({
          objectApiName: 'PricebookEntry',
          level: 2,
          included: false,
          leftOutByUser: true,
        }),
      ],
      edges: [
        {
          sourceObject: 'PricebookEntry',
          targetObject: 'OpportunityLineItem',
          relationshipName: 'PricebookEntry',
          type: 'lookup',
          required: true,
        },
      ],
    };
    render(<ForgeReview />);

    expect(screen.getByTestId('forge-left-out-cost-row').textContent).toBe(
      'OpportunityLineItem: records that need a record of PricebookEntry are not written, unless the target already holds it.',
    );
  });

  it('says nothing of a cost while the user left nothing out', () => {
    render(<ForgeReview />);
    expect(screen.queryByTestId('forge-left-out-cost')).toBeNull();
  });

  it('says what its discovery sent each org before any row was read, and nothing of a graph that sent none', () => {
    mockGraph = { ...defaultGraph, discoveryRequests: { source: 12, target: 0 } };
    const { unmount } = render(<ForgeReview />);
    expect(screen.getByTestId('review-discovery-cost').textContent).toMatch(
      /^Discovery sent 12 API requests, before any row was read: 12 to .+, 0 to .+\.$/,
    );
    unmount();

    mockGraph = defaultGraph;
    render(<ForgeReview />);
    expect(screen.queryByTestId('review-discovery-cost')).toBeNull();
  });

  it('should not send forge:execute when the graph is missing', () => {
    mockGraph = null;
    render(<ForgeReview />);
    fireEvent.click(screen.getByTestId('execute-button'));
    expect(mockSendBridgeMessage).not.toHaveBeenCalled();
    expect(mockSetPhase).not.toHaveBeenCalledWith('execution');
  });

  describe('the graph or its table', () => {
    /** A graph of `count` objects, as a wide discovery answers. */
    function graphOf(count: number): ForgeGraph {
      return {
        ...defaultGraph,
        nodes: Array.from({ length: count }, (_, i) =>
          makeNode({ objectApiName: `Object${String(i)}__c` }),
        ),
      };
    }

    it('draws nothing, and fetches nothing, until the Plan row is opened', () => {
      render(<ForgeReview />);
      expect(screen.queryByTestId('live-graph')).toBeNull();
      expect(screen.queryByTestId('forge-view-graph')).toBeNull();

      fireEvent.click(screen.getByTestId('tab-plan'));
      expect(screen.getByTestId('live-graph')).toBeDefined();
      expect(screen.getByTestId('forge-view-graph')).toBeDefined();

      // Closed, the graph goes: React Flow measures nothing in a hidden box.
      fireEvent.click(screen.getByTestId('tab-plan'));
      expect(screen.queryByTestId('live-graph')).toBeNull();
    });

    it('lists a graph of more objects than auto draws, each box leaving out its own object', () => {
      mockGraph = graphOf(FORGE_GRAPH_MAX_OBJECTS + 1);
      render(<ForgeReview />);
      fireEvent.click(screen.getByTestId('tab-plan'));

      expect(screen.getByTestId('forge-table-view')).toBeDefined();
      expect(screen.queryByTestId('live-graph')).toBeNull();
      expect(screen.getAllByTestId('forge-table-row')).toHaveLength(FORGE_GRAPH_MAX_OBJECTS + 1);

      fireEvent.click(screen.getByTestId('forge-table-include-Object3__c'));
      expect(mockToggleNodeIncluded).toHaveBeenCalledWith('Object3__c');
    });

    it('draws a graph of that many objects, and follows the setting and the switch', () => {
      mockGraph = graphOf(FORGE_GRAPH_MAX_OBJECTS);
      const { unmount } = render(<ForgeReview />);
      fireEvent.click(screen.getByTestId('tab-plan'));
      expect(screen.getByTestId('live-graph')).toBeDefined();
      unmount();

      useForgeViewStore.getState().adoptSetting('table');
      render(<ForgeReview />);
      fireEvent.click(screen.getByTestId('tab-plan'));
      expect(screen.getByTestId('forge-table-view')).toBeDefined();

      fireEvent.click(screen.getByTestId('forge-view-graph'));
      expect(screen.getByTestId('live-graph')).toBeDefined();
      expect(useForgeViewStore.getState().choice).toBe('graph');
    });
  });

  describe('the files of the cloned records', () => {
    /** What the run was sent, once Execute was clicked. */
    function executePayload(): Record<string, unknown> | undefined {
      const call = mockSendBridgeMessage.mock.calls.find(([type]) => type === 'forge:execute');
      return call?.[1] as Record<string, unknown> | undefined;
    }

    it('offers the choice with the run, off', () => {
      render(<ForgeReview />);

      expect(screen.getByTestId('forge-files-toggle')).toHaveProperty('checked', false);
      fireEvent.click(screen.getByTestId('execute-button'));
      expect(executePayload()).not.toHaveProperty('files');
    });

    it('sends the size and the acceptance with a run that copies files', () => {
      mockConfig = { ...defaultConfig, anonymizePII: false };
      mockFileCopy = { enabled: true, maxFileSizeMB: 4, acceptedAsIs: false };
      render(<ForgeReview />);

      fireEvent.click(screen.getByTestId('execute-button'));

      expect(executePayload()?.files).toEqual({ maxFileSizeMB: 4, acceptedAsIs: false });
    });

    it('holds Execute while the run anonymizes and the files were not accepted as they are', () => {
      mockFileCopy = { enabled: true, maxFileSizeMB: 10, acceptedAsIs: false };
      render(<ForgeReview />);

      const execute = screen.getByTestId('execute-button');
      expect(execute).toHaveProperty('disabled', true);
      expect(execute.getAttribute('aria-describedby')).toBe('forge-files-execute-hint');
      expect(screen.getByTestId('forge-files-execute-hint').textContent).toContain(
        'copied as they are',
      );
      fireEvent.click(execute);
      expect(executePayload()).toBeUndefined();
    });

    it('lets a run that anonymizes go once the files were accepted as they are', () => {
      mockFileCopy = { enabled: true, maxFileSizeMB: 10, acceptedAsIs: true };
      render(<ForgeReview />);

      fireEvent.click(screen.getByTestId('execute-button'));

      expect(executePayload()?.files).toEqual({ maxFileSizeMB: 10, acceptedAsIs: true });
      expect(screen.queryByTestId('forge-files-execute-hint')).toBeNull();
    });
  });

  describe('plan', () => {
    // The plan and why it could not be made are taken by the store, whatever
    // screen is drawn (useForgeStore.test.ts): the input step asks for the
    // plan before this screen's chunk has loaded.
    it('says why the plan could not be made instead of loading forever', () => {
      mockPlanError = 'Describe failed on Account';
      render(<ForgeReview />);
      expect(screen.getByTestId('review-row-plan-state').textContent).toBe('Failed');
      fireEvent.click(screen.getByTestId('tab-plan'));

      expect(screen.getByTestId('plan-error').textContent).toContain('Describe failed on Account');
      expect(screen.queryByTestId('plan-loading')).toBeNull();
    });
  });

  describe('metadata-diff channel', () => {
    /** The metadata-diff requests recorded on the mocked transport. */
    function diffRequests(): unknown[][] {
      return mockSendBridgeMessage.mock.calls.filter(
        (call) => call[0] === 'forge:metadata-diff:request',
      );
    }

    it('should request the diff on mount with the org ids and graph objects', () => {
      render(<ForgeReview />);
      // The channel was routed and implemented on the extension side but never
      // sent, so metadataDiffs had no writer at all.
      expect(mockSendBridgeMessage).toHaveBeenCalledWith('forge:metadata-diff:request', {
        sourceOrgId: 'src-org',
        targetOrgId: 'tgt-org',
        objectApiNames: ['Account', 'Contact'],
      });
    });

    it('should request the diff only once when the graph identity changes', () => {
      const { rerender } = render(<ForgeReview />);
      // Toggling a node replaces the graph object in the store, which is a
      // dependency of the request effect. The handler emits an
      // operation:started per request, so every toggle would otherwise push a
      // phantom operation into the activity feed.
      mockGraph = { ...defaultGraph, nodes: [...defaultGraph.nodes] };
      rerender(<ForgeReview />);
      mockGraph = { ...defaultGraph, nodes: [...defaultGraph.nodes] };
      rerender(<ForgeReview />);

      expect(diffRequests()).toHaveLength(1);
    });

    it('should cap the requested objects at the 100 the extension schema accepts', () => {
      mockGraph = {
        ...defaultGraph,
        nodes: Array.from({ length: 120 }, (_, i) => makeNode({ objectApiName: `Obj${i}__c` })),
      };
      render(<ForgeReview />);

      const payload = diffRequests()[0][1] as { objectApiNames: string[] };
      expect(payload.objectApiNames).toHaveLength(100);
    });

    it('should not request the diff when the config is missing', () => {
      mockConfig = null;
      render(<ForgeReview />);
      expect(diffRequests()).toHaveLength(0);
    });

    it('should store the diffs when forge:metadata-diff:response arrives', () => {
      render(<ForgeReview />);
      const diffs = [
        {
          objectApiName: 'Account',
          fieldApiName: 'CustomField__c',
          issue: 'missing',
          severity: 'error',
          details: 'Field does not exist in target org',
        },
      ];
      sendFromExtension('forge:metadata-diff:response', { diffs });

      expect(mockSetMetadataDiffs).toHaveBeenCalledWith(diffs);
    });

    it('should show the metadata tab as pending until the response lands', () => {
      render(<ForgeReview />);
      expect(screen.getByTestId('review-row-metadata-state').textContent).toBe('Working…');
      fireEvent.click(screen.getByTestId('tab-metadata'));
      // An empty diff list means "not compared yet" while the request is in
      // flight; "no differences" there would be a lie.
      expect(screen.getByTestId('metadata-loading')).toBeDefined();
      expect(screen.queryByTestId('no-diffs')).toBeNull();

      sendFromExtension('forge:metadata-diff:response', { diffs: [] });
      expect(screen.getByTestId('no-diffs')).toBeDefined();
      expect(screen.getByTestId('review-row-metadata-state').textContent).toBe('Ready');
    });

    // Read by a user without View All Data, the source gave what that user
    // sees, and discovery's counts and the run's copy read as the whole.
    it('says under what discovery counted that the source is read as a user without View All Data, once the comparison lands', () => {
      render(<ForgeReview />);
      expect(screen.queryByTestId('review-read-as')).toBeNull();

      sendFromExtension('forge:metadata-diff:response', {
        diffs: [],
        readAs: { viewAllData: false },
      });

      const note = screen.getByTestId('review-read-as');
      expect(note.getAttribute('role')).toBe('note');
      expect(note.textContent).toMatch(
        /^The user SandForge reads .+ as has no View All Data: what that user cannot see is neither counted nor copied\.$/,
      );
    });

    it('says permissions not read of a source whose read was refused, and nothing of one read with View All Data', () => {
      const { unmount } = render(<ForgeReview />);
      sendFromExtension('forge:metadata-diff:response', {
        diffs: [],
        readAs: { unread: 'INVALID_TYPE: UserPermissionAccess' },
      });
      expect(screen.getByTestId('review-read-as').textContent).toContain(
        '(INVALID_TYPE: UserPermissionAccess)',
      );
      unmount();

      render(<ForgeReview />);
      sendFromExtension('forge:metadata-diff:response', {
        diffs: [],
        readAs: { viewAllData: true },
      });
      expect(screen.queryByTestId('review-read-as')).toBeNull();
    });

    // Sent with the comparison's answer alone, the note was lost to a
    // comparison that failed, its time run out on a large graph.
    it('says how the source is read when the comparison fails, the note sent with the error', () => {
      render(<ForgeReview />);
      sendFromExtension('forge:metadata-diff:error', {
        message: 'forge:metadata-diff timed out after 60000ms',
        code: 'TIMEOUT',
        readAs: { viewAllData: false },
      });

      expect(screen.getByTestId('review-read-as').textContent).toMatch(
        /^The user SandForge reads .+ as has no View All Data/,
      );
    });

    it('says on the Metadata row what the comparison sent each org beside the describes', () => {
      render(<ForgeReview />);
      fireEvent.click(screen.getByTestId('tab-metadata'));
      sendFromExtension('forge:metadata-diff:response', {
        diffs: [],
        readAs: { viewAllData: true },
        requests: { source: 1, target: 20 },
      });

      expect(screen.getByTestId('metadata-requests').textContent).toBe(
        'Sent 21 requests beside the describes: 20 to the target org, for the fields its describe leaves out (FieldDefinition) and who may create an object the user the clone writes as may not (EntityDefinition), and 1 to the source org, for View All Data.',
      );
    });

    it('says under the error what the comparison had sent by then, never what an earlier one sent', () => {
      // A comparison that failed or ran out of time said nothing of the
      // composites it had sent; compared again, it must not show the last
      // answer's count under its error.
      render(<ForgeReview />);
      fireEvent.click(screen.getByTestId('tab-metadata'));
      sendFromExtension('forge:metadata-diff:response', {
        diffs: [],
        readAs: { viewAllData: true },
        requests: { source: 1, target: 20 },
      });
      sendFromExtension('forge:metadata-diff:error', {
        message: 'forge:metadata-diff timed out after 60000ms',
        code: 'TIMEOUT',
        readAs: { viewAllData: true },
        requests: { source: 1, target: 3 },
      });

      expect(screen.getByTestId('metadata-error').textContent).toBe(
        'forge:metadata-diff timed out after 60000ms',
      );
      expect(screen.getByTestId('metadata-requests').textContent).toMatch(
        /^Sent 4 requests beside the describes: 3 to the target org, /,
      );

      sendFromExtension('forge:metadata-diff:error', {
        message: 'Metadata diff service not configured',
        code: 'NOT_INITIALIZED',
      });
      expect(screen.queryByTestId('metadata-requests')).toBeNull();
    });

    it('should surface forge:metadata-diff:error instead of loading forever', () => {
      render(<ForgeReview />);
      fireEvent.click(screen.getByTestId('tab-metadata'));
      sendFromExtension('forge:metadata-diff:error', {
        message: 'Metadata diff service not configured',
      });

      expect(screen.getByTestId('metadata-error').textContent).toContain(
        'Metadata diff service not configured',
      );
      expect(screen.queryByTestId('metadata-loading')).toBeNull();
    });

    it('says in the words of the page that a certificate kept the comparison from an org', () => {
      render(<ForgeReview />);
      fireEvent.click(screen.getByTestId('tab-metadata'));
      sendFromExtension('forge:metadata-diff:error', CERTIFICATE_REFUSED);

      const said = screen.getByTestId('metadata-error').textContent;
      expect(said).toContain(CERTIFICATE_REFUSED_SAID);
      expect(said).not.toContain('was not reached');
    });
  });

  describe('gaps channel', () => {
    /** The gaps requests recorded on the mocked transport. */
    function gapsRequests(): unknown[][] {
      return mockSendBridgeMessage.mock.calls.filter((call) => call[0] === 'forge:gaps:request');
    }

    it('asks, as Review opens, what the target holds against the rows, with the graph and the config', () => {
      mockSendBridgeMessage.mockReturnValue('gaps-request-1');
      render(<ForgeReview />);
      expect(gapsRequests()).toEqual([
        ['forge:gaps:request', { graph: defaultGraph, config: defaultConfig }],
      ]);
      expect(screen.getByTestId('review-row-gaps-summary').textContent).toBe(
        'Reading what the target org holds against the rows…',
      );
      fireEvent.click(screen.getByTestId('tab-gaps'));
      expect(screen.getByTestId('forge-gaps-read').textContent).toBe(
        'Reading what the target org holds against the rows…',
      );
    });

    it('asks it once, however often the graph changes, and keeps the answer as the metadata gaps', () => {
      mockSendBridgeMessage.mockReturnValue('gaps-request-1');
      const { rerender } = render(<ForgeReview />);
      mockGraph = { ...defaultGraph, nodes: [...defaultGraph.nodes] };
      rerender(<ForgeReview />);
      expect(gapsRequests()).toHaveLength(1);

      const gaps = { gaps: [], unread: [], requests: 5 };
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              type: 'forge:gaps:response',
              id: 'resp-gaps',
              timestamp: Date.now(),
              correlationId: 'gaps-request-1',
              payload: { gaps },
            },
            origin: '',
          }),
        );
      });
      expect(mockSetGaps).toHaveBeenCalledWith('metadata', [], []);
      fireEvent.click(screen.getByTestId('tab-gaps'));
      expect(screen.getByTestId('forge-gaps-read-found').textContent).toBe(
        "0 gaps read from the target org's metadata. Read in 5 requests to the target org.",
      );
    });

    it('says what the read found and cost under the gaps, which come first', () => {
      // Over the gaps, its line pushed the decision down the row.
      render(<ForgeReview />);
      fireEvent.click(screen.getByTestId('tab-gaps'));
      const read = screen.getByTestId('forge-gaps-read');
      const tab = screen.getByTestId('review-gaps-tab');
      expect(tab.compareDocumentPosition(read) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    describe('read again from the Gaps tab', () => {
      // The tab showed what Review read as it opened: a validation rule's
      // bypass, assigned with the command the tab copied, showed as not held
      // until Review was opened again.
      const RULE: ForgeGap = {
        id: 'validation_rule|Contact|Email||Email_Required',
        kind: 'validation_rule',
        severity: 'warning',
        source: 'metadata',
        objectApiName: 'Contact',
        field: 'Email',
        value: 'Email_Required',
        rows: 0,
        detail: {
          rule: 'Email_Required',
          bypasses: ['$Permission.Bypass_VR'],
          assign: ['Bypass_VR=Bypass'],
        },
        decisions: ['leave_empty', 'ignore'],
      };
      const HELD: ForgeGap = {
        ...RULE,
        severity: 'info',
        detail: {
          rule: 'Email_Required',
          bypasses: ['$Permission.Bypass_VR'],
          heldBypasses: ['Bypass_VR'],
        },
      };

      /** Answer the gaps request sent under `correlationId`. */
      function answerGaps(correlationId: string, gaps: ForgeGap[]): void {
        act(() => {
          window.dispatchEvent(
            new MessageEvent('message', {
              data: {
                type: 'forge:gaps:response',
                id: `resp-${correlationId}`,
                timestamp: Date.now(),
                correlationId,
                payload: { gaps: { gaps, unread: [], requests: 3 } },
              },
              origin: '',
            }),
          );
        });
      }

      beforeEach(() => {
        useOrgStore.setState({
          orgs: [{ id: 'tgt-org', alias: 'TGT', username: 'loader@example.com' } as SalesforceOrg],
        });
        let sentGaps = 0;
        mockSendBridgeMessage.mockImplementation((type: string) =>
          type === 'forge:gaps:request' ? `gaps-request-${String(++sentGaps)}` : 'other-request',
        );
        // The store keeps what the read answers, as the real one does.
        mockSetGaps.mockImplementation((source: ForgeGapSource, gaps: ForgeGap[]) => {
          mockGaps = { ...mockGaps, [source]: gaps };
        });
      });

      afterEach(() => {
        useOrgStore.setState({ orgs: [] });
        mockSetGaps.mockReset();
      });

      it('asks for the gaps again, keeps the rule shown meanwhile, and shows it kept quiet once the answer lands', () => {
        render(<ForgeReview />);
        answerGaps('gaps-request-1', [RULE]);
        fireEvent.click(screen.getByTestId('tab-gaps'));
        const gap = (): HTMLElement => screen.getByTestId(`gap-${RULE.id}`);
        expect(within(gap()).getByTestId('bypass-assistant-command').textContent).toContain(
          '--name Bypass --target-org TGT',
        );

        fireEvent.click(within(gap()).getByTestId('bypass-assistant-read-again'));

        const asked = ['forge:gaps:request', { graph: defaultGraph, config: defaultConfig }];
        expect(gapsRequests()).toEqual([asked, asked]);
        expect(within(gap()).getByTestId('bypass-assistant-read-again').textContent).toBe(
          'Reading again…',
        );
        expect(within(gap()).getByTestId('bypass-assistant-command')).toBeDefined();

        answerGaps('gaps-request-2', [HELD]);

        expect(within(gap()).queryByTestId('bypass-assistant')).toBeNull();
        expect(
          within(screen.getByTestId('gaps-severity-info')).getByTestId(`gap-${RULE.id}`),
        ).toBeDefined();
      });

      it('stops saying it is reading again once that read fails, and offers it again', () => {
        render(<ForgeReview />);
        answerGaps('gaps-request-1', [RULE]);
        fireEvent.click(screen.getByTestId('tab-gaps'));
        fireEvent.click(screen.getByTestId('bypass-assistant-read-again'));

        act(() => {
          window.dispatchEvent(
            new MessageEvent('message', {
              data: {
                type: 'forge:gaps:error',
                id: 'resp-gaps-error',
                timestamp: Date.now(),
                correlationId: 'gaps-request-2',
                payload: { message: 'session expired' },
              },
              origin: '',
            }),
          );
        });

        expect(screen.getByTestId('forge-gaps-read-error').textContent).toContain(
          'session expired',
        );
        expect(screen.getByTestId('bypass-assistant-read-again').textContent).toBe(
          'Read the target org again',
        );
        fireEvent.click(screen.getByTestId('bypass-assistant-read-again'));
        expect(gapsRequests()).toHaveLength(3);
      });
    });
  });

  describe('automation channel', () => {
    /** The automation requests recorded on the mocked transport. */
    function automationRequests(): unknown[][] {
      return mockSendBridgeMessage.mock.calls.filter(
        (call) => call[0] === 'forge:automation:request',
      );
    }

    /** A flow of the target that starts after a record of `objectApiName` is created. */
    const createdFlow = (objectApiName: string) => ({
      objectApiName,
      flows: [
        {
          apiName: `${objectApiName}_Welcome`,
          label: `${objectApiName} welcome`,
          timing: 'afterSave',
          startsOn: 'create',
          condition: 'read',
          permissions: [{ name: 'Load_Data', bypass: true }],
        },
      ],
      triggers: [{ name: `${objectApiName}Trigger`, events: ['afterUpdate'] }],
    });

    const automation = {
      objectsRead: ['Account', 'Contact'],
      objects: [createdFlow('Account'), createdFlow('Contact')],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 4,
    };

    it('asks, as Review opens, what the target runs on the objects the run writes, with the graph', () => {
      render(<ForgeReview />);
      expect(automationRequests()).toEqual([
        ['forge:automation:request', { targetOrgId: 'tgt-org', graph: defaultGraph }],
      ]);
    });

    it('asks it once, however often the graph changes', () => {
      const { rerender } = render(<ForgeReview />);
      mockGraph = { ...defaultGraph, nodes: [...defaultGraph.nodes] };
      rerender(<ForgeReview />);
      expect(automationRequests()).toHaveLength(1);
    });

    it('asks it for an object the user left out too, so taking it back in needs no second read', () => {
      mockGraph = {
        ...defaultGraph,
        nodes: [
          defaultGraph.nodes[0],
          makeNode({ objectApiName: 'Contact', included: false, leftOutByUser: true }),
          makeNode({ objectApiName: 'Note', included: false, recordCount: 0 }),
        ],
      };
      render(<ForgeReview />);

      const { graph } = automationRequests()[0][1] as { graph: ForgeGraph };
      expect(graph.nodes.map((n) => [n.objectApiName, n.included])).toEqual([
        ['Account', true],
        ['Contact', true],
        // An empty table discovery left out stays out.
        ['Note', false],
      ]);
    });

    it('shows what fires once the answer lands, and counts on the row what fires as the run inserts', () => {
      render(<ForgeReview />);
      fireEvent.click(screen.getByTestId('tab-automation'));
      expect(screen.getByTestId('automation-loading')).toBeDefined();

      sendFromExtension('forge:automation:response', { automation });

      expect(screen.getByTestId('automation-object-Account')).toBeDefined();
      expect(screen.getByTestId('automation-object-Contact')).toBeDefined();
      // One flow on each object fires at insert; the triggers run on update.
      expect(screen.getByTestId('review-row-automation-summary').textContent).toBe(
        '2 automations fire as the run inserts its records.',
      );
    });

    it('stops counting and showing what fires on an object the user leaves out after the read', () => {
      const { rerender } = render(<ForgeReview />);
      sendFromExtension('forge:automation:response', { automation });
      fireEvent.click(screen.getByTestId('tab-automation'));

      mockGraph = {
        ...defaultGraph,
        nodes: [
          defaultGraph.nodes[0],
          makeNode({ objectApiName: 'Contact', included: false, leftOutByUser: true }),
        ],
      };
      rerender(<ForgeReview />);

      expect(screen.queryByTestId('automation-object-Contact')).toBeNull();
      expect(screen.getByTestId('review-row-automation-summary').textContent).toBe(
        '1 automation fires as the run inserts its records.',
      );
    });

    it('says the assignment rules apply when the run is set to apply them, and not otherwise', () => {
      const ruled = {
        ...automation,
        objectsRead: ['Lead'],
        objects: [
          {
            objectApiName: 'Lead',
            flows: [],
            triggers: [],
            assignmentRules: [{ name: 'Lead routing' }],
          },
        ],
      };
      const applied = () =>
        within(screen.getByTestId('automation-Lead-rules')).getByRole('listitem').textContent;

      const { unmount } = render(<ForgeReview />);
      sendFromExtension('forge:automation:response', { automation: ruled });
      fireEvent.click(screen.getByTestId('tab-automation'));
      expect(applied()).toContain('Not applied');
      unmount();

      mockConfig = { ...defaultConfig, applyAssignmentRules: true };
      render(<ForgeReview />);
      sendFromExtension('forge:automation:response', { automation: ruled });
      fireEvent.click(screen.getByTestId('tab-automation'));
      expect(applied()).toContain('Applied: this run asks the target org to apply it');
    });

    it('shows forge:automation:error instead of reading forever', () => {
      render(<ForgeReview />);
      fireEvent.click(screen.getByTestId('tab-automation'));
      sendFromExtension('forge:automation:error', {
        message: 'Target automation reader not configured',
      });
      expect(screen.getByTestId('automation-error').textContent).toBe(
        'Target automation reader not configured',
      );
      expect(screen.getByTestId('review-row-automation-state').textContent).toBe('Failed');
    });

    it('says in the words of the page that a certificate kept the read from the target', () => {
      render(<ForgeReview />);
      fireEvent.click(screen.getByTestId('tab-automation'));
      sendFromExtension('forge:automation:error', CERTIFICATE_REFUSED);
      expect(screen.getByTestId('automation-error').textContent).toBe(CERTIFICATE_REFUSED_SAID);
    });

    it('reads the target again when asked, and shows the bypass held once that read lands', () => {
      // The question about what fires was declined, and the page came back
      // here, which read the target before the command it copied was run.
      const withBypass = (held: boolean) => ({
        ...automation,
        objectsRead: ['Account'],
        objects: [
          {
            ...createdFlow('Account'),
            flows: [
              {
                ...createdFlow('Account').flows[0],
                permissions: [{ name: 'Load_Data', bypass: true, held }],
              },
            ],
          },
        ],
      });
      render(<ForgeReview />);
      sendFromExtension('forge:automation:response', { automation: withBypass(false) });
      fireEvent.click(screen.getByTestId('tab-automation'));
      expect(screen.getByTestId('automation-bypass').textContent).toContain('Load_Data');

      fireEvent.click(screen.getByTestId('automation-read-again'));

      const asked = ['forge:automation:request', { targetOrgId: 'tgt-org', graph: defaultGraph }];
      expect(automationRequests()).toEqual([asked, asked]);
      expect(screen.getByTestId('automation-read-again').textContent).toBe('Reading again…');
      // The read shown stays until the answer lands.
      expect(screen.getByTestId('automation-bypass')).toBeDefined();

      sendFromExtension('forge:automation:response', { automation: withBypass(true) });

      expect(screen.queryByTestId('automation-bypass')).toBeNull();
      expect(screen.getByTestId('automation-bypass-held').textContent).toContain('Load_Data');
      expect(screen.getByTestId('automation-read-again').textContent).toBe('Read again');
    });

    describe('the box that mutes what the run fires', () => {
      /** A flow on the account's insert a set of the target silences. */
      const mutable = {
        ...automation,
        objectsRead: ['Account'],
        objects: [
          {
            ...createdFlow('Account'),
            flows: [
              {
                ...createdFlow('Account').flows[0],
                permissions: [{ name: 'Load_Data', bypass: true, held: false }],
              },
            ],
          },
        ],
        bypassGrants: [
          {
            permission: 'Load_Data',
            permissionSets: [{ name: 'Data_Load', label: 'Data load', grants: 1 }],
          },
        ],
      };

      it("is offered in the run's column when a set silences what the run fires, and ticks the store", () => {
        render(<ForgeReview />);
        expect(screen.queryByTestId('automation-mute')).toBeNull();
        sendFromExtension('forge:automation:response', { automation: mutable });

        const column = within(screen.getByTestId('review-run-column'));
        expect(column.getByTestId('automation-mute-assigns').textContent).toContain('Data_Load');
        fireEvent.click(screen.getByTestId('automation-mute-toggle'));
        expect(mockSetMuteAutomation).toHaveBeenCalledWith(true);
      });

      it('says in a line what the box does, its detail folded, so Controls stays in the column', () => {
        // Fourteen lines at 320 pixels held Controls under the column's fold
        // at 800 pixels high.
        render(<ForgeReview />);
        sendFromExtension('forge:automation:response', { automation: mutable });

        const more = screen.getByTestId('automation-mute-more') as HTMLDetailsElement;
        expect(more.open).toBe(false);
        expect(more.contains(screen.getByTestId('automation-mute-assigns'))).toBe(true);
        expect(
          screen.getByRole('checkbox', { name: "Mute the target's automation for this run" }),
        ).toBeDefined();
      });

      it('says under Execute that the run mutes once it is ticked', () => {
        mockMuteAutomation = true;
        render(<ForgeReview />);
        sendFromExtension('forge:automation:response', { automation: mutable });

        expect(screen.getByTestId('forge-mute-execute-hint').textContent).toBe(
          "Execute mutes the target's automation, as ticked above.",
        );
        expect(screen.getByTestId('execute-button').getAttribute('aria-describedby')).toContain(
          'forge-mute-execute-hint',
        );
        expect(mockSetMuteAutomation).not.toHaveBeenCalled();
      });

      it('is unticked once a read finds nothing it can silence, and not before the read', () => {
        mockMuteAutomation = true;
        render(<ForgeReview />);
        // Before the read, the choice stands.
        expect(mockSetMuteAutomation).not.toHaveBeenCalled();

        sendFromExtension('forge:automation:response', { automation });

        expect(mockSetMuteAutomation).toHaveBeenCalledWith(false);
      });

      it('says nothing beside Execute while it is not ticked', () => {
        render(<ForgeReview />);
        sendFromExtension('forge:automation:response', { automation: mutable });
        expect(screen.queryByTestId('forge-mute-execute-hint')).toBeNull();
      });

      describe('after a run cancelled at the question of what the target runs', () => {
        const notice = (): string => screen.getByTestId('forge-run-gate-notice').textContent ?? '';
        const TICK = "tick “Mute the target's automation for this run” on Review";

        beforeEach(() => {
          act(() => useForgeRunGateStore.getState().setStop({ code: 'AUTOMATION_DECLINED' }));
        });
        afterEach(() => {
          act(() => useForgeRunGateStore.getState().clear());
        });

        it('says to tick the box once Review offers it, and the admin’s way before', () => {
          render(<ForgeReview />);
          // No read yet: nothing to tick, the admin's way and the bypass alone.
          expect(notice()).toContain("have the target's admin turn those flows and triggers off");
          expect(notice()).not.toContain(TICK);

          sendFromExtension('forge:automation:response', { automation: mutable });

          expect(notice()).toContain(TICK);
        });

        it('says no box to tick once it is ticked, nor where the read finds nothing it silences', () => {
          mockMuteAutomation = true;
          const ticked = render(<ForgeReview />);
          sendFromExtension('forge:automation:response', { automation: mutable });
          expect(notice()).not.toContain(TICK);
          ticked.unmount();

          mockMuteAutomation = false;
          render(<ForgeReview />);
          sendFromExtension('forge:automation:response', { automation });
          expect(notice()).not.toContain(TICK);
        });
      });

      describe('a validation rule its set lifts beside', () => {
        // On the trap org's shape: the set assigned for the flow grants the
        // permission a rule of Contact tests as well. Ticked, the Gaps tab
        // said the rule may refuse the contacts it lets through whole.
        const lifting = {
          ...mutable,
          bypassGrants: [
            {
              permission: 'Load_Data',
              permissionSets: [
                {
                  name: 'Data_Load',
                  label: 'Data load',
                  grants: 2,
                  customPermissions: ['Load_Data', 'Skip_Rules'],
                },
              ],
            },
          ],
          validationRuleBypasses: [
            { objectApiName: 'Contact', name: 'Email_Required', permissions: ['Skip_Rules'] },
          ],
          validationRulesNotRead: 0,
        };
        const RULE: ForgeGap = {
          id: 'validation_rule|Contact|Email||Email_Required',
          kind: 'validation_rule',
          severity: 'warning',
          source: 'metadata',
          objectApiName: 'Contact',
          field: 'Email',
          value: 'Email_Required',
          rows: 0,
          detail: {
            rule: 'Email_Required',
            bypasses: ['$Permission.Skip_Rules'],
            assign: ['Skip_Rules=Data_Load'],
          },
          decisions: ['leave_empty', 'ignore'],
          defaultDecision: 'leave_empty',
        };

        it('says on the Gaps tab that the mute lifts it once the box is ticked', () => {
          mockMuteAutomation = true;
          mockGaps = { ...mockGaps, metadata: [RULE] };
          render(<ForgeReview />);
          sendFromExtension('forge:automation:response', { automation: lifting });
          fireEvent.click(screen.getByTestId('tab-gaps'));

          expect(screen.getByTestId('gap-lifted').textContent).toBe(
            'The mute lifts it (Skip_Rules, in Data_Load).',
          );
          expect(screen.queryByTestId('gap-default')).toBeNull();
        });

        it('says the rule as it was while the box is not ticked', () => {
          mockGaps = { ...mockGaps, metadata: [RULE] };
          render(<ForgeReview />);
          sendFromExtension('forge:automation:response', { automation: lifting });
          fireEvent.click(screen.getByTestId('tab-gaps'));

          expect(screen.queryByTestId('gap-lifted')).toBeNull();
          expect(screen.getByTestId('gap-default').textContent).toBe(
            'If nothing is decided: the field is left empty.',
          );
        });
      });
    });

    it('stops saying it is reading again once that read fails, and offers it again', () => {
      render(<ForgeReview />);
      sendFromExtension('forge:automation:response', { automation });
      fireEvent.click(screen.getByTestId('tab-automation'));
      fireEvent.click(screen.getByTestId('automation-read-again'));

      sendFromExtension('forge:automation:error', { message: 'session expired' });

      expect(screen.getByTestId('automation-error').textContent).toBe('session expired');
      fireEvent.click(screen.getByTestId('automation-read-again'));
      expect(automationRequests()).toHaveLength(3);
    });

    it('never holds back the run while the read is on its way', () => {
      render(<ForgeReview />);
      expect((screen.getByTestId('execute-button') as HTMLButtonElement).disabled).toBe(false);
    });
  });

  it('opens the anonymization tab of a run that does not anonymize, on the switch that turns it on', () => {
    // Disabled with a count and no word why, it sent the user back to the
    // form to tick Anonymize PII and discover the graph again.
    mockConfig = { ...defaultConfig, anonymizePII: false };
    render(<ForgeReview />);
    const anonTab = screen.getByTestId('tab-anonymization');
    expect(anonTab).toHaveProperty('disabled', false);

    fireEvent.click(anonTab);
    const toggle = screen.getByTestId('anonymization-switch');
    expect(toggle).toHaveProperty('checked', false);
    expect(
      screen.getByRole('checkbox', { name: 'Anonymize the 3 personal fields discovery found' }),
    ).toBe(toggle);
    fireEvent.click(toggle);
    expect(mockSetAnonymizePII).toHaveBeenCalledWith(true);
  });

  describe('the gaps that will refuse rows with no decision taken', () => {
    /** A field only the target requires, on the accounts the run writes. */
    const undecided = {
      id: 'gap-region',
      kind: 'required_field_missing' as const,
      severity: 'blocking' as const,
      source: 'metadata' as const,
      objectApiName: 'Account',
      field: 'Region__c',
      rows: 0,
      decisions: ['set_default' as const],
    };
    /** Whether Execute started the run. */
    const started = (): number =>
      mockSendBridgeMessage.mock.calls.filter(([type]) => type === 'forge:execute').length;

    beforeEach(() => {
      mockGaps = { metadata: [undecided], simulation: [], rehearsal: [] };
    });

    it('opens the Gaps row by itself, the one row that asks for a decision', () => {
      render(<ForgeReview />);
      expect(screen.getByTestId('tab-gaps').getAttribute('aria-expanded')).toBe('true');
      expect(screen.getByTestId('tab-plan').getAttribute('aria-expanded')).toBe('false');
      expect(screen.getByTestId('review-row-gaps-state').textContent).toBe('Needs you');
      expect(screen.getByTestId('review-row-gaps-state').getAttribute('data-state')).toBe('decide');
      expect(screen.getByTestId('review-gaps-tab')).toBeDefined();
    });

    it('opens the row as a read finds a gap that refuses rows, not before', () => {
      mockGaps = { metadata: [], simulation: [], rehearsal: [] };
      const { rerender } = render(<ForgeReview />);
      expect(screen.getByTestId('tab-gaps').getAttribute('aria-expanded')).toBe('false');

      mockGaps = { metadata: [undecided], simulation: [], rehearsal: [] };
      rerender(<ForgeReview />);

      expect(screen.getByTestId('tab-gaps').getAttribute('aria-expanded')).toBe('true');
    });

    it('stays closed once the user closed it, the gap still undecided', () => {
      const { rerender } = render(<ForgeReview />);
      fireEvent.click(screen.getByTestId('tab-gaps'));
      rerender(<ForgeReview />);
      expect(screen.getByTestId('tab-gaps').getAttribute('aria-expanded')).toBe('false');
    });

    it('says under Execute how many will refuse rows, and goes to the Gaps row from there', () => {
      render(<ForgeReview />);

      expect(screen.getByTestId('forge-gaps-undecided').textContent).toContain(
        '1 gap will refuse rows',
      );
      expect(screen.getByTestId('execute-button').getAttribute('aria-describedby')).toBe(
        'forge-gaps-execute-hint',
      );
      fireEvent.click(screen.getByTestId('tab-gaps'));
      fireEvent.click(screen.getByTestId('forge-gaps-decide'));
      expect(screen.getByTestId('tab-gaps').getAttribute('aria-expanded')).toBe('true');
      // The row may be a panel's height from Execute: the keyboard goes to it.
      expect(document.activeElement).toBe(screen.getByTestId('tab-gaps'));
    });

    it('asks once on Execute: deciding opens the row, running anyway runs, and is not asked again', () => {
      render(<ForgeReview />);

      fireEvent.click(screen.getByTestId('execute-button'));
      expect(started()).toBe(0);
      fireEvent.click(screen.getByTestId('forge-gaps-ask-decide'));
      expect(screen.getByTestId('tab-gaps').getAttribute('aria-expanded')).toBe('true');
      expect(started()).toBe(0);

      fireEvent.click(screen.getByTestId('execute-button'));
      fireEvent.click(screen.getByTestId('forge-gaps-ask-execute'));
      expect(started()).toBe(1);
      fireEvent.click(screen.getByTestId('execute-button'));
      expect(started()).toBe(2);
    });

    it('asks nothing, and says nothing, once each is decided', () => {
      mockConfig = {
        ...defaultConfig,
        defaultValues: [{ object: 'Account', field: 'Region__c', value: 'EMEA' }],
      };
      render(<ForgeReview />);

      expect(screen.queryByTestId('forge-gaps-undecided')).toBeNull();
      fireEvent.click(screen.getByTestId('execute-button'));
      expect(started()).toBe(1);
    });
  });

  /**
   * Has the run read an org of its own, whose texts are asked for once for the
   * life of the window, and returns what answers that request.
   */
  function textsReadIn(sourceOrgId: string): (kind: string, payload: unknown) => void {
    mockSendBridgeMessage.mockImplementation((type: unknown) =>
      type === 'forge:texts-like-names:request' ? 'texts-request' : undefined,
    );
    mockConfig = { ...defaultConfig, sourceOrgId };
    return (kind, payload) =>
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              id: `resp-${kind}`,
              type: `forge:texts-like-names:${kind}`,
              timestamp: Date.now(),
              correlationId: 'texts-request',
              payload,
            },
            origin: '',
          }),
        );
      });
  }

  /** The texts of the run's objects read, and none that reads as a name. */
  const NO_NAME_IN_TEXTS = {
    rowsMost: 200,
    objects: ['Account', 'Contact'].map((objectApiName) => ({
      objectApiName,
      rows: 5,
      fields: [],
    })),
    requests: 2,
    refused: [],
    notRead: [],
  };

  it('says on the Anonymization row the personal fields found, and whether they are anonymized', () => {
    const answer = textsReadIn('org-no-name-in-texts');
    const { unmount } = render(<ForgeReview />);
    answer('response', NO_NAME_IN_TEXTS);
    // 1 PII from Account + 2 from Contact = 3
    expect(screen.getByTestId('review-row-anonymization-summary').textContent).toBe(
      '3 personal fields found, anonymized as the run writes them.',
    );
    expect(screen.getByTestId('review-row-anonymization-state').textContent).toBe('Ready');
    unmount();

    mockConfig = { ...defaultConfig, anonymizePII: false };
    render(<ForgeReview />);
    expect(screen.getByTestId('review-row-anonymization-summary').textContent).toBe(
      '3 personal fields found, written as the source holds them. Email addresses and phone ' +
        'numbers among them are neutralized all the same.',
    );
    expect(screen.getByTestId('review-row-anonymization-state').textContent).toBe('To read');
    cleanup();

    // Kept as they are, asked on the form: nothing is neutralized.
    mockConfig = { ...defaultConfig, anonymizePII: false, keepContactPoints: true };
    render(<ForgeReview />);
    expect(screen.getByTestId('review-row-anonymization-summary').textContent).toBe(
      '3 personal fields found, written as the source holds them.',
    );
  });

  it('says on the Personal data row that the texts were not read for names, the read failed or refused', () => {
    const answer = textsReadIn('org-texts');
    const said = (): string =>
      `${screen.getByTestId('review-row-anonymization-state').textContent}: ` +
      screen.getByTestId('review-row-anonymization-summary').textContent;
    const fields = '3 personal fields found, anonymized as the run writes them.';

    const { unmount } = render(<ForgeReview />);
    expect(said()).toBe(`Working…: ${fields} The texts are being read for names…`);
    answer('error', { message: 'TIMEOUT' });
    expect(said()).toBe(`To read: ${fields} The texts were not read for names.`);
    unmount();

    render(<ForgeReview />);
    answer('response', {
      rowsMost: 200,
      objects: [],
      requests: 2,
      refused: [{ objectApiName: 'Account', message: 'INSUFFICIENT_ACCESS' }],
      notRead: ['Contact'],
    });
    expect(said()).toBe(`To read: ${fields} The texts of 2 objects were not read for names.`);
  });

  it('says on the Metadata row how many differences it found', () => {
    mockMetadataDiffs = [
      {
        objectApiName: 'Account',
        fieldApiName: 'X',
        issue: 'missing',
        severity: 'error',
        details: 'x',
      },
    ];
    render(<ForgeReview />);
    sendFromExtension('forge:metadata-diff:response', { diffs: mockMetadataDiffs });
    expect(screen.getByTestId('review-row-metadata-summary').textContent).toBe(
      '1 difference found between source and target.',
    );
  });

  it('counts on the Gaps row the blocking gaps of the objects written that no decision answers', () => {
    const gap = (id: string, objectApiName: string, severity: 'blocking' | 'warning') => ({
      id,
      kind: 'required_field_missing' as const,
      severity,
      source: 'metadata' as const,
      objectApiName,
      field: 'Region__c',
      rows: 0,
      decisions: ['set_default' as const],
    });
    mockGaps = {
      metadata: [
        gap('a', 'Account', 'blocking'),
        gap('b', 'Contact', 'blocking'),
        gap('c', 'Contact', 'warning'),
      ],
      simulation: [],
      rehearsal: [],
    };
    mockConfig = {
      ...defaultConfig,
      defaultValues: [{ object: 'Contact', field: 'Region__c', value: 'EMEA' }],
    };
    render(<ForgeReview />);

    expect(screen.getByTestId('review-row-gaps-summary').textContent).toBe(
      '1 gap will refuse rows until it is decided.',
    );
  });

  it('holds anonymization and the compliance framework in one Personal data row, the framework said only once one is chosen', () => {
    // Compliance was a row of its own that said "No framework selected" beside
    // Anonymization, for a select that read None.
    const answer = textsReadIn('org-one-personal-data-row');
    render(<ForgeReview />);
    answer('response', NO_NAME_IN_TEXTS);
    expect(screen.queryByTestId('tab-compliance')).toBeNull();
    const summary = () => screen.getByTestId('review-row-anonymization-summary').textContent;
    expect(summary()).toBe('3 personal fields found, anonymized as the run writes them.');

    fireEvent.click(screen.getByTestId('tab-anonymization'));
    const region = screen.getByRole('region', { name: 'Personal data' });
    expect(within(region).getByTestId('review-anonymization-tab')).toBeDefined();
    expect(within(region).getByTestId('review-compliance-tab')).toBeDefined();
    expect(within(region).getByRole('heading', { name: 'Compliance' })).toBeDefined();

    fireEvent.change(screen.getByTestId('framework-select'), { target: { value: 'gdpr' } });
    expect(summary()).toBe(
      '3 personal fields found, anonymized as the run writes them. Analyzing compliance...',
    );
    expect(screen.getByTestId('review-row-anonymization-state').textContent).toBe('Working…');

    fireEvent.click(screen.getByTestId('tab-anonymization'));
    fireEvent.click(screen.getByTestId('tab-anonymization'));

    expect(screen.getByTestId('framework-select')).toHaveProperty('value', 'gdpr');
  });

  it('should render live graph and support include toggle', () => {
    render(<ForgeReview />);
    fireEvent.click(screen.getByTestId('tab-plan'));
    expect(screen.getByTestId('live-graph')).toBeDefined();
    fireEvent.click(screen.getByTestId('mock-toggle-Account'));
    expect(mockToggleNodeIncluded).toHaveBeenCalledWith('Account');
  });

  /* ---- A11Y: the rows ---- */

  it('points each row at what it opens, named by the row', () => {
    render(<ForgeReview />);
    const plan = screen.getByTestId('tab-plan');
    expect(plan.getAttribute('aria-controls')).toBe('tabpanel-plan');
    fireEvent.click(plan);
    expect(screen.getByRole('region', { name: 'Plan' }).id).toBe('tabpanel-plan');
  });

  /* ---- A clone of the whole org ---- */

  describe('of a clone of the whole org', () => {
    beforeEach(() => {
      mockConfig = { ...defaultConfig, anonymizePII: false, inputMode: 'org', depth: 'all' };
      mockGraph = {
        ...defaultGraph,
        edges: [
          {
            sourceObject: 'Contact',
            targetObject: 'Account',
            relationshipName: 'AccountId',
            type: 'lookup',
          },
        ],
        leftOut: [{ objectApiName: 'AccountFeed', reason: 'chatter' }],
      };
    });

    it('says before Execute the personal fields it copies as they are, and describes Execute by it', () => {
      render(<ForgeReview />);

      expect(screen.getByTestId('review-personal-as-is').textContent).toContain(
        '3 personal fields (objects: 2)',
      );
      expect(screen.getByTestId('execute-button').getAttribute('aria-describedby')).toContain(
        'review-personal-as-is',
      );
    });

    // A rehearsal holds every row it prepares; the dry run stops at the gate.
    it('offers Simulate, not Rehearse, and says why under the two', () => {
      render(<ForgeReview />);

      const rehearse = screen.getByTestId('rehearse-button') as HTMLButtonElement;
      expect(rehearse.disabled).toBe(true);
      expect(rehearse.getAttribute('aria-describedby')).toContain('forge-all-simulation');
      const simulate = screen.getByTestId('simulate-button') as HTMLButtonElement;
      expect(simulate.disabled).toBe(false);
      expect(simulate.getAttribute('aria-describedby')).toContain('forge-all-simulation');
      expect(screen.getByTestId('forge-all-simulation').textContent).toContain(
        'Simulate stops at the gate: past the counts, it reads only what they cannot tell — ' +
          'the ids of the records the run would hold back or leave aside and of the contact ' +
          'roles the platform writes itself, and the size of the emails and files — and writes ' +
          'nothing',
      );
    });

    it('asks for its automation without the relations of its objects or what it leaves out', () => {
      render(<ForgeReview />);

      const [, payload] = mockSendBridgeMessage.mock.calls.find(
        (call) => call[0] === 'forge:automation:request',
      ) as [string, { graph: ForgeGraph }];
      expect(payload.graph.edges).toEqual([]);
      expect(payload.graph).not.toHaveProperty('leftOut');
      expect(payload.graph.nodes.map((n) => n.objectApiName)).toEqual(['Account', 'Contact']);
    });

    it('lists its objects in a table whatever the setting says, with a word of how slow the graph is', () => {
      useForgeViewStore.setState({ setting: 'graph' });
      render(<ForgeReview />);
      fireEvent.click(screen.getByTestId('tab-plan'));

      expect(screen.queryByTestId('live-graph')).toBeNull();
      expect(screen.getByTestId('forge-view-graph-slow')).toBeDefined();
      expect(screen.getByTestId('review-left-out').textContent).toContain(
        'Left out: 1 object of the source org',
      );
    });

    it('says the run as the whole of the source', () => {
      render(<ForgeReview />);

      expect(screen.getByTestId('review-sentence').textContent).toContain('Copy the whole of');
    });

    // The question Execute opens says "Copy the sample" of a sample: the
    // button said "Execute Forge" all the same.
    it('names Execute by the sample once one is chosen, and says nothing is written before it', () => {
      const every = render(<ForgeReview />);
      expect(screen.getByTestId('execute-button').textContent).toBe('Execute Forge');
      every.unmount();

      mockConfig = { ...defaultConfig, anonymizePII: false, inputMode: 'org', sample: {} };
      render(<ForgeReview />);

      expect(screen.getByTestId('execute-button').textContent).toBe('Copy the sample');
      expect(screen.getByTestId('review-left').textContent).toContain(
        'Nothing is written until you press Copy the sample.',
      );
    });
  });
});

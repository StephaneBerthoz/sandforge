import { beforeAll, describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import { PROTOCOL_VERSION } from '@sandforge/shared';
import type { ForgeExecutionResult, ForgeGraph } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { confirmFromTheKeyboard, keyboardOn, pressFromTheKeyboard } from '../../test/keyboardFocus';
import type { ForgeLogEntry, ForgeRunClock, ForgeRunError } from '../../stores/useForgeStore';
import { ForgeExecution, STOP_ANSWER_WAIT_MS } from './ForgeExecution';
import { FORGE_GUIDE_URL } from '@sandforge/shared';
import { FORGE_GRAPH_MAX_OBJECTS, useForgeViewStore } from '../../stores/useForgeViewStore';
import { loadHintWords } from '../../hooks/useHintWords';

/* ---- Mocks ---- */

/**
 * The component posts via sendBridgeMessage -> getVscodeApi().postMessage.
 * Mock the accessor module (the real code path) — window.vscodeApi is never
 * assigned in production and must not be relied upon.
 */
const mockPostMessage = vi.fn();

// Both exports: the page reaches the bridge through the hook as well as through
// the module-cached accessor, and a partial mock fails only at render time.
// `mockPostMessage` is referenced lazily — this factory is hoisted above its
// declaration, so building the object here would read it before it exists.
vi.mock('../../hooks/useVSCodeApi', () => {
  const api = {
    postMessage: (...args: unknown[]) => mockPostMessage(...args),
    getState: () => undefined,
    setState: () => undefined,
  };
  return { getVscodeApi: () => api, useVSCodeApi: () => api };
});

/** Envelope shape posted to the extension host (see sendBridgeMessage). */
interface PostedEnvelope {
  protocolVersion: number;
  correlationId?: string;
  payload: { type: string; payload?: Record<string, unknown> };
}

const mockSetPhase = vi.fn();
const mockSetStoppedAt = vi.fn();
const mockAddLog = vi.fn();
const mockShowStoppedRun = vi.fn();
const mockReviewAgain = vi.fn();
const mockLeaveStoppingRun = vi.fn();
/** The run's log, as the store keeps it. */
let mockLogs: ForgeLogEntry[] = [];
/** Why the run stopped, when an error ended it. */
let mockRunError: ForgeRunError | null = null;
/** The run's clock, as the store keeps it. */
let mockRunClock: ForgeRunClock | null = null;
/** When an abort was asked of the run, while it has not answered. */
let mockStopRequestedAt: number | null = null;
/** The calls the run has made so far, once its progress counts them. */
let mockApiCallsSoFar: number | null = null;
let mockFileUnderWay: { at: number; of?: number } | null = null;
/** Whether the run was started by Clone directly, with no stop on Review. */
let mockReviewSkipped = false;
/** Whether the run on screen is a simulation. */
let mockSimulation = false;
/** The request the run on screen was started by. */
let mockExecutionRequestId: string | null = null;
// The store's own moves, as it makes them: the screen draws what they leave.
const mockPauseRun = vi.fn(() => {
  if (mockRunClock) mockRunClock = { ...mockRunClock, pausedSince: Date.now() };
});
const mockResumeRun = vi.fn(() => {
  if (mockRunClock?.pausedSince != null) {
    mockRunClock = {
      ...mockRunClock,
      pausedMs: mockRunClock.pausedMs + Date.now() - mockRunClock.pausedSince,
      pausedSince: null,
    };
  }
});
const mockRequestStop = vi.fn(() => {
  mockStopRequestedAt = Date.now();
});

/** A run started `secondsAgo` seconds ago, by this machine's clock. */
function startedAgo(secondsAgo: number): ForgeRunClock {
  return {
    startedAt: Date.now() - secondsAgo * 1000,
    pausedMs: 0,
    pausedSince: null,
    endedAt: null,
  };
}

// Typed as the real graph, so a test can set any node status the union
// allows without the fixture's literal types getting in the way.
const makeMockGraph = (): ForgeGraph => ({
  nodes: [
    {
      objectApiName: 'Account',
      recordCount: 10,
      fieldCount: 15,
      status: 'done' as const,
      progress: 100,
      included: true,
      piiFields: [] as string[],
      anonymizeFields: [] as string[],
      level: 0,
      successCount: 10,
      failureCount: 0,
      errors: [] as string[],
      createableFieldCount: 0,
      estimatedSizeMB: 0,
      estimatedApiCalls: 5,
      batchStrategy: 'auto' as const,
    },
    {
      objectApiName: 'Contact',
      recordCount: 20,
      fieldCount: 18,
      status: 'running' as const,
      progress: 50,
      included: true,
      piiFields: [] as string[],
      anonymizeFields: [] as string[],
      level: 1,
      successCount: 10,
      failureCount: 0,
      errors: [] as string[],
      createableFieldCount: 0,
      estimatedSizeMB: 0,
      estimatedApiCalls: 12,
      batchStrategy: 'auto' as const,
    },
    {
      objectApiName: 'Opportunity',
      recordCount: 5,
      fieldCount: 12,
      status: 'idle' as const,
      progress: 0,
      included: true,
      piiFields: [] as string[],
      anonymizeFields: [] as string[],
      level: 1,
      successCount: 0,
      failureCount: 0,
      errors: [] as string[],
      createableFieldCount: 0,
      estimatedSizeMB: 0,
      estimatedApiCalls: 0,
      batchStrategy: 'auto' as const,
    },
    {
      objectApiName: 'Case',
      recordCount: 3,
      fieldCount: 10,
      status: 'error' as const,
      progress: 0,
      included: true,
      piiFields: [] as string[],
      anonymizeFields: [] as string[],
      level: 2,
      successCount: 0,
      failureCount: 3,
      errors: ['FIELD_INTEGRITY_EXCEPTION'],
      createableFieldCount: 0,
      estimatedSizeMB: 0,
      estimatedApiCalls: 0,
      batchStrategy: 'auto' as const,
    },
  ],
  edges: [],
  totalRecords: 38,
  estimatedSizeMB: 1.5,
  estimatedDurationSeconds: 15,
});

let mockGraph = makeMockGraph();
/** The run's config, as far as the screen reads it: a clone of the whole org or not. */
let mockConfig: { inputMode: string; depth: string } | null = null;

// The run's progress, log and error are the store's, and this file draws what
// the store holds: how the store takes them is tested with it, and the two
// together with the page (`ForgePage.runState.test.tsx`). Only the store
// stands in here; the module's helpers are its own. The state is read at each
// render: hoisted, this factory runs before the mocks above are initialized.
vi.mock('../../stores/useForgeStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../stores/useForgeStore')>();
  const state = () => ({
    graph: mockGraph,
    config: mockConfig,
    logs: mockLogs,
    runError: mockRunError,
    runClock: mockRunClock,
    stopRequestedAt: mockStopRequestedAt,
    apiCallsSoFar: mockApiCallsSoFar,
    fileUnderWay: mockFileUnderWay,
    reviewSkipped: mockReviewSkipped,
    templateSetAside: 'Open cases',
    simulation: mockSimulation,
    executionRequestId: mockExecutionRequestId,
    setPhase: mockSetPhase,
    setStoppedAt: mockSetStoppedAt,
    addLog: mockAddLog,
    pauseRun: mockPauseRun,
    resumeRun: mockResumeRun,
    requestStop: mockRequestStop,
    showStoppedRun: mockShowStoppedRun,
    reviewAgain: mockReviewAgain,
    leaveStoppingRun: mockLeaveStoppingRun,
  });
  const store = Object.assign(
    (selector: (s: ReturnType<typeof state>) => unknown) => selector(state()),
    { getState: state },
  );
  return { ...actual, useForgeStore: store };
});

/** A line of the run's log. */
function logLine(id: string, level: ForgeLogEntry['level'], message: string): ForgeLogEntry {
  return { id, timestamp: Date.now(), level, message };
}

/* The graph comes in a chunk of its own (lazyGraph.test.tsx); here it is drawn at once. */
vi.mock('../../components/graph/lazyGraph', async () => ({
  LiveGraph: (await import('../../components/graph/LiveGraph')).LiveGraph,
}));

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
      <div data-testid="splitview-left">{left}</div>
      <div data-testid="splitview-right">{right}</div>
    </div>
  ),
}));

/* ---- Tests ---- */

// The words of a hint, fetched by the first one shown, are in.
beforeAll(async () => {
  await loadHintWords();
});

describe('ForgeExecution', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGraph = makeMockGraph();
    mockLogs = [];
    mockRunError = null;
    mockRunClock = startedAgo(0);
    mockStopRequestedAt = null;
    mockApiCallsSoFar = null;
    mockFileUnderWay = null;
    mockReviewSkipped = false;
    mockSimulation = false;
    mockExecutionRequestId = 'wv-run-1';
    mockConfig = null;
    useForgeViewStore.setState({ setting: 'auto', choice: null, choiceOnLarge: false });
  });

  describe('a simulation', () => {
    it('says before any count that the run writes nothing', () => {
      mockSimulation = true;
      render(<ForgeExecution />);

      expect(screen.getByTestId('forge-execution-simulation').textContent).toBe(
        'Simulation: every record read goes through the write stage as a real run would take it, and nothing is written to the target.',
      );
    });

    it('says nothing of it for a real run', () => {
      render(<ForgeExecution />);
      expect(screen.queryByTestId('forge-execution-simulation')).toBeNull();
    });
  });

  describe('a run Clone directly started', () => {
    it('says the review was skipped, and the metadata diff with it, the target automation having been read all the same', () => {
      mockReviewSkipped = true;
      render(<ForgeExecution />);

      expect(screen.getByTestId('forge-execution-review-skipped').textContent).toBe(
        'Review skipped: this run started as soon as discovery answered, with the objects it included, and the metadata diff between the two orgs was not run. The flows and Apex triggers the target org runs as the records are inserted were read before it, and any that fires was put to you first.',
      );
      // And what Review would have said of the template it was started from.
      expect(screen.getByTestId('forge-template-set-aside').textContent).toContain('“Open cases”');
      expect(screen.queryByTestId('anonymization-classification')).toBeNull();
    });

    it('says how the source org classifies its fields, and the objects it refused to say it of', () => {
      mockReviewSkipped = true;
      mockGraph = {
        ...mockGraph,
        classification: {
          requests: 1,
          refused: [{ objectApiName: 'Account', message: 'INSUFFICIENT_ACCESS' }],
        },
      };
      render(<ForgeExecution />);

      expect(screen.getByTestId('anonymization-classification-refused').textContent).toBe(
        'Not read for Account: INSUFFICIENT_ACCESS. Their fields stand as discovery found them: one the source org alone classifies as personal is written as the source holds it. Give the user the source is read as the View Setup and Configuration permission to have it anonymized.',
      );
    });

    it('names the objects a person left out, which no Review said', () => {
      mockReviewSkipped = true;
      mockConfig = { inputMode: 'record', depth: 'direct' };
      const [first, ...others] = mockGraph.nodes;
      const leftOut = { ...first!, included: false, leftOutByUser: true };
      mockGraph = { ...mockGraph, nodes: [leftOut, ...others] };
      render(<ForgeExecution />);

      expect(screen.getByTestId('forge-left-out-by-you').textContent).toBe(
        `Left out by you ${first!.objectApiName}`,
      );
    });

    it('says nothing of it for a run started from Review', () => {
      mockGraph = { ...mockGraph, classification: { requests: 1, refused: [] } };
      render(<ForgeExecution />);
      expect(screen.queryByTestId('anonymization-classification')).toBeNull();
      expect(screen.queryByTestId('forge-execution-review-skipped')).toBeNull();
      expect(screen.queryByTestId('forge-template-set-aside')).toBeNull();
    });
  });

  describe('the objects of the run, as a graph or a table', () => {
    /** The run's graph with `extra` objects more, not started. */
    function withObjects(extra: number): void {
      const base = mockGraph.nodes[2];
      mockGraph = {
        ...mockGraph,
        nodes: [
          ...mockGraph.nodes,
          ...Array.from({ length: extra }, (_, i) => ({
            ...base,
            objectApiName: `Object${String(i)}__c`,
          })),
        ],
      };
    }

    it('lists a run of more objects than auto draws, and draws a smaller one', () => {
      withObjects(FORGE_GRAPH_MAX_OBJECTS + 1 - mockGraph.nodes.length);
      const { unmount } = render(<ForgeExecution />);
      expect(screen.getByTestId('forge-execution-table')).toBeDefined();
      expect(screen.getAllByTestId('forge-execution-row')).toHaveLength(
        FORGE_GRAPH_MAX_OBJECTS + 1,
      );
      expect(screen.queryByTestId('live-graph')).toBeNull();
      unmount();

      mockGraph = makeMockGraph();
      render(<ForgeExecution />);
      expect(screen.getByTestId('live-graph')).toBeDefined();
    });

    it('switches between the two, and keeps the view picked over the setting', () => {
      useForgeViewStore.getState().adoptSetting('graph');
      render(<ForgeExecution />);
      expect(screen.getByTestId('live-graph')).toBeDefined();

      fireEvent.click(screen.getByTestId('forge-view-table'));

      expect(screen.getByTestId('forge-execution-table')).toBeDefined();
      expect(screen.queryByTestId('live-graph')).toBeNull();
      expect(useForgeViewStore.getState().choice).toBe('table');
    });

    // Each progress event redraws the whole graph: a clone of the whole org's,
    // drawn because the setting says so, would hold the panel still to its end.
    it('lists a clone of the whole org whatever the setting says, offering the graph with its warning', () => {
      useForgeViewStore.getState().adoptSetting('graph');
      mockConfig = { inputMode: 'org', depth: 'all' };
      render(<ForgeExecution />);

      expect(screen.getByTestId('forge-execution-table')).toBeDefined();
      expect(screen.queryByTestId('live-graph')).toBeNull();
      expect(screen.getByTestId('forge-view-graph-slow').textContent).toContain(
        `the table lists its ${String(mockGraph.nodes.length)} objects at once`,
      );

      fireEvent.click(screen.getByTestId('forge-view-graph'));
      expect(screen.getByTestId('live-graph')).toBeDefined();
      expect(useForgeViewStore.getState().choiceOnLarge).toBe(true);
      mockConfig = null;
    });
  });

  describe('a run whose objects have all settled', () => {
    /** Every object settled: the last event the run sends about an object has come. */
    function allSettled(): void {
      mockGraph = {
        ...mockGraph,
        nodes: mockGraph.nodes.map((node) =>
          node.objectApiName === 'Case' ? node : { ...node, status: 'done' as const },
        ),
      };
    }

    it('stays and says it is finishing: its answer comes after its last object', () => {
      // Its last steps — the lookups filled in last, the files, the statuses
      // given back, its write dates — follow the last object's event. The
      // screen left for the results there, and the answer came too late.
      allSettled();
      render(<ForgeExecution />);

      expect(screen.getByTestId('forge-execution-status').textContent).toBe('FINISHING...');
      expect(screen.getByTestId('forge-execution-finishing').textContent).toBe(
        'Every object on the graph has settled. The run is finishing; its results follow once it is done.',
      );
      expect(mockSetPhase).not.toHaveBeenCalled();
    });

    it('says the file it copies and how many are left, where it said every object was done', () => {
      allSettled();
      mockFileUnderWay = { at: 2, of: 5 };
      const { rerender } = render(<ForgeExecution />);

      expect(screen.getByTestId('forge-execution-files').textContent).toBe(
        'The run is copying the files attached to its records. File 2 of 5 is under way; left after it: 3.',
      );
      expect(screen.queryByTestId('forge-execution-finishing')).toBeNull();
      // Out loud once, not file by file.
      expect(screen.getByTestId('forge-progress-status').textContent).toBe(
        'The run is copying the files attached to its records.',
      );

      // Of a clone of the whole org, whose files are read page by page.
      mockFileUnderWay = { at: 201 };
      rerender(<ForgeExecution />);
      expect(screen.getByTestId('forge-execution-files').textContent).toBe(
        'The run is copying the files attached to its records. File 201 is under way.',
      );
    });

    it('says the files it copies of a run that takes one up, whose graph holds objects it never went to', () => {
      mockFileUnderWay = { at: 1, of: 2 };
      render(<ForgeExecution />);
      expect(screen.getByTestId('forge-execution-files').textContent).toContain('File 1 of 2');
    });

    it('shows no time remaining once there is no object left to measure it on', () => {
      allSettled();
      render(<ForgeExecution />);
      expect(screen.queryByTestId('forge-execution-eta')).toBeNull();
    });

    it('keeps its controls: the run can still be paused or aborted while it finishes', () => {
      allSettled();
      render(<ForgeExecution />);
      expect(screen.getByTestId('forge-pause-button').hasAttribute('disabled')).toBe(false);
      expect(screen.getByTestId('forge-abort-button').getAttribute('aria-disabled')).toBeNull();
    });

    it('says it is paused, not finishing, while the user holds it', () => {
      allSettled();
      render(<ForgeExecution />);
      fireEvent.click(screen.getByTestId('forge-pause-button'));
      expect(screen.getByTestId('forge-execution-status').textContent).toBe('PAUSED');
      expect(screen.queryByTestId('forge-execution-finishing')).toBeNull();
    });
  });

  it('should render execution view with progress bar', () => {
    render(<ForgeExecution />);
    expect(screen.getByTestId('forge-execution')).toBeDefined();
    expect(screen.getByTestId('forge-execution-progress')).toBeDefined();
    expect(screen.getByRole('progressbar')).toBeDefined();
  });

  it('should show FORGING status text', () => {
    render(<ForgeExecution />);
    expect(screen.getByTestId('forge-execution-status').textContent).toBe('FORGING...');
  });

  it('should show KPI counters matching node statuses', () => {
    render(<ForgeExecution />);
    const kpiCards = screen.getAllByTestId('kpi-card');
    expect(kpiCards.length).toBe(5);

    // Values: Done=1, Running=1, Queued=1, Failed=1, API Calls=17
    const values = screen.getAllByTestId('kpi-value');
    expect(values[0].textContent).toBe('1'); // done
    expect(values[1].textContent).toBe('1'); // running
    expect(values[2].textContent).toBe('1'); // queued
    expect(values[3].textContent).toBe('1'); // failed
    expect(values[4].textContent).toBe('17'); // estimated API calls (5+12)
  });

  it('says the objects a stopped run never started are not started, where a run under way has them wait', () => {
    mockRunError = { message: 'Session expired or invalid', stoppedRun: null };
    render(<ForgeExecution />);

    const tiles = screen.getAllByTestId('kpi-card').map((card) => card.textContent);
    expect(tiles).toContain('Not started1');
    expect(tiles).not.toContain('Queued1');
  });

  it('counts an object a cancel stopped on a tile of its own, and not as gone through', () => {
    // It ended done: the tiles and the bar said the run had written it whole.
    mockGraph = {
      ...mockGraph,
      nodes: mockGraph.nodes.map((node) =>
        node.objectApiName === 'Contact' ? { ...node, status: 'stopped' as const } : node,
      ),
    };
    render(<ForgeExecution />);

    expect(screen.getAllByTestId('kpi-card').map((card) => card.textContent)).toEqual([
      'Done1',
      'Running0',
      'Queued1',
      'Failed1',
      'Stopped1',
      'Estimated API Calls17',
    ]);
    // The account written and the case failed, of four objects.
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('50');
  });

  it('should toggle pause button to resume', () => {
    render(<ForgeExecution />);
    const btn = screen.getByTestId('forge-pause-button');
    expect(btn.textContent).toContain('Pause');
    fireEvent.click(btn);
    expect(btn.textContent).toContain('Resume');
    expect(screen.getByTestId('forge-execution-status').textContent).toBe('PAUSED');
  });

  it('should post enveloped forge:pause then forge:resume when toggling pause', () => {
    render(<ForgeExecution />);
    const btn = screen.getByTestId('forge-pause-button');

    fireEvent.click(btn);
    expect(mockPostMessage).toHaveBeenCalledTimes(1);
    let envelope = mockPostMessage.mock.calls[0][0] as PostedEnvelope;
    expect(envelope.protocolVersion).toBe(PROTOCOL_VERSION);
    expect(envelope.payload.type).toBe('forge:pause');

    fireEvent.click(btn);
    expect(mockPostMessage).toHaveBeenCalledTimes(2);
    envelope = mockPostMessage.mock.calls[1][0] as PostedEnvelope;
    expect(envelope.protocolVersion).toBe(PROTOCOL_VERSION);
    expect(envelope.payload.type).toBe('forge:resume');
  });

  it("reads the time elapsed off the run's clock, not off its own mount", () => {
    // Counted by the screen, it started again at 00:00 whenever the page came back.
    mockRunClock = startedAgo(65);
    render(<ForgeExecution />);
    expect(screen.getByTestId('forge-execution-timer').textContent).toBe('Elapsed: 01:05');
  });

  it('comes back as the run was left: paused, with Resume, its clock standing still', () => {
    // A paused run came back reading FORGING..., with Pause to press again.
    vi.useFakeTimers();
    try {
      mockRunClock = { ...startedAgo(30), pausedSince: Date.now() - 20_000 };
      render(<ForgeExecution />);

      expect(screen.getByTestId('forge-execution-status').textContent).toBe('PAUSED');
      expect(screen.getByTestId('forge-pause-button').textContent).toContain('Resume');
      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      expect(screen.getByTestId('forge-execution-timer').textContent).toBe('Elapsed: 00:10');
    } finally {
      vi.useRealTimers();
    }
  });

  it('should post an enveloped forge:abort when abort is confirmed', () => {
    render(<ForgeExecution />);

    fireEvent.click(screen.getByTestId('forge-abort-button'));
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));

    expect(mockPostMessage).toHaveBeenCalledTimes(1);
    const envelope = mockPostMessage.mock.calls[0][0] as PostedEnvelope;
    expect(envelope.protocolVersion).toBe(PROTOCOL_VERSION);
    expect(envelope.payload.type).toBe('forge:abort');
  });

  it('names the run on screen in its abort, by the request that started it', () => {
    // Named nothing, the stop took every Forge operation of the window: the
    // discovery of another panel, or a run of another panel already writing
    // while this one waited on Production Guard.
    render(<ForgeExecution />);

    fireEvent.click(screen.getByTestId('forge-abort-button'));
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));

    const envelope = mockPostMessage.mock.calls[0][0] as PostedEnvelope;
    expect(envelope.payload).toMatchObject({
      type: 'forge:abort',
      payload: { requestId: 'wv-run-1' },
    });
  });

  it('stays on its screen once the abort is sent, saying the run is stopping, until it answers', () => {
    // It left for the input screen at once: the answer that said what the
    // run had written, and the way to see it, came to no screen.
    render(<ForgeExecution />);

    fireEvent.click(screen.getByTestId('forge-abort-button'));
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));

    expect(mockRequestStop).toHaveBeenCalledTimes(1);
    expect(mockSetPhase).not.toHaveBeenCalled();
    // Where it stopped is the answer's to say, once it has stopped.
    expect(mockSetStoppedAt).not.toHaveBeenCalled();
    expect(screen.getByTestId('forge-execution-status').textContent).toBe('STOPPING...');
    expect(screen.getByTestId('forge-execution-stopping').textContent).toBe(
      'Stop asked: the run stops once the step under way is done, then says what it wrote.',
    );
    expect(screen.getByTestId('forge-progress-status').textContent).toBe(
      'Stop asked: the run stops once the step under way is done, then says what it wrote.',
    );
    // Nothing left to pause or abort again, and no time left to estimate.
    expect(screen.getByTestId('forge-pause-button').getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByTestId('forge-abort-button').getAttribute('aria-disabled')).toBe('true');
    expect(screen.queryByTestId('forge-execution-eta')).toBeNull();
  });

  it('keeps the keyboard on where the run stands once its stop is confirmed, then on why it ended', async () => {
    mockRunClock = startedAgo(5);
    const { rerender } = render(<ForgeExecution />);
    pressFromTheKeyboard(screen.getByTestId('forge-abort-button'));
    await confirmFromTheKeyboard();

    expect(keyboardOn()).toBe('forge-execution-status');
    expect(screen.getByTestId('forge-execution-status').textContent).toBe('STOPPING...');
    expect(screen.getByTestId('forge-abort-button').getAttribute('aria-disabled')).toBe('true');

    mockStopRequestedAt = null;
    mockRunError = {
      message: 'Forge execution was cancelled.',
      stoppedRun: null,
      cancelled: true,
    };
    rerender(<ForgeExecution />);
    expect(keyboardOn()).toBe('forge-execution-error');
  });

  it('says it is stopping when it comes back while the abort is not answered', () => {
    mockStopRequestedAt = Date.now();
    render(<ForgeExecution />);
    expect(screen.getByTestId('forge-execution-status').textContent).toBe('STOPPING...');
    expect(screen.getByTestId('forge-abort-button').getAttribute('aria-disabled')).toBe('true');
  });

  describe('an abort the run does not answer', () => {
    /** What the screen says once the wait for the answer is over. */
    const UNANSWERED =
      'The run has not answered the stop yet. It may still be finishing a step: what it writes stays in the target org, and shows in History once the run answers.';

    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    /** Let `ms` pass. */
    function later(ms: number): void {
      act(() => {
        vi.advanceTimersByTime(ms);
      });
    }

    it('offers the way back to the start once the answer has not come in its time', () => {
      // STOPPING... had no way out: a run whose answer never came held the
      // screen until the panel was closed.
      mockStopRequestedAt = Date.now();
      render(<ForgeExecution />);

      later(STOP_ANSWER_WAIT_MS - 1_000);
      expect(screen.queryByTestId('forge-execution-stop-unanswered')).toBeNull();
      expect(screen.queryByTestId('forge-execution-leave')).toBeNull();

      later(1_000);

      expect(screen.getByTestId('forge-execution-status').textContent).toBe('STOPPING...');
      expect(screen.getByTestId('forge-execution-stop-unanswered').textContent).toContain(
        UNANSWERED,
      );
      expect(screen.queryByTestId('forge-execution-stopping')).toBeNull();
      expect(screen.getByTestId('forge-progress-status').textContent).toBe(UNANSWERED);
      fireEvent.click(screen.getByTestId('forge-execution-leave'));
      expect(mockLeaveStoppingRun).toHaveBeenCalledTimes(1);
    });

    it('offers it at once when the screen comes back after the wait was over', () => {
      // Counted by the screen, the wait started again each time the page came
      // back to a run still stopping.
      mockStopRequestedAt = Date.now() - STOP_ANSWER_WAIT_MS - 5_000;
      render(<ForgeExecution />);
      expect(screen.getByTestId('forge-execution-leave')).toBeTruthy();
    });

    it('waits only what is left of its time when the screen comes back before it was over', () => {
      mockStopRequestedAt = Date.now() - STOP_ANSWER_WAIT_MS + 10_000;
      render(<ForgeExecution />);
      expect(screen.queryByTestId('forge-execution-leave')).toBeNull();

      later(10_000);

      expect(screen.getByTestId('forge-execution-leave')).toBeTruthy();
    });

    it('waits its time on a run aborted while paused, whose clock stands still', () => {
      mockRunClock = { ...startedAgo(30), pausedSince: Date.now() - 10_000 };
      mockStopRequestedAt = Date.now();
      render(<ForgeExecution />);

      later(STOP_ANSWER_WAIT_MS);

      expect(screen.getByTestId('forge-execution-leave')).toBeTruthy();
    });

    it('offers nothing of the kind to a run the abort was answered for', () => {
      mockStopRequestedAt = Date.now() - STOP_ANSWER_WAIT_MS - 5_000;
      mockRunError = {
        message: 'Forge execution was aborted before it started. Nothing was written.',
        stoppedRun: null,
      };
      render(<ForgeExecution />);

      expect(screen.queryByTestId('forge-execution-stop-unanswered')).toBeNull();
      expect(screen.getByTestId('forge-execution-back-to-review')).toBeTruthy();
    });
  });

  it('asks before aborting, with nothing to type, and keeps the run going when told to', () => {
    // It asked to type "Abort" for a stop that writes nothing.
    render(<ForgeExecution />);

    fireEvent.click(screen.getByTestId('forge-abort-button'));
    expect(screen.queryByTestId('danger-input')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Keep running' }));

    expect(mockPostMessage).not.toHaveBeenCalled();
  });

  it('should render log stream', () => {
    render(<ForgeExecution />);
    expect(screen.getByTestId('logstream')).toBeDefined();
  });

  it('names its stop button as the question it opens names the stop', () => {
    // It said Abort, its question Stop the run, and Frozen's load Cancel run.
    render(<ForgeExecution />);
    const stopButton = screen.getByTestId('forge-abort-button');
    expect(stopButton.textContent).toBe('Stop the run');

    fireEvent.click(stopButton);
    expect(screen.getByRole('dialog', { name: 'Stop the run' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stop the run' })).toBeTruthy();
  });

  it('keeps Pause and Stop the run in a row that stays at the bottom of the panel', () => {
    // Under the graph's fixed height and the counters, the stop sat below the
    // fold of a 720-pixel panel while the run was writing.
    render(<ForgeExecution />);
    const row = screen.getByTestId('forge-execution-buttons');
    expect(row.className).toContain('sticky');
    expect(row.className).toContain('bottom-0');
    expect(row.contains(screen.getByTestId('forge-abort-button'))).toBe(true);
    expect(row.contains(screen.getByTestId('forge-pause-button'))).toBe(true);
  });

  it('should render log filter buttons', () => {
    render(<ForgeExecution />);
    expect(screen.getByTestId('log-filter-all')).toBeDefined();
    expect(screen.getByTestId('log-filter-errors')).toBeDefined();
    expect(screen.getByTestId('log-filter-warnings')).toBeDefined();
  });

  it('should filter logs to errors only', () => {
    mockLogs = [
      logLine('forge-log-1', 'info', 'Account: running (50%)'),
      logLine('forge-log-2', 'error', 'Case: error (0%)'),
    ];
    render(<ForgeExecution />);

    // Before filter: both entries should be visible
    const entriesBefore = screen.getAllByTestId('logstream-entry');
    expect(entriesBefore.length).toBe(2);

    // Click the Errors filter button
    fireEvent.click(screen.getByTestId('log-filter-errors'));

    // After filter: only the error entry should be visible
    const entriesAfter = screen.getAllByTestId('logstream-entry');
    expect(entriesAfter.length).toBe(1);
  });

  it('says the lines of the log in the interface language', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      mockLogs = [
        logLine('forge-log-1', 'info', 'Querying Account records...'),
        logLine('forge-log-2', 'error', 'Error on Case: INSUFFICIENT_ACCESS'),
      ];
      render(<ForgeExecution />);
      const said = screen.getAllByTestId('logstream-entry').map((line) => line.textContent);
      expect(said[0]).toContain('Lecture des enregistrements de Account');
      expect(said[1]).toMatch(/Case en échec.*INSUFFICIENT_ACCESS/);
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('should render 5 KPI cards including API calls', () => {
    render(<ForgeExecution />);
    const kpiCards = screen.getAllByTestId('kpi-card');
    expect(kpiCards.length).toBe(5);

    // The 5th KPI card should show the API calls sum (5+12 = 17)
    const values = screen.getAllByTestId('kpi-value');
    expect(values[4].textContent).toBe('17');
  });

  it('says the calls it shows are an estimate of discovery, not what the run consumed', () => {
    render(<ForgeExecution />);

    expect(screen.getAllByTestId('kpi-card')[4].textContent).toBe('Estimated API Calls17');
  });

  it('shows the calls the run has made so far in place of the estimate, once the run counts them', () => {
    // The tile gave discovery's estimate for the whole run, while the run
    // counted every call it sent: the calls made came with the results alone.
    mockApiCallsSoFar = 6;
    render(<ForgeExecution />);

    expect(screen.getAllByTestId('kpi-card')[4].textContent).toBe('API Calls So Far6');
  });

  it('shows a run that has made no call yet as a count of zero, not as the estimate', () => {
    mockApiCallsSoFar = 0;
    render(<ForgeExecution />);

    expect(screen.getAllByTestId('kpi-card')[4].textContent).toBe('API Calls So Far0');
  });

  it('gives no estimate of the calls of a run whose objects nobody counted, rather than zero', () => {
    // A starter template's graph skips discovery and holds each estimate at a
    // placeholder zero: the card read "API Calls 0" all through the run.
    mockGraph = {
      ...mockGraph,
      nodes: mockGraph.nodes.map((node) => ({
        ...node,
        recordCountUnknown: true,
        estimatedApiCalls: 0,
      })),
    };
    render(<ForgeExecution />);

    expect(screen.getAllByTestId('kpi-value')[4].textContent).toBe('—');
  });

  it('shows the log the store kept, not one of its own that a new mount starts empty', () => {
    mockLogs = [
      logLine('forge-log-1', 'info', 'Account: done (100%)'),
      logLine('forge-log-2', 'info', 'Contact: running (10%)'),
    ];
    render(<ForgeExecution />);

    const entries = screen.getAllByTestId('logstream-entry');
    expect(entries.map((entry) => entry.textContent)).toEqual([
      expect.stringContaining('Account: done (100%)'),
      expect.stringContaining('Contact: running (10%)'),
    ]);
  });

  it('should display ETA in the top bar', () => {
    render(<ForgeExecution />);
    expect(screen.getByTestId('forge-execution-eta')).toBeDefined();
  });

  /* ---- aria-pressed on external filter buttons ---- */
  it('should have aria-pressed matching logFilter state', () => {
    render(<ForgeExecution />);
    expect(screen.getByTestId('log-filter-all').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('log-filter-errors').getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('log-filter-warnings').getAttribute('aria-pressed')).toBe('false');
  });

  it('should toggle aria-pressed when clicking a filter button', () => {
    render(<ForgeExecution />);
    fireEvent.click(screen.getByTestId('log-filter-errors'));
    expect(screen.getByTestId('log-filter-all').getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('log-filter-errors').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('log-filter-warnings').getAttribute('aria-pressed')).toBe('false');
  });

  it('logs the stop asked in a line of its own, in the words of Stop the run', () => {
    // The button and its question said Stop the run; the log said ABORTED.
    render(<ForgeExecution />);

    expect(screen.getByTestId('forge-abort-button').textContent).toBe('Stop the run');
    fireEvent.click(screen.getByTestId('forge-abort-button'));
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));

    expect(mockAddLog).toHaveBeenCalledWith(
      expect.objectContaining({ level: 'warn', message: 'STOP ASKED', id: expect.any(String) }),
    );
  });

  describe('a run an error stopped', () => {
    /** A run the extension kept, with what it had created before it stopped. */
    const WROTE_ONE: ForgeExecutionResult = {
      forgeId: 'forge-stopped',
      status: 'failure',
      graph: makeMockGraph(),
      duration: 3_000,
      timestamp: '2026-09-24T08:00:00.000Z',
      idRemapCount: 1,
      createdCount: 1,
    };

    it('says the checkpoint it took first was deleted, when the error says it wrote nothing', () => {
      mockRunError = {
        message: 'The mute was refused.',
        stoppedRun: null,
        checkpoint: { state: 'deleted', deleted: 'nothingWritten' },
      };
      render(<ForgeExecution />);

      expect(screen.getByTestId('forge-execution-checkpoint-deleted').textContent).toBe(
        'The checkpoint taken before the run was deleted: the run wrote nothing.',
      );
    });

    it('says why it stopped, in an alert, and has nothing left to pause or abort', () => {
      // After the error, Pause and Abort stayed on screen, disabled, and
      // nothing else: the only way off was to leave the page.
      mockRunError = { message: 'Insert failed', stoppedRun: null };
      render(<ForgeExecution />);

      expect(screen.getByTestId('forge-execution-status').textContent).toBe('STOPPED');
      const alert = screen.getByRole('alert');
      expect(alert.getAttribute('data-testid')).toBe('forge-execution-error');
      expect(alert.textContent).toContain('The run stopped before its end: Insert failed');
      expect(screen.queryByTestId('forge-pause-button')).toBeNull();
      expect(screen.queryByTestId('forge-abort-button')).toBeNull();
      expect(screen.queryByTestId('forge-execution-eta')).toBeNull();
    });

    it('says what the error that stopped it means and what to do, with its row in the guide', () => {
      // The platform's code and its English words were all the screen said.
      mockRunError = {
        message: 'REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.',
        code: 'EXECUTE_ERROR',
        stoppedRun: null,
      };
      render(<ForgeExecution />);

      const alert = screen.getByRole('alert');
      expect(within(alert).getByTestId('forge-execution-error-message').textContent).toBe(
        'The run stopped before its end: REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.',
      );
      const hint = within(alert).getByTestId('error-hint');
      expect(hint.textContent).toContain(i18n.t('errors.requestLimit.forge.explanation'));
      expect(hint.textContent).toContain(i18n.t('errors.requestLimit.forge.action'));
      expect(
        within(hint)
          .getByRole('link', { name: 'REQUEST_LIMIT_EXCEEDED in the Forge guide' })
          .getAttribute('href'),
      ).toBe(`${FORGE_GUIDE_URL}#error-request-limit-exceeded`);
    });

    it('says what a refusal of its own means by its code, its message naming none', () => {
      // "Another Forge run is still under way…" was said in English, in every
      // language, with nothing under it.
      mockRunError = {
        message:
          'Another Forge run is still under way in this window: start this one once it has ended.',
        code: 'FORGE_RUNNING',
        stoppedRun: null,
      };
      render(<ForgeExecution />);

      const hint = within(screen.getByRole('alert')).getByTestId('error-hint');
      expect(hint.textContent).toContain(i18n.t('errors.forgeRunning.explanation'));
      expect(hint.textContent).toContain(i18n.t('errors.forgeRunning.action'));
      expect(within(hint).queryByRole('link')).toBeNull();
    });

    it('says once what to do of a run whose certificate was refused, no hint repeating it', () => {
      const action = i18n.t('errors.certificateNotTrusted.action');
      mockRunError = {
        message: `${i18n.t('errors.certificateNotTrusted.named', { org: 'UAT' })} ${action}`,
        code: 'CERTIFICATE_NOT_TRUSTED',
        stoppedRun: null,
      };
      render(<ForgeExecution />);

      expect(screen.getByRole('alert').textContent?.split(action)).toHaveLength(2);
      expect(screen.queryByTestId('error-hint')).toBeNull();
    });

    it.each([
      ['DUPLICATE', 'The same run was sent again within a minute.', 'duplicateRun'],
      ['FORGE_RUNNING', 'Another Forge run is still under way in this window.', 'forgeRunning'],
    ])(
      'says a run refused before it started once, in the words of its code (%s)',
      (code, message, key) => {
        // "The run stopped before its end: Duplicate forge operation: forge:…",
        // two org ids and eighty objects, stood above the sentence that says it.
        mockRunError = { message, code, stoppedRun: null };
        render(<ForgeExecution />);

        const alert = screen.getByRole('alert');
        expect(alert.textContent).not.toContain(message);
        expect(alert.textContent).not.toContain('The run stopped before its end');
        expect(within(alert).getByTestId('error-hint').textContent).toBe(
          `${i18n.t(`errors.${key}.explanation`)}→ ${i18n.t(`errors.${key}.action`)}`,
        );
        expect(within(alert).getByTestId('forge-execution-back-to-review')).toBeTruthy();
      },
    );

    it('says the error alone when nothing is known of what it means', () => {
      mockRunError = {
        message: 'Forge execution was aborted before it started. Nothing was written.',
        code: 'EXECUTE_ERROR',
        stoppedRun: null,
      };
      render(<ForgeExecution />);

      expect(screen.getByRole('alert').textContent).toContain(
        'Forge execution was aborted before it started.',
      );
      expect(screen.queryByTestId('error-hint')).toBeNull();
    });

    it('goes back to the Review when its error says nothing of what it wrote', () => {
      mockRunError = { message: 'Insert failed', stoppedRun: null };
      render(<ForgeExecution />);

      expect(screen.queryByTestId('forge-execution-error-written')).toBeNull();
      expect(screen.queryByTestId('forge-execution-see-stopped')).toBeNull();
      fireEvent.click(screen.getByTestId('forge-execution-back-to-review'));

      expect(mockReviewAgain).toHaveBeenCalledTimes(1);
    });

    it('says what it had created, and shows it, when its error says', () => {
      mockRunError = { message: 'Insert failed', stoppedRun: WROTE_ONE };
      render(<ForgeExecution />);

      expect(screen.getByTestId('forge-execution-error-written').textContent).toBe(
        'Before it stopped, it had created 1 record in the target org.',
      );
      expect(screen.queryByTestId('forge-execution-back-to-review')).toBeNull();
      fireEvent.click(screen.getByTestId('forge-execution-see-stopped'));

      expect(mockShowStoppedRun).toHaveBeenCalledTimes(1);
    });

    it('counts no record of a run whose only call had no answer, and says what may be there and how to finish', () => {
      // It said "it had created 0 records" of a target that may hold 200.
      mockRunError = {
        message: 'The target could no longer be written to.',
        stoppedRun: {
          ...WROTE_ONE,
          idRemapCount: 0,
          createdCount: 0,
          mayHaveBeenWritten: [
            { objectApiName: 'Account', sourceIds: ['001000000000001AAA', '001000000000002AAA'] },
          ],
          resumable: true,
        },
      };
      render(<ForgeExecution />);

      expect(screen.getByTestId('forge-execution-error-written').textContent).toBe(
        'A call to the target org never had its answer: 2 records may be there. ' +
          '“Resume where it stopped”, on its results, looks at what the target org holds and finishes the run.',
      );
      expect(screen.getByTestId('forge-execution-see-stopped')).toBeTruthy();
    });

    it('says the records a run that created none left in Draft', () => {
      mockRunError = {
        message: 'The target could no longer be written to.',
        stoppedRun: {
          ...WROTE_ONE,
          idRemapCount: 0,
          createdCount: 0,
          errors: [
            {
              objectApiName: 'Order',
              stage: 'insert',
              failedCount: 1,
              attemptedCount: 1,
              samples: [],
              leftDraft: true,
            },
          ],
        },
      };
      render(<ForgeExecution />);

      expect(screen.getByTestId('forge-execution-error-written').textContent).toBe(
        'Before it stopped, it left 1 record in Draft in the target org.',
      );
    });

    it('says a run the user stopped was stopped, as Stop the run said, not the abort’s words as an error, and shows what it wrote', () => {
      mockRunError = {
        message: 'Forge execution was aborted by user request.',
        code: 'RUN_CANCELLED',
        cancelled: true,
        stoppedRun: WROTE_ONE,
      };
      render(<ForgeExecution />);

      expect(screen.queryByRole('alert')).toBeNull();
      const notice = screen.getByTestId('forge-execution-error');
      expect(notice.getAttribute('role')).toBe('status');
      expect(screen.getByTestId('forge-execution-error-message').textContent).toBe(
        'You stopped the run before its end.',
      );
      expect(notice.textContent).not.toContain('aborted by user request');
      expect(screen.queryByTestId('error-hint')).toBeNull();
      expect(screen.getByTestId('forge-execution-error-written').textContent).toBe(
        'Before it stopped, it had created 1 record in the target org.',
      );
      // Its results, where its records can be removed, are a click away.
      fireEvent.click(screen.getByTestId('forge-execution-see-stopped'));
      expect(mockShowStoppedRun).toHaveBeenCalledTimes(1);
    });

    it('stops its clock', () => {
      vi.useFakeTimers();
      try {
        mockRunError = { message: 'Insert failed', stoppedRun: null };
        mockRunClock = { ...startedAgo(12), endedAt: Date.now() };
        render(<ForgeExecution />);
        expect(screen.getByTestId('forge-execution-timer').textContent).toBe('Elapsed: 00:12');

        act(() => {
          vi.advanceTimersByTime(5_000);
        });

        expect(screen.getByTestId('forge-execution-timer').textContent).toBe('Elapsed: 00:12');
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

describe('ForgeExecution progress for assistive technology', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGraph = makeMockGraph();
    mockLogs = [];
    mockRunError = null;
    mockRunClock = startedAgo(0);
    mockStopRequestedAt = null;
    mockApiCallsSoFar = null;
  });

  it('draws the run progress with a named progress bar', () => {
    render(<ForgeExecution />);
    const bar = screen.getByRole('progressbar', { name: 'Forge progress' });
    expect(bar.getAttribute('aria-valuetext')).toMatch(/^\d+%$/);
    expect(screen.getByTestId('forge-execution-progress').contains(bar)).toBe(true);
    expect((bar.firstChild as HTMLElement).className).toContain('bg-forge');
  });

  it('announces the run progress in a polite status region', () => {
    render(<ForgeExecution />);
    const region = screen.getByTestId('forge-progress-status');
    expect(region.getAttribute('role')).toBe('status');
    expect(region.getAttribute('aria-live')).toBe('polite');
    const value = screen.getByRole('progressbar').getAttribute('aria-valuenow');
    expect(region.textContent).toBe(`Forge progress: ${value}%`);
  });

  describe('the last announcement of a run', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    /** Mark the named objects done in the graph the store hands out. */
    function finish(...names: string[]): void {
      mockGraph = {
        ...mockGraph,
        nodes: mockGraph.nodes.map((node) =>
          names.includes(node.objectApiName) ? { ...node, status: 'done' as const } : node,
        ),
      };
    }

    /**
     * A run at 50% whose third object finishes within the announcement
     * interval; gives back the region, and a way to draw the screen again from
     * what the store then holds.
     *
     * The graph is Account done, Contact running, Opportunity queued, Case in
     * error — so two of its four nodes have settled before anything happens.
     * These numbers used to be 25% and 50%: the bar counted only the nodes that
     * succeeded, so the failed Case read as outstanding work and the run could
     * never reach 100%.
     */
    function runUnderway(): { region: HTMLElement; redraw: () => void } {
      vi.useFakeTimers();
      const view = render(<ForgeExecution />);
      const redraw = (): void => view.rerender(<ForgeExecution />);
      const region = screen.getByTestId('forge-progress-status');
      expect(region.textContent).toBe('Forge progress: 50%');
      finish('Contact');
      redraw();
      expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('75');
      // Mid-run values wait for the interval.
      expect(region.textContent).toBe('Forge progress: 50%');
      return { region, redraw };
    }

    it('says the run is finishing as soon as its last object settles', () => {
      // At once, not at the next interval: heard as "100%", the bar said the
      // run was over while its last steps were still to come.
      const { region, redraw } = runUnderway();
      finish('Opportunity');
      redraw();
      expect(region.textContent).toBe(
        'Every object on the graph has settled. The run is finishing; its results follow once it is done.',
      );
    });

    it('says no percentage more of a run an error stopped: the page says where, the alert why', () => {
      // Drawn again as the page came back, the region said the last
      // percentage of a run that had ended as though it went on.
      const { region, redraw } = runUnderway();
      mockRunError = { message: 'Insert failed', stoppedRun: null };
      redraw();
      expect(region.textContent).toBe('');
    });

    it('counts a skipped node as settled, so a run of skips reaches 100%', () => {
      // Back-to-back skips used to leave their nodes "queued" forever: the
      // throttle coalesced the events and the bar never passed done/total.
      vi.useFakeTimers();
      mockGraph = {
        ...mockGraph,
        nodes: mockGraph.nodes.map((node) => ({ ...node, status: 'skipped' as const })),
      };
      render(<ForgeExecution />);
      expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('100');
    });
  });
});

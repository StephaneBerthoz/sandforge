import { beforeAll, describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, within, fireEvent } from '@testing-library/react';
import type { ForgeExecutionResult, ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import i18n from '../../i18n';
import { useForgeStore } from '../../stores/useForgeStore';
import { STOP_ANSWER_WAIT_MS } from './ForgeExecution';
import { ForgePage } from './ForgePage';
import { loadHintWords } from '../../hooks/useHintWords';

/*
 * The page with the real store, left and come back to as the side bar leaves
 * it: unmounted, then mounted again. What a run reports while the page is
 * away, and how it ends, has to be there when it comes back, which only the
 * store, the page and the screens together can show.
 */

const stableApi = {
  postMessage: vi.fn(),
  getState: () => undefined,
  setState: () => undefined,
};
/*
 * The input step's other panels come in chunks of their own
 * (forgeInputPanels.test.tsx); here they are drawn at once.
 */
vi.mock('./forgeInputPanels', async () => ({
  ForgeHistoryPanel: (await import('./ForgeHistoryPanel')).ForgeHistoryPanel,
  ForgeTemplatePanel: (await import('./ForgeTemplatePanel')).ForgeTemplatePanel,
  ForgeAIPanel: (await import('./ForgeAIPanel')).ForgeAIPanel,
}));

vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => stableApi,
  getVscodeApi: () => stableApi,
}));

vi.mock('../../stores/useOrgStore', () => ({
  useOrgStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      orgs: [
        { id: 'org-target', alias: 'Target', orgType: 'Sandbox', status: 'connected', tags: [] },
      ],
      selectedOrgId: 'org-target',
    }),
}));

vi.mock('../../stores/useAppStore', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ navigate: vi.fn(), currentRoute: 'forge' }),
}));

/* The graph comes in a chunk of its own (lazyGraph.test.tsx); here it is drawn at once. */
vi.mock('../../components/graph/lazyGraph', async () => ({
  LiveGraph: (await import('../../components/graph/LiveGraph')).LiveGraph,
}));

/*
 * The steps past the input come in chunks of their own (forgeSteps.test.tsx);
 * here they are drawn at once, as the page draws them once loaded.
 */
vi.mock('./forgeSteps', async () => ({
  ForgeDiscovery: (await import('./ForgeDiscovery')).ForgeDiscovery,
  ForgeReview: (await import('./ForgeReview')).ForgeReview,
  ForgeExecution: (await import('./ForgeExecution')).ForgeExecution,
  ForgeResults: (await import('./ForgeResults')).ForgeResults,
  preloadStepsAfter: () => undefined,
}));

vi.mock('../../components/graph/LiveGraph', () => ({
  LiveGraph: () => <div data-testid="live-graph" />,
}));

/** The request that started the run on screen. */
const RUN_REQUEST = 'wv-forge-run';

/** What the extension says of a run whose session expired under it. */
const SESSION_EXPIRED = 'INVALID_SESSION_ID: Session expired or invalid';

function node(objectApiName: string, level: number): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 400,
    fieldCount: 20,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 15,
    estimatedSizeMB: 0,
    estimatedApiCalls: 2,
    batchStrategy: 'auto',
  };
}

const GRAPH: ForgeGraph = {
  nodes: [node('Opportunity', 0), node('OpportunityLineItem', 1)],
  edges: [],
  totalRecords: 800,
  estimatedSizeMB: 1,
  estimatedDurationSeconds: 10,
};

/** The run as the history keeps it: the opportunity and a line item it created before it stopped. */
const STOPPED_RUN: ForgeExecutionResult = {
  forgeId: 'forge-stopped',
  status: 'failure',
  graph: GRAPH,
  duration: 4_000,
  timestamp: '2026-09-24T08:00:00.000Z',
  idRemapCount: 2,
  idRemapTable: {
    '006000000000001SRC': '006000000000001TGT',
    '00k000000000001SRC': '00k000000000001TGT',
  },
  idRemapCreated: [
    { objectApiName: 'Opportunity', sourceIds: ['006000000000001SRC'] },
    { objectApiName: 'OpportunityLineItem', sourceIds: ['00k000000000001SRC'] },
  ],
  createdCount: 2,
  linkedExistingCount: 0,
  readByObject: [
    { objectApiName: 'Opportunity', read: 1 },
    { objectApiName: 'OpportunityLineItem', read: 2 },
  ],
  failedReads: [],
};

/** The extension posting `type` for the run on screen. */
function host(type: string, payload: Record<string, unknown>): void {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          id: `host-${type}-${Math.random()}`,
          type,
          timestamp: Date.now(),
          correlationId: RUN_REQUEST,
          payload,
        },
      }),
    );
  });
}

/** The run's error, as `sendHandlerError` posts it. */
function stopped(message: string, result?: ForgeExecutionResult): void {
  host('forge:execute:error', {
    message,
    code: 'EXECUTE_ERROR',
    retryable: true,
    ...(result ? { result } : {}),
  });
}

/** What the log on screen says, line by line. */
function logLines(): string[] {
  return screen.getAllByTestId('logstream-entry').map((entry) => entry.textContent ?? '');
}

beforeEach(() => {
  const store = useForgeStore.getState();
  store.reset();
  store.setConfig({
    inputMode: 'record',
    recordId: '006000000000001SRC',
    depth: 'direct',
    sourceOrgId: 'org-source',
    targetOrgId: 'org-target',
    anonymizePII: false,
    skipEmpty: false,
    batchSize: 'auto',
  });
  store.setGraph(GRAPH);
  store.setExecutionRequestId(RUN_REQUEST);
  store.setPhase('execution');
});

// The words of a hint, fetched by the first one shown, are in.
beforeAll(async () => {
  await loadHintWords();
});

describe('ForgePage — a run that stops on an error', () => {
  it('says why it stopped and what it had created, and shows what it wrote', async () => {
    render(<ForgePage />);
    host('forge:progress', { objectName: 'Opportunity', status: 'done', progress: 100 });
    host('forge:progress', { objectName: 'OpportunityLineItem', status: 'running', progress: 50 });

    stopped(SESSION_EXPIRED, STOPPED_RUN);

    // The store took the run's messages while the execution screen's chunk came.
    expect((await screen.findByTestId('forge-execution-status')).textContent).toBe('STOPPED');
    const error = screen.getByTestId('forge-execution-error');
    expect(error.getAttribute('role')).toBe('alert');
    expect(error.textContent).toContain(`The run stopped before its end: ${SESSION_EXPIRED}`);
    expect(screen.getByTestId('forge-execution-error-written').textContent).toBe(
      'Before it stopped, it had created 2 records in the target org.',
    );
    // Pause and Abort had nothing left to act on, and stayed as the only
    // controls on the screen.
    expect(screen.queryByTestId('forge-pause-button')).toBeNull();
    expect(screen.queryByTestId('forge-abort-button')).toBeNull();
    // One object of two had settled.
    expect(screen.getByTestId('forge-run-stopped-status').textContent).toBe(
      'Forge stopped at 50%.',
    );

    fireEvent.click(screen.getByTestId('forge-execution-see-stopped'));

    const results = await screen.findByTestId('forge-results');
    expect(within(results).getAllByTestId('kpi-value')[0].textContent).toBe('2');
    expect(within(results).getByTestId('forge-results-stopped-message').textContent).toBe(
      `The run stopped before its end: ${SESSION_EXPIRED}.`,
    );
    expect(within(results).getAllByTestId('forge-id-mapping-row')).toHaveLength(2);
    expect(useForgeStore.getState().result).toEqual(STOPPED_RUN);
  });

  it('says a run the user cancelled after it wrote was cancelled, on the run and in what it wrote, with its removal offered', async () => {
    // Sent as EXECUTE_ERROR, a cancelled run read as one that failed on the
    // abort's English words.
    render(<ForgePage />);
    host('forge:progress', { objectName: 'Opportunity', status: 'done', progress: 100 });

    host('forge:execute:error', {
      message: 'Forge execution was aborted by user request.',
      code: 'RUN_CANCELLED',
      retryable: true,
      result: { ...STOPPED_RUN, status: 'partial', cancelled: true },
    });

    const notice = screen.getByTestId('forge-execution-error');
    expect(notice.getAttribute('role')).toBe('status');
    expect(notice.textContent).toContain(i18n.t('forgeRun.runCancelled'));
    expect(notice.textContent).not.toContain('aborted by user request');

    fireEvent.click(screen.getByTestId('forge-execution-see-stopped'));

    const results = await screen.findByTestId('forge-results');
    expect(within(results).getByTestId('forge-results-stopped-message').textContent).toBe(
      i18n.t('forgeRun.runCancelled'),
    );
    expect(within(results).getByTestId('forge-results-stopped').dataset.cancelled).toBe('true');
    expect(within(results).getByTestId('forge-results-removal')).toBeTruthy();
  });

  it('says what the error means and what to do, with its row in the guide, on the run and in what it wrote', async () => {
    render(<ForgePage />);
    host('forge:progress', { objectName: 'Opportunity', status: 'done', progress: 100 });

    stopped('REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.', STOPPED_RUN);

    // The kind of failure is kept with the words, as the extension keyed it.
    expect(useForgeStore.getState().runError?.code).toBe('EXECUTE_ERROR');
    const explanation = i18n.t('errors.requestLimit.forge.explanation');
    const onTheRun = within(screen.getByTestId('forge-execution-error'));
    expect(onTheRun.getByTestId('error-hint').textContent).toContain(explanation);
    expect(onTheRun.getByRole('link').getAttribute('href')).toMatch(
      /forge-quickstart\.md#error-request-limit-exceeded$/,
    );

    fireEvent.click(screen.getByTestId('forge-execution-see-stopped'));

    const results = await screen.findByTestId('forge-results');
    const stoppedBanner = within(within(results).getByTestId('forge-results-stopped'));
    expect(stoppedBanner.getByTestId('error-hint').textContent).toContain(explanation);
    expect(stoppedBanner.getByRole('link').getAttribute('href')).toMatch(
      /forge-quickstart\.md#error-request-limit-exceeded$/,
    );
  });

  it('goes back to the Review of a run that said nothing of what it wrote', async () => {
    render(<ForgePage />);
    host('forge:progress', { objectName: 'Opportunity', status: 'running', progress: 10 });

    stopped(SESSION_EXPIRED);

    expect(screen.queryByTestId('forge-execution-error-written')).toBeNull();
    expect(screen.queryByTestId('forge-execution-see-stopped')).toBeNull();

    fireEvent.click(screen.getByTestId('forge-execution-back-to-review'));

    await screen.findByTestId('forge-review');
    // The graph comes back as discovery left it, for the run started next.
    expect(useForgeStore.getState().graph?.nodes.map((n) => n.status)).toEqual(['idle', 'idle']);
  });

  it('keeps the error and the log when the page is left and come back to', () => {
    const { unmount } = render(<ForgePage />);
    host('forge:progress', { objectName: 'Opportunity', status: 'done', progress: 100 });
    stopped(SESSION_EXPIRED);

    unmount();
    render(<ForgePage />);

    // It came back as a run under way: "FORGING...", its log emptied, and
    // nothing to say it had stopped.
    expect(screen.getByTestId('forge-execution-status').textContent).toBe('STOPPED');
    expect(screen.getByTestId('forge-execution-error').textContent).toContain(SESSION_EXPIRED);
    const lines = logLines();
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('Opportunity: Done (100%)');
    expect(lines[1]).toContain(SESSION_EXPIRED);
  });

  it('takes the error that comes while the page is away', () => {
    const { unmount } = render(<ForgePage />);
    host('forge:progress', { objectName: 'Opportunity', status: 'done', progress: 100 });
    unmount();

    stopped(SESSION_EXPIRED, STOPPED_RUN);
    render(<ForgePage />);

    expect(screen.getByTestId('forge-execution-error').textContent).toContain(SESSION_EXPIRED);
    expect(screen.getByTestId('forge-execution-error-written').textContent).toBe(
      'Before it stopped, it had created 2 records in the target org.',
    );
    expect(screen.getByTestId('forge-run-stopped-status').textContent).toBe(
      'Forge stopped at 50%.',
    );
  });
});

describe('ForgePage — a run the user aborts', () => {
  /** What the executor says of a run a cancel stopped. */
  const ABORTED =
    'Forge execution was aborted by user request. Remaining objects were not processed.';

  /** The run as the history keeps it once a cancel stopped it: the opportunity it created. */
  const CANCELLED_RUN: ForgeExecutionResult = {
    ...STOPPED_RUN,
    forgeId: 'forge-cancelled',
    status: 'partial',
    cancelled: true,
    idRemapCount: 1,
    idRemapTable: { '006000000000001SRC': '006000000000001TGT' },
    idRemapCreated: [{ objectApiName: 'Opportunity', sourceIds: ['006000000000001SRC'] }],
    createdCount: 1,
    readByObject: [{ objectApiName: 'Opportunity', read: 1 }],
  };

  /** Abort the run from its screen, confirmed as the dialog asks. */
  function abort(): void {
    fireEvent.click(screen.getByTestId('forge-abort-button'));
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
  }

  /** The types of the messages the page posted to the extension. */
  function posted(): string[] {
    return stableApi.postMessage.mock.calls.map(
      (call) => (call[0] as { payload: { type: string } }).payload.type,
    );
  }

  beforeEach(() => {
    stableApi.postMessage.mockClear();
  });

  it('stays on its screen saying it is stopping, then says what the run wrote and shows it', async () => {
    // The abort went back to the input screen at once: the answer, which
    // carries what the run had written, came to no screen.
    render(<ForgePage />);
    host('forge:progress', { objectName: 'Opportunity', status: 'done', progress: 100 });

    abort();

    expect(posted()).toContain('forge:abort');
    expect(screen.queryByTestId('forge-input')).toBeNull();
    expect(screen.getByTestId('forge-execution-status').textContent).toBe('STOPPING...');
    expect(screen.getByTestId('forge-execution-stopping')).toBeTruthy();

    stopped(ABORTED, CANCELLED_RUN);

    expect(screen.getByTestId('forge-execution-status').textContent).toBe('STOPPED');
    expect(screen.getByTestId('forge-execution-error').textContent).toContain(ABORTED);
    expect(screen.getByTestId('forge-execution-error-written').textContent).toBe(
      'Before it stopped, it had created 1 record in the target org.',
    );
    expect(screen.getByTestId('forge-run-stopped-status').textContent).toBe(
      'Forge stopped at 50%.',
    );

    fireEvent.click(screen.getByTestId('forge-execution-see-stopped'));

    const results = await screen.findByTestId('forge-results');
    expect(within(results).getAllByTestId('forge-id-mapping-row')).toHaveLength(1);
    // Stopped, not completed, and what it never reached is still to write:
    // no object of it reads failed.
    expect(within(results).getByTestId('forge-results-timestamp').textContent).toMatch(
      /^Stopped: /,
    );
    expect(within(results).getByTestId('forge-retry-failed').textContent).toBe('Write the rest');
  });

  it('keeps saying it is stopping when the page is left, and has the answer that came meanwhile', () => {
    const { unmount } = render(<ForgePage />);
    abort();
    unmount();

    const again = render(<ForgePage />);
    expect(screen.getByTestId('forge-execution-status').textContent).toBe('STOPPING...');
    expect(screen.getByTestId('forge-abort-button').getAttribute('aria-disabled')).toBe('true');
    again.unmount();

    stopped(ABORTED, CANCELLED_RUN);
    render(<ForgePage />);

    expect(screen.getByTestId('forge-execution-status').textContent).toBe('STOPPED');
    expect(screen.getByTestId('forge-execution-see-stopped')).toBeTruthy();
  });

  it('goes back to the Review of a run the abort stopped before it wrote', async () => {
    render(<ForgePage />);
    abort();

    stopped('Forge execution was aborted before it started. Nothing was written.');

    expect(screen.queryByTestId('forge-execution-see-stopped')).toBeNull();
    fireEvent.click(screen.getByTestId('forge-execution-back-to-review'));
    await screen.findByTestId('forge-review');
  });

  it('goes back to the start once the abort has waited its time, and reads the recent runs again when the run answers', async () => {
    // STOPPING... had no way out: a run whose answer never came held the
    // page on it until the panel was closed.
    render(<ForgePage />);
    host('forge:progress', { objectName: 'Opportunity', status: 'done', progress: 100 });
    abort();
    expect(screen.queryByTestId('forge-execution-leave')).toBeNull();
    // The abort asked as long ago as the screen waits for its answer.
    act(() => {
      useForgeStore.setState((state) => ({
        stopRequestedAt: (state.stopRequestedAt ?? Date.now()) - STOP_ANSWER_WAIT_MS,
      }));
    });

    fireEvent.click(await screen.findByTestId('forge-execution-leave'));

    await screen.findByTestId('forge-input');
    const historyReads = (): number => posted().filter((t) => t === 'forge:history:list').length;
    const readsBefore = historyReads();
    stopped(ABORTED, CANCELLED_RUN);

    // The answer takes the page nowhere: the run is in the extension's history
    // by then, and the recent runs are read again to show it.
    expect(screen.getByTestId('forge-input')).toBeTruthy();
    expect(screen.queryByTestId('forge-execution-error')).toBeNull();
    expect(historyReads()).toBe(readsBefore + 1);
  });
});

describe('ForgePage — the clock and the pause of a run left and come back to', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A run on screen started now, by a clock the test moves. */
  function startedNow(): void {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-24T10:00:00.000Z'));
    useForgeStore.getState().setExecutionRequestId(RUN_REQUEST);
  }

  /** Let `seconds` pass. */
  function later(seconds: number): void {
    act(() => {
      vi.advanceTimersByTime(seconds * 1000);
    });
  }

  function timer(): string {
    return screen.getByTestId('forge-execution-timer').textContent ?? '';
  }

  it('goes on counting from when the run started, not from when the page came back', () => {
    // Counted by the screen, Elapsed started again at 00:00.
    startedNow();
    const { unmount } = render(<ForgePage />);
    later(5);
    expect(timer()).toBe('Elapsed: 00:05');
    unmount();

    later(10);
    render(<ForgePage />);

    expect(timer()).toBe('Elapsed: 00:15');
  });

  it('comes back paused, with Resume, its clock having stood still while it was held', () => {
    // A paused run came back reading FORGING..., with Pause to press again.
    startedNow();
    const { unmount } = render(<ForgePage />);
    later(4);
    fireEvent.click(screen.getByTestId('forge-pause-button'));
    unmount();

    later(60);
    render(<ForgePage />);

    expect(screen.getByTestId('forge-execution-status').textContent).toBe('PAUSED');
    expect(screen.getByTestId('forge-pause-button').textContent).toContain('Resume');
    expect(timer()).toBe('Elapsed: 00:04');

    fireEvent.click(screen.getByTestId('forge-pause-button'));
    later(3);

    expect(screen.getByTestId('forge-execution-status').textContent).toBe('FORGING...');
    expect(timer()).toBe('Elapsed: 00:07');
  });
});

describe('ForgePage — the calls a run makes', () => {
  /** The execution screen's calls tile: its label, then its value. */
  function callsTile(): string {
    return screen.getAllByTestId('kpi-card')[4].textContent ?? '';
  }

  it('gives discovery’s estimate until the run counts its calls, then the calls made so far', () => {
    // The tile said the estimate for the whole run while the run counted every
    // call it sent: the calls made came with the results alone.
    const { unmount } = render(<ForgePage />);
    expect(callsTile()).toBe('Estimated API Calls4');

    host('forge:progress', { objectName: 'Opportunity', status: 'running', apiCalls: 6 });
    expect(callsTile()).toBe('API Calls So Far6');

    // Left and come back to, the tile shows the calls where they stand.
    unmount();
    host('forge:progress', { objectName: 'Opportunity', status: 'done', apiCalls: 9 });
    render(<ForgePage />);
    expect(callsTile()).toBe('API Calls So Far9');
  });
});

describe('ForgePage — a run left while it goes on', () => {
  it('shows where each object stands when come back to, not where it stood when left', () => {
    const { unmount } = render(<ForgePage />);
    host('forge:progress', { objectName: 'Opportunity', status: 'running', progress: 40 });
    unmount();

    host('forge:progress', { objectName: 'Opportunity', status: 'done', progress: 100 });
    host('forge:progress', { objectName: 'OpportunityLineItem', status: 'running', progress: 10 });
    render(<ForgePage />);

    // Done, Running, Queued, Failed: Opportunity still read "running" and its
    // line items "queued", and the log started empty.
    const [done, running, queued, failed] = screen
      .getAllByTestId('kpi-value')
      .map((value) => value.textContent);
    expect([done, running, queued, failed]).toEqual(['1', '1', '0', '0']);
    expect(logLines()).toHaveLength(3);
    expect(logLines()[2]).toContain('OpportunityLineItem: Running (10%)');
  });

  it('still takes nothing another run reports while the page is away', () => {
    const { unmount } = render(<ForgePage />);
    unmount();

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            id: 'host-other',
            type: 'forge:progress',
            timestamp: Date.now(),
            correlationId: 'wv-forge-other',
            payload: { objectName: 'Opportunity', status: 'done', progress: 100 },
          },
        }),
      );
    });
    render(<ForgePage />);

    expect(useForgeStore.getState().graph?.nodes.map((n) => n.status)).toEqual(['idle', 'idle']);
    expect(screen.getByTestId('logstream-empty')).toBeTruthy();
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import type { ForgeConfig, ForgeExecutionResult, ForgeGraph } from '@sandforge/shared';
import i18n from '../../i18n';
import { useForgeStore } from '../../stores/useForgeStore';
import { ForgePage } from './ForgePage';

/*
 * A clone taken up from the history, refused at the question, then taken up
 * again and written: with the real store, the page and its screens, since the
 * words of the refusal are kept by one, drawn by two others, and were to be
 * forgotten by a fourth.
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
        { id: 'org-source', alias: 'Source', orgType: 'Sandbox', status: 'connected', tags: [] },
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

const CONFIG: ForgeConfig = {
  inputMode: 'record',
  recordId: '001000000000001AAA',
  depth: 'direct',
  sourceOrgId: 'org-source',
  targetOrgId: 'org-target',
  anonymizePII: false,
  skipEmpty: false,
  batchSize: 'auto',
};

const GRAPH: ForgeGraph = {
  nodes: [
    {
      objectApiName: 'Account',
      recordCount: 1,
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
      createableFieldCount: 15,
      estimatedSizeMB: 0,
      estimatedApiCalls: 2,
      batchStrategy: 'auto',
    },
  ],
  edges: [],
  totalRecords: 1,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 1,
};

/** The clone the history says can be taken up. */
const STOPPED_RUN: ForgeExecutionResult = {
  forgeId: 'forge-stopped',
  status: 'partial',
  cancelled: true,
  resumable: true,
  journalId: 'forge-run-1',
  sourceOrgId: 'org-source',
  targetOrgId: 'org-target',
  config: CONFIG,
  graph: GRAPH,
  duration: 4_000,
  timestamp: '2026-09-24T08:00:00.000Z',
  idRemapCount: 0,
  idRemapTable: {},
};

/** The same, written whole. */
const WRITTEN_RUN: ForgeExecutionResult = {
  ...STOPPED_RUN,
  forgeId: 'forge-written',
  status: 'success',
  cancelled: undefined,
  resumable: undefined,
  idRemapCount: 1,
  idRemapTable: { '001000000000001AAA': '001000000000001BBB' },
  idRemapCreated: [{ objectApiName: 'Account', sourceIds: ['001000000000001AAA'] }],
  createdCount: 1,
  readByObject: [{ objectApiName: 'Account', read: 1 }],
  failedReads: [],
};

/** The id of the last message of `type` the page posted. */
function lastSent(type: string): string {
  const sent = stableApi.postMessage.mock.calls
    .map((call) => (call[0] as { payload: { type: string; id: string } }).payload)
    .filter((message) => message.type === type);
  expect(sent.length).toBeGreaterThan(0);
  return sent[sent.length - 1].id;
}

/** The extension answering the last `request` with `type`. */
function answer(request: string, type: string, payload: Record<string, unknown>): void {
  answerTo(lastSent(request), type, payload);
}

/** The extension answering the request `correlationId` with `type`. */
function answerTo(correlationId: string, type: string, payload: Record<string, unknown>): void {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { id: `host-${type}`, type, timestamp: Date.now(), correlationId, payload },
      }),
    );
  });
}

/** The question of the run on screen, answered Cancel. */
const DECLINED = {
  message: 'Forge execution was cancelled before it wrote the records it had read.',
  code: 'WRITE_DECLINED',
  retryable: true,
  gate: { code: 'WRITE_DECLINED' },
};

/** What the notice says of it. */
const declined = (): string => i18n.t('forgeRun.gate.writeDeclined');

describe('ForgePage — a clone taken up again after its question was answered Cancel', () => {
  beforeEach(() => {
    stableApi.postMessage.mockClear();
    useForgeStore.getState().reset();
  });

  /** Take the stopped clone up from the recent clones of the first screen. */
  async function resumeFromTheHistory(): Promise<void> {
    act(() => useForgeStore.getState().setPhase('input'));
    await screen.findByTestId('forge-input');
    answer('forge:history:list', 'forge:history:list:response', { history: [STOPPED_RUN] });
    fireEvent.click(await screen.findByTestId('forge-history-resume-forge-stopped'));
  }

  it('says nothing of the refusal once it wrote, in its results as in the Review of the next clone', async () => {
    render(<ForgePage />);
    await resumeFromTheHistory();
    answer('forge:resume-run', 'forge:execute:error', DECLINED);
    // Said where it is true: over the results of the run, which it goes back to.
    expect(screen.getByTestId('forge-results')).toBeTruthy();
    expect((await screen.findByTestId('forge-run-gate-notice')).textContent).toContain(declined());

    await resumeFromTheHistory();
    answer('forge:resume-run', 'forge:execute:response', {
      result: WRITTEN_RUN,
      operationId: 'forge-execute-2',
    });

    const results = await screen.findByTestId('forge-results');
    expect(screen.queryByTestId('forge-run-gate-notice')).toBeNull();
    expect(results.textContent).not.toContain(declined());

    // The next clone, of another record.
    act(() => {
      const store = useForgeStore.getState();
      store.forgeAgain();
      store.setConfig({ ...CONFIG, recordId: '001000000000002AAA' });
      store.setGraph(GRAPH);
      store.setPhase('review');
    });
    await screen.findByTestId('forge-review');
    expect(screen.queryByTestId('forge-run-gate-notice')).toBeNull();
  });

  it('says it still over the Review a clone refused was sent from, a choice of it changed', async () => {
    render(<ForgePage />);
    act(() => {
      const store = useForgeStore.getState();
      store.setConfig(CONFIG);
      store.setGraph(GRAPH);
      store.setExecutionRequestId('sent-from-review');
      store.setPhase('execution');
    });
    answerTo('sent-from-review', 'forge:execute:error', DECLINED);
    await screen.findByTestId('forge-review');

    act(() => useForgeStore.getState().setCheckpointFirst(true));

    expect(screen.getByTestId('forge-run-gate-notice').textContent).toContain(declined());
  });
});

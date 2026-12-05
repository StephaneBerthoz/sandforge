import { describe, it, expect, vi } from 'vitest';
import React, { Profiler, Suspense } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OrgSafetyTier } from '@sandforge/shared';
import type { PipelineDefinition, SalesforceOrg } from '@sandforge/shared';

/*
 * What the Automation page shows before the rules of pipeline steps are here
 * (stepRulesLoader.ts): they load on their own, with zod and the schemas
 * behind them, so that a page that needs none of them paints without them.
 * Each test opens the page in a panel of its own, its rules held until the
 * test lets them arrive.
 */

/** A promise, and the hand that settles it. */
interface Arrival {
  promise: Promise<void>;
  release: () => void;
}

/** When the rules of the panel under test arrive, and how often they were asked for. */
const mockRules: { arrival: Arrival; asked: number } = {
  arrival: { promise: Promise.resolve(), release: () => undefined },
  asked: 0,
};

/** What the panel kept of the page: the pipeline it reopens on. */
let mockKept: Record<string, unknown> | undefined;
vi.mock('../../hooks/useVSCodeApi', () => {
  const api = {
    postMessage: () => undefined,
    getState: () => mockKept,
    setState: (state: Record<string, unknown>) => {
      mockKept = state;
    },
  };
  return { useVSCodeApi: () => api, getVscodeApi: () => api };
});

/** What each query answers, by request type. */
let mockQueryData: Record<string, unknown> = {};
vi.mock('../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: (type: string) => ({
    data: mockQueryData[type] ?? null,
    loading: false,
    error: null,
    refetch: () => undefined,
  }),
}));

vi.mock('../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: () => ({
    mutate: () => undefined,
    data: null,
    loading: false,
    error: null,
    reset: () => undefined,
  }),
}));

/** Where the last navigation asked the page to land. */
let mockIntent: Record<string, unknown> | null = null;
vi.mock('../../stores/useAppStore', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      navigate: () => undefined,
      currentRoute: 'automation',
      navigationIntent: mockIntent,
      clearNavigationIntent: () => undefined,
    }),
}));

const ORG: SalesforceOrg = {
  id: 'org-1',
  alias: 'dev1',
  username: 'user@dev1.com',
  instanceUrl: 'https://dev1.salesforce.com',
  orgId: '00D000000000001',
  orgType: 'Sandbox',
  authMethod: 'oauth_web',
  safetyTier: OrgSafetyTier.LOW,
  appearance: { color: '#0070d2', icon: 'cloud', position: 0 },
  metadata: { apiVersion: '59.0', edition: 'Developer Edition' },
  status: 'connected',
  lastConnected: '2024-01-01T00:00:00Z',
  tags: [],
};

/** A pipeline whose Approval step waits for no time it may: it cannot run. */
const WAITS_FOR_NOTHING: PipelineDefinition = {
  id: 'pipeline-1',
  name: 'Nightly',
  description: '',
  version: 1,
  steps: [
    {
      id: 'step-approval',
      name: 'Ask first',
      type: 'approval',
      config: { timeoutMinutes: 0 },
      continueOnError: false,
    },
  ],
  triggers: [],
  variables: [],
  tags: [],
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
};

/** The English of the reason that Approval step cannot run. */
const WAITS_FOR_NOTHING_REASON =
  'Set how many minutes this Approval waits, from 1 to 1,440 (a day), or leave it empty to wait an hour.';

/**
 * The page in a panel opened anew, with `kept` and `answers` as the panel
 * and the extension hold them, and the rules held until `arrival` is released.
 */
async function openPage(
  kept: Record<string, unknown> | undefined,
  answers: Record<string, unknown>,
): Promise<{
  AutomationPage: React.FC;
  loader: typeof import('./stepRulesLoader');
  arrival: Arrival;
}> {
  vi.resetModules();
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  mockRules.arrival = { promise, release };
  mockRules.asked = 0;
  // Registered anew for each panel: a module mocked once is kept by Vitest
  // across vi.resetModules, and would come at once.
  vi.doMock('./stepRules', async () => {
    mockRules.asked += 1;
    await mockRules.arrival.promise;
    return vi.importActual<typeof import('./stepRules')>('./stepRules');
  });
  mockKept = kept;
  mockQueryData = answers;
  mockIntent = null;
  await import('../../i18n');
  const { useOrgStore } = await import('../../stores/useOrgStore');
  useOrgStore.setState({ orgs: [ORG], selectedOrgId: null });
  const { AutomationPage } = await import('./AutomationPage');
  const loader = await import('./stepRulesLoader');
  return { AutomationPage, loader, arrival: mockRules.arrival };
}

/**
 * Renders `ui` in an awaited act: a render that waits for the rules goes on
 * once they arrive only from an act that was awaited.
 */
async function show(ui: React.ReactElement): Promise<void> {
  await act(async () => {
    render(ui);
  });
}

/** What the document showed at each commit of the page, read as it commits. */
function commits(read: () => string): { seen: string[]; onRender: () => void } {
  const seen: string[] = [];
  return { seen, onRender: () => seen.push(read()) };
}

/** Whether the page is in the document and not taken away to wait. */
function pageShown(): boolean {
  const page = screen.queryByTestId('automation-page');
  return page !== null && page.style.display !== 'none';
}

describe('AutomationPage before the rules of pipeline steps are here', () => {
  it('paints with no pipeline open without them, and fetches them once it has', async () => {
    const { AutomationPage, loader, arrival } = await openPage(undefined, {});
    await show(
      <Suspense fallback={<p data-testid="page-waiting" />}>
        <AutomationPage />
      </Suspense>,
    );

    expect(pageShown()).toBe(true);
    expect(screen.getByTestId('step-palette')).toBeDefined();
    expect(loader.loadedStepRules()).toBeUndefined();
    await waitFor(() => expect(mockRules.asked).toBe(1));
    expect(pageShown()).toBe(true);

    await act(async () => {
      arrival.release();
      await loader.loadStepRules();
    });
    expect(loader.loadedStepRules()).toBeDefined();
    expect(pageShown()).toBe(true);
  });

  it('reopens on a pipeline that cannot run only with its verdict, never without', async () => {
    const { AutomationPage, loader, arrival } = await openPage(
      { automationPipeline: WAITS_FOR_NOTHING },
      {},
    );
    const watch = commits(() =>
      pageShown()
        ? (screen.queryByTestId('pipeline-blocked')?.textContent ?? 'no verdict')
        : 'waiting',
    );
    await show(
      <Profiler id="automation" onRender={watch.onRender}>
        <Suspense fallback={<p data-testid="page-waiting" />}>
          <AutomationPage />
        </Suspense>
      </Profiler>,
    );
    expect(screen.getByTestId('page-waiting')).toBeDefined();
    expect(pageShown()).toBe(false);

    await act(async () => {
      arrival.release();
      await loader.loadStepRules();
    });
    await waitFor(() => expect(pageShown()).toBe(true));
    expect(screen.getByTestId('pipeline-blocked-step-approval').textContent).toContain(
      WAITS_FOR_NOTHING_REASON,
    );
    expect(watch.seen.length).toBeGreaterThan(0);
    expect(watch.seen.filter((state) => state !== 'waiting')).not.toContain('no verdict');
  });

  it('holds the saved list with its skeleton until each pipeline that cannot run can be marked', async () => {
    const { AutomationPage, loader, arrival } = await openPage(undefined, {
      'pipeline:list': { pipelines: [WAITS_FOR_NOTHING] },
    });
    const watch = commits(() => {
      if (!screen.queryByTestId('saved-pipeline-pipeline-1')) {
        return screen.queryByTestId('automation-loading') ? 'skeleton' : 'nothing';
      }
      return screen.queryByTestId('saved-pipeline-blocked-pipeline-1') ? 'marked' : 'unmarked';
    });
    await show(
      <Profiler id="automation" onRender={watch.onRender}>
        <Suspense fallback={<p data-testid="page-waiting" />}>
          <AutomationPage />
        </Suspense>
      </Profiler>,
    );
    expect(pageShown()).toBe(true);
    expect(screen.getByTestId('automation-loading')).toBeDefined();
    expect(screen.queryByTestId('saved-pipelines')).toBeNull();

    await act(async () => {
      arrival.release();
      await loader.loadStepRules();
    });
    expect(screen.getByTestId('saved-pipeline-blocked-pipeline-1').textContent).toBe('Cannot run');
    expect(screen.queryByTestId('automation-loading')).toBeNull();
    expect(watch.seen).not.toContain('unmarked');
    expect(watch.seen.at(-1)).toBe('marked');
  });

  it('holds the Marketplace cards until a template that cannot run can be marked', async () => {
    const { AutomationPage, loader, arrival } = await openPage(undefined, {
      'marketplace:list': {
        success: true,
        templates: [
          {
            id: 'tpl-take',
            name: 'Take before a refresh',
            description: 'A checkpoint of the objects picked',
            category: 'Safety',
            author: 'SandForge',
            steps: [{ name: 'Take', type: 'checkpoint', config: { mode: 'picked' } }],
          },
        ],
      },
    });
    mockIntent = { route: 'automation', automationTemplateId: 'tpl-take' };
    const watch = commits(() => {
      if (!screen.queryByTestId('marketplace-template-tpl-take')) {
        return screen.queryByTestId('marketplace-loading') ? 'skeleton' : 'nothing';
      }
      return screen.queryByTestId('marketplace-template-blocked-tpl-take') ? 'marked' : 'unmarked';
    });
    await show(
      <Profiler id="automation" onRender={watch.onRender}>
        <Suspense fallback={<p data-testid="page-waiting" />}>
          <AutomationPage />
        </Suspense>
      </Profiler>,
    );
    expect(pageShown()).toBe(true);
    expect(screen.getByTestId('marketplace-loading')).toBeDefined();

    await act(async () => {
      arrival.release();
      await loader.loadStepRules();
    });
    expect(screen.getByTestId('marketplace-template-blocked-tpl-take').textContent).toContain(
      'List the API names of the objects to take, or take everything people work in.',
    );
    expect(watch.seen).not.toContain('unmarked');
    expect(watch.seen.at(-1)).toBe('marked');
  });

  it('keeps the page in view when a step whose verdict reads them is picked first, and adds it once they are here', async () => {
    const { AutomationPage, loader, arrival } = await openPage(undefined, {});
    const watch = commits(() => (pageShown() ? 'page' : 'taken away'));
    await show(
      <Profiler id="automation" onRender={watch.onRender}>
        <Suspense fallback={<p data-testid="page-waiting" />}>
          <AutomationPage />
        </Suspense>
      </Profiler>,
    );
    await act(async () => {
      fireEvent.click(screen.getByTestId('palette-approval'));
    });
    expect(pageShown()).toBe(true);
    expect(screen.queryByTestId('page-waiting')).toBeNull();

    expect(screen.getByTestId('pipeline-canvas').getAttribute('data-empty')).toBe('no-pipeline');

    await act(async () => {
      arrival.release();
      await loader.loadStepRules();
    });
    await waitFor(() =>
      expect(screen.getByTestId('pipeline-canvas').querySelectorAll('li')).toHaveLength(1),
    );
    expect(pageShown()).toBe(true);
    expect(watch.seen).not.toContain('taken away');
  });
});

/** A pipeline whose one step, a Delay, reads none of the rules. */
const WAITS_A_LITTLE: PipelineDefinition = {
  ...WAITS_FOR_NOTHING,
  id: 'pipeline-2',
  name: 'Wait a little',
  steps: [
    {
      id: 'step-delay',
      name: 'Delay',
      type: 'delay',
      config: { seconds: 5 },
      continueOnError: false,
    },
  ],
};

/** The pipeline the panel keeps, as it would reopen on it. */
function keptPipeline(): PipelineDefinition | undefined {
  return mockKept?.automationPipeline as PipelineDefinition | undefined;
}

/** The names of the steps on the canvas, in its order. */
function canvasSteps(): string[] {
  return [...screen.getByTestId('pipeline-canvas').querySelectorAll('li')].map(
    (step) => step.querySelector('.font-medium')?.textContent ?? '',
  );
}

describe('AutomationPage edits made while a step waits for the rules of pipeline steps', () => {
  it('keeps each step picked before they are here, in the order picked and under a name of its own', async () => {
    const { AutomationPage, loader, arrival } = await openPage(undefined, {});
    await show(
      <Suspense fallback={<p data-testid="page-waiting" />}>
        <AutomationPage />
      </Suspense>,
    );
    for (const type of ['approval', 'approval', 'delay']) {
      await act(async () => {
        fireEvent.click(screen.getByTestId(`palette-${type}`));
      });
    }

    await act(async () => {
      arrival.release();
      await loader.loadStepRules();
    });
    await waitFor(() => expect(canvasSteps()).toHaveLength(3));
    expect(keptPipeline()?.steps.map((step) => [step.type, step.name])).toEqual([
      ['approval', 'Approval'],
      ['approval', 'Approval 2'],
      ['delay', 'Delay'],
    ]);
    expect(canvasSteps()).toEqual(['Approval', 'Approval 2', 'Delay']);
    expect(pageShown()).toBe(true);
  });

  it('keeps a pipeline renamed while a step picked for it waits, and the step with it', async () => {
    const { AutomationPage, loader, arrival } = await openPage(
      { automationPipeline: WAITS_A_LITTLE },
      {},
    );
    await show(
      <Suspense fallback={<p data-testid="page-waiting" />}>
        <AutomationPage />
      </Suspense>,
    );
    expect(pageShown()).toBe(true);
    await act(async () => {
      fireEvent.click(screen.getByTestId('palette-approval'));
    });
    await act(async () => {
      fireEvent.change(screen.getByTestId('pipeline-name-input'), {
        target: { value: 'Renamed' },
      });
    });

    await act(async () => {
      arrival.release();
      await loader.loadStepRules();
    });
    await waitFor(() => expect(canvasSteps()).toHaveLength(2));
    expect(keptPipeline()?.name).toBe('Renamed');
    expect(keptPipeline()?.steps.map((step) => step.type)).toEqual(['delay', 'approval']);
    expect((screen.getByTestId('pipeline-name-input') as HTMLInputElement).value).toBe('Renamed');
    expect(canvasSteps()).toEqual(['Delay', 'Approval']);
  });

  it('leaves a pipeline opened while a step picked for another waits as it was saved', async () => {
    const waitsAgain: PipelineDefinition = { ...WAITS_A_LITTLE, id: 'pipeline-3', name: 'Again' };
    const { AutomationPage, loader, arrival } = await openPage(
      { automationPipeline: WAITS_A_LITTLE },
      { 'pipeline:list': { pipelines: [WAITS_A_LITTLE, waitsAgain] } },
    );
    await show(
      <Suspense fallback={<p data-testid="page-waiting" />}>
        <AutomationPage />
      </Suspense>,
    );
    await act(async () => {
      fireEvent.click(screen.getByTestId('open-pipeline-btn'));
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('palette-approval'));
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('saved-pipeline-pipeline-3'));
    });
    expect(keptPipeline()?.id).toBe('pipeline-3');

    await act(async () => {
      arrival.release();
      await loader.loadStepRules();
    });
    expect(keptPipeline()?.id).toBe('pipeline-3');
    expect(keptPipeline()?.steps.map((step) => step.type)).toEqual(['delay']);
    expect(canvasSteps()).toEqual(['Delay']);
    expect(screen.queryByTestId('pipeline-unsaved')).toBeNull();
  });
});

import { beforeAll, describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, act, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import i18n from '../../i18n';
import en from '../../i18n/locales/en.json';
import fr from '../../i18n/locales/fr.json';
import de from '../../i18n/locales/de.json';
import es from '../../i18n/locales/es.json';
import ptBR from '../../i18n/locales/pt-BR.json';
import ja from '../../i18n/locales/ja.json';
import { atTheClock } from '../../test/atTheClock';
import { FrozenPage } from './FrozenPage';
import { useFrozenStore } from '../../stores/useFrozenStore';
import type { FrozenStatusInfo } from '@sandforge/shared';
import { loadHintWords } from '../../hooks/useHintWords';

/* ---- Mocks ---- */

let mockOrgState: Record<string, unknown> = {
  orgs: [{ id: 'org-1', alias: 'Dev', status: 'connected', orgType: 'Sandbox', tags: [] }],
  selectedOrgId: 'org-1',
};

vi.mock('../../stores/useOrgStore', () => ({
  useOrgStore: (selector: (state: Record<string, unknown>) => unknown) => selector(mockOrgState),
}));

const mockNavigate = vi.fn();
const mockClearIntent = vi.fn();
/** Where the navigation that opened the page asked it to land, if anywhere. */
let mockIntent: Record<string, unknown> | null = null;
vi.mock('../../stores/useAppStore', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      navigate: mockNavigate,
      currentRoute: 'frozen',
      navigationIntent: mockIntent,
      clearNavigationIntent: mockClearIntent,
    }),
}));

/** Per-request-type mutation spy: records (requestType, payload) calls. */
const mockMutate = vi.fn();
/** The request types whose mutation is in flight, each under the id `req-<type>`. */
const mockLoading = new Set<string>();
/** What a request answered, by its type; none answered unless a test says so. */
const mockData: Record<string, unknown> = {};
vi.mock('../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: (requestType: string) => ({
    mutate: (payload?: Record<string, unknown>) => mockMutate(requestType, payload),
    data: mockData[requestType] ?? null,
    loading: mockLoading.has(requestType),
    error: null,
    reset: vi.fn(),
    requestId: mockLoading.has(requestType) ? `req-${requestType}` : null,
  }),
}));

/** What a query failed with, by its request type; none fails unless a test says so. */
const mockQueryErrors: Record<string, string> = {};
vi.mock('../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: (requestType: string) => ({
    data: null,
    loading: false,
    error: mockQueryErrors[requestType] ?? null,
    refetch: vi.fn(),
  }),
}));

/* ---- Fixtures ---- */

function statusFixture(overrides?: Partial<FrozenStatusInfo>): FrozenStatusInfo {
  return {
    configured: true,
    sasDir: '/tmp/sas',
    datasetDir: '/tmp/sas/dataset',
    salt: { present: true, fingerprint: 'abc123def456' },
    mockDetectionConfigured: true,
    selection: null,
    manifest: {
      version: '0.1.0',
      status: 'frozen',
      frozenAt: '2026-08-01T10:00:00Z',
      source: { orgId: 'org-1', decisionDate: '2026-08-01T09:00:00Z' },
      saltFingerprint: 'abc123def456',
      rulesVersion: '1.0.0',
      volumetry: { budgetMax: 2500, measured: { Case: 42 }, measuredAt: '2026-08-01T10:00:00Z' },
      controls: {
        nonReidentification: { passed: true, checks: [], author: 'test', checkedAt: '2026-08-01' },
        dryRunLoad: null,
        author: 'test',
        date: '2026-08-01',
      },
    },
    lastLoad: null,
    lastLoads: [],
    lastVerifies: [],
    ...overrides,
  };
}

/** Reset the real zustand store between tests. */
function resetStore(): void {
  useFrozenStore.setState({
    tab: 'extract',
    targetOrgId: '',
    sourceOrgId: '',
    config: null,
    status: null,
    selection: null,
    controlReport: null,
    extractSummary: null,
    progress: [],
    loadReport: null,
    verdict: null,
    lastError: null,
  });
}

/* ---- Tests ---- */

/**
 * Wait for the Load tab, a chunk of its own the page fetches the first time
 * the tab is shown, whichever test shows it first.
 */
async function loadTabShown(): Promise<void> {
  // The first fetch transforms the tab's whole module graph: past a second on a busy machine.
  await screen.findByTestId('frozen-load-tab', {}, { timeout: 15_000 });
}

/** A table cell's text, the error catalogue's hint under it set aside. */
function textBesideHint(cell: Element): string | null {
  const copy = cell.cloneNode(true) as Element;
  copy.querySelector('[data-testid="error-hint"]')?.remove();
  return copy.textContent;
}

// The words of a hint, fetched by the first one shown, are in.
beforeAll(async () => {
  await loadHintWords();
});

describe('FrozenPage', () => {
  beforeEach(() => {
    mockOrgState = {
      orgs: [{ id: 'org-1', alias: 'Dev', status: 'connected', orgType: 'Sandbox', tags: [] }],
      selectedOrgId: 'org-1',
    };
    mockNavigate.mockClear();
    mockClearIntent.mockClear();
    mockIntent = null;
    mockMutate.mockClear();
    mockLoading.clear();
    for (const key of Object.keys(mockData)) delete mockData[key];
    for (const key of Object.keys(mockQueryErrors)) delete mockQueryErrors[key];
    resetStore();
  });

  describe('with no org to work with', () => {
    // With orgs registered but none selected, it said "No org connected" and
    // "Select an Org", which opened Organizations, where nothing was missing.
    it('opens on the module’s name and phrase when no org is connected, and offers to connect one', () => {
      mockOrgState = { orgs: [], selectedOrgId: null };
      render(<FrozenPage />);
      const empty = screen.getByTestId('empty-state');
      expect(within(empty).getByRole('heading', { level: 3 }).textContent).toBe('Frozen Dataset');
      expect(empty.textContent).toContain(
        'Extract a set of records once, and load it into an org again after each refresh',
      );
      const action = screen.getByTestId('empty-action-button');
      expect(action.textContent).toBe('Connect an org');
      fireEvent.click(action);
      expect(mockNavigate).toHaveBeenCalledWith('orgs');
    });

    it('opens the page when orgs are connected but none is selected, the source left to pick', () => {
      mockOrgState = {
        orgs: [{ id: 'org-1', alias: 'Dev', status: 'connected', orgType: 'Sandbox', tags: [] }],
        selectedOrgId: null,
      };
      useFrozenStore.setState({ status: statusFixture({ manifest: null }) });
      render(<FrozenPage />);
      expect(screen.queryByTestId('empty-state')).toBeNull();
      expect(screen.getByTestId('frozen-source-pick').textContent).toBe(
        'Pick the org to extract from.',
      );
      expect(screen.getByTestId('frozen-select-run').getAttribute('aria-disabled')).toBe('true');
    });
  });

  describe('where the page opens', () => {
    beforeEach(() => {
      useFrozenStore.setState({ tab: null });
    });

    // After a refresh, the dataset waiting to be loaded was one tab away, and
    // the page opened on Extract every time.
    // The first test of this file to open Load, before its chunk is fetched:
    // nothing at all stood under the bar while it was.
    it('opens on Load once the status says a dataset is frozen on this machine, a skeleton standing while its chunk is fetched', async () => {
      render(<FrozenPage />);
      act(() => useFrozenStore.setState({ status: statusFixture() }));
      const fetching = screen.getByTestId('frozen-tab-loading');
      expect(fetching.getAttribute('aria-busy')).toBe('true');
      expect(within(fetching).getByRole('status').textContent).toBe(en.common.loading);
      await loadTabShown();
      expect(screen.queryByTestId('frozen-tab-loading')).toBeNull();
      expect(screen.getByTestId('page-tab-load').getAttribute('aria-selected')).toBe('true');
      expect(screen.queryByTestId('frozen-extract-tab')).toBeNull();
    });

    it('opens on Extract once the status says no dataset is frozen yet', () => {
      render(<FrozenPage />);
      act(() => useFrozenStore.setState({ status: statusFixture({ manifest: null }) }));
      expect(screen.getByTestId('frozen-extract-tab')).toBeDefined();
      expect(screen.getByTestId('page-tab-extract').getAttribute('aria-selected')).toBe('true');
    });

    it('shows neither tab before the status is read, and Extract when it cannot be', () => {
      const { rerender } = render(<FrozenPage />);
      expect(screen.queryByTestId('frozen-extract-tab')).toBeNull();
      expect(screen.queryByTestId('frozen-load-tab')).toBeNull();
      for (const id of ['page-tab-extract', 'page-tab-load']) {
        expect(screen.getByTestId(id).getAttribute('aria-selected')).toBe('false');
      }

      mockQueryErrors['frozen:status'] = 'Request timed out';
      rerender(<FrozenPage />);
      expect(screen.getByTestId('frozen-extract-tab')).toBeDefined();
    });

    it('keeps the tab picked before the status is read', () => {
      render(<FrozenPage />);
      fireEvent.click(screen.getByTestId('page-tab-extract'));
      act(() => useFrozenStore.setState({ status: statusFixture() }));
      expect(screen.getByTestId('frozen-extract-tab')).toBeDefined();
    });

    it('stays on Extract once landed there, when the extraction freezes a dataset', () => {
      render(<FrozenPage />);
      act(() => useFrozenStore.setState({ status: statusFixture({ manifest: null }) }));
      act(() => useFrozenStore.setState({ status: statusFixture() }));
      expect(screen.getByTestId('frozen-extract-tab')).toBeDefined();
    });

    // Back into service's step 5 asks for the Load tab, the refreshed sandbox picked.
    it('opens on the tab the navigation asked for, its target picked, before the status is read', async () => {
      mockOrgState = {
        orgs: [
          { id: 'org-1', alias: 'Dev', status: 'connected', orgType: 'Sandbox', tags: [] },
          { id: 'org-uat', alias: 'UAT', status: 'connected', orgType: 'Sandbox', tags: [] },
        ],
        selectedOrgId: 'org-1',
      };
      useFrozenStore.setState({ tab: 'extract', targetOrgId: 'org-1' });
      mockIntent = { route: 'frozen', frozenTab: 'load', frozenTargetOrgId: 'org-uat' };
      render(<FrozenPage />);

      await loadTabShown();
      expect(useFrozenStore.getState().tab).toBe('load');
      expect(useFrozenStore.getState().targetOrgId).toBe('org-uat');
      expect(screen.getByTestId('frozen-load-target').textContent).toContain('UAT');
      expect(mockClearIntent).toHaveBeenCalled();

      // Read once: the status that says no dataset does not move it.
      act(() => useFrozenStore.setState({ status: statusFixture({ manifest: null }) }));
      expect(screen.getByTestId('frozen-load-tab')).toBeDefined();
    });

    it('takes no target the navigation names that this machine does not hold', () => {
      mockIntent = { route: 'frozen', frozenTab: 'extract', frozenTargetOrgId: 'org-gone' };
      render(<FrozenPage />);
      expect(screen.getByTestId('frozen-extract-tab')).toBeDefined();
      expect(useFrozenStore.getState().targetOrgId).toBe('');
    });

    it('reads nothing of a navigation to another page', () => {
      mockIntent = { route: 'dataops', frozenTab: 'load' };
      render(<FrozenPage />);
      expect(useFrozenStore.getState().tab).toBeNull();
      expect(mockClearIntent).not.toHaveBeenCalled();
    });
  });

  /*
   * With nothing frozen and nothing selected, the page opened on four cards:
   * three dashes and "Salt fingerprint — None yet", the salt said before
   * anything of what to do. Until the status was read, no tab was selected
   * and nothing was drawn under the bar.
   */
  describe('the first screen', () => {
    beforeEach(() => {
      useFrozenStore.setState({ tab: null });
    });

    it('says what to do in place of the strip, and opens on Extract, with no dataset and no selection', () => {
      render(<FrozenPage />);
      act(() => useFrozenStore.setState({ status: statusFixture({ manifest: null }) }));

      expect(screen.queryByTestId('frozen-status-strip')).toBeNull();
      expect(screen.getByTestId('frozen-first-screen').textContent).toBe(
        en.frozen.firstScreen.nothingFrozen,
      );
      expect(screen.getByTestId('frozen-extract-tab')).toBeDefined();
      expect(screen.getByTestId('page-tab-extract').getAttribute('aria-selected')).toBe('true');
    });

    it('names the Extract tab as its bar does, in every language', () => {
      for (const [locale, bundle] of Object.entries({ en, fr, de, es, 'pt-BR': ptBR, ja })) {
        const sentence = bundle.frozen.firstScreen.nothingFrozen;
        expect({ locale, tab: sentence.includes(bundle.frozen.tabs.extract) }).toEqual({
          locale,
          tab: true,
        });
      }
    });

    it('shows the strip from the first selection, the sentence gone', () => {
      render(<FrozenPage />);
      act(() =>
        useFrozenStore.setState({
          status: statusFixture({
            manifest: null,
            selection: { rootCount: 3, total: 120, budgetMax: 2500, selectedAt: '2026-08-01' },
          }),
        }),
      );

      expect(screen.queryByTestId('frozen-first-screen')).toBeNull();
      const selection = within(screen.getByTestId('frozen-status-strip'))
        .getAllByTestId('kpi-card')
        .find((card) => card.textContent?.includes('Root records selected'));
      expect(selection && within(selection).getByTestId('kpi-value').textContent).toBe('3');
      // "1" over "18 / 500": two figures, neither with its unit.
      expect(selection?.textContent).toContain('120 records in all, of the 2,500 allowed');
    });

    // A verification kept for an org outlives the dataset folder: its verdict
    // stays in sight, a failed one above all.
    it('keeps the strip while a verification is recorded, with no dataset left', () => {
      render(<FrozenPage />);
      act(() =>
        useFrozenStore.setState({
          status: statusFixture({
            manifest: null,
            lastVerifies: [
              { orgId: 'org-1', status: 'failed', measuredAt: '2026-08-01T12:00:00Z' },
            ],
          }),
        }),
      );

      expect(screen.queryByTestId('frozen-first-screen')).toBeNull();
      expect(screen.getByTestId('frozen-status-strip').textContent).toContain('Failed');
    });

    // From a local disk the status is read in a few milliseconds: drawn at
    // once, the skeleton flashed before the tab, as the panel's own wait for
    // a page's chunk says.
    it('while the status is read: a skeleton under the bar once the read outlasts 300 ms, no strip, and a tab the keyboard reaches', () => {
      vi.useFakeTimers();
      try {
        render(<FrozenPage />);

        const loading = screen.getByTestId('frozen-tab-loading');
        expect(loading.getAttribute('aria-busy')).toBe('true');
        expect(within(loading).getByRole('status').textContent).toBe(en.frozen.firstScreen.reading);
        expect(within(loading).queryAllByTestId('skeleton')).toHaveLength(0);
        act(() => vi.advanceTimersByTime(299));
        expect(within(loading).queryAllByTestId('skeleton')).toHaveLength(0);
        act(() => vi.advanceTimersByTime(1));
        expect(within(loading).getAllByTestId('skeleton').length).toBeGreaterThan(0);
        expect(screen.queryByTestId('frozen-status-strip')).toBeNull();
        expect(screen.queryByTestId('frozen-first-screen')).toBeNull();
        const stops = screen
          .getAllByRole('tab')
          .filter((tab) => tab.getAttribute('tabindex') === '0');
        expect(stops.map((tab) => tab.id)).toEqual(['page-tab-btn-extract']);

        act(() => useFrozenStore.setState({ status: statusFixture({ manifest: null }) }));
        expect(screen.queryByTestId('frozen-tab-loading')).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    // A status that cannot be read says nothing of what is frozen, which the
    // sentence would claim. The page lands on Extract with the strip it showed.
    it('keeps the strip, and no skeleton, when the status cannot be read', () => {
      mockQueryErrors['frozen:status'] = 'Request timed out';
      render(<FrozenPage />);

      expect(screen.queryByTestId('frozen-tab-loading')).toBeNull();
      expect(screen.queryByTestId('frozen-first-screen')).toBeNull();
      expect(screen.getByTestId('frozen-status-strip')).toBeDefined();
      expect(screen.getByTestId('frozen-extract-tab')).toBeDefined();
    });
  });

  it('renders the extract tab by default', () => {
    render(<FrozenPage />);
    expect(screen.getByTestId('frozen-page')).toBeDefined();
    expect(screen.getByTestId('frozen-extract-tab')).toBeDefined();
  });

  it('switches to the load tab', async () => {
    render(<FrozenPage />);
    fireEvent.click(screen.getByTestId('page-tab-load'));
    await loadTabShown();
    expect(screen.getByTestId('frozen-load-tab')).toBeDefined();
    expect(screen.queryByTestId('frozen-extract-tab')).toBeNull();
  });

  it('dispatches frozen:config:save with the edited config', () => {
    render(<FrozenPage />);
    fireEvent.change(screen.getByTestId('frozen-config-root-object'), {
      target: { value: 'Case' },
    });
    fireEvent.click(screen.getByTestId('frozen-config-save'));
    expect(mockMutate).toHaveBeenCalledWith(
      'frozen:config:save',
      expect.objectContaining({
        config: expect.objectContaining({ rootObject: 'Case', budgetMaxRecords: 2500 }),
      }),
    );
  });

  it('dispatches frozen:select with the selected org', () => {
    useFrozenStore.setState({ status: statusFixture() });
    render(<FrozenPage />);
    fireEvent.click(screen.getByTestId('frozen-select-run'));
    expect(mockMutate).toHaveBeenCalledWith('frozen:select', { sourceOrgId: 'org-1' });
  });

  it('dispatches frozen:extract once a selection exists', () => {
    useFrozenStore.setState({
      status: statusFixture(),
      selection: {
        combinations: [{ combinationKey: 'type=RC', axisValues: { type: 'RC' } }],
        uncovered: [],
        volumetry: { measured: { Case: 1 }, total: 1, budgetMax: 2500 },
        selectedAt: '2026-08-01T09:00:00Z',
        selectionPath: '/tmp/sas/selection.json',
      },
    });
    render(<FrozenPage />);
    fireEvent.click(screen.getByTestId('frozen-extract-run'));
    expect(mockMutate).toHaveBeenCalledWith('frozen:extract', { sourceOrgId: 'org-1' });
  });

  describe('the Extract tab, before it runs', () => {
    /** The text of what an element's `aria-describedby` names. */
    function describedBy(element: HTMLElement): string {
      return (element.getAttribute('aria-describedby') ?? '')
        .split(' ')
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' ')
        .trim();
    }

    /** A selection kept, which Run extraction waits for. */
    const SELECTION = {
      combinations: [{ combinationKey: 'type=RC', axisValues: { type: 'RC' } }],
      uncovered: [],
      volumetry: { measured: { Case: 1 }, total: 1, budgetMax: 2500 },
      selectedAt: '2026-08-01T09:00:00Z',
      selectionPath: '/tmp/sas/selection.json',
    };

    // Run selection was offered before anything was saved, and failed on
    // "frozen:config:save: coverage axes, …".
    it('offers no run before a configuration is saved, and says to save it', () => {
      render(<FrozenPage />);

      for (const id of ['frozen-select-run', 'frozen-extract-run']) {
        expect(screen.getByTestId(id).getAttribute('aria-disabled')).toBe('true');
      }
      expect(describedBy(screen.getByTestId('frozen-select-run'))).toBe(
        'Save the configuration first: the runs read the saved one.',
      );
      fireEvent.click(screen.getByTestId('frozen-select-run'));
      expect(mockMutate).not.toHaveBeenCalled();
    });

    // The runs read the saved configuration, and "Saved" stayed beside the
    // button after the form was edited again.
    it('says an edit since the save is not saved, hides "Saved", and offers no run until it is', () => {
      useFrozenStore.setState({ status: statusFixture(), selection: SELECTION });
      mockData['frozen:config:save'] = { success: true };
      const { rerender } = render(<FrozenPage />);
      expect(screen.getByTestId('frozen-config-saved').textContent).toBe('Configuration saved');
      expect(screen.getByTestId('frozen-select-run').getAttribute('aria-disabled')).toBeNull();

      fireEvent.change(screen.getByTestId('frozen-config-root-object'), {
        target: { value: 'Opportunity' },
      });

      expect(screen.queryByTestId('frozen-config-saved')).toBeNull();
      expect(screen.getByTestId('frozen-config-unsaved').textContent).toBe('Unsaved changes');
      for (const id of ['frozen-select-run', 'frozen-extract-run']) {
        expect(screen.getByTestId(id).getAttribute('aria-disabled')).toBe('true');
        expect(describedBy(screen.getByTestId(id))).toContain('Save the configuration first');
        fireEvent.click(screen.getByTestId(id));
      }
      expect(mockMutate).not.toHaveBeenCalled();

      // Saved again, the runs are offered and read what is shown.
      mockData['frozen:config:save'] = null;
      rerender(<FrozenPage />);
      mockData['frozen:config:save'] = { success: true };
      rerender(<FrozenPage />);
      expect(screen.queryByTestId('frozen-config-unsaved')).toBeNull();
      fireEvent.click(screen.getByTestId('frozen-select-run'));
      expect(mockMutate).toHaveBeenCalledWith('frozen:select', { sourceOrgId: 'org-1' });
    });

    it('counts an added or removed row, and the advanced JSON, as an edit', () => {
      useFrozenStore.setState({ status: statusFixture() });
      render(<FrozenPage />);
      fireEvent.click(screen.getByTestId('frozen-axis-add'));
      expect(screen.getByTestId('frozen-config-unsaved')).toBeTruthy();
    });

    it('names the org the runs read: picked on the root records card, said on the extraction card', () => {
      useFrozenStore.setState({ status: statusFixture() });
      render(<FrozenPage />);
      expect(screen.getByTestId('frozen-source-org').textContent).toContain('Dev');
      expect(screen.queryByTestId('frozen-selection-source')).toBeNull();
      expect(screen.getByTestId('frozen-extract-source').textContent).toBe('Source: Dev');
    });

    // The source was the side panel's org, with no picker here: selecting
    // another org there between the selection and the extraction read the
    // second from another org than the first.
    it('reads the selected org until another is picked here, both runs the one picked, the selected org left as it is', () => {
      mockOrgState = {
        orgs: [
          { id: 'org-1', alias: 'Dev', status: 'connected', orgType: 'Sandbox', tags: [] },
          { id: 'org-uat', alias: 'UAT', status: 'connected', orgType: 'Sandbox', tags: [] },
        ],
        selectedOrgId: 'org-1',
      };
      useFrozenStore.setState({ status: statusFixture(), selection: SELECTION });
      mockData['frozen:config:save'] = { success: true };
      render(<FrozenPage />);
      fireEvent.click(screen.getByTestId('frozen-select-run'));
      expect(mockMutate).toHaveBeenLastCalledWith('frozen:select', { sourceOrgId: 'org-1' });

      fireEvent.click(screen.getByTestId('frozen-source-org'));
      fireEvent.click(screen.getByTestId('frozen-source-org-option-org-uat'));
      expect(screen.getByTestId('frozen-extract-source').textContent).toBe('Source: UAT');
      fireEvent.click(screen.getByTestId('frozen-select-run'));
      expect(mockMutate).toHaveBeenLastCalledWith('frozen:select', { sourceOrgId: 'org-uat' });
      fireEvent.click(screen.getByTestId('frozen-extract-run'));
      expect(mockMutate).toHaveBeenLastCalledWith('frozen:extract', { sourceOrgId: 'org-uat' });
      expect(mockOrgState.selectedOrgId).toBe('org-1');
      expect(useFrozenStore.getState().sourceOrgId).toBe('org-uat');
    });

    it('opens on the selected org, named with its status, when its session has ended', () => {
      mockOrgState = {
        orgs: [
          { id: 'org-1', alias: 'Dev', status: 'connected', orgType: 'Sandbox', tags: [] },
          { id: 'org-uat', alias: 'UAT', status: 'expired', orgType: 'Sandbox', tags: [] },
        ],
        selectedOrgId: 'org-uat',
      };
      useFrozenStore.setState({ status: statusFixture() });
      render(<FrozenPage />);

      expect(screen.getByTestId('frozen-source-org').textContent).toBe('UATSession expired');
      expect(screen.getByTestId('frozen-extract-source').textContent).toBe('Source: UAT');
    });

    it('names the source picked once its session has ended, the org both runs still read', () => {
      mockOrgState = {
        orgs: [
          { id: 'org-1', alias: 'Dev', status: 'connected', orgType: 'Sandbox', tags: [] },
          { id: 'org-uat', alias: 'UAT', status: 'expired', orgType: 'Sandbox', tags: [] },
        ],
        selectedOrgId: 'org-1',
      };
      useFrozenStore.setState({ status: statusFixture(), sourceOrgId: 'org-uat' });
      render(<FrozenPage />);

      expect(screen.getByTestId('frozen-source-org').textContent).toContain('UAT');
      expect(screen.getByTestId('frozen-extract-source').textContent).toBe('Source: UAT');
    });

    it('offers no run with no source, and says to pick one', () => {
      mockOrgState = {
        orgs: [{ id: 'org-1', alias: 'Dev', status: 'connected', orgType: 'Sandbox', tags: [] }],
        selectedOrgId: null,
      };
      useFrozenStore.setState({ status: statusFixture(), selection: SELECTION });
      mockData['frozen:config:save'] = { success: true };
      render(<FrozenPage />);
      for (const id of ['frozen-select-run', 'frozen-extract-run']) {
        expect(screen.getByTestId(id).getAttribute('aria-disabled')).toBe('true');
        expect(describedBy(screen.getByTestId(id))).toContain('Pick the org to extract from.');
        fireEvent.click(screen.getByTestId(id));
      }
      expect(mockMutate).not.toHaveBeenCalled();
    });

    it('numbers the three cards in the order of the work, each by what it does', () => {
      render(<FrozenPage />);
      const headings = within(screen.getByTestId('frozen-extract-tab'))
        .getAllByRole('heading', { level: 2 })
        .map((heading) => heading.textContent);
      expect(headings).toEqual([
        '1. Dataset settings',
        '2. Choose root records',
        '3. Extract and pseudonymize',
      ]);
    });

    // Every key the form does not hold, unfolded under the form as a bare "{}".
    it('folds the advanced JSON away under its name, and opens it when its JSON does not parse', () => {
      render(<FrozenPage />);
      const advanced = screen.getByTestId('frozen-config-advanced-section') as HTMLDetailsElement;
      expect(advanced.tagName).toBe('DETAILS');
      expect(advanced.open).toBe(false);
      expect(advanced.querySelector('summary')?.textContent).toBe('Advanced configuration (JSON)');
      expect(advanced.contains(screen.getByTestId('frozen-config-advanced'))).toBe(true);

      fireEvent.change(screen.getByTestId('frozen-config-advanced'), {
        target: { value: '{ not json' },
      });
      fireEvent.click(screen.getByTestId('frozen-config-save'));
      expect(advanced.open).toBe(true);
      expect(mockMutate).not.toHaveBeenCalled();
    });

    // The extraction is refused without the file, which nothing made or named.
    it('offers no extraction while the rules file is missing, says where it goes, and offers to write it', () => {
      useFrozenStore.setState({
        status: statusFixture({ rules: { path: '/tmp/sas/rules.json', found: false } }),
        selection: SELECTION,
      });
      render(<FrozenPage />);

      const run = screen.getByTestId('frozen-extract-run');
      expect(run.getAttribute('aria-disabled')).toBe('true');
      expect(describedBy(run)).toBe(
        'No rules file at /tmp/sas/rules.json: Run extraction needs one.',
      );
      fireEvent.click(run);
      fireEvent.click(screen.getByTestId('frozen-rules-create'));
      expect(mockMutate.mock.calls).toEqual([['frozen:rules:create', undefined]]);
    });

    it('offers the extraction once the rules file is there', () => {
      useFrozenStore.setState({
        status: statusFixture({
          rules: { path: '/tmp/sas/rules.json', found: true, rulesVersion: '1.0.0', ruleCount: 0 },
        }),
        selection: SELECTION,
      });
      render(<FrozenPage />);
      expect(screen.getByTestId('frozen-rules-found').textContent).toBe(
        'Rules file: /tmp/sas/rules.json (rules 1.0.0, 0 rules)',
      );
      fireEvent.click(screen.getByTestId('frozen-extract-run'));
      expect(mockMutate).toHaveBeenCalledWith('frozen:extract', { sourceOrgId: 'org-1' });
    });

    // "1 records measured", "9 records frozen across 1 files".
    it('says a count of one in the singular, records and files each by its own count', () => {
      useFrozenStore.setState({ status: statusFixture(), selection: SELECTION });
      mockData['frozen:extract'] = {
        datasetDir: '/tmp/sas/dataset',
        files: ['Case.json'],
        recordCount: 9,
        manifest: statusFixture().manifest,
      };
      render(<FrozenPage />);
      expect(screen.getByTestId('frozen-selection-volumetry').textContent).toBe(
        '1 record measured (budget: 2,500)',
      );
      expect(screen.getByTestId('frozen-extract-summary').textContent).toBe(
        '9 records frozen across 1 file',
      );
      expect(screen.queryByTestId('frozen-extract-read-as')).toBeNull();
    });

    it('says under what it froze that the source was read as a user without View All Data', () => {
      useFrozenStore.setState({ status: statusFixture(), selection: SELECTION });
      mockData['frozen:extract'] = {
        datasetDir: '/tmp/sas/dataset',
        files: ['Case.json'],
        recordCount: 9,
        manifest: statusFixture().manifest,
        readAs: { viewAllData: false },
      };
      render(<FrozenPage />);
      expect(screen.getByTestId('frozen-extract-read-as').textContent).toBe(
        'The user SandForge reads Dev as has no View All Data: what that user cannot see is ' +
          'neither counted nor copied.',
      );
    });

    it('names each axis and edge-case input by the header over its column, and shows an example in it', () => {
      useFrozenStore.setState({ status: statusFixture() });
      render(<FrozenPage />);
      fireEvent.click(screen.getByTestId('frozen-axis-add'));
      fireEvent.click(screen.getByTestId('frozen-edge-add'));

      const query = screen.getByRole('textbox', { name: 'Values query (SOQL, alias axisValue)' });
      expect(query.getAttribute('placeholder')).toBe(
        'SELECT Priority axisValue FROM Case GROUP BY Priority',
      );
      fireEvent.change(query, {
        target: { value: 'SELECT Origin axisValue FROM Case GROUP BY Origin' },
      });
      // Typed, the input keeps its name: the placeholder was all it had.
      expect(screen.getByRole('textbox', { name: 'Values query (SOQL, alias axisValue)' })).toBe(
        query,
      );
      expect(
        screen
          .getByRole('textbox', { name: 'Records it covers (SOQL WHERE)' })
          .getAttribute('placeholder'),
      ).toBe("Status = 'Escalated'");
      expect(screen.getByTestId('frozen-axis-headers').textContent).toContain('Filter field');
    });

    it('says once under Root object what a unit of the dataset is', () => {
      render(<FrozenPage />);
      const root = screen.getByTestId('frozen-config-root-object');
      expect(screen.getByText('Root object')).toBeTruthy();
      expect(describedBy(root)).toBe(
        'Each unit of the dataset is one record of this object, with everything under it.',
      );
    });

    // "Business folder" read as nothing a Salesforce consultant knows, and
    // German made it "Vorgang", which its Salesforce users read as Case.
    it('names the unit a root record, in every language, and never a folder', () => {
      const FOLDER =
        /business folder|\bfolder\b|dossier|Vorgang\)|\(Vorgang|1 Vorgang|expediente|pasta|案件/i;
      const ROOT_RECORD: Record<string, RegExp> = {
        de: /Stammdatensatz/,
        ja: /ルートレコード/,
      };
      for (const [locale, bundle] of Object.entries({ en, fr, de, es, 'pt-BR': ptBR, ja })) {
        const said = [
          bundle.frozen.config.rootObject,
          bundle.frozen.config.rootObjectHint,
          bundle.frozen.load.pilot,
          bundle.frozen.load.pilotHint,
          bundle.howTo.frozen.step1,
        ];
        expect({ locale, folder: said.filter((text) => FOLDER.test(text)) }).toEqual({
          locale,
          folder: [],
        });
        if (ROOT_RECORD[locale]) expect(bundle.frozen.load.pilot).toMatch(ROOT_RECORD[locale]);
      }
    });
  });

  // Folded with the fingerprint, how a teammate's salt is taken was read
  // only by whoever opened the fold: it is needed before the first
  // extraction, which makes this editor's own.
  it('says beside the extraction, the salt fold closed, where its salt comes from and how a teammate gets it', () => {
    render(<FrozenPage />);
    const hint = screen.getByTestId('frozen-salt-hint');
    expect((screen.getByTestId('frozen-salt-details') as HTMLDetailsElement).open).toBe(false);
    expect(hint).toBeVisible();
    expect(hint.closest('details')).toBeNull();
    const text = hint.textContent ?? '';
    expect(text).toContain('made on the first extraction');
    expect(text).toContain('SandForge: Use a Frozen Dataset Salt');
    expect(text).toContain('SandForge: Copy Frozen Dataset Salt');
  });

  it('renders the retained combinations after a selection', () => {
    useFrozenStore.setState({
      selection: {
        combinations: [{ combinationKey: 'type=RC', axisValues: { type: 'RC' } }],
        uncovered: [{ combinationKey: 'type=EXT', reason: 'no healthy candidate' }],
        volumetry: { measured: { Case: 12 }, total: 12, budgetMax: 2500 },
        selectedAt: '2026-08-01T09:00:00Z',
        selectionPath: '/tmp/sas/selection.json',
      },
    });
    render(<FrozenPage />);
    expect(screen.getByTestId('frozen-selection-volumetry')).toBeDefined();
    // 'type=RC' appears both as combination key and as axis value summary
    expect(screen.getAllByText('type=RC').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByTestId('frozen-selection-uncovered')).toBeDefined();
  });

  it('says the step a running selection is at, from its own request only', async () => {
    mockLoading.add('frozen:select');
    render(<FrozenPage />);
    const push = (correlationId: string, payload: Record<string, unknown>) =>
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: { type: 'frozen:select:progress', correlationId, timestamp: 1, payload },
          }),
        );
      });

    push('req-another-panel', { phase: 'measure', roots: 9 });
    expect(screen.queryByTestId('frozen-select-progress')).toBeNull();

    push('req-frozen:select', {
      phase: 'combination',
      combinationKey: 'origin=Web',
      index: 2,
      of: 4,
    });
    expect(screen.getByTestId('frozen-select-progress').textContent).toBe(
      i18n.t('frozen.selection.progress.combination', { index: 2, of: 4, key: 'origin=Web' }),
    );
  });

  it('says where a stopped selection was, that what it decided is kept, and that its figures are added up', () => {
    useFrozenStore.setState({
      selection: {
        combinations: [{ combinationKey: 'origin=Chat', axisValues: { origin: 'Chat' } }],
        uncovered: [],
        volumetry: { measured: { Case: 1 }, total: 1, budgetMax: 2500, summed: true },
        selectedAt: '2026-08-01T09:00:00Z',
        selectionPath: '/tmp/sas/selection.json',
        stopped: {
          reason: 'timeout',
          during: 'combination',
          combinationKey: 'origin=Email',
          notProbed: ['origin=Phone'],
        },
      },
    });
    render(<FrozenPage />);

    const stopped = screen.getByTestId('frozen-selection-stopped');
    expect(stopped.textContent).toContain(i18n.t('frozen.selection.stopped.timeout'));
    expect(stopped.textContent).toContain(
      i18n.t('frozen.selection.stopped.probing', { key: 'origin=Email' }),
    );
    expect(stopped.textContent).toContain(
      i18n.t('frozen.selection.stopped.notProbed', { keys: 'origin=Phone' }),
    );
    expect(screen.getByTestId('frozen-selection-summed')).toBeDefined();
  });

  it('renders the 4-point control result with per-check badges', () => {
    useFrozenStore.setState({
      controlReport: {
        passed: false,
        author: 'test',
        checkedAt: '2026-08-01T10:00:00Z',
        checks: [
          { name: 'substitution', passed: true, violations: [] },
          {
            name: 'clear-empty',
            passed: false,
            violations: [
              {
                check: 'clear-empty',
                objectApiName: 'Case',
                referenceId: 'Case-000001',
                field: 'Description',
                detail: 'residual value under "clear" generator',
              },
            ],
          },
          { name: 'formats', passed: true, violations: [] },
          { name: 'no-residual-id', passed: true, violations: [] },
        ],
      },
    });
    render(<FrozenPage />);
    const result = screen.getByTestId('frozen-control-result');
    expect(result).toBeDefined();
    // 3 PASS + 1 FAIL badges across the check table (plus the global FAIL badge)
    expect(screen.getAllByText('FAIL').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('PASS').length).toBeGreaterThanOrEqual(3);
    expect(screen.getByText('Case-000001')).toBeDefined();
    // When it was checked, at the clock of who reads it.
    expect(within(result).getByText(atTheClock('2026-08-01T10:00:00Z', 'short'))).toBeDefined();
  });

  it('says what the control found, and why a combination has no root, in the language of the panel', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      useFrozenStore.setState({
        selection: {
          combinations: [{ combinationKey: 'type=RC', axisValues: { type: 'RC' } }],
          uncovered: [
            {
              combinationKey: 'type=EXT',
              reason:
                'no healthy candidate among the 5 probed (limit 25) — last: no Quote record in ' +
                'this dossier',
            },
          ],
          volumetry: { measured: { Case: 12 }, total: 12, budgetMax: 2500 },
          selectedAt: '2026-08-01T09:00:00Z',
          selectionPath: '/tmp/sas/selection.json',
        },
        controlReport: {
          passed: false,
          author: 'test',
          checkedAt: '2026-08-01T10:00:00Z',
          checks: [
            {
              name: 'substitution',
              passed: false,
              violations: [
                {
                  check: 'substitution',
                  objectApiName: 'Case',
                  referenceId: 'Case-000001',
                  field: 'Description',
                  detail: 'transversal leak: original value of "Subject" found in "Description"',
                },
              ],
            },
          ],
        },
      });
      render(<FrozenPage />);
      const control = screen.getByTestId('frozen-control-result');
      await within(control).findByText(
        "fuite d'un champ à l'autre : la valeur d'origine de « Subject » se trouve dans « Description »",
      );
      expect(control.textContent).not.toContain('transversal leak');
      expect(screen.getByTestId('frozen-selection-uncovered').textContent).toContain(
        'type=EXT — aucun candidat complet parmi les 5 examinés (limite : 25). Le dernier : ' +
          'aucun enregistrement Quote dans son dossier',
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('dispatches frozen:load with the pilot flag', async () => {
    mockOrgState = {
      orgs: [
        { id: 'org-1', alias: 'Dev', status: 'connected', orgType: 'Sandbox', tags: [] },
        { id: 'org-2', alias: 'QA', status: 'connected', orgType: 'Sandbox', tags: [] },
      ],
      selectedOrgId: 'org-1',
    };
    useFrozenStore.setState({ tab: 'load', status: statusFixture(), targetOrgId: 'org-2' });
    render(<FrozenPage />);
    await loadTabShown();
    fireEvent.click(screen.getByTestId('frozen-load-pilot'));
    fireEvent.click(screen.getByTestId('frozen-load-run'));
    expect(mockMutate).toHaveBeenCalledWith('frozen:load', {
      targetOrgId: 'org-2',
      pilot: true,
    });
  });

  it('shows per-phase progress during a load', async () => {
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      progress: [
        { phase: 'guards', status: 'done', progress: 5, message: 'Guards OK' },
        {
          phase: 'insert',
          status: 'started',
          progress: 40,
          message: 'Inserting',
          objectName: 'Case',
        },
      ],
    });
    render(<FrozenPage />);
    await loadTabShown();
    expect(screen.getByTestId('frozen-load-progress')).toBeDefined();
    expect(screen.getByText(/Inserting/)).toBeDefined();
  });

  it('names each phase of a load in words, not by its code', async () => {
    // The badge printed the phase's code itself: "guards", "insert", "pass2".
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      progress: [
        { phase: 'guards', status: 'done', progress: 5, message: 'Safety checks passed' },
        { phase: 'pass2', status: 'started', progress: 82, message: 'Patching cycle FKs' },
      ],
    });
    render(<FrozenPage />);
    await loadTabShown();

    const badgeOf = (line: RegExp): string =>
      screen.getByText(line).closest('li')?.firstElementChild?.textContent ?? '';
    expect(badgeOf(/Safety checks passed/)).toBe('Safety checks');
    expect(badgeOf(/Patching cycle FKs/)).toBe('Second pass');
  });

  it('says each step of a load in the interface language, with what refused it', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      useFrozenStore.setState({
        tab: 'load',
        status: statusFixture(),
        progress: [
          { phase: 'guards', status: 'done', progress: 5, message: 'Safety checks passed' },
          {
            phase: 'align',
            status: 'error',
            progress: 20,
            message: 'Schema not aligned: INVALID_TYPE',
          },
        ],
      });
      render(<FrozenPage />);
      await loadTabShown();
      const said = screen.getByTestId('frozen-load-progress').textContent;
      expect(said).toContain('Contrôles de sécurité réussis');
      expect(said).toContain('Schéma non aligné sur la cible');
      expect(said).toContain('INVALID_TYPE');
      expect(said).not.toContain('Schema not aligned');
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it("names the catalog's line by its step, marked failed when a read of it threw", async () => {
    // Read with no line open, the catalog's read that threw left the mapping's
    // line last, marked done, and said why only in the error banner.
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      progress: [
        {
          phase: 'mapping',
          status: 'done',
          progress: 3,
          message: 'Mapping read: 0 earlier load(s)',
        },
        {
          phase: 'catalog',
          status: 'error',
          progress: 11,
          message: 'Catalog not looked up — INVALID_SESSION_ID: Session expired or invalid',
        },
      ],
    });
    render(<FrozenPage />);
    await loadTabShown();

    const badge = screen.getByText(/Catalog not looked up/).closest('li')?.firstElementChild;
    expect(badge?.textContent).toBe('Catalog');
    expect(badge?.className).toContain('bg-status-error');
  });

  it('names a phase in the language the panel is set to', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      useFrozenStore.setState({
        tab: 'load',
        status: statusFixture(),
        progress: [{ phase: 'insert', status: 'started', progress: 40, message: 'Inserting' }],
      });
      render(<FrozenPage />);
      expect(screen.getByText(/Inserting/).closest('li')?.firstElementChild?.textContent).toBe(
        fr.frozen.loadPhase.insert,
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('marks an object a cancel stopped while it was written apart from the ones written whole', async () => {
    // Ended done, the object the cancel cut short read as written whole
    // beside the ones that were; its line alone said otherwise.
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      progress: [
        {
          phase: 'insert',
          objectName: 'Account',
          status: 'done',
          progress: 40,
          message: 'Account: 1 inserted, 0 reused, 0 duplicates skipped, 0 failed',
        },
        {
          phase: 'insert',
          objectName: 'Contact',
          status: 'stopped',
          progress: 60,
          message:
            'Contact: 200 inserted, 0 reused, 0 duplicates skipped, 0 failed, ' +
            '99 not inserted: the load was cancelled first',
        },
      ],
    });
    render(<FrozenPage />);
    await loadTabShown();

    const markOf = (line: RegExp): string =>
      screen.getByText(line).closest('li')?.firstElementChild?.className ?? '';
    expect(markOf(/1 inserted/)).toContain('bg-status-success');
    expect(markOf(/99 not inserted/)).toContain('bg-status-warning');
  });

  it('says which statuses were applied after insert, and which were refused', async () => {
    // An activated order is created as a draft and activated once its items
    // are in; a refusal there has to show, not vanish into the counts.
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      loadReport: {
        status: 'completed-with-errors',
        orgId: 'org-2',
        mode: { pilot: false, reload: false },
        startedAt: '2026-08-01T11:00:00Z',
        durationMs: 1_000,
        alignment: {
          excludedObjects: [],
          removals: [],
          adjustments: [],
          recordTypeIssues: [],
        },
        placeholders: [],
        requiredDefaults: [],
        perObject: [],
        pass2: { resolved: 0, unresolved: [] },
        personContact: { restored: 0, unresolved: [] },
        statuses: {
          restored: 2,
          refused: [
            {
              objectApiName: 'Order',
              referenceId: 'Order-000003',
              status: 'Activated',
              detail: 'An order must include at least one product.',
            },
          ],
        },
        purge: { deleted: {}, deactivated: {}, failures: [] },
        mappingPath: '/tmp/sas/referenceid-mapping.json',
        contractPath: '/tmp/sas/counting-contract.json',
      },
    });
    render(<FrozenPage />);
    await loadTabShown();
    const statuses = screen.getByTestId('frozen-report-statuses');
    expect(statuses.textContent).toContain('Statuses applied after insert: 2 — refused: 1');
    expect(statuses.textContent).toContain('Order-000003 → Activated');
  });

  it('names the records the load left out because the platform writes them itself', async () => {
    // A tracked change is never sent — the platform refuses one from a copy —
    // and neither inserted nor failed, it would count nowhere else.
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      loadReport: {
        status: 'completed',
        orgId: 'org-2',
        mode: { pilot: false, reload: false },
        startedAt: '2026-08-01T11:00:00Z',
        durationMs: 1_000,
        alignment: {
          excludedObjects: [],
          removals: [],
          adjustments: [],
          recordTypeIssues: [],
        },
        placeholders: [],
        requiredDefaults: [],
        perObject: [],
        pass2: { resolved: 0, unresolved: [] },
        personContact: { restored: 0, unresolved: [] },
        purge: { deleted: {}, deactivated: {}, failures: [] },
        leftToThePlatform: [
          { objectApiName: 'FeedItem', count: 2, note: '2 tracked changes left out' },
          { objectApiName: 'Event', count: 4, note: '4 left out' },
          { objectApiName: 'FeedComment', count: 1, note: '1 left out' },
          { objectApiName: 'EmailMessageRelation', count: 3, note: 'no type', untied: 'type' },
          { objectApiName: 'EmailMessageRelation', count: 1, note: 'none', untied: 'address' },
        ],
        mappingPath: '/tmp/sas/referenceid-mapping.json',
        contractPath: '/tmp/sas/counting-contract.json',
      },
    });
    render(<FrozenPage />);
    await loadTabShown();
    const leftOut = screen.getByTestId('frozen-report-left-to-the-platform');
    expect(leftOut.textContent).toContain('the platform writes these records');
    // Nobody writes the last one: it is not said among those the platform does.
    expect(leftOut.textContent).toMatch(
      /FeedItem \(2\), FeedComment \(1\), EmailMessageRelation \(3\)$/,
    );
    // A series is no record the platform writes: the calendar has a line of its own.
    const calendar = screen.getByTestId('frozen-report-calendar-left-out');
    expect(calendar.textContent).toMatch(/invitees.*series.*Event \(4\)/);
    const [untied, unwritten] = screen.getAllByTestId('frozen-report-email-relations-untied');
    expect(untied.textContent).toContain('the dataset not carrying their type: 3');
    expect(untied.textContent).toContain('EmailMessageRelation.RelationType');
    expect(unwritten.textContent).toMatch(/^Email relations not written, .* already saved: 1\./);
  });

  it('names each object the load did not send, and why', async () => {
    // An object the target takes no insert of makes the load one with errors;
    // with no failed record to show, the report said nothing of which.
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      loadReport: {
        status: 'completed-with-errors',
        orgId: 'org-2',
        mode: { pilot: true, reload: false },
        startedAt: '2026-08-01T11:00:00Z',
        durationMs: 1_000,
        alignment: {
          excludedObjects: [
            {
              objectApiName: 'RevenueTransactionErrorLog',
              reason: 'Not createable in target org: 1 record of the dataset not loaded',
            },
          ],
          removals: [],
          adjustments: [],
          recordTypeIssues: [],
        },
        placeholders: [],
        requiredDefaults: [],
        perObject: [],
        pass2: { resolved: 0, unresolved: [] },
        personContact: { restored: 0, unresolved: [] },
        purge: { deleted: {}, deactivated: {}, failures: [] },
        mappingPath: '/tmp/sas/referenceid-mapping.json',
        contractPath: '/tmp/sas/counting-contract.json',
      },
    });
    render(<FrozenPage />);
    await loadTabShown();
    const excluded = screen.getByTestId('frozen-report-excluded');
    expect(excluded.textContent).toContain('Objects not loaded');
    expect(excluded.textContent).toContain(
      'RevenueTransactionErrorLog: Not createable in target org: 1 record of the dataset not loaded',
    );
  });

  it('says which feed items a dataset without their type could not load, and to extract it again', async () => {
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      loadReport: {
        status: 'completed',
        orgId: 'org-2',
        mode: { pilot: false, reload: false },
        startedAt: '2026-08-01T11:00:00Z',
        durationMs: 1_000,
        alignment: {
          excludedObjects: [],
          removals: [],
          adjustments: [],
          recordTypeIssues: [],
        },
        placeholders: [],
        requiredDefaults: [],
        perObject: [],
        pass2: { resolved: 0, unresolved: [] },
        personContact: { restored: 0, unresolved: [] },
        purge: { deleted: {}, deactivated: {}, failures: [] },
        untypedFeedItems: [
          { objectApiName: 'FeedItem', count: 3, note: '3 feed items left out' },
          { objectApiName: 'FeedComment', count: 1, note: '1 left out' },
        ],
        mappingPath: '/tmp/sas/referenceid-mapping.json',
        contractPath: '/tmp/sas/counting-contract.json',
      },
    });
    render(<FrozenPage />);
    await loadTabShown();
    const untyped = screen.getByTestId('frozen-report-untyped-feed-items');
    expect(untyped.textContent).toContain('extract the dataset again');
    expect(untyped.textContent).toContain('FeedItem (3), FeedComment (1)');
    expect(screen.queryByTestId('frozen-report-left-to-the-platform')).toBeNull();
    expect(screen.queryByTestId('frozen-report-excluded')).toBeNull();
  });

  it('says which records a load left out for a parent excludedObjects leaves out', async () => {
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      loadReport: {
        status: 'completed',
        orgId: 'org-2',
        mode: { pilot: false, reload: false },
        startedAt: '2026-08-01T11:00:00Z',
        durationMs: 1_000,
        alignment: { excludedObjects: [], removals: [], adjustments: [], recordTypeIssues: [] },
        placeholders: [],
        requiredDefaults: [],
        perObject: [],
        pass2: { resolved: 0, unresolved: [] },
        personContact: { restored: 0, unresolved: [] },
        purge: { deleted: {}, deactivated: {}, failures: [] },
        heldForExcludedParents: [
          { objectApiName: 'InsurancePolicyParticipant', count: 2, note: '2 left out' },
        ],
        mappingPath: '/tmp/sas/referenceid-mapping.json',
        contractPath: '/tmp/sas/counting-contract.json',
      },
    });
    render(<FrozenPage />);
    await loadTabShown();
    const held = screen.getByTestId('frozen-report-held-for-excluded');
    expect(held.textContent).toContain('excludedObjects leaves out');
    expect(held.textContent).toContain('InsurancePolicyParticipant (2)');
  });

  it('says why records failed: per object, each status code and message, with how many', async () => {
    // The report counted the failed records and never said why: the reasons
    // were in the report the page held, and nowhere on it.
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      loadReport: {
        status: 'completed-with-errors',
        orgId: 'org-2',
        mode: { pilot: false, reload: false },
        startedAt: '2026-08-01T11:00:00Z',
        durationMs: 1_000,
        alignment: {
          excludedObjects: [],
          removals: [],
          adjustments: [],
          recordTypeIssues: [],
        },
        placeholders: [],
        requiredDefaults: [],
        perObject: [
          {
            objectApiName: 'Contact',
            fromFiles: 3,
            inserted: 0,
            reused: 0,
            skippedDuplicates: [],
            failed: ['Contact-000001', 'Contact-000002', 'Contact-000003'].map((referenceId) => ({
              objectApiName: 'Contact',
              referenceId,
              errors: [
                referenceId === 'Contact-000003'
                  ? 'INVALID_EMAIL_ADDRESS: Email: invalid email address'
                  : 'REQUIRED_FIELD_MISSING: Required fields are missing: [LastName]',
              ],
            })),
          },
        ],
        pass2: { resolved: 0, unresolved: [] },
        personContact: { restored: 0, unresolved: [] },
        purge: { deleted: {}, deactivated: {}, failures: [] },
        mappingPath: '/tmp/sas/referenceid-mapping.json',
        contractPath: '/tmp/sas/counting-contract.json',
      },
    });
    render(<FrozenPage />);
    await loadTabShown();
    const failures = screen.getByTestId('frozen-report-failures');
    expect(failures.textContent).toContain('Why records failed');
    const rows = Array.from(failures.querySelectorAll('tbody tr')).map((row) =>
      Array.from(row.querySelectorAll('td')).map(textBesideHint),
    );
    expect(rows).toEqual([
      ['Contact', 'REQUIRED_FIELD_MISSING', 'Required fields are missing: [LastName]', '2'],
      ['Contact', 'INVALID_EMAIL_ADDRESS', 'Email: invalid email address', '1'],
    ]);
    // Under each reason, what it means and what to do: the table said the
    // code and the org's words alone.
    const hints = Array.from(failures.querySelectorAll('[data-testid="error-hint"]'));
    expect(hints.map((hint) => hint.textContent)).toEqual([
      expect.stringContaining(en.errors.requiredFieldMissing.action),
      expect.stringContaining(en.errors.invalidEmail.action),
    ]);
  });

  it('says in the interface language that a record went again for a lock, after what the target said', async () => {
    const refusal = 'unable to obtain exclusive access to this record';
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      loadReport: {
        status: 'completed-with-errors',
        orgId: 'org-2',
        mode: { pilot: false, reload: false },
        startedAt: '2026-08-01T11:00:00Z',
        durationMs: 1_000,
        alignment: {
          excludedObjects: [],
          removals: [],
          adjustments: [],
          recordTypeIssues: [],
        },
        placeholders: [],
        requiredDefaults: [],
        perObject: [
          {
            objectApiName: 'Contact',
            fromFiles: 1,
            inserted: 0,
            reused: 0,
            skippedDuplicates: [],
            failed: [
              {
                objectApiName: 'Contact',
                referenceId: 'Contact-000001',
                errors: [
                  `UNABLE_TO_LOCK_ROW: ${refusal} — sent again 3 times, waiting longer each ` +
                    'time: the target still could not lock a record the write needed',
                ],
              },
            ],
          },
        ],
        pass2: { resolved: 0, unresolved: [] },
        personContact: { restored: 0, unresolved: [] },
        purge: { deleted: {}, deactivated: {}, failures: [] },
        mappingPath: '/tmp/sas/referenceid-mapping.json',
        contractPath: '/tmp/sas/counting-contract.json',
      },
    });
    await i18n.changeLanguage('fr');
    try {
      render(<FrozenPage />);
      await loadTabShown();

      const said = screen.getByTestId('frozen-report-failures').textContent;
      expect(said).toContain(
        `${refusal} — ${fr.common.rowNote.stillLocked_other.replace('{{count}}', '3')}`,
      );
      expect(said).not.toContain('sent again');
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('shows no failure reasons for a load where no record failed', async () => {
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      loadReport: {
        status: 'completed',
        orgId: 'org-2',
        mode: { pilot: false, reload: false },
        startedAt: '2026-08-01T11:00:00Z',
        durationMs: 1_000,
        alignment: { excludedObjects: [], removals: [], adjustments: [], recordTypeIssues: [] },
        placeholders: [],
        requiredDefaults: [],
        perObject: [
          {
            objectApiName: 'Contact',
            fromFiles: 1,
            inserted: 1,
            reused: 0,
            skippedDuplicates: [],
            failed: [],
          },
        ],
        pass2: { resolved: 0, unresolved: [] },
        personContact: { restored: 0, unresolved: [] },
        purge: { deleted: {}, deactivated: {}, failures: [] },
        mappingPath: '/tmp/sas/referenceid-mapping.json',
        contractPath: '/tmp/sas/counting-contract.json',
      },
    });
    render(<FrozenPage />);
    await loadTabShown();
    expect(screen.getByTestId('frozen-load-report')).toBeDefined();
    expect(screen.queryByTestId('frozen-report-failures')).toBeNull();
    // A load without Reload purges nothing, and says nothing of a purge.
    expect(screen.queryByTestId('frozen-report-purge')).toBeNull();
    expect(screen.queryByTestId('frozen-report-written-without-fields')).toBeNull();
    expect(screen.queryByTestId('frozen-report-sent-again-for-a-lock')).toBeNull();
  });

  it('names each field the target refused records on that went in written again, what refused it, and how', async () => {
    // Counted among the inserted alone, a record in the target short of a
    // value the dataset held read as one written whole.
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      loadReport: {
        status: 'completed',
        orgId: 'org-2',
        mode: { pilot: false, reload: false },
        startedAt: '2026-08-01T11:00:00Z',
        durationMs: 1_000,
        alignment: { excludedObjects: [], removals: [], adjustments: [], recordTypeIssues: [] },
        placeholders: [],
        requiredDefaults: [],
        perObject: [
          {
            objectApiName: 'Account',
            fromFiles: 3,
            inserted: 3,
            reused: 0,
            skippedDuplicates: [],
            failed: [],
            writtenWithoutFields: {
              rows: 3,
              fields: [
                {
                  field: 'Tier__c',
                  refusedBy: 'restricted-picklist',
                  reason: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value: Gold',
                  rows: 2,
                },
                {
                  field: 'Rating__c',
                  refusedBy: 'restricted-picklist',
                  reason: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value: Hot',
                  rows: 1,
                  replacedWith: 'Warm',
                },
                {
                  field: 'Phone',
                  refusedBy: 'validation-rule',
                  reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Write "+33" & <b>no</b> 0',
                  rows: 1,
                },
                {
                  field: 'Email__c',
                  refusedBy: 'validation-rule',
                  reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Not this address',
                  rows: 1,
                  otherForm: true,
                },
                {
                  field: 'Billing_Email__c',
                  refusedBy: 'invalid-email',
                  reason: 'INVALID_EMAIL_ADDRESS: invalid email address: <value>',
                  rows: 1,
                },
                {
                  field: 'Kind__c',
                  refusedBy: 'restricted-picklist',
                  reason: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value: Odd',
                  rows: 1,
                  replacedWith: 'Low',
                  firstOf: 'record-type',
                },
                {
                  field: 'Rank__c',
                  refusedBy: 'restricted-picklist',
                  reason: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value: Odd',
                  rows: 1,
                  replacedWith: 'Low',
                  firstOf: 'list',
                },
              ],
            },
          },
        ],
        pass2: { resolved: 0, unresolved: [] },
        personContact: { restored: 0, unresolved: [] },
        purge: { deleted: {}, deactivated: {}, failures: [] },
        mappingPath: '/tmp/sas/referenceid-mapping.json',
        contractPath: '/tmp/sas/counting-contract.json',
      },
    });
    render(<FrozenPage />);
    await loadTabShown();

    const section = screen.getByTestId('frozen-report-written-without-fields');
    expect(section.textContent).toContain(en.frozen.report.writtenWithoutFields.title);
    // The words of a rule are text, whatever its author wrote in them.
    expect(section.querySelector('b')).toBeNull();
    const rows = Array.from(section.querySelectorAll('tbody tr')).map((row) =>
      Array.from(row.querySelectorAll('td')).map((cell) => cell.textContent),
    );
    expect(rows).toEqual([
      [
        'Account.Tier__c',
        'a restricted picklist refused its value',
        'without the field',
        'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value: Gold',
        '2',
      ],
      [
        'Account.Rating__c',
        'a restricted picklist refused its value',
        'with “Warm”, as its picklist rule declares',
        'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value: Hot',
        '1',
      ],
      [
        'Account.Phone',
        'a validation rule refused it',
        'without the field',
        'FIELD_CUSTOM_VALIDATION_EXCEPTION: Write "+33" & <b>no</b> 0',
        '1',
      ],
      [
        'Account.Email__c',
        'a validation rule refused it',
        'in another form that reaches no one',
        'FIELD_CUSTOM_VALIDATION_EXCEPTION: Not this address',
        '1',
      ],
      [
        'Account.Billing_Email__c',
        'the target org does not take its value as an email address',
        'without the field',
        'INVALID_EMAIL_ADDRESS: invalid email address: <value>',
        '1',
      ],
      [
        'Account.Kind__c',
        'a restricted picklist refused its value',
        'written with “Low”, the first value its record type takes',
        'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value: Odd',
        '1',
      ],
      [
        'Account.Rank__c',
        'a restricted picklist refused its value',
        'written with “Low”, the first value of its list',
        'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value: Odd',
        '1',
      ],
    ]);
  });

  it('says per object the records sent again for a record lock, and what became of them', async () => {
    // The writer sent them again on their own and said so in the log alone:
    // a load that met the lock and wrote every record read as one that
    // never met it, as Sync's results and Autopilot's nodes say it.
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      loadReport: {
        status: 'completed-with-errors',
        orgId: 'org-2',
        mode: { pilot: false, reload: false },
        startedAt: '2026-08-01T11:00:00Z',
        durationMs: 1_000,
        alignment: { excludedObjects: [], removals: [], adjustments: [], recordTypeIssues: [] },
        placeholders: [],
        requiredDefaults: [],
        perObject: [
          {
            objectApiName: 'Account',
            fromFiles: 2,
            inserted: 2,
            reused: 0,
            skippedDuplicates: [],
            failed: [],
          },
          {
            objectApiName: 'Contact',
            fromFiles: 40,
            inserted: 38,
            reused: 0,
            skippedDuplicates: [],
            failed: [
              {
                objectApiName: 'Contact',
                referenceId: 'Contact-000040',
                errors: ['UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record'],
              },
            ],
            sentAgainForALock: { rows: 12, written: 10, stillLocked: 1 },
          },
        ],
        pass2: { resolved: 0, unresolved: [] },
        personContact: { restored: 0, unresolved: [] },
        purge: { deleted: {}, deactivated: {}, failures: [] },
        mappingPath: '/tmp/sas/referenceid-mapping.json',
        contractPath: '/tmp/sas/counting-contract.json',
      },
    });
    render(<FrozenPage />);
    await loadTabShown();

    const section = screen.getByTestId('frozen-report-sent-again-for-a-lock');
    expect(section.textContent).toContain(en.frozen.report.sentAgainForALock);
    expect(screen.queryByTestId('frozen-report-sentAgainForALock-Account')).toBeNull();
    expect(screen.getByTestId('frozen-report-sentAgainForALock-Contact').textContent).toBe(
      '12 records the target org refused because it could not lock a record their write ' +
        'needed (UNABLE_TO_LOCK_ROW) went again on their own, up to 3 times, waiting longer ' +
        'each time: 10 written. 1 still refused for the lock, among the refusals. 1 refused ' +
        'for another reason, among the refusals.',
    );
    expect(within(section).getByText('Contact')).toBeDefined();
  });

  it("says per object the updates and the purge's deletes sent again for a record lock, with no insert sent again", async () => {
    // Said of the inserts alone, a load whose pass 2 or purge met the lock
    // read as one that never met it: the writer's log alone said them.
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      loadReport: {
        status: 'completed-with-errors',
        orgId: 'org-2',
        mode: { pilot: false, reload: true },
        startedAt: '2026-08-01T11:00:00Z',
        durationMs: 1_000,
        alignment: { excludedObjects: [], removals: [], adjustments: [], recordTypeIssues: [] },
        placeholders: [],
        requiredDefaults: [],
        perObject: [
          {
            objectApiName: 'Order',
            fromFiles: 2,
            inserted: 2,
            reused: 0,
            skippedDuplicates: [],
            failed: [],
          },
        ],
        pass2: { resolved: 0, unresolved: [] },
        personContact: { restored: 0, unresolved: [] },
        purge: { deleted: { Account: 3 }, deactivated: {}, failures: [] },
        sentAgainForALock: [
          { objectApiName: 'Account', write: 'delete', rows: 3, written: 3, stillLocked: 0 },
          { objectApiName: 'Order', write: 'update', rows: 2, written: 1, stillLocked: 1 },
        ],
        mappingPath: '/tmp/sas/referenceid-mapping.json',
        contractPath: '/tmp/sas/counting-contract.json',
      },
    });
    render(<FrozenPage />);
    await loadTabShown();

    const section = screen.getByTestId('frozen-report-sent-again-for-a-lock');
    expect(section.textContent).toContain(en.frozen.report.sentAgainForALock);
    expect(screen.queryByTestId('frozen-report-sentAgainForALock-Order')).toBeNull();
    expect(screen.getByTestId('frozen-report-sentAgainForALock-delete-Account').textContent).toBe(
      '3 deletes of the reload the target org refused because it could not lock a record their ' +
        'write needed (UNABLE_TO_LOCK_ROW) went again on their own, up to 3 times, waiting longer ' +
        'each time: 3 deleted.',
    );
    expect(screen.getByTestId('frozen-report-sentAgainForALock-update-Order').textContent).toBe(
      '2 updates the target org refused because it could not lock a record their write needed ' +
        '(UNABLE_TO_LOCK_ROW) went again on their own, up to 3 times, waiting longer each time: ' +
        '1 written. 1 still refused for the lock, among the refusals.',
    );
    expect(within(section).getByText('Account')).toBeDefined();
    expect(within(section).getByText('Order')).toBeDefined();
  });

  it('says the placeholders sent again for a record lock, which have no object’s line of their own', async () => {
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      loadReport: {
        status: 'completed',
        orgId: 'org-2',
        mode: { pilot: false, reload: false },
        startedAt: '2026-08-01T11:00:00Z',
        durationMs: 1_000,
        alignment: { excludedObjects: [], removals: [], adjustments: [], recordTypeIssues: [] },
        placeholders: [],
        requiredDefaults: [],
        perObject: [],
        pass2: { resolved: 0, unresolved: [] },
        personContact: { restored: 0, unresolved: [] },
        purge: { deleted: {}, deactivated: {}, failures: [] },
        sentAgainForALock: [
          { objectApiName: 'Account', write: 'placeholder', rows: 1, written: 1, stillLocked: 0 },
        ],
        mappingPath: '/tmp/sas/referenceid-mapping.json',
        contractPath: '/tmp/sas/counting-contract.json',
      },
    });
    render(<FrozenPage />);
    await loadTabShown();

    expect(
      screen.getByTestId('frozen-report-sentAgainForALock-placeholder-Account').textContent,
    ).toBe(
      '1 technical placeholder the target org refused because it could not lock a record its ' +
        'write needed (UNABLE_TO_LOCK_ROW) went again on its own, up to 3 times, waiting longer ' +
        'each time: 1 created.',
    );
  });

  it('says what a reload purged of earlier loads, what it left in place, and why the target kept the rest', async () => {
    // A reload whose only errors were in its purge read "Completed with
    // errors" over a report that named none: the purge was counted nowhere.
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      loadReport: {
        status: 'completed-with-errors',
        orgId: 'org-2',
        mode: { pilot: false, reload: true },
        startedAt: '2026-08-01T11:00:00Z',
        durationMs: 1_000,
        alignment: { excludedObjects: [], removals: [], adjustments: [], recordTypeIssues: [] },
        placeholders: [],
        requiredDefaults: [],
        perObject: [
          {
            objectApiName: 'Case',
            fromFiles: 2,
            inserted: 2,
            reused: 0,
            skippedDuplicates: [],
            failed: [],
          },
        ],
        pass2: { resolved: 0, unresolved: [] },
        personContact: { restored: 0, unresolved: [] },
        purge: {
          deleted: { Contact: 2, Account: 1 },
          deactivated: { Product2: 1 },
          failures: [
            ...['500000000000001AAA', '500000000000002AAA'].map((recordId) => ({
              objectApiName: 'Case',
              recordId,
              errors: ['DELETE_FAILED: Your attempt to delete this record failed'],
            })),
            {
              objectApiName: 'Order',
              recordId: '801000000000001AAA',
              errors: [
                'Status set to Draft for the purge, and left there: Activated could not be given back — INVALID_STATUS',
              ],
            },
          ],
          leftUnrecorded: { Account: 3 },
        },
        mappingPath: '/tmp/sas/referenceid-mapping.json',
        contractPath: '/tmp/sas/counting-contract.json',
      },
    });
    render(<FrozenPage />);
    await loadTabShown();

    const purge = screen.getByTestId('frozen-report-purge');
    expect(purge.textContent).toContain('What the reload deleted of earlier loads');
    const rowsOf = (table: Element): Array<Array<string | null>> =>
      Array.from(table.querySelectorAll('tbody tr')).map((row) =>
        Array.from(row.querySelectorAll('td')).map(textBesideHint),
      );
    const [purged] = Array.from(purge.querySelectorAll('table'));
    expect(rowsOf(purged)).toEqual([
      ['Contact', '2', '0'],
      ['Account', '1', '0'],
      ['Product2', '0', '1'],
    ]);
    expect(screen.getByTestId('frozen-report-purge-left').textContent).toContain('Account (3)');
    const failures = screen.getByTestId('frozen-report-purge-failures');
    expect(failures.textContent).toContain('Why records could not be deleted');
    expect(rowsOf(failures)).toEqual([
      ['Case', 'DELETE_FAILED', 'Your attempt to delete this record failed', '2'],
      [
        'Order',
        '—',
        'Status set to Draft for the purge, and left there: Activated could not be given back — INVALID_STATUS',
        '1',
      ],
    ]);
    expect(failures.querySelector('[data-testid="error-hint"]')?.textContent).toContain(
      en.errors.deleteFailed.action,
    );
    // Records of earlier loads, not of this dataset: the load's own failures stay apart.
    expect(screen.queryByTestId('frozen-report-failures')).toBeNull();
  });

  it('says what a reload left in place that the platform does not delete, though it purged nothing else', async () => {
    // Sent to be deleted, the business hours were refused at every reload.
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      loadReport: {
        status: 'completed',
        orgId: 'org-2',
        mode: { pilot: false, reload: true },
        startedAt: '2026-10-16T11:00:00Z',
        durationMs: 1_000,
        alignment: { excludedObjects: [], removals: [], adjustments: [], recordTypeIssues: [] },
        placeholders: [],
        requiredDefaults: [],
        perObject: [],
        pass2: { resolved: 0, unresolved: [] },
        personContact: { restored: 0, unresolved: [] },
        purge: {
          deleted: {},
          deactivated: {},
          failures: [],
          keptByThePlatform: { BusinessHours: 1 },
        },
        mappingPath: '/tmp/sas/referenceid-mapping.json',
        contractPath: '/tmp/sas/counting-contract.json',
      },
    });
    render(<FrozenPage />);
    await loadTabShown();

    expect(screen.getByTestId('frozen-report-purge-kept').textContent).toBe(
      'Kept — the platform does not delete these records, which earlier loads created and this one does not find again: BusinessHours (1)',
    );
  });

  it('says what a reload left in place beside what it inserted, as records it deactivates hang from them', async () => {
    // Said on the purge's line alone, each reload left one more copy of the
    // dataset's account, which the report never named.
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      loadReport: {
        status: 'completed',
        orgId: 'org-2',
        mode: { pilot: false, reload: true },
        startedAt: '2026-10-16T11:00:00Z',
        durationMs: 1_000,
        alignment: { excludedObjects: [], removals: [], adjustments: [], recordTypeIssues: [] },
        placeholders: [],
        requiredDefaults: [],
        perObject: [],
        pass2: { resolved: 0, unresolved: [] },
        personContact: { restored: 0, unresolved: [] },
        purge: {
          deleted: {},
          deactivated: { Contact: 1 },
          failures: [],
          keptUnderDeactivated: { Account: 1 },
          othersUnderKept: { someones: {}, untold: { Contact: 2 } },
        },
        mappingPath: '/tmp/sas/referenceid-mapping.json',
        contractPath: '/tmp/sas/counting-contract.json',
      },
    });
    render(<FrozenPage />);
    await loadTabShown();

    expect(screen.getByTestId('frozen-report-purge-kept-under-deactivated').textContent).toBe(
      'Kept beside what the reload inserts — records of an object it deactivates hang from them, and deleting them would delete those too, or be refused: Account (1)',
    );
    expect(
      screen.getByTestId('frozen-report-purge-kept-under-deactivated-untold').textContent,
    ).toContain('Contact (2)');
  });

  it('says apart the records already gone before a reload’s purge, never among those it deleted', async () => {
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      loadReport: {
        status: 'completed',
        orgId: 'org-2',
        mode: { pilot: false, reload: true },
        startedAt: '2026-10-16T11:00:00Z',
        durationMs: 1_000,
        alignment: { excludedObjects: [], removals: [], adjustments: [], recordTypeIssues: [] },
        placeholders: [],
        requiredDefaults: [],
        perObject: [],
        pass2: { resolved: 0, unresolved: [] },
        personContact: { restored: 0, unresolved: [] },
        purge: { deleted: {}, deactivated: {}, failures: [], alreadyGone: { Product2: 1 } },
        mappingPath: '/tmp/sas/referenceid-mapping.json',
        contractPath: '/tmp/sas/counting-contract.json',
      },
    });
    render(<FrozenPage />);
    await loadTabShown();

    expect(screen.getByTestId('frozen-report-purge-already-gone').textContent).toBe(
      'Already gone from the org before the reload deleted anything: Product2 (1)',
    );
  });

  it('says what a reload’s purge took along that the loads did not write, under the object it deleted', async () => {
    // Live (GC15 C2), the contact a trigger made with an account of a load
    // went with the account the purge deleted, and nothing named it.
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      loadReport: {
        status: 'completed',
        orgId: 'org-2',
        mode: { pilot: false, reload: true },
        startedAt: '2026-10-16T11:00:00Z',
        durationMs: 1_000,
        alignment: { excludedObjects: [], removals: [], adjustments: [], recordTypeIssues: [] },
        placeholders: [],
        requiredDefaults: [],
        perObject: [],
        pass2: { resolved: 0, unresolved: [] },
        personContact: { restored: 0, unresolved: [] },
        purge: {
          deleted: { Account: 2 },
          deactivated: {},
          failures: [],
          cameAlong: { Account: { count: 1, objects: ['Contact'] } },
        },
        mappingPath: '/tmp/sas/referenceid-mapping.json',
        contractPath: '/tmp/sas/counting-contract.json',
      },
    });
    render(<FrozenPage />);
    await loadTabShown();

    expect(screen.getByTestId('frozen-report-purge-came-along').textContent).toBe(
      'Deleted by the org with what it deleted — not written by the loads, made with their records as they wrote: Account: 1 (Contact)',
    );
  });

  it('says what the sweep asked with a reload took and left, per load it replaced', async () => {
    // Purged alone, the loads replaced left the tasks a flow had opened on
    // each contact: the report said nothing of them.
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      loadReport: {
        status: 'partial',
        orgId: 'org-2',
        mode: { pilot: false, reload: true },
        startedAt: '2026-10-16T11:00:00Z',
        durationMs: 1_000,
        alignment: { excludedObjects: [], removals: [], adjustments: [], recordTypeIssues: [] },
        placeholders: [],
        requiredDefaults: [],
        perObject: [],
        pass2: { resolved: 0, unresolved: [] },
        personContact: { restored: 0, unresolved: [] },
        purge: { deleted: { Contact: 30 }, deactivated: {}, failures: [] },
        sweeps: [
          {
            loadedAt: '2026-10-15T09:00:00.000Z',
            result: {
              status: 'refused',
              refusal: 'Operation blocked by Production Guard: no deletes of tasks here',
              objects: [],
              unread: [],
              handWork: [],
            },
          },
        ],
        mappingPath: '/tmp/sas/referenceid-mapping.json',
        contractPath: '/tmp/sas/counting-contract.json',
      },
    });
    render(<FrozenPage />);
    await loadTabShown();

    const sweeps = screen.getByTestId('frozen-report-sweeps');
    expect(sweeps.textContent).toContain('What the sweep did for the load of 2026-10-15');
    expect(sweeps.textContent).toContain('no deletes of tasks here');
    // A green Completed stood above the refused sweep.
    const report = screen.getByTestId('frozen-load-report');
    expect(report.textContent).toContain('Partial: the sweep left records');
    expect(report.textContent).not.toContain('Completed');
  });

  it('names the links the load left unresolved, by object and lookup, with what each cost', async () => {
    // Counted nowhere on screen, where the resolved ones were: a load whose
    // only errors were its unresolved links read "Completed with errors" over
    // a report that named none.
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      loadReport: {
        status: 'completed-with-errors',
        orgId: 'org-2',
        mode: { pilot: false, reload: false },
        startedAt: '2026-08-01T11:00:00Z',
        durationMs: 1_000,
        alignment: { excludedObjects: [], removals: [], adjustments: [], recordTypeIssues: [] },
        placeholders: [],
        requiredDefaults: [],
        perObject: [
          {
            objectApiName: 'Case',
            fromFiles: 4,
            inserted: 3,
            reused: 0,
            skippedDuplicates: [],
            failed: [
              {
                objectApiName: 'Case',
                referenceId: 'Case-000004',
                errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: Subject is required'],
              },
            ],
          },
        ],
        pass2: {
          resolved: 5,
          unresolved: [
            ...['Case-000001', 'Case-000002'].map((referenceId) => ({
              objectApiName: 'Case',
              referenceId,
              field: 'ParentId',
              cause: 'target-not-loaded' as const,
              detail: 'referenced record Case-000004 was not loaded (skipped, failed or excluded)',
            })),
            {
              objectApiName: 'Case',
              referenceId: 'Case-000004',
              field: 'ParentId',
              cause: 'record-not-loaded',
              detail: 'child record was not loaded (see perObject failures/skips)',
            },
            {
              objectApiName: 'Account',
              referenceId: 'Account-000003',
              field: 'ParentId,PrimaryContact__c',
              cause: 'update-refused',
              detail: 'FIELD_INTEGRITY_EXCEPTION: The parent account is merged',
            },
          ],
        },
        personContact: {
          restored: 1,
          sent: [
            {
              accountReferenceId: 'Account-000003',
              contactReferenceId: 'Contact-000003',
              detail:
                "the target holds the account as a business account, which takes the contact as one of its own: its record type there is no person account's",
            },
          ],
          unresolved: [
            {
              accountReferenceId: 'Account-000002',
              contactReferenceId: 'Contact-000002',
              cause: 'target-not-loaded',
              detail: 'contact Contact-000002 was not loaded (skipped, failed or excluded)',
            },
          ],
        },
        purge: { deleted: {}, deactivated: {}, failures: [] },
        mappingPath: '/tmp/sas/referenceid-mapping.json',
        contractPath: '/tmp/sas/counting-contract.json',
      },
    });
    render(<FrozenPage />);
    await loadTabShown();

    // Counted where the resolved ones are, lookup by lookup as they are.
    expect(screen.getByTestId('frozen-report-postload').textContent).toBe(
      'Pass 2, cycle links resolved: 5, unresolved: 5 — Person contacts, linked: 1, sent as ' +
        'contacts of their own: 1, not linked: 1',
    );
    const unresolved = screen.getByTestId('frozen-report-unresolved');
    expect(unresolved.textContent).toContain('Links the load left unresolved');
    // Per object and lookup, the lookups left empty on records the load
    // wrote, and why: a refused update of two lookups leaves both.
    expect(
      Array.from(unresolved.querySelectorAll('tbody tr')).map((row) =>
        Array.from(row.querySelectorAll('td')).map((cell) => cell.textContent),
      ),
    ).toEqual([
      ['Account', 'ParentId', 'FIELD_INTEGRITY_EXCEPTION: The parent account is merged', '1'],
      ['Account', 'PersonContactId', 'The record it points at was not loaded', '1'],
      [
        'Account',
        'PrimaryContact__c',
        'FIELD_INTEGRITY_EXCEPTION: The parent account is merged',
        '1',
      ],
      ['Case', 'ParentId', 'The record it points at was not loaded', '2'],
    ]);
    // A link whose own record the load did not write left nothing empty: it
    // went with the record, which the failures name.
    expect(screen.getByTestId('frozen-report-unresolved-lost').textContent).toBe(
      'Lost with the records holding them, which the load did not write: Case.ParentId (1)',
    );
  });

  it('says nothing of unresolved links when the load resolved them all', async () => {
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      loadReport: {
        status: 'completed',
        orgId: 'org-2',
        mode: { pilot: false, reload: false },
        startedAt: '2026-08-01T11:00:00Z',
        durationMs: 1_000,
        alignment: { excludedObjects: [], removals: [], adjustments: [], recordTypeIssues: [] },
        placeholders: [],
        requiredDefaults: [],
        perObject: [],
        pass2: { resolved: 2, unresolved: [] },
        personContact: { restored: 1, unresolved: [] },
        purge: { deleted: {}, deactivated: {}, failures: [] },
        mappingPath: '/tmp/sas/referenceid-mapping.json',
        contractPath: '/tmp/sas/counting-contract.json',
      },
    });
    render(<FrozenPage />);
    await loadTabShown();

    expect(screen.getByTestId('frozen-report-postload').textContent).toBe(
      'Pass 2, cycle links resolved: 2, unresolved: 0 — Person contacts, linked: 1, sent as ' +
        'contacts of their own: 0, not linked: 0',
    );
    expect(screen.queryByTestId('frozen-report-unresolved')).toBeNull();
  });

  it('renders the load report with removals and skipped duplicates', async () => {
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      loadReport: {
        status: 'completed-with-errors',
        orgId: 'org-2',
        mode: { pilot: false, reload: false },
        startedAt: '2026-08-01T11:00:00Z',
        durationMs: 61_000,
        alignment: {
          excludedObjects: [],
          removals: [
            {
              objectApiName: 'Case',
              field: 'LegacyField__c',
              reason: 'not-in-target',
              affectedRecords: 3,
            },
          ],
          adjustments: [],
          recordTypeIssues: [],
        },
        placeholders: [],
        requiredDefaults: [],
        perObject: [
          {
            objectApiName: 'Case',
            fromFiles: 10,
            inserted: 8,
            reused: 1,
            skippedDuplicates: [
              {
                objectApiName: 'Case',
                referenceId: 'Case-000007',
                errors: ['DUPLICATES_DETECTED'],
              },
            ],
            failed: [],
          },
        ],
        pass2: { resolved: 2, unresolved: [] },
        personContact: { restored: 1, unresolved: [] },
        purge: { deleted: {}, deactivated: {}, failures: [] },
        mappingPath: '/tmp/sas/referenceid-mapping.json',
        contractPath: '/tmp/sas/counting-contract.json',
      },
    });
    render(<FrozenPage />);
    await loadTabShown();
    expect(screen.getByTestId('frozen-load-report')).toBeDefined();
    expect(screen.getByTestId('frozen-report-removals')).toBeDefined();
    expect(screen.getByText('Case.LegacyField__c')).toBeDefined();
    expect(screen.getByTestId('frozen-report-skipped')).toBeDefined();
    expect(screen.getByText('Case-000007')).toBeDefined();
  });

  it('renders the post-load verdict', async () => {
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      verdict: {
        status: 'passed',
        checks: [
          { name: 'stability', passed: true, detail: 'two identical snapshots' },
          { name: 'counts', passed: true, detail: 'all objects match' },
        ],
        attempts: 2,
        measuredAt: '2026-08-01T11:05:00Z',
      },
    });
    render(<FrozenPage />);
    await loadTabShown();
    expect(screen.getByTestId('frozen-verify-result')).toBeDefined();
    expect(screen.getByText('stability')).toBeDefined();
    expect(screen.getByText('counts')).toBeDefined();
  });

  it('calls partial the verdict of a load that wrote part of the dataset, and says what it did not write', async () => {
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      verdict: {
        status: 'partial',
        checks: [
          { name: 'counts', passed: true, detail: 'All object counts match the counting contract' },
          { name: 'load', passed: false, detail: '1 record(s) not loaded' },
        ],
        attempts: 2,
        measuredAt: '2026-08-01T11:05:00Z',
      },
    });
    render(<FrozenPage />);
    await loadTabShown();
    const result = screen.getByTestId('frozen-verify-result');
    expect(within(result).getByText('Partial')).toBeDefined();
    expect(within(result).getByText('1 record(s) not loaded')).toBeDefined();
  });

  it('says what each check of a load found in the language of the panel', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      useFrozenStore.setState({
        tab: 'load',
        status: statusFixture(),
        verdict: {
          status: 'failed',
          checks: [
            {
              name: 'counts',
              passed: false,
              detail: 'Count mismatches — Account: expected 3, got 2; Contact: expected 10, got 9',
            },
            {
              name: 'load',
              passed: false,
              detail:
                '258 record(s) not loaded: 128 refused by the target org, 130 held back for a ' +
                'parent the target org refused. Objects the load wrote none of — Account (3 not ' +
                'loaded), Contract (125 not loaded); Objects it wrote part of — Contact (130 of ' +
                '140 not loaded); 1 record(s) not loadable, as the simulation said — SlaProcess (1)',
            },
          ],
          attempts: 2,
          measuredAt: '2026-08-01T11:05:00Z',
        },
      });
      render(<FrozenPage />);
      await waitFor(() => expect(screen.getByTestId('frozen-verify-result')).toBeDefined());
      const result = screen.getByTestId('frozen-verify-result');
      await waitFor(() =>
        expect(result.textContent).toContain(
          "Des nombres d'enregistrements diffèrent : Account (3 attendus, 2 trouvés) ; Contact " +
            '(10 attendus, 9 trouvés)',
        ),
      );
      expect(result.textContent).toContain(
        "258 enregistrements n'ont pas été chargés : 128 refusés par l'org cible ; 130 retenus " +
          "à cause d'un parent que l'org cible a refusé. Objets dont le chargement n'a rien " +
          'écrit : Account (non chargés : 3) ; Contract (non chargés : 125). Objets dont il ' +
          "n'a écrit qu'une partie : Contact (non chargés : 130 sur 140). 1 enregistrement ne " +
          "pouvait pas être chargé, comme la simulation l'avait dit : SlaProcess (1).",
      );
      expect(result.textContent).not.toMatch(/not loaded|expected/);
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('says under a verdict that could not be written into the manifest why, and that it holds', async () => {
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      verdict: {
        status: 'passed',
        checks: [{ name: 'counts', passed: true, detail: 'All object counts match' }],
        attempts: 2,
        measuredAt: '2026-08-01T11:05:00Z',
        manifestNotWritten: 'EROFS: read-only file system',
      },
    });
    render(<FrozenPage />);
    await loadTabShown();
    const result = screen.getByTestId('frozen-verify-result');
    expect(within(result).getByText('Passed')).toBeDefined();
    expect(within(result).getByTestId('frozen-verify-manifest-not-written').textContent).toBe(
      "This verdict holds, but it could not be written into the dataset's manifest: EROFS: " +
        'read-only file system. Once the manifest can be written, Verify again to keep it there.',
    );
  });

  it('gives a check that was not made a pill of its own, neither passed nor failed, and says no verdict passed over it', async () => {
    useFrozenStore.setState({
      tab: 'load',
      status: statusFixture(),
      verdict: {
        status: 'passed',
        checks: [
          { name: 'counts', passed: true, detail: 'All object counts match the counting contract' },
          { name: 'presence', passed: true, notChecked: true, detail: 'The dataset is gone' },
        ],
        attempts: 2,
        measuredAt: '2026-08-01T11:05:00Z',
      },
    });
    render(<FrozenPage />);
    await loadTabShown();
    const result = screen.getByTestId('frozen-verify-result');

    expect(within(result).getByText('Not fully checked').className).toBe(
      within(result).getByText('Not checked').className,
    );
    expect(within(result).queryByText('Passed')).toBeNull();
    expect(within(result).getAllByText('PASS')).toHaveLength(1);
    expect(within(result).queryByText('FAIL')).toBeNull();
  });

  describe('last verification', () => {
    // Kept as one verdict whichever org was verified, the strip showed the
    // verdict of the org verified last beside another picked as the target.
    beforeEach(() => {
      mockOrgState = {
        orgs: [
          { id: 'org-1', alias: 'Dev', status: 'connected', orgType: 'Sandbox', tags: [] },
          { id: 'org-2', alias: 'QA', status: 'connected', orgType: 'Sandbox', tags: [] },
          { id: 'org-3', alias: 'UAT', status: 'connected', orgType: 'Sandbox', tags: [] },
        ],
        selectedOrgId: 'org-1',
      };
      useFrozenStore.setState({
        status: statusFixture({
          lastVerifies: [
            { orgId: 'org-1', status: 'passed', measuredAt: '2026-08-01T11:05:00Z' },
            { orgId: 'org-2', status: 'failed', measuredAt: '2026-08-01T12:05:00Z' },
          ],
        }),
      });
    });

    /** The strip's card of the last verification. */
    function lastVerifyCard(): HTMLElement {
      const card = within(screen.getByTestId('frozen-status-strip'))
        .getAllByTestId('kpi-card')
        .find((element) => element.textContent?.includes('Last verification'));
      if (!card) throw new Error('no last verification card');
      return card;
    }

    // The Load tab no longer takes the side panel's org for its target —
    // the dataset's source as often as not: until one is picked, the latest
    // verification, of whichever org, named.
    it('shows the latest, named, as long as no target is picked', () => {
      render(<FrozenPage />);

      expect(within(lastVerifyCard()).getByTestId('kpi-value').textContent).toBe('Failed');
      expect(within(lastVerifyCard()).getByTestId('kpi-subtitle').textContent).toBe('QA');
    });

    it('says not fully checked, not passed, a verification that did not make every check', () => {
      useFrozenStore.setState({
        status: statusFixture({
          lastVerifies: [
            {
              orgId: 'org-2',
              status: 'passed',
              measuredAt: '2026-08-01T12:05:00Z',
              notChecked: true,
            },
          ],
        }),
      });
      render(<FrozenPage />);

      expect(within(lastVerifyCard()).getByTestId('kpi-value').textContent).toBe(
        'Not fully checked',
      );
    });

    it('gives no verdict of a load a removal took since, says when, and shows first one that still holds', () => {
      const removed = {
        orgId: 'org-2',
        status: 'passed' as const,
        measuredAt: '2026-08-01T12:05:00Z',
        loadRemovedAt: '2026-08-03T12:00:00Z',
      };
      useFrozenStore.setState({ status: statusFixture({ lastVerifies: [removed] }) });
      const { rerender } = render(<FrozenPage />);

      expect(within(lastVerifyCard()).getByTestId('kpi-value').textContent).toBe('—');
      expect(within(lastVerifyCard()).getByTestId('kpi-subtitle').textContent).toBe(
        'QA: records of the load verified were deleted on Aug 3, 2026',
      );

      act(() =>
        useFrozenStore.setState({
          status: statusFixture({
            lastVerifies: [
              removed,
              { orgId: 'org-1', status: 'failed', measuredAt: '2026-08-01T11:05:00Z' },
            ],
          }),
        }),
      );
      rerender(<FrozenPage />);

      expect(within(lastVerifyCard()).getByTestId('kpi-value').textContent).toBe('Failed');
      expect(within(lastVerifyCard()).getByTestId('kpi-subtitle').textContent).toBe('Dev');
    });

    it('gives no verdict of a load another one replaced since, and says when that one began', () => {
      useFrozenStore.setState({
        status: statusFixture({
          lastVerifies: [
            {
              orgId: 'org-2',
              status: 'passed',
              measuredAt: '2026-08-01T12:05:00Z',
              loadedSince: '2026-08-04T12:00:00Z',
            },
          ],
        }),
      });
      render(<FrozenPage />);

      expect(within(lastVerifyCard()).getByTestId('kpi-value').textContent).toBe('—');
      expect(within(lastVerifyCard()).getByTestId('kpi-subtitle').textContent).toBe(
        'QA: another load began since, on Aug 4, 2026',
      );
    });

    it('names a load that stopped before its end as the page opens, before any target is picked', () => {
      useFrozenStore.setState({
        status: statusFixture({
          loadsCutShort: [
            {
              orgId: 'org-2',
              startedAt: '2026-08-04T09:00:00',
              loadedAt: '2026-08-04T09:00:05',
              call: { objectApiName: 'Contact', rows: 150 },
            },
          ],
        }),
      });
      render(<FrozenPage />);

      expect(screen.getByTestId('frozen-load-cut-short-org-2').textContent).toContain(
        'The load into QA begun on 2026-08-04 09:00 stopped before its end, during a call of 150 Contact rows.',
      );
    });

    it("shows the target's once one is picked in the Load tab, and none for an org never verified", async () => {
      render(<FrozenPage />);
      fireEvent.click(screen.getByTestId('page-tab-load'));
      await loadTabShown();

      fireEvent.click(screen.getByTestId('frozen-load-target'));
      fireEvent.click(screen.getByTestId('frozen-load-target-option-org-2'));

      expect(within(lastVerifyCard()).getByTestId('kpi-value').textContent).toBe('Failed');
      expect(within(lastVerifyCard()).getByTestId('kpi-subtitle').textContent).toBe('QA');

      fireEvent.click(screen.getByTestId('frozen-load-target'));
      fireEvent.click(screen.getByTestId('frozen-load-target-option-org-3'));

      expect(within(lastVerifyCard()).getByTestId('kpi-value').textContent).toBe('—');
      expect(within(lastVerifyCard()).getByTestId('kpi-subtitle').textContent).toBe('UAT');
    });

    it('keeps the target picked when the Load tab is left and shown again', async () => {
      useFrozenStore.setState({
        status: statusFixture({
          lastLoad: { status: 'completed', orgId: 'org-2', at: '2026-08-01T12:00:00Z' },
          lastLoads: [{ status: 'completed', orgId: 'org-2', at: '2026-08-01T12:00:00Z' }],
          lastVerifies: [{ orgId: 'org-2', status: 'failed', measuredAt: '2026-08-01T12:05:00Z' }],
        }),
      });
      render(<FrozenPage />);
      fireEvent.click(screen.getByTestId('page-tab-load'));
      await loadTabShown();
      fireEvent.click(screen.getByTestId('frozen-load-target'));
      fireEvent.click(screen.getByTestId('frozen-load-target-option-org-2'));

      fireEvent.click(screen.getByTestId('page-tab-extract'));
      expect(within(lastVerifyCard()).getByTestId('kpi-value').textContent).toBe('Failed');
      fireEvent.click(screen.getByTestId('page-tab-load'));

      fireEvent.click(screen.getByTestId('frozen-verify-run'));
      expect(mockMutate).toHaveBeenCalledWith('frozen:verify', { targetOrgId: 'org-2' });
    });

    it('offers Verify only for a target a load went into, and says why not for the others', async () => {
      // Offered once a load went into any org, Verify on the selected org,
      // which none went into, ended in NO_LOAD.
      useFrozenStore.setState({
        status: statusFixture({
          lastLoad: { status: 'completed', orgId: 'org-2', at: '2026-08-01T12:00:00Z' },
          lastLoads: [{ status: 'completed', orgId: 'org-2', at: '2026-08-01T12:00:00Z' }],
        }),
      });
      const { unmount } = render(<FrozenPage />);
      fireEvent.click(screen.getByTestId('page-tab-load'));
      const verifyButton = (): HTMLElement => screen.getByTestId('frozen-verify-run');
      // No target yet: nothing to verify.
      expect(verifyButton().getAttribute('aria-disabled')).toBe('true');
      fireEvent.click(screen.getByTestId('frozen-load-target'));
      fireEvent.click(screen.getByTestId('frozen-load-target-option-org-3'));

      expect(verifyButton().getAttribute('aria-disabled')).toBe('true');
      expect(screen.getByTestId('frozen-verify-no-load').textContent).toBe(
        'No load into UAT is recorded: load the dataset into it before verifying it.',
      );
      expect(verifyButton().getAttribute('aria-describedby')).toBe('frozen-verify-no-load');
      fireEvent.click(verifyButton());
      expect(mockMutate).not.toHaveBeenCalledWith('frozen:verify', expect.anything());

      fireEvent.click(screen.getByTestId('frozen-load-target'));
      fireEvent.click(screen.getByTestId('frozen-load-target-option-org-2'));

      expect(verifyButton().getAttribute('aria-disabled')).toBeNull();
      expect(screen.queryByTestId('frozen-verify-no-load')).toBeNull();
      fireEvent.click(verifyButton());
      expect(mockMutate).toHaveBeenCalledWith('frozen:verify', { targetOrgId: 'org-2' });

      fireEvent.click(screen.getByTestId('frozen-load-target'));
      fireEvent.click(screen.getByTestId('frozen-load-target-option-org-3'));
      unmount();

      i18n.addResourceBundle('fr', 'translation', fr, true, true);
      await i18n.changeLanguage('fr');
      try {
        render(<FrozenPage />);
        expect(verifyButton().getAttribute('aria-disabled')).toBe('true');
        expect(screen.getByTestId('frozen-verify-no-load').textContent).toBe(
          fr.frozen.verify.noLoad.replace('{{org}}', 'UAT'),
        );
      } finally {
        await i18n.changeLanguage('en');
      }
    });
  });

  describe('the status strip', () => {
    /** Each card's label, in the order the strip shows them. */
    function cardLabels(): string[] {
      return within(screen.getByTestId('frozen-status-strip'))
        .getAllByTestId('kpi-card')
        .map((card) => card.querySelector('.font-medium')?.textContent ?? '');
    }

    // The salt, which a load never needs, led the strip, and the date the
    // dataset was frozen was an ISO string under the Extract tab alone. The
    // salt is now with the extraction that makes it, under the Extract tab.
    it('leads with the dataset and its date as the panel writes dates, and leaves the salt to Extract', () => {
      useFrozenStore.setState({ status: statusFixture() });
      render(<FrozenPage />);
      expect(cardLabels()).toEqual([
        'Frozen dataset',
        'Root records selected',
        'Last verification',
      ]);
      expect(screen.getByTestId('frozen-status-strip').textContent).not.toContain('abc123def456');
      const dataset = within(screen.getByTestId('frozen-status-strip')).getAllByTestId(
        'kpi-card',
      )[0];
      const day = new Intl.DateTimeFormat('en-US', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      }).format(new Date('2026-08-01T10:00:00Z'));
      expect(within(dataset).getByTestId('kpi-subtitle').textContent).toBe(
        `42 records, frozen on ${day}`,
      );
      expect(screen.getByTestId('frozen-page').textContent).not.toContain('2026-08-01T10:00:00Z');
    });

    // Under 1024 pixels the third card sat alone at half width on a second
    // row, a hole beside it, in the split editor of 480 to 640 pixels above
    // all. Three columns from 640 pixels cut German's "Fehlgeschlagen", 211
    // pixels, in cards of 195 to 215 (Chromium, 05/12): they start at 768,
    // where it fits, and below it the third card takes the second row whole.
    it('lays its three cards out with no hole: three columns from 768 pixels, the third card a row of its own below', () => {
      useFrozenStore.setState({ status: statusFixture() });
      render(<FrozenPage />);
      const strip = screen.getByTestId('frozen-status-strip');
      expect(strip.className.split(/\s+/)).toEqual(
        expect.arrayContaining(['grid-cols-2', 'md:grid-cols-3']),
      );
      const cards = within(strip).getAllByTestId('kpi-card');
      expect(cards.map((card) => card.className.split(/\s+/).includes('col-span-2'))).toEqual([
        false,
        false,
        true,
      ]);
      expect(cards[2].className.split(/\s+/)).toContain('md:col-span-1');
    });

    it('says the date in the language the panel is set to', async () => {
      useFrozenStore.setState({ status: statusFixture() });
      i18n.addResourceBundle('fr', 'translation', fr, true, true);
      await i18n.changeLanguage('fr');
      try {
        render(<FrozenPage />);
        const dataset = within(screen.getByTestId('frozen-status-strip')).getAllByTestId(
          'kpi-card',
        )[0];
        expect(within(dataset).getByTestId('kpi-subtitle').textContent).toBe(
          '42 enregistrements, figés le 1 août 2026',
        );
      } finally {
        await i18n.changeLanguage('en');
      }
    });
  });

  describe('salt fingerprint', () => {
    it('warns when the salt in the environment is not the one the dataset was built with', () => {
      // The page showed only the environment's fingerprint and never compared
      // it with the dataset's. A load replays the files as they are and never
      // reads the salt: the next extraction is what the other salt changes.
      useFrozenStore.setState({
        status: statusFixture({ salt: { present: true, fingerprint: '0123456789ab' } }),
      });
      render(<FrozenPage />);

      const warning = screen.getByTestId('frozen-salt-mismatch').textContent ?? '';
      expect(warning).toContain('0123456789ab');
      expect(warning).toContain('abc123def456');
      expect(warning).toMatch(/extraction/i);
      expect(warning).not.toMatch(/\bload/i);
    });

    it('says nothing when the two fingerprints match', () => {
      useFrozenStore.setState({ status: statusFixture() });
      render(<FrozenPage />);

      expect(screen.queryByTestId('frozen-salt-mismatch')).toBeNull();
    });

    it('says on both tabs that a dataset frozen by an earlier version holds real addresses, and to extract it again', () => {
      const { manifest } = statusFixture();
      useFrozenStore.setState({
        status: statusFixture({
          manifest: {
            ...manifest!,
            contactPointsKept: [
              { field: 'EmailMessage.ValidatedFromAddress', kind: 'email', values: 12 },
            ],
          },
        }),
      });
      const { unmount } = render(<FrozenPage />);

      const note = screen.getByTestId('frozen-contact-points-kept');
      expect(note.textContent).toContain('EmailMessage.ValidatedFromAddress (12)');
      expect(note.textContent).toMatch(/Extract it again, and replace the copies already shared/);
      expect(
        note.compareDocumentPosition(screen.getByTestId('page-tabs')) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      unmount();

      useFrozenStore.setState({ status: statusFixture() });
      render(<FrozenPage />);
      expect(screen.queryByTestId('frozen-contact-points-kept')).toBeNull();
      expect(screen.queryByTestId('frozen-contact-points-unread')).toBeNull();
    });

    it('says which files of such a dataset could not be read, that they may hold some, and what to do', () => {
      const { manifest } = statusFixture();
      useFrozenStore.setState({
        status: statusFixture({
          manifest: { ...manifest!, contactPointsUnread: ['Case', 'EmailMessage'] },
        }),
      });
      render(<FrozenPage />);

      const note = screen.getByTestId('frozen-contact-points-unread').textContent;
      expect(note).toContain('could not be read: Case, EmailMessage.');
      expect(note).toContain('may have kept real email addresses or phone numbers there');
      expect(note).toContain('or extract the dataset again, before you share it');
      expect(screen.queryByTestId('frozen-contact-points-kept')).toBeNull();
    });

    it('says a salt is made on the first extraction, and where the one in use is kept', () => {
      // "Salt missing", in warning colours, until an environment variable
      // was set before VS Code started: there was no way to fix it here.
      useFrozenStore.setState({ status: statusFixture({ salt: { present: false } }) });
      const { unmount } = render(<FrozenPage />);
      const details = screen.getByTestId('frozen-salt-details').textContent ?? '';
      expect(details).toContain('None yet');
      expect(details).toContain('Made and kept on the first extraction');
      expect(details).not.toMatch(/missing/i);
      unmount();

      useFrozenStore.setState({
        status: statusFixture({
          salt: { present: true, fingerprint: 'abc123def456', source: 'secretStorage' },
        }),
      });
      const kept = render(<FrozenPage />);
      expect(screen.getByTestId('frozen-salt-details').textContent).toContain(
        "Kept in VS Code's secret storage",
      );
      kept.unmount();

      useFrozenStore.setState({
        status: statusFixture({
          salt: { present: true, fingerprint: 'abc123def456', source: 'environment' },
        }),
      });
      render(<FrozenPage />);
      expect(screen.getByTestId('frozen-salt-details').textContent).toContain(
        'From SANDFORGE_FROZEN_SALT',
      );
    });

    // The fingerprint led the page's first screen, before anything of what
    // to do: it is the extraction's, folded under it, and named on its fold.
    it("folds the fingerprint into Extract's details, named on the fold, the mismatch kept above the tabs", () => {
      useFrozenStore.setState({
        status: statusFixture({ salt: { present: true, fingerprint: '0123456789ab' } }),
      });
      render(<FrozenPage />);

      const details = screen.getByTestId('frozen-salt-details') as HTMLDetailsElement;
      expect(details.tagName).toBe('DETAILS');
      expect(details.open).toBe(false);
      expect(within(details).getByTestId('frozen-salt-fingerprint').textContent).toBe(
        '0123456789ab',
      );
      expect(details.querySelector('summary')?.textContent).toContain('Salt fingerprint');
      // Folded: where it comes from. Not folded: how a teammate's is taken.
      expect(within(details).getByTestId('frozen-salt-source')).not.toBeVisible();
      expect(within(details).queryByTestId('frozen-salt-hint')).toBeNull();
      expect(
        within(screen.getByTestId('frozen-extract-tab')).getByTestId('frozen-salt-details'),
      ).toBe(details);

      // The mismatch is said above the tabs, on both.
      const mismatch = screen.getByTestId('frozen-salt-mismatch');
      expect(
        mismatch.compareDocumentPosition(screen.getByTestId('page-tabs')) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it('names no salt on the fold before the status is read', () => {
      render(<FrozenPage />);
      expect(screen.queryByTestId('frozen-salt-fingerprint')).toBeNull();
      expect(screen.getByTestId('frozen-salt-details').textContent).not.toContain('None yet');
    });

    it('says nothing when there is no salt or no dataset to compare', () => {
      useFrozenStore.setState({
        status: statusFixture({ salt: { present: false }, manifest: null }),
      });
      render(<FrozenPage />);

      expect(screen.queryByTestId('frozen-salt-mismatch')).toBeNull();
    });
  });
});

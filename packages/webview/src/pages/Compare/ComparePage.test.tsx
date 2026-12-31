import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, within } from '@testing-library/react';
import '../../i18n';
import { useOrgStore } from '../../stores/useOrgStore';
import { useAppStore } from '../../stores/useAppStore';
import { useNotificationStore } from '../../stores/useNotificationStore';
import { offerReconnect } from '../../bridge/offerReconnect';
import { handlerErrorWords } from '../../hooks/useMessageResponse';
import { OrgSafetyTier } from '@sandforge/shared';
import type { SalesforceOrg } from '@sandforge/shared';
import { ComparePage } from './ComparePage';

/* ------------------------------------------------------------------ */
/* Mock bridge hooks                                                   */
/* ------------------------------------------------------------------ */
const mockCompareMutate = vi.fn();
const mockCompareReset = vi.fn();

/** Mutable mutation state for compare:execute. */
let mockCompareMutationState = {
  mutate: mockCompareMutate,
  data: null as Record<string, unknown> | null,
  loading: false,
  error: null as string | null,
  reset: mockCompareReset,
};

/**
 * Per-request-type query payloads, keyed exactly as the tab asks for them.
 *
 * This used to be a blanket `{ data: null }` for every type, which is why the
 * Permissions, Snapshots and Drift tabs could ship reading a shape the
 * extension has never sent: no test ever put a real response through them.
 * Anything left unset here still resolves to `null`, so the tabs' "nothing
 * came back" branches stay covered too.
 */
const mockQueryData: Record<string, unknown> = {};

/** Each query a render asked for: its channel, its payload, and whether it was held back. */
const mockQueryCalls: Array<{ type: string; payload: unknown; skip: boolean }> = [];

vi.mock('../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: (type: string, payload: unknown, options?: { skip?: boolean }) => {
    mockQueryCalls.push({ type, payload, skip: options?.skip ?? false });
    return {
      data: mockQueryData[type] ?? null,
      loading: false,
      error: null,
      refetch: vi.fn(),
    };
  },
}));

/** The channels Org overview reads, each sent with the two orgs alone. */
const OVERVIEW_CHANNELS = ['compare:snapshots', 'compare:permissions', 'compare:drift'];

/** What `compare:permissions` posts: names split three ways, never a CRUD grid. */
const PERMISSIONS_ENVELOPE = {
  permissions: {
    permissionSets: {
      sourceOnly: [{ name: 'Sales_Admin', label: 'Sales Admin' }],
      targetOnly: [],
      shared: [{ name: 'Support_Agent', label: 'Support Agent' }],
    },
    profiles: {
      sourceOnly: [],
      targetOnly: [{ name: 'Read Only' }],
      shared: [{ name: 'System Administrator' }],
    },
  },
};

/** What `compare:snapshots` posts: one capture of both orgs, taken now. */
const SNAPSHOT_ENVELOPE = {
  snapshot: {
    source: {
      orgId: 'org-1',
      totalObjects: 812,
      customObjects: 44,
      standardObjects: 768,
      queryableObjects: 790,
    },
    target: {
      orgId: 'org-2',
      totalObjects: 806,
      customObjects: 41,
      standardObjects: 765,
      queryableObjects: 784,
    },
    diff: { sourceOnly: ['Legacy__c'], targetOnly: [], sharedCount: 805 },
    capturedAt: '2026-09-10T09:05:00.000Z',
  },
};

/** What `compare:drift` posts: five Organization fields, read off both orgs. */
const DRIFT_ENVELOPE = {
  drift: {
    items: [
      {
        setting: 'Organization.DefaultLocaleSidKey',
        sourceValue: 'fr_FR',
        targetValue: 'en_US',
        status: 'drift',
      },
      {
        setting: 'Organization.TimeZoneSidKey',
        sourceValue: 'Europe/Paris',
        targetValue: 'Europe/Paris',
        status: 'match',
      },
    ],
    totalChecked: 2,
    driftCount: 1,
    matchCount: 1,
    missingCount: 0,
    detectedAt: '2026-09-10T09:06:00.000Z',
  },
};

/** What a comparison that read every component both orgs hold says it read. */
const COMPARED_EVERYTHING = {
  compared: 92,
  notCompared: { unreadable: 0, read_failed: 0, over_budget: 0 },
  budget: { components: 500, seconds: 90 },
};

/** A `CompareResult` complete enough to unlock the results tabs. */
const RESULT_WITH_TABS = {
  configId: 'cfg-1',
  sourceOrgId: 'org-1',
  targetOrgId: 'org-2',
  mode: 'metadata',
  summary: {
    totalItems: 100,
    added: 5,
    removed: 3,
    modified: 10,
    unchanged: 82,
    notCompared: 0,
    byType: {},
  },
  content: COMPARED_EVERYTHING,
  diffs: [
    {
      componentType: 'ApexClass',
      fullName: 'TestClass',
      status: 'modified',
      sourceValue: 'v1',
      targetValue: 'v2',
      severity: 'warning',
      deployable: true,
    },
  ],
  timestamp: '2024-01-01T12:00:00Z',
  duration: 5000,
};

vi.mock('../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: (type: string) => {
    if (type === 'compare:execute') {
      return mockCompareMutationState;
    }
    return { mutate: vi.fn(), data: null, loading: false, error: null, reset: vi.fn() };
  },
}));

const twoOrgs: SalesforceOrg[] = [
  {
    id: 'org-1',
    alias: 'Dev',
    username: 'dev@test.com',
    instanceUrl: 'https://dev.salesforce.com',
    orgId: 'oid-1',
    orgType: 'Sandbox' as const,
    authMethod: 'oauth_web' as const,
    safetyTier: OrgSafetyTier.LOW,
    appearance: { color: '#0070d2', icon: 'cloud', position: 0 },
    metadata: { apiVersion: '59.0', edition: 'Developer Edition' },
    status: 'connected' as const,
    lastConnected: '2024-01-01T00:00:00Z',
    tags: [],
  },
  {
    id: 'org-2',
    alias: 'Prod',
    username: 'prod@test.com',
    instanceUrl: 'https://prod.salesforce.com',
    orgId: 'oid-2',
    orgType: 'Production' as const,
    authMethod: 'oauth_web' as const,
    safetyTier: OrgSafetyTier.CRITICAL,
    appearance: { color: '#c23934', icon: 'cloud', position: 1 },
    metadata: { apiVersion: '59.0', edition: 'Enterprise Edition' },
    status: 'connected' as const,
    lastConnected: '2024-01-01T00:00:00Z',
    tags: [],
  },
];

describe('ComparePage', () => {
  beforeEach(() => {
    useOrgStore.setState({ orgs: twoOrgs, selectedOrgId: null });
    mockCompareMutate.mockClear();
    mockCompareReset.mockClear();
    // Reset to default idle state
    mockCompareMutationState = {
      mutate: mockCompareMutate,
      data: null,
      loading: false,
      error: null,
      reset: mockCompareReset,
    };
    for (const key of Object.keys(mockQueryData)) delete mockQueryData[key];
    mockQueryCalls.length = 0;
    useAppStore.setState({ navigationIntent: null });
  });

  it('should show empty state with fewer than 2 orgs', () => {
    useOrgStore.setState({ orgs: [twoOrgs[0]] });
    render(<ComparePage />);
    expect(screen.getByTestId('empty-state')).toBeDefined();
    expect(screen.getByTestId('illustration-compare')).toBeDefined();
    // Named and described as the launcher names and describes Compare.
    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('Compare Org');
    expect(
      screen.getByText("Compare two orgs' metadata and settings, and deploy what differs"),
    ).toBeDefined();
    expect(screen.getByTestId('empty-action-button').textContent).toBe('Connect an org');
    // It promised permissions and drift, which the page does not compare.
    expect(screen.getByTestId('empty-state').textContent).not.toMatch(/drift|permission/i);
  });

  it('should prompt for a second org in the empty state when exactly one org exists', () => {
    useOrgStore.setState({ orgs: [twoOrgs[0]] });
    render(<ComparePage />);
    expect(screen.getByTestId('empty-step-0').textContent).toContain(
      'Connect a second org: import it from the Salesforce CLI or log in with your browser',
    );
    expect(screen.getByTestId('empty-step-1').textContent).toContain('Pick source and target orgs');
  });

  it('should render the compare page', () => {
    render(<ComparePage />);
    expect(screen.getByTestId('compare-page')).toBeDefined();
  });

  it('heads the page with the name and the phrase the launcher gives Compare', () => {
    render(<ComparePage />);
    const header = screen.getByTestId('page-header');
    expect(within(header).getByRole('heading', { level: 1 }).textContent).toBe('Compare Org');
    expect(within(header).getByTestId('page-header-subtitle').textContent).toBe(
      "Compare two orgs' metadata and settings, and deploy what differs",
    );
  });

  it('should render org selector', () => {
    render(<ComparePage />);
    expect(screen.getByTestId('org-selector')).toBeDefined();
  });

  it('should render category selector', () => {
    render(<ComparePage />);
    expect(screen.getByTestId('category-selector')).toBeDefined();
  });

  it('should render run button', () => {
    render(<ComparePage />);
    expect(screen.getByTestId('run-compare-btn')).toBeDefined();
  });

  it('should disable run button when orgs not selected', () => {
    render(<ComparePage />);
    expect(screen.getByTestId('run-compare-btn').hasAttribute('disabled')).toBe(true);
  });

  it('should show no results message when no result', () => {
    render(<ComparePage />);
    // Said once, in the Differences tab: the header says what the page is for.
    expect(screen.getAllByText('No comparison results yet')).toHaveLength(1);
    expect(screen.getByTestId('compare-no-results').textContent).toBe('No comparison results yet');
  });

  it('does not say no comparison has run above the results of one', () => {
    // The header subtitle read "No comparison results yet" whatever the page showed.
    mockCompareMutationState = { ...mockCompareMutationState, data: RESULT_WITH_TABS };
    render(<ComparePage />);
    expect(screen.getByTestId('compare-summary')).toBeDefined();
    expect(screen.queryByText('No comparison results yet')).toBeNull();
  });

  it('says nothing differs in the diff tab when a comparison found no difference', () => {
    mockCompareMutationState = {
      ...mockCompareMutationState,
      data: {
        ...RESULT_WITH_TABS,
        summary: { ...RESULT_WITH_TABS.summary, added: 0, removed: 0, modified: 0 },
        diffs: [
          {
            componentType: 'ApexClass',
            fullName: 'TestClass',
            status: 'unchanged',
            severity: 'info',
            deployable: false,
          },
        ],
      },
    };
    render(<ComparePage />);
    expect(screen.getByTestId('no-diffs').textContent).toMatch(/^Nothing differs/);
    expect(screen.queryByText('No comparison results yet')).toBeNull();
  });

  /** Pick two orgs and a category, as the Run button requires. */
  function readyToRun(): void {
    fireEvent.change(screen.getByLabelText('Source Org'), { target: { value: 'org-1' } });
    fireEvent.change(screen.getByLabelText('Target Org'), { target: { value: 'org-2' } });
    fireEvent.click(screen.getByTestId('cat-ApexClass'));
  }

  /** Pick two orgs, all Org overview needs, and open it. */
  function openOverview(): void {
    fireEvent.change(screen.getByLabelText('Source Org'), { target: { value: 'org-1' } });
    fireEvent.change(screen.getByLabelText('Target Org'), { target: { value: 'org-2' } });
    fireEvent.click(screen.getByTestId('page-tab-overview'));
  }

  it('picks the two orgs in the ribbon, which names each once, as a source and a target: it writes nothing', () => {
    // The pickers sat over a ribbon that named both orgs again once picked.
    render(<ComparePage />);
    const ribbon = screen.getByTestId('org-ribbon');
    const source = screen.getByLabelText('Source Org');
    const target = screen.getByLabelText('Target Org');
    expect(ribbon.contains(source)).toBe(true);
    expect(screen.getByTestId('org-ribbon-target').contains(target)).toBe(true);

    fireEvent.change(source, { target: { value: 'org-1' } });
    fireEvent.change(target, { target: { value: 'org-2' } });

    expect(screen.getAllByTestId('org-ribbon')).toHaveLength(1);
    // Each org is named by its picker alone: the ribbon draws no name beside it.
    expect(screen.queryByTestId('org-ribbon-source-name')).toBeNull();
    expect(screen.queryByTestId('org-ribbon-target-name')).toBeNull();
    expect(screen.getByTestId('org-ribbon-source-url').textContent).toBe('dev.salesforce.com');
    expect(ribbon.textContent).not.toContain('Written into');
  });

  it('says under Run Comparison what it waits for: two different orgs, then a category', () => {
    // Categories start at none, so the button stayed off once two orgs were
    // picked, with nothing near it to say why.
    render(<ComparePage />);
    const run = screen.getByTestId('run-compare-btn');
    const needs = (): string | null =>
      screen.queryByTestId('compare-run-needs')?.textContent ?? null;

    expect(needs()).toBe('Pick a source and a different target org');
    expect(run.getAttribute('aria-describedby')).toBe(screen.getByTestId('compare-run-needs').id);

    fireEvent.change(screen.getByLabelText('Source Org'), { target: { value: 'org-1' } });
    fireEvent.change(screen.getByLabelText('Target Org'), { target: { value: 'org-1' } });
    expect(needs()).toBe('Pick a source and a different target org');

    fireEvent.change(screen.getByLabelText('Target Org'), { target: { value: 'org-2' } });
    expect(needs()).toBe('Pick at least one category');
    expect(run.hasAttribute('disabled')).toBe(true);

    fireEvent.click(screen.getByTestId('cat-ApexClass'));
    expect(needs()).toBeNull();
    expect(run.hasAttribute('disabled')).toBe(false);
    expect(run.hasAttribute('aria-describedby')).toBe(false);
  });

  it('says a picked org this machine no longer holds, shows no other in its picker, and runs nothing', () => {
    // Disconnected from the Organizations panel while Compare kept it picked:
    // the picker showed the first org left, Run stayed on and sent the old id.
    const third: SalesforceOrg = {
      ...twoOrgs[0]!,
      id: 'org-3',
      alias: 'QA',
      username: 'qa@test.com',
      orgId: 'oid-3',
    };
    useOrgStore.setState({ orgs: [...twoOrgs, third] });
    render(<ComparePage />);
    readyToRun();
    expect(screen.getByTestId('run-compare-btn').hasAttribute('disabled')).toBe(false);

    act(() => {
      useOrgStore.setState({ orgs: [twoOrgs[1]!, third] });
    });

    const source = screen.getByLabelText('Source Org') as HTMLSelectElement;
    expect(source.value).toBe('');
    expect(screen.getByTestId('org-ribbon-source-not-held').textContent).toBe(
      'An org this machine no longer holds',
    );
    expect(screen.getByTestId('org-ribbon-source-id').textContent).toBe('org-1');
    expect(screen.queryByTestId('org-ribbon-target-not-held')).toBeNull();
    const run = screen.getByTestId('run-compare-btn');
    expect(run.hasAttribute('disabled')).toBe(true);
    expect(screen.getByTestId('compare-run-needs').textContent).toBe(
      'Pick a source and a different target org',
    );
    fireEvent.click(run);
    expect(mockCompareMutate).not.toHaveBeenCalled();

    // Picked again, the org left first is a change like any other.
    fireEvent.change(source, { target: { value: 'org-3' } });
    expect(screen.queryByTestId('org-ribbon-source-not-held')).toBeNull();
    expect(run.hasAttribute('disabled')).toBe(false);
  });

  it('offers no Schema Advice, which compared nothing', () => {
    // It described four fixed objects of the source org in English, beside
    // Run Comparison.
    render(<ComparePage />);
    readyToRun();
    expect(screen.queryByTestId('schema-advice-btn')).toBeNull();
    expect(screen.queryByText(/schema advice/i)).toBeNull();
    expect(screen.getByTestId('page-header-actions').querySelectorAll('button')).toHaveLength(1);
  });

  it('names the section of both orgs’ live object lists Objects, not Snapshots', () => {
    // Beside Checkpoints, a newcomer took "Snapshots" for saved states.
    mockQueryData['compare:snapshots'] = SNAPSHOT_ENVELOPE;
    render(<ComparePage />);
    openOverview();
    expect(screen.getByRole('heading', { name: 'Objects' })).toBeDefined();
    expect(screen.queryByText('Snapshots')).toBeNull();
  });

  it('compares what a managed package installed unless the box is unticked', () => {
    render(<ComparePage />);
    const box = screen.getByLabelText('Include managed package components') as HTMLInputElement;
    expect(box.checked).toBe(true);

    readyToRun();
    fireEvent.click(screen.getByTestId('run-compare-btn'));

    expect(mockCompareMutate).toHaveBeenCalledWith(
      expect.objectContaining({ types: ['ApexClass'], includeManaged: true }),
    );
  });

  it('asks the extension to leave managed package components out once the box is unticked', () => {
    render(<ComparePage />);
    readyToRun();
    fireEvent.click(screen.getByLabelText('Include managed package components'));
    fireEvent.click(screen.getByTestId('run-compare-btn'));

    expect(mockCompareMutate).toHaveBeenCalledWith(
      expect.objectContaining({ includeManaged: false }),
    );
  });

  it('should show summary when compare mutation returns data', () => {
    mockCompareMutationState = {
      mutate: mockCompareMutate,
      data: {
        configId: 'cfg-1',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        mode: 'metadata',
        summary: {
          totalItems: 100,
          added: 5,
          removed: 3,
          modified: 10,
          unchanged: 82,
          notCompared: 0,
          byType: {},
        },
        content: COMPARED_EVERYTHING,
        diffs: [
          {
            componentType: 'ApexClass',
            fullName: 'TestClass',
            status: 'modified',
            sourceValue: 'v1',
            targetValue: 'v2',
            severity: 'warning',
            deployable: true,
          },
        ],
        timestamp: '2024-01-01T12:00:00Z',
        duration: 5000,
      },
      loading: false,
      error: null,
      reset: mockCompareReset,
    };
    render(<ComparePage />);

    expect(screen.getByTestId('compare-summary')).toBeDefined();
    expect(screen.getByText(/\+3 only in the source/)).toBeDefined();
    expect(screen.getByText(/-5 only in the target/)).toBeDefined();
  });

  it('counts as a deployment reads them: what only the source holds first, in green, under a plus', () => {
    // `removed` is only in the source, and a deployment creates it: the bar
    // wrote it in red under a minus, as "removed", and what only the target
    // holds in green under a plus, as "added".
    mockCompareMutationState = {
      mutate: mockCompareMutate,
      data: {
        configId: 'cmp-1',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        mode: 'metadata',
        summary: {
          totalItems: 12,
          added: 5,
          removed: 3,
          modified: 2,
          unchanged: 2,
          notCompared: 0,
          byType: {},
        },
        content: COMPARED_EVERYTHING,
        diffs: [],
        timestamp: '2024-01-01T12:00:00Z',
        duration: 5000,
      },
      loading: false,
      error: null,
      reset: mockCompareReset,
    };
    render(<ComparePage />);

    const counts = Array.from(screen.getByTestId('compare-summary').children).map((span) => [
      span.textContent,
      span.className,
    ]);
    expect(counts.slice(0, 3)).toEqual([
      ['+3 only in the source', 'text-status-success'],
      ['-5 only in the target', 'text-status-error'],
      ['~2 modified', 'text-status-warning'],
    ]);
    expect(screen.getByTestId('compare-change-legend').textContent).toBe(
      'Only in the source (+): a deployment creates it in the target. ' +
        'Only in the target (-): a deployment leaves it there, since SandForge deploys no deletion. ' +
        'Modified (~): a deployment replaces what the target holds.',
    );
  });

  it('offers three tabs before any comparison has run: Differences, Deploy from Diff beside it, and Org overview', () => {
    // Five tabs waited behind a diff, Deploy last, while three of them read
    // nothing but the two orgs.
    render(<ComparePage />);
    const tabs = within(screen.getByTestId('page-tabs')).getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      'Differences',
      'Deploy from Diff',
      'Org overview',
    ]);
    expect(tabs.map((tab) => tab.getAttribute('data-testid'))).toEqual([
      'page-tab-diff',
      'page-tab-deploy',
      'page-tab-overview',
    ]);
    expect(screen.getByTestId('page-tab-diff').getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByTestId('page-tab-permissions')).toBeNull();
    expect(screen.queryByTestId('page-tab-drift')).toBeNull();
  });

  it('says on Deploy from Diff, before a comparison, that it deploys what one finds', () => {
    render(<ComparePage />);
    fireEvent.click(screen.getByTestId('page-tab-deploy'));
    expect(screen.getByTestId('compare-deploy-needs-run').textContent).toBe(
      'Deploy from Diff deploys what a comparison finds: pick categories, then click Run Comparison.',
    );
    expect(screen.queryByTestId('compare-deploy')).toBeNull();
    expect(screen.queryByTestId('compare-no-results')).toBeNull();
  });

  it('shows the comparison it runs from Org overview on Differences', () => {
    render(<ComparePage />);
    readyToRun();
    fireEvent.click(screen.getByTestId('page-tab-overview'));
    fireEvent.click(screen.getByTestId('run-compare-btn'));
    expect(mockCompareMutate).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('page-tab-diff').getAttribute('aria-selected')).toBe('true');
  });

  it('shows Org overview right under the two orgs it reads, before any comparison, the categories kept for Differences', () => {
    // Before a first run the eighteen categories stayed open above it, and
    // what it read began under them, about a thousand pixels down.
    render(<ComparePage />);
    fireEvent.change(screen.getByLabelText('Source Org'), { target: { value: 'org-1' } });
    fireEvent.change(screen.getByLabelText('Target Org'), { target: { value: 'org-2' } });
    fireEvent.click(screen.getByTestId('cat-ApexClass'));
    fireEvent.click(screen.getByTestId('page-tab-overview'));

    expect(screen.getByTestId('org-selector')).toBeDefined();
    expect(screen.queryByTestId('category-selector')).toBeNull();
    expect(screen.queryByTestId('compare-include-managed')).toBeNull();
    expect(screen.queryByTestId('compare-config-summary')).toBeNull();

    fireEvent.click(screen.getByTestId('page-tab-diff'));
    expect(screen.getByTestId('cat-ApexClass').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('compare-include-managed')).toBeDefined();
  });

  it('says on Org overview where the categories a comparison waits for are picked', () => {
    render(<ComparePage />);
    fireEvent.change(screen.getByLabelText('Source Org'), { target: { value: 'org-1' } });
    fireEvent.change(screen.getByLabelText('Target Org'), { target: { value: 'org-2' } });
    fireEvent.click(screen.getByTestId('page-tab-overview'));

    expect(screen.getByTestId('compare-run-needs').textContent).toBe(
      'Pick at least one category on Differences',
    );
    expect(screen.getByTestId('run-compare-btn')).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByTestId('page-tab-diff'));
    expect(screen.getByTestId('compare-run-needs').textContent).toBe('Pick at least one category');
  });

  it('keeps the risk score and the counts of a comparison on Differences, off Org overview', () => {
    mockCompareMutationState = { ...mockCompareMutationState, data: RESULT_WITH_TABS };
    render(<ComparePage />);
    expect(screen.getByTestId('risk-score-card')).toBeDefined();
    expect(screen.getByTestId('compare-summary')).toBeDefined();
    fireEvent.click(screen.getByTestId('page-tab-overview'));
    expect(screen.queryByTestId('risk-score-card')).toBeNull();
    expect(screen.queryByTestId('compare-summary')).toBeNull();
    expect(screen.queryByTestId('compare-coverage-compared')).toBeNull();
  });

  /* ---------------------------------------------------------------- */
  /* The configuration, folded once a comparison is in                  */
  /* ---------------------------------------------------------------- */

  it('folds the configuration to one line once a comparison is in, and Edit unfolds it on the source', () => {
    // The configuration stayed open above the result, and the tabs began
    // about 1,030 px down.
    const { rerender } = render(<ComparePage />);
    readyToRun();
    fireEvent.click(screen.getByTestId('run-compare-btn'));
    mockCompareMutationState = { ...mockCompareMutationState, data: RESULT_WITH_TABS };
    rerender(<ComparePage />);

    expect(screen.getByTestId('compare-config-summary-text').textContent).toBe(
      'Dev → Prod · 1 category',
    );
    expect(screen.queryByTestId('org-selector')).toBeNull();
    expect(screen.queryByTestId('category-selector')).toBeNull();
    expect(screen.queryByTestId('compare-include-managed')).toBeNull();
    const edit = screen.getByTestId('compare-config-edit');
    expect(edit.textContent).toBe('Edit');
    expect(edit.getAttribute('aria-describedby')).toBe(
      screen.getByTestId('compare-config-summary-text').id,
    );

    fireEvent.click(edit);
    expect(screen.getByTestId('org-selector')).toBeDefined();
    expect(screen.getByTestId('category-selector')).toBeDefined();
    expect(screen.queryByTestId('compare-config-summary')).toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText('Source Org'));
    // What it compared stays on screen while the configuration is edited.
    expect(screen.getByTestId('compare-summary')).toBeDefined();
  });

  it('says on the folded line that managed package components were left out', () => {
    const { rerender } = render(<ComparePage />);
    readyToRun();
    fireEvent.click(screen.getByLabelText('Include managed package components'));
    fireEvent.click(screen.getByTestId('run-compare-btn'));
    mockCompareMutationState = { ...mockCompareMutationState, data: RESULT_WITH_TABS };
    rerender(<ComparePage />);

    expect(screen.getByTestId('compare-config-summary-text').textContent).toBe(
      'Dev → Prod · 1 category · managed package components left out',
    );
  });

  it('unfolds the configuration when a folded org is no longer held, so the ribbon can say it', () => {
    const { rerender } = render(<ComparePage />);
    readyToRun();
    fireEvent.click(screen.getByTestId('run-compare-btn'));
    mockCompareMutationState = { ...mockCompareMutationState, data: RESULT_WITH_TABS };
    rerender(<ComparePage />);
    expect(screen.getByTestId('compare-config-summary')).toBeDefined();

    act(() => {
      useOrgStore.setState({ orgs: [twoOrgs[1]!, { ...twoOrgs[0]!, id: 'org-3' }] });
    });

    expect(screen.queryByTestId('compare-config-summary')).toBeNull();
    expect(screen.getByTestId('org-ribbon-source-not-held')).toBeDefined();
  });

  /* ---------------------------------------------------------------- */
  /* Where a navigation asks the page to open                           */
  /* ---------------------------------------------------------------- */

  it('opens on the two orgs and the tab a navigation names, and reads the intent once', () => {
    // The page read no intent: a way out that sent the user here opened it
    // with both pickers empty.
    mockQueryData['compare:snapshots'] = SNAPSHOT_ENVELOPE;
    useAppStore.setState({
      navigationIntent: {
        route: 'compare',
        compareSourceOrgId: 'org-1',
        compareTargetOrgId: 'org-2',
        compareTab: 'overview',
      },
    });
    render(<ComparePage />);

    expect((screen.getByLabelText('Source Org') as HTMLSelectElement).value).toBe('org-1');
    expect((screen.getByLabelText('Target Org') as HTMLSelectElement).value).toBe('org-2');
    expect(screen.getByTestId('page-tab-overview').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('snapshot-comparison')).toBeDefined();
    expect(useAppStore.getState().navigationIntent).toBeNull();
  });

  it('opens on Deploy from Diff when a navigation asks for it, which waits for a comparison', () => {
    useAppStore.setState({
      navigationIntent: {
        route: 'compare',
        compareSourceOrgId: 'org-1',
        compareTargetOrgId: 'org-2',
        compareTab: 'deploy',
      },
    });
    render(<ComparePage />);

    expect(screen.getByTestId('page-tab-deploy').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('compare-deploy-needs-run')).toBeDefined();
    expect(screen.getByTestId('compare-run-needs').textContent).toBe('Pick at least one category');
  });

  it('leaves alone a navigation meant for another page', () => {
    const elsewhere = {
      route: 'dataops' as const,
      compareSourceOrgId: 'org-1',
      compareTab: 'overview' as const,
    };
    useAppStore.setState({ navigationIntent: elsewhere });
    render(<ComparePage />);

    expect((screen.getByLabelText('Source Org') as HTMLSelectElement).value).toBe('');
    expect(screen.getByTestId('page-tab-diff').getAttribute('aria-selected')).toBe('true');
    expect(useAppStore.getState().navigationIntent).toEqual(elsewhere);
  });

  it('draws the deployment from the comparison, and refuses its production target before anything else', () => {
    mockCompareMutationState = {
      mutate: mockCompareMutate,
      data: {
        configId: 'cfg-1',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        mode: 'metadata',
        summary: {
          totalItems: 100,
          added: 5,
          removed: 3,
          modified: 10,
          unchanged: 82,
          notCompared: 0,
          byType: {},
        },
        content: COMPARED_EVERYTHING,
        diffs: [
          {
            componentType: 'ApexClass',
            fullName: 'TestClass',
            status: 'modified',
            sourceValue: 'v1',
            targetValue: 'v2',
            severity: 'warning',
            deployable: true,
          },
        ],
        timestamp: '2024-01-01T12:00:00Z',
        duration: 5000,
      },
      loading: false,
      error: null,
      reset: mockCompareReset,
    };
    render(<ComparePage />);

    fireEvent.click(screen.getByTestId('page-tab-deploy'));

    // The deployment is drawn from the comparison: its changes, between the
    // two orgs it compared, whatever the selectors say by then.
    expect(screen.getByTestId('compare-deploy')).toBeDefined();
    expect(screen.getByText('Deploy from Dev to Prod')).toBeDefined();
    // Prod is a production org: the page says so, and offers nothing to pick,
    // test or validate.
    expect(screen.getByTestId('deploy-target-refused')).toBeDefined();
    expect(screen.queryByTestId('deploy-pick-ApexClass:TestClass')).toBeNull();
    expect(screen.queryByTestId('deploy-validate-btn')).toBeNull();
    expect(screen.queryByTestId('compare-deploy-soon')).toBeNull();
  });

  it('keeps what the Deploy tab holds across a visit to another tab', () => {
    // A validation runs for minutes: a tab change must not drop its answer,
    // nor what was picked for it. The target is a sandbox here, which the tab
    // deploys to.
    useOrgStore.setState({
      orgs: [twoOrgs[0], { ...twoOrgs[1], orgType: 'Sandbox', safetyTier: OrgSafetyTier.LOW }],
    });
    mockCompareMutationState = { ...mockCompareMutationState, data: RESULT_WITH_TABS };
    render(<ComparePage />);

    fireEvent.click(screen.getByTestId('page-tab-deploy'));
    fireEvent.click(screen.getByTestId('deploy-pick-ApexClass:TestClass'));
    fireEvent.click(screen.getByTestId('page-tab-diff'));
    expect(screen.getByTestId('compare-deploy-tab').hidden).toBe(true);
    fireEvent.click(screen.getByTestId('page-tab-deploy'));

    expect(screen.getByTestId('compare-deploy-tab').hidden).toBe(false);
    expect(
      (screen.getByTestId('deploy-pick-ApexClass:TestClass') as HTMLInputElement).checked,
    ).toBe(true);
  });

  /* ---------------------------------------------------------------- */
  /* Org overview, fed the envelopes CompareHandler really posts        */
  /* ---------------------------------------------------------------- */

  it('reads the objects, permission sets and profiles, and settings of the two orgs with no comparison run', () => {
    // The three read nothing but the two orgs, and waited behind a diff of
    // 24 to 106 s.
    mockQueryData['compare:permissions'] = PERMISSIONS_ENVELOPE;
    mockQueryData['compare:snapshots'] = SNAPSHOT_ENVELOPE;
    mockQueryData['compare:drift'] = DRIFT_ENVELOPE;
    render(<ComparePage />);
    openOverview();

    const overview = screen.getByTestId('compare-overview');
    expect(
      within(overview)
        .getAllByRole('heading')
        .map((heading) => heading.textContent),
    ).toEqual(['Objects', 'Data', 'Permission sets & profiles', 'Organization settings']);
    expect(mockCompareMutate).not.toHaveBeenCalled();
    const sent = mockQueryCalls.filter((call) => !call.skip);
    expect([...new Set(sent.map((call) => call.type))].sort()).toEqual(
      [...OVERVIEW_CHANNELS].sort(),
    );
    for (const call of sent) {
      expect(call.payload).toEqual({ sourceOrgId: 'org-1', targetOrgId: 'org-2' });
    }
  });

  it('says what Org overview waits for, and asks the orgs nothing, until two different orgs are picked', () => {
    render(<ComparePage />);
    fireEvent.click(screen.getByTestId('page-tab-overview'));
    expect(screen.getByTestId('compare-overview-needs').textContent).toBe(
      'Pick a source and a different target org: this tab reads their objects, permission sets ' +
        'and profiles, and five Organization settings, with no comparison to run.',
    );
    fireEvent.change(screen.getByLabelText('Source Org'), { target: { value: 'org-1' } });
    fireEvent.change(screen.getByLabelText('Target Org'), { target: { value: 'org-1' } });
    expect(screen.getByTestId('compare-overview-needs')).toBeDefined();
    expect(mockQueryCalls.filter((call) => !call.skip)).toEqual([]);
  });

  it('asks the orgs nothing while Org overview is not the tab shown', () => {
    render(<ComparePage />);
    fireEvent.change(screen.getByLabelText('Source Org'), { target: { value: 'org-1' } });
    fireEvent.change(screen.getByLabelText('Target Org'), { target: { value: 'org-2' } });
    expect(mockQueryCalls.filter((call) => !call.skip)).toEqual([]);
  });

  it('should render the permission presence matrix from the compare:permissions envelope', () => {
    // Exactly what CompareHandler.handlePermissions posts: an object under
    // `permissions` holding name buckets -- never PermissionMatrixRow[].
    mockQueryData['compare:permissions'] = PERMISSIONS_ENVELOPE;
    render(<ComparePage />);
    openOverview();

    expect(screen.getByTestId('perm-presence-matrix')).toBeDefined();
    // Source-only permission set: present on the left, absent on the right.
    expect(screen.getByTestId('perm-source-PermissionSet-Sales_Admin').textContent).toBe('\u2713');
    expect(screen.getByTestId('perm-target-PermissionSet-Sales_Admin').textContent).toBe('\u2717');
    expect(screen.getByTestId('perm-status-PermissionSet-Sales_Admin').textContent).toBe(
      'Only in the source',
    );
    // Target-only profile is the mirror case.
    expect(screen.getByTestId('perm-status-Profile-Read Only').textContent).toBe(
      'Only in the target',
    );
    expect(screen.getByTestId('perm-status-Profile-System Administrator').textContent).toBe(
      'Unchanged',
    );
    // The page is still standing: the old code threw inside PermissionMatrix.
    expect(screen.getByTestId('compare-page')).toBeDefined();
  });

  it('should render the schema snapshot from the compare:snapshots envelope', () => {
    mockQueryData['compare:snapshots'] = SNAPSHOT_ENVELOPE;
    render(<ComparePage />);
    openOverview();

    expect(screen.getByTestId('snapshot-comparison')).toBeDefined();
    expect(screen.getByTestId('snapshot-source-total').textContent).toBe('812 objects');
    expect(screen.getByTestId('snapshot-target-total').textContent).toBe('806 objects');
    // The object the target lacks is named, and said to be only in the source.
    expect(screen.getByTestId('snapshot-object-Legacy__c')).toBeDefined();
    expect(screen.getByTestId('snapshot-object-status-Legacy__c').textContent).toBe(
      'Only in the source',
    );
    // Sample size behind the two lists.
    expect(screen.getByTestId('snapshot-shared-count').textContent).toBe('805 objects');
    expect(screen.getByTestId('compare-page')).toBeDefined();
  });

  it('should render settings drift from the compare:drift envelope', () => {
    mockQueryData['compare:drift'] = DRIFT_ENVELOPE;
    render(<ComparePage />);
    openOverview();

    expect(screen.getByTestId('settings-drift')).toBeDefined();
    expect(screen.getByTestId('drift-source-Organization.DefaultLocaleSidKey').textContent).toBe(
      'fr_FR',
    );
    expect(screen.getByTestId('drift-target-Organization.DefaultLocaleSidKey').textContent).toBe(
      'en_US',
    );
    expect(screen.getByTestId('drift-status-Organization.DefaultLocaleSidKey').textContent).toBe(
      'Modified',
    );
    expect(screen.getByTestId('drift-status-Organization.TimeZoneSidKey').textContent).toBe(
      'Unchanged',
    );
    // 1 of the 2 settings differs: the share is that fraction, and the counts
    // that make up the denominator sit beside it.
    expect(screen.getByText('50%')).toBeDefined();
    expect(screen.getByTestId('drift-modified').textContent).toContain('~1');
    expect(screen.getByTestId('drift-unchanged').textContent).toContain('=1');
    expect(screen.getByTestId('compare-page')).toBeDefined();
  });

  it('should report a section whose channel answered with nothing usable', () => {
    // The envelope arrives, but carries no comparable setting.
    mockQueryData['compare:drift'] = {
      drift: { items: [], totalChecked: 0, driftCount: 0, matchCount: 0, missingCount: 0 },
    };
    render(<ComparePage />);
    openOverview();

    // "No drift detected" would be a claim about two orgs nothing compared.
    expect(screen.getByTestId('compare-drift-error')).toBeDefined();
    expect(screen.getByTestId('compare-drift-error').textContent).toContain(
      'The answer to this section held nothing to compare.',
    );
    expect(screen.queryByTestId('settings-drift')).toBeNull();
    expect(screen.queryByText('No drift detected')).toBeNull();
  });

  it('counts the components it did not compare apart from the changes, and says why', () => {
    mockCompareMutationState = {
      ...mockCompareMutationState,
      data: {
        ...RESULT_WITH_TABS,
        summary: {
          totalItems: 30,
          added: 0,
          removed: 0,
          modified: 1,
          unchanged: 4,
          notCompared: 25,
          byType: {},
        },
        content: {
          compared: 5,
          notCompared: { unreadable: 2, read_failed: 0, over_budget: 23 },
          budget: { components: 500, seconds: 90 },
        },
      },
    };
    render(<ComparePage />);

    expect(screen.getByTestId('compare-summary-not-compared').textContent).toBe('?25 not compared');
    expect(screen.getByTestId('compare-coverage-compared').textContent).toBe(
      'Components both orgs hold whose content was compared: 5 of 30.',
    );
    expect(screen.getByTestId('compare-coverage-over-budget')).toBeDefined();
    expect(screen.getByTestId('compare-coverage-unreadable')).toBeDefined();
  });

  it('shows no not-compared count when every component both orgs hold was compared', () => {
    mockCompareMutationState = { ...mockCompareMutationState, data: RESULT_WITH_TABS };
    render(<ComparePage />);

    expect(screen.queryByTestId('compare-summary-not-compared')).toBeNull();
    expect(screen.getByTestId('compare-coverage-compared').textContent).toBe(
      'Components both orgs hold whose content was compared: 92 of 92.',
    );
  });

  it('scores no risk for components it did not compare', () => {
    mockCompareMutationState = {
      ...mockCompareMutationState,
      data: {
        ...RESULT_WITH_TABS,
        summary: {
          totalItems: 1,
          added: 0,
          removed: 0,
          modified: 0,
          unchanged: 0,
          notCompared: 1,
          byType: {},
        },
        content: {
          compared: 0,
          notCompared: { unreadable: 0, read_failed: 0, over_budget: 1 },
          budget: { components: 500, seconds: 90 },
        },
        diffs: [
          {
            componentType: 'ApexTrigger',
            fullName: 'OnAccount',
            status: 'not_compared',
            notComparedReason: 'over_budget',
            severity: 'info',
            deployable: false,
          },
        ],
      },
    };
    render(<ComparePage />);

    expect(screen.getByTestId('risk-score-value').textContent).toBe('0');
    // Nothing is listed as a change, and nothing is called safe.
    expect(screen.queryByTestId('diff-group-Apex Code')).toBeNull();
    expect(screen.getByTestId('deployment-advice').textContent).not.toContain('Safe to deploy');
  });

  it('should display error from bridge mutation', () => {
    mockCompareMutationState = {
      mutate: mockCompareMutate,
      data: null,
      loading: false,
      error: 'Compare failed',
      reset: mockCompareReset,
    };
    render(<ComparePage />);

    expect(screen.getByTestId('compare-error')).toBeDefined();
    expect(screen.getByText('Compare failed')).toBeDefined();
  });

  it('says a session ended in one notice, and no longer once the org is reconnected', () => {
    const { orgs } = useOrgStore.getState();
    const [{ id }] = orgs;
    const status = (now: string) =>
      act(() =>
        useOrgStore.setState({
          orgs: orgs.map((org) => (org.id === id ? { ...org, status: now } : org)) as never,
        }),
      );
    const ended = { code: 'ORG_AUTH_EXPIRED', orgId: id, sessionEnded: true };
    useNotificationStore.setState({ notifications: [] });
    offerReconnect(ended);
    status('expired');
    mockCompareMutationState = {
      ...mockCompareMutationState,
      error: handlerErrorWords('compare:execute', 'compare:error', ended).words,
    };
    render(<ComparePage />);

    expect(screen.getByTestId('compare-error')).toBeDefined();
    expect(
      useNotificationStore.getState().notifications.map(({ reconnectOrgId }) => reconnectOrgId),
    ).toEqual([id]);

    status('connected');

    expect(screen.queryByTestId('compare-error')).toBeNull();
  });
});

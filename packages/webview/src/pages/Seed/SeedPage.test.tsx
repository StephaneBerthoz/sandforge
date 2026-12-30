import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '../../i18n';
import en from '../../i18n/locales/en.json';
import fr from '../../i18n/locales/fr.json';
import de from '../../i18n/locales/de.json';
import es from '../../i18n/locales/es.json';
import ptBR from '../../i18n/locales/pt-BR.json';
import ja from '../../i18n/locales/ja.json';
import { OrgSafetyTier, RETAIL_ORDERS_PACK } from '@sandforge/shared';
import type {
  OrgOwnObject,
  SalesforceOrg,
  SeedRunRemovalInfo,
  SeedTemplate,
} from '@sandforge/shared';
import type { QuickSeedOptions, QuickSeedState } from './useQuickSeed';
import { useOrgStore } from '../../stores/useOrgStore';
import { useAppStore } from '../../stores/useAppStore';
import { SeedPage } from './SeedPage';

/** The six catalogues, by language. */
const SEED_LOCALES = { en, fr, de, es, 'pt-BR': ptBR, ja };

const mockOrgs: SalesforceOrg[] = [
  {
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
  },
  {
    id: 'org-2',
    alias: 'dev2',
    username: 'user@dev2.com',
    instanceUrl: 'https://dev2.salesforce.com',
    orgId: '00D000000000002',
    orgType: 'Sandbox',
    authMethod: 'oauth_web',
    safetyTier: OrgSafetyTier.LOW,
    appearance: { color: '#0070d2', icon: 'cloud', position: 1 },
    metadata: { apiVersion: '59.0', edition: 'Developer Edition' },
    status: 'connected',
    lastConnected: '2024-01-01T00:00:00Z',
    tags: [],
  },
];

/* ------------------------------------------------------------------ */
/* Mock bridge hooks                                                   */
/* ------------------------------------------------------------------ */
const mockDescribeGlobalRefetch = vi.fn();
const mockDescribeFieldsMutate = vi.fn();
const mockDescribeFieldsReset = vi.fn();
const mockExecuteSeedMutate = vi.fn();
const mockExecuteSeedReset = vi.fn();
const mockCloneDescribeMutate = vi.fn();
const mockCloneExecuteMutate = vi.fn();
const mockSaveTemplateMutate = vi.fn();

/** Mutable query state for describe-global. */
let mockDescribeGlobalState = {
  data: null as {
    objects: Array<{ apiName: string; label: string; recordCount: number; dependencies: string[] }>;
  } | null,
  loading: false,
  error: null as string | null,
  refetch: mockDescribeGlobalRefetch,
};

/** Mutable mutation state for describe-fields. */
let mockDescribeFieldsState = {
  mutate: mockDescribeFieldsMutate,
  data: null as Record<string, unknown> | null,
  loading: false,
  error: null as string | null,
  reset: mockDescribeFieldsReset,
};

/** Mutable mutation state for seed:execute. */
let mockExecuteSeedState = {
  mutate: mockExecuteSeedMutate,
  data: null as Record<string, unknown> | null,
  loading: false,
  error: null as string | null,
  reset: mockExecuteSeedReset,
};

/** What `seed:automation` answered: what the org runs as the wizard's records are created. */
let mockAutomationState = {
  data: null as Record<string, unknown> | null,
  loading: false,
  error: null as string | null,
  refetch: vi.fn(),
};

/** What `seed:own-objects` answered: the org's own objects with their records. */
let mockOwnObjectsState = {
  data: null as { orgId: string; objects: OrgOwnObject[] } | null,
  loading: false,
  error: null as string | null,
  refetch: vi.fn(),
};

/** What `seed:removal:list` answered: the runs History lists. */
let mockRunsKept: SeedRunRemovalInfo[] = [];

vi.mock('../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: (type: string) => {
    if (type === 'seed:removal:list') {
      return { data: { runs: mockRunsKept }, loading: false, error: null, refetch: vi.fn() };
    }
    if (type === 'seed:describe-global') {
      return mockDescribeGlobalState;
    }
    if (type === 'seed:own-objects') {
      return mockOwnObjectsState;
    }
    if (type === 'seed:automation') {
      return mockAutomationState;
    }
    if (type === 'seed:scenario:packs') {
      return {
        data: { packs: [{ source: 'built-in', pack: RETAIL_ORDERS_PACK }], workspace: true },
        loading: false,
        error: null,
        refetch: vi.fn(),
      };
    }
    return { data: null, loading: false, error: null, refetch: vi.fn() };
  },
}));

/** Every request type the page set up a mutation for. */
const mutationTypes = vi.hoisted(() => new Set<string>());

vi.mock('../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: (type: string) => {
    mutationTypes.add(type);
    if (type === 'seed:describe-object') {
      return mockDescribeFieldsState;
    }
    if (type === 'seed:execute') {
      return mockExecuteSeedState;
    }
    if (type === 'seed:clone:describe-source') {
      return {
        mutate: mockCloneDescribeMutate,
        data: null,
        loading: false,
        error: null,
        reset: vi.fn(),
        requestId: null,
      };
    }
    if (type === 'seed:template:save') {
      return {
        mutate: mockSaveTemplateMutate,
        data: null,
        loading: false,
        error: null,
        reset: vi.fn(),
        requestId: null,
      };
    }
    if (type === 'seed:clone:execute') {
      return {
        mutate: mockCloneExecuteMutate,
        data: null,
        loading: false,
        error: null,
        reset: vi.fn(),
        requestId: null,
      };
    }
    return { mutate: vi.fn(), data: null, loading: false, error: null, reset: vi.fn() };
  },
}));

/* The page's other ways to seed load as chunks of their own (see seedFlows);
   here they are the modules themselves, so each renders as it is opened. */
/**
 * Whether the CSV import says, once opened, that an import runs; and the flow
 * whose file could not be fetched, which throws as React.lazy does then.
 */
const flowState = vi.hoisted(() => ({ csvRuns: false, unfetched: null as string | null }));

vi.mock('./seedFlows', async () => {
  const { createElement, useEffect } = await import('react');
  const [generate, quick, csv, clone, history, scenario, draft] = await Promise.all([
    import('./SeedGenerateFlow'),
    import('./QuickSeedFlow'),
    import('./CsvUpload/CsvUploadWizard'),
    import('./Clone/CloneWizard'),
    import('./SeedRunHistory'),
    import('./Scenario/ScenarioFlow'),
    import('./Scenario/ScenarioDraft'),
  ]);
  /** The CSV import, which says an import runs when the test asks it to. */
  const CsvUploadWizard = (props: Parameters<typeof csv.CsvUploadWizard>[0]) => {
    const { onRunningChange } = props;
    useEffect(() => {
      if (flowState.csvRuns) onRunningChange?.(true);
    }, [onRunningChange]);
    return createElement(csv.CsvUploadWizard, { ...props, onRunningChange: undefined });
  };
  /** `Flow`, unless the test says its file could not be fetched. */
  const fetched =
    <P extends object>(name: string, Flow: React.ComponentType<P>) =>
    (props: P) => {
      if (flowState.unfetched === name) {
        throw new TypeError(
          `Failed to fetch dynamically imported module: https://panel.test/assets/${name}-x.js`,
        );
      }
      return createElement(Flow, props);
    };
  return {
    SeedGenerateFlow: fetched('SeedGenerateFlow', generate.SeedGenerateFlow),
    QuickSeedFlow: fetched('QuickSeedFlow', quick.QuickSeedFlow),
    CsvUploadWizard: fetched('CsvUploadWizard', CsvUploadWizard),
    CloneWizard: fetched('CloneWizard', clone.CloneWizard),
    SeedRunHistory: fetched('SeedRunHistory', history.SeedRunHistory),
    ScenarioFlow: fetched('ScenarioFlow', scenario.ScenarioFlow),
    ScenarioDraft: fetched('ScenarioDraft', draft.ScenarioDraft),
  };
});

/* Mock PersonaGallery to avoid bridge hooks in unit tests */
vi.mock('./Persona/PersonaGallery', () => ({
  PersonaGallery: ({ onPersonaSelected }: { onPersonaSelected: (p: unknown) => void }) => (
    <div data-testid="persona-gallery">
      <button
        data-testid="mock-persona-select"
        onClick={() =>
          onPersonaSelected({
            id: 'test',
            name: 'Test',
            description: 'Test',
            industry: 'tech',
            locale: 'en_US',
            dataPatterns: {},
          })
        }
      >
        Select Persona
      </button>
      <button
        data-testid="mock-persona-select-builtin"
        onClick={() =>
          onPersonaSelected({
            id: 'assureur-fr',
            name: 'Assureur français',
            description: '',
            industry: 'Insurance',
            locale: 'fr-FR',
            dataPatterns: {},
          })
        }
      >
        Select a built-in persona
      </button>
    </div>
  ),
}));

/* The quick seed flow reads the same seed:execute double as the wizard, so the
   one test that drives that double to a finished run keeps quick seed idle;
   every other test exercises the real hook. */
const quickSeed = vi.hoisted(() => ({ forceIdle: false }));

vi.mock('./useQuickSeed', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./useQuickSeed')>();
  return {
    useQuickSeed: (options: QuickSeedOptions = {}): QuickSeedState =>
      quickSeed.forceIdle
        ? {
            phase: 'idle',
            selectedTemplate: null,
            customizedCounts: {},
            selectedOrgId: '',
            locale: '',
            muteAutomation: false,
            checkpointFirst: false,
            keepContactPoints: false,
            contactPointsReplaced: [],
            stoppedCheckpoint: undefined,
            stoppedRunId: undefined,
            canSetUpAgain: false,
            isRunning: false,
            executionResult: undefined,
            objectProgress: [],
            overallPercent: 0,
            elapsedMs: 0,
            error: null,
            operationId: null,
            fitProposal: null,
            fitApplied: null,
            startQuickSeed: vi.fn(),
            setCount: vi.fn(),
            selectOrg: vi.fn(),
            setLocale: vi.fn(),
            setMuteAutomation: vi.fn(),
            setCheckpointFirst: vi.fn(),
            setKeepContactPoints: vi.fn(),
            execute: vi.fn(),
            seedFitted: vi.fn(),
            cancel: vi.fn(),
            seedAgain: vi.fn(),
            backToConfirm: vi.fn(),
            reset: vi.fn(),
            setError: vi.fn(),
          }
        : actual.useQuickSeed(options),
  };
});

/* jsdom has no layout, so the real virtual list would render no object row. */
vi.mock('../../components/ui/VirtualList', () => ({
  VirtualList: <T,>({
    items,
    renderItem,
    keyExtractor,
  }: {
    items: T[];
    renderItem: (item: T, index: number) => React.ReactNode;
    keyExtractor: (item: T, index: number) => string;
  }) => (
    <div data-testid="virtual-list">
      {items.map((item, index) => (
        <div key={keyExtractor(item, index)}>{renderItem(item, index)}</div>
      ))}
    </div>
  ),
}));

/* Mock TemplateGallery: picking a template is the only part exercised here, and
   the real gallery loads its catalogue over the bridge. */
vi.mock('./TemplateGallery', () => ({
  TemplateGallery: ({
    onSelectTemplate,
    openTemplateId,
    onOpenSettled,
  }: {
    onSelectTemplate: (template: unknown) => void;
    openTemplateId?: string;
    onOpenSettled?: () => void;
  }) => (
    <div data-testid="template-gallery" data-open-template={openTemplateId ?? ''}>
      {/* The template a link names, opened as the real gallery opens it. */}
      {openTemplateId && (
        <button
          data-testid="mock-open-named"
          onClick={() => {
            onSelectTemplate({
              id: openTemplateId,
              name: 'UAT refresh set',
              description: 'Saved',
              version: 1,
              strategy: 'faker',
              objects: [
                {
                  objectApiName: 'Contact',
                  recordCount: 5,
                  fieldRules: [],
                  excludedFields: [],
                  insertOrder: 0,
                  batchSize: 200,
                },
              ],
              tags: [],
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
            });
            onOpenSettled?.();
          }}
        >
          Open the named template
        </button>
      )}
      {/* A card as the real gallery draws one: its button is what the
          keyboard comes back to. */}
      <div data-testid="template-card-prebuilt-minimal-demo">
        <button data-testid="btn-use-template">Use this: Minimal Demo</button>
      </div>
      <button
        data-testid="mock-template-select"
        onClick={() =>
          onSelectTemplate({
            id: 'prebuilt-minimal-demo',
            name: 'Minimal Demo',
            description: 'A minimal demo template',
            version: 1,
            strategy: 'faker',
            objects: [
              {
                objectApiName: 'Account',
                recordCount: 10,
                fieldRules: [],
                excludedFields: [],
                insertOrder: 0,
                batchSize: 200,
              },
            ],
            tags: [],
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          })
        }
      >
        Use this template
      </button>
    </div>
  ),
}));

/* Mock InfoTooltip to simplify DOM assertions */
vi.mock('../../components/ui/InfoTooltip', () => ({
  InfoTooltip: ({ id }: { id: string; content: string }) => (
    <span data-testid={`info-tooltip-${id}`} />
  ),
}));

/** A createable field as `seed:describe-object` reports it. */
function describedField(
  fieldApiName: string,
  type: string,
  extra: {
    required?: boolean;
    length?: number;
    referenceTo?: string[];
    picklistValues?: string[];
  } = {},
): Record<string, unknown> {
  return {
    fieldApiName,
    label: fieldApiName,
    type,
    required: false,
    picklistValues: [],
    referenceTo: [],
    length: 0,
    ...extra,
  };
}

/** Answer the describe of one object, as the extension does, and let the page take it. */
function answerDescribe(
  rerender: (ui: React.ReactElement) => void,
  objectApiName: string,
  fields: Record<string, unknown>[],
): void {
  mockDescribeFieldsState = {
    ...mockDescribeFieldsState,
    data: { objectApiName, objectLabel: objectApiName, fields },
  };
  rerender(<SeedPage />);
}

/** The objects `seed:describe-global` lists for the wizard runs below. */
function listObjects(names: string[]): void {
  mockDescribeGlobalState = {
    data: {
      objects: names.map((apiName) => ({
        apiName,
        label: apiName,
        recordCount: 0,
        dependencies: [],
      })),
    },
    loading: false,
    error: null,
    refetch: mockDescribeGlobalRefetch,
  };
}

/** Open the wizard on org-1, pick `names` and leave the select step. */
function pickAndMoveOn(names: string[]): ReturnType<typeof render> {
  const view = render(<SeedPage />);
  fireEvent.click(screen.getByTestId('mode-card-generate'));
  fireEvent.change(screen.getByTestId('org-selector'), { target: { value: 'org-1' } });
  for (const name of names) fireEvent.click(screen.getByTestId(`obj-${name}`));
  fireEvent.click(screen.getByTestId('seed-wizard-next'));
  return view;
}

/** Account, Contact and Opportunity as a sandbox describes their required fields. */
const THREE_OBJECT_DESCRIBES: Record<string, Record<string, unknown>[]> = {
  Account: [describedField('Name', 'string', { required: true, length: 255 })],
  Contact: [
    describedField('LastName', 'string', { required: true, length: 80 }),
    describedField('AccountId', 'reference', { referenceTo: ['Account'], length: 18 }),
  ],
  Opportunity: [
    describedField('Name', 'string', { required: true, length: 120 }),
    describedField('CloseDate', 'date', { required: true }),
    describedField('StageName', 'picklist', {
      required: true,
      picklistValues: ['Prospecting', 'Closed Won'],
    }),
  ],
};

describe('SeedPage', () => {
  beforeEach(() => {
    flowState.unfetched = null;
    quickSeed.forceIdle = false;
    mutationTypes.clear();
    useOrgStore.setState({ orgs: [], selectedOrgId: null });
    useAppStore.setState({ navigationIntent: null });
    mockCloneDescribeMutate.mockClear();
    mockCloneExecuteMutate.mockClear();
    mockDescribeGlobalRefetch.mockClear();
    mockDescribeFieldsMutate.mockClear();
    mockExecuteSeedMutate.mockClear();
    mockSaveTemplateMutate.mockClear();
    // Reset to default idle state
    mockDescribeGlobalState = {
      data: null,
      loading: false,
      error: null,
      refetch: mockDescribeGlobalRefetch,
    };
    mockDescribeFieldsState = {
      mutate: mockDescribeFieldsMutate,
      data: null,
      loading: false,
      error: null,
      reset: mockDescribeFieldsReset,
    };
    mockExecuteSeedState = {
      mutate: mockExecuteSeedMutate,
      data: null,
      loading: false,
      error: null,
      reset: mockExecuteSeedReset,
    };
    mockAutomationState = { data: null, loading: false, error: null, refetch: vi.fn() };
    mockOwnObjectsState = { data: null, loading: false, error: null, refetch: vi.fn() };
    mockRunsKept = [];
  });

  it('should show empty state when no orgs', () => {
    render(<SeedPage />);
    expect(screen.getByTestId('empty-state')).toBeDefined();
    expect(screen.getByTestId('illustration-seed')).toBeDefined();
    // Named and described as the launcher names and describes Seed.
    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('Seed');
    expect(screen.getByText('Fill an org with realistic fake data')).toBeDefined();
    expect(screen.getByTestId('empty-step-0').textContent).toContain(
      'Connect an org: import it from the Salesforce CLI or log in with your browser',
    );
    expect(screen.getByTestId('empty-action-button').textContent).toBe('Connect an org');
  });

  it('names on its empty state the ways to seed as the page names them, in every language', () => {
    // It said "a mode: AI, CSV, Clone", and no way to seed is called AI.
    render(<SeedPage />);
    expect(screen.getByTestId('empty-step-1').textContent).toContain(
      'Pick a template, or Generate data, CSV Upload or Copy records from another org',
    );

    for (const [language, catalogue] of Object.entries(SEED_LOCALES)) {
      const { step2 } = catalogue.seed.emptyState;
      const { generate, csv, clone } = catalogue.seed.modeSelect;
      for (const way of [generate, csv, clone]) {
        expect(step2, `${language}: ${way}`).toContain(way);
      }
      expect(step2, language).not.toMatch(/\b(AI|IA|KI)\b/);
    }
  });

  it('opens on the template gallery, the other ways to seed listed under it', () => {
    // The gallery sat behind "AI Generate" then "Start from Scratch": a
    // trailblazer without an AI key read both as the opposite of a quick start.
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SeedPage />);
    expect(screen.getByTestId('seed-page')).toBeDefined();
    const gallery = screen.getByTestId('template-gallery');
    const otherWays = screen.getByTestId('seed-other-ways');
    expect(gallery.compareDocumentPosition(otherWays) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(otherWays.textContent).toContain('Other ways to seed');
    expect(screen.getByTestId('seed-mode-selector')).toBeDefined();
    expect(screen.queryByTestId('back-to-modes')).toBeNull();
  });

  it('offers no card that does nothing above the gallery', () => {
    // "Browse Templates" had a handler that did nothing: the gallery was below it.
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SeedPage />);
    expect(screen.queryByTestId('guided-first-step-card')).toBeNull();
  });

  it('heads the page with the name, the phrase and the sprout the launcher gives Seed', () => {
    // It read "Seed Data" under a cylinder, beside a launcher row that says
    // Seed beside a sprout.
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SeedPage />);
    const header = screen.getByTestId('page-header');
    expect(within(header).getByRole('heading', { level: 1 }).textContent).toBe('Seed');
    expect(within(header).getByTestId('page-header-subtitle').textContent).toBe(
      'Fill an org with realistic fake data',
    );
    expect(within(header).getByTestId('icon-sprout')).toBeDefined();
  });

  it('lists the three other ways to seed, the first named for what it does', () => {
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SeedPage />);
    expect(screen.getByTestId('mode-card-generate').textContent).toContain('Generate data');
    expect(screen.getByTestId('mode-card-csv')).toBeDefined();
    expect(screen.getByTestId('mode-card-clone')).toBeDefined();
    expect(screen.queryByText('AI Generate')).toBeNull();
  });

  it('opens the wizard straight from Generate data, a persona an option in it', () => {
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SeedPage />);
    fireEvent.click(screen.getByTestId('mode-card-generate'));
    expect(screen.getByTestId('seed-step-select-content')).toBeDefined();
    expect(screen.getByTestId('org-selector')).toBeDefined();
    expect(screen.getByTestId('seed-persona-choice').textContent).toContain('(optional)');
    expect(screen.queryByTestId('persona-gallery')).toBeNull();
    expect(screen.queryByTestId('template-gallery')).toBeNull();
  });

  it('should show CsvUploadWizard when clicking CSV card', () => {
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SeedPage />);
    fireEvent.click(screen.getByTestId('mode-card-csv'));
    expect(screen.getByTestId('csv-upload-wizard')).toBeDefined();
    expect(screen.queryByTestId('seed-mode-selector')).toBeNull();
  });

  it('names the copy of real records for what it is, and points to Forge and Autopilot, which do more of it', () => {
    // "Clone from Org", on the page of test data, stood beside Forge and
    // Autopilot with nothing said of either.
    useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: 'org-1' });
    useAppStore.setState({ currentRoute: 'seed', navigationIntent: null });
    render(<SeedPage />);

    expect(screen.getByTestId('mode-card-clone').textContent).toContain(
      'Copy records from another org',
    );
    expect(screen.queryByText('Clone from Org')).toBeNull();
    const elsewhere = screen.getByTestId('seed-copy-elsewhere');
    expect(elsewhere.textContent).toContain(en.seed.start.copyElsewhere);

    fireEvent.click(screen.getByRole('button', { name: 'Open Forge' }));
    expect(useAppStore.getState().currentRoute).toBe('forge');

    useAppStore.setState({ currentRoute: 'seed' });
    fireEvent.click(screen.getByRole('button', { name: 'Open Autopilot' }));
    expect(useAppStore.getState().currentRoute).toBe('autopilot');
  });

  it('should show CloneWizard when clicking Clone card', () => {
    useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: 'org-1' });
    render(<SeedPage />);
    fireEvent.click(screen.getByTestId('mode-card-clone'));
    expect(screen.getByTestId('clone-wizard-container')).toBeDefined();
    expect(screen.queryByTestId('seed-mode-selector')).toBeNull();
  });

  describe('a way to seed whose file could not be fetched', () => {
    /*
     * Each is a file fetched the first time it opens, and only the page's
     * boundary caught its failure: a CSV import that could not be fetched
     * took the gallery, the way back and the page's header with it.
     */
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it.each([
      ['CsvUploadWizard', 'mode-card-csv', 'seed-csv-failed'],
      ['CloneWizard', 'mode-card-clone', 'seed-clone-failed'],
      ['SeedGenerateFlow', 'mode-card-generate', 'seed-generate-failed'],
      ['QuickSeedFlow', 'mock-template-select', 'seed-quick-failed'],
    ])('says so in the place of %s, with Reload panel, the page up', (flow, opener, failed) => {
      flowState.unfetched = flow;
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: 'org-1' });
      render(<SeedPage />);

      fireEvent.click(screen.getByTestId(opener));

      const part = screen.getByTestId(failed);
      expect(part.getAttribute('role')).toBe('alert');
      expect(part.textContent).toContain('This part did not load');
      expect(screen.getByTestId(`${failed}-reload`)).toBeDefined();
      expect(screen.getByTestId('seed-page')).toBeDefined();
    });

    it('keeps the way back from a CSV import that could not be fetched, to the gallery', () => {
      flowState.unfetched = 'CsvUploadWizard';
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      useOrgStore.setState({ orgs: mockOrgs });
      render(<SeedPage />);
      fireEvent.click(screen.getByTestId('mode-card-csv'));
      expect(screen.getByTestId('seed-csv-failed')).toBeDefined();

      fireEvent.click(screen.getByTestId('back-to-modes'));

      expect(screen.getByTestId('template-gallery')).toBeDefined();
      expect(screen.queryByTestId('seed-csv-failed')).toBeNull();
    });

    it('keeps the gallery and the other ways when the seeds kept could not be fetched', () => {
      flowState.unfetched = 'SeedRunHistory';
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      useOrgStore.setState({ orgs: mockOrgs });

      render(<SeedPage />);

      expect(screen.getByTestId('seed-history-failed').textContent).toContain(
        'This part did not load',
      );
      expect(screen.getByTestId('template-gallery')).toBeDefined();
      expect(screen.getByTestId('seed-mode-selector')).toBeDefined();
    });
  });

  it('goes back to the gallery from another way to seed', () => {
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SeedPage />);
    fireEvent.click(screen.getByTestId('mode-card-csv'));
    expect(screen.getByTestId('csv-upload-wizard')).toBeDefined();

    fireEvent.click(screen.getByTestId('back-to-modes'));
    expect(screen.getByTestId('template-gallery')).toBeDefined();
    expect(screen.getByTestId('seed-mode-selector')).toBeDefined();
  });

  it('offers no way back from the CSV import while an import runs: leaving stopped nothing', () => {
    flowState.csvRuns = true;
    try {
      useOrgStore.setState({ orgs: mockOrgs });
      render(<SeedPage />);
      fireEvent.click(screen.getByTestId('mode-card-csv'));

      expect(screen.getByTestId('csv-upload-wizard')).toBeDefined();
      expect(screen.queryByTestId('back-to-modes')).toBeNull();
    } finally {
      flowState.csvRuns = false;
    }
  });

  it('no longer says on the CSV and clone cards that what they write cannot be removed: Earlier seeds takes it back', () => {
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SeedPage />);

    for (const card of ['csv', 'clone']) {
      expect(screen.queryByTestId(`mode-card-${card}-not-removable`)).toBeNull();
      expect(screen.getByTestId(`mode-card-${card}`).textContent).not.toMatch(/cannot be removed/);
    }
  });

  it('goes back to the gallery from the wizard', () => {
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SeedPage />);
    fireEvent.click(screen.getByTestId('mode-card-generate'));
    expect(screen.getByTestId('seed-wizard')).toBeDefined();

    fireEvent.click(screen.getByTestId('back-to-modes'));
    expect(screen.getByTestId('template-gallery')).toBeDefined();
  });

  it('asks the extension for neither a personal-data scan nor a SOQL draft', () => {
    // Both were set up on every render of the page, the scan sent on the
    // configure step: neither served a seed, whose values are all generated.
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SeedPage />);
    fireEvent.click(screen.getByTestId('mode-card-generate'));

    expect(mutationTypes.has('seed:describe-object')).toBe(true);
    expect(mutationTypes.has('precheck:pii-scan')).toBe(false);
    expect(mutationTypes.has('ai:nl2soql')).toBe(false);
  });

  it('should display error from bridge query', () => {
    mockDescribeGlobalState = {
      data: null,
      loading: false,
      error: 'Connection failed',
      refetch: mockDescribeGlobalRefetch,
    };
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SeedPage />);
    // Open the wizard, where the error is displayed
    fireEvent.click(screen.getByTestId('mode-card-generate'));

    expect(screen.getByTestId('seed-error')).toBeDefined();
    expect(screen.getByText('Connection failed')).toBeDefined();
  });

  it('should show InfoTooltip on the Select step header', () => {
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SeedPage />);
    fireEvent.click(screen.getByTestId('mode-card-generate'));
    expect(screen.getByTestId('info-tooltip-seed.stepHelp.selectObjects')).toBeDefined();
  });

  it('takes a persona chosen in the wizard, and says which, the choice folded away', () => {
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SeedPage />);
    fireEvent.click(screen.getByTestId('mode-card-generate'));
    const choice = screen.getByTestId('seed-persona-choice') as HTMLDetailsElement;
    // jsdom does not unfold a <details> on a click of its summary: unfolded by hand.
    choice.open = true;
    fireEvent(choice, new Event('toggle'));
    expect(choice.open).toBe(true);
    fireEvent.click(screen.getByTestId('mock-persona-select'));

    expect(choice.open).toBe(false);
    expect(choice.textContent).toContain('Persona chosen: Test');
    expect(screen.getByTestId('seed-wizard')).toBeDefined();
  });

  it('names a built-in persona chosen in the interface language, not the one it came in', () => {
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SeedPage />);
    fireEvent.click(screen.getByTestId('mode-card-generate'));
    const choice = screen.getByTestId('seed-persona-choice') as HTMLDetailsElement;
    choice.open = true;
    fireEvent(choice, new Event('toggle'));
    fireEvent.click(screen.getByTestId('mock-persona-select-builtin'));

    expect(choice.textContent).toContain('Persona chosen: French insurer');
  });

  it('opens the clone wizard with the recommended source org selected when Home sends it here', () => {
    useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: 'org-1' });
    useAppStore.setState({
      navigationIntent: { route: 'seed', seedMode: 'clone', sourceOrgId: 'org-2' },
    });

    render(<SeedPage />);

    expect(screen.getByTestId('clone-wizard-container')).toBeDefined();
    expect((screen.getByTestId('clone-source-select') as HTMLSelectElement).value).toBe('org-2');
    expect(mockCloneDescribeMutate).toHaveBeenCalledWith({
      sourceOrgId: 'org-2',
      targetOrgId: 'org-1',
    });
    // Nothing runs: the preview and the production guard still come first.
    expect(mockCloneExecuteMutate).not.toHaveBeenCalled();
    expect(useAppStore.getState().navigationIntent).toBeNull();
  });

  it('opens the template gallery when Home recommends a quick seed', () => {
    useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: 'org-1' });
    useAppStore.setState({ navigationIntent: { route: 'seed', seedMode: 'quick-seed' } });

    render(<SeedPage />);

    expect(screen.getByTestId('template-gallery')).toBeDefined();
    expect(screen.queryByTestId('clone-wizard-container')).toBeNull();
  });

  it('hands the gallery the template a link names, on the org it names, and forgets it once opened', () => {
    useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: 'org-1' });
    useAppStore.setState({
      navigationIntent: {
        route: 'seed',
        seedMode: 'quick-seed',
        seedTemplateId: 'saved-uat-refresh',
        targetOrgId: 'org-2',
      },
    });

    render(<SeedPage />);
    expect(screen.getByTestId('template-gallery').dataset.openTemplate).toBe('saved-uat-refresh');
    fireEvent.click(screen.getByTestId('mock-open-named'));

    expect(screen.getByTestId('quick-seed-confirm').textContent).toContain('UAT refresh set');
    expect((screen.getByTestId('quick-seed-org-selector') as HTMLSelectElement).value).toBe(
      'org-2',
    );
    // Back on the gallery, it opens the template no second time.
    fireEvent.click(screen.getByTestId('btn-quick-seed-back'));
    expect(screen.getByTestId('template-gallery').dataset.openTemplate).toBe('');
  });

  describe('a template a link names', () => {
    const asked = 'prebuilt-service-cloud-starter';
    /** The link's ask, as it reaches a page already up. */
    const follow = (seedTemplateId = asked) =>
      act(() => {
        useAppStore.getState().navigate('seed', { seedMode: 'quick-seed', seedTemplateId });
      });
    const openTemplate = () => screen.getByTestId('template-gallery').dataset.openTemplate;

    beforeEach(() => {
      useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: 'org-1' });
      useAppStore.setState({ navigationIntent: null, linkedSeedTemplateId: undefined });
    });

    it('opens on a page already up, from its gallery, and starts nothing', () => {
      render(<SeedPage />);
      follow();
      expect(openTemplate()).toBe(asked);
      expect(useAppStore.getState().navigationIntent).toBeNull();
      fireEvent.click(screen.getByTestId('mock-open-named'));
      expect(screen.getByTestId('quick-seed-confirm')).toBeDefined();
      // A link writes nothing: Start is still to press.
      expect(mockExecuteSeedMutate).not.toHaveBeenCalled();
      expect(screen.queryByTestId('seed-link-kept')).toBeNull();
    });

    it('never takes the place of a confirmation being read: it stays, and the page says so', () => {
      // Start is on that confirmation: another template put under the pointer
      // is the one the click would write.
      render(<SeedPage />);
      fireEvent.click(screen.getByTestId('mock-template-select'));
      const before = screen.getByTestId('quick-seed-confirm').textContent;

      follow();

      expect(screen.getByTestId('quick-seed-confirm').textContent).toBe(before);
      expect(screen.getByTestId('seed-link-kept').textContent).toBe(
        'A link asks for Service Cloud Starter. What you have open was kept: finish it or go back, then open the link again.',
      );
      expect(useAppStore.getState().navigationIntent).toBeNull();

      // Back on the gallery, the sentence goes, and the link opened again is followed.
      fireEvent.click(screen.getByTestId('btn-quick-seed-back'));
      expect(screen.queryByTestId('seed-link-kept')).toBeNull();
      expect(openTemplate()).toBe('');
      follow();
      expect(openTemplate()).toBe(asked);
    });

    it('says nothing when its own confirmation is the one open', () => {
      render(<SeedPage />);
      follow();
      fireEvent.click(screen.getByTestId('mock-open-named'));

      follow();

      expect(screen.getByTestId('quick-seed-confirm')).toBeDefined();
      expect(screen.queryByTestId('seed-link-kept')).toBeNull();
    });

    it.each(['generate', 'csv', 'clone'])('leaves %s where it is, and says so', (way) => {
      render(<SeedPage />);
      fireEvent.click(screen.getByTestId(`mode-card-${way}`));

      follow();

      expect(screen.queryByTestId('template-gallery')).toBeNull();
      expect(screen.getByTestId('seed-link-kept')).toBeDefined();
    });

    it('leaves a removal open in History, which the start holds too, and is followed once it is hidden', async () => {
      // Its typed confirmation, then its Stop: the gallery left, they went with it.
      mockRunsKept = [
        {
          runId: 'op-1',
          targetOrgId: 'org-1',
          startedAt: '2026-10-18T08:00:00.000Z',
          endedAt: '2026-10-18T08:01:00.000Z',
          created: 5,
          left: [{ objectApiName: 'Account', count: 5 }],
        },
      ];
      render(<SeedPage />);
      const toggle = await screen.findByTestId('seed-run-history-toggle-op-1');
      fireEvent.click(toggle);

      follow();

      expect(openTemplate()).toBe('');
      expect(screen.getByTestId('seed-link-kept')).toBeDefined();

      fireEvent.click(toggle);
      expect(screen.queryByTestId('seed-link-kept')).toBeNull();
      follow();
      expect(openTemplate()).toBe(asked);
    });

    describe('followed while a fill reads its org', () => {
      /** A page up on a fill whose org is still being read, a link followed meanwhile. */
      const followWhileReading = (fillAgain?: true) => {
        useAppStore.setState({
          navigationIntent: {
            route: 'seed',
            seedMode: 'fill',
            targetOrgId: 'org-2',
            ...(fillAgain ? { fillAgain } : {}),
          },
        });
        mockOwnObjectsState = { ...mockOwnObjectsState, data: null, loading: true };
        const page = render(<SeedPage />);
        expect(screen.getByTestId('seed-fill-reading')).toBeDefined();
        follow();
        return {
          /** The org's answer: its own objects, by the records each holds. */
          read: (records: number[]) => {
            mockOwnObjectsState = {
              ...mockOwnObjectsState,
              loading: false,
              data: {
                orgId: 'org-2',
                objects: records.map((count, at) => ({
                  apiName: ['Agency__c', 'Invoice__c'][at],
                  label: 'Agency',
                  records: count,
                })),
              },
            };
            page.rerender(<SeedPage />);
          },
        };
      };

      it('says the link was kept for later when the fill opens a confirmation, and goes on saying it', () => {
        followWhileReading().read([]);
        expect(openTemplate()).toBe('prebuilt-crm-starter');
        expect(screen.getByTestId('seed-link-kept')).toBeDefined();

        fireEvent.click(screen.getByTestId('mock-open-named'));

        expect(screen.getByTestId('quick-seed-confirm')).toBeDefined();
        expect(screen.getByTestId('seed-link-kept').textContent).toContain('Service Cloud Starter');
      });

      it('says it when the fill opens the wizard', () => {
        followWhileReading().read([0]);

        expect(screen.queryByTestId('template-gallery')).toBeNull();
        expect(screen.getByTestId('seed-link-kept')).toBeDefined();
      });

      it('is followed when the fill lands on the gallery, where nothing is open', () => {
        followWhileReading(true).read([]);

        expect(openTemplate()).toBe(asked);
        expect(screen.queryByTestId('seed-link-kept')).toBeNull();
      });
    });

    it('waits for the first org: the page shows how to connect one, then the template', () => {
      useOrgStore.setState({ orgs: [], selectedOrgId: null });
      useAppStore.setState({
        navigationIntent: { route: 'seed', seedMode: 'quick-seed', seedTemplateId: asked },
      });
      render(<SeedPage />);
      expect(screen.queryByTestId('template-gallery')).toBeNull();
      expect(screen.getByRole('button', { name: en.emptyState.connectOrg })).toBeDefined();

      act(() => useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: 'org-1' }));

      expect(openTemplate()).toBe(asked);
    });

    it.each([
      ['by itself', undefined, 'org-1'],
      ['by the fill Organizations offers', { seedMode: 'fill', targetOrgId: 'org-2' }, 'org-2'],
    ] as const)(
      'is there on the way back from Organizations, %s, and once only',
      (_way, back, org) => {
        useOrgStore.setState({ orgs: [], selectedOrgId: null });
        useAppStore.setState({
          navigationIntent: { route: 'seed', seedMode: 'quick-seed', seedTemplateId: asked },
        });
        const first = render(<SeedPage />);
        fireEvent.click(screen.getByRole('button', { name: en.emptyState.connectOrg }));
        expect(useAppStore.getState().currentRoute).toBe('orgs');
        first.unmount();
        act(() => useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: 'org-1' }));

        act(() => useAppStore.getState().navigate('seed', back));
        const second = render(<SeedPage />);

        expect(openTemplate()).toBe(asked);
        expect(screen.queryByTestId('seed-fill-reading')).toBeNull();
        fireEvent.click(screen.getByTestId('mock-open-named'));
        expect((screen.getByTestId('quick-seed-org-selector') as HTMLSelectElement).value).toBe(
          org,
        );
        expect(mockExecuteSeedMutate).not.toHaveBeenCalled();
        second.unmount();

        act(() => useAppStore.getState().navigate('seed'));
        render(<SeedPage />);
        expect(openTemplate()).toBe('');
      },
    );

    it('gives way to another way to seed asked on the way back', () => {
      useOrgStore.setState({ orgs: [], selectedOrgId: null });
      useAppStore.setState({
        navigationIntent: { route: 'seed', seedMode: 'quick-seed', seedTemplateId: asked },
      });
      const first = render(<SeedPage />);
      first.unmount();
      act(() => useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: 'org-1' }));

      act(() => useAppStore.getState().navigate('seed', { seedMode: 'csv' }));
      render(<SeedPage />);

      expect(screen.queryByTestId('template-gallery')).toBeNull();
    });
  });

  it('names no template to open when the link names none', () => {
    useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: 'org-1' });
    useAppStore.setState({ navigationIntent: { route: 'seed', seedMode: 'quick-seed' } });

    render(<SeedPage />);

    expect(screen.getByTestId('template-gallery').dataset.openTemplate).toBe('');
  });

  describe('the fill of an org, as its hero asks it', () => {
    /** The wizard's list of objects, the org's own among them. */
    const describedObjects = ['Account', 'Contact', 'Agency__c', 'Invoice__c', 'Payment__c'].map(
      (apiName) => ({ apiName, label: apiName, recordCount: 0, dependencies: [] }),
    );

    beforeEach(() => {
      useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: 'org-1' });
      useAppStore.setState({
        navigationIntent: { route: 'seed', seedMode: 'fill', targetOrgId: 'org-2' },
      });
      mockDescribeGlobalState = { ...mockDescribeGlobalState, data: { objects: describedObjects } };
    });

    it('opens the wizard on the org named, its own objects that hold no record ticked, and says why', () => {
      mockOwnObjectsState = {
        ...mockOwnObjectsState,
        data: {
          orgId: 'org-2',
          objects: [
            { apiName: 'Agency__c', label: 'Agency', records: 0 },
            { apiName: 'Invoice__c', label: 'Invoice', records: 0 },
            { apiName: 'Payment__c', label: 'Payment', records: 12 },
          ],
        },
      };

      render(<SeedPage />);

      expect(screen.queryByTestId('template-gallery')).toBeNull();
      expect((screen.getByTestId('org-selector') as HTMLSelectElement).value).toBe('org-2');
      expect(screen.getByTestId('obj-Agency__c').getAttribute('aria-checked')).toBe('true');
      expect(screen.getByTestId('obj-Invoice__c').getAttribute('aria-checked')).toBe('true');
      expect(screen.getByTestId('obj-Payment__c').getAttribute('aria-checked')).toBe('false');
      expect(screen.getByTestId('seed-fill-ticked').textContent).toBe(
        'dev2 has 2 objects of its own with no record yet: they are ticked.',
      );
      // Nothing runs: the wizard's own steps and its confirmation come first.
      expect(mockExecuteSeedMutate).not.toHaveBeenCalled();
      expect(useAppStore.getState().navigationIntent).toBeNull();
    });

    it("opens CRM Starter's confirmation on the org named when its own objects all hold records, Other templates beside Start", () => {
      mockOwnObjectsState = {
        ...mockOwnObjectsState,
        data: {
          orgId: 'org-2',
          objects: [{ apiName: 'Invoice__c', label: 'Invoice', records: 3 }],
        },
      };

      render(<SeedPage />);
      expect(screen.getByTestId('template-gallery').dataset.openTemplate).toBe(
        'prebuilt-crm-starter',
      );
      fireEvent.click(screen.getByTestId('mock-open-named'));

      const selector = screen.getByTestId('quick-seed-org-selector') as HTMLSelectElement;
      expect(selector.value).toBe('org-2');
      expect(screen.getByTestId('btn-quick-seed-back').textContent).toBe('Other templates');
      // Nothing is written before Start.
      expect(mockExecuteSeedMutate).not.toHaveBeenCalled();

      fireEvent.click(screen.getByTestId('btn-quick-seed-back'));
      expect(screen.getByTestId('template-gallery').dataset.openTemplate).toBe('');
    });

    it('opens CRM Starter on an org that holds no object of its own', () => {
      mockOwnObjectsState = { ...mockOwnObjectsState, data: { orgId: 'org-2', objects: [] } };

      render(<SeedPage />);

      expect(screen.getByTestId('template-gallery').dataset.openTemplate).toBe(
        'prebuilt-crm-starter',
      );
    });

    it('opens the gallery for a fill again: the org was filled', () => {
      useAppStore.setState({
        navigationIntent: {
          route: 'seed',
          seedMode: 'fill',
          targetOrgId: 'org-2',
          fillAgain: true,
        },
      });
      mockOwnObjectsState = { ...mockOwnObjectsState, data: { orgId: 'org-2', objects: [] } };

      render(<SeedPage />);

      expect(screen.getByTestId('template-gallery').dataset.openTemplate).toBe('');
      fireEvent.click(screen.getByTestId('mock-template-select'));
      expect(screen.getByTestId('btn-quick-seed-back').textContent).toBe('Back');
    });

    it('opens the gallery when the org would not say what it holds: an unread org is never taken for empty', () => {
      mockOwnObjectsState = { ...mockOwnObjectsState, error: 'Session expired' };

      render(<SeedPage />);

      expect(screen.getByTestId('template-gallery')).toBeDefined();
      expect(screen.getByTestId('template-gallery').dataset.openTemplate).toBe('');
      expect(screen.queryByTestId('seed-fill-reading')).toBeNull();
    });

    it('opens CRM Starter on the org a fill asked once the page is up, not on the org an earlier template was set on', () => {
      useAppStore.setState({ navigationIntent: null });
      mockOwnObjectsState = { ...mockOwnObjectsState, data: { orgId: 'org-2', objects: [] } };
      render(<SeedPage />);
      fireEvent.click(screen.getByTestId('mock-template-select'));
      fireEvent.change(screen.getByTestId('quick-seed-org-selector'), {
        target: { value: 'org-1' },
      });
      fireEvent.click(screen.getByTestId('btn-quick-seed-back'));

      act(() => {
        useAppStore.getState().navigate('seed', { seedMode: 'fill', targetOrgId: 'org-2' });
      });
      fireEvent.click(screen.getByTestId('mock-open-named'));

      const selector = screen.getByTestId('quick-seed-org-selector') as HTMLSelectElement;
      expect(selector.value).toBe('org-2');
    });

    it('takes a fill asked once the page is up, on its start with nothing under way', () => {
      useAppStore.setState({ navigationIntent: null });
      mockOwnObjectsState = {
        ...mockOwnObjectsState,
        data: {
          orgId: 'org-2',
          objects: [{ apiName: 'Invoice__c', label: 'Invoice', records: 0 }],
        },
      };
      render(<SeedPage />);
      expect(screen.getByTestId('template-gallery')).toBeDefined();

      act(() => {
        useAppStore.getState().navigate('seed', { seedMode: 'fill', targetOrgId: 'org-2' });
      });

      expect(screen.queryByTestId('template-gallery')).toBeNull();
      expect((screen.getByTestId('org-selector') as HTMLSelectElement).value).toBe('org-2');
      expect(screen.getByTestId('obj-Invoice__c').getAttribute('aria-checked')).toBe('true');
      expect(useAppStore.getState().navigationIntent).toBeNull();
    });

    it('leaves a wizard already open where it is when a fill is asked', () => {
      useAppStore.setState({ navigationIntent: null });
      mockOwnObjectsState = {
        ...mockOwnObjectsState,
        data: {
          orgId: 'org-2',
          objects: [{ apiName: 'Invoice__c', label: 'Invoice', records: 0 }],
        },
      };
      render(<SeedPage />);
      fireEvent.click(screen.getByTestId('mode-card-generate'));
      fireEvent.change(screen.getByTestId('org-selector'), { target: { value: 'org-1' } });

      act(() => {
        useAppStore.getState().navigate('seed', { seedMode: 'fill', targetOrgId: 'org-2' });
      });

      expect((screen.getByTestId('org-selector') as HTMLSelectElement).value).toBe('org-1');
      expect(useAppStore.getState().navigationIntent).toBeNull();
    });

    it('says it reads the org, and shows neither the gallery nor the wizard meanwhile', () => {
      render(<SeedPage />);

      expect(screen.getByTestId('seed-fill-reading').textContent).toBe(
        'Reading the objects of dev2…',
      );
      expect(screen.queryByTestId('template-gallery')).toBeNull();
      expect(screen.queryByTestId('org-selector')).toBeNull();
    });
  });

  it("opens on its test data for an Agentforce agent when the launcher's row names it, the keyboard on its heading", async () => {
    useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: 'org-1' });
    useAppStore.setState({ navigationIntent: { route: 'seed', seedSection: 'scenario' } });

    render(<SeedPage />);

    const heading = screen.getByRole('heading', { name: 'Test data for an Agentforce agent' });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(screen.getByTestId('template-gallery')).toBeDefined();
    expect(useAppStore.getState().navigationIntent).toBeNull();
  });

  describe('the launcher’s row for an Agentforce agent’s test data, on a page already up', () => {
    // The panel kept alive, the row's ask reaches the page once drawn: it
    // was left in the store, and the page stayed where it was.
    const ask = () =>
      act(() => {
        useAppStore.getState().navigate('seed', { seedSection: 'scenario' });
      });

    beforeEach(() => {
      useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: 'org-1' });
      useAppStore.setState({ navigationIntent: null });
    });

    it('takes the keyboard and the view to the heading of its test data, from the gallery', async () => {
      render(<SeedPage />);
      screen.getByTestId('seed-open-forge').focus();

      ask();

      const heading = screen.getByRole('heading', { name: 'Test data for an Agentforce agent' });
      await waitFor(() => expect(document.activeElement).toBe(heading));
      expect(useAppStore.getState().navigationIntent).toBeNull();
    });

    it('leaves the wizard for it, as the wizard’s Back does, the wizard kept', async () => {
      render(<SeedPage />);
      fireEvent.click(screen.getByTestId('mode-card-generate'));
      fireEvent.change(screen.getByTestId('org-selector'), { target: { value: 'org-2' } });

      ask();

      const heading = screen.getByRole('heading', { name: 'Test data for an Agentforce agent' });
      await waitFor(() => expect(document.activeElement).toBe(heading));
      fireEvent.click(screen.getByTestId('mode-card-generate'));
      expect((screen.getByTestId('org-selector') as HTMLSelectElement).value).toBe('org-2');
    });

    it('keeps a CSV import where it is, which leaving would drop, and forgets the ask', () => {
      render(<SeedPage />);
      fireEvent.click(screen.getByTestId('mode-card-csv'));

      ask();

      expect(screen.getByTestId('csv-upload-wizard')).toBeDefined();
      expect(screen.queryByTestId('template-gallery')).toBeNull();
      expect(useAppStore.getState().navigationIntent).toBeNull();
    });
  });

  it('leaves the keyboard where it is when no part of the page was named', () => {
    useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: 'org-1' });
    useAppStore.setState({ navigationIntent: { route: 'seed', seedMode: 'quick-seed' } });

    render(<SeedPage />);

    expect(document.activeElement).toBe(document.body);
  });

  it('opens CSV Upload when Migration sends a CSV file of records here', () => {
    // Migration's "CSV or JSON file" read the file's column names and dropped
    // its rows; CSV Upload loads them.
    useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: 'org-1' });
    useAppStore.setState({ navigationIntent: { route: 'seed', seedMode: 'csv' } });

    render(<SeedPage />);

    expect(screen.getByTestId('csv-upload-wizard')).toBeDefined();
    expect(screen.queryByTestId('template-gallery')).toBeNull();
    expect(useAppStore.getState().navigationIntent).toBeNull();
  });

  it('selects the recommended org once a template is picked', () => {
    useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: 'org-1' });
    useAppStore.setState({
      navigationIntent: { route: 'seed', seedMode: 'quick-seed', targetOrgId: 'org-2' },
    });

    render(<SeedPage />);
    fireEvent.click(screen.getByTestId('mock-template-select'));

    const selector = screen.getByTestId('quick-seed-org-selector') as HTMLSelectElement;
    expect(selector.value).toBe('org-2');
  });

  it('preselects the org selected in the panel when the recommendation named none', () => {
    useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: 'org-1' });
    useAppStore.setState({ navigationIntent: { route: 'seed', seedMode: 'quick-seed' } });

    render(<SeedPage />);
    fireEvent.click(screen.getByTestId('mock-template-select'));

    const selector = screen.getByTestId('quick-seed-org-selector') as HTMLSelectElement;
    expect(selector.value).toBe('org-1');
  });

  it('reached without a recommendation, opens on the gallery and a template on its one confirmation, the org preselected', () => {
    // From the launcher or Welcome the page opened on a mode selector, and the
    // template's org step asked for an org the panel had selected already.
    useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: 'org-2' });

    render(<SeedPage />);
    fireEvent.click(screen.getByTestId('mock-template-select'));

    expect(screen.getByTestId('quick-seed-confirm')).toBeDefined();
    expect((screen.getByTestId('quick-seed-org-selector') as HTMLSelectElement).value).toBe(
      'org-2',
    );
    expect(screen.getAllByRole('button', { name: 'Start seeding' })).toHaveLength(1);
    expect(screen.queryByTestId('template-gallery')).toBeNull();
  });
  it('hands the keyboard back to the card a template was picked from, once Back leaves its confirmation', () => {
    // Back unmounts with the flow, and its focus fell to <body>.
    useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: 'org-2' });

    render(<SeedPage />);
    fireEvent.click(screen.getByTestId('mock-template-select'));
    const back = screen.getByTestId('btn-quick-seed-back');
    back.focus();
    fireEvent.click(back);

    expect(document.activeElement).toBe(screen.getByTestId('btn-use-template'));
  });

  it("opens a scenario's review in place of the gallery, and hands the keyboard back to its card on Back", async () => {
    useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: 'org-2' });

    render(<SeedPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Review the scenario Online shop orders' }));

    const back = await screen.findByTestId('btn-scenario-back');
    expect(screen.queryByTestId('template-gallery')).toBeNull();
    expect(screen.getByTestId('scenario-review').textContent).toContain(RETAIL_ORDERS_PACK.name);
    back.focus();
    fireEvent.click(back);

    expect(screen.getByTestId('template-gallery')).toBeDefined();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Review the scenario Online shop orders' }),
    );
  });

  it('saves the template the run was sent when Save as template is clicked on the results', () => {
    quickSeed.forceIdle = true;
    useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: 'org-1' });
    mockDescribeGlobalState = {
      data: {
        objects: [{ apiName: 'Account', label: 'Account', recordCount: 0, dependencies: [] }],
      },
      loading: false,
      error: null,
      refetch: mockDescribeGlobalRefetch,
    };
    const { rerender } = render(<SeedPage />);
    fireEvent.click(screen.getByTestId('mode-card-generate'));
    fireEvent.change(screen.getByTestId('org-selector'), { target: { value: 'org-1' } });
    fireEvent.click(screen.getByTestId('obj-Account'));
    fireEvent.click(screen.getByTestId('seed-wizard-next'));
    answerDescribe(rerender, 'Account', [describedField('Name', 'string', { length: 255 })]);
    fireEvent.click(screen.getByTestId('seed-wizard-next'));
    fireEvent.click(screen.getByTestId('seed-wizard-finish'));

    expect(mockExecuteSeedMutate).toHaveBeenCalledOnce();
    const sent = (mockExecuteSeedMutate.mock.calls[0][0] as { template: SeedTemplate }).template;

    mockExecuteSeedState = {
      ...mockExecuteSeedState,
      data: {
        templateId: sent.id,
        operationId: 'op-1',
        status: 'success',
        objectResults: [],
        totalRecordsCreated: 100,
        totalRecordsFailed: 0,
        duration: 10,
        timestamp: '2026-01-01T00:00:00Z',
      },
    };
    rerender(<SeedPage />);

    const save = screen.getByTestId('btn-save-template') as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    fireEvent.click(save);

    expect(mockSaveTemplateMutate).toHaveBeenCalledOnce();
    const saved = (mockSaveTemplateMutate.mock.calls[0][0] as { template: SeedTemplate }).template;
    expect(saved.id).toBeUndefined();
    expect(saved.objects).toEqual(sent.objects);
    expect(saved.objects.map((o) => o.objectApiName)).toEqual(['Account']);
  });

  describe('a run that skips the configure step', () => {
    const THREE = ['Account', 'Contact', 'Opportunity'];

    beforeEach(() => {
      quickSeed.forceIdle = true;
      useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: 'org-1' });
      listObjects(THREE);
    });

    it('sends three objects with the rules their describes gave, where it sent none', () => {
      // Below five objects the configure step is skipped, and the describes
      // only happened there: every such run went out with `fieldRules: []`
      // and the extension refused it.
      const { rerender } = pickAndMoveOn(THREE);

      expect(screen.getByTestId('seed-step-execute-content')).toBeDefined();
      for (const name of THREE) answerDescribe(rerender, name, THREE_OBJECT_DESCRIBES[name]);
      // Each object is asked for once, the next when the last has answered.
      const asked = mockDescribeFieldsMutate.mock.calls.map(
        (call) => (call[0] as { objectApiName: string }).objectApiName,
      );
      expect(asked).toEqual(THREE);

      fireEvent.click(screen.getByTestId('seed-wizard-next'));
      fireEvent.click(screen.getByTestId('seed-wizard-finish'));

      expect(mockExecuteSeedMutate).toHaveBeenCalledOnce();
      const sent = (mockExecuteSeedMutate.mock.calls[0][0] as { template: SeedTemplate }).template;
      expect(
        Object.fromEntries(
          sent.objects.map((o) => [o.objectApiName, o.fieldRules.map((r) => r.ruleType)]),
        ),
      ).toEqual({
        Account: ['faker'],
        Contact: ['faker', 'reference'],
        Opportunity: ['faker', 'faker', 'picklist_random'],
      });
    });

    it('waits for every describe before it lets the run go, and says so', () => {
      const { rerender } = pickAndMoveOn(THREE);
      /** Whether Next says it cannot be used yet. */
      const nextUnavailable = (): boolean =>
        screen.getByTestId('seed-wizard-next').getAttribute('aria-disabled') === 'true';

      expect(screen.getByTestId('seed-fields-status').textContent).toBe(
        'Reading the fields of the selected objects...',
      );
      expect(nextUnavailable()).toBe(true);

      answerDescribe(rerender, 'Account', THREE_OBJECT_DESCRIBES.Account);
      answerDescribe(rerender, 'Contact', THREE_OBJECT_DESCRIBES.Contact);
      expect(nextUnavailable()).toBe(true);

      answerDescribe(rerender, 'Opportunity', THREE_OBJECT_DESCRIBES.Opportunity);
      expect(screen.getByTestId('seed-fields-status').textContent).toBe(
        'Using default field rules.',
      );
      expect(nextUnavailable()).toBe(false);
    });

    it('offers the relations on the execute step, and sends the one added there', () => {
      const { rerender } = pickAndMoveOn(THREE);
      for (const name of THREE) answerDescribe(rerender, name, THREE_OBJECT_DESCRIBES[name]);

      fireEvent.click(screen.getByTestId('add-relation-btn'));
      expect(screen.getByTestId('relation-0-planned').textContent).toBe(
        'Contact: up to 300 records — parents: 100 × Account, created by this run.',
      );
      fireEvent.click(screen.getByTestId('seed-wizard-next'));
      fireEvent.click(screen.getByTestId('seed-wizard-finish'));

      const sent = (mockExecuteSeedMutate.mock.calls[0][0] as { template: SeedTemplate }).template;
      expect(sent.relations).toEqual([
        {
          childObject: 'Contact',
          lookupField: 'AccountId',
          parentObject: 'Account',
          parents: { kind: 'generated' },
          distribution: { mode: 'perParent', count: 3 },
        },
      ]);
      const contact = sent.objects.find((o) => o.objectApiName === 'Contact');
      expect(contact?.recordCount).toBe(300);
      expect(contact?.fieldRules.map((r) => r.fieldApiName)).toEqual(['LastName']);
    });

    it('says on the execute step what the org runs, and holds the run past the emails it has left', () => {
      // Each contact makes the org send two single emails, fifteen left today:
      // the 100 contacts the wizard plans would take it past them.
      mockAutomationState = {
        ...mockAutomationState,
        data: {
          orgId: 'org-1',
          objects: THREE,
          preview: {
            org: 'Dev Sandbox',
            objectsRead: THREE,
            objects: [
              {
                objectApiName: 'Contact',
                entries: [
                  {
                    kind: 'flow',
                    name: 'Welcome Email',
                    when: 'after',
                    emails: 2,
                    messages: [],
                    creates: [],
                    afterCommit: false,
                    bypasses: [],
                    keptQuiet: false,
                    unread: false,
                  },
                ],
              },
            ],
            emailsPerRecord: [
              {
                objectApiName: 'Contact',
                limit: 'SingleEmail',
                perRecord: 2,
                sentBy: ['Welcome Email'],
              },
            ],
            limits: { SingleEmail: { max: 15, remaining: 15 } },
            alertsAsSingle: true,
            bypasses: [],
            bypassesHeld: [],
            unread: [],
            blinded: false,
            conditionsNotRead: 0,
          },
        },
      };
      const { rerender } = pickAndMoveOn(THREE);
      for (const name of THREE) answerDescribe(rerender, name, THREE_OBJECT_DESCRIBES[name]);

      expect(screen.getByTestId('seed-automation-entry-Contact-Welcome Email')).toBeDefined();
      expect(screen.getByRole('alert').textContent).toContain(
        'about 200, with 15 of 15 left today',
      );
      expect(screen.getByTestId('seed-wizard-next').getAttribute('aria-disabled')).toBe('true');

      // Seven contacts send fourteen: the run may go.
      fireEvent.click(screen.getByTestId('seed-wizard-back'));
      fireEvent.click(screen.getByTestId('seed-wizard-back'));
      fireEvent.change(screen.getByTestId('volume-Contact'), { target: { value: '7' } });
      fireEvent.click(screen.getByTestId('seed-wizard-next'));
      expect(screen.getByTestId('seed-step-execute-content')).toBeDefined();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByTestId('seed-automation-emails-SingleEmail').textContent).toContain(
        'about 14, with 15 of 15 left today',
      );
      expect(screen.getByTestId('seed-wizard-next').getAttribute('aria-disabled')).not.toBe('true');
    });

    it('says why the fields could not be read, and asks again on Retry', () => {
      const { rerender } = pickAndMoveOn(THREE);
      mockDescribeFieldsState = { ...mockDescribeFieldsState, error: 'INVALID_SESSION_ID' };
      rerender(<SeedPage />);

      expect(screen.getByTestId('seed-fields-status').textContent).toBe(
        'The fields of the selected objects could not be read: INVALID_SESSION_ID',
      );
      expect(screen.getByTestId('seed-wizard-next').getAttribute('aria-disabled')).toBe('true');

      mockDescribeFieldsMutate.mockClear();
      // As the mutation does: a reset clears the failure it holds.
      mockDescribeFieldsReset.mockImplementationOnce(() => {
        mockDescribeFieldsState = { ...mockDescribeFieldsState, error: null };
      });
      fireEvent.click(screen.getByTestId('seed-fields-retry'));

      expect(mockDescribeFieldsMutate).toHaveBeenCalledWith({
        orgId: 'org-1',
        objectApiName: 'Account',
      });
    });
  });
});

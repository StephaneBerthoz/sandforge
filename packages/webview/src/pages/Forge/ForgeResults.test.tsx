import { beforeAll, describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import ja from '../../i18n/locales/ja.json';
import type {
  BaseMessage,
  ForgeConfig,
  ForgeExecutionError,
  ForgeGraph,
  ForgeGraphNode,
  SalesforceOrg,
} from '@sandforge/shared';
import { useNotificationStore } from '../../stores/useNotificationStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { useRunDeletionStore } from '../../stores/useRunDeletionStore';
import { useAppStore } from '../../stores/useAppStore';
import {
  keyboardOn,
  nextScreenTakesTheKeyboard,
  pressFromTheKeyboard,
} from '../../test/keyboardFocus';
import { developerOrg, productionOrg } from '../Checkpoint/testing/checkpointFixtures';
import { ForgeResults, ID_REMAP_VIRTUALIZE_THRESHOLD } from './ForgeResults';
import { callNote, FORGE_GUIDE_URL } from '@sandforge/shared';
import { useForgeRunGateStore } from './runGate';
import { wholeOrgSampleResult } from './testing/wholeOrg';
import {
  ORPHAN_PARENTS_REPORT,
  RUN_NOTES,
  SECOND_PASS_REPORT,
  SKIPPED_WHOLE,
  TRAP_REFUSALS,
  UNMATCHED_REFERENCE_DATA,
} from './testing/forgeRunReports';
import { loadHintWords } from '../../hooks/useHintWords';
import { loadRunNotes } from '../../utils/useRunNotes';

/* ---- Mocks ---- */

const mockPostMessage = vi.fn();
const stableApi = {
  postMessage: (...args: unknown[]) => mockPostMessage(...args),
  getState: () => undefined,
  setState: () => undefined,
};
vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => stableApi,
  getVscodeApi: () => stableApi,
}));

/** The payloads of every message of `type` the screen posted. */
function sent<T>(type: string): T[] {
  return mockPostMessage.mock.calls
    .map((call) => call[0] as { payload: BaseMessage & { payload: T } })
    .filter((envelope) => envelope.payload.type === type)
    .map((envelope) => envelope.payload.payload);
}

/** Answer the last `requestType` message on `responseType`, correlated as a handler does. */
function replyTo(requestType: string, responseType: string, payload: unknown): void {
  const request = mockPostMessage.mock.calls
    .map((call) => call[0] as { payload: BaseMessage })
    .filter((envelope) => envelope.payload.type === requestType)
    .pop();
  if (!request) throw new Error(`no '${requestType}' message was sent`);
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          id: `resp-${responseType}`,
          type: responseType,
          timestamp: Date.now(),
          correlationId: request.payload.id,
          payload,
        },
      }),
    );
  });
}

const mockUpsertTemplate = vi.fn();

/** The configuration the run on screen was started with. */
const RUN_CONFIG: ForgeConfig = {
  inputMode: 'soql',
  soqlQuery: "SELECT Id FROM Account WHERE Industry = 'Energy'",
  objectSoqlFilters: { Account: "Industry = 'Energy'" },
  depth: 'full',
  maxNodes: 200,
  sourceOrgId: 'org-source',
  targetOrgId: 'org-target',
  anonymizePII: true,
  skipEmpty: false,
  batchSize: 'auto',
  maxRecordsPerObject: 200,
};

const RUN_RULES = {
  email: 'hash',
  phone: 'mask',
  name: 'fake',
  address: 'fake',
  ssn_id: 'redact',
  financial: 'hash',
  other: 'nullify',
} as const;

/**
 * Mock @tanstack/react-virtual: jsdom has no layout, so the real virtualizer
 * measures a zero-height scroll container and yields no rows at all. This
 * stand-in yields a fixed window (10 visible + overscan on both sides), which
 * is what makes "renders a window, not the whole list" observable in a test.
 */
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (opts: { count: number; estimateSize: () => number; overscan?: number }) => {
    const rowHeight = opts.estimateSize();
    const overscan = opts.overscan ?? 5;
    const visibleCount = Math.min(opts.count, 10 + overscan * 2);
    const items = Array.from({ length: visibleCount }, (_, i) => ({
      index: i,
      start: i * rowHeight,
      size: rowHeight,
    }));
    return {
      getVirtualItems: () => items,
      getTotalSize: () => opts.count * rowHeight,
    };
  },
}));

const mockReset = vi.fn();
const mockForgeAgain = vi.fn();
const mockReviewSimulation = vi.fn();
const mockSetPhase = vi.fn();
const mockSetGraph = vi.fn();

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
      estimatedApiCalls: 0,
      batchStrategy: 'auto' as const,
    },
    {
      objectApiName: 'Contact',
      recordCount: 20,
      fieldCount: 18,
      status: 'done' as const,
      progress: 100,
      included: true,
      piiFields: [] as string[],
      anonymizeFields: [] as string[],
      level: 1,
      successCount: 18,
      failureCount: 2,
      errors: ['FIELD_INTEGRITY_EXCEPTION'],
      createableFieldCount: 0,
      estimatedSizeMB: 0,
      estimatedApiCalls: 0,
      batchStrategy: 'auto' as const,
    },
    {
      objectApiName: 'Case',
      recordCount: 5,
      fieldCount: 10,
      status: 'skipped' as const,
      progress: 0,
      included: false,
      piiFields: [] as string[],
      anonymizeFields: [] as string[],
      level: 2,
      successCount: 0,
      failureCount: 0,
      errors: [] as string[],
      createableFieldCount: 0,
      estimatedSizeMB: 0,
      estimatedApiCalls: 0,
      batchStrategy: 'auto' as const,
    },
  ],
  edges: [],
  totalRecords: 35,
  estimatedSizeMB: 1.2,
  estimatedDurationSeconds: 10,
});

const mockLogs = [
  { id: 'log-1', timestamp: Date.now(), level: 'info' as const, message: 'Processing Account' },
  { id: 'log-2', timestamp: Date.now(), level: 'error' as const, message: 'Error on Case' },
];

const makeMockResult = () => ({
  id: 'exec-001',
  startedAt: Date.now() - 10_000,
  completedAt: Date.now(),
  totalRecords: 35,
  totalSuccess: 28,
  totalFailures: 2,
  status: 'partial' as const,
  graph: makeMockGraph(),
  idRemapCount: 42,
  idRemapTable: {} as Record<string, string>,
  truncatedObjects: [] as string[],
  duration: 10000,
  timestamp: '2026-03-20T10:00:00.000Z',
});

const makeErrorNode = (): ForgeGraphNode => ({
  objectApiName: 'Opportunity',
  recordCount: 8,
  fieldCount: 12,
  status: 'error' as const,
  progress: 40,
  included: true,
  piiFields: [] as string[],
  anonymizeFields: ['Email__c'] as string[],
  level: 1,
  successCount: 3,
  failureCount: 5,
  errors: ['UNABLE_TO_LOCK_ROW'],
  createableFieldCount: 0,
  estimatedSizeMB: 0,
  estimatedApiCalls: 5,
  batchStrategy: 'auto' as const,
});

const makeMockGraphWithError = () => {
  const base = makeMockGraph();
  return {
    ...base,
    nodes: [...base.nodes, makeErrorNode()],
    totalRecords: base.totalRecords + 8,
  };
};

let mockGraph = makeMockGraph();
let mockResult = makeMockResult();
/** What the run reported of the objects it adds beyond the graph, by name. */
let mockStatusesBeyondGraph: Record<string, string> = {};
/** The run's choice to copy the files of its records, as Review held it. */
let mockFileCopy = { enabled: false, maxFileSizeMB: 10, acceptedAsIs: false };
/** Review's box that mutes the target's automation, as the run on screen was started with it. */
let mockMuteAutomation = false;
/** Why the run shown stopped, when an error ended it, and the run it had written. */
let mockRunError: { message: string; stoppedRun: { forgeId: string } | null } | null = null;
const mockResetNodeStatuses = vi.fn(() => {
  mockGraph = {
    ...mockGraph,
    nodes: mockGraph.nodes.map((n) => ({ ...n, status: 'idle' as const, progress: 0 })),
  };
});
const mockSetExecutionRequestId = vi.fn();
/** The results screen a retry was started from, as the store is told it. */
const mockMarkRetry = vi.fn();
const mockCloneWholeOrgAgain = vi.fn();
/** The configuration of the run on screen. */
let mockConfig: ForgeConfig = RUN_CONFIG;
/** What the screen wrote into the store directly: a retry's fix, into its config. */
const mockSetState = vi.fn((partial: { config?: ForgeConfig }) => {
  if (partial.config) mockConfig = partial.config;
});

vi.mock('../../stores/useForgeStore', () => {
  const store = Object.assign(
    (selector: (state: Record<string, unknown>) => unknown) =>
      selector({
        get graph() {
          return mockGraph;
        },
        get result() {
          return mockResult;
        },
        get statusesBeyondGraph() {
          return mockStatusesBeyondGraph;
        },
        get runError() {
          return mockRunError;
        },
        reset: (...args: unknown[]) => mockReset(...args),
        forgeAgain: (...args: unknown[]) => mockForgeAgain(...args),
        reviewSimulation: () => mockReviewSimulation(),
        setPhase: (...args: unknown[]) => mockSetPhase(...args),
        setGraph: (...args: unknown[]) => mockSetGraph(...args),
        logs: mockLogs,
        get config() {
          return mockConfig;
        },
        anonymizationRules: RUN_RULES,
        anonymizationPresetId: 'preset:gdpr-default',
        upsertTemplate: (...args: unknown[]) => mockUpsertTemplate(...args),
      }),
    {
      getState: () => ({
        graph: mockGraph,
        result: mockResult,
        reset: mockReset,
        forgeAgain: mockForgeAgain,
        setPhase: mockSetPhase,
        setGraph: mockSetGraph,
        logs: mockLogs,
        config: mockConfig,
        anonymizationRules: RUN_RULES,
        fileCopy: mockFileCopy,
        muteAutomation: mockMuteAutomation,
        statusesBeyondGraph: mockStatusesBeyondGraph,
        runError: mockRunError,
        stoppedAt: null,
        runClock: null,
        resetNodeStatuses: mockResetNodeStatuses,
        setExecutionRequestId: mockSetExecutionRequestId,
        markRetry: mockMarkRetry,
        cloneWholeOrgAgain: mockCloneWholeOrgAgain,
      }),
      setState: (partial: { config?: ForgeConfig }) => mockSetState(partial),
    },
  );
  return { useForgeStore: store };
});

/* ---- Tests ---- */

/** The figure card whose label opens its text. */
function kpiCard(label: string): HTMLElement {
  const card = screen
    .getAllByTestId('kpi-card')
    .find((candidate) => candidate.textContent?.startsWith(label));
  if (!card) throw new Error(`no card labelled ${label}`);
  return card;
}

// The words of a hint and those of a run's lines, fetched by the first shown, are in.
beforeAll(async () => {
  await loadHintWords();
  await loadRunNotes();
});

describe('ForgeResults', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGraph = makeMockGraph();
    mockResult = makeMockResult();
    mockStatusesBeyondGraph = {};
    mockFileCopy = { enabled: false, maxFileSizeMB: 10, acceptedAsIs: false };
    mockMuteAutomation = false;
    mockRunError = null;
    mockConfig = RUN_CONFIG;
    useForgeRunGateStore.getState().clear();
    // No org is known by a name, nor any notice told, but those a test says.
    useOrgStore.setState({ orgs: [], selectedOrgId: null });
    useNotificationStore.setState({ notifications: [] });
  });

  it('should render with forge-results test id', () => {
    render(<ForgeResults />);
    expect(screen.getByTestId('forge-results')).toBeDefined();
  });

  it('tells a screen reader the clone finished, and what it wrote', () => {
    // The execution screen's announcer unmounts in the same pass that shows
    // the results, so its "complete" message was never spoken.
    render(<ForgeResults />);
    expect(screen.getByTestId('forge-results-status').textContent).toBe(
      screen.getByTestId('forge-results-outcome-sentence').textContent,
    );
    expect(screen.queryByTestId('forge-results-stopped')).toBeNull();
  });

  it('says a run an error stopped did not finish, and why, above what it had written', () => {
    // Shown from the execution screen's error: what it wrote, read as a
    // finished run's, was taken for the whole clone.
    mockResult = Object.assign(makeMockResult(), { forgeId: 'forge-stopped' });
    mockRunError = {
      message: 'INVALID_SESSION_ID: Session expired or invalid',
      stoppedRun: { forgeId: 'forge-stopped' },
    };
    render(<ForgeResults />);

    expect(screen.getByTestId('forge-results-stopped-message').textContent).toBe(
      'The run stopped before its end: INVALID_SESSION_ID: Session expired or invalid.',
    );
    const title = screen.getByTestId('forge-results-outcome-sentence').textContent;
    expect(title).toMatch(/^Stopped after copying 28 records into /);
    expect(screen.getByTestId('forge-results-status').textContent).toBe(
      `${title} The run stopped before its end: INVALID_SESSION_ID: Session expired or invalid.`,
    );
  });

  it('says under the error that stopped the run what it means and what to do, with its row in the guide', () => {
    // Said on the execution screen, and gone from the results of what the
    // run wrote, where the reader is when the time comes to do it.
    mockResult = Object.assign(makeMockResult(), { forgeId: 'forge-stopped' });
    mockRunError = {
      message: 'REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.',
      stoppedRun: { forgeId: 'forge-stopped' },
    };
    render(<ForgeResults />);

    const stopped = screen.getByTestId('forge-results-stopped');
    const hint = within(stopped).getByTestId('error-hint');
    expect(hint.textContent).toContain(i18n.t('errors.requestLimit.forge.explanation'));
    expect(hint.textContent).toContain(i18n.t('errors.requestLimit.forge.action'));
    expect(within(hint).getByRole('link').getAttribute('href')).toBe(
      `${FORGE_GUIDE_URL}#error-request-limit-exceeded`,
    );
  });

  it('should render 6 KPI cards', () => {
    render(<ForgeResults />);
    const cards = screen.getAllByTestId('kpi-card');
    expect(cards.length).toBe(6);
  });

  it('should display correct inserted count in KPI', () => {
    render(<ForgeResults />);
    const values = screen.getAllByTestId('kpi-value');
    // inserted = 10 (Account) + 18 (Contact) + 0 (Case) = 28
    expect(values[0].textContent).toBe('28');
  });

  it('counts the personal fields the run replaced, and none where it copied them as they were', () => {
    const [account, ...rest] = mockGraph.nodes;
    mockGraph = {
      ...mockGraph,
      nodes: [{ ...account, anonymizeFields: ['Phone', 'Name'] }, ...rest],
    };
    mockResult = { ...makeMockResult(), graph: mockGraph, config: RUN_CONFIG } as typeof mockResult;
    const { unmount } = render(<ForgeResults />);
    const replaced = (): string | null =>
      within(kpiCard('Personal fields replaced')).getByTestId('kpi-value').textContent;
    expect(replaced()).toBe('2');

    unmount();
    mockResult = {
      ...makeMockResult(),
      graph: mockGraph,
      config: { ...RUN_CONFIG, anonymizePII: false },
    } as typeof mockResult;
    render(<ForgeResults />);
    expect(replaced()).toBe('0');
  });

  it('names what a run that anonymized copied as it is of what the org classifies, and the objects the org did not say it of', () => {
    const classification = {
      requests: 2,
      refused: [{ objectApiName: 'Account', message: 'INSUFFICIENT_ACCESS' }],
      copied: [
        {
          objectApiName: 'Contact',
          fieldApiName: 'Refus_Contact__c',
          classification: { complianceGroups: ['GDPR'], classification: 'PII' as const },
          kind: 'optOut' as const,
        },
      ],
    };
    mockGraph = { ...mockGraph, classification };
    const { unmount } = render(<ForgeResults />);
    expect(screen.getByTestId('anonymization-classification-copied-opt-out').textContent).toContain(
      'Contact.Refus_Contact__c (GDPR)',
    );
    expect(screen.getByTestId('anonymization-classification').textContent).toContain(
      'Not read for Account: INSUFFICIENT_ACCESS',
    );
    unmount();

    // Turned off on Review after the read: the run copied every field as it is.
    mockConfig = { ...RUN_CONFIG, anonymizePII: false };
    render(<ForgeResults />);
    expect(screen.queryByTestId('anonymization-classification')).toBeNull();
    expect(screen.queryByTestId('anonymization-classification-copied-opt-out')).toBeNull();
  });

  it('names what the part a run took up copied as the source holds it', () => {
    mockResult = {
      ...makeMockResult(),
      config: RUN_CONFIG,
      copiedAsReadBefore: { objects: [{ objectApiName: 'Account', fields: ['Phone'] }] },
    } as typeof mockResult;
    render(<ForgeResults />);
    expect(screen.getByTestId('forge-copied-as-read-before').textContent).toContain(
      'Account: Phone',
    );
  });

  it('counts the objects the run skipped, not the records discovery counted in their tables', () => {
    // A node's count is discovery's, of its whole table: a clone of one record
    // that skipped a large table read as having skipped every row of it.
    const largeTable: ForgeGraphNode = {
      ...makeMockGraph().nodes[2],
      objectApiName: 'CaseHistory',
      recordCount: 48_000,
    };
    mockGraph = { ...mockGraph, nodes: [...mockGraph.nodes, largeTable] };
    render(<ForgeResults />);

    const card = screen.getAllByTestId('kpi-card')[1];
    expect(card.textContent).toContain('Objects skipped');
    expect(within(card).getByTestId('kpi-value').textContent).toBe('2');
  });

  it('says in the copied report how many objects the run skipped', async () => {
    const writeText = vi.fn((_text: string) => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
      writable: true,
    });
    try {
      render(<ForgeResults />);
      await act(async () => {
        fireEvent.click(screen.getByTestId('forge-copy-report'));
      });

      const report = writeText.mock.calls[0]?.[0] ?? '';
      expect(report).toContain('- Objects skipped: 1\n');
      expect(report).not.toContain('- Skipped:');
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('says in the copied report of a dry run what a real run would do, and that nothing was written', async () => {
    const writeText = vi.fn((_text: string) => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
      writable: true,
    });
    mockResult = {
      ...makeMockResult(),
      dryRun: true,
      createdCount: 0,
      wouldInsertCount: 12,
      linkedExistingCount: 6,
      linkedToCreatedCount: 1,
      writtenByThePlatformCount: 2,
    } as typeof mockResult;
    try {
      render(<ForgeResults />);
      await act(async () => {
        fireEvent.click(screen.getByTestId('forge-copy-report'));
      });

      const report = writeText.mock.calls[0]?.[0] ?? '';
      expect(report).toContain(
        [
          '- Dry run: nothing was written',
          '- Would be inserted: 12',
          '- Would be linked to existing: 3',
          '- Would be linked to records the run would create (refused as copies): 1',
          '- Would be written by the platform with the records the run would create: 2',
        ].join('\n'),
      );
      expect(report).not.toContain('- Inserted:');
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('should display idRemaps from result.idRemapCount, not inserted', () => {
    render(<ForgeResults />);
    // idRemaps = result.idRemapCount = 42, NOT inserted count of 28
    expect(within(kpiCard('Ids mapped')).getByTestId('kpi-value').textContent).toBe('42');
  });

  it('should display success rate in KPI', () => {
    render(<ForgeResults />);
    // successRate = round(28/35*100) = 80%
    expect(within(kpiCard('Success Rate')).getByTestId('kpi-value').textContent).toBe('80%');
  });

  describe('a run that says what it read', () => {
    /**
     * A record-scoped clone: discovery counted each whole table, and the run
     * read one account and three contacts. Cases were left out.
     */
    function clonedFromLargeTables(): void {
      const [account, contact, cases] = makeMockGraph().nodes;
      mockGraph = {
        ...makeMockGraph(),
        nodes: [
          { ...account, recordCount: 16_000 },
          { ...contact, recordCount: 48_000 },
          { ...cases, recordCount: 9_000 },
        ],
        totalRecords: 73_000,
      };
      mockResult = Object.assign(makeMockResult(), {
        graph: mockGraph,
        createdCount: 3,
        readByObject: [
          { objectApiName: 'Account', read: 1 },
          { objectApiName: 'Contact', read: 3 },
        ],
      });
    }

    /** The Records cell of each row, by object, in the order the table shows them. */
    function recordsColumn(): Array<[string, string]> {
      return screen.getAllByTestId('forge-results-row').map((row) => {
        const cells = row.querySelectorAll('td');
        return [cells[0].textContent ?? '', cells[1].textContent ?? ''];
      });
    }

    it('measures what it wrote against the records it read, not the tables they were cut from', () => {
      clonedFromLargeTables();
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-results-status').textContent).toBe(
        'Copied 3 of 4 records into the target org.',
      );
      const rate = kpiCard('Success Rate');
      expect(rate.textContent).toContain('Success Rate');
      expect(within(rate).getByTestId('kpi-value').textContent).toBe('75%');
    });

    it('shows per object the records it read, and none for an object it did not read', () => {
      clonedFromLargeTables();
      render(<ForgeResults />);

      expect(recordsColumn()).toEqual([
        ['Account', '1'],
        ['Case', '-'],
        ['Contact', '3'],
      ]);
    });

    it('sorts the records column by what it read, an object it did not read first', () => {
      clonedFromLargeTables();
      mockResult = Object.assign(mockResult, {
        readByObject: [
          { objectApiName: 'Account', read: 3 },
          { objectApiName: 'Contact', read: 1 },
        ],
      });
      render(<ForgeResults />);

      fireEvent.click(screen.getByTestId('forge-results-sort-records'));

      expect(recordsColumn()).toEqual([
        ['Case', '-'],
        ['Contact', '1'],
        ['Account', '3'],
      ]);
    });

    it('copies the records it read of each object into the report', async () => {
      clonedFromLargeTables();
      const writeText = vi.fn((_text: string) => Promise.resolve());
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText },
        configurable: true,
        writable: true,
      });
      try {
        render(<ForgeResults />);
        await act(async () => {
          fireEvent.click(screen.getByTestId('forge-copy-report'));
        });

        const report = writeText.mock.calls[0]?.[0] ?? '';
        expect(report).toContain('| Account | 1 | done | - |');
        expect(report).toContain('| Contact | 3 | done | FIELD_INTEGRITY_EXCEPTION |');
        expect(report).toContain('| Case | - | skipped | - |');
        expect(report).toContain('- Success Rate: 75%');
      } finally {
        Reflect.deleteProperty(navigator, 'clipboard');
      }
    });

    it('rates a run that read nothing because each of its reads failed at nothing written', () => {
      clonedFromLargeTables();
      mockResult = Object.assign(mockResult, {
        status: 'failure' as const,
        createdCount: 0,
        readByObject: [],
        failedReads: ['Account', 'Contact'],
      });
      render(<ForgeResults />);

      const rate = kpiCard('Success Rate');
      expect(within(rate).getByTestId('kpi-value').textContent).toBe('0%');
      expect(screen.getByTestId('forge-results-status').textContent).toBe(
        'Nothing was written to the target org. Could not be read, so not cloned: Account, Contact.',
      );
    });

    it('rates a run that had nothing to write at all it had to do', () => {
      clonedFromLargeTables();
      mockResult = Object.assign(mockResult, {
        status: 'success' as const,
        createdCount: 0,
        readByObject: [{ objectApiName: 'Account', read: 0 }],
      });
      render(<ForgeResults />);

      const rate = kpiCard('Success Rate');
      expect(within(rate).getByTestId('kpi-value').textContent).toBe('100%');
    });

    describe('when the read of an object failed', () => {
      /**
       * The clone of one account and three contacts, all written, whose read
       * of the account's opportunities failed: the run never learned how many
       * its scope held, and ended partial.
       */
      function opportunitiesUnread(): void {
        clonedFromLargeTables();
        mockResult = Object.assign(mockResult, {
          status: 'partial' as const,
          createdCount: 4,
          failedReads: ['Opportunity'],
        });
      }

      /** The note the page gives of the objects it could not read. */
      const NOTE = 'Could not be read, so not cloned: Opportunity.';

      it('names them under the sentence, out of the fold the rate is in', () => {
        opportunitiesUnread();
        render(<ForgeResults />);

        const rate = kpiCard('Success Rate');
        expect(within(rate).getByTestId('kpi-value').textContent).toBe('100%');
        const note = screen.getByTestId('forge-results-read-failed');
        expect(note.textContent).toBe(NOTE);
        expect(screen.getByTestId('forge-results-outcome-header').contains(note)).toBe(true);
        expect(screen.getByTestId('forge-results-outcome-detail').contains(note)).toBe(false);
        expect(screen.getByTestId('forge-results-outcome-detail').contains(rate)).toBe(true);
      });

      it('never shows the rate as a success', () => {
        opportunitiesUnread();
        render(<ForgeResults />);

        const rate = kpiCard('Success Rate');
        const icon = rate.querySelector('.text-status-warning, .text-status-success');
        expect(icon?.className).toContain('text-status-warning');
      });

      it('says so after what it wrote when the run finishes', () => {
        opportunitiesUnread();
        render(<ForgeResults />);

        expect(screen.getByTestId('forge-results-status').textContent).toBe(
          `Copied 4 records into the target org. ${NOTE}`,
        );
      });

      it('names them next to the rate in the copied report', async () => {
        opportunitiesUnread();
        const writeText = vi.fn((_text: string) => Promise.resolve());
        Object.defineProperty(navigator, 'clipboard', {
          value: { writeText },
          configurable: true,
          writable: true,
        });
        try {
          render(<ForgeResults />);
          await act(async () => {
            fireEvent.click(screen.getByTestId('forge-copy-report'));
          });

          const report = writeText.mock.calls[0]?.[0] ?? '';
          expect(report).toContain(
            '- Success Rate: 100%\n- Could not be read (not in the rate): Opportunity\n',
          );
        } finally {
          Reflect.deleteProperty(navigator, 'clipboard');
        }
      });

      it('says nothing of it for a run that read every object it tried', () => {
        clonedFromLargeTables();
        mockResult = Object.assign(mockResult, {
          status: 'success' as const,
          createdCount: 4,
          failedReads: [],
        });
        render(<ForgeResults />);

        expect(screen.queryByTestId('forge-results-read-failed')).toBeNull();
        const rate = kpiCard('Success Rate');
        expect(rate.querySelector('.text-status-success')).not.toBeNull();
        expect(screen.getByTestId('forge-results-status').textContent).toBe(
          'Copied 4 records into the target org.',
        );
      });
    });

    it('keeps the counts of the graph for a result recorded before the run said what it read', () => {
      render(<ForgeResults />);

      expect(recordsColumn()).toEqual([
        ['Account', '10'],
        ['Case', '5'],
        ['Contact', '20'],
      ]);
      expect(screen.getByTestId('forge-results-status').textContent).toBe(
        'Copied 28 of 35 records into the target org.',
      );
    });
  });

  describe('the objects the table lists', () => {
    /** A node discovery left out: an empty table, unless `errors` says why else. */
    const leftOut = (objectApiName: string, errors: string[] = []): ForgeGraphNode => ({
      ...makeMockGraph().nodes[2],
      objectApiName,
      recordCount: 0,
      // The run reports every node it leaves out as skipped, and the page
      // takes that status: the error is what still tells a failed count.
      status: 'skipped',
      included: false,
      errors,
    });

    /**
     * The clone of one account and its contacts, cases left out: discovery
     * found leads and assets empty, and could not count email statuses. At
     * its cap, it never reached the price book entries the run then added,
     * nor the selling model options; the products could not be read.
     */
    function cloneBeyondItsGraph(): void {
      mockGraph = {
        ...makeMockGraph(),
        nodes: [
          ...makeMockGraph().nodes,
          leftOut('Lead'),
          leftOut('Asset'),
          leftOut('EmailStatus', [
            'Record count unavailable: INVALID_TYPE_FOR_OPERATION: entity type EmailStatus does not support query',
          ]),
        ],
      };
      mockResult = Object.assign(makeMockResult(), {
        graph: mockGraph,
        createdCount: 8,
        readByObject: [
          { objectApiName: 'Account', read: 1 },
          { objectApiName: 'Contact', read: 3 },
          { objectApiName: 'PricebookEntry', read: 2 },
          { objectApiName: 'ProductSellingModelOption', read: 2 },
        ],
        failedReads: ['Product2'],
      });
      mockStatusesBeyondGraph = { PricebookEntry: 'done', ProductSellingModelOption: 'error' };
    }

    /** Each row as the table shows it: object, records, status, errors. */
    function tableRows(): string[][] {
      return screen
        .getAllByTestId('forge-results-row')
        .map((row) => [...row.querySelectorAll('td')].map((cell) => cell.textContent ?? ''));
    }

    it('says in the language of the page what discovery could not count, the org’s words after it', async () => {
      i18n.addResourceBundle('fr', 'translation', fr, true, true);
      await i18n.changeLanguage('fr');
      try {
        cloneBeyondItsGraph();
        render(<ForgeResults />);
        expect(tableRows().find(([object]) => object === 'EmailStatus')?.[3]).toBe(
          "Nombre d'enregistrements indisponible : INVALID_TYPE_FOR_OPERATION: entity type EmailStatus does not support query",
        );
      } finally {
        await i18n.changeLanguage('en');
      }
    });

    it('gives a row to each object the run read or wrote beyond its graph', () => {
      // The catalog beyond the cap and the selling model options are in the
      // run's counts, its log and its removal: the table had no row for them.
      cloneBeyondItsGraph();
      render(<ForgeResults />);

      expect(tableRows()).toEqual([
        ['Account', '1', 'Done', '-'],
        ['Case', '-', 'Skipped', '-'],
        ['Contact', '3', 'Done', 'FIELD_INTEGRITY_EXCEPTION'],
        [
          'EmailStatus',
          '-',
          'Skipped',
          'Record count unavailable: INVALID_TYPE_FOR_OPERATION: entity type EmailStatus does not support query',
        ],
        ['PricebookEntry', '2', 'Done', '-'],
        ['Product2', '-', 'Failed', '-'],
        ['ProductSellingModelOption', '2', 'Failed', '-'],
      ]);
    });

    it('sorts and filters those rows with the others', () => {
      cloneBeyondItsGraph();
      render(<ForgeResults />);

      fireEvent.change(screen.getByTestId('forge-results-status-filter'), {
        target: { value: 'error' },
      });
      expect(tableRows().map(([object]) => object)).toEqual([
        'Product2',
        'ProductSellingModelOption',
      ]);

      fireEvent.change(screen.getByTestId('forge-results-status-filter'), {
        target: { value: 'all' },
      });
      fireEvent.click(screen.getByTestId('forge-results-sort-records'));
      expect(tableRows().map(([object, records]) => `${object} ${records}`)).toEqual([
        'Case -',
        'EmailStatus -',
        'Product2 -',
        'Account 1',
        'PricebookEntry 2',
        'ProductSellingModelOption 2',
        'Contact 3',
      ]);
    });

    it('lists none of the empty tables discovery left out, and says how many there were', () => {
      cloneBeyondItsGraph();
      render(<ForgeResults />);

      const listed = tableRows().map(([object]) => object);
      expect(listed).not.toContain('Lead');
      expect(listed).not.toContain('Asset');
      expect(screen.getByTestId('forge-results-empty-tables').textContent).toBe(
        'Not listed: 2 objects discovery left out because their table is empty in the source.',
      );
    });

    it('counts among the skipped objects those left out for a reason, not the empty tables', () => {
      cloneBeyondItsGraph();
      render(<ForgeResults />);

      // Cases, left out by choice, and email statuses, which could not be counted.
      const card = screen.getAllByTestId('kpi-card')[1];
      expect(card.textContent).toContain('Objects skipped');
      expect(within(card).getByTestId('kpi-value').textContent).toBe('2');
    });

    it('copies the same rows into the report, and the empty tables in one line', async () => {
      cloneBeyondItsGraph();
      const writeText = vi.fn((_text: string) => Promise.resolve());
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText },
        configurable: true,
        writable: true,
      });
      try {
        render(<ForgeResults />);
        await act(async () => {
          fireEvent.click(screen.getByTestId('forge-copy-report'));
        });

        const report = writeText.mock.calls[0]?.[0] ?? '';
        expect(report).toContain('- Objects skipped: 2\n');
        expect(report).toContain('| PricebookEntry | 2 | done | - |');
        expect(report).toContain('| Product2 | - | error | - |');
        expect(report).toContain('| ProductSellingModelOption | 2 | error | - |');
        expect(report).toContain(
          '| EmailStatus | - | skipped | Record count unavailable: INVALID_TYPE_FOR_OPERATION',
        );
        expect(report).not.toContain('| Lead |');
        expect(report).not.toContain('| Asset |');
        // Right under the table.
        expect(report).toContain(
          '| Product2 | - | error | - |\n\nNot listed: 2 objects discovery left out because their table is empty in the source.',
        );
      } finally {
        Reflect.deleteProperty(navigator, 'clipboard');
      }
    });

    /**
     * The clone the trap target refused: both accounts for the field the
     * source lacks, the contact for its missing email. The second pass left
     * a manager's lookup empty, the contacts went in without two lookups, the
     * platform kept a tracked change, and the target held no match for the
     * reference data's office hours.
     */
    function cloneTheTrapRefused(errors: ForgeExecutionError[]): void {
      const [account, contact, ofCases] = makeMockGraph().nodes;
      mockGraph = {
        ...makeMockGraph(),
        nodes: [
          { ...account, status: 'error', errors: [] },
          { ...contact, status: 'error', errors: [] },
          ofCases,
        ],
      };
      mockResult = Object.assign(makeMockResult(), {
        graph: mockGraph,
        createdCount: 0,
        readByObject: [
          { objectApiName: 'Account', read: 2 },
          { objectApiName: 'Contact', read: 1 },
        ],
        errors,
      });
    }

    /** What Copy report put on the clipboard. */
    async function copiedReport(): Promise<string> {
      const writeText = vi.fn((_text: string) => Promise.resolve());
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText },
        configurable: true,
        writable: true,
      });
      try {
        render(<ForgeResults />);
        await act(async () => {
          fireEvent.click(screen.getByTestId('forge-copy-report'));
        });
        return writeText.mock.calls[0]?.[0] ?? '';
      } finally {
        Reflect.deleteProperty(navigator, 'clipboard');
      }
    }

    it('copies into the report what the run failed of each object, then its errors and notes', async () => {
      // The report read "error | -" of the objects whose every record the
      // target refused, and said nothing of the run's errors or notes the
      // page lists under the table.
      cloneTheTrapRefused([
        ...TRAP_REFUSALS,
        SECOND_PASS_REPORT,
        ...RUN_NOTES,
        UNMATCHED_REFERENCE_DATA,
      ]);

      const report = await copiedReport();

      expect(report).toContain(
        '| Object | Records | Status | Errors |\n' +
          '|--------|---------|--------|--------|\n' +
          '| Account | 2 | error | 2 failed at insert: REQUIRED_FIELD_MISSING |\n' +
          '| Contact | 1 | error | 1 failed at insert: FIELD_CUSTOM_VALIDATION_EXCEPTION |\n' +
          '| Case | - | skipped | - |\n\n' +
          '## Run Errors\n\n' +
          '- Failed records: 3 across 2 objects\n' +
          '- Lookups the second pass left empty: 1\n\n' +
          '| Object | Stage | Failed | Attempted | Codes seen in samples | Sample message |\n' +
          '|--------|-------|--------|-----------|-----------------------|----------------|\n' +
          '| Account | insert | 2 | 2 | REQUIRED_FIELD_MISSING (2 of 2 samples) | ' +
          "REQUIRED_FIELD_MISSING: Des champs obligatoires n'ont pas été remplis : [Trap_Target_Only__c] |\n" +
          '| Contact | insert | 1 | 1 | FIELD_CUSTOM_VALIDATION_EXCEPTION (1 of 1 sample) | ' +
          'FIELD_CUSTOM_VALIDATION_EXCEPTION: Email is required. [Email] |\n' +
          '| Lookups set once every record is in | insert | 1 | 4 | (no code) | ' +
          "Cycle FK 'ReportsToId' could not be resolved — referenced parent (source 003000000000009AAA) was not cloned |\n\n" +
          '## Run Notes\n\n' +
          '| Object | Note |\n' +
          '|--------|------|\n' +
          '| Contact | ReportsToId → Contact (2 records) — Written without ReportsToId: the target holds no record of these ids, outside the run. |\n' +
          '| Contact | Trap_Preferred_Account__c → Account (1 record) — Written without Trap_Preferred_Account__c: the target holds no record of these ids, outside the run. |\n' +
          '| FeedItem | Type=TrackedChange (1 record) — Not written: the platform writes each tracked change itself, and refuses one a copy sends. |\n' +
          '| BusinessHours | Id=01m000000000001AAA matchValue=Office hours — Reference-data row not found on target org |',
      );
    });

    it('shows in the table what the run failed of each object, as the results file saves it', () => {
      // The Errors column held discovery's words alone: the accounts the
      // target refused every one of read "Failed" and "-", while the file
      // the table is saved to named the stage and the code.
      cloneTheTrapRefused([
        ...TRAP_REFUSALS,
        { ...SKIPPED_WHOLE, objectApiName: 'Case' },
        SECOND_PASS_REPORT,
        ...RUN_NOTES,
        UNMATCHED_REFERENCE_DATA,
      ]);
      render(<ForgeResults />);

      expect(tableRows()).toEqual([
        ['Account', '2', 'Failed', 'Insert: 2 records failed (REQUIRED_FIELD_MISSING)'],
        ['Case', '-', 'Skipped', 'Skipped whole'],
        ['Contact', '1', 'Failed', 'Insert: 1 record failed (FIELD_CUSTOM_VALIDATION_EXCEPTION)'],
      ]);
    });

    it('says the rows held back and the object skipped whole in the table, after what discovery said', () => {
      cloneTheTrapRefused([
        {
          objectApiName: 'Contact',
          stage: 'scope',
          failedCount: 36,
          attemptedCount: 0,
          skipped: true,
          samples: [],
        },
      ]);
      mockGraph = {
        ...mockGraph,
        nodes: mockGraph.nodes.map((node) =>
          node.objectApiName === 'Contact'
            ? { ...node, errors: ['FIELD_INTEGRITY_EXCEPTION'] }
            : node,
        ),
      };
      render(<ForgeResults />);

      const contact = screen
        .getAllByTestId('forge-results-row')
        .find((row) => row.querySelector('td')?.textContent === 'Contact');
      const lines = [
        ...(contact?.querySelectorAll('[data-testid="forge-results-error-line"]') ?? []),
      ].map((line) => line.textContent);
      expect(lines).toEqual([
        'FIELD_INTEGRITY_EXCEPTION',
        'Scope: 36 records failed, the object skipped whole',
      ]);
    });

    it('says what the run failed of each object in the panel’s language', async () => {
      cloneTheTrapRefused([...TRAP_REFUSALS]);
      i18n.addResourceBundle('fr', 'translation', fr, true, true);
      await i18n.changeLanguage('fr');
      try {
        render(<ForgeResults />);
        expect(tableRows()[0]).toEqual([
          'Account',
          '2',
          'Échoué',
          'Insertion : 2 enregistrements en échec (REQUIRED_FIELD_MISSING)',
        ]);
      } finally {
        await i18n.changeLanguage('en');
      }
    });

    it('counts apart, in the errors panel, the lookups the second pass left empty, as the copied report does', () => {
      // The header added them to the failed records and counted the pass as
      // an object: "3 objects · 4 records" for 3 records of 2 objects.
      cloneTheTrapRefused([...TRAP_REFUSALS, SECOND_PASS_REPORT]);
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-errors-totals').textContent).toBe(
        '2 objects · 3 records · 1 lookup the second pass left empty',
      );
    });

    it('counts apart, in the errors panel, the parents fetched outside the clone it could not copy, and as no object', () => {
      // Counted as an object, with its parents among the records, the fetched
      // parents' report read "3 objects · 5 records" of 3 records of 2 objects.
      cloneTheTrapRefused([...TRAP_REFUSALS, ORPHAN_PARENTS_REPORT, SECOND_PASS_REPORT]);
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-errors-totals').textContent).toBe(
        '2 objects · 3 records · 1 lookup the second pass left empty · ' +
          '2 parents fetched outside the clone were not copied',
      );
    });

    it('names the passes in the errors panel in its language, and the objects by their API name', async () => {
      // The rows read "__pass2__" and "__expandOrphanParents__": two objects
      // nobody had ever heard of.
      cloneTheTrapRefused([...TRAP_REFUSALS, ORPHAN_PARENTS_REPORT, SECOND_PASS_REPORT]);
      i18n.addResourceBundle('fr', 'translation', fr, true, true);
      await i18n.changeLanguage('fr');
      try {
        render(<ForgeResults />);
        const names = screen
          .getAllByTestId('forge-errors-row')
          .map((row) => row.querySelector('button span:nth-of-type(1)')?.textContent);
        expect(names).toEqual([
          'Account',
          'Contact',
          'Récupérer les parents automatiquement',
          'Seconde passe',
        ]);
        expect(screen.getByTestId('forge-errors-totals').textContent).toBe(
          '2 objets · 3 enregistrements · 1 champ de référence laissé vide par la seconde passe · ' +
            "2 parents récupérés hors du clone n'ont pas été copiés",
        );
      } finally {
        await i18n.changeLanguage('en');
      }
    });

    it('tells the records no call carried to the target from those it refused', () => {
      cloneTheTrapRefused([
        {
          objectApiName: 'Contact',
          stage: 'insert' as const,
          failedCount: 3,
          attemptedCount: 3,
          samples: [],
          notSent: 3,
          code: 'ORG_TEMPORARILY_UNREACHABLE',
        },
      ]);
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-errors-not-sent').textContent).toBe(' · 3 never sent');
    });

    it('names the files among the notes in words, not by the key of their report', () => {
      cloneTheTrapRefused([
        {
          objectApiName: '__files__',
          stage: 'scope',
          failedCount: 0,
          attemptedCount: 0,
          samples: [{ recordSummary: '(files)', messages: ['The file storage was not read.'] }],
        },
      ]);
      render(<ForgeResults />);

      const note = screen.getByTestId('forge-notes-row').textContent;
      expect(note).toContain('Files of the records');
      expect(note).not.toContain('__files__');
    });

    it('counts no object nor record in the errors panel of a run whose second pass alone left something', () => {
      cloneTheTrapRefused([SECOND_PASS_REPORT, ...RUN_NOTES]);
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-errors-totals').textContent).toBe(
        '1 lookup the second pass left empty',
      );
    });

    it('lists no note nor unmatched reference data among the run errors, and gives the table no error for them', async () => {
      cloneTheTrapRefused([...RUN_NOTES, UNMATCHED_REFERENCE_DATA]);

      const report = await copiedReport();

      expect(report).not.toContain('## Run Errors');
      expect(report).not.toContain('Failed records');
      expect(report).toContain('| Account | 2 | error | - |\n| Contact | 1 | error | - |\n');
      expect(report).toContain('## Run Notes');
      expect(report).toContain('| BusinessHours | Id=01m000000000001AAA');
    });

    it('shows an object beyond the graph as done when the run said nothing of it', () => {
      // A result the page holds without the run's reports of that object.
      cloneBeyondItsGraph();
      mockStatusesBeyondGraph = {};
      render(<ForgeResults />);

      const beyond = tableRows().filter(([object]) =>
        ['PricebookEntry', 'Product2', 'ProductSellingModelOption'].includes(object),
      );
      expect(beyond.map(([object, , status]) => `${object} ${status}`)).toEqual([
        'PricebookEntry Done',
        'Product2 Failed',
        'ProductSellingModelOption Done',
      ]);
    });

    it('says nothing of empty tables for a run whose discovery left none out', () => {
      render(<ForgeResults />);
      expect(screen.queryByTestId('forge-results-empty-tables')).toBeNull();
    });
  });

  it('should render results table with correct rows', () => {
    render(<ForgeResults />);
    const table = screen.getByTestId('forge-results-table');
    expect(table).toBeDefined();
    // 3 nodes = 3 data rows
    const rows = table.querySelectorAll('tbody tr');
    expect(rows.length).toBe(3);
  });

  it('should show error text for nodes with errors', () => {
    render(<ForgeResults />);
    expect(screen.getByText('FIELD_INTEGRITY_EXCEPTION')).toBeDefined();
  });

  it('should call forgeAgain (not reset) when forge again button is clicked', () => {
    render(<ForgeResults />);
    const btn = screen.getByTestId('forge-again');
    fireEvent.click(btn);
    expect(mockForgeAgain).toHaveBeenCalledTimes(1);
    expect(mockReset).not.toHaveBeenCalled();
  });

  it('should render copy report button', () => {
    render(<ForgeResults />);
    const btn = screen.getByTestId('forge-copy-report');
    expect(btn).toBeDefined();
  });

  it('should render save template button', () => {
    render(<ForgeResults />);
    const btn = screen.getByTestId('forge-save-template');
    expect(btn).toBeDefined();
  });

  it('labels the results row in sentence case, both saves of the results in the plural', () => {
    // "Copy Report", "Forge Again" and "Save as Template" sat beside "Copy
    // JSON" and "Save results (CSV)", and "Save result (JSON)" beside it.
    render(<ForgeResults />);
    const label = (testId: string) => screen.getByTestId(testId).textContent;
    expect(label('forge-copy-report')).toBe('Copy report');
    expect(label('forge-again')).toBe('Forge again');
    expect(label('forge-save-template')).toBe('Save as template');
    expect(label('forge-save-results-csv')).toBe('Save results (CSV)');
    expect(label('forge-save-result-json')).toBe('Save results (JSON)');
  });

  describe('save as template', () => {
    function openForm(): void {
      render(<ForgeResults />);
      fireEvent.click(screen.getByTestId('forge-save-template'));
    }

    function fill(name: string, description = ''): void {
      fireEvent.change(screen.getByTestId('forge-save-template-name'), {
        target: { value: name },
      });
      fireEvent.change(screen.getByTestId('forge-save-template-desc'), {
        target: { value: description },
      });
    }

    beforeEach(() => {
      mockPostMessage.mockClear();
    });

    it('opens a form on its name field, labelled and tied to the button that opened it', () => {
      openForm();

      const button = screen.getByTestId('forge-save-template');
      expect(button.getAttribute('aria-expanded')).toBe('true');
      expect(button.getAttribute('aria-controls')).toBe('forge-save-template-form');
      expect(screen.getByLabelText(i18n.t('forge.templateName'))).toBe(document.activeElement);
      expect(screen.getByLabelText(i18n.t('forge.templateDescription'))).toBeDefined();
    });

    it("sends the run's input, scope, anonymization and target org, and not its source", () => {
      openForm();
      fill('  Energy accounts  ', 'Weekly refresh');

      fireEvent.click(screen.getByTestId('forge-save-template-submit'));

      const [{ template }] = sent<{ template: Record<string, unknown> }>('forge:templates:save');
      expect(template).toMatchObject({
        name: 'Energy accounts',
        description: 'Weekly refresh',
        targetOrgId: 'org-target',
        anonymization: { presetId: 'preset:gdpr-default', rules: RUN_RULES },
        // Account and Contact were included; Case was left out of the run.
        objectCount: 2,
        recordCount: 35,
      });
      expect(template.config).toEqual({
        inputMode: 'soql',
        soqlQuery: "SELECT Id FROM Account WHERE Industry = 'Energy'",
        objectSoqlFilters: { Account: "Industry = 'Energy'" },
        depth: 'full',
        maxNodes: 200,
        anonymizePII: true,
        skipEmpty: false,
        batchSize: 'auto',
        maxRecordsPerObject: 200,
      });
      expect(JSON.stringify(template)).not.toContain('org-source');
    });

    it('keeps with the template the records the run read, not the rows of the tables it read them from', () => {
      mockResult = Object.assign(makeMockResult(), {
        readByObject: [
          { objectApiName: 'Account', read: 1 },
          { objectApiName: 'Contact', read: 3 },
        ],
      });
      openForm();
      fill('Energy accounts');

      fireEvent.click(screen.getByTestId('forge-save-template-submit'));

      const [{ template }] = sent<{ template: Record<string, unknown> }>('forge:templates:save');
      expect(template.recordCount).toBe(4);
    });

    it('keeps with the template the objects the user left out and the files the run copied', () => {
      mockGraph = {
        ...mockGraph,
        nodes: mockGraph.nodes.map((n) =>
          n.objectApiName === 'Case' ? { ...n, leftOutByUser: true } : n,
        ),
      };
      mockFileCopy = { enabled: true, maxFileSizeMB: 20, acceptedAsIs: true };
      openForm();
      fill('Energy accounts');

      fireEvent.click(screen.getByTestId('forge-save-template-submit'));

      const [{ template }] = sent<{
        template: { config: Record<string, unknown>; files?: unknown };
      }>('forge:templates:save');
      expect(template.config.excludedObjects).toEqual(['Case']);
      expect(template.files).toEqual({ maxFileSizeMB: 20 });
    });

    it('lists the template only once the extension answered that it kept it', () => {
      openForm();
      fill('Energy accounts');
      fireEvent.click(screen.getByTestId('forge-save-template-submit'));
      expect(mockUpsertTemplate).not.toHaveBeenCalled();

      replyTo('forge:templates:save', 'forge:templates:save:response', { success: true });

      expect(mockUpsertTemplate).toHaveBeenCalledTimes(1);
      expect(mockUpsertTemplate.mock.calls[0][0].name).toBe('Energy accounts');
      expect(screen.queryByTestId('forge-save-template-form')).toBeNull();
      expect(screen.getByTestId('forge-save-template-saved').textContent).toBe(
        i18n.t('forgeRun.savedTemplate.saved', { name: 'Energy accounts' }),
      );
      // The form and the field that had focus are gone; focus goes back to the button.
      expect(screen.getByTestId('forge-save-template')).toBe(document.activeElement);
    });

    it('sends one save while one is waiting for its answer, however the form is submitted', () => {
      openForm();
      fill('Energy accounts');

      fireEvent.submit(screen.getByTestId('forge-save-template-form'));
      fireEvent.submit(screen.getByTestId('forge-save-template-form'));

      expect(sent('forge:templates:save')).toHaveLength(1);
    });

    it('asks for a name before saving, and sends nothing without one', () => {
      openForm();
      fill('   ');

      fireEvent.click(screen.getByTestId('forge-save-template-submit'));

      expect(sent('forge:templates:save')).toEqual([]);
      const name = screen.getByTestId('forge-save-template-name');
      expect(name.getAttribute('aria-invalid')).toBe('true');
      expect(name.getAttribute('aria-describedby')).toBe('forge-save-template-name-error');
      expect(screen.getByRole('alert').textContent).toBe(
        i18n.t('forgeRun.savedTemplate.nameRequired'),
      );
    });

    it('says why the extension did not keep it, and keeps the form open', () => {
      useNotificationStore.setState({ notifications: [] });
      openForm();
      fill('Energy accounts');
      fireEvent.click(screen.getByTestId('forge-save-template-submit'));

      replyTo('forge:templates:save', 'forge:templates:save:error', {
        message: 'EROFS: read-only file system',
        code: 'UNKNOWN',
        retryable: false,
      });

      expect(screen.getByTestId('forge-save-template-error').textContent).toBe(
        i18n.t('forge.savedTemplate.saveFailed', { message: 'EROFS: read-only file system' }),
      );
      expect(screen.getByTestId('forge-save-template-form')).toBeDefined();
      expect(mockUpsertTemplate).not.toHaveBeenCalled();
    });
  });

  it('should render export JSON button', () => {
    render(<ForgeResults />);
    const btn = screen.getByTestId('forge-export-json');
    expect(btn).toBeDefined();
  });

  describe('the checkpoint the run took first', () => {
    beforeEach(() => {
      useOrgStore.setState({
        orgs: [developerOrg({ id: 'org-tgt', alias: 'DEV-SB' })],
        selectedOrgId: 'org-tgt',
      });
      useAppStore.setState({ currentRoute: 'forge', navigationIntent: null });
    });

    it('names it under the removal, with the way to a rewind of the org it wrote to', () => {
      mockResult = {
        ...makeMockResult(),
        targetOrgId: 'org-tgt',
        checkpoint: {
          state: 'taken' as const,
          checkpointId: 'ck-20260214-170000-a1b2',
          name: 'Before Forge run 2026-02-14 17:00 UTC',
          takenAt: '2026-02-14T17:00:00.000Z',
          expiresAt: '2026-02-21T17:00:00.000Z',
          objects: ['Account', 'Contact'],
          records: 38,
          bytes: 2_100_000,
          requests: 66,
          added: [],
          notHeld: [],
        },
      } as typeof mockResult;
      mockConfig = { ...RUN_CONFIG, targetOrgId: 'org-tgt' };
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-results-checkpoint-taken').textContent).toContain(
        '“Before Forge run 2026-02-14 17:00 UTC”, 38 records of Account and Contact.',
      );
      expect(screen.getByTestId('forge-results-checkpoint-beside').textContent).toContain(
        'Removing this run deletes what it created and gives back what it wrote over, and nothing else.',
      );
      fireEvent.click(screen.getByTestId('forge-results-checkpoint-action'));
      expect(useAppStore.getState().navigationIntent).toEqual({
        route: 'checkpoint',
        previewCheckpointId: 'ck-20260214-170000-a1b2',
        targetOrgId: 'org-tgt',
      });
    });

    it('opens the preview of a rewind to it with its mute ticked once the run muted', () => {
      mockResult = {
        ...makeMockResult(),
        checkpoint: {
          state: 'taken',
          checkpointId: 'ck-20260214-170000-a1b2',
          name: 'Before Forge run 2026-02-14 17:00 UTC',
          objects: ['Account'],
          records: 38,
          keepDays: 7,
          added: [],
          notHeld: [],
        },
        mutedAutomation: {
          state: 'muted',
          assigned: ['Data_Load'],
          held: [],
          permissions: ['Load_Data'],
          silenced: [],
          stillRan: [],
          released: true,
        },
      } as typeof mockResult;
      mockConfig = { ...RUN_CONFIG, targetOrgId: 'org-tgt' };
      render(<ForgeResults />);

      fireEvent.click(screen.getByTestId('forge-results-checkpoint-action'));
      expect(useAppStore.getState().navigationIntent).toEqual(
        expect.objectContaining({ previewMuted: true }),
      );
    });

    it('says a run that wrote nothing deleted it', () => {
      mockResult = {
        ...makeMockResult(),
        checkpoint: { state: 'deleted', deleted: 'nothingWritten' },
      } as typeof mockResult;
      render(<ForgeResults />);
      expect(screen.getByTestId('forge-results-checkpoint-deleted').textContent).toBe(
        'The checkpoint taken before the run was deleted: the run wrote nothing.',
      );
    });

    it('says nothing of a run that took none', () => {
      mockResult = makeMockResult();
      render(<ForgeResults />);
      expect(screen.queryByTestId('forge-results-checkpoint')).toBeNull();
      expect(screen.queryByTestId('forge-results-checkpoint-deleted')).toBeNull();
    });

    it('says what a simulation found it would hold and cost, and the refusal it would meet', () => {
      mockResult = {
        ...makeMockResult(),
        dryRun: true,
        checkpoint: {
          state: 'planned' as const,
          estimate: {
            records: 38,
            apiRequests: 68,
            apiRequestsLeft: 14_000,
            seconds: 44,
            bytes: 2_306_867,
          },
          objects: ['Account'],
          added: [],
          notHeld: [],
          keepDays: 7,
          refusal: { code: 'RUN_WRITING' as const, message: 'A Sync run is writing.' },
        },
      } as typeof mockResult;
      render(<ForgeResults />);
      expect(screen.getByTestId('forge-results-simulation-checkpoint-cost').textContent).toBe(
        'A real run would take a checkpoint first: records of Account, about 38, 68 API requests, 44s, 2.2 MB on this machine, kept 7 days.',
      );
      expect(
        screen.getByTestId('forge-results-simulation-checkpoint-refusal').textContent,
      ).toContain('A real run would be refused for its checkpoint. Another SandForge run');
      // A simulation took none: nothing to rewind to.
      expect(screen.queryByTestId('forge-results-checkpoint')).toBeNull();
    });
  });

  describe('a simulation', () => {
    /** A simulation that would insert 7 records, failed 2, and found one gap. */
    function simulation(): void {
      mockGraph = makeMockGraphWithError();
      mockResult = {
        ...makeMockResult(),
        graph: mockGraph,
        createdCount: 0,
        dryRun: true,
        wouldInsertCount: 7,
        gaps: [
          {
            id: 'value_too_long|Contact|LastName||',
            kind: 'value_too_long',
            severity: 'blocking',
            source: 'simulation',
            objectApiName: 'Contact',
            field: 'LastName',
            rows: 2,
            decisions: ['truncate'],
          },
        ],
      } as typeof mockResult;
    }

    it('tells a screen reader nothing was written, never that it wrote what a real run would', () => {
      simulation();
      render(<ForgeResults />);

      const said = screen.getByTestId('forge-results-status').textContent ?? '';
      expect(said).toMatch(
        /^Simulation: nothing was written\. A real run would copy 7 records into /,
      );
      expect(said).not.toMatch(/Written:/);
    });

    it('says a simulation an error stopped wrote nothing, and stopped', () => {
      simulation();
      mockResult = Object.assign(mockResult, { forgeId: 'forge-stopped' });
      mockRunError = {
        message: 'INVALID_SESSION_ID: Session expired or invalid',
        stoppedRun: { forgeId: 'forge-stopped' },
      };
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-results-status').textContent).toBe(
        'Simulation: nothing was written. A real run would copy 7 records into the target org. ' +
          'The run stopped before its end: INVALID_SESSION_ID: Session expired or invalid.',
      );
    });

    it('says nothing was written, what a real run would insert and how many gaps it found', () => {
      simulation();
      render(<ForgeResults />);

      expect(kpiCard('Personal fields a real run would replace')).toBeDefined();
      expect(screen.getByTestId('forge-results-simulation').textContent).toContain(
        i18n.t('forgeRun.simulation.done'),
      );
      expect(screen.getByTestId('forge-results-simulation-gaps').textContent).toBe(
        'Gaps found against the target: 1',
      );
      expect(screen.getByText(i18n.t('forgeRun.simulation.wouldInsert'))).toBeDefined();
      expect(screen.queryByText(i18n.t('forgeRun.inserted'))).toBeNull();
    });

    it('offers no retry, a simulation having written nothing to retry against', () => {
      simulation();
      render(<ForgeResults />);

      expect(screen.queryByTestId('forge-retry-failed')).toBeNull();
    });

    it('goes back to Review, where its gaps are decided', () => {
      simulation();
      render(<ForgeResults />);

      fireEvent.click(screen.getByTestId('forge-results-simulation-review'));

      expect(mockReviewSimulation).toHaveBeenCalledTimes(1);
    });

    it('says nothing of a simulation after a real run', () => {
      render(<ForgeResults />);

      expect(screen.queryByTestId('forge-results-simulation')).toBeNull();
    });
  });

  it('should render retry failed button when failed nodes exist', () => {
    mockGraph = makeMockGraphWithError();
    mockResult = { ...makeMockResult(), graph: mockGraph };
    render(<ForgeResults />);
    const btn = screen.getByTestId('forge-retry-failed');
    expect(btn).toBeDefined();
  });

  it('should not render retry failed button when no failed nodes', () => {
    render(<ForgeResults />);
    expect(screen.queryByTestId('forge-retry-failed')).toBeNull();
  });

  describe('a clone of the whole org taken up from the history', () => {
    /*
     * The history keeps its graph without the relations between its objects,
     * and the extension refuses a run of it (GRAPH_WITHOUT_EDGES): Retry was
     * offered all the same, and refused every time.
     */
    function keptWithoutEdges(): void {
      mockGraph = { ...makeMockGraphWithError(), edges: [], withoutEdges: true };
      mockResult = { ...makeMockResult(), graph: mockGraph };
      mockConfig = {
        inputMode: 'org',
        depth: 'all',
        sourceOrgId: 'org-source',
        targetOrgId: 'org-target',
        anonymizePII: true,
        skipEmpty: false,
        batchSize: 'auto',
      };
    }

    it('offers no Retry, nor Retry with its parents, but the clone of the whole org again', () => {
      keptWithoutEdges();
      render(<ForgeResults />);

      expect(screen.queryByTestId('forge-retry-failed')).toBeNull();
      expect(screen.queryByTestId('forge-retry-parents')).toBeNull();
      const again = screen.getByTestId('forge-whole-org-again');
      expect(again.textContent).toBe('Clone the whole org again');
      expect(again.getAttribute('aria-describedby')).toBe('forge-whole-org-again-hint');
      expect(screen.getByTestId('forge-whole-org-again-hint').textContent).toContain(
        'This run cannot be retried',
      );
    });

    it('opens ALL again between the orgs it ran between, and sends no run', () => {
      keptWithoutEdges();
      render(<ForgeResults />);

      fireEvent.click(screen.getByTestId('forge-whole-org-again'));

      expect(mockCloneWholeOrgAgain).toHaveBeenCalledWith({
        sourceOrgId: 'org-source',
        targetOrgId: 'org-target',
      });
      expect(sent('forge:execute')).toEqual([]);
    });

    it('is not offered of a run whose graph keeps its relations: Retry is', () => {
      mockGraph = makeMockGraphWithError();
      mockResult = { ...makeMockResult(), graph: mockGraph };
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-retry-failed')).toBeDefined();
      expect(screen.queryByTestId('forge-whole-org-again')).toBeNull();
    });
  });

  describe('Retry failed', () => {
    /** A run that failed its opportunities, as the history names it. */
    function failedRun(): void {
      mockGraph = makeMockGraphWithError();
      mockResult = {
        ...makeMockResult(),
        graph: mockGraph,
        forgeId: 'forge-partial',
      } as typeof mockResult;
    }

    it('asks the extension to run the clone again against what this run wrote', () => {
      // The button used to show the execution screen and send nothing: the
      // screen waited on a run that was never started.
      failedRun();
      render(<ForgeResults />);

      pressFromTheKeyboard(screen.getByTestId('forge-retry-failed'));

      const [request] = sent<Record<string, unknown>>('forge:execute');
      expect(request).toMatchObject({ config: RUN_CONFIG, retryOf: 'forge-partial' });
      expect(request.anonymizationRules).toEqual(RUN_RULES);
      expect(request).not.toHaveProperty('files');
      // A new run, from the statuses up: every node back to idle.
      const graph = request.graph as ForgeGraph;
      expect(graph.nodes.map((n) => n.status)).toEqual(['idle', 'idle', 'idle', 'idle']);
      expect(mockResetNodeStatuses).toHaveBeenCalledTimes(1);
      const envelope = mockPostMessage.mock.calls[0][0] as { payload: BaseMessage };
      expect(mockSetExecutionRequestId).toHaveBeenCalledWith(envelope.payload.id);
      expect(mockSetPhase).toHaveBeenCalledWith('execution');
      expect(mockSetGraph).not.toHaveBeenCalled();
      expect(nextScreenTakesTheKeyboard()).toBe(true);
    });

    it('offers to take a run that stopped up where it stopped, sending the run as the page holds it', () => {
      mockResult = {
        ...makeMockResult(),
        forgeId: 'forge-stopped',
        cancelled: true,
        resumable: true,
      } as typeof mockResult;
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-resume').getAttribute('aria-describedby')).toBe(
        'forge-resume-hint',
      );
      expect(screen.getByTestId('forge-resume-hint').textContent).toBe(
        'Resume takes this run up from the journal SandForge kept of it: a clone of whole tables reads each object after the last record this run wrote, a clone of one record reads its records again and links to those this run wrote, and the lookups and statuses it still owed are filled in. Nothing it wrote is written a second time.',
      );
      pressFromTheKeyboard(screen.getByTestId('forge-resume'));

      const [request] = sent<Record<string, unknown>>('forge:resume-run');
      expect(request).toMatchObject({ forgeId: 'forge-stopped', config: RUN_CONFIG });
      expect((request.graph as ForgeGraph).nodes).toHaveLength(mockGraph?.nodes.length ?? -1);
      expect(sent('forge:execute')).toEqual([]);
      const envelope = mockPostMessage.mock.calls[0][0] as { payload: BaseMessage };
      expect(mockSetExecutionRequestId).toHaveBeenCalledWith(envelope.payload.id);
      expect(mockResetNodeStatuses).toHaveBeenCalledTimes(1);
      expect(mockMarkRetry).toHaveBeenCalledTimes(1);
      expect(mockSetPhase).toHaveBeenCalledWith('execution');
      expect(nextScreenTakesTheKeyboard()).toBe(true);
    });

    it('retries and resumes muted as the run was started from Review, and unmuted otherwise', () => {
      failedRun();
      const { unmount } = render(<ForgeResults />);
      fireEvent.click(screen.getByTestId('forge-retry-failed'));
      expect(sent<Record<string, unknown>>('forge:execute')[0]).not.toHaveProperty(
        'muteAutomation',
      );
      unmount();

      mockMuteAutomation = true;
      failedRun();
      const retried = render(<ForgeResults />);
      fireEvent.click(screen.getByTestId('forge-retry-failed'));
      expect(sent<Record<string, unknown>>('forge:execute')[1]).toMatchObject({
        retryOf: 'forge-partial',
        muteAutomation: true,
      });
      retried.unmount();

      mockResult = {
        ...makeMockResult(),
        forgeId: 'forge-stopped',
        cancelled: true,
        resumable: true,
      } as typeof mockResult;
      render(<ForgeResults />);
      fireEvent.click(screen.getByTestId('forge-resume'));
      expect(sent<Record<string, unknown>>('forge:resume-run')[0]).toMatchObject({
        forgeId: 'forge-stopped',
        muteAutomation: true,
      });
    });

    it('says what the run muted of the target’s automation, and nothing of a run that was not asked to', () => {
      const { unmount } = render(<ForgeResults />);
      expect(screen.queryByTestId('forge-results-muted')).toBeNull();
      unmount();

      mockResult = {
        ...makeMockResult(),
        mutedAutomation: {
          state: 'muted',
          assigned: ['Data_Load'],
          held: [],
          permissions: ['Load_Data'],
          silenced: [
            { objectApiName: 'Account', kind: 'flow', name: 'Welcome', permission: 'Load_Data' },
          ],
          stillRan: [],
          released: true,
        },
      } as typeof mockResult;
      render(<ForgeResults />);
      expect(screen.getByTestId('forge-results-muted-said').textContent).toMatch(
        /^Data_Load was assigned to the user the run wrote as in /,
      );
      expect(screen.getByTestId('forge-results-muted-released').textContent).toBe(
        'Taken back as the run ended.',
      );
    });

    it('says what became of the calls a run taken up again had under way', async () => {
      mockResult = {
        ...makeMockResult(),
        notices: [callNote('notFoundResume', { org: 'Maple UAT', each: '7 Contact' })],
      } as typeof mockResult;
      render(<ForgeResults />);
      expect((await screen.findByTestId('forge-results-calls')).textContent).toContain(
        'Not in Maple UAT, and written by the resume: Contact (7).',
      );
    });

    it('offers no resume for a run the extension does not say can be taken up, nor for a simulation', () => {
      mockResult = { ...makeMockResult(), cancelled: true } as typeof mockResult;
      const { unmount } = render(<ForgeResults />);
      expect(screen.queryByTestId('forge-resume')).toBeNull();
      unmount();

      mockResult = { ...makeMockResult(), resumable: true, dryRun: true } as typeof mockResult;
      render(<ForgeResults />);
      expect(screen.queryByTestId('forge-resume')).toBeNull();
    });

    it('marks the run a retry of these results as they stand, once its request is the one on screen', () => {
      failedRun();
      const shown = mockGraph;
      render(<ForgeResults />);

      fireEvent.click(screen.getByTestId('forge-retry-failed'));

      // The statuses before they went back to idle: what failed, for a retry
      // stopped at its gate to come back to.
      expect(mockMarkRetry).toHaveBeenCalledWith(
        expect.objectContaining({
          how: 'retry',
          config: RUN_CONFIG,
          graph: shown,
          statusesBeyondGraph: {},
          runError: null,
        }),
      );
      expect(mockMarkRetry.mock.invocationCallOrder[0]).toBeGreaterThan(
        mockSetExecutionRequestId.mock.invocationCallOrder[0],
      );
    });

    it('says why a retry started from here stopped at its gate, above the results it retried', () => {
      failedRun();
      useForgeRunGateStore.getState().setStop({ code: 'AUTOMATION_DECLINED' });
      render(<ForgeResults />);

      // On the results, which offer no mute: said with what runs it without them.
      expect(screen.getByTestId('forge-run-gate-reason').textContent).toBe(
        "You cancelled the run at the confirmation of what the target org runs as the records are inserted. Nothing was written. To run it without them, have the target's admin turn those flows and triggers off, or give the user the run writes as a bypass they test.",
      );
      expect(screen.getByTestId('forge-retry-failed')).toBeDefined();

      fireEvent.click(screen.getByTestId('forge-run-gate-dismiss'));
      expect(screen.queryByTestId('forge-run-gate-notice')).toBeNull();
    });

    it('copies the files of what it writes when the run it retries did', () => {
      failedRun();
      mockFileCopy = { enabled: true, maxFileSizeMB: 4, acceptedAsIs: true };
      render(<ForgeResults />);

      fireEvent.click(screen.getByTestId('forge-retry-failed'));

      expect(sent<Record<string, unknown>>('forge:execute')[0].files).toEqual({
        maxFileSizeMB: 4,
        acceptedAsIs: true,
      });
    });

    it('says what the retry writes, and what it does not write twice', () => {
      failedRun();
      render(<ForgeResults />);

      const hint = screen.getByTestId('forge-retry-failed-hint');
      expect(hint.textContent).toBe(
        'Retry failed runs the clone again: what this run could not write is written, linked to what it did write, which is not written a second time.',
      );
      expect(screen.getByTestId('forge-retry-failed').getAttribute('aria-describedby')).toBe(
        hint.id,
      );
    });

    it('says it looks for the records of a call that was never answered before it writes them', () => {
      failedRun();
      const lost = {
        ...mockResult,
        forgeId: 'forge-lost',
        mayHaveBeenWritten: [{ objectApiName: 'Account', sourceIds: ['001000000000001AAA'] }],
      };
      mockResult = lost as typeof mockResult;
      const { unmount } = render(<ForgeResults />);
      expect(screen.getByTestId('forge-retry-failed-hint').textContent).toBe(
        'Retry failed runs the clone again: what this run could not write is written, linked to what it did write, which is not written a second time. A call this run sent was never answered, so the target may already hold the records it carried. The retry looks for them in the target first: it links to those it finds, and asks you before it writes any it cannot tell.',
      );
      unmount();

      // Settled by a retry before: nothing left to look for.
      mockResult = { ...lost, mayHaveBeenWritten: [] } as typeof mockResult;
      render(<ForgeResults />);
      expect(screen.getByTestId('forge-retry-failed-hint').textContent).not.toContain(
        'never answered',
      );
    });

    it('is offered for an object the run added beyond the graph and could not read', () => {
      mockResult = {
        ...makeMockResult(),
        forgeId: 'forge-unread',
        readByObject: [{ objectApiName: 'Account', read: 10 }],
        failedReads: ['PricebookEntry'],
      } as typeof mockResult;
      render(<ForgeResults />);
      expect(screen.getByTestId('forge-retry-failed')).toBeTruthy();
    });

    describe('of a run that stopped before its end', () => {
      // No object of it shows failed: those it never reached are not, and the
      // retry was offered only for a failed one.
      it('writes the rest of a run an error stopped, against what it wrote', () => {
        mockResult = Object.assign(makeMockResult(), { forgeId: 'forge-stopped' });
        mockRunError = { message: 'INVALID_SESSION_ID', stoppedRun: { forgeId: 'forge-stopped' } };
        render(<ForgeResults />);

        const button = screen.getByTestId('forge-retry-failed');
        expect(button.textContent).toBe('Write the rest');
        expect(screen.getByTestId('forge-retry-failed-hint').textContent).toBe(
          'Write the rest runs the clone again: what this run did not write before it stopped is written, linked to what it did write, which is not written a second time.',
        );
        fireEvent.click(button);
        expect(sent<Record<string, unknown>>('forge:execute')[0]).toMatchObject({
          retryOf: 'forge-stopped',
        });
      });

      it('writes the rest of a run a cancel stopped', () => {
        mockResult = Object.assign(makeMockResult(), {
          forgeId: 'forge-cancelled',
          cancelled: true,
        });
        render(<ForgeResults />);
        expect(screen.getByTestId('forge-retry-failed').textContent).toBe('Write the rest');
      });
    });
  });

  describe('Retry, for what no object row shows failed', () => {
    /** An object the target does not have, skipped whole: its row reads skipped. */
    const skippedWhole: ForgeExecutionError = {
      objectApiName: 'Invoice__c',
      stage: 'scope',
      failedCount: 0,
      attemptedCount: 0,
      skipped: true,
      samples: [
        {
          recordSummary: '(node-level skip)',
          messages: [
            'Object is not in the target org, or the user the run writes as cannot see it: none of its records can be written there',
          ],
        },
      ],
    };

    it('retries a run whose only casualty is an object it skipped whole, and says what it writes', () => {
      mockResult = Object.assign(makeMockResult(), {
        forgeId: 'forge-skipped',
        errors: [skippedWhole],
      });
      render(<ForgeResults />);

      const button = screen.getByTestId('forge-retry-failed');
      expect(button.textContent).toBe('Retry skipped objects');
      expect(screen.getByTestId('forge-retry-failed-hint').textContent).toBe(
        'Retry skipped objects runs the clone again once what skipped them is fixed: the objects this run skipped whole are written, linked to what it did write, which is not written a second time.',
      );
      fireEvent.click(button);
      expect(sent<Record<string, unknown>>('forge:execute')[0]).toMatchObject({
        config: RUN_CONFIG,
        retryOf: 'forge-skipped',
      });
      expect(mockSetState).not.toHaveBeenCalled();
    });

    it('retries the rows the target refused in an object most of whose rows went in', () => {
      // The object's row reads done: the run wrote most of it.
      mockResult = Object.assign(makeMockResult(), {
        forgeId: 'forge-refused',
        errors: [
          {
            objectApiName: 'Contact',
            stage: 'insert',
            failedCount: 2,
            attemptedCount: 20,
            samples: [],
          },
        ],
      });
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-retry-failed').textContent).toBe('Retry failed');
    });
  });

  describe('Fetch the missing parents and retry', () => {
    /** Contacts refused for a required lookup left empty. */
    const requiredMissing: ForgeExecutionError = {
      objectApiName: 'Contact',
      stage: 'insert',
      failedCount: 2,
      attemptedCount: 20,
      samples: [
        {
          recordSummary: 'LastName=Doe',
          messages: ['REQUIRED_FIELD_MISSING: Required fields are missing: [AccountId]'],
        },
      ],
    };

    /** The clone of the records the query chooses, as the form sends it: a run that can fetch parents. */
    const OF_RECORDS: ForgeConfig = { ...RUN_CONFIG, queryScope: 'records' };

    beforeEach(() => {
      mockConfig = OF_RECORDS;
    });

    it('retries with Auto-fetch parents on, for a run refused for a required field left empty', () => {
      mockResult = Object.assign(makeMockResult(), {
        forgeId: 'forge-orphans',
        errors: [requiredMissing],
      });
      render(<ForgeResults />);

      const button = screen.getByTestId('forge-retry-parents');
      expect(button.textContent).toBe('Fetch the missing parents and retry');
      const hint = screen.getByTestId('forge-retry-parents-hint');
      expect(button.getAttribute('aria-describedby')).toBe(hint.id);
      expect(hint.textContent).toContain('with Auto-fetch parents on');
      fireEvent.click(button);

      const fixed = { ...OF_RECORDS, expandOrphanParents: true };
      expect(sent<Record<string, unknown>>('forge:execute')).toEqual([
        expect.objectContaining({ config: fixed, retryOf: 'forge-orphans' }),
      ]);
      // The run's configuration from then on: a template saved from the
      // retry's results, or a retry of it, carries the fix.
      expect(mockSetState).toHaveBeenCalledWith({ config: fixed });
      expect(mockSetPhase).toHaveBeenCalledWith('execution');
    });

    it('leaves the plain retry as the run was configured', () => {
      mockResult = Object.assign(makeMockResult(), {
        forgeId: 'forge-orphans',
        errors: [requiredMissing],
      });
      render(<ForgeResults />);

      fireEvent.click(screen.getByTestId('forge-retry-failed'));

      expect(sent<Record<string, unknown>>('forge:execute')[0].config).toEqual(OF_RECORDS);
      expect(mockSetState).not.toHaveBeenCalled();
    });

    it('is not offered to a run that fetched the parents already', () => {
      mockConfig = { ...OF_RECORDS, expandOrphanParents: true };
      mockResult = Object.assign(makeMockResult(), { errors: [requiredMissing] });
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-retry-failed')).toBeDefined();
      expect(screen.queryByTestId('forge-retry-parents')).toBeNull();
    });

    it.each<[string, ForgeConfig]>([
      ['the whole org', { ...RUN_CONFIG, inputMode: 'org', soqlQuery: undefined, depth: 'all' }],
      ['whole tables', RUN_CONFIG],
    ])('is not offered to a clone of %s, which fetches none whatever it is told', (_of, config) => {
      mockConfig = config;
      mockResult = Object.assign(makeMockResult(), { errors: [requiredMissing] });
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-retry-failed')).toBeDefined();
      expect(screen.queryByTestId('forge-retry-parents')).toBeNull();
      expect(screen.queryByTestId('forge-retry-parents-hint')).toBeNull();
    });

    it('is not offered for a refusal fetching the parents does not fix', () => {
      mockResult = Object.assign(makeMockResult(), {
        errors: [
          {
            ...requiredMissing,
            samples: [
              {
                recordSummary: 'LastName=Doe',
                messages: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: Region is required'],
              },
            ],
          },
        ],
      });
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-retry-failed')).toBeDefined();
      expect(screen.queryByTestId('forge-retry-parents')).toBeNull();
    });
  });

  describe('saving the results to a file', () => {
    /** A run that created an account and linked to one the target held. */
    function mappedRun(): void {
      mockResult = Object.assign(makeMockResult(), {
        forgeId: 'forge-mapped',
        idRemapTable: {
          '001000000000001SRC': '001000000000001AAA',
          '001000000000002SRC': '001000000000002AAA',
        },
        idRemapExisting: ['001000000000002SRC'],
        idRemapCreated: [{ objectApiName: 'Account', sourceIds: ['001000000000001SRC'] }],
        idRemapByObject: [{ objectApiName: 'Account', created: 1, linked: 1 }],
      });
    }

    /** The one file the screen asked the host to save. */
    function saved(): { suggestedName: string; content: string; extensions: string[] } {
      const requests = sent<{ suggestedName: string; content: string; extensions: string[] }>(
        'file:save',
      );
      expect(requests).toHaveLength(1);
      return requests[0];
    }

    it('saves the Id map as a CSV file: object, source id, target id, outcome', () => {
      mappedRun();
      render(<ForgeResults />);

      fireEvent.click(screen.getByTestId('forge-save-id-map'));

      const file = saved();
      expect(file.suggestedName).toMatch(/^sandforge-forge-id-map-\d{4}-\d{2}-\d{2}\.csv$/);
      expect(file.extensions).toEqual(['csv']);
      expect(file.content.split('\n')).toEqual([
        '"Object","Source Id","Target Id","Outcome"',
        '"Account","001000000000001SRC","001000000000001AAA","created"',
        '"Account","001000000000002SRC","001000000000002AAA","linked to existing"',
      ]);
    });

    it('saves the roots of a clone from records with their copies, and offers none of a simulation', () => {
      mappedRun();
      const roots = {
        objectApiName: 'Account',
        from: 'query' as const,
        cap: 200,
        asked: 2,
        read: 2,
        gone: [],
        written: 1,
        linked: 1,
        failed: [],
        sha256: 'a'.repeat(64),
        readAt: '2026-11-14T14:02:00.000Z',
        ids: [
          { source: '001000000000001SRC', target: '001000000000001AAA' },
          { source: '001000000000002SRC', target: '001000000000002AAA' },
        ],
      };
      mockResult = Object.assign(mockResult ?? makeMockResult(), { roots });
      const { unmount } = render(<ForgeResults />);

      fireEvent.click(screen.getByTestId('forge-roots-result-export'));

      const file = saved();
      expect(file.suggestedName).toMatch(/^sandforge-forge-roots-\d{4}-\d{2}-\d{2}\.csv$/);
      expect(file.extensions).toEqual(['csv']);
      expect(file.content.split('\n')).toEqual([
        '"Object","Source Id","Target Id","Outcome","Reason"',
        '"Account","001000000000001SRC","001000000000001AAA","written",""',
        '"Account","001000000000002SRC","001000000000002AAA","linked to existing",""',
      ]);
      unmount();

      mockResult = Object.assign(makeMockResult(), {
        roots: { ...roots, ids: roots.ids.map(({ source }) => ({ source })) },
        dryRun: true,
      });
      render(<ForgeResults />);
      expect(screen.getByTestId('forge-roots-result')).toBeDefined();
      expect(screen.queryByTestId('forge-roots-result-export')).toBeNull();
    });

    it('saves the per-object results as a CSV file, the rows of the table', () => {
      mappedRun();
      render(<ForgeResults />);

      fireEvent.click(screen.getByTestId('forge-save-results-csv'));

      const file = saved();
      expect(file.suggestedName).toMatch(/^sandforge-forge-results-\d{4}-\d{2}-\d{2}\.csv$/);
      expect(file.extensions).toEqual(['csv']);
      expect(file.content.split('\n')).toEqual([
        '"Object","Records read","Status","Created","Linked","Failed","Errors"',
        '"Account","10","done","1","1","0",""',
        '"Contact","20","done","0","0","0","FIELD_INTEGRITY_EXCEPTION"',
        '"Case","5","skipped","0","0","0",""',
      ]);
    });

    it.each(['forge-save-id-map', 'forge-save-results-csv', 'forge-save-result-json'])(
      'keeps the keyboard on %s while VS Code asks where to save, and asks it once',
      (button) => {
        mappedRun();
        render(<ForgeResults />);
        fireEvent.click(screen.getByTestId('forge-results-export'));

        pressFromTheKeyboard(screen.getByTestId(button));
        fireEvent.click(screen.getByTestId(button));

        saved();
        expect(keyboardOn()).toBe(button);
      },
    );

    it('saves the whole result as a JSON file', () => {
      mappedRun();
      render(<ForgeResults />);

      fireEvent.click(screen.getByTestId('forge-save-result-json'));

      const file = saved();
      expect(file.suggestedName).toMatch(/^sandforge-forge-result-\d{4}-\d{2}-\d{2}\.json$/);
      expect(file.extensions).toEqual(['json']);
      expect(JSON.parse(file.content)).toEqual(mockResult);
    });

    it('names no one a filter of the run names, in the file as in what it copies', async () => {
      mockResult = Object.assign(makeMockResult(), {
        config: {
          ...RUN_CONFIG,
          soqlQuery: "SELECT Id FROM Contact WHERE LastName = 'Quorvath' LIMIT 20",
          objectSoqlFilters: { Case: "SuppliedName = 'Quorvath'" },
        },
      });
      const writeText = vi.fn((_text: string) => Promise.resolve());
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText },
        configurable: true,
        writable: true,
      });
      try {
        render(<ForgeResults />);
        fireEvent.click(screen.getByTestId('forge-save-result-json'));
        await act(async () => {
          fireEvent.click(screen.getByTestId('forge-export-json'));
        });

        const { content } = saved();
        expect(content).not.toContain('Quorvath');
        expect((JSON.parse(content) as { config: unknown }).config).toMatchObject({
          soqlQuery: "SELECT Id FROM Contact WHERE LastName = '…' LIMIT 20",
          objectSoqlFilters: { Case: "SuppliedName = '…'" },
        });
        expect(writeText.mock.calls[0]?.[0]).toBe(content);
      } finally {
        Reflect.deleteProperty(navigator, 'clipboard');
        useNotificationStore.setState({ notifications: [] });
      }
    });

    describe('of a run whose ids are in its journal', () => {
      /** A run past the bound: its counts, and none of its ids. */
      function runInTheJournal(overrides: Record<string, unknown> = {}): void {
        mockResult = Object.assign(makeMockResult(), {
          forgeId: 'forge-journal',
          idRemapCount: 60_002,
          idRemapTable: {},
          idRemapExisting: [],
          idRemapCreated: [],
          idRemapByObject: [{ objectApiName: 'Account', created: 60_000, linked: 2 }],
          createdCount: 60_000,
          remapInJournal: true,
          journalId: 'forge-run-1',
          journalPart: 0,
          ...overrides,
        });
      }

      it('offers a retry while its journal is there', () => {
        mockGraph = makeMockGraphWithError();
        runInTheJournal({ status: 'partial', graph: mockGraph });
        render(<ForgeResults />);

        expect(screen.getByTestId('forge-retry-failed')).toBeDefined();
      });

      it('says where its ids are, and saves its Id map from there through the extension', () => {
        runInTheJournal();
        render(<ForgeResults />);

        expect(screen.getByTestId('forge-id-mapping-journal').textContent).toContain(
          'The ids of the 60,002 records this run mapped are kept in its journal, not in its results: Save the Id map writes them to a file.',
        );
        expect(screen.queryByTestId('forge-save-id-map')).toBeNull();
        fireEvent.click(screen.getByTestId('forge-save-id-map-journal'));

        expect(sent('forge:export-ids:request')).toEqual([{ forgeId: 'forge-journal' }]);
        expect(sent('file:save')).toEqual([]);
        replyTo('forge:export-ids:request', 'forge:export-ids:response', {
          status: 'saved',
          path: '/picked/id-map.csv',
          rows: 60_002,
        });
        expect(useNotificationStore.getState().notifications.at(-1)?.message).toContain(
          '/picked/id-map.csv',
        );
      });

      it('says its journal is gone, and offers neither its Id map nor a retry', () => {
        // A run that failed objects: one whose journal is there offers a retry.
        mockGraph = makeMockGraphWithError();
        runInTheJournal({ journalGone: true, status: 'partial', graph: mockGraph });
        render(<ForgeResults />);

        expect(screen.getByTestId('forge-id-mapping-journal').textContent).toContain(
          'which is gone',
        );
        expect(screen.queryByTestId('forge-save-id-map-journal')).toBeNull();
        expect(screen.queryByTestId('forge-retry-failed')).toBeNull();
      });
    });

    it('offers no Id map file for a run that mapped no record', () => {
      render(<ForgeResults />);

      expect(screen.queryByTestId('forge-save-id-map')).toBeNull();
      expect(screen.getByTestId('forge-save-results-csv')).toBeDefined();
    });

    it('keeps the copy of the result to the clipboard, named for what it does', async () => {
      const writeText = vi.fn((_text: string) => Promise.resolve());
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText },
        configurable: true,
        writable: true,
      });
      try {
        mappedRun();
        render(<ForgeResults />);
        const copy = screen.getByTestId('forge-export-json');
        expect(copy.textContent).toBe('Copy JSON');
        await act(async () => {
          fireEvent.click(copy);
        });

        expect(JSON.parse(writeText.mock.calls[0]?.[0] ?? '')).toEqual(mockResult);
        expect(sent('file:save')).toEqual([]);
      } finally {
        Reflect.deleteProperty(navigator, 'clipboard');
      }
    });
  });

  describe('opening a record the run created', () => {
    /** A run that created an account and a contact, and linked to an account. */
    function createdRun(): void {
      mockResult = Object.assign(makeMockResult(), {
        forgeId: 'forge-created',
        idRemapTable: {
          '001000000000001SRC': '001000000000001AAA',
          '003000000000001SRC': '003000000000001AAA',
          '001000000000002SRC': '001000000000002AAA',
        },
        idRemapExisting: ['001000000000002SRC'],
        idRemapCreated: [
          { objectApiName: 'Account', sourceIds: ['001000000000001SRC'] },
          { objectApiName: 'Contact', sourceIds: ['003000000000001SRC'] },
        ],
      });
    }

    it('asks the extension to open it, naming the run and the record, never an address', () => {
      createdRun();
      render(<ForgeResults />);

      const open = screen.getByRole('button', {
        name: 'Open Contact 003000000000001AAA in the target org',
      });
      expect(open.textContent).toBe('003000000000001AAA');
      fireEvent.click(open);

      expect(sent('forge:open-record')).toEqual([
        { forgeId: 'forge-created', recordId: '003000000000001AAA' },
      ]);
      expect(screen.getByTestId('forge-id-mapping').textContent).toContain(
        'Select the Id of a record this run created to open it in the target org.',
      );
    });

    it('opens, from above the figures, the copy of the record the run cloned', () => {
      // It was one button among the ids of the Id map, in write order.
      createdRun();
      mockConfig = { ...RUN_CONFIG, inputMode: 'record', recordId: '001000000000001SRC' };
      useOrgStore.setState({
        orgs: [{ id: 'org-target', alias: 'QA-SANDBOX' } as SalesforceOrg],
      });
      render(<ForgeResults />);

      const open = screen.getByTestId('forge-results-open-root-btn');
      expect(open.textContent).toBe('Open the Account cloned in QA-SANDBOX');
      fireEvent.click(open);

      expect(sent('forge:open-record')).toEqual([
        { forgeId: 'forge-created', recordId: '001000000000001AAA' },
      ]);
      useOrgStore.setState({ orgs: [] });
    });

    it('names the copy by its object’s label, as discovery’s describe gave it', () => {
      // "Open the Invoice__c cloned": the object's API name in a sentence.
      createdRun();
      mockResult = {
        ...mockResult,
        graph: {
          ...mockResult.graph,
          nodes: mockResult.graph.nodes.map((node) =>
            node.objectApiName === 'Account' ? { ...node, label: 'Compte' } : node,
          ),
        },
      };
      mockConfig = { ...RUN_CONFIG, inputMode: 'record', recordId: '001000000000001SRC' };
      useOrgStore.setState({
        orgs: [{ id: 'org-target', alias: 'QA-SANDBOX' } as SalesforceOrg],
      });
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-results-open-root-btn').textContent).toBe(
        'Open the Compte cloned in QA-SANDBOX',
      );
      useOrgStore.setState({ orgs: [] });
    });

    it('offers no copy to open of a simulation, which created none', () => {
      createdRun();
      mockResult = { ...mockResult, dryRun: true } as typeof mockResult;
      mockConfig = { ...RUN_CONFIG, inputMode: 'record', recordId: '001000000000001SRC' };
      render(<ForgeResults />);

      expect(screen.queryByTestId('forge-results-open-root')).toBeNull();
    });

    it('offers no link to a record the run linked to rather than created', () => {
      createdRun();
      render(<ForgeResults />);

      expect(screen.getAllByTestId('forge-id-mapping-open').map((b) => b.textContent)).toEqual([
        '001000000000001AAA',
        '003000000000001AAA',
      ]);
      const linkedRow = screen.getAllByTestId('forge-id-mapping-row')[2];
      expect(within(linkedRow).queryByRole('button')).toBeNull();
    });

    it('says why the record did not open, where it was asked for', () => {
      createdRun();
      render(<ForgeResults />);
      fireEvent.click(screen.getAllByTestId('forge-id-mapping-open')[0]);

      replyTo('forge:open-record', 'forge:open-record:response', {
        status: 'error',
        message: 'VS Code did not open the page.',
      });

      expect(screen.getByTestId('forge-id-mapping-open-status').textContent).toBe(
        'The record could not be opened: VS Code did not open the page.',
      );
    });

    it('says why the extension refused to open it', () => {
      createdRun();
      render(<ForgeResults />);
      fireEvent.click(screen.getAllByTestId('forge-id-mapping-open')[0]);

      replyTo('forge:open-record', 'forge:open-record:error', {
        message: 'This run is no longer in the Forge history.',
        code: 'NOT_FOUND',
        retryable: false,
      });

      expect(screen.getByTestId('forge-id-mapping-open-status').textContent).toBe(
        'The record could not be opened: This run is no longer in the Forge history.',
      );
    });

    it('links the records the run created in a map long enough to be windowed', () => {
      const table: Record<string, string> = {};
      const sourceIds: string[] = [];
      for (let i = 0; i < ID_REMAP_VIRTUALIZE_THRESHOLD + 5; i++) {
        const n = String(i).padStart(12, '0');
        table[`001${n}SRC`] = `001${n}AAA`;
        sourceIds.push(`001${n}SRC`);
      }
      mockResult = Object.assign(makeMockResult(), {
        forgeId: 'forge-large',
        idRemapTable: table,
        idRemapCreated: [{ objectApiName: 'Account', sourceIds }],
      });
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-id-mapping-virtual')).toBeDefined();
      fireEvent.click(screen.getAllByTestId('forge-id-mapping-open')[0]);
      expect(sent('forge:open-record')).toEqual([
        { forgeId: 'forge-large', recordId: '001000000000000AAA' },
      ]);
    });
  });

  describe('removing the run from its results', () => {
    const TARGET = { id: 'org-target', alias: 'QA-SANDBOX' } as SalesforceOrg;

    beforeEach(() => {
      useOrgStore.setState({ orgs: [TARGET] });
    });

    it('offers no removal, no record to open and no retry for a simulation, which wrote nothing', () => {
      mockGraph = makeMockGraphWithError();
      mockResult = Object.assign(makeMockResult(), {
        graph: mockGraph,
        forgeId: 'forge-simulated',
        dryRun: true,
        idRemapTable: { '001000000000001SRC': '001000000000001AAA' },
        idRemapCreated: [{ objectApiName: 'Account', sourceIds: ['001000000000001SRC'] }],
        errors: [
          {
            objectApiName: 'Contact',
            stage: 'insert',
            failedCount: 2,
            attemptedCount: 20,
            samples: [
              {
                recordSummary: 'LastName=Doe',
                messages: ['REQUIRED_FIELD_MISSING: Required fields are missing: [AccountId]'],
              },
            ],
          },
        ],
      });
      render(<ForgeResults />);

      expect(screen.queryByTestId('forge-results-removal')).toBeNull();
      expect(screen.queryByTestId('forge-id-mapping-open')).toBeNull();
      expect(screen.queryByTestId('forge-retry-failed')).toBeNull();
      expect(screen.queryByTestId('forge-retry-parents')).toBeNull();
      // What it found can still be saved.
      expect(screen.getByTestId('forge-save-results-csv')).toBeDefined();
    });

    it('offers the removal and the verification of a run whose ids are in its journal, from its counts', () => {
      mockResult = Object.assign(makeMockResult(), {
        forgeId: 'forge-journal',
        idRemapCount: 60_000,
        idRemapTable: {},
        idRemapExisting: [],
        idRemapCreated: [],
        idRemapByObject: [{ objectApiName: 'Account', created: 60_000, linked: 0 }],
        createdCount: 60_000,
        remapInJournal: true,
        journalId: 'forge-run-1',
        journalPart: 0,
      });
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-results-verify-run')).toBeDefined();
      fireEvent.click(screen.getByTestId('forge-results-remove'));
      expect(
        within(screen.getByTestId('forge-removal-plan'))
          .getAllByRole('listitem')
          .map((item) => item.textContent),
      ).toEqual(['Account: 60,000 records']);
    });

    it('offers to look for the records of a run that created nothing and lost the answer of its call', () => {
      mockResult = Object.assign(makeMockResult(), {
        forgeId: 'forge-lost',
        status: 'failure',
        idRemapCount: 0,
        idRemapTable: {},
        idRemapExisting: [],
        idRemapCreated: [],
        createdCount: 0,
        mayHaveBeenWritten: [{ objectApiName: 'Account', sourceIds: ['001000000000001SRC'] }],
      });
      render(<ForgeResults />);

      expect(
        screen
          .getByTestId('forge-next-steps')
          .contains(screen.getByTestId('forge-results-unanswered')),
      ).toBe(true);
      // Nothing to read back, nor to keep in a checkpoint.
      expect(screen.queryByTestId('forge-results-verify-run')).toBeNull();
      expect(screen.queryByTestId('forge-results-checkpoint-now')).toBeNull();
    });

    it('says the journal of such a run is gone, and offers neither its removal nor its verification', () => {
      mockResult = Object.assign(makeMockResult(), {
        forgeId: 'forge-journal',
        idRemapCount: 60_000,
        idRemapTable: {},
        idRemapExisting: [],
        idRemapCreated: [],
        idRemapByObject: [{ objectApiName: 'Account', created: 60_000, linked: 0 }],
        createdCount: 60_000,
        remapInJournal: true,
        journalId: 'forge-run-1',
        journalPart: 0,
        journalGone: true,
      });
      render(<ForgeResults />);

      expect(screen.queryByTestId('forge-results-remove')).toBeNull();
      expect(screen.queryByTestId('forge-results-verify-run')).toBeNull();
      expect(screen.getByTestId('forge-results-journal-gone')).toBeDefined();
    });

    it('offers the removal of the records the run created, and no retry once it took some', () => {
      mockGraph = makeMockGraphWithError();
      mockResult = Object.assign(makeMockResult(), {
        graph: mockGraph,
        forgeId: 'forge-removable',
        idRemapTable: { '001000000000001SRC': '001000000000001AAA' },
        idRemapCreated: [{ objectApiName: 'Account', sourceIds: ['001000000000001SRC'] }],
      });
      render(<ForgeResults />);
      expect(screen.getByTestId('forge-retry-failed')).toBeDefined();

      fireEvent.click(screen.getByTestId('forge-results-remove'));
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'QA-SANDBOX' } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));
      expect(sent('forge:undo')).toEqual([{ forgeId: 'forge-removable', includeChanged: false }]);

      replyTo('forge:undo', 'forge:undo:response', {
        result: {
          forgeId: 'forge-removable',
          status: 'success',
          includeChanged: false,
          finishedAt: '2026-10-01T09:00:00.000Z',
          objects: [
            {
              objectApiName: 'Account',
              planned: 1,
              deleted: 1,
              alreadyGone: 0,
              keptChanged: 0,
              keptDependents: 0,
              refused: 0,
              heldBy: [],
              unchecked: [],
              reasons: [],
            },
          ],
        },
        operationId: 'forge-undo-1',
      });
      replyTo('forge:history:list', 'forge:history:list:response', {
        history: [
          {
            ...mockResult,
            targetOrgId: 'org-target',
            undo: {
              removedAt: '2026-10-01T09:00:00.000Z',
              deleted: 1,
              alreadyGone: 0,
              kept: 0,
              refused: 0,
            },
            removalLeft: [],
          },
        ],
      });

      expect(screen.getByTestId('forge-removal-result').textContent).toContain(
        'No record this run created is left in QA-SANDBOX.',
      );
      // The extension refuses a retry of a run whose records were removed.
      expect(screen.queryByTestId('forge-retry-failed')).toBeNull();
      expect(screen.queryByTestId('forge-results-remove')).toBeNull();
    });
  });

  /* ---- Duration + Timestamp ---- */

  it('should display duration and timestamp from result', () => {
    render(<ForgeResults />);
    const duration = screen.getByTestId('forge-results-duration');
    expect(duration).toBeDefined();
    // duration = 10000ms => 10s => formatElapsed(10) = "0:10"
    expect(duration.textContent).toContain('0:10');
    const timestamp = screen.getByTestId('forge-results-timestamp');
    expect(timestamp).toBeDefined();
    expect(timestamp.textContent).toContain('2026');
    expect(timestamp.textContent).toMatch(/^Completed: /);
  });

  it('dates a run that stopped before its end by when it stopped, not as completed', () => {
    mockResult = Object.assign(makeMockResult(), { forgeId: 'forge-stopped' });
    mockRunError = { message: 'INVALID_SESSION_ID', stoppedRun: { forgeId: 'forge-stopped' } };
    const { unmount } = render(<ForgeResults />);
    expect(screen.getByTestId('forge-results-timestamp').textContent).toMatch(/^Stopped: /);
    unmount();

    // A cancelled run, as the history keeps it.
    mockRunError = null;
    mockResult = Object.assign(makeMockResult(), { cancelled: true });
    render(<ForgeResults />);
    expect(screen.getByTestId('forge-results-timestamp').textContent).toMatch(/^Stopped: /);
  });

  it('says when the run ended is unknown when its stored time is not a date', () => {
    // It read "Invalid Date".
    mockResult = { ...makeMockResult(), timestamp: 'not a date' };
    render(<ForgeResults />);

    const timestamp = screen.getByTestId('forge-results-timestamp');
    expect(timestamp.textContent).toContain('unknown');
    expect(timestamp.textContent).not.toContain('Invalid Date');
  });

  /* ---- Sort by column ---- */

  it('should sort table rows when clicking a column header', () => {
    render(<ForgeResults />);
    // Default sort is objectApiName asc: Account, Case, Contact
    const rows = screen.getAllByTestId('forge-results-row');
    expect(rows[0].textContent).toContain('Account');
    expect(rows[1].textContent).toContain('Case');
    expect(rows[2].textContent).toContain('Contact');

    // Click objectApiName header again to toggle to desc
    fireEvent.click(screen.getByTestId('forge-results-sort-object'));
    const rowsDesc = screen.getAllByTestId('forge-results-row');
    expect(rowsDesc[0].textContent).toContain('Contact');
    expect(rowsDesc[1].textContent).toContain('Case');
    expect(rowsDesc[2].textContent).toContain('Account');
  });

  /* ---- Filter by status ---- */

  it('names the status filter', () => {
    render(<ForgeResults />);
    expect(screen.getByRole('combobox', { name: 'Filter by status' })).toBe(
      screen.getByTestId('forge-results-status-filter'),
    );
  });

  it('should filter table rows by status', () => {
    render(<ForgeResults />);
    const filter = screen.getByTestId('forge-results-status-filter');
    expect(filter).toBeDefined();

    // Filter to "done" only
    fireEvent.change(filter, { target: { value: 'done' } });
    const rows = screen.getAllByTestId('forge-results-row');
    // Account (done) + Contact (done) = 2 rows, Case (skipped) filtered out
    expect(rows.length).toBe(2);
    expect(rows[0].textContent).toContain('Account');
    expect(rows[1].textContent).toContain('Contact');
  });

  it('lists an object a cancel stopped while it was written as stopped, and filters it so', () => {
    // It ended done, and the results listed it among the objects written whole.
    mockGraph = {
      ...makeMockGraph(),
      nodes: makeMockGraph().nodes.map((node) =>
        node.objectApiName === 'Contact' ? { ...node, status: 'stopped' as const } : node,
      ),
    };
    render(<ForgeResults />);

    const badge = screen.getByTestId('forge-results-status-stopped');
    expect(badge.textContent).toBe('Stopped');
    expect(badge.className).toContain('text-status-warning');
    expect(screen.queryAllByTestId('forge-results-status-done')).toHaveLength(1);

    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by status' }), {
      target: { value: 'stopped' },
    });
    expect(screen.getByRole('option', { name: 'Stopped' })).toBeDefined();
    expect(
      screen.getAllByTestId('forge-results-row').map((row) => row.querySelector('td')?.textContent),
    ).toEqual(['Contact']);
  });

  /** Each object's status as its badge says it, in the table's order. */
  const statusBadges = (): Array<string | null> =>
    screen
      .getAllByTestId('forge-results-row')
      .map(
        (row) => row.querySelector('[data-testid^="forge-results-status-"]')?.textContent ?? null,
      );

  it('names the status of each object in words, not by its code', () => {
    // The badge printed the code itself — "done", "error" — in every language.
    const graph = makeMockGraphWithError();
    mockGraph = {
      ...graph,
      nodes: graph.nodes.map((node) =>
        node.objectApiName === 'Contact' ? { ...node, status: 'stopped' as const } : node,
      ),
    };
    render(<ForgeResults />);

    // Account, Case, Contact, Opportunity: sorted by name.
    expect(statusBadges()).toEqual(['Done', 'Skipped', 'Stopped', 'Failed']);
  });

  it('names each status in the language the panel is set to, and keeps the codes in the report it copies', async () => {
    // The report is written in English, headings and notes alike: the codes
    // the run gave stay in it, as the tests and scripts that read it expect.
    mockGraph = makeMockGraphWithError();
    const writeText = vi.fn((_text: string) => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
      writable: true,
    });
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      render(<ForgeResults />);

      expect(statusBadges()).toEqual([
        fr.forge.nodeStatus.done,
        fr.forge.nodeStatus.skipped,
        fr.forge.nodeStatus.done,
        fr.forge.nodeStatus.error,
      ]);
      await act(async () => {
        fireEvent.click(screen.getByTestId('forge-copy-report'));
      });
      const report = writeText.mock.calls[0]?.[0] ?? '';
      expect(report).toContain('| Account | 10 | done | - |');
      expect(report).toContain('| Opportunity | 8 | error | UNABLE_TO_LOCK_ROW |');
    } finally {
      await i18n.changeLanguage('en');
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  describe('sorted by status', () => {
    /** Account done, Case skipped, Contact stopped by a cancel, Opportunity failed. */
    const withEveryEnd = (): ForgeGraph => {
      const graph = makeMockGraphWithError();
      return {
        ...graph,
        nodes: graph.nodes.map((node) =>
          node.objectApiName === 'Contact' ? { ...node, status: 'stopped' as const } : node,
        ),
      };
    };

    it('orders the statuses by the words the badges show, not by their codes', async () => {
      // Sorted by the code, "Échoué" (error) came second, where "error" did,
      // and "Arrêté" (stopped) last.
      mockGraph = withEveryEnd();
      i18n.addResourceBundle('fr', 'translation', fr, true, true);
      await i18n.changeLanguage('fr');
      try {
        render(<ForgeResults />);
        fireEvent.click(screen.getByTestId('forge-results-sort-status'));
        expect(statusBadges()).toEqual(['Arrêté', 'Échoué', 'Ignoré', 'Terminé']);

        fireEvent.click(screen.getByTestId('forge-results-sort-status'));
        expect(statusBadges()).toEqual(['Terminé', 'Ignoré', 'Échoué', 'Arrêté']);
      } finally {
        await i18n.changeLanguage('en');
      }
    });

    it('orders them as the panel’s language does, not the host’s', async () => {
      // Japanese orders kanji by their reading; the host's English collation,
      // by code point, put 停止 (stopped) before 完了 (done).
      mockGraph = withEveryEnd();
      i18n.addResourceBundle('ja', 'translation', ja, true, true);
      await i18n.changeLanguage('ja');
      try {
        render(<ForgeResults />);
        fireEvent.click(screen.getByTestId('forge-results-sort-status'));
        expect(statusBadges()).toEqual(['スキップ', '完了', '失敗', '停止']);
      } finally {
        await i18n.changeLanguage('en');
      }
    });
  });

  /* ---- Collapsible logs toggle ---- */

  it('should toggle execution logs visibility', () => {
    render(<ForgeResults />);
    const toggleBtn = screen.getByTestId('forge-results-toggle-logs');
    expect(toggleBtn).toBeDefined();
    // Logs should be collapsed by default (no logstream visible)
    expect(screen.queryByTestId('logstream')).toBeNull();
    // Click to expand
    fireEvent.click(toggleBtn);
    expect(screen.getByTestId('logstream')).toBeDefined();
    // Click again to collapse
    fireEvent.click(toggleBtn);
    expect(screen.queryByTestId('logstream')).toBeNull();
  });

  /* ---- Id remap table virtualization ---- */

  /** One source -> target pair per cloned record, as the executor returns them. */
  const makeIdRemapTable = (count: number): Record<string, string> => {
    const table: Record<string, string> = {};
    for (let i = 0; i < count; i++) {
      const suffix = String(i).padStart(9, '0');
      table[`001SRC${suffix}`] = `001TGT${suffix}`;
    }
    return table;
  };

  it('should render a window, not 5000 rows, for a large id remap table', () => {
    mockResult = { ...makeMockResult(), idRemapTable: makeIdRemapTable(5000) };
    render(<ForgeResults />);

    const rows = screen.getAllByTestId('forge-id-mapping-row');
    expect(rows.length).toBeGreaterThan(0);
    // A plain table would mount all 5000 rows (10 000 cells) at once.
    expect(rows.length).toBeLessThan(100);
    expect(screen.getByTestId('forge-id-mapping-virtual')).toBeDefined();
  });

  it('should still announce the full count while rendering only a window', () => {
    mockResult = { ...makeMockResult(), idRemapTable: makeIdRemapTable(5000) };
    render(<ForgeResults />);

    const panel = screen.getByTestId('forge-id-mapping');
    expect(panel.textContent).toContain('5,000 records');
    expect(screen.getAllByTestId('forge-id-mapping-row').length).toBeLessThan(100);
  });

  it('should keep the plain table below the virtualization threshold', () => {
    const count = ID_REMAP_VIRTUALIZE_THRESHOLD;
    mockResult = { ...makeMockResult(), idRemapTable: makeIdRemapTable(count) };
    render(<ForgeResults />);

    expect(screen.getByTestId('forge-id-mapping-table')).toBeDefined();
    expect(screen.queryByTestId('forge-id-mapping-virtual')).toBeNull();
    expect(screen.getAllByTestId('forge-id-mapping-row')).toHaveLength(count);
  });

  /* ---- Records the target already held ---- */

  it('reads the inserted count the run reported rather than the graph it never updates', () => {
    mockResult = { ...makeMockResult(), createdCount: 12 } as typeof mockResult;
    render(<ForgeResults />);

    expect(screen.getAllByTestId('kpi-value')[0].textContent).toBe('12');
  });

  it('shows the records linked to existing ones next to the inserted ones, not inside them', () => {
    mockResult = {
      ...makeMockResult(),
      createdCount: 12,
      linkedExistingCount: 3,
    } as typeof mockResult;
    render(<ForgeResults />);

    const cards = screen.getAllByTestId('kpi-card');
    expect(cards).toHaveLength(7);
    const values = screen.getAllByTestId('kpi-value').map((v) => v.textContent);
    expect(values[0]).toBe('12');
    expect(values[1]).toBe('3');
    expect(cards[1].textContent).toContain('Linked to existing');
    // (12 created + 3 linked) of 35
    expect(within(kpiCard('Success Rate')).getByTestId('kpi-value').textContent).toBe('43%');
  });

  it('lists per object what was linked and what could not be identified', () => {
    mockResult = {
      ...makeMockResult(),
      linkedExistingCount: 2,
      existingRecords: [
        { objectApiName: 'Account', linked: 2, unidentified: 0 },
        { objectApiName: 'AccountContactRelation', linked: 0, unidentified: 1 },
      ],
    } as typeof mockResult;
    render(<ForgeResults />);

    const rows = screen.getAllByTestId('forge-results-existing-row').map((r) => r.textContent);
    expect(rows).toEqual([
      'Account — 2 linked, not created',
      'AccountContactRelation — 1 not identified — counted as failed, and its children lost the link',
    ]);
  });

  it('says apart the records linked to a record the run created, in the cards, per object and in the report', async () => {
    // Run for real on a whole org: "13 linked to records already in the
    // target", ten of them linked to the accounts the run had just written.
    mockResult = {
      ...makeMockResult(),
      createdCount: 12,
      linkedExistingCount: 13,
      linkedToCreatedCount: 10,
      existingRecords: [
        { objectApiName: 'Account', linked: 13, linkedToCreated: 10, unidentified: 0 },
      ],
    } as typeof mockResult;
    const writeText = vi.fn((_text: string) => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
      writable: true,
    });
    try {
      render(<ForgeResults />);

      const cards = screen.getAllByTestId('kpi-card');
      expect(cards).toHaveLength(8);
      expect(cards[1].textContent).toBe('Linked to existing3');
      expect(cards[2].textContent).toBe("Linked to the run's records10");
      expect(screen.getAllByTestId('forge-results-existing-row').map((r) => r.textContent)).toEqual(
        [
          'Account — 3 linked, not created — 10 linked to records this run created, refused as their copies',
        ],
      );

      await act(async () => {
        fireEvent.click(screen.getByTestId('forge-copy-report'));
      });
      const report = writeText.mock.calls[0]?.[0] ?? '';
      expect(report).toContain('- Linked to existing: 3\n');
      expect(report).toContain('- Linked to records the run created (refused as copies): 10\n');
      expect(report).toContain('| Account | 3 (and 10 to records the run created) | 0 |');
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('says apart the records the platform wrote with the run’s own, never as records the target held, in the cards and in the report', async () => {
    // A contact's direct relation to its account, written by the platform
    // with each contact the run created: the card said the target held them.
    mockResult = {
      ...makeMockResult(),
      createdCount: 12,
      linkedExistingCount: 9,
      linkedToCreatedCount: 2,
      writtenByThePlatformCount: 5,
      existingRecords: [
        { objectApiName: 'Account', linked: 4, linkedToCreated: 2, unidentified: 0 },
      ],
    } as typeof mockResult;
    const writeText = vi.fn((_text: string) => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
      writable: true,
    });
    try {
      render(<ForgeResults />);

      const cards = screen.getAllByTestId('kpi-card');
      expect(cards).toHaveLength(9);
      expect(cards[1].textContent).toBe('Linked to existing2');
      expect(cards[2].textContent).toBe("Linked to the run's records2");
      expect(cards[3].textContent).toBe('Written by the platform5');

      await act(async () => {
        fireEvent.click(screen.getByTestId('forge-copy-report'));
      });
      const report = writeText.mock.calls[0]?.[0] ?? '';
      expect(report).toContain('- Linked to existing: 2\n');
      expect(report).toContain('- Written by the platform with the records the run created: 5\n');
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('says the linked counts of a simulation in the conditional: it wrote nothing, nor did the platform', () => {
    mockResult = {
      ...makeMockResult(),
      dryRun: true,
      wouldInsertCount: 12,
      linkedExistingCount: 9,
      linkedToCreatedCount: 2,
      writtenByThePlatformCount: 5,
    } as typeof mockResult;
    render(<ForgeResults />);

    const cards = screen.getAllByTestId('kpi-card').map((card) => card.textContent);
    expect(cards).toEqual(
      expect.arrayContaining([
        'Would be inserted12',
        'Would be linked to existing2',
        "Would be linked to the run's records2",
        'Would be written by the platform5',
      ]),
    );
    expect(screen.queryByText('Written by the platform')).toBeNull();
  });

  it('shows no card of the records the platform wrote when it wrote none', () => {
    mockResult = {
      ...makeMockResult(),
      createdCount: 12,
      linkedExistingCount: 3,
    } as typeof mockResult;
    render(<ForgeResults />);

    expect(screen.queryByText('Written by the platform')).toBeNull();
  });

  it('says in the copied report which sample of the whole org the run copied', async () => {
    mockResult = {
      ...makeMockResult(),
      sample: wholeOrgSampleResult({ drawnBy: 'dryRun' }),
    } as typeof mockResult;
    const writeText = vi.fn((_text: string) => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
      writable: true,
    });
    try {
      render(<ForgeResults />);
      await act(async () => {
        fireEvent.click(screen.getByTestId('forge-copy-report'));
      });
      expect(writeText.mock.calls[0]?.[0] ?? '').toContain(
        '- Sample of the whole org: 0.4 % of the roots of each object, seed 1, spread over the org; ' +
          'plan SHA-256 9f86d081884c…, drawn 2026-11-14T14:02:00.000Z; drawn by the simulation, its plan taken up\n',
      );
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('shows no notice and no extra card for a run the target held nothing of', () => {
    render(<ForgeResults />);

    expect(screen.queryByTestId('forge-results-existing')).toBeNull();
    expect(screen.getAllByTestId('kpi-card')).toHaveLength(6);
  });

  describe('the calls the run made', () => {
    /** What the card of the calls, the last of the row, says: its label, then its value. */
    function callsCard(): { label: string; value: string } {
      const card = screen.getAllByTestId('kpi-card').at(-1);
      if (!card) throw new Error('no KPI card');
      const value = within(card).getByTestId('kpi-value').textContent ?? '';
      const text = card.textContent ?? '';
      return { label: text.endsWith(value) ? text.slice(0, -value.length) : text, value };
    }

    /** The graph shown, discovery's estimate of 3 and 2 calls on its two objects taken. */
    function withEstimates(): void {
      mockGraph = {
        ...mockGraph,
        nodes: mockGraph.nodes.map((node) =>
          node.objectApiName === 'Account'
            ? { ...node, estimatedApiCalls: 3 }
            : node.objectApiName === 'Contact'
              ? { ...node, estimatedApiCalls: 2 }
              : node,
        ),
      };
    }

    it('shows the calls the run counted, not discovery estimates added up', () => {
      // The card added up the estimate of each node, a guess at the writes of
      // whole tables, and called it the calls the run consumed.
      withEstimates();
      mockResult = { ...makeMockResult(), apiCalls: 64 } as typeof mockResult;
      render(<ForgeResults />);

      expect(callsCard()).toEqual({ label: 'API Calls', value: '64' });
    });

    it('shows the estimate discovery made, said to be one, for a result that counted no call', () => {
      withEstimates();
      render(<ForgeResults />);

      expect(callsCard()).toEqual({ label: 'Estimated API Calls', value: '5' });
    });

    it('gives no estimate for a run whose objects nobody counted, rather than zero', () => {
      // A starter template's graph skips discovery: every estimate is a
      // placeholder zero, of a run that reads and writes each object.
      mockGraph = {
        ...mockGraph,
        nodes: mockGraph.nodes.map((node) => ({ ...node, recordCountUnknown: true })),
      };
      render(<ForgeResults />);

      expect(callsCard()).toEqual({ label: 'Estimated API Calls', value: '—' });
    });
  });

  it('marks the Id-map rows that point at a record the target already held', () => {
    mockResult = {
      ...makeMockResult(),
      idRemapTable: {
        '001SRC000000001': '001TGT000000001',
        '001SRC000000002': '001TGT000000002',
      },
      idRemapExisting: ['001SRC000000002'],
    } as typeof mockResult;
    render(<ForgeResults />);

    const rows = screen.getAllByTestId('forge-id-mapping-row');
    expect(rows[0].querySelector('[data-testid="forge-id-mapping-existing"]')).toBeNull();
    expect(rows[1].querySelector('[data-testid="forge-id-mapping-existing"]')?.textContent).toBe(
      'existing',
    );
    expect(screen.getByTestId('forge-id-mapping').textContent).toContain(
      '1 of them was already in the target org: linked, not created.',
    );
  });

  it('warns about an object whose source read was cut short', () => {
    // Everything past the 50 000-record / 500-page bound was never read, and
    // the run reports success either way.
    mockResult = { ...makeMockResult(), truncatedObjects: ['Contact'] };
    render(<ForgeResults />);

    expect(screen.getByTestId('forge-results-truncated').textContent).toContain('Contact');
  });

  it('shows no truncation warning for a run that read everything', () => {
    mockResult = { ...makeMockResult(), truncatedObjects: [] };
    render(<ForgeResults />);

    expect(screen.queryByTestId('forge-results-truncated')).toBeNull();
    expect(screen.queryByTestId('forge-results-capped')).toBeNull();
  });

  it('says which objects stopped at Records per object, and how to clone the rest', () => {
    // An account's 250 cases cloned at 100 read as a success with nothing to mark the cut.
    mockResult = {
      ...makeMockResult(),
      cappedObjects: { perObject: 100, objects: ['Case', 'OpportunityLineItem'] },
    } as typeof mockResult;
    render(<ForgeResults />);

    expect(screen.getByTestId('forge-results-capped').textContent).toBe(
      'Stopped at 100 per object: Case, OpportunityLineItem. The source holds more rows than were cloned — raise Records per object to clone them.',
    );
  });

  it("names, per object, the fields the clone left empty because they hold a file's content", () => {
    mockResult = Object.assign(makeMockResult(), {
      fileContentFieldsLeftOut: [
        { objectApiName: 'Account', fields: ['Logo__c'] },
        { objectApiName: 'QuoteDocument', fields: ['Document'] },
      ],
    });
    render(<ForgeResults />);

    expect(screen.getByTestId('forge-results-file-content').textContent).toContain(
      "these fields hold a file's content",
    );
    expect(
      screen.getAllByTestId('forge-results-file-content-row').map((row) => row.textContent),
    ).toEqual(['Account — Logo__c', 'QuoteDocument — Document']);
  });

  it('names, per object, the encrypted fields the clone left out because the source user reads them masked', () => {
    mockResult = Object.assign(makeMockResult(), {
      encryptedFieldsLeftOut: [{ objectApiName: 'Contact', fields: ['SSN__c'] }],
    });
    render(<ForgeResults />);

    expect(screen.getByTestId('forge-results-encrypted').textContent).toBe(
      'Contact.SSN__c: encrypted fields the user SandForge reads the source org as sees masked, lacking View Encrypted Data. Left out of every record written, rather than copied as masks.',
    );
  });

  it('says why it left them out when the org would not tell whether the source user views them', () => {
    mockResult = Object.assign(makeMockResult(), {
      encryptedFieldsLeftOut: [
        { objectApiName: 'Contact', fields: ['SSN__c'], encryptedUnread: 'ECONNRESET' },
      ],
    });
    render(<ForgeResults />);

    expect(screen.getByTestId('forge-results-encrypted').textContent).toBe(
      'Contact.SSN__c: encrypted fields. Whether the user SandForge reads the source org as has View Encrypted Data could not be read (ECONNRESET): left out of every record written, as they may be masks. Run it again once the org answers.',
    );
  });

  it('names the fields the target took none of the values of, and why, as a simulation would leave them out', () => {
    // Deployed in a scratch org without the permission set that grants it, a
    // field was left out of every record, the run a success, without a word.
    const fieldsNotWritten = [
      { objectApiName: 'Account', field: 'Region__c', reason: 'hidden' as const, rows: 2 },
    ];
    mockResult = Object.assign(makeMockResult(), { fieldsNotWritten });
    const { unmount } = render(<ForgeResults />);
    expect(screen.getByTestId('forge-results-fields-not-written-row').textContent).toBe(
      'Account.Region__c on 2 rows sent: hidden from the user the run writes as by field-level security; give that user Edit on it',
    );
    unmount();

    mockResult = Object.assign(makeMockResult(), { fieldsNotWritten, dryRun: true });
    render(<ForgeResults />);
    expect(screen.getByTestId('forge-results-fields-not-written-row').textContent).toContain(
      'on 2 rows to send',
    );
  });

  it('says nothing of encrypted fields for a run that left none out', () => {
    mockResult = makeMockResult();
    render(<ForgeResults />);

    expect(screen.queryByTestId('forge-results-encrypted')).toBeNull();
  });

  it('says nothing of file content for a run that left no field empty', () => {
    mockResult = makeMockResult();
    render(<ForgeResults />);

    expect(screen.queryByTestId('forge-results-file-content')).toBeNull();
  });

  it('says how many emails and phone numbers the run neutralized, or that it kept them as read', () => {
    mockResult = Object.assign(makeMockResult(), {
      contactPoints: {
        neutralized: true,
        fields: [{ objectApiName: 'Contact', field: 'Email', kind: 'email' as const, values: 2 }],
        values: 2,
      },
    });
    const { unmount } = render(<ForgeResults />);

    expect(
      screen.getAllByTestId('forge-results-contact-points-row').map((row) => row.textContent),
    ).toEqual(['Contact.Email — 2 values']);
    unmount();

    mockResult = Object.assign(makeMockResult(), {
      contactPoints: { neutralized: false, fields: [], values: 0 },
    });
    render(<ForgeResults />);
    expect(screen.getByTestId('forge-results-contact-points-kept')).toBeDefined();
  });

  it('says how many names every text was read for, and nothing for a run that read them for none', () => {
    mockResult = Object.assign(makeMockResult(), { namesInTexts: { people: 12, companies: 1 } });
    const { unmount } = render(<ForgeResults />);
    expect(screen.getByTestId('names-in-texts-read').textContent).toContain(
      '12 people by first and last name, and 1 company on the records tied to them',
    );
    unmount();

    mockResult = makeMockResult();
    render(<ForgeResults />);
    expect(screen.queryByTestId('names-in-texts')).toBeNull();
  });

  it('names the keys written as read that hold personal data, and says nothing of a run that kept none', () => {
    mockResult = Object.assign(makeMockResult(), { heldInKeys: { Contact: { Legacy_Key__c: 3 } } });
    const { unmount } = render(<ForgeResults />);
    expect(screen.getByTestId('held-in-keys-fields').textContent).toBe(
      'Contact.Legacy_Key__c: personal data on 3 records',
    );
    unmount();

    mockResult = makeMockResult();
    render(<ForgeResults />);
    expect(screen.queryByTestId('held-in-keys')).toBeNull();
  });

  it('names the texts cut to the length of their field, and says nothing of a run that cut none', () => {
    mockResult = Object.assign(makeMockResult(), { textsCut: { Case: { Subject: 3 } } });
    const { unmount } = render(<ForgeResults />);
    expect(screen.getByTestId('texts-cut-fields').textContent).toBe('Case.Subject: 3 texts');
    unmount();

    mockResult = makeMockResult();
    render(<ForgeResults />);
    expect(screen.queryByTestId('texts-cut')).toBeNull();
  });

  it('says nothing of contact points for a run recorded before they were reported', () => {
    mockResult = makeMockResult();
    render(<ForgeResults />);

    expect(screen.queryByTestId('forge-results-contact-points')).toBeNull();
  });

  it('says whose the records went in as, and nothing for a run that reported no owner', () => {
    mockResult = Object.assign(makeMockResult(), {
      owners: {
        choice: 'same' as const,
        kept: 2,
        byUsername: 0,
        toRunningUser: 1,
        reasons: { notInTarget: 1, inactive: 0, queueMissing: 0 },
      },
    });
    const { unmount } = render(<ForgeResults />);

    expect(screen.getByTestId('forge-results-owners-summary').textContent).toBe(
      '2 records kept their owner. 1 went to the user the run wrote as.',
    );
    unmount();

    mockResult = makeMockResult();
    render(<ForgeResults />);
    expect(screen.queryByTestId('forge-results-owners')).toBeNull();
  });

  it('names the picklist values the run replaced or left out, per object and field', () => {
    mockResult = Object.assign(makeMockResult(), {
      picklistValuesChanged: [
        {
          objectApiName: 'Order__c',
          field: 'Status__c',
          reason: 'record-type' as const,
          values: ['Old'],
          rows: 2,
          recordType: 'Retail',
          replacedBy: 'New',
          replacement: 'default' as const,
        },
      ],
    });
    render(<ForgeResults />);

    expect(
      screen.getAllByTestId('forge-results-picklists-row').map((row) => row.textContent),
    ).toEqual([
      'Order__c.Status__c — 2 rows: Old — not allowed for record type Retail, replaced by New, the default of record type Retail',
    ]);
  });

  it('says nothing of picklist values for a run that wrote every one as read', () => {
    mockResult = makeMockResult();
    render(<ForgeResults />);

    expect(screen.queryByTestId('forge-results-picklists')).toBeNull();
  });

  it('says the order products and the prices that take an amount of the target', () => {
    mockResult = Object.assign(makeMockResult(), { listPricesLeftOut: 2, pricesAtStandard: 3 });
    const { unmount } = render(<ForgeResults />);

    expect(screen.getByTestId('forge-list-prices-left-out').textContent).toContain(
      '2 order products go in without the list price that was read',
    );
    expect(screen.getByTestId('forge-list-prices-left-out-standard').textContent).toContain(
      '3 prices that use the standard price go in at the amount the target org holds that one at',
    );
    unmount();

    mockResult = makeMockResult();
    render(<ForgeResults />);
    expect(screen.queryByTestId('forge-list-prices-left-out')).toBeNull();
  });

  it('names the rows written in another currency and their amounts converted, and nothing for a run that wrote none', () => {
    mockResult = Object.assign(makeMockResult(), {
      currenciesReplaced: [
        {
          objectApiName: 'Opportunity',
          from: 'GBP',
          to: 'USD',
          chosenBy: 'corporate' as const,
          rows: 1,
          fields: ['Amount'],
        },
      ],
    });
    const { unmount } = render(<ForgeResults />);

    expect(
      screen.getAllByTestId('forge-results-currencies-row').map((row) => row.textContent),
    ).toEqual([
      "Opportunity — 1 row in GBP, written in USD, the target org's corporate currency — amounts converted at the source org's rates: Amount",
    ]);
    unmount();

    mockResult = makeMockResult();
    render(<ForgeResults />);
    expect(screen.queryByTestId('forge-results-currencies')).toBeNull();
  });

  it('says the record type the target would give the records a simulation would create without one, the one read back after a run, and nothing for a run whose records carried theirs', () => {
    const opportunity = {
      objectApiName: 'Opportunity',
      rows: 3,
      why: { masterInSource: 2, decidedDefault: 1 },
      predicted: {
        developerName: 'SFX_Retail',
        label: 'SFX Retail',
        basis: 'onlyOneOpen' as const,
      },
    };
    mockResult = {
      ...makeMockResult(),
      dryRun: true,
      recordTypesGiven: [opportunity],
    } as typeof mockResult;
    const { unmount } = render(<ForgeResults />);

    const predicted = screen.getByTestId('forge-results-record-types');
    expect(
      within(predicted).getByRole('heading', { name: 'Record types the target org would give' }),
    ).toBeDefined();
    expect(screen.getByTestId('forge-results-record-types-Opportunity').textContent).toMatch(
      /^3 Opportunity records to create without a record type, 2 on Master in the source and 1 given the default by your decision: the target org would give them SFX_Retail \(SFX Retail\), /,
    );
    unmount();

    mockResult = Object.assign(makeMockResult(), {
      recordTypesGiven: [
        {
          ...opportunity,
          readBack: {
            read: 3,
            types: [{ developerName: 'SFX_Retail', label: 'SFX Retail', rows: 3 }],
          },
        },
      ],
    });
    const { unmount: unmountRun } = render(<ForgeResults />);
    expect(screen.getByRole('heading', { name: 'Record types the target org gave' })).toBeDefined();
    expect(screen.getByTestId('forge-results-record-types-Opportunity').textContent).toBe(
      '3 Opportunity records created without a record type, 2 on Master in the source and 1 ' +
        'given the default by your decision: they went in as SFX_Retail (SFX Retail), read back on 3.',
    );
    unmountRun();

    mockResult = makeMockResult();
    render(<ForgeResults />);
    expect(screen.queryByTestId('forge-results-record-types')).toBeNull();
  });

  it('names what still ran of a muted run where the target set another record type than was predicted', () => {
    mockResult = Object.assign(makeMockResult(), {
      mutedAutomation: {
        state: 'muted' as const,
        assigned: ['Bypass_Automation'],
        held: [],
        permissions: ['Bypass_Flows'],
        silenced: [],
        stillRan: [
          {
            objectApiName: 'Opportunity',
            kind: 'flow' as const,
            name: 'Set Opportunity Type',
            why: 'managedPackage' as const,
          },
        ],
        released: true,
      },
      recordTypesGiven: [
        {
          objectApiName: 'Opportunity',
          rows: 2,
          why: { masterInSource: 2 },
          predicted: {
            developerName: 'SFX_Retail',
            label: 'SFX Retail',
            basis: 'onlyOneOpen' as const,
          },
          readBack: {
            read: 2,
            types: [{ developerName: 'SFX_Other', label: 'SFX Other', rows: 2 }],
          },
        },
      ],
    });
    render(<ForgeResults />);

    const line = screen.getByTestId('forge-results-record-types-Opportunity');
    expect(line.textContent).toContain(
      "where SFX_Retail (SFX Retail) was predicted. The target org's automation sets the " +
        'record type, among what still ran on Opportunity: Flow: Set Opportunity Type.',
    );
    expect(line.textContent).not.toContain('went in as SFX_Retail');
  });

  it('lists the decisions the run applied, each with its rows, and none for a run that applied none', () => {
    mockResult = Object.assign(makeMockResult(), {
      decisionsApplied: [
        { kind: 'leave_empty', objectApiName: 'Case', field: 'Origin', from: 'Fax', rows: 4 },
        { kind: 'skip_rows', objectApiName: 'Case', field: 'Origin', from: 'Mail', rows: 2 },
      ],
    });
    const { unmount } = render(<ForgeResults />);

    expect(screen.getAllByTestId('forge-results-decision').map((row) => row.textContent)).toEqual([
      'the field is left emptyCaseOrigin“Fax”4',
      'these rows are skippedCaseOrigin“Mail”2',
    ]);
    unmount();

    mockResult = makeMockResult();
    render(<ForgeResults />);
    expect(screen.queryByTestId('forge-results-decisions')).toBeNull();
  });

  it('says the records sent again for a record lock, which the run alone knew', () => {
    mockResult = Object.assign(makeMockResult(), {
      sentAgainForALock: [
        {
          objectApiName: 'FeedItem',
          write: 'insert',
          rows: 2006,
          written: 2006,
          stillLocked: 0,
          tries: 2,
        },
      ],
    });
    const { unmount } = render(<ForgeResults />);
    expect(screen.getByTestId('forge-results-sent-again').textContent).toContain(
      'Sent again for a record lockFeedItem2,006 records the target org refused',
    );
    unmount();

    mockResult = makeMockResult();
    render(<ForgeResults />);
    expect(screen.queryByTestId('forge-results-sent-again')).toBeNull();
  });

  it('says the Knowledge articles published, and of a simulation those a run would publish', () => {
    const articles = [{ objectApiName: 'Knowledge__kav', published: 12, asInSource: 0 }];
    mockResult = Object.assign(makeMockResult(), { articles });
    const { unmount } = render(<ForgeResults />);
    expect(screen.getByTestId('forge-results-articles').textContent).toContain(
      '12 articles published, as the source org holds them.',
    );
    unmount();

    mockResult = Object.assign(makeMockResult(), { articles, dryRun: true });
    render(<ForgeResults />);
    expect(screen.getByTestId('forge-results-articles').textContent).toContain(
      '12 articles the source org holds published: the run would publish them',
    );
  });

  it('names each field records went in without, how many, what refused it and why', () => {
    mockResult = Object.assign(makeMockResult(), {
      writtenWithoutFields: [
        {
          objectApiName: 'Contact',
          rows: 2,
          fields: [
            {
              field: 'Phone',
              refusedBy: 'validation-rule',
              reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Enter the phone in international format',
              rows: 2,
            },
            // Recorded before a picklist's refusal was written again: a rule's.
            {
              field: 'Email',
              reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Use the domain',
              rows: 1,
            },
            {
              field: 'Preferred_Account__c',
              refusedBy: 'lookup-filter',
              reason:
                'FIELD_FILTER_VALIDATION_EXCEPTION: Value does not exist or does not match filter criteria.',
              rows: 1,
            },
            {
              field: 'Second_Email__c',
              refusedBy: 'invalid-email',
              reason: 'INVALID_EMAIL_ADDRESS: invalid email address: <value>',
              rows: 1,
            },
          ],
        },
        {
          objectApiName: 'Visit__c',
          rows: 3,
          fields: [
            {
              field: 'Rating__c',
              refusedBy: 'restricted-picklist',
              reason:
                'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Yes',
              rows: 3,
            },
            {
              field: 'Kind__c',
              refusedBy: 'restricted-picklist',
              reason:
                'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Odd',
              rows: 1,
              replacedWith: 'Low',
              firstOf: 'record-type',
            },
            {
              field: 'Rank__c',
              refusedBy: 'restricted-picklist',
              reason: 'bad value: Odd',
              rows: 1,
              replacedWith: 'Low',
              firstOf: 'list',
            },
          ],
        },
      ],
    });
    render(<ForgeResults />);

    const panel = screen.getByTestId('forge-results-written-without').textContent;
    expect(panel).toContain('Written without a field the target org refused');
    // Why the check before the write let the value through.
    expect(panel).toContain(
      'one never given values of a field takes none, which nothing read before the write tells',
    );
    // And which lookup is left out: one the target lets be empty.
    expect(panel).toContain('the lookup filter of a lookup it lets be empty');
    expect(
      screen.getAllByTestId('forge-results-written-without-row').map((row) => row.textContent),
    ).toEqual([
      'Contact.Phone — 2 records — a validation rule refused it — FIELD_CUSTOM_VALIDATION_EXCEPTION: Enter the phone in international format',
      'Contact.Email — 1 record — a validation rule refused it — FIELD_CUSTOM_VALIDATION_EXCEPTION: Use the domain',
      'Contact.Preferred_Account__c — 1 record — a lookup filter refused the record it names — FIELD_FILTER_VALIDATION_EXCEPTION: Value does not exist or does not match filter criteria.',
      'Contact.Second_Email__c — 1 record — the target org does not take its value as an email address — INVALID_EMAIL_ADDRESS: invalid email address: <value>',
      'Visit__c.Rating__c — 3 records — a restricted picklist refused its value — INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Yes',
      'Visit__c.Kind__c — 1 record — a restricted picklist refused its value — written with “Low”, the first value its record type takes — INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Odd',
      'Visit__c.Rank__c — 1 record — a restricted picklist refused its value — written with “Low”, the first value of its list — bad value: Odd',
    ]);
  });

  it('names an owner the target holds inactive as what refused the record, in the panel language, and in the report it copies', async () => {
    // A record the target refused for its owner, inactive there, went in again
    // without OwnerId: the row says so in the words of the panel's language,
    // never as the key the extension recorded; the report, in English.
    mockResult = Object.assign(makeMockResult(), {
      writtenWithoutFields: [
        {
          objectApiName: 'Station__c',
          rows: 2,
          fields: [
            {
              field: 'OwnerId',
              refusedBy: 'inactive-owner',
              reason:
                'INACTIVE_OWNER_OR_USER: operation performed with inactive user [005000000000001] as owner of station__c',
              rows: 2,
            },
          ],
        },
      ],
    });
    const writeText = vi.fn((_text: string) => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
      writable: true,
    });
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-results-written-without-row').textContent).toContain(
        ` — ${fr.runResults.writtenWithoutFields.byInactiveOwner} — INACTIVE_OWNER_OR_USER: `,
      );
      await act(async () => {
        fireEvent.click(screen.getByTestId('forge-copy-report'));
      });
      expect(writeText.mock.calls[0]?.[0] ?? '').toContain(
        '| Station__c | OwnerId | 2 | inactive owner | INACTIVE_OWNER_OR_USER: ',
      );
    } finally {
      await i18n.changeLanguage('en');
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('says nothing of fields left out for a run whose rows no validation rule refused', () => {
    mockResult = makeMockResult();
    render(<ForgeResults />);

    expect(screen.queryByTestId('forge-results-written-without')).toBeNull();
  });

  it('copies into the report the fields records went in without, and what refused each', async () => {
    mockResult = Object.assign(makeMockResult(), {
      writtenWithoutFields: [
        {
          objectApiName: 'Contact',
          rows: 1,
          fields: [
            { field: 'Phone', reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Bad phone', rows: 1 },
            {
              field: 'Preferred_Account__c',
              refusedBy: 'lookup-filter',
              reason: 'FIELD_FILTER_VALIDATION_EXCEPTION: Value does not exist',
              rows: 1,
            },
          ],
        },
        {
          objectApiName: 'Visit__c',
          rows: 2,
          fields: [
            {
              field: 'Rating__c',
              refusedBy: 'restricted-picklist',
              reason:
                'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Yes',
              rows: 2,
            },
            {
              field: 'Kind__c',
              refusedBy: 'restricted-picklist',
              reason: 'bad value for restricted picklist field: Odd',
              rows: 1,
              replacedWith: 'Low | Slow',
              firstOf: 'record-type',
            },
          ],
        },
      ],
    });
    const writeText = vi.fn((_text: string) => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
      writable: true,
    });
    try {
      render(<ForgeResults />);
      await act(async () => {
        fireEvent.click(screen.getByTestId('forge-copy-report'));
      });

      const report = writeText.mock.calls[0]?.[0] ?? '';
      expect(report).toContain('## Written Without a Field the Target Refused');
      expect(report).toContain('| Object | Field | Records | Refused by | Refusal |');
      expect(report).toContain(
        '| Contact | Phone | 1 | validation rule | FIELD_CUSTOM_VALIDATION_EXCEPTION: Bad phone |',
      );
      expect(report).toContain(
        '| Contact | Preferred_Account__c | 1 | lookup filter | ' +
          'FIELD_FILTER_VALIDATION_EXCEPTION: Value does not exist |',
      );
      expect(report).toContain(
        '| Visit__c | Rating__c | 2 | restricted picklist | ' +
          'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Yes |',
      );
      expect(report).toContain(
        '| Visit__c | Kind__c, written with "Low \\| Slow", the first value its record type takes | 1 | ' +
          'restricted picklist | bad value for restricted picklist field: Odd |',
      );
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it("keeps a refusal's row whole in the report, its line breaks run into spaces and its pipes escaped", async () => {
    // The refusal is the org's message: a line break in it ended the row, and
    // a pipe opened a column.
    mockResult = Object.assign(makeMockResult(), {
      writtenWithoutFields: [
        {
          objectApiName: 'Contact',
          rows: 1,
          fields: [
            {
              field: 'Phone',
              reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Phone must be written\n+33 | +44',
              rows: 1,
            },
          ],
        },
      ],
    });
    const writeText = vi.fn((_text: string) => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
      writable: true,
    });
    try {
      render(<ForgeResults />);
      await act(async () => {
        fireEvent.click(screen.getByTestId('forge-copy-report'));
      });

      expect(writeText.mock.calls[0]?.[0] ?? '').toContain(
        '| Contact | Phone | 1 | validation rule | FIELD_CUSTOM_VALIDATION_EXCEPTION: Phone must be written +33 \\| +44 |',
      );
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('opens one report at a time when an object has two at the same stage', () => {
    // The orders the target refused and the orders left drafts are two
    // reports on one object at one stage. Keyed by the object and the stage,
    // the two rows shared React's key and their open state: opening one
    // opened both.
    mockResult = Object.assign(makeMockResult(), {
      errors: [
        {
          objectApiName: 'Order',
          stage: 'insert' as const,
          failedCount: 1,
          attemptedCount: 2,
          samples: [
            { recordSummary: 'Name=Second', messages: ['FIELD_CUSTOM_VALIDATION_EXCEPTION'] },
          ],
        },
        {
          objectApiName: 'Order',
          stage: 'insert' as const,
          failedCount: 1,
          attemptedCount: 1,
          samples: [{ recordSummary: 'Order 801 Status=Activated', messages: ['Left a draft'] }],
        },
      ],
    });
    render(<ForgeResults />);

    const [refused, drafts] = screen
      .getAllByTestId('forge-errors-row')
      .map((row) => within(row).getByRole('button'));
    // The first reason is read as the page opens.
    expect(refused.getAttribute('aria-expanded')).toBe('true');
    expect(drafts.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getAllByTestId('forge-errors-samples')).toHaveLength(1);

    fireEvent.click(drafts);
    fireEvent.click(refused);

    expect(refused.getAttribute('aria-expanded')).toBe('false');
    expect(drafts.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('forge-errors-samples').textContent).toContain('Left a draft');
  });

  it('says in the interface language what the run did of a refused row, and leaves the target its words', async () => {
    const refusal = 'UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record';
    mockResult = Object.assign(makeMockResult(), {
      errors: [
        {
          objectApiName: 'Contact',
          stage: 'insert' as const,
          failedCount: 1,
          attemptedCount: 4,
          samples: [
            {
              recordSummary: 'LastName=Rivers',
              messages: [
                refusal,
                'Sent again 3 times, the target still could not lock a record the write needed.',
              ],
            },
          ],
        },
      ],
    });
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      render(<ForgeResults />);

      const said = screen.getByTestId('forge-errors-samples').textContent;
      expect(said).toContain(`└ ${refusal}`);
      expect(said).toContain('└ ' + fr.common.rowNote.stillLocked_other.replace('{{count}}', '3'));
      expect(said).not.toContain('Sent again');
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('says why an invitee was held back, and what to do, as the page opens', () => {
    const reason =
      'Not written: RelationId may not be left empty, and names a user the target has nobody ' +
      'for. Give the target an active user of the same username, or map that user.';
    mockResult = Object.assign(makeMockResult(), {
      errors: [
        {
          objectApiName: 'EventRelation',
          stage: 'scope' as const,
          failedCount: 2,
          attemptedCount: 0,
          samples: [{ recordSummary: 'RelationId → User (2 records)', messages: [reason] }],
        },
      ],
    });
    render(<ForgeResults />);

    const samples = screen.getByTestId('forge-errors-samples').textContent;
    expect(samples).toContain('RelationId → User (2 records)');
    expect(samples).toContain(reason);
  });

  describe('the notes of the run', () => {
    /** Rows the target refused: a failure. */
    const refused = {
      objectApiName: 'Contact',
      stage: 'insert' as const,
      failedCount: 2,
      attemptedCount: 2,
      samples: [
        {
          recordSummary: 'LastName=Doe',
          messages: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: Region is required'],
        },
      ],
    };
    /** An object the target lacks, skipped whole: it counts no row, and is lost all the same. */
    const notInTarget = {
      objectApiName: 'Visit__c',
      stage: 'scope' as const,
      failedCount: 0,
      attemptedCount: 0,
      skipped: true,
      samples: [
        {
          recordSummary: '(node-level skip)',
          messages: [
            'Object is not in the target org, or the user the run writes as cannot see it: ' +
              'none of its records can be written there',
          ],
        },
      ],
    };
    /** A read that failed in a record-scoped run: it counts no row either, and is a failure. */
    const readFailed = {
      objectApiName: 'Asset',
      stage: 'query' as const,
      failedCount: 0,
      attemptedCount: 0,
      samples: [
        {
          recordSummary: '(stage failed before insert)',
          messages: ["No such column 'Region__c' on entity 'Asset'."],
        },
      ],
    };
    /** Lookups left empty because their record is not in the clone, as 1.40.2 says them. */
    const lookupsLeftEmpty = {
      objectApiName: 'InsurancePolicy',
      stage: 'scope' as const,
      failedCount: 0,
      attemptedCount: 0,
      samples: [
        {
          recordSummary: 'OriginalPolicyId → InsurancePolicy (2 records)',
          messages: [
            'Written with the lookup empty: the InsurancePolicy record it points at is not in the clone.',
          ],
        },
        {
          recordSummary: 'SourceQuoteId (1 record)',
          messages: ['Written with the lookup empty: the record it points at is not in the clone.'],
        },
      ],
    };
    /** Person accounts' contacts the target took as contacts of their own. */
    const sentOnTheirOwn = {
      objectApiName: 'Contact',
      stage: 'scope' as const,
      failedCount: 0,
      attemptedCount: 0,
      samples: [
        {
          recordSummary: 'IsPersonAccount=true (1 record)',
          messages: [
            'Sent as contacts of their own: the target has no person accounts, and wrote no contact with it.',
          ],
        },
      ],
    };

    /** The object of each row of a panel, in order. */
    const objectsIn = (panel: HTMLElement, rowTestId: string): string[] =>
      within(panel)
        .getAllByTestId(rowTestId)
        .map((row) => row.querySelector('.font-mono')?.textContent ?? '');

    it('lists apart, as notes, the reports that count no failed record and skip no object', () => {
      mockResult = Object.assign(makeMockResult(), {
        errors: [refused, lookupsLeftEmpty, notInTarget, sentOnTheirOwn, readFailed],
      });
      render(<ForgeResults />);

      const errors = screen.getByTestId('forge-errors-panel');
      expect(objectsIn(errors, 'forge-errors-row')).toEqual(['Contact', 'Visit__c', 'Asset']);
      // Counted as the run counts them: three reports, two failed records.
      expect(errors.textContent).toContain('3 objects · 2 records');

      const notes = screen.getByTestId('forge-notes-panel');
      expect(objectsIn(notes, 'forge-notes-row')).toEqual(['InsurancePolicy', 'Contact']);
      expect(within(notes).getByRole('heading').textContent).toBe(
        i18n.t('forgeRun.notesPanel.title'),
      );
      expect(notes.getAttribute('aria-labelledby')).toBe(
        within(notes).getByRole('heading').getAttribute('id'),
      );
      expect(within(notes).getByTestId('forge-notes-hint').textContent).toBe(
        i18n.t('forgeRun.notesPanel.hint'),
      );
      // Open: each note says what it is about without a click.
      expect(notes.textContent).toContain('OriginalPolicyId → InsurancePolicy (2 records)');
      expect(notes.textContent).toContain('IsPersonAccount=true (1 record)');
      expect(errors.textContent).not.toContain('Written with the lookup empty');
    });

    it('names the parents brought along from outside the clone, which no object of its graph says', () => {
      mockResult = Object.assign(makeMockResult(), {
        orphanParentsCopied: [{ objectApiName: 'Contact', rows: 1 }],
      });
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-results-orphan-parents-copied').textContent).toContain(
        'Contact 1 record',
      );
    });

    it('says the records an earlier part of a resumed run lost, and offers to retry them', () => {
      const earlier: ForgeExecutionError = {
        objectApiName: 'OrderItem',
        stage: 'scope',
        failedCount: 0,
        attemptedCount: 0,
        refusedEarlier: { rows: 2, codes: ['FIELD_CUSTOM_VALIDATION_EXCEPTION'] },
        samples: [{ recordSummary: '(2 records of an earlier part)', messages: ['in English'] }],
      };
      mockResult = Object.assign(makeMockResult(), {
        status: 'partial',
        errors: [earlier, sentOnTheirOwn],
      });
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-results-refused-earlier').textContent).toContain(
        'OrderItem 2 records (FIELD_CUSTOM_VALIDATION_EXCEPTION)',
      );
      // Said once, in the panel's language, and not among the notes.
      expect(objectsIn(screen.getByTestId('forge-notes-panel'), 'forge-notes-row')).toEqual([
        'Contact',
      ]);
      expect(screen.queryByTestId('forge-errors-panel')).toBeNull();
      expect(screen.getByTestId('forge-retry-failed')).toBeTruthy();
    });

    it('says the records gone from the source of a run taken up, and the button that copies them once back', () => {
      const gone: ForgeExecutionError = {
        objectApiName: 'Account',
        stage: 'scope',
        failedCount: 0,
        attemptedCount: 0,
        goneFromSource: { rows: 0, ids: [], startedFrom: ['001000000000001AAA'] },
        samples: [{ recordSummary: '(gone)', messages: ['in English'] }],
      };
      mockResult = Object.assign(makeMockResult(), {
        status: 'partial',
        errors: [gone, sentOnTheirOwn],
      });
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-results-gone-from-source').textContent).toContain(
        'Account the clone starts from 001000000000001AAA',
      );
      expect(screen.getByTestId('forge-results-gone-from-source-way-out').textContent).toContain(
        `“${screen.getByTestId('forge-retry-failed').textContent}”`,
      );
      // Said once, in the panel's language, and not among the notes.
      expect(objectsIn(screen.getByTestId('forge-notes-panel'), 'forge-notes-row')).toEqual([
        'Contact',
      ]);
      expect(screen.queryByTestId('forge-errors-panel')).toBeNull();
    });

    it('says under a lookup left empty what it means and what to do, once for its note', () => {
      mockResult = Object.assign(makeMockResult(), { errors: [lookupsLeftEmpty, sentOnTheirOwn] });
      render(<ForgeResults />);

      const hints = within(screen.getByTestId('forge-notes-panel')).getAllByTestId('error-hint');
      // Both lookups say the same thing, and a contact sent on its own needs no hint.
      expect(hints).toHaveLength(1);
      expect(hints[0].textContent).toContain(i18n.t('errors.lookupOutsideClone.explanation'));
      expect(hints[0].textContent).toContain(i18n.t('errors.lookupOutsideClone.action'));
    });

    it('says what the run did of its own, in a note and under a failure, in the language of the panel', async () => {
      mockResult = Object.assign(makeMockResult(), {
        errors: [
          lookupsLeftEmpty,
          {
            objectApiName: '',
            stage: 'scope' as const,
            failedCount: 0,
            attemptedCount: 0,
            samples: [
              {
                recordSummary: '(the run stopped)',
                messages: [
                  "The run's journal could not take a line (ENOSPC): the run stopped there, and " +
                    'sent no call after it.',
                ],
              },
            ],
          },
          {
            objectApiName: 'Contact',
            stage: 'scope' as const,
            failedCount: 0,
            attemptedCount: 129,
            samples: [
              {
                recordSummary: 'Contact: 129 records sent 65 at a time',
                messages: [
                  'Contact_Trigger (before insert) hit Too many SOQL queries on a call of 129: ' +
                    'sent 65 at a time, 3 calls more.',
                ],
              },
            ],
          },
          {
            objectApiName: 'Quote',
            stage: 'scope' as const,
            failedCount: 3,
            attemptedCount: 3,
            samples: [
              {
                recordSummary: 'OpportunityId → Opportunity (3 records)',
                messages: [
                  'Not written: OpportunityId may not be left empty, and the Opportunity it points ' +
                    'at failed in this run.',
                ],
              },
            ],
          },
        ],
      });
      i18n.addResourceBundle('fr', 'translation', fr, true, true);
      await i18n.changeLanguage('fr');
      try {
        render(<ForgeResults />);

        const notes = await screen.findByTestId('forge-notes-panel');
        await vi.waitFor(() =>
          expect(notes.textContent).toContain(
            "Écrit avec le champ de référence vide : l'enregistrement qu'il désigne n'est pas dans le clone.",
          ),
        );
        expect(notes.textContent).not.toContain('Written with the lookup empty');
        const errors = screen.getByTestId('forge-errors-panel');
        expect(errors.textContent).toContain(
          "Pas écrit : OpportunityId ne peut pas rester vide, et l'enregistrement Opportunity " +
            "qu'il nomme a échoué dans cette exécution.",
        );
        expect(errors.textContent).not.toContain('Not written');
        // And what each is about, which the run wrote in English too.
        expect(errors.textContent).toContain('OpportunityId → Opportunity (3 enregistrements)');
        expect(notes.textContent).toContain('SourceQuoteId (1 enregistrement)');
        expect(notes.textContent).toContain(
          'Contact : 129 enregistrements envoyés par 65 à la fois',
        );
        expect(notes.textContent).toContain(
          'Contact_Trigger (before insert) a dépassé Too many SOQL queries sur un appel de 129 : ' +
            'les enregistrements ont été envoyés par 65 à la fois, 3 appels de plus.',
        );
        expect(notes.textContent).not.toMatch(/\brecords?\b/);
        expect(notes.textContent).toContain(
          `(l'exécution s'est arrêtée)└ ${i18n.t('common.runFileStop.call')}`,
        );
        expect(notes.textContent).not.toContain('could not take a line');
      } finally {
        await i18n.changeLanguage('en');
      }
    });

    it("counts an object with two reports once in the red panel's header", () => {
      // Its rows refused at insert, and the statuses it was not given back.
      const statusesNotGivenBack = { ...refused, failedCount: 1, leftDraft: true };
      mockResult = Object.assign(makeMockResult(), { errors: [refused, statusesNotGivenBack] });
      render(<ForgeResults />);

      const errors = screen.getByTestId('forge-errors-panel');
      const rows = within(errors).getAllByTestId('forge-errors-row');
      expect(rows).toHaveLength(2);
      // Those left drafts are in the target: said apart, and not one of the failed.
      expect(errors.textContent).toContain('1 object · 2 records · 1 record left a draft');
      // The second is of records the target holds: not one of its inserts failed.
      expect(rows[0].textContent).toContain(i18n.t('forgeRun.stage.insert'));
      expect(rows[1].textContent).toContain(i18n.t('forgeRun.stage.leftDraft'));
      expect(rows[1].textContent).not.toContain(i18n.t('forgeRun.stage.insert'));
    });

    it('says apart the records left drafts and those that may have their status', () => {
      const drafts = { ...refused, objectApiName: 'Order', failedCount: 3, leftDraft: true };
      const panel = (perhapsDraft?: number) => {
        mockResult = Object.assign(makeMockResult(), {
          errors: [{ ...drafts, ...(perhapsDraft !== undefined ? { perhapsDraft } : {}) }],
        });
        const { unmount } = render(<ForgeResults />);
        const said = screen.getByTestId('forge-errors-panel').textContent;
        unmount();
        return said;
      };
      const still = (count: number) => i18n.t('forgeRun.errorsPanel.leftDrafts', { count });
      const perhaps = (count: number) => i18n.t('forgeRun.errorsPanel.mayBeDrafts', { count });

      expect(panel()).toContain(still(3));
      expect(panel()).not.toContain('did not say');
      expect(panel(1)).toContain(`${still(2)} · ${perhaps(1)}`);
      expect(panel(1)).toContain(i18n.t('forgeRun.stage.leftDraft'));
      // None known to be a draft: neither the total nor the row says one was left so.
      expect(panel(3)).toContain(perhaps(3));
      expect(panel(3)).not.toContain('left as drafts');
      expect(panel(3)).toContain(i18n.t('forgeRun.stage.mayBeDraft'));
      expect(panel(3)).not.toContain(i18n.t('forgeRun.stage.leftDraft'));
    });

    it('lists reference data the target holds no match for among the notes, never with the failed records', () => {
      // Never meant to be written: the run counts its rows neither written
      // nor failed, and the panel added them to its failed records.
      const unmatched = {
        objectApiName: 'BusinessHours',
        stage: 'scope' as const,
        failedCount: 2,
        attemptedCount: 3,
        referenceData: true,
        samples: [
          {
            recordSummary: 'Id=01m000000000001AAA matchValue=Weekdays',
            messages: ['Reference-data row not found on target org'],
          },
        ],
      };
      mockResult = Object.assign(makeMockResult(), { errors: [refused, unmatched] });
      render(<ForgeResults />);

      const errors = screen.getByTestId('forge-errors-panel');
      expect(objectsIn(errors, 'forge-errors-row')).toEqual(['Contact']);
      expect(errors.textContent).toContain('1 object · 2 records');
      expect(objectsIn(screen.getByTestId('forge-notes-panel'), 'forge-notes-row')).toEqual([
        'BusinessHours',
      ]);
    });

    it('shows no red panel for a run whose reports are all notes', () => {
      // A clone that lost no record read as one with execution errors.
      mockResult = Object.assign(makeMockResult(), { errors: [lookupsLeftEmpty] });
      render(<ForgeResults />);

      expect(screen.queryByTestId('forge-errors-panel')).toBeNull();
      expect(screen.getByTestId('forge-notes-panel')).toBeTruthy();
    });

    it('shows no notes for a run whose reports all count a failure or skip an object', () => {
      mockResult = Object.assign(makeMockResult(), { errors: [refused, notInTarget] });
      render(<ForgeResults />);

      expect(screen.queryByTestId('forge-notes-panel')).toBeNull();
      expect(screen.getAllByTestId('forge-errors-row')).toHaveLength(2);
    });

    it('says why an object the target lacks was skipped, among the failures', () => {
      mockResult = Object.assign(makeMockResult(), { errors: [notInTarget] });
      render(<ForgeResults />);

      const hint = screen.getByTestId('error-hint');
      expect(hint.textContent).toContain(i18n.t('errors.notInTarget.explanation'));
      expect(hint.textContent).toContain(i18n.t('errors.notInTarget.action'));
    });

    it("links a refused row's hint to its code's row in the guide", () => {
      mockResult = Object.assign(makeMockResult(), { errors: [refused] });
      render(<ForgeResults />);

      const hint = screen.getByTestId('error-hint');
      const link = within(hint).getByRole('link', {
        name: 'FIELD_CUSTOM_VALIDATION_EXCEPTION in the Forge guide',
      });
      expect(link.getAttribute('href')).toBe(
        `${FORGE_GUIDE_URL}#error-field-custom-validation-exception`,
      );
      expect(link.getAttribute('target')).toBe('_blank');
    });

    it('links no hint whose code the guide has no row for', () => {
      mockResult = Object.assign(makeMockResult(), { errors: [notInTarget, lookupsLeftEmpty] });
      render(<ForgeResults />);

      expect(screen.getAllByTestId('error-hint')).toHaveLength(2);
      expect(screen.queryByTestId('error-hint-link')).toBeNull();
    });

    it('offers no retry for a run whose only reports are notes', () => {
      mockResult = Object.assign(makeMockResult(), { errors: [lookupsLeftEmpty, sentOnTheirOwn] });
      render(<ForgeResults />);

      expect(screen.queryByTestId('forge-retry-failed')).toBeNull();
    });
  });

  describe('Take a checkpoint now', () => {
    const TARGET = developerOrg({ id: 'org-target', alias: 'QA-SANDBOX', orgType: 'Sandbox' });

    beforeEach(() => {
      useOrgStore.setState({ orgs: [TARGET, productionOrg()], selectedOrgId: 'org-source' });
      useAppStore.setState({ currentRoute: 'forge', navigationIntent: null });
      useRunDeletionStore.setState({ byRun: {} });
    });

    it('offers, under the run’s next steps, a checkpoint of the target the clone filled', () => {
      render(<ForgeResults />);
      const offer = screen.getByTestId('forge-results-checkpoint-now');
      expect(screen.getByTestId('forge-next-steps').contains(offer)).toBe(true);
      expect(offer.textContent).toContain('keep QA-SANDBOX as it is now');
      fireEvent.click(within(offer).getByRole('button', { name: 'Take a checkpoint now' }));
      expect(useAppStore.getState().navigationIntent).toEqual({
        route: 'checkpoint',
        takeCheckpoint: true,
        targetOrgId: 'org-target',
      });
      expect(useOrgStore.getState().selectedOrgId).toBe('org-target');
    });

    /** A run that created records the history can name: Verify and Remove are offered. */
    const created = () =>
      Object.assign(makeMockResult(), {
        forgeId: 'forge-run-1',
        createdCount: 1,
        idRemapTable: { '001000000000001SRC': '001000000000001AAA' },
        idRemapCreated: [{ objectApiName: 'Account', sourceIds: ['001000000000001SRC'] }],
      }) as typeof mockResult;

    /** Whether `a` comes before `b` in the page. */
    const before = (a: HTMLElement, b: HTMLElement): boolean =>
      (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

    it('says of a run deleted from its results that its records are gone, and offers nothing of them', () => {
      // "3 deleted, none left" stood under a copy to open, above a
      // verification to ask and a checkpoint to take of what was gone.
      mockResult = created();
      mockConfig = { ...RUN_CONFIG, inputMode: 'record', recordId: '001000000000001SRC' };
      render(<ForgeResults />);
      expect(screen.getByTestId('forge-results-open-root-btn')).toBeDefined();
      expect(screen.queryByTestId('forge-results-deleted')).toBeNull();

      act(() =>
        useRunDeletionStore
          .getState()
          .note('forge-run-1', { at: '2026-12-30T10:00:00.000Z', whole: true }),
      );

      expect(screen.getByTestId('forge-results-deleted').textContent).toContain(
        'The records this run created were deleted on',
      );
      for (const id of [
        'forge-results-open-root-btn',
        'forge-id-mapping-open',
        'forge-results-verify',
        'forge-results-checkpoint-now',
      ]) {
        expect(screen.queryByTestId(id)).toBeNull();
      }
      // The removal itself stays, with what it says it did.
      expect(screen.getByTestId('forge-results-removal')).toBeDefined();
      act(() => useRunDeletionStore.setState({ byRun: {} }));
    });

    it('puts the next steps first, under their heading: Verify, Take a checkpoint now, then Remove', () => {
      // They came under ten buttons, five of them exports, with Forge again
      // the one primary among them.
      mockResult = created();
      render(<ForgeResults />);
      const steps = screen.getByTestId('forge-next-steps');
      expect(within(steps).getByRole('heading', { name: 'Next steps' })).toBeDefined();
      expect(steps.getAttribute('aria-labelledby')).toBe(
        within(steps).getByRole('heading').getAttribute('id'),
      );
      const verify = screen.getByTestId('forge-results-verify');
      const checkpoint = screen.getByTestId('forge-results-checkpoint-now');
      const removal = screen.getByTestId('forge-results-removal');
      for (const part of [verify, checkpoint, removal]) expect(steps.contains(part)).toBe(true);
      expect(before(verify, checkpoint)).toBe(true);
      expect(before(checkpoint, removal)).toBe(true);
      // Then the exports and a new run, after them.
      expect(before(steps, screen.getByTestId('forge-results-export'))).toBe(true);
      expect(before(steps, screen.getByTestId('forge-again'))).toBe(true);
    });

    it('folds the exports under Export…, out of sight until it is opened', () => {
      mockResult = created();
      render(<ForgeResults />);
      const opener = screen.getByTestId('forge-results-export');
      expect(opener.textContent).toBe('Export…');
      expect(opener.getAttribute('aria-expanded')).toBe('false');
      const list = screen.getByTestId('forge-results-export-list');
      expect(opener.getAttribute('aria-controls')).toBe(list.id);
      expect(list.hidden).toBe(true);
      for (const testId of [
        'forge-copy-report',
        'forge-export-json',
        'forge-save-id-map',
        'forge-save-results-csv',
        'forge-save-result-json',
      ]) {
        expect(list.contains(screen.getByTestId(testId)), testId).toBe(true);
      }
      fireEvent.click(opener);
      expect(opener.getAttribute('aria-expanded')).toBe('true');
      expect(list.hidden).toBe(false);
    });

    it('draws Forge again as a secondary action beside Export…, no longer the one primary', () => {
      mockResult = created();
      render(<ForgeResults />);
      const again = screen.getByTestId('forge-again');
      expect(again.className).toContain('secondaryBackground');
      expect(screen.getByTestId('forge-results-actions').contains(again)).toBe(true);
    });

    it('draws no next steps for a simulation, which wrote nothing', () => {
      mockResult = { ...created(), dryRun: true, wouldInsertCount: 7 } as typeof mockResult;
      render(<ForgeResults />);
      expect(screen.queryByTestId('forge-next-steps')).toBeNull();
      expect(screen.getByTestId('forge-results-export')).toBeDefined();
    });

    it('offers one after a run that only wrote over records an upsert matched', () => {
      mockResult = { ...makeMockResult(), createdCount: 0, updatedCount: 3 } as typeof mockResult;
      render(<ForgeResults />);
      expect(screen.getByTestId('forge-results-checkpoint-now')).toBeDefined();
    });

    it('offers none after a run that wrote nothing', () => {
      mockResult = { ...makeMockResult(), createdCount: 0 } as typeof mockResult;
      render(<ForgeResults />);
      expect(screen.queryByTestId('forge-results-checkpoint-now')).toBeNull();
    });

    it('offers none after a simulation, which wrote nothing', () => {
      mockResult = {
        ...makeMockResult(),
        dryRun: true,
        wouldInsertCount: 7,
      } as typeof mockResult;
      render(<ForgeResults />);
      expect(screen.queryByTestId('forge-results-checkpoint-now')).toBeNull();
    });

    it('offers none for a production target, which a checkpoint refuses', () => {
      mockConfig = { ...RUN_CONFIG, targetOrgId: 'org-prod' };
      render(<ForgeResults />);
      expect(screen.queryByTestId('forge-results-checkpoint-now')).toBeNull();
    });
  });

  describe('opens on one sentence, the refusals and the next action', () => {
    beforeEach(() => {
      useOrgStore.setState({
        orgs: [{ id: 'org-target', alias: 'QA-SANDBOX' } as SalesforceOrg],
      });
    });

    /** A run that read one account and three contacts and wrote them all. */
    const COPIED = () =>
      Object.assign(makeMockResult(), {
        forgeId: 'forge-copied',
        status: 'success' as const,
        createdCount: 4,
        readByObject: [
          { objectApiName: 'Account', read: 1 },
          { objectApiName: 'Contact', read: 3 },
        ],
        idRemapTable: { '001000000000001SRC': '001000000000001AAA' },
        idRemapCreated: [{ objectApiName: 'Account', sourceIds: ['001000000000001SRC'] }],
      }) as typeof mockResult;

    /** The same run, the target having refused two of its contacts. */
    const PARTIAL = () =>
      Object.assign(COPIED(), {
        status: 'partial' as const,
        createdCount: 2,
        errors: [
          {
            objectApiName: 'Contact',
            stage: 'insert',
            failedCount: 2,
            attemptedCount: 3,
            samples: [
              {
                recordSummary: 'Contact 003000000000002SRC',
                messages: ['REQUIRED_FIELD_MISSING: Required fields are missing: [LastName]'],
              },
            ],
          },
        ],
      }) as typeof mockResult;

    /** Whether `a` comes before `b` in the page. */
    const before = (a: HTMLElement, b: HTMLElement): boolean =>
      (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

    /**
     * Whether the sentence or a figure of the run is drawn in the success
     * colour. An object's own badge in the table says that object's status.
     */
    const successDrawn = (): boolean =>
      screen
        .getByTestId('forge-results')
        .querySelector(
          '[data-testid="forge-results-outcome-header"] .text-status-success, [data-testid="kpi-card"] .text-status-success',
        ) !== null;

    it('says first, in one heading, what a run that did all it set out to copied and where', () => {
      mockResult = COPIED();
      render(<ForgeResults />);

      const sentence = screen.getByTestId('forge-results-outcome-sentence');
      expect(sentence.tagName).toBe('H2');
      expect(sentence.textContent).toBe('Copied 4 records into QA-SANDBOX.');
      expect(screen.getByTestId('forge-results-outcome').getAttribute('data-outcome')).toBe('done');
      expect(before(sentence, screen.getAllByTestId('kpi-card')[0])).toBe(true);
    });

    it('never says that nothing was written when the target never answered a call of the run', () => {
      mockResult = Object.assign(PARTIAL(), {
        status: 'failure' as const,
        createdCount: 0,
        mayHaveBeenWritten: [{ objectApiName: 'Contact', sourceIds: ['003000000000002SRC'] }],
      });
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-results-outcome-sentence').textContent).toContain(
        'A call to QA-SANDBOX was never answered: what it wrote there is not known.',
      );
    });

    it('says how many records failed, then the refusals with Retry beside them, then the next steps and the table', () => {
      mockResult = PARTIAL();
      render(<ForgeResults />);

      const sentence = screen.getByTestId('forge-results-outcome-sentence');
      expect(sentence.textContent).toBe('Copied 2 of 4 records into QA-SANDBOX. 2 records failed.');
      const refusals = screen.getByTestId('forge-results-refusals');
      const panel = screen.getByTestId('forge-errors-panel');
      const retry = screen.getByTestId('forge-retry-failed');
      expect(refusals.contains(panel)).toBe(true);
      expect(refusals.contains(retry)).toBe(true);
      expect(before(sentence, panel)).toBe(true);
      expect(before(panel, retry)).toBe(true);
      expect(before(retry, screen.getByTestId('forge-next-steps'))).toBe(true);
      expect(
        before(screen.getByTestId('forge-next-steps'), screen.getByTestId('forge-results-table')),
      ).toBe(true);
      expect(screen.getByTestId('forge-next-steps').contains(retry)).toBe(false);
    });

    it('draws no success colour for a partial run, its rate however high', () => {
      // 20 of 21 written read "95%" under a green trophy, with no word that
      // the run was partial.
      mockResult = PARTIAL();
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-results-outcome-header').getAttribute('data-tone')).toBe(
        'short',
      );
      expect(successDrawn()).toBe(false);
    });

    it('draws the success colour for a run that did all it set out to', () => {
      mockResult = COPIED();
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-results-outcome-header').getAttribute('data-tone')).toBe(
        'done',
      );
      expect(
        screen.getByTestId('forge-results-outcome-header').querySelector('.text-status-success'),
      ).not.toBeNull();
    });

    /** Each thing a run can leave out that its status of success does not count, and the line that says it. */
    const SHORT_OF: ReadonlyArray<[string, Record<string, unknown>, string, string]> = [
      [
        'an object it could not read',
        { failedReads: ['Opportunity'] },
        'forge-results-read-failed',
        'Could not be read, so not cloned: Opportunity.',
      ],
      [
        'a read stopped at a bound',
        { truncatedObjects: ['Task'] },
        'forge-results-truncated',
        'Read only in part: Task.',
      ],
      [
        'a read stopped at Records per object',
        { cappedObjects: { perObject: 200, objects: ['Case'] } },
        'forge-results-capped',
        'Stopped at 200 per object: Case.',
      ],
      [
        'a field the target took none of',
        {
          fieldsNotWritten: [
            { objectApiName: 'Account', field: 'Rating__c', reason: 'absent', rows: 4 },
          ],
        },
        'forge-results-short-fieldsNotWritten',
        '1 field went in empty: the target took none of its values. Listed below.',
      ],
      [
        'records written without a field the target refused',
        {
          writtenWithoutFields: [
            {
              objectApiName: 'Contact',
              rows: 3,
              fields: [{ field: 'Level__c', reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', rows: 3 }],
            },
          ],
        },
        'forge-results-short-writtenWithout',
        '3 records went in without a field the target refused. Listed below.',
      ],
      [
        'encrypted fields left out',
        { encryptedFieldsLeftOut: [{ objectApiName: 'Contact', fields: ['SSN__c', 'Tax__c'] }] },
        'forge-results-short-encrypted',
        '2 encrypted fields were left out of the records written. Listed below.',
      ],
      [
        'a field holding a file left empty',
        { fileContentFieldsLeftOut: [{ objectApiName: 'Document', fields: ['Body'] }] },
        'forge-results-short-fileContent',
        "1 field holding a file's content was left empty. Listed below.",
      ],
      [
        'picklist values left out',
        {
          picklistValuesChanged: [
            {
              objectApiName: 'Account',
              field: 'Industry',
              reason: 'not-in-target',
              values: ['Retail'],
              rows: 2,
            },
            // Of the same two accounts, a second value: two values each, not four records.
            {
              objectApiName: 'Account',
              field: 'Rating',
              reason: 'not-in-target',
              values: ['Tepid'],
              rows: 2,
            },
            {
              objectApiName: 'Account',
              field: 'Type',
              reason: 'record-type',
              values: ['Partner'],
              rows: 3,
              replacedBy: 'Customer',
              replacement: 'default',
            },
          ],
        },
        'forge-results-short-picklistLeftOut',
        '4 picklist values were left out of the records written: the target does not list them for those records. Listed under “What the run did, in detail”.',
      ],
      [
        'lookups at a user left empty',
        {
          owners: {
            choice: 'same',
            kept: 4,
            byUsername: 0,
            toRunningUser: 0,
            reasons: { notInTarget: 0, inactive: 0, queueMissing: 0 },
            userLookups: { kept: 1, leftEmpty: 4 },
          },
        },
        'forge-results-short-userLookupsLeftEmpty',
        '4 lookups at a user went in empty: the target holds no matching user. Listed under “What the run did, in detail”.',
      ],
      [
        'phone numbers left empty once the fictional ones ran out',
        {
          contactPoints: {
            neutralized: true,
            fields: [{ objectApiName: 'Contact', field: 'Phone', kind: 'phone', values: 3 }],
            values: 3,
            numbersExhausted: 2,
          },
        },
        'forge-results-short-numbersExhausted',
        '2 phone numbers went in empty: the 10,000 fictional numbers were all used. Listed under “What the run did, in detail”.',
      ],
      [
        'names its texts were not read for',
        {
          namesInTexts: {
            people: 200_000,
            companies: 4,
            past: { most: 200_000, people: true },
            unread: [{ objectApiName: 'Lead', code: 'INVALID_FIELD' }],
          },
        },
        'forge-results-short-namesNotLookedFor',
        'Texts may still name people or companies of the run: some of their names were not looked for. Listed under “What the run did, in detail”.',
      ],
    ];

    for (const [what, short, testId, line] of SHORT_OF) {
      it(`says under the sentence, out of the fold, a success short of ${what}, and draws no success colour`, () => {
        mockResult = Object.assign(COPIED(), short) as typeof mockResult;
        render(<ForgeResults />);

        const said = screen.getByTestId(testId);
        expect(said.textContent).toContain(line);
        expect(screen.getByTestId('forge-results-outcome-header').contains(said)).toBe(true);
        expect(screen.getByTestId('forge-results-outcome-header').getAttribute('data-tone')).toBe(
          'short',
        );
        expect(successDrawn()).toBe(false);
      });
    }

    it('says under the sentence, out of the fold, the records written in another currency, which are no shortfall', () => {
      // Their amounts changed, converted or kept as read: said on top, though
      // the records went in whole.
      mockResult = Object.assign(COPIED(), {
        currenciesReplaced: [
          {
            objectApiName: 'Opportunity',
            from: 'GBP',
            to: 'EUR',
            chosenBy: 'corporate',
            rows: 3,
            fields: ['Amount'],
          },
        ],
      }) as typeof mockResult;
      render(<ForgeResults />);

      const said = screen.getByTestId('forge-results-short-currencies');
      expect(said.textContent).toBe(
        '3 records were written in another currency than they were read in. Listed under “What the run did, in detail”.',
      );
      expect(screen.getByTestId('forge-results-outcome-header').contains(said)).toBe(true);
      expect(screen.getByTestId('forge-results-outcome-header').getAttribute('data-tone')).toBe(
        'done',
      );
    });

    it('says under the sentence the lookups at a user its choice of owners left empty, and how to keep them', () => {
      mockResult = Object.assign(COPIED(), {
        owners: {
          choice: 'me',
          kept: 0,
          byUsername: 0,
          toRunningUser: 4,
          reasons: { notInTarget: 0, inactive: 0, queueMissing: 0 },
          userLookups: { kept: 0, leftEmpty: 4 },
        },
      }) as typeof mockResult;
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-results-short-userLookupsGivenUp').textContent).toBe(
        '4 lookups at a user other than the owner are left empty: the run gives its records to ' +
          'the user it writes as. To keep those users, choose Keep the same user or queue the ' +
          'target org holds on Review → Controls.',
      );
      // What the run was set to do: no shortfall.
      expect(screen.queryByTestId('forge-results-short-userLookupsLeftEmpty')).toBeNull();
      expect(screen.getByTestId('forge-results-outcome-header').getAttribute('data-tone')).toBe(
        'done',
      );
    });

    it('counts once the records written without an email or a phone the target refused in every form', () => {
      // The writer counts such a row among those written without a field and
      // among the contact points' refused forms: one line says it.
      mockResult = Object.assign(COPIED(), {
        writtenWithoutFields: [
          {
            objectApiName: 'Contact',
            rows: 3,
            fields: [{ field: 'Email', reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', rows: 3 }],
          },
        ],
        contactPoints: {
          neutralized: true,
          fields: [{ objectApiName: 'Contact', field: 'Email', kind: 'email', values: 3 }],
          values: 3,
          refusedForms: [
            {
              objectApiName: 'Contact',
              field: 'Email',
              kind: 'email',
              otherForm: 0,
              withoutField: 3,
            },
          ],
        },
      }) as typeof mockResult;
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-results-short').textContent).toBe(
        '3 records went in without a field the target refused. Listed below.',
      );
    });

    it('says a run that wrote nothing wrote nothing, drawn as an error when it failed', () => {
      mockResult = Object.assign(PARTIAL(), { status: 'failure' as const, createdCount: 0 });
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-results-outcome-sentence').textContent).toBe(
        'Nothing was written to QA-SANDBOX. 2 records failed.',
      );
      expect(screen.getByTestId('forge-results-outcome-header').getAttribute('data-tone')).toBe(
        'failed',
      );
    });

    it('says out loud what its title says of a clone whole, the records the platform wrote and those it linked in no total', () => {
      // Heard "Written: 5 of 7", a clone whole read as two records short.
      mockResult = Object.assign(COPIED(), {
        createdCount: 2,
        linkedExistingCount: 2,
      }) as typeof mockResult;
      render(<ForgeResults />);

      const title = screen.getByTestId('forge-results-outcome-sentence').textContent;
      expect(title).toBe('Copied 2 records into QA-SANDBOX.');
      expect(screen.getByTestId('forge-results-status').textContent).toBe(title);
    });

    it('draws as an error a partial run that wrote nothing, its account linked and its contacts refused', () => {
      // Partial for the record it linked: drawn quietly, it read as a run that
      // had nothing to do.
      mockResult = Object.assign(PARTIAL(), {
        createdCount: 0,
        linkedExistingCount: 1,
      }) as typeof mockResult;
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-results-outcome-sentence').textContent).toBe(
        'Nothing was written to QA-SANDBOX. 1 record was already there and was linked. 2 records failed.',
      );
      expect(screen.getByTestId('forge-results-outcome-header').getAttribute('data-tone')).toBe(
        'failed',
      );
    });

    it('says of a part that copied the files left and gave a status back that it did, as done', () => {
      // "Nothing was written" under a file copied and an order activated.
      mockResult = Object.assign(COPIED(), {
        createdCount: 0,
        retryOf: 'forge-1',
        resumed: true,
        readByObject: [],
        wroteToEarlierParts: ['801000000000001AAA'],
        files: {
          maxFileBytes: 1_000,
          objects: [
            { objectApiName: 'ContentDocument', planned: 1, plannedBytes: 4, copied: 1, failed: 0 },
          ],
          links: 0,
          leftOut: [],
        },
        idRemapTable: { '069000000000001SRC': '069000000000001AAA' },
        idRemapCreated: [{ objectApiName: 'ContentDocument', sourceIds: ['069000000000001SRC'] }],
      }) as typeof mockResult;
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-results-outcome-sentence').textContent).toBe(
        'No new record was written to QA-SANDBOX. 1 file was copied there. ' +
          '1 record written before was given what it lacked.',
      );
      expect(screen.getByTestId('forge-results-outcome-header').getAttribute('data-tone')).toBe(
        'done',
      );
      // And the file it copied can be taken back.
      expect(screen.getByTestId('forge-next-steps')).toBeDefined();
    });

    it('draws quietly a run that wrote nothing as it had nothing to write, and one a cancel stopped before its first write', () => {
      mockResult = Object.assign(COPIED(), { createdCount: 0 }) as typeof mockResult;
      const { unmount } = render(<ForgeResults />);
      expect(screen.getByTestId('forge-results-outcome-header').getAttribute('data-tone')).toBe(
        'quiet',
      );
      unmount();

      mockResult = Object.assign(COPIED(), {
        status: 'partial' as const,
        cancelled: true,
        createdCount: 0,
      }) as typeof mockResult;
      render(<ForgeResults />);
      expect(screen.getByTestId('forge-results-outcome-header').getAttribute('data-tone')).toBe(
        'quiet',
      );
    });

    it('says a simulation wrote nothing and what a real run would copy, with the way back to Review under it', () => {
      mockResult = Object.assign(COPIED(), {
        dryRun: true,
        createdCount: 0,
        wouldInsertCount: 4,
      }) as typeof mockResult;
      render(<ForgeResults />);

      const sentence = screen.getByTestId('forge-results-outcome-sentence');
      expect(sentence.textContent).toBe(
        'Simulation: nothing was written. A real run would copy 4 records into QA-SANDBOX.',
      );
      expect(
        screen
          .getByTestId('forge-results-outcome-primary')
          .contains(screen.getByTestId('forge-results-simulation-review')),
      ).toBe(true);
    });

    it('says a run a cancel stopped stopped, after how many of the records it had read, and what it never reached', () => {
      // Cut on its first object, it read "Stopped after copying 3 records" over a rate of what it had read alone.
      const graph = makeMockGraph();
      mockGraph = {
        ...graph,
        nodes: graph.nodes.map((node, at) => ({
          ...node,
          status: at === 0 ? ('stopped' as const) : ('idle' as const),
        })),
      };
      mockResult = Object.assign(COPIED(), {
        status: 'partial' as const,
        cancelled: true,
        createdCount: 3,
        readByObject: [{ objectApiName: 'Account', read: 10 }],
      }) as typeof mockResult;
      render(<ForgeResults />);

      expect(screen.getByTestId('forge-results-outcome-sentence').textContent).toBe(
        'Stopped after copying 3 records into QA-SANDBOX, of the 10 it had read.',
      );
      // Not an object left out of the run, which it was never to reach.
      const others = graph.nodes
        .slice(1)
        .filter((node) => node.included)
        .map((node) => node.objectApiName);
      expect(others.length).toBeLessThan(graph.nodes.length - 1);
      expect(screen.getByTestId('forge-results-not-reached').textContent).toBe(
        `Not reached before the run stopped: ${others.join(', ')}.`,
      );
      expect(screen.getByTestId('forge-results-status').textContent).toContain('Not reached');
    });

    it('opens the copy of the record the run cloned with the one primary button, under the sentence', () => {
      mockResult = COPIED();
      mockConfig = { ...RUN_CONFIG, inputMode: 'record', recordId: '001000000000001SRC' };
      render(<ForgeResults />);

      const open = screen.getByTestId('forge-results-open-root-btn');
      expect(screen.getByTestId('forge-results-outcome-primary').contains(open)).toBe(true);
      // The one primary of the page: the others are secondary.
      const primary = (button: HTMLElement): boolean =>
        button.className.includes('--vscode-button-background,');
      expect(primary(open)).toBe(true);
      expect(screen.getAllByRole('button').filter(primary)).toEqual([open]);
    });

    it('asks once whether a run that did all it set out to did what was expected, and nothing under one short of something', async () => {
      mockResult = PARTIAL();
      const { unmount } = render(<ForgeResults />);
      await act(async () => {
        await import('../../components/ui/RunReport');
      });
      expect(sent('report:review:claim')).toHaveLength(0);
      unmount();

      mockResult = COPIED();
      render(<ForgeResults />);
      await vi.waitFor(() => expect(sent('report:review:claim')).toHaveLength(1));
    });

    it('folds the figures, the Id map and the logs into the detail, closed, and leaves the per-object table out of it', () => {
      mockResult = COPIED();
      render(<ForgeResults />);

      const detail = screen.getByTestId('forge-results-outcome-detail') as HTMLDetailsElement;
      expect(detail.open).toBe(false);
      for (const testId of ['forge-id-mapping', 'forge-results-toggle-logs']) {
        expect(detail.contains(screen.getByTestId(testId)), testId).toBe(true);
      }
      for (const label of ['Ids mapped', 'Success Rate', 'Estimated API Calls']) {
        expect(detail.contains(kpiCard(label)), label).toBe(true);
      }
      expect(detail.contains(kpiCard('Inserted'))).toBe(false);
      expect(detail.contains(screen.getByTestId('forge-results-table'))).toBe(false);
    });
  });
});

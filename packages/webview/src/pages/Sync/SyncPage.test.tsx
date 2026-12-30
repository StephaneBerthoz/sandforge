import React from 'react';
import { beforeAll, describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, fireEvent, act } from '@testing-library/react';
import '../../i18n';
import { keyboardOn, pressFromTheKeyboard } from '../../test/keyboardFocus';
import { useOrgStore } from '../../stores/useOrgStore';
import { useAppStore } from '../../stores/useAppStore';
import { useConflictStore } from '../../stores/useConflictStore';
import { useSyncHistoryStore } from '../../stores/useSyncHistoryStore';
import { useNotificationStore } from '../../stores/useNotificationStore';
import { useGrappeStore } from '../../stores/useGrappeStore';
import { useAnonymizationModeStore } from '../../stores/useAnonymizationModeStore';
import { SyncPage } from './SyncPage';
import { OrgSafetyTier } from '@sandforge/shared';
import type { SalesforceOrg, SyncHistoryEntry, UIConflict } from '@sandforge/shared';
import { loadHintWords } from '../../hooks/useHintWords';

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

/** One history row, so the panel renders its export buttons. */
const historyEntry: SyncHistoryEntry = {
  id: 'h-1',
  configSnapshot: {
    id: 'cfg-1',
    name: 'Test Config',
    description: 'Test sync config',
    sourceOrgId: 'org-1',
    targetOrgId: 'org-2',
    direction: 'source_to_target',
    mode: 'full',
    conflictStrategy: 'source_wins',
    objects: [],
    enableRollback: false,
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-01T00:00:00Z',
  },
  result: {
    configId: 'cfg-1',
    operationId: 'op-1',
    status: 'success',
    objectResults: [],
    totalProcessed: 1,
    totalSuccess: 1,
    totalFailed: 0,
    totalSkipped: 0,
    duration: 1000,
    timestamp: '2024-01-01T00:05:00Z',
  },
  startTime: '2024-01-01T00:00:00Z',
  endTime: '2024-01-01T00:05:00Z',
  triggeredBy: 'manual',
};

/** Deliver a message from the extension host to the page's window. */
function fromHost(data: Record<string, unknown>): void {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data: { timestamp: Date.now(), ...data } }));
  });
}

/* ------------------------------------------------------------------ */
/* Mock bridge hooks                                                   */
/* ------------------------------------------------------------------ */
const mockObjectsRefetch = vi.fn();
const mockFieldsMutate = vi.fn();
const mockFieldsReset = vi.fn();
const mockExecuteMutate = vi.fn();
const mockExecuteReset = vi.fn();
const mockSaveConfigMutate = vi.fn();

/** Mutable query state for sync:describe-global. */
let mockObjectsQueryState = {
  data: null as Record<string, unknown> | null,
  loading: false,
  error: null as string | null,
  refetch: mockObjectsRefetch,
};

/** Mutable mutation state for sync:describe-fields. */
let mockFieldsMutationState = {
  mutate: mockFieldsMutate,
  data: null as Record<string, unknown> | null,
  loading: false,
  error: null as string | null,
  reset: mockFieldsReset,
};

/** Mutable mutation state for sync:execute. */
let mockExecuteMutationState = {
  mutate: mockExecuteMutate,
  data: null as Record<string, unknown> | null,
  loading: false,
  error: null as string | null,
  errorCode: null as string | null,
  reset: mockExecuteReset,
  requestId: null as string | null,
};

const mockSimulateMutate = vi.fn();
const mockLoadConfigMutate = vi.fn();

/** Mutable mutation state for sync:config:load. */
let mockLoadConfigMutationState = {
  mutate: mockLoadConfigMutate,
  data: null as Record<string, unknown> | null,
  loading: false,
  error: null as string | null,
  reset: vi.fn(),
};

/** Mutable mutation state for sync:simulate. */
let mockSimulateMutationState = {
  mutate: mockSimulateMutate,
  data: null as Record<string, unknown> | null,
  loading: false,
  error: null as string | null,
  reset: vi.fn(),
  requestId: null as string | null,
};

/** Mutable mutation state for sync:config:save. */
let mockSaveConfigMutationState = {
  mutate: mockSaveConfigMutate,
  data: null as Record<string, unknown> | null,
  loading: false,
  error: null as string | null,
  reset: vi.fn(),
};

/** The saved configurations `sync:config:list` answers with. */
const savedConfigList = vi.hoisted(() => ({
  value: [] as Array<{ id: string; name: string; description: string; updatedAt: string }>,
}));

/** What `sync:write-order` answers: the order a run writes the objects in. */
const writeOrderAnswer = vi.hoisted(() => ({ value: null as Record<string, unknown> | null }));
/** What `sync:config:load` answers the execute step of a configuration opened here. */
const openedConfigAnswer = vi.hoisted(() => ({
  value: null as Record<string, unknown> | null,
  asked: [] as unknown[],
}));
/** What the page last asked `sync:describe-global` with. */
const objectsAsked = vi.hoisted(() => ({ value: undefined as unknown }));
/** What `org:assign-right` answers the box beside Run, and what it was asked with. */
const assignRightAnswer = vi.hoisted(() => ({
  value: null as Record<string, unknown> | null,
  asked: [] as unknown[],
}));

/*
 * The tabs past Sync and Quick Sync's flow come in chunks of their own
 * (syncPanels.test.tsx); here they are drawn at once, as the page draws them
 * once loaded.
 */
const schedulesUnreadable = vi.hoisted(() => ({ value: false }));
/** Quick Sync's flow fetched ahead, once the Sync tab has painted. */
const quickSyncPreloaded = vi.hoisted(() => ({ count: 0 }));
/** A simulation's results fetched ahead, once the Sync tab has painted. */
const simulationPreloaded = vi.hoisted(() => ({ count: 0 }));
/** A run's results fetched ahead, once the Sync tab has painted. */
const runResultPreloaded = vi.hoisted(() => ({ count: 0 }));
/** The notes of a run fetched ahead, as the results of a simulation are. */
const notesPreloaded = vi.hoisted(() => ({ count: 0 }));
/**
 * A stand-in for Quick Sync's flow, saying its run under way or not, which
 * breaks when its button is pressed; null draws the real flow.
 */
const quickSyncBreaks = vi.hoisted(() => ({ running: null as boolean | null }));
/** The controls of the wizard's run, as the page last gave them; the real ones are drawn. */
const runControlsGiven = vi.hoisted(() => ({ began: undefined as boolean | undefined }));
vi.mock('./SyncRunControls', async (original) => {
  const { SyncRunControls } = await original<typeof import('./SyncRunControls')>();
  return {
    SyncRunControls: (props: React.ComponentProps<typeof SyncRunControls>) => {
      runControlsGiven.began = props.began;
      return <SyncRunControls {...props} />;
    },
  };
});
vi.mock('./syncNoteParts', async (original) => ({
  ...(await original<typeof import('./syncNoteParts')>()),
  preloadNoteLines: () => {
    notesPreloaded.count++;
  },
}));
vi.mock('./syncPanels', async () => {
  const { SyncSchedulePanel } = await import('./SyncSchedulePanel');
  const { SyncHistoryPanel } = await import('./SyncHistoryPanel');
  const { RealTimeSyncPanel } = await import('./RealTimeSyncPanel');
  const { ConflictListPanel } = await import('./ConflictListPanel');
  const { ConflictResolutionPanel } = await import('./ConflictResolutionPanel');
  const { QuickSyncFlow } = await import('./QuickSync/QuickSyncFlow');
  const { SyncSimulationResults } = await import('./SyncSimulationResults');
  const { SyncRunResult } = await import('./SyncRunResult');
  const { useEffect, useState } = await import('react');
  const BreakingFlow = ({
    onRunChange,
  }: React.ComponentProps<typeof QuickSyncFlow>): React.ReactElement => {
    const [broken, setBroken] = useState(false);
    useEffect(() => {
      if (quickSyncBreaks.running === true) onRunChange?.('sent', 'op-quick');
      else onRunChange?.('none');
    }, [onRunChange]);
    if (broken) throw new Error('The flow stopped on an error');
    return (
      <button type="button" data-testid="quick-sync-break" onClick={() => setBroken(true)}>
        Break
      </button>
    );
  };
  return {
    QuickSyncFlow: (props: React.ComponentProps<typeof QuickSyncFlow>) =>
      quickSyncBreaks.running === null ? <QuickSyncFlow {...props} /> : <BreakingFlow {...props} />,
    preloadQuickSyncFlow: () => {
      quickSyncPreloaded.count++;
    },
    SyncSimulationResults,
    preloadSimulationResults: () => {
      simulationPreloaded.count++;
    },
    SyncRunResult,
    preloadRunResult: () => {
      runResultPreloaded.count++;
    },
    SyncHistoryPanel,
    RealTimeSyncPanel,
    ConflictListPanel,
    ConflictResolutionPanel,
    SyncSchedulePanel: (props: React.ComponentProps<typeof SyncSchedulePanel>) => {
      // The tab's chunk could not be fetched, as on a remote window that dropped.
      if (schedulesUnreadable.value) {
        throw new TypeError(
          'Failed to fetch dynamically imported module: https://file+.vscode-resource.vscode-cdn.net/x/assets/chunks/SyncSchedulePanel-a1.js',
        );
      }
      return <SyncSchedulePanel {...props} />;
    },
  };
});

vi.mock('../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: (type: string, payload?: unknown) => {
    if (type === 'sync:describe-global') {
      objectsAsked.value = payload;
      return mockObjectsQueryState;
    }
    if (type === 'sync:write-order') {
      return { data: writeOrderAnswer.value, loading: false, error: null, refetch: vi.fn() };
    }
    if (type === 'sync:config:load') {
      if (payload !== undefined) openedConfigAnswer.asked.push(payload);
      return { data: openedConfigAnswer.value, loading: false, error: null, refetch: vi.fn() };
    }
    if (type === 'sync:config:list') {
      return {
        data: { configs: savedConfigList.value },
        loading: false,
        error: null,
        refetch: vi.fn(),
      };
    }
    if (type === 'org:assign-right') {
      assignRightAnswer.asked.push(payload);
      return { data: assignRightAnswer.value, loading: false, error: null, refetch: vi.fn() };
    }
    return { data: null, loading: false, error: null, refetch: vi.fn() };
  },
}));

const mockVSCodeApi = {
  postMessage: vi.fn(),
  getState: () => undefined,
  setState: () => undefined,
};

vi.mock('../../hooks/useVSCodeApi', () => ({
  getVscodeApi: () => mockVSCodeApi,
  useVSCodeApi: () => mockVSCodeApi,
}));

vi.mock('../../components/ui/VirtualList', () => ({
  VirtualList: <T,>({
    items,
    renderItem,
    keyExtractor,
    emptyMessage,
  }: {
    items: T[];
    renderItem: (item: T, index: number) => React.ReactNode;
    keyExtractor: (item: T, index: number) => string;
    emptyMessage?: string;
  }) => {
    if (items.length === 0) {
      return <div data-testid="virtual-list">{emptyMessage ?? 'No items'}</div>;
    }
    return (
      <div data-testid="virtual-list" role="list">
        {items.map((item, index) => (
          <div key={keyExtractor(item, index)} role="listitem">
            {renderItem(item, index)}
          </div>
        ))}
      </div>
    );
  },
}));

/** The draft the page reopens on; a test that needs a wizard step sets it. */
const draft = vi.hoisted(() => ({ value: null as Record<string, unknown> | null }));
/** What Quick Sync reopens on, by its keys; a test that opens it sets them. */
const quickSyncPersisted = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));

vi.mock('../../hooks/useWebviewPersistedState', () => ({
  useWebviewPersistedState: (key: string, defaultValue: unknown) => [
    key.startsWith('quickSync')
      ? (quickSyncPersisted.value[key] ?? defaultValue)
      : (draft.value ?? defaultValue),
    vi.fn(),
  ],
}));

/** What the search for the personal fields of the objects answered; null, not asked. */
const personalFieldsAnswer = vi.hoisted(() => ({
  value: null as { success: true; results: unknown[] } | null,
}));

vi.mock('../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: (type: string) => {
    if (type === 'sync:describe-fields') {
      return mockFieldsMutationState;
    }
    if (type === 'sync:execute') {
      return mockExecuteMutationState;
    }
    if (type === 'sync:config:save') {
      return mockSaveConfigMutationState;
    }
    if (type === 'sync:simulate') {
      return mockSimulateMutationState;
    }
    if (type === 'sync:config:load') {
      return mockLoadConfigMutationState;
    }
    if (type === 'precheck:pii-scan') {
      return {
        mutate: vi.fn(),
        data: personalFieldsAnswer.value,
        loading: false,
        error: null,
        reset: vi.fn(),
      };
    }
    return { mutate: vi.fn(), data: null, loading: false, error: null, reset: vi.fn() };
  },
}));

// The words of a hint, fetched by the first one shown, are in.
beforeAll(async () => {
  await loadHintWords();
});

describe('SyncPage', () => {
  beforeEach(() => {
    useOrgStore.setState({ orgs: [], selectedOrgId: null });
    useConflictStore.setState({
      conflicts: [],
      selectedConflictId: null,
      filterObject: null,
      filterType: null,
    });
    draft.value = null;
    personalFieldsAnswer.value = null;
    assignRightAnswer.value = null;
    assignRightAnswer.asked = [];
    mockObjectsRefetch.mockClear();
    mockFieldsMutate.mockClear();
    mockFieldsReset.mockClear();
    mockExecuteMutate.mockClear();
    mockExecuteReset.mockClear();
    // Reset to default idle state
    mockObjectsQueryState = {
      data: null,
      loading: false,
      error: null,
      refetch: mockObjectsRefetch,
    };
    mockFieldsMutationState = {
      mutate: mockFieldsMutate,
      data: null,
      loading: false,
      error: null,
      reset: mockFieldsReset,
    };
    mockExecuteMutationState = {
      mutate: mockExecuteMutate,
      data: null,
      loading: false,
      error: null,
      errorCode: null,
      reset: mockExecuteReset,
      requestId: null,
    };
    mockSimulateMutate.mockClear();
    mockSimulateMutationState = {
      mutate: mockSimulateMutate,
      data: null,
      loading: false,
      error: null,
      reset: vi.fn(),
      requestId: null,
    };
    mockSaveConfigMutate.mockClear();
    mockSaveConfigMutationState = {
      mutate: mockSaveConfigMutate,
      data: null,
      loading: false,
      error: null,
      reset: vi.fn(),
    };
  });

  it('should show empty state when less than 2 orgs', () => {
    useOrgStore.setState({ orgs: [mockOrgs[0]] });
    render(<SyncPage />);
    expect(screen.getByTestId('empty-state')).toBeDefined();
    expect(screen.getByTestId('illustration-sync')).toBeDefined();
    // Named and described as the launcher names and describes Sync.
    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('Sync');
    expect(
      screen.getByText(
        'Copy the objects you choose between two orgs, with mappings and transforms',
      ),
    ).toBeDefined();
    expect(screen.getByTestId('empty-action-button').textContent).toBe('Connect an org');
  });

  it('should prompt for a second org when exactly one org exists', () => {
    useOrgStore.setState({ orgs: [mockOrgs[0]] });
    render(<SyncPage />);
    expect(screen.getByTestId('empty-step-0').textContent).toContain(
      'Connect a second org: import it from the Salesforce CLI or log in with your browser',
    );
  });

  it('should prompt for two orgs when none exist', () => {
    useOrgStore.setState({ orgs: [] });
    render(<SyncPage />);
    expect(screen.getByTestId('empty-step-0').textContent).toContain(
      'Connect two orgs, a source and a target: import them from the Salesforce CLI or log in with your browser',
    );
    // Nothing to fill yet: no Seed link.
    expect(screen.queryByTestId('empty-tour-link')).toBeNull();
  });

  it('offers Seed on the one org there is, which Sync cannot copy from or to', () => {
    useOrgStore.setState({ orgs: [mockOrgs[0]], selectedOrgId: null });
    render(<SyncPage />);

    const link = screen.getByTestId('empty-tour-link');
    expect(link.textContent).toBe('Only one org? Generate realistic data with Seed');
    fireEvent.click(link);

    expect(useAppStore.getState().currentRoute).toBe('seed');
    expect(useAppStore.getState().navigationIntent).toMatchObject({
      seedMode: 'quick-seed',
      targetOrgId: mockOrgs[0].id,
    });
  });

  it('should render sync page with wizard', () => {
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);
    expect(screen.getByTestId('sync-page')).toBeDefined();
    expect(screen.getByTestId('sync-wizard')).toBeDefined();
  });

  it('heads the page with the name the launcher gives Sync', () => {
    // It read "Sync Data", „Daten synchronisieren“ in German, below a
    // launcher row that says Sync.
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);
    const header = screen.getByTestId('page-header');
    expect(within(header).getByRole('heading', { level: 1 }).textContent).toBe('Sync');
    expect(within(header).getByTestId('icon-sync')).toBeDefined();
  });

  it('says under its title what the page does, and asks for the orgs on the first step alone', () => {
    // "Choose source and target orgs" stood under the title on every tab,
    // History and Real-Time included, and again on the first step.
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);

    expect(screen.getByTestId('page-header-subtitle').textContent).toBe(
      'Copy the objects you choose between two orgs, with mappings and transforms',
    );
    expect(screen.getByTestId('page-header').textContent).not.toContain(
      'Choose source and target orgs',
    );
    expect(screen.getByTestId('sync-step-orgs').textContent).toContain(
      'Choose source and target orgs',
    );
  });

  it('asks for the orgs, then the objects, then what to do with a record the target holds, and the options last', () => {
    // Three option boxes came before the objects, which the Marketplace
    // capture had to grow to show.
    draft.value = {
      currentStep: 0,
      wizardSteps: 5,
      direction: 'source_to_target',
      mode: 'full',
      conflictStrategy: 'source_wins',
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
      objectEntries: [
        {
          objectApiName: 'Account',
          operation: 'upsert',
          externalIdField: 'Ext__c',
          batchSize: 200,
        },
      ],
      mappingsByObject: {},
      transforms: [],
    };
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);

    const inOrder = [
      screen.getByLabelText('Source', { exact: true }),
      screen.getByTestId('sync-template-section'),
      screen.getByTestId('object-set-editor'),
      screen.getByTestId('sync-held-records'),
      screen.getByTestId('sync-options'),
    ];
    for (let i = 1; i < inOrder.length; i++) {
      expect(
        inOrder[i - 1].compareDocumentPosition(inOrder[i]) & Node.DOCUMENT_POSITION_FOLLOWING,
        `${String(i - 1)} before ${String(i)}`,
      ).toBeTruthy();
    }
    const options = screen.getByTestId('sync-options');
    expect(within(options).getByRole('heading', { name: 'Options' })).toBeDefined();
    for (const box of [
      'sync-delta-settings',
      'sync-contact-points-settings',
      'sync-files-settings',
    ]) {
      expect(within(options).getByTestId(box)).toBeDefined();
    }
  });

  it('should start on step 0 (Select Orgs)', () => {
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);
    expect(screen.getByTestId('sync-step-orgs')).toBeDefined();
  });

  it('offers each org under the type the org badges give it, a scratch org as one', () => {
    // Every org but a production one used to be offered as [SBX].
    const scratch: SalesforceOrg = {
      ...mockOrgs[1],
      id: 'org-3',
      alias: 'feature',
      orgType: 'Scratch',
    };
    useOrgStore.setState({ orgs: [...mockOrgs, scratch] });
    render(<SyncPage />);

    const step = screen.getByTestId('sync-step-orgs');
    const labels = Array.from(step.querySelectorAll('option')).map((o) => o.textContent);
    expect(labels).toEqual(expect.arrayContaining(['dev1 [SANDBOX]', 'feature [SCRATCH]']));
    expect(labels.some((label) => label?.includes('[SBX]'))).toBe(false);
  });

  it('says why Next stays off when the source and the target are the same org', () => {
    // Next was greyed with no word: the user saw two orgs picked and a
    // button that would not go.
    useOrgStore.setState({ orgs: mockOrgs });
    draft.value = {
      currentStep: 0,
      direction: 'source_to_target',
      mode: 'full',
      conflictStrategy: 'source_wins',
      sourceOrgId: 'org-1',
      targetOrgId: 'org-1',
      objectEntries: [
        {
          objectApiName: 'Account',
          operation: 'insert',
          externalIdField: '',
          batchSize: 200,
          where: '',
        },
      ],
      mappingsByObject: {},
      transforms: [],
    };
    render(<SyncPage />);

    expect(screen.getByTestId('sync-same-org').textContent).toBe(
      'Source and target are the same org: pick another org as the target to go on.',
    );
    expect(screen.getByTestId('sync-wizard-next').getAttribute('aria-disabled')).toBe('true');
  });

  it('should disable next when no orgs selected', () => {
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);
    expect(screen.getByTestId('sync-wizard-next').getAttribute('aria-disabled')).toBe('true');
  });

  it('asks no direction, and what to do with a record the target holds only once an object finds one', () => {
    // A Direction and a Conflict Strategy were asked side by side on the
    // first screen: Bidirectional wrote to the target alone, and on the
    // default direction the strategy was never read.
    useOrgStore.setState({ orgs: mockOrgs });
    const { unmount } = render(<SyncPage />);
    expect(screen.queryByText('Direction')).toBeNull();
    expect(screen.queryByTestId('sync-held-records')).toBeNull();
    unmount();

    draft.value = {
      currentStep: 0,
      direction: 'source_to_target',
      mode: 'full',
      conflictStrategy: 'source_wins',
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
      objectEntries: [
        {
          objectApiName: 'Account',
          operation: 'upsert',
          externalIdField: 'Ext__c',
          batchSize: 200,
          where: '',
        },
      ],
      mappingsByObject: {},
      transforms: [],
    };
    render(<SyncPage />);
    const choice = screen.getByLabelText(
      'When the target already holds the record',
    ) as HTMLSelectElement;
    expect(choice.value).toBe('source_wins');
    expect(choice.selectedOptions[0].textContent).toBe("Overwrite it with the source's values");
    // Said beside it: where it is read, and that a run writes to the target alone.
    const hint = document.getElementById(choice.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toContain('A run only ever writes to the target org');
  });

  it('asks for the objects with the target once it is picked: what its user may create is read there', () => {
    // Asked of the source alone, the list held only what the source's user
    // may create, and a read-only source user had nothing to pick.
    useOrgStore.setState({ orgs: mockOrgs });
    draft.value = {
      currentStep: 0,
      direction: 'source_to_target',
      mode: 'full',
      conflictStrategy: 'source_wins',
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
      objectEntries: [],
      mappingsByObject: {},
      transforms: [],
    };
    render(<SyncPage />);

    expect(objectsAsked.value).toEqual({ orgId: 'org-1', targetOrgId: 'org-2' });
  });

  it('offers full or delta, never the modes no run performs', () => {
    // "incremental" and "cdc" changed nothing and every run was a full sync:
    // the dropdown that offered them is gone, and delta is a switch with what
    // it needs said beside it.
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);
    expect(screen.queryByText('Mode')).toBeNull();
    expect(screen.queryByText('Incremental')).toBeNull();
    expect(screen.queryByText('CDC')).toBeNull();
    const toggle = screen.getByTestId('sync-delta-toggle') as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    expect(screen.getByText(/starting five minutes earlier/)).toBeDefined();
  });

  it('maps fields and makes rules of one object on one step, the object picked once for both', () => {
    // Field Mapping and Transforms were two steps over the same object picker,
    // drawn twice and each its own way.
    draft.value = {
      currentStep: 1,
      wizardSteps: 5,
      direction: 'source_to_target',
      mode: 'full',
      conflictStrategy: 'source_wins',
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
      objectEntries: [
        { objectApiName: 'Account', operation: 'insert', batchSize: 200, where: '' },
        { objectApiName: 'Contact', operation: 'insert', batchSize: 200, where: '' },
      ],
      mappingsByObject: {},
      transforms: [],
    };
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);

    const step = screen.getByTestId('sync-fields');
    expect(within(step).getAllByRole('combobox', { name: 'Fields of' })).toHaveLength(1);
    expect(within(step).getByTestId('field-mapping-canvas')).toBeDefined();
    expect(within(step).getByTestId('transform-builder')).toBeDefined();
    expect(screen.queryByTestId('transform-object')).toBeNull();

    fireEvent.change(screen.getByTestId('sync-mapped-object'), { target: { value: 'Contact' } });
    expect(screen.getByTestId('transform-intro').textContent).toContain('Contact');
  });

  it('maps fields in one editor, and says what an object with no mapping gets', () => {
    // Two editors edited the same list, and a single object's empty list read
    // "Unmapped" with nothing to say that its fields are copied all the same.
    draft.value = {
      currentStep: 1,
      direction: 'source_to_target',
      mode: 'full',
      conflictStrategy: 'source_wins',
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
      objectEntries: [{ objectApiName: 'Account', operation: 'insert', batchSize: 200, where: '' }],
      mappingsByObject: {},
      transforms: [],
    };
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);

    expect(screen.getAllByTestId('field-mapping-canvas')).toHaveLength(1);
    expect(screen.queryByTestId('field-mapper')).toBeNull();
    expect(screen.getByTestId('field-mapping-none').textContent).toBe(
      'No custom mapping: fields with the same API name are copied.',
    );
  });

  it('marks Fields as the one step that asks nothing to go on', () => {
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);

    expect(screen.getByTestId('sync-optional-fields').textContent).toBe('Optional');
    expect(screen.queryByTestId('sync-optional-field-mapping')).toBeNull();
    expect(screen.queryByTestId('sync-optional-transforms')).toBeNull();
    expect(screen.queryByTestId('sync-optional-review')).toBeNull();
  });

  it('says what each toggle does in one sentence, the rest one click away', () => {
    // The hints ran to 770 characters at ten pixels, all of it read by a
    // screen reader on every focus.
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);
    for (const [toggleId, detailsId, short, detail] of [
      [
        'sync-delta-toggle',
        'sync-delta-details',
        "Reads only the records changed since this saved configuration's last good run.",
        /starting five minutes earlier/,
      ],
      [
        'sync-delta-deletes',
        'sync-delta-deletes-details',
        'Also deletes in the target the records deleted in the source since that run.',
        /recycle bin/,
      ],
      [
        'sync-contact-points-toggle',
        'sync-contact-points-details',
        "Writes every email under .invalid and every phone number as a fictional one, so what the target's automation sends to them reaches no one.",
        /flows can email and text real people/,
      ],
      [
        'sync-files-toggle',
        'sync-files-details',
        'Also copies the Salesforce Files and attachments of the records it writes.',
        /never as a second file/,
      ],
    ] as const) {
      const described = screen.getByTestId(toggleId).getAttribute('aria-describedby') ?? '';
      const sentence = document.getElementById(described);
      expect({ toggleId, said: sentence?.textContent }).toEqual({ toggleId, said: short });
      expect(sentence?.className).toContain('text-xs');
      const details = screen.getByTestId(detailsId) as HTMLDetailsElement;
      expect(details.tagName).toBe('DETAILS');
      expect(details.open).toBe(false);
      expect(details.textContent).toMatch(detail);
      expect(sentence?.textContent).not.toMatch(detail);
    }
  });

  describe('delta', () => {
    const upsertEntry = {
      objectApiName: 'Account',
      operation: 'upsert',
      externalIdField: 'Ext_Id__c',
      batchSize: 200,
      where: '',
    };

    it('offers deletions only on a delta configuration, and turns them off with it', () => {
      draft.value = {
        currentStep: 0,
        direction: 'source_to_target',
        mode: 'full',
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [upsertEntry],
        mappingsByObject: {},
        transforms: [],
      };
      useOrgStore.setState({ orgs: mockOrgs });
      render(<SyncPage />);
      const deletes = screen.getByTestId('sync-delta-deletes') as HTMLInputElement;
      expect(deletes.disabled).toBe(true);

      fireEvent.click(screen.getByTestId('sync-delta-toggle'));
      expect(deletes.disabled).toBe(false);
      fireEvent.click(deletes);
      expect(deletes.checked).toBe(true);

      fireEvent.click(screen.getByTestId('sync-delta-toggle'));
      expect(deletes.checked).toBe(false);
      expect(deletes.disabled).toBe(true);
    });

    it('names the objects a delta run cannot write, and goes no further while one is listed', () => {
      draft.value = {
        currentStep: 0,
        direction: 'source_to_target',
        mode: 'delta',
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [
          upsertEntry,
          { ...upsertEntry, objectApiName: 'Contact', operation: 'insert' },
        ],
        mappingsByObject: {},
        transforms: [],
      };
      useOrgStore.setState({ orgs: mockOrgs });
      render(<SyncPage />);

      expect(screen.getByTestId('sync-delta-blockers').textContent).toContain('Contact');
      expect(screen.getByTestId('sync-delta-blockers').textContent).not.toContain('Account');
      expect(screen.getByTestId('sync-wizard-next').getAttribute('aria-disabled')).toBe('true');
    });

    it('saves a delta configuration with its deletions, and runs it under the id it was saved under', () => {
      draft.value = {
        currentStep: 3,
        direction: 'source_to_target',
        mode: 'delta',
        propagateDeletes: true,
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [upsertEntry],
        mappingsByObject: {},
        transforms: [],
      };
      useOrgStore.setState({ orgs: mockOrgs });
      const { rerender } = render(<SyncPage />);
      expect(screen.getByTestId('sync-review-delta').textContent).toBe('Delta, deletions carried');

      fireEvent.click(screen.getByTestId('sync-save-config'));
      const saved = (
        mockSaveConfigMutate.mock.calls[0][0] as {
          config: { id: string; mode: string; propagateDeletes?: boolean };
        }
      ).config;
      expect(saved).toMatchObject({ mode: 'delta', propagateDeletes: true });
      mockSaveConfigMutationState.data = { success: true, id: saved.id };
      rerender(<SyncPage />);

      fireEvent.click(screen.getByTestId('sync-wizard-next'));
      fireEvent.click(screen.getByTestId('sync-run'));

      // Its watermarks are kept under that id: a fresh one reads all again.
      const ran = (mockExecuteMutate.mock.calls[0][0] as { config: { id: string } }).config;
      expect(ran.id).toBe(saved.id);
    });

    it('offers beside Run the box that mutes the target’s automation, off, and runs muted once ticked', () => {
      draft.value = {
        currentStep: 4,
        direction: 'source_to_target',
        mode: 'full',
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [upsertEntry],
        mappingsByObject: {},
        transforms: [],
      };
      useOrgStore.setState({ orgs: mockOrgs });
      render(<SyncPage />);

      const toggle = screen.getByTestId('sync-mute-toggle') as HTMLInputElement;
      expect(toggle.checked).toBe(false);
      expect(screen.getByTestId('sync-mute-at-start').textContent).toMatch(
        /^What it silences is read from .+ as the run starts/,
      );
      fireEvent.click(toggle);
      fireEvent.click(screen.getByTestId('sync-run'));

      expect(mockExecuteMutate.mock.calls[0][0]).toMatchObject({ muteAutomation: true });
    });

    it('offers beside Run no mute to a user the target says cannot assign permission sets, says why, and runs unmuted', () => {
      draft.value = {
        currentStep: 4,
        direction: 'source_to_target',
        mode: 'full',
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [upsertEntry],
        mappingsByObject: {},
        transforms: [],
      };
      assignRightAnswer.value = { orgId: 'org-2', cannotAssign: true };
      useOrgStore.setState({ orgs: mockOrgs });
      render(<SyncPage />);

      expect(assignRightAnswer.asked).toContainEqual({ orgId: 'org-2' });
      expect(screen.queryByTestId('sync-mute-toggle')).toBeNull();
      expect(screen.getByTestId('sync-mute-no-right').textContent).toMatch(
        /^Muting isn't offered: it assigns permission sets to the user the run writes as in /,
      );
      fireEvent.click(screen.getByTestId('sync-run'));
      expect(mockExecuteMutate.mock.calls[0][0]).not.toHaveProperty('muteAutomation');
    });

    it('offers beside Run the checkpoint first, off, says Simulate has its cost, and asks it once ticked', () => {
      draft.value = {
        currentStep: 4,
        direction: 'source_to_target',
        mode: 'full',
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [upsertEntry],
        mappingsByObject: {},
        transforms: [],
      };
      useOrgStore.setState({ orgs: mockOrgs });
      render(<SyncPage />);

      const toggle = screen.getByTestId('sync-checkpoint-first-toggle') as HTMLInputElement;
      expect(toggle.checked).toBe(false);
      expect(screen.getByTestId('sync-checkpoint-first-cost-said').textContent).toMatch(
        /^Simulate/,
      );
      fireEvent.click(screen.getByTestId('sync-run'));
      expect(mockExecuteMutate.mock.calls[0][0]).not.toHaveProperty('checkpointFirst');

      fireEvent.click(toggle);
      fireEvent.click(screen.getByTestId('sync-run'));
      expect(mockExecuteMutate.mock.calls[1][0]).toMatchObject({ checkpointFirst: {} });
    });

    it('names under the run’s error the checkpoint it deleted', () => {
      draft.value = {
        currentStep: 4,
        direction: 'source_to_target',
        mode: 'full',
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [upsertEntry],
        mappingsByObject: {},
        transforms: [],
      };
      mockExecuteMutationState.requestId = 'run-1';
      useOrgStore.setState({ orgs: mockOrgs });
      render(<SyncPage />);

      fromHost({
        id: 'e1',
        type: 'sync:error',
        correlationId: 'run-1',
        payload: {
          message: 'Refused.',
          code: 'MUTE_NO_RIGHT',
          checkpoint: { state: 'deleted', deleted: 'nothingWritten' },
        },
      });

      expect(screen.getByTestId('sync-error-checkpoint-deleted').textContent).toBe(
        'The checkpoint taken before the run was deleted: the run wrote nothing.',
      );
    });

    it('says beside Run that a run the network cut once it had written is not run again, under the connection’s own error', () => {
      draft.value = {
        currentStep: 4,
        direction: 'source_to_target',
        mode: 'full',
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [upsertEntry],
        mappingsByObject: {},
        transforms: [],
      };
      mockExecuteMutationState.requestId = 'run-1';
      useOrgStore.setState({ orgs: mockOrgs });
      render(<SyncPage />);
      expect(screen.queryByTestId('sync-error-wrote-before-cut')).toBeNull();

      fromHost({
        id: 'e1',
        type: 'sync:error',
        correlationId: 'run-1',
        payload: { message: 'read ECONNRESET', code: 'UNKNOWN', wroteBeforeCut: true },
      });

      // Run again, it inserted its first objects a second time.
      expect(screen.getByTestId('sync-error-wrote-before-cut').textContent).toBe(
        'The run does not start again by itself once the org answers: some of its records may ' +
          'already be in the target. Look at what it wrote before you run it again.',
      );
    });

    it('shows under the error of a run the org ended once it had written what each object took, and its removal', async () => {
      draft.value = {
        currentStep: 4,
        direction: 'source_to_target',
        mode: 'full',
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [upsertEntry],
        mappingsByObject: {},
        transforms: [],
      };
      mockExecuteMutationState.requestId = 'run-1';
      useOrgStore.setState({ orgs: mockOrgs });
      render(<SyncPage />);
      expect(screen.queryByTestId('sync-result')).toBeNull();
      const object = { operation: 'insert', skipped: 0, conflictCount: 0 };

      fromHost({
        id: 'e1',
        type: 'sync:error',
        correlationId: 'run-1',
        payload: {
          message: 'TotalRequests Limit exceeded.',
          code: 'UNKNOWN',
          retryable: true,
          result: {
            configId: 'cfg',
            operationId: 'run-1',
            status: 'failure',
            error: 'TotalRequests Limit exceeded.',
            objectResults: [
              {
                ...object,
                objectApiName: 'Account',
                processed: 3,
                success: 3,
                failed: 0,
                errors: [],
              },
              {
                ...object,
                objectApiName: 'Contact',
                processed: 0,
                success: 0,
                failed: 1,
                errors: ['TotalRequests Limit exceeded.'],
              },
            ],
            totalProcessed: 3,
            totalSuccess: 3,
            totalFailed: 1,
            totalSkipped: 0,
            duration: 1,
            timestamp: '2026-12-01T10:15:00.000Z',
            created: {
              runId: 'run-1',
              files: 0,
              objects: [{ objectApiName: 'Account', count: 3 }],
            },
            checkpoint: { state: 'deleted', deleted: 'nothingWritten' },
          },
        },
      });

      const run = await screen.findByTestId('sync-result');
      expect(run.textContent).toContain('Account');
      expect(run.textContent).toContain('3/3');
      expect(within(run).getByTestId('sync-result-next')).toBeTruthy();
      // Said once each: the error by the banner, the checkpoint by the run.
      expect(screen.queryByTestId('sync-result-why')).toBeNull();
      expect(screen.queryByTestId('sync-error-checkpoint-deleted')).toBeNull();
    });

    it('names under the removal the checkpoint the run took, with the way to rewind to it', () => {
      draft.value = {
        currentStep: 5,
        direction: 'source_to_target',
        mode: 'full',
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [upsertEntry],
        mappingsByObject: {},
        transforms: [],
      };
      mockExecuteMutationState.data = {
        configId: 'cfg',
        operationId: 'run',
        status: 'success',
        objectResults: [],
        totalProcessed: 0,
        totalSuccess: 0,
        totalFailed: 0,
        totalSkipped: 0,
        duration: 1,
        timestamp: '2026-11-01T10:15:01.000Z',
        checkpoint: {
          state: 'taken',
          checkpointId: 'ck-20261101-101500-a1b2',
          name: 'Before Sync run 2026-11-01 10:15 UTC',
          takenAt: '2026-11-01T10:15:00.000Z',
          expiresAt: '2026-11-08T10:15:00.000Z',
          objects: ['Account'],
          records: 38,
          bytes: 2_200_000,
          requests: 68,
          added: [],
          notHeld: [],
        },
      };
      useOrgStore.setState({ orgs: mockOrgs });
      render(<SyncPage />);

      expect(screen.getByTestId('sync-result-checkpoint-taken').textContent).toContain(
        'Before Sync run 2026-11-01 10:15 UTC',
      );
      expect(screen.getByTestId('sync-result-checkpoint-action').textContent).toBe(
        'Rewind to before this run…',
      );
    });

    it('runs a configuration that is not the one saved under a fresh id', () => {
      draft.value = {
        currentStep: 4,
        direction: 'source_to_target',
        mode: 'delta',
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [upsertEntry],
        mappingsByObject: {},
        transforms: [],
      };
      mockSaveConfigMutationState.data = { success: true, id: 'cfg-saved-elsewhere' };
      useOrgStore.setState({ orgs: mockOrgs });
      render(<SyncPage />);

      fireEvent.click(screen.getByTestId('sync-run'));

      const ran = (
        mockExecuteMutate.mock.calls[0][0] as { config: { id: string; propagateDeletes?: boolean } }
      ).config;
      expect(ran.id).not.toBe('cfg-saved-elsewhere');
      expect(ran.propagateDeletes).toBeUndefined();
    });

    it('says on the results how many files a run copied, and what the caps skipped', () => {
      draft.value = {
        currentStep: 5,
        direction: 'source_to_target',
        mode: 'full',
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [upsertEntry],
        mappingsByObject: {},
        transforms: [],
        files: { maxFileSizeMB: 10, maxRunMB: 100 },
      };
      const files = {
        copied: 2,
        versions: 1,
        bytes: 3 * 1_048_576,
        links: 1,
        unchanged: 0,
        tooLarge: 1,
        pastRunCap: 0,
        external: 0,
        recordNotWritten: 0,
        failed: 0,
      };
      mockExecuteMutationState.data = {
        configId: 'cfg',
        operationId: 'op',
        status: 'success',
        objectResults: [
          {
            objectApiName: 'Account',
            operation: 'upsert',
            processed: 3,
            success: 3,
            failed: 0,
            skipped: 0,
            conflictCount: 0,
            errors: [],
            files,
          },
        ],
        totalProcessed: 3,
        totalSuccess: 3,
        totalFailed: 0,
        totalSkipped: 0,
        duration: 1,
        timestamp: '2026-10-13T10:00:01.000Z',
      };
      useOrgStore.setState({ orgs: mockOrgs });
      render(<SyncPage />);

      expect(screen.getByTestId('sync-result-files').textContent).toBe(
        '3 files, 3 MB copied, 1 skipped past the caps',
      );
      expect(screen.getByTestId('sync-result-files-Account').textContent).toContain(
        '1 skipped: larger than the largest file',
      );
    });

    it('says how many files and how much a run would copy', () => {
      draft.value = {
        currentStep: 3,
        direction: 'source_to_target',
        mode: 'full',
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [upsertEntry],
        mappingsByObject: {},
        transforms: [],
        files: { maxFileSizeMB: 10, maxRunMB: 100 },
      };
      useOrgStore.setState({ orgs: mockOrgs });
      const { rerender } = render(<SyncPage />);
      // Files are simulated for a saved configuration only.
      fireEvent.click(screen.getByTestId('sync-save-config'));
      const saved = (mockSaveConfigMutate.mock.calls[0][0] as { config: { id: string } }).config;
      mockSaveConfigMutationState.data = { success: true, id: saved.id };
      rerender(<SyncPage />);
      fireEvent.click(screen.getByTestId('sync-wizard-next'));
      fireEvent.click(screen.getByTestId('sync-simulate'));
      mockSimulateMutationState.data = {
        configId: 'cfg',
        operationId: 'sim',
        direction: 'source_to_target',
        conflictStrategy: 'source_wins',
        objects: [
          {
            objectApiName: 'Account',
            operation: 'upsert',
            read: 3,
            insert: 3,
            update: 0,
            delete: 0,
            skipped: 0,
            refused: 0,
            conflicts: 0,
            conflictFields: [],
            notes: [],
            files: {
              copied: 3,
              versions: 0,
              bytes: 52,
              links: 0,
              unchanged: 0,
              tooLarge: 0,
              pastRunCap: 0,
              external: 0,
              recordNotWritten: 0,
              failed: 0,
            },
          },
        ],
        files: { remainingBytes: 20 * 1_048_576, plannedBytes: 52 },
        duration: 1,
        timestamp: '2026-10-13T10:00:01.000Z',
      };
      rerender(<SyncPage />);

      expect(screen.getByTestId('sync-simulation-files-Account').textContent).toBe(
        '3 files would be copied · 52 B',
      );
      expect(screen.getByTestId('sync-simulation-files-storage').textContent).toBe(
        'These files take 52 B of the 20 MB of file storage the target has left.',
      );
    });

    it('says the configuration must be saved before a run copies its files', () => {
      draft.value = {
        currentStep: 4,
        direction: 'source_to_target',
        mode: 'full',
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [upsertEntry],
        mappingsByObject: {},
        transforms: [],
        files: { maxFileSizeMB: 10, maxRunMB: 100 },
      };
      useOrgStore.setState({ orgs: mockOrgs });
      render(<SyncPage />);

      expect(screen.getByTestId('sync-files-needs-save').textContent).toContain(
        'This configuration copies files: save it first.',
      );
    });

    it('saves the configuration from beside Run, which then runs it as saved', () => {
      draft.value = {
        currentStep: 4,
        direction: 'source_to_target',
        mode: 'full',
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [upsertEntry],
        mappingsByObject: {},
        transforms: [],
        files: { maxFileSizeMB: 10, maxRunMB: 100 },
      };
      useOrgStore.setState({ orgs: mockOrgs });
      const { rerender } = render(<SyncPage />);

      // The reason sent the user back to the Review step to save.
      const why = screen.getByTestId('sync-files-needs-save');
      const save = screen.getByTestId('sync-files-save');
      expect(save.getAttribute('aria-describedby')).toBe(why.id);
      expect((screen.getByTestId('sync-run') as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(save);
      expect(mockSaveConfigMutate).toHaveBeenCalledTimes(1);
      const saved = (mockSaveConfigMutate.mock.calls[0][0] as { config: { id: string } }).config;
      mockSaveConfigMutationState.data = { success: true, id: saved.id };
      rerender(<SyncPage />);

      expect(screen.queryByTestId('sync-files-needs-save')).toBeNull();
      expect(screen.queryByTestId('sync-files-save')).toBeNull();
      const run = screen.getByTestId('sync-run') as HTMLButtonElement;
      expect(run.disabled).toBe(false);
      fireEvent.click(run);
      expect((mockExecuteMutate.mock.calls[0][0] as { config: { id: string } }).config.id).toBe(
        saved.id,
      );
    });

    it('keeps Run and Simulate from a configuration copying files until it is saved, and says why beside them', () => {
      draft.value = {
        currentStep: 3,
        direction: 'source_to_target',
        mode: 'full',
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [upsertEntry],
        mappingsByObject: {},
        transforms: [],
        files: { maxFileSizeMB: 10, maxRunMB: 100 },
      };
      useOrgStore.setState({ orgs: mockOrgs });
      const { rerender } = render(<SyncPage />);
      fireEvent.click(screen.getByTestId('sync-wizard-next'));

      // The extension refuses both for a configuration that is not saved: the
      // page let Run through, to be refused once the execute step had started.
      const run = screen.getByTestId('sync-run') as HTMLButtonElement;
      const simulate = screen.getByTestId('sync-simulate') as HTMLButtonElement;
      const why = screen.getByTestId('sync-files-needs-save');
      expect(run.disabled).toBe(true);
      expect(simulate.disabled).toBe(true);
      expect(run.getAttribute('aria-describedby')).toBe(why.id);
      expect(simulate.getAttribute('aria-describedby')).toBe(why.id);
      fireEvent.click(run);
      fireEvent.click(simulate);
      expect(mockExecuteMutate).not.toHaveBeenCalled();
      expect(mockSimulateMutate).not.toHaveBeenCalled();

      // Saved on the Review step, it runs.
      fireEvent.click(screen.getByTestId('sync-wizard-back'));
      fireEvent.click(screen.getByTestId('sync-save-config'));
      const saved = (mockSaveConfigMutate.mock.calls[0][0] as { config: { id: string } }).config;
      mockSaveConfigMutationState.data = { success: true, id: saved.id };
      rerender(<SyncPage />);
      fireEvent.click(screen.getByTestId('sync-wizard-next'));

      expect(screen.queryByTestId('sync-files-needs-save')).toBeNull();
      const enabled = screen.getByTestId('sync-run') as HTMLButtonElement;
      expect(enabled.disabled).toBe(false);
      expect(enabled.hasAttribute('aria-describedby')).toBe(false);
      fireEvent.click(enabled);
      expect(mockExecuteMutate).toHaveBeenCalledTimes(1);
      expect((mockExecuteMutate.mock.calls[0][0] as { config: { id: string } }).config.id).toBe(
        saved.id,
      );
    });

    it('neutralizes emails and phone numbers by default, and sends the choice to keep them only once unticked', () => {
      const atConfigure = {
        currentStep: 0,
        direction: 'source_to_target',
        mode: 'full',
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [upsertEntry],
        mappingsByObject: {},
        transforms: [],
      };
      draft.value = atConfigure;
      useOrgStore.setState({ orgs: mockOrgs });
      const { unmount } = render(<SyncPage />);
      const toggle = screen.getByTestId('sync-contact-points-toggle') as HTMLInputElement;
      expect(toggle.checked).toBe(true);
      // Said before the way to keep them all: an address of a key goes as read.
      expect(screen.getByTestId('sync-contact-points-details').textContent).toContain(
        'but for the fields records are matched on, up to five per object, written as read.',
      );
      fireEvent.click(toggle);
      expect(toggle.checked).toBe(false);
      unmount();

      // A run: nothing in its configuration asks to keep them.
      draft.value = { ...atConfigure, currentStep: 4 };
      const run = render(<SyncPage />);
      fireEvent.click(screen.getByTestId('sync-run'));
      const neutralizing = (
        mockExecuteMutate.mock.calls[0][0] as { config: { keepContactPoints?: boolean } }
      ).config;
      expect(neutralizing.keepContactPoints).toBeUndefined();
      run.unmount();

      // Unticked, as a draft keeps it: the run is asked to keep them.
      draft.value = { ...atConfigure, currentStep: 4, keepContactPoints: true };
      render(<SyncPage />);
      fireEvent.click(screen.getByTestId('sync-run'));
      const keeping = (
        mockExecuteMutate.mock.calls[1][0] as { config: { keepContactPoints?: boolean } }
      ).config;
      expect(keeping.keepContactPoints).toBe(true);
    });

    it('anonymizes by default in the mode everything, and sends the choice only where it departs from the mode', () => {
      const atConfigure = {
        currentStep: 0,
        direction: 'source_to_target',
        mode: 'full',
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [upsertEntry],
        mappingsByObject: {},
        transforms: [],
      };
      useOrgStore.setState({ orgs: mockOrgs });
      try {
        useAnonymizationModeStore.setState({ setting: 'everything' });
        draft.value = atConfigure;
        const configure = render(<SyncPage />);
        const toggle = screen.getByTestId('sync-anonymize-toggle') as HTMLInputElement;
        expect(toggle.checked).toBe(true);
        fireEvent.click(toggle);
        expect(toggle.checked).toBe(false);
        configure.unmount();

        // As the mode says: the configuration says nothing, and follows the mode wherever it runs.
        draft.value = { ...atConfigure, currentStep: 4 };
        const run = render(<SyncPage />);
        fireEvent.click(screen.getByTestId('sync-run'));
        const following = (
          mockExecuteMutate.mock.calls[0][0] as { config: { anonymize?: boolean } }
        ).config;
        expect(following).not.toHaveProperty('anonymize');
        run.unmount();

        // Unticked in the mode everything: the configuration keeps the data as held.
        draft.value = { ...atConfigure, currentStep: 4, anonymize: false };
        const kept = render(<SyncPage />);
        fireEvent.click(screen.getByTestId('sync-run'));
        expect(
          (mockExecuteMutate.mock.calls[1][0] as { config: { anonymize?: boolean } }).config
            .anonymize,
        ).toBe(false);
        kept.unmount();

        // In the mode standard the box starts unticked, and ticked asks the run to anonymize.
        useAnonymizationModeStore.setState({ setting: 'standard' });
        draft.value = atConfigure;
        render(<SyncPage />);
        const standard = screen.getByTestId('sync-anonymize-toggle') as HTMLInputElement;
        expect(standard.checked).toBe(false);
      } finally {
        useAnonymizationModeStore.setState({ setting: undefined });
      }
    });

    it('asks at Review to accept by name the objects whose classification the source did not give, and sends what was accepted', () => {
      const atReview = {
        currentStep: 3,
        direction: 'source_to_target',
        mode: 'full',
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [upsertEntry],
        mappingsByObject: {},
        transforms: [],
      };
      const unread = upsertEntry.objectApiName;
      personalFieldsAnswer.value = {
        success: true,
        results: [{ objectName: unread, piiFields: [], classificationUnread: true }],
      };
      useOrgStore.setState({ orgs: mockOrgs });
      try {
        // A run that anonymizes nothing copies every field as held: said, and nothing asked.
        draft.value = { ...atReview, anonymize: false };
        const copying = render(<SyncPage />);
        expect(screen.getByTestId('pii-classification-unread')).toBeTruthy();
        expect(screen.queryByTestId('pii-classification-accept')).toBeNull();
        copying.unmount();

        const sent = (): { acceptUnreadClassification?: string[] } => {
          fireEvent.click(screen.getByRole('button', { name: 'Next' }));
          fireEvent.click(screen.getByTestId('sync-run'));
          const [payload] = mockExecuteMutate.mock.lastCall as [
            { config: { acceptUnreadClassification?: string[] } },
          ];
          return payload.config;
        };
        draft.value = { ...atReview, anonymize: true };
        const left = render(<SyncPage />);
        expect(screen.getByTestId('pii-classification-held').textContent).toContain(unread);
        // Left unticked, the run goes to the refusal that names the object.
        expect(sent()).not.toHaveProperty('acceptUnreadClassification');
        left.unmount();

        render(<SyncPage />);
        fireEvent.click(screen.getByTestId('pii-classification-accept'));
        expect((screen.getByTestId('pii-classification-accept') as HTMLInputElement).checked).toBe(
          true,
        );
        expect(sent().acceptUnreadClassification).toEqual([unread]);
      } finally {
        useAnonymizationModeStore.setState({ setting: undefined });
      }
    });

    it('says at Review that the run anonymizes, and that it copies as held only when unticked in the mode everything', () => {
      const atReview = {
        currentStep: 3,
        direction: 'source_to_target',
        mode: 'full',
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [upsertEntry],
        mappingsByObject: {},
        transforms: [],
      };
      useOrgStore.setState({ orgs: mockOrgs });
      try {
        useAnonymizationModeStore.setState({ setting: 'everything' });
        draft.value = atReview;
        const anonymizing = render(<SyncPage />);
        expect(screen.getByTestId('sync-review-anonymized').textContent).toContain(
          'Every field SandForge recognizes as personal is anonymized before it is written',
        );
        expect(screen.queryByTestId('sync-copied-as-held')).toBeNull();
        anonymizing.unmount();

        draft.value = { ...atReview, anonymize: false };
        const held = render(<SyncPage />);
        expect(screen.queryByTestId('sync-review-anonymized')).toBeNull();
        expect(screen.getByTestId('sync-copied-as-held')).toBeTruthy();
        held.unmount();

        useAnonymizationModeStore.setState({ setting: 'standard' });
        draft.value = atReview;
        render(<SyncPage />);
        expect(screen.queryByTestId('sync-review-anonymized')).toBeNull();
        expect(screen.queryByTestId('sync-copied-as-held')).toBeNull();
      } finally {
        useAnonymizationModeStore.setState({ setting: undefined });
      }
    });

    it('offers the files off by default, and their two caps once turned on', () => {
      draft.value = {
        currentStep: 0,
        direction: 'source_to_target',
        mode: 'full',
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [upsertEntry],
        mappingsByObject: {},
        transforms: [],
      };
      useOrgStore.setState({ orgs: mockOrgs });
      render(<SyncPage />);
      const toggle = screen.getByTestId('sync-files-toggle') as HTMLInputElement;
      expect(toggle.checked).toBe(false);
      expect(screen.queryByTestId('sync-files-max-file')).toBeNull();

      fireEvent.click(toggle);

      expect((screen.getByTestId('sync-files-max-file') as HTMLInputElement).value).toBe('10');
      expect((screen.getByTestId('sync-files-max-run') as HTMLInputElement).value).toBe('100');
      expect(screen.getByText(/never as a second file/)).toBeDefined();
    });

    describe('files of records it anonymizes', () => {
      const withFiles = {
        direction: 'source_to_target',
        mode: 'full',
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [upsertEntry],
        mappingsByObject: {},
        transforms: [],
        anonymize: true,
        files: { maxFileSizeMB: 10, maxRunMB: 100 },
      };

      it('holds Run and Simulate until the files are accepted as they are, says why, and offers the box', () => {
        useOrgStore.setState({ orgs: mockOrgs });
        draft.value = { ...withFiles, currentStep: 4 };
        render(<SyncPage />);

        const why = screen.getByTestId('sync-files-as-is-needed');
        expect(why.textContent).toContain('accept under Options that the files are copied');
        const run = screen.getByTestId('sync-run') as HTMLButtonElement;
        expect(run.disabled).toBe(true);
        expect(run.getAttribute('aria-describedby')).toContain(why.id);
        expect(screen.getByTestId('sync-simulate').getAttribute('aria-describedby')).toContain(
          why.id,
        );

        fireEvent.click(screen.getByTestId('sync-files-as-is-open'));
        expect(screen.getByTestId('sync-files-as-is').textContent).toContain(
          'its content and its name are copied as the source holds them',
        );
        const accept = screen.getByTestId('sync-files-as-is-accept') as HTMLInputElement;
        expect(accept.checked).toBe(false);
        fireEvent.click(accept);
        expect(accept.checked).toBe(true);
      });

      it('sends the acceptance with the configuration it runs', () => {
        useOrgStore.setState({ orgs: mockOrgs });
        draft.value = {
          ...withFiles,
          currentStep: 4,
          files: { maxFileSizeMB: 10, maxRunMB: 100, acceptedAsIs: true },
        };
        const { rerender } = render(<SyncPage />);
        expect(screen.queryByTestId('sync-files-as-is-needed')).toBeNull();

        fireEvent.click(screen.getByTestId('sync-files-save'));
        const saved = (mockSaveConfigMutate.mock.calls[0][0] as { config: { id: string } }).config;
        mockSaveConfigMutationState.data = { success: true, id: saved.id };
        rerender(<SyncPage />);
        fireEvent.click(screen.getByTestId('sync-run'));

        expect(
          (mockExecuteMutate.mock.calls[0][0] as { config: { files?: unknown } }).config.files,
        ).toEqual({ maxFileSizeMB: 10, maxRunMB: 100, acceptedAsIs: true });
      });

      it('asks nothing of the files when the run does not anonymize', () => {
        useOrgStore.setState({ orgs: mockOrgs });
        draft.value = { ...withFiles, currentStep: 0, anonymize: undefined };
        render(<SyncPage />);

        expect(screen.queryByTestId('sync-files-as-is')).toBeNull();
      });
    });

    it('says on the results how each object was read and what it deleted', () => {
      draft.value = {
        currentStep: 5,
        direction: 'source_to_target',
        mode: 'delta',
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [upsertEntry],
        mappingsByObject: {},
        transforms: [],
      };
      mockExecuteMutationState.data = {
        configId: 'cfg',
        operationId: 'op',
        status: 'success',
        objectResults: [
          {
            objectApiName: 'Account',
            operation: 'upsert',
            processed: 3,
            success: 3,
            failed: 0,
            skipped: 0,
            conflictCount: 0,
            errors: [],
            delta: {
              read: 'delta',
              since: '2026-10-13T09:00:00.000Z',
              changed: 3,
              deletionsChecked: true,
              deleted: 1,
              deleteFailed: 0,
              recorded: '2026-10-13T10:00:00.000Z',
            },
          },
        ],
        totalProcessed: 3,
        totalSuccess: 3,
        totalFailed: 0,
        totalSkipped: 0,
        duration: 1,
        timestamp: '2026-10-13T10:00:01.000Z',
      };
      useOrgStore.setState({ orgs: mockOrgs });
      render(<SyncPage />);

      const line = screen.getByTestId('sync-result-delta-Account').textContent ?? '';
      expect(line).toMatch(/^Delta since 2026-10-13 \d\d:00:00 · 3 changed · 1 deleted/);
      expect(line).toContain('The next run reads the changes since');
    });

    it('says under an object whose deletions were not carried the notes its line sends to', async () => {
      draft.value = {
        currentStep: 5,
        direction: 'source_to_target',
        mode: 'delta',
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [upsertEntry],
        mappingsByObject: {},
        transforms: [],
      };
      const why = 'The records the source deleted of Account could not be read.';
      mockExecuteMutationState.data = {
        configId: 'cfg',
        operationId: 'op',
        status: 'partial',
        objectResults: [
          {
            objectApiName: 'Account',
            operation: 'upsert',
            processed: 3,
            success: 3,
            failed: 0,
            skipped: 0,
            conflictCount: 0,
            errors: [why],
            delta: {
              read: 'delta',
              since: '2026-10-13T09:00:00.000Z',
              changed: 3,
              deletionsChecked: true,
              deleted: 0,
              deleteFailed: 0,
              deletionError: why,
            },
          },
        ],
        totalProcessed: 3,
        totalSuccess: 3,
        totalFailed: 0,
        totalSkipped: 0,
        duration: 1,
        timestamp: '2026-10-13T10:00:01.000Z',
      };
      useOrgStore.setState({ orgs: mockOrgs });
      render(<SyncPage />);

      const line = screen.getByTestId('sync-result-delta-Account');
      expect(line.textContent).toContain('the notes of this object say why');
      const notes = await screen.findByTestId('sync-result-notes-Account');
      expect(notes.textContent).toBe(why);
      expect(line.compareDocumentPosition(notes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.queryByTestId('sync-result-refusals')).toBeNull();
    });

    it('says on the results the prices read in a currency the target lacks, apart from the refusals', () => {
      // Taken out of the object's errors, where they read as refusals, they
      // are said as the history says them.
      draft.value = {
        currentStep: 5,
        direction: 'source_to_target',
        mode: 'full',
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [upsertEntry],
        mappingsByObject: {},
        transforms: [],
      };
      mockExecuteMutationState.data = {
        configId: 'cfg',
        operationId: 'op',
        status: 'success',
        objectResults: [
          {
            objectApiName: 'PricebookEntry',
            operation: 'insert',
            processed: 2,
            success: 2,
            failed: 0,
            skipped: 0,
            conflictCount: 0,
            errors: [],
            pricesSettled: [
              { from: 'GBP', to: 'USD', how: 'replaced', forLines: false, prices: 2 },
            ],
          },
        ],
        totalProcessed: 2,
        totalSuccess: 2,
        totalFailed: 0,
        totalSkipped: 0,
        duration: 1,
        timestamp: '2026-10-13T10:00:01.000Z',
      };
      useOrgStore.setState({ orgs: mockOrgs });
      render(<SyncPage />);

      expect(screen.getByTestId('results-price-currencies-row').textContent).toBe(
        "2 prices in GBP, replaced by the source org's own price in USD for the same product and " +
          'price book, and linked to its copy',
      );
      expect(screen.queryByTestId('sync-result-errors-PricebookEntry')).toBeNull();
    });

    it('says on the results the standard price book matched beside the price books, not among their refusals', () => {
      // A sentence among the price books' errors, it showed in red as a refusal.
      draft.value = {
        currentStep: 5,
        direction: 'source_to_target',
        mode: 'full',
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [upsertEntry],
        mappingsByObject: {},
        transforms: [],
      };
      mockExecuteMutationState.data = {
        configId: 'cfg',
        operationId: 'op',
        status: 'success',
        objectResults: [
          {
            objectApiName: 'Pricebook2',
            operation: 'insert',
            processed: 1,
            success: 1,
            failed: 0,
            skipped: 0,
            conflictCount: 0,
            errors: [],
            standardPricebookMatched: true,
          },
        ],
        totalProcessed: 1,
        totalSuccess: 1,
        totalFailed: 0,
        totalSkipped: 0,
        duration: 1,
        timestamp: '2026-10-13T10:00:01.000Z',
      };
      useOrgStore.setState({ orgs: mockOrgs });
      render(<SyncPage />);

      const line = screen.getByTestId('sync-result-pricebook-Pricebook2');
      expect(line.textContent).toBe(
        "Standard price book: matched to the target org's, never written.",
      );
      expect(line.closest('.text-status-error')).toBeNull();
      expect(screen.queryByTestId('sync-result-errors-Pricebook2')).toBeNull();
    });

    it('says partial for a run whose read of an object the bound cut, and on that object what it copied and how to copy the rest', () => {
      // The run wrote the 1,000 contacts it read of 3,000 and the page said
      // "Sync complete", with no word of the cut but a toast that closed itself.
      draft.value = {
        currentStep: 5,
        direction: 'source_to_target',
        mode: 'full',
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [upsertEntry],
        mappingsByObject: {},
        transforms: [],
      };
      const written = {
        operation: 'insert' as const,
        failed: 0,
        skipped: 0,
        conflictCount: 0,
        errors: [],
      };
      mockExecuteMutationState.data = {
        configId: 'cfg',
        operationId: 'op',
        status: 'partial',
        objectResults: [
          { ...written, objectApiName: 'Account', processed: 30, success: 30 },
          { ...written, objectApiName: 'Contact', processed: 1_000, success: 1_000 },
        ],
        totalProcessed: 1_030,
        totalSuccess: 1_030,
        totalFailed: 0,
        totalSkipped: 0,
        duration: 1,
        timestamp: '2026-11-17T10:00:01.000Z',
        readCap: 1_000,
        cutAtReadCap: ['Contact'],
      };
      useOrgStore.setState({ orgs: mockOrgs });
      render(<SyncPage />);

      expect(screen.getByTestId('sync-result').dataset.outcome).toBe('short');
      expect(screen.getByTestId('sync-result-short').textContent).toBe(
        '1 object is not whole in the target: a lookup, a field, a file or part of its records ' +
          'was left out. Its lines below say which.',
      );
      const line = screen.getByTestId('sync-result-read-cut-Contact');
      expect(line.textContent).toBe(
        'The read of the source org stopped at 1,000 records, the bound: this run copied part ' +
          'of this object. To copy the rest, raise sandforge.sync.maxRecordsPerObject (50,000 at ' +
          'most), or read it in slices with a filter on CreatedDate, one range per run. To copy a ' +
          'sample of the source that fits the target instead, use Forge with Depth ALL and ' +
          'Records per object set to A sample that fits the target.',
      );
      expect(screen.queryByTestId('sync-result-read-cut-Account')).toBeNull();
    });

    it('says on the results the emails and phone numbers neutralized, and the rows linked or written without their owner, in the panel’s words and not among the refusals', () => {
      // Every default Sync of contacts showed "1 × 12 email address(es) and
      // phone number(s) of Contact neutralized" in red, in English, under a
      // badge saying the sync was complete.
      draft.value = {
        currentStep: 5,
        direction: 'source_to_target',
        mode: 'full',
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [upsertEntry],
        mappingsByObject: {},
        transforms: [],
      };
      mockExecuteMutationState.data = {
        configId: 'cfg',
        operationId: 'op',
        status: 'success',
        objectResults: [
          {
            objectApiName: 'Contact',
            operation: 'insert',
            processed: 13,
            success: 12,
            failed: 0,
            skipped: 1,
            conflictCount: 0,
            errors: [],
            linkedToExisting: { records: 1 },
            lookupsLeftOut: [{ records: 12, fields: ['OwnerId'], reason: 'ownerRefusedEarlier' }],
          },
        ],
        totalProcessed: 13,
        totalSuccess: 12,
        totalFailed: 0,
        totalSkipped: 1,
        duration: 1,
        timestamp: '2026-10-21T10:00:01.000Z',
        contactPoints: {
          neutralized: true,
          fields: [{ objectApiName: 'Contact', field: 'Email', kind: 'email', values: 12 }],
          values: 12,
        },
      };
      useOrgStore.setState({ orgs: mockOrgs });
      render(<SyncPage />);

      expect(screen.getByTestId('forge-results-contact-points-row').textContent).toBe(
        'Contact.Email — 12 values',
      );
      const written = screen.getByTestId('sync-result-written-Contact');
      expect(screen.getByTestId('sync-result-written-Contact-linked').textContent).toBe(
        '1 record linked to a record the target org already holds, not written: the target ' +
          'refused it as a duplicate of that record, and what the run writes under it points there.',
      );
      expect(written.textContent).toContain('12 records written without OwnerId from the start');
      expect(written.closest('.text-status-error')).toBeNull();
      expect(screen.queryByTestId('sync-result-errors-Contact')).toBeNull();
    });
  });

  it('says on the results what an object left as an earlier run of the configuration copied it', () => {
    draft.value = {
      currentStep: 5,
      direction: 'source_to_target',
      mode: 'full',
      conflictStrategy: 'source_wins',
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
      objectEntries: [
        {
          objectApiName: 'Account',
          operation: 'insert',
          externalIdField: '',
          batchSize: 200,
          where: '',
        },
      ],
      mappingsByObject: {},
      transforms: [],
    };
    mockExecuteMutationState.data = {
      configId: 'cfg',
      operationId: 'op',
      status: 'success',
      objectResults: [
        {
          objectApiName: 'Account',
          operation: 'insert',
          processed: 1,
          success: 1,
          failed: 0,
          skipped: 2,
          conflictCount: 0,
          errors: [],
          alreadyCopied: 2,
          alreadyLinked: 1,
        },
      ],
      totalProcessed: 1,
      totalSuccess: 1,
      totalFailed: 0,
      totalSkipped: 2,
      duration: 1,
      timestamp: '2026-10-21T10:00:01.000Z',
      anonymization: { fields: {}, saltFingerprint: 'abc', saltSource: 'secretStorage' },
    };
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);

    // A run that anonymizes, reading past them, says they are not.
    expect(screen.getByTestId('sync-result-copied-Account').textContent).toContain(
      '2 records already copied by an earlier run of this configuration, left as they were. ' +
        "This run doesn't anonymize them",
    );
    expect(screen.getByTestId('sync-result-linked-Account').textContent).toBe(
      '1 record already linked by an earlier run of this configuration to a record the target held, left as it was.',
    );
    mockExecuteMutationState.data = null;
  });

  it('counts five steps, the one that starts the run named for its two buttons', () => {
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);
    const steps = screen.getByTestId('sync-step-indicator');
    expect(steps.textContent).toContain('Fields');
    expect(steps.textContent).toContain('Simulate & run');
    expect(steps.textContent).not.toContain('Field Mapping');
    expect(steps.textContent).not.toContain('Transforms');
    expect(steps.textContent).not.toContain('Execute');
    expect(within(steps).getAllByRole('button')).toHaveLength(5);
  });

  it('offers Quick Sync by one card, on the first step alone, saying what it does', () => {
    // Two stacked cards started the same flow under two names, "in 3 clicks",
    // and one of them stayed above Review and Results.
    useOrgStore.setState({ orgs: mockOrgs });
    const { unmount } = render(<SyncPage />);
    expect(screen.getAllByTestId('quick-sync-card')).toHaveLength(1);
    expect(screen.queryByTestId('guided-first-step-card')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Start Quick Sync' })).toHaveLength(1);
    expect(screen.getByTestId('quick-sync-card').textContent).toContain(
      'Copy chosen objects from one org to another in three screens; every record is inserted.',
    );
    unmount();

    for (const currentStep of [3, 5]) {
      draft.value = {
        currentStep,
        direction: 'source_to_target',
        mode: 'full',
        conflictStrategy: 'source_wins',
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        objectEntries: [],
        mappings: [],
        transforms: [],
      };
      const step = render(<SyncPage />);
      expect(screen.queryByTestId('quick-sync-card'), `step ${String(currentStep)}`).toBeNull();
      step.unmount();
    }
  });

  it('should display error from bridge hook', () => {
    mockObjectsQueryState = {
      data: null,
      loading: false,
      error: 'Sync failed',
      refetch: mockObjectsRefetch,
    };
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);

    expect(screen.getByTestId('sync-error')).toBeDefined();
    expect(screen.getByText('Sync failed')).toBeDefined();
  });

  describe('the objects to pick from, read in the source', () => {
    /** The first step reopened on its two orgs, with `objects` set already. */
    const draftWith = (objects: string[]): typeof draft.value => ({
      currentStep: 0,
      wizardSteps: 5,
      direction: 'source_to_target',
      mode: 'full',
      conflictStrategy: 'source_wins',
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
      objectEntries: objects.map((objectApiName) => ({
        objectApiName,
        operation: 'insert' as const,
        batchSize: 200,
      })),
      mappingsByObject: {},
      transforms: [],
    });
    const objectsRead = (state: { loading?: boolean; error?: string }): void => {
      mockObjectsQueryState = {
        data: null,
        loading: false,
        error: null,
        refetch: mockObjectsRefetch,
        ...state,
      };
    };

    it('says they are being read, beside their placeholder', () => {
      draft.value = draftWith([]);
      objectsRead({ loading: true });
      useOrgStore.setState({ orgs: mockOrgs });
      render(<SyncPage />);

      expect(screen.getByTestId('sync-objects-reading').textContent).toBe(
        `Reading the objects of ${mockOrgs[0].alias}…`,
      );
      expect(screen.getByTestId('sync-objects-skeleton')).toBeDefined();
    });

    it('says once why they could not be read, in place of an empty picker, and reads them again on Retry', () => {
      draft.value = draftWith([]);
      objectsRead({ error: 'ECONNRESET: the connection was closed' });
      useOrgStore.setState({ orgs: mockOrgs });
      render(<SyncPage />);

      expect(screen.getByTestId('sync-objects-error').textContent).toContain('ECONNRESET');
      expect(screen.queryByTestId('sync-error')).toBeNull();
      expect(screen.queryByTestId('object-set-editor')).toBeNull();
      mockObjectsRefetch.mockClear();
      fireEvent.click(screen.getByTestId('sync-objects-retry'));
      expect(mockObjectsRefetch).toHaveBeenCalledTimes(1);
    });

    it('keeps the objects already set on the page when the ones to add could not be read', () => {
      draft.value = draftWith(['Account']);
      objectsRead({ error: 'ECONNRESET: the connection was closed' });
      useOrgStore.setState({ orgs: mockOrgs });
      render(<SyncPage />);

      expect(screen.getByTestId('sync-objects-error')).toBeDefined();
      expect(screen.getByTestId('object-entry-Account')).toBeDefined();
    });

    // The set was gone from the page while they were read, with nothing said
    // of the objects the source picked instead does not hold.
    it('keeps the set when another source is picked, and names the objects it does not hold', () => {
      draft.value = draftWith(['Account', 'Asset', 'Order']);
      objectsRead({ loading: true });
      useOrgStore.setState({ orgs: mockOrgs });
      const { rerender } = render(<SyncPage />);
      expect(screen.getByTestId('object-entry-Asset')).toBeDefined();
      expect(screen.queryByTestId('sync-objects-skeleton')).toBeNull();
      expect(screen.queryByTestId('sync-not-in-source')).toBeNull();

      mockObjectsQueryState = {
        data: {
          objects: ['Account', 'Contact'],
          unwritable: [{ objectApiName: 'Order', why: 'notCreateable' }],
        },
        loading: false,
        error: null,
        refetch: mockObjectsRefetch,
      };
      rerender(<SyncPage />);
      // The target takes no Order, which the page says apart: the source holds it.
      expect(screen.getByTestId('sync-not-in-source').textContent).toContain(
        `${mockOrgs[0].alias} does not have these objects of the set, or its user may not read them: Asset.`,
      );
      expect(screen.getByTestId('object-entry-Asset')).toBeDefined();

      fireEvent.click(screen.getByTestId('sync-not-in-source-remove'));
      expect(screen.queryByTestId('object-entry-Asset')).toBeNull();
      expect(screen.getByTestId('object-entry-Account')).toBeDefined();
      expect(screen.getByTestId('object-entry-Order')).toBeDefined();
      expect(screen.queryByTestId('sync-not-in-source')).toBeNull();
    });
  });

  it('explains a refused run under the host’s message by the code it came with, in the page’s language', () => {
    // Shown by the host's words alone, the refusal of a run an earlier one
    // left part way said its way out in English only, whatever the language.
    mockExecuteMutationState = {
      ...mockExecuteMutationState,
      error:
        'An earlier run of this configuration into this org stopped part way. Nothing was written.',
      errorCode: 'SYNC_EARLIER_RUN_OPEN',
    };
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);

    const banner = screen.getByTestId('sync-error').textContent ?? '';
    expect(banner).toContain(
      'An earlier run of this configuration into this org stopped part way.',
    );
    expect(banner).toContain('“Runs the history does not list”, with “Sweep first” ticked');
  });

  it('offers four tabs: the saved configurations under Saved, and the conflicts real-time holds under Real-Time', () => {
    // Conflicts had a tab of its own that only real-time replication fed, and
    // the saved configurations sat under Schedules, after every schedule.
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);

    const tabs = within(screen.getByTestId('sync-tabs')).getAllByRole('tab');
    expect(tabs.map((tab) => tab.getAttribute('data-testid'))).toEqual([
      'tab-sync',
      'tab-history',
      'tab-schedules',
      'tab-realtime',
    ]);
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Sync', 'History', 'Saved', 'Real-Time']);

    fireEvent.click(screen.getByTestId('tab-realtime'));
    expect(screen.getByTestId('realtime-sync-panel')).toBeDefined();
    const conflicts = screen.getByTestId('sync-conflicts-section');
    expect(within(conflicts).getByRole('heading', { name: 'Conflicts' })).toBeDefined();
    expect(within(conflicts).getByTestId('conflict-list-panel')).toBeDefined();
  });

  it.each([
    ['history', 'tab-history'],
    ['schedules', 'tab-schedules'],
    ['realtime', 'tab-realtime'],
    // Conflicts is a section of Real-Time now: a page that asks for it lands there.
    ['conflicts', 'tab-realtime'],
  ] as const)('opens on the %s tab another page asked for', (syncTab, selected) => {
    useAppStore.setState({ navigationIntent: { route: 'sync', syncTab } });
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);

    expect(screen.getByTestId(selected).getAttribute('aria-selected')).toBe('true');
    expect(useAppStore.getState().navigationIntent).toBeNull();
  });

  it('walks its tabs with the arrows, one Tab stop, the focus following the selection', () => {
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);
    const sync = screen.getByTestId('tab-sync');
    expect(
      within(screen.getByTestId('sync-tabs'))
        .getAllByRole('tab')
        .filter((tab) => tab.tabIndex === 0),
    ).toEqual([sync]);
    sync.focus();
    fireEvent.keyDown(sync, { key: 'ArrowRight' });
    const history = screen.getByTestId('tab-history');
    expect(history.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(history);
    expect(screen.getByTestId('sync-history-panel')).toBeDefined();
    fireEvent.keyDown(history, { key: 'End' });
    expect(document.activeElement).toBe(screen.getByTestId('tab-realtime'));
  });

  it('holds the selected tab’s content in a panel the tab names and controls', () => {
    // The bar had the arrows of the tab pattern and no tabpanel: a screen
    // reader announced tabs that controlled nothing.
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);

    const panelOf = (tabId: string) => {
      const tab = screen.getByTestId(tabId);
      const panel = screen.getByRole('tabpanel');
      return {
        controls: tab.getAttribute('aria-controls') === panel.id,
        labelledBy: panel.getAttribute('aria-labelledby') === tab.id,
        named: panel.getAttribute('aria-labelledby') !== null,
      };
    };
    expect(panelOf('tab-sync')).toEqual({ controls: true, labelledBy: true, named: true });
    expect(within(screen.getByRole('tabpanel')).getByTestId('sync-wizard')).toBeDefined();

    fireEvent.click(screen.getByTestId('tab-history'));
    expect(panelOf('tab-history')).toEqual({ controls: true, labelledBy: true, named: true });
    expect(within(screen.getByRole('tabpanel')).getByTestId('sync-history-panel')).toBeDefined();
    // A tab not selected names no panel: none of its own is drawn.
    expect(screen.getByTestId('tab-sync').getAttribute('aria-controls')).toBeNull();
  });

  it('counts the changes held for a decision on the Real-Time tab, which lists them under Conflicts', () => {
    const conflict: UIConflict = {
      id: 'Account:001:1',
      objectApiName: 'Account',
      recordId: '001',
      conflictType: 'edit/edit',
      sourceValues: { Name: 'Source' },
      targetValues: { Name: 'Target' },
      conflictFields: ['Name'],
      timestamp: '2026-03-27T00:00:00Z',
      resolved: false,
    };
    useConflictStore.setState({ conflicts: [conflict] });
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);

    expect(
      within(screen.getByTestId('tab-realtime')).getByTestId('conflict-count-badge').textContent,
    ).toBe('1');
    fireEvent.click(screen.getByTestId('tab-realtime'));
    expect(
      within(screen.getByTestId('sync-conflicts-section')).getByTestId('conflict-list-panel'),
    ).toBeDefined();
  });

  it('opens the decision on the conflict clicked once its panel is folded', async () => {
    const conflictOn = (recordId: string): UIConflict => ({
      id: `Account:${recordId}:1`,
      objectApiName: 'Account',
      recordId,
      conflictType: 'edit/edit',
      sourceValues: { Name: 'Source' },
      targetValues: { Name: 'Target' },
      conflictFields: ['Name'],
      timestamp: '2026-03-27T00:00:00Z',
      resolved: false,
    });
    useConflictStore.setState({ conflicts: [conflictOn('001'), conflictOn('002')] });
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);
    fireEvent.click(screen.getByTestId('tab-realtime'));
    const section = within(screen.getByTestId('sync-conflicts-section'));
    fireEvent.click(section.getByRole('button', { name: 'Collapse right panel' }));
    expect(section.getByTestId('splitview-right').hidden).toBe(true);

    fireEvent.click(section.getByText('002'));
    expect(section.getByTestId('splitview-right').hidden).toBe(false);
    expect(await section.findByTestId('conflict-resolution-panel')).toBeDefined();
  });

  it('forgets the values picked on a conflict held again, its record edited in the target since', async () => {
    const conflict: UIConflict = {
      id: 'Account:001:1',
      objectApiName: 'Account',
      recordId: '001',
      conflictType: 'edit/edit',
      sourceValues: { Name: 'Source' },
      targetValues: { Name: 'Target' },
      conflictFields: ['Name'],
      timestamp: '2026-03-27T00:00:00Z',
      resolved: false,
    };
    useConflictStore.setState({ conflicts: [conflict], selectedConflictId: conflict.id });
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);
    fireEvent.click(screen.getByTestId('tab-realtime'));
    fireEvent.click(await screen.findByTestId('pick-target-Name'));
    expect(screen.getByTestId('apply-resolution-btn')).toHaveProperty('disabled', false);

    act(() => {
      useConflictStore.getState().addConflict({
        ...conflict,
        targetValues: { Name: 'Typed since' },
        timestamp: '2026-03-27T00:05:00Z',
      });
    });

    await vi.waitFor(() => {
      expect(screen.getByTestId('field-resolution-Name').textContent).toContain('Typed since');
    });
    expect(screen.getByTestId('apply-resolution-btn')).toHaveProperty('disabled', true);
  });

  it('announces a history export whose save is answered after the History tab is left', () => {
    // The export's content and the save dialog's answer both come back as host
    // messages. Subscribed from the History panel, they were lost as soon as
    // the user switched tab and the panel unmounted: the file was written and
    // nothing said so.
    useOrgStore.setState({ orgs: mockOrgs });
    useSyncHistoryStore.setState({ entries: [historyEntry], loading: false, pendingSaveId: null });
    useNotificationStore.setState({ notifications: [] });
    render(<SyncPage />);

    fireEvent.click(screen.getByTestId('tab-history'));
    fireEvent.click(screen.getByTestId('export-csv-btn'));
    fireEvent.click(screen.getByTestId('tab-sync'));
    expect(screen.queryByTestId('sync-history-panel')).toBeNull();
    mockVSCodeApi.postMessage.mockClear();

    fromHost({
      id: 'host-export',
      type: 'sync:history:export:response',
      payload: { data: 'id\n1', format: 'csv' },
    });

    const save = mockVSCodeApi.postMessage.mock.calls
      .map((call) => (call[0] as { payload: { id: string; type: string } }).payload)
      .find((message) => message.type === 'file:save');
    expect(save).toBeDefined();

    fromHost({
      id: 'host-save',
      type: 'file:save:response',
      correlationId: save?.id,
      payload: { status: 'saved', path: '/home/user/sync-history.csv' },
    });

    const [notification] = useNotificationStore.getState().notifications;
    expect(notification?.level).toBe('success');
    expect(notification?.message).toContain('/home/user/sync-history.csv');
  });

  it('keeps the length typed into a truncate rule', () => {
    // TransformBuilder's settings were wired to a no-op, so the boxes cleared
    // themselves on every keystroke and the rule went out with no length.
    draft.value = {
      currentStep: 2,
      direction: 'source_to_target',
      mode: 'full',
      conflictStrategy: 'source_wins',
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
      objectEntries: [],
      mappings: [],
      transforms: [{ type: 'truncate', config: {} }],
    };
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);

    const length = within(screen.getByTestId('transform-0')).getByLabelText(
      'Characters kept',
    ) as HTMLInputElement;
    fireEvent.change(length, { target: { value: '5' } });

    expect(length.value).toBe('5');
  });

  it('empties the truncate box as soon as its text stops being a whole number', () => {
    // The box reads back the length held in the rule, and only digits make a
    // length: a '.' keystroke drops the setting, and the box goes with it.
    draft.value = {
      currentStep: 2,
      direction: 'source_to_target',
      mode: 'full',
      conflictStrategy: 'source_wins',
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
      objectEntries: [],
      mappings: [],
      transforms: [{ type: 'truncate', config: {} }],
    };
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);

    const length = within(screen.getByTestId('transform-0')).getByLabelText(
      'Characters kept',
    ) as HTMLInputElement;
    fireEvent.change(length, { target: { value: '5' } });
    fireEvent.change(length, { target: { value: '5.' } });

    expect(length.value).toBe('');
  });

  it('keeps Simulate and Run off while a rule names no field, says why, and runs once its field is picked', () => {
    // A draft left before rules named a field: its Uppercase ran on every
    // field of every record, and upper-cased the RecordTypeId with the name.
    draft.value = {
      currentStep: 4,
      direction: 'source_to_target',
      mode: 'full',
      conflictStrategy: 'source_wins',
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
      objectEntries: [
        { objectApiName: 'Account', operation: 'insert', externalIdField: '', batchSize: 200 },
      ],
      mappingsByObject: {},
      transforms: [{ type: 'uppercase', config: {} }],
    };
    mockFieldsMutationState.data = {
      objectApiName: 'Account',
      sourceFields: [],
      targetFields: [
        { apiName: 'Name', label: 'Account Name', type: 'string' },
        { apiName: 'RecordTypeId', label: 'Record Type ID', type: 'reference' },
      ],
    };
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);

    const run = screen.getByTestId('sync-run') as HTMLButtonElement;
    const simulate = screen.getByTestId('sync-simulate') as HTMLButtonElement;
    const why = screen.getByTestId('sync-transforms-need-field');
    expect(why.textContent).toBe(
      'A transform rule names no field: pick its field in the Fields step. Simulate and ' +
        'Run the sync stay off until then, as such a rule would change every field of every record.',
    );
    expect(run.disabled).toBe(true);
    expect(simulate.disabled).toBe(true);
    expect(run.getAttribute('aria-describedby')).toBe(why.id);
    fireEvent.click(run);
    fireEvent.click(simulate);
    expect(mockExecuteMutate).not.toHaveBeenCalled();
    expect(mockSimulateMutate).not.toHaveBeenCalled();

    // Its row, on the Transforms step, has the field to pick: a text one.
    fireEvent.click(screen.getByTestId('sync-transforms-pick-field'));
    const picker = within(screen.getByTestId('transform-0')).getByLabelText('Field for Uppercase');
    expect(
      [...(picker as HTMLSelectElement).options].filter((o) => !o.disabled).map((o) => o.value),
    ).toEqual(['Name']);
    fireEvent.change(picker, { target: { value: 'Name' } });
    expect(screen.getByTestId('transform-0-field').textContent).toBe('Name');
    expect(screen.queryByTestId('transform-needs-field')).toBeNull();

    fireEvent.click(screen.getByTestId('sync-wizard-next'));
    fireEvent.click(screen.getByTestId('sync-wizard-next'));
    expect(screen.queryByTestId('sync-transforms-need-field')).toBeNull();
    fireEvent.click(screen.getByTestId('sync-run'));
    const sent = mockExecuteMutate.mock.calls[0][0] as {
      config: { objects: Array<{ transformRules: unknown[] }> };
    };
    expect(sent.config.objects[0].transformRules).toEqual([
      { type: 'uppercase', field: 'Name', config: {} },
    ]);
  });

  it('offers only the conflict strategies the resolver acts on, never manual', () => {
    // 'manual' resolved to the source values and wrote them, exactly like
    // source wins: the option named a review the page never showed.
    draft.value = {
      currentStep: 0,
      direction: 'source_to_target',
      mode: 'full',
      conflictStrategy: 'source_wins',
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
      objectEntries: [
        { objectApiName: 'Account', operation: 'update', externalIdField: '', batchSize: 200 },
      ],
      mappingsByObject: {},
      transforms: [],
    };
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);

    const strategy = screen.getByLabelText(
      'When the target already holds the record',
    ) as HTMLSelectElement;
    expect(Array.from(strategy.options).map((o) => o.value)).toEqual([
      'source_wins',
      'target_wins',
      'newest_wins',
      'merge',
    ]);
  });

  it('lists on Review what each object does, in the order the run writes them', () => {
    draft.value = {
      currentStep: 3,
      direction: 'source_to_target',
      mode: 'full',
      conflictStrategy: 'source_wins',
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
      objectEntries: [
        {
          objectApiName: 'Case',
          operation: 'insert',
          externalIdField: '',
          batchSize: 200,
          where: '',
        },
        {
          objectApiName: 'Contact',
          operation: 'insert',
          externalIdField: '',
          batchSize: 200,
          where: '',
        },
      ],
      mappingsByObject: {},
      transforms: [],
    };
    writeOrderAnswer.value = {
      order: {
        objects: ['Contact', 'Case'],
        moved: [{ objectApiName: 'Case', after: 'Contact', field: 'ContactId' }],
        cycles: [],
      },
    };
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);

    const objects = within(screen.getByTestId('sync-review-objects')).getAllByRole('listitem');
    expect(objects.map((li) => li.getAttribute('data-testid'))).toEqual([
      'sync-review-object-Contact',
      'sync-review-object-Case',
    ]);
    expect(objects[1].textContent).toContain('Written after Contact, which its ContactId names.');
    expect(screen.getByTestId('sync-review-inserts').textContent).toContain('Not saved');
    writeOrderAnswer.value = null;
  });

  it('saves the reviewed configuration under the two orgs it runs between', () => {
    // A schedule runs a *saved* configuration by id. With nothing able to save
    // one, the schedule builder had no configuration to offer and the
    // persistence routes answered nobody.
    draft.value = {
      currentStep: 3,
      direction: 'source_to_target',
      mode: 'full',
      conflictStrategy: 'newest_wins',
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
      objectEntries: [
        {
          objectApiName: 'Account',
          operation: 'upsert',
          externalIdField: 'Id',
          batchSize: 200,
          where: '',
        },
      ],
      mappings: [],
      transforms: [],
    };
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);

    fireEvent.click(screen.getByTestId('sync-save-config'));

    expect(mockSaveConfigMutate).toHaveBeenCalledTimes(1);
    const config = (mockSaveConfigMutate.mock.calls[0][0] as { config: Record<string, unknown> })
      .config;
    expect(config.name).toBe('dev1 → dev2');
    expect(config.sourceOrgId).toBe('org-1');
    expect(config.targetOrgId).toBe('org-2');
    expect(config.conflictStrategy).toBe('newest_wins');
    expect((config.objects as Array<{ objectApiName: string }>)[0].objectApiName).toBe('Account');
  });

  it('offers no save while the configuration has no target org', () => {
    draft.value = {
      currentStep: 3,
      direction: 'source_to_target',
      mode: 'full',
      conflictStrategy: 'source_wins',
      sourceOrgId: 'org-1',
      targetOrgId: '',
      objectEntries: [],
      mappings: [],
      transforms: [],
    };
    useOrgStore.setState({ orgs: mockOrgs });
    render(<SyncPage />);

    const save = screen.getByTestId('sync-save-config') as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    expect(mockSaveConfigMutate).not.toHaveBeenCalled();
  });

  it('says the configuration was saved once the host confirms it', () => {
    draft.value = {
      currentStep: 3,
      direction: 'source_to_target',
      mode: 'full',
      conflictStrategy: 'source_wins',
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
      objectEntries: [],
      mappings: [],
      transforms: [],
    };
    useOrgStore.setState({ orgs: mockOrgs });
    const { rerender } = render(<SyncPage />);
    expect(screen.queryByTestId('sync-config-saved')).toBeNull();

    fireEvent.click(screen.getByTestId('sync-save-config'));
    const saved = (mockSaveConfigMutate.mock.calls[0][0] as { config: { id: string } }).config;
    mockSaveConfigMutationState.data = { success: true, id: saved.id };
    rerender(<SyncPage />);

    expect(screen.getByTestId('sync-config-saved').textContent).toContain('saved');
  });

  it('saves a changed configuration under a new id, and no longer says it is saved', () => {
    // A schedule runs whatever is stored under its configuration id. Saving a
    // different pair or strategy under the id already saved would silently
    // point that schedule at the new target.
    draft.value = {
      currentStep: 3,
      direction: 'source_to_target',
      mode: 'full',
      conflictStrategy: 'source_wins',
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
      objectEntries: [
        {
          objectApiName: 'Account',
          operation: 'upsert',
          externalIdField: 'Id',
          batchSize: 200,
          where: '',
        },
      ],
      mappings: [],
      transforms: [],
    };
    useOrgStore.setState({ orgs: mockOrgs });
    const { rerender } = render(<SyncPage />);

    fireEvent.click(screen.getByTestId('sync-save-config'));
    const first = (mockSaveConfigMutate.mock.calls[0][0] as { config: { id: string } }).config;
    mockSaveConfigMutationState.data = { success: true, id: first.id };
    rerender(<SyncPage />);
    expect(screen.getByTestId('sync-config-saved')).toBeDefined();

    // Saving the same configuration again keeps its id.
    fireEvent.click(screen.getByTestId('sync-save-config'));
    const again = (mockSaveConfigMutate.mock.calls[1][0] as { config: { id: string } }).config;
    expect(again.id).toBe(first.id);

    // Back to the first step, another strategy, forward to the review again.
    for (let i = 0; i < 2; i++) fireEvent.click(screen.getByTestId('sync-wizard-back'));
    fireEvent.change(screen.getByLabelText('When the target already holds the record'), {
      target: { value: 'target_wins' },
    });
    for (let i = 0; i < 2; i++) fireEvent.click(screen.getByTestId('sync-wizard-next'));
    expect(screen.getByTestId('sync-save-config')).toBeDefined();
    expect(screen.queryByTestId('sync-config-saved')).toBeNull();

    // Said on Review as the first step asks it.
    expect(screen.getByTestId('sync-review-held-records').textContent).toBe(
      "When the target already holds the record: Keep the target's values.",
    );
    fireEvent.click(screen.getByTestId('sync-save-config'));
    const changed = (
      mockSaveConfigMutate.mock.calls[2][0] as {
        config: { id: string; conflictStrategy: string; direction: string };
      }
    ).config;
    // Kept by the read of the target's records a bidirectional run makes first.
    expect(changed.conflictStrategy).toBe('target_wins');
    expect(changed.direction).toBe('bidirectional');
    expect(changed.id).not.toBe(first.id);
  });
});

describe('SyncPage execute step for assistive technology', () => {
  beforeEach(() => {
    useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: null });
    draft.value = {
      currentStep: 4,
      direction: 'source_to_target',
      mode: 'full',
      conflictStrategy: 'source_wins',
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
      objectEntries: [],
      mappings: [],
      transforms: [],
    };
  });

  describe('while a run is underway', () => {
    const idle = mockExecuteMutationState;

    beforeEach(() => {
      const running = { ...idle, loading: true, requestId: 'sync-run-1' };
      mockExecuteMutationState = running;
    });
    afterEach(() => {
      mockExecuteMutationState = idle;
      vi.useRealTimers();
    });

    /** The host reports the run's progress, keyed by the request that started it. */
    function progress(percentage: number): void {
      fromHost({
        type: 'operation:progress',
        id: `progress-${percentage}`,
        payload: {
          operationId: 'sync-run-1',
          percentage,
          processedRecords: percentage,
          totalRecords: 100,
          currentStep: '',
        },
      });
    }

    it('announces the run progress in a polite status region', () => {
      vi.useFakeTimers();
      render(<SyncPage />);
      const region = screen.getByTestId('sync-progress-status');
      expect(region.getAttribute('role')).toBe('status');
      expect(region.getAttribute('aria-live')).toBe('polite');
      expect(region.textContent).toBe('Sync progress: 0%');

      progress(40);
      act(() => {
        vi.advanceTimersByTime(5000);
      });
      expect(region.textContent).toBe('Sync progress: 40%');
    });

    it('says 100% as soon as the run reaches it, without waiting for the interval', () => {
      vi.useFakeTimers();
      render(<SyncPage />);
      const region = screen.getByTestId('sync-progress-status');
      progress(40);
      // Mid-run values wait for the interval.
      expect(region.textContent).toBe('Sync progress: 0%');

      progress(100);
      expect(region.textContent).toBe('Sync progress: 100%');
    });

    it('says where a run that stopped short ended, as soon as it stops', () => {
      vi.useFakeTimers();
      const { rerender } = render(<SyncPage />);
      const region = screen.getByTestId('sync-progress-status');
      progress(40);
      act(() => {
        vi.advanceTimersByTime(5000);
      });
      expect(region.textContent).toBe('Sync progress: 40%');

      // Mid-run values wait for the interval.
      progress(70);
      expect(region.textContent).toBe('Sync progress: 40%');

      // The run stops short of 100%: the last word follows at once, with no timer.
      mockExecuteMutationState = { ...mockExecuteMutationState, loading: false };
      rerender(<SyncPage />);
      // The wizard's step button shares the testid: the panel is the div.
      const panel = screen
        .getAllByTestId('sync-step-execute')
        .find((element) => element.tagName === 'DIV') as HTMLElement;
      const bar = within(panel).getByRole('progressbar');
      expect(region.textContent).toBe(`Sync progress: ${bar.getAttribute('aria-valuenow') ?? ''}%`);
      expect(region.textContent).not.toBe('Sync progress: 40%');
    });

    it('keeps a single progress announcement when the run is partitioned', () => {
      useGrappeStore.getState().start('op-1', 4, 6000);
      try {
        render(<SyncPage />);
        expect(screen.getByTestId('grappe-panel')).toBeDefined();
        expect(screen.queryByTestId('grappe-progress-status')).toBeNull();
        expect(screen.getByTestId('sync-progress-status')).toBeDefined();
      } finally {
        useGrappeStore.getState().reset();
      }
    });
  });

  describe('once a run a cancel stopped answers', () => {
    const idle = mockExecuteMutationState;
    afterEach(() => {
      mockExecuteMutationState = idle;
    });

    it('says on the results what the run muted of the target’s automation', () => {
      mockExecuteMutationState = {
        ...idle,
        data: {
          ...historyEntry.result,
          mutedAutomation: {
            state: 'muted',
            assigned: ['Data_Load'],
            held: [],
            permissions: ['Load_Data'],
            silenced: [],
            stillRan: [],
            released: true,
          },
        },
      };
      render(<SyncPage />);

      expect(screen.getByTestId('sync-result-muted-said').textContent).toMatch(
        /^Data_Load was assigned to the user the run wrote as in /,
      );
    });

    it('calls it cancelled on the results step, not partial', () => {
      mockExecuteMutationState = {
        ...idle,
        data: {
          ...historyEntry.result,
          status: 'partial',
          cancelled: true,
          error: 'Cancelled before Contact was synced.',
        },
      };
      render(<SyncPage />);

      expect(screen.getByTestId('sync-result-sentence').textContent).toMatch(
        /^Stopped after syncing \d+ records? into /,
      );
      expect(screen.getByTestId('sync-result').dataset.outcome).toBe('short');
    });
  });
});

describe('SyncPage simulation, pause and cancel', () => {
  const idleExecute = mockExecuteMutationState;
  const idleSimulate = mockSimulateMutationState;

  /** A draft on the execute step, two orgs and one object picked. */
  const onExecuteStep = (): Record<string, unknown> => ({
    currentStep: 4,
    direction: 'source_to_target',
    mode: 'full',
    conflictStrategy: 'source_wins',
    sourceOrgId: 'org-1',
    targetOrgId: 'org-2',
    objectEntries: [
      { objectApiName: 'Account', operation: 'insert', externalIdField: '', batchSize: 200 },
    ],
    mappingsByObject: {},
    transforms: [],
  });

  beforeEach(() => {
    useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: null });
    draft.value = onExecuteStep();
    mockExecuteMutate.mockClear();
    mockSimulateMutate.mockClear();
  });
  afterEach(() => {
    mockExecuteMutationState = idleExecute;
    mockSimulateMutationState = idleSimulate;
  });

  it('offers to simulate before running, and a simulation is not a run', () => {
    render(<SyncPage />);

    fireEvent.click(screen.getByTestId('sync-simulate'));

    expect(mockSimulateMutate).toHaveBeenCalledTimes(1);
    expect(mockExecuteMutate).not.toHaveBeenCalled();
    // Nothing to show on the results step until one of them answers.
    expect(screen.getByTestId('sync-wizard-next').getAttribute('aria-disabled')).toBe('true');
  });

  it('starts the run from the step that shows its progress', () => {
    render(<SyncPage />);

    fireEvent.click(screen.getByTestId('sync-run'));

    expect(mockExecuteMutate).toHaveBeenCalledTimes(1);
    expect(mockSimulateMutate).not.toHaveBeenCalled();
  });

  it('offers pause and cancel on the page while the run writes', () => {
    mockExecuteMutationState = { ...idleExecute, loading: true, requestId: 'sync-run-1' } as never;

    render(<SyncPage />);

    expect(screen.getByTestId('sync-run-controls')).toBeDefined();
    expect(screen.getByTestId('sync-pause')).toBeDefined();
    expect(screen.getByTestId('sync-cancel').textContent).toBe('Stop the run');
    // No second run while this one goes.
    expect(screen.queryByTestId('sync-run')).toBeNull();
    expect(screen.queryByTestId('sync-simulate')).toBeNull();
  });

  it('tells the controls of the run once the extension has begun it, and not when it begins another', () => {
    mockExecuteMutationState = { ...idleExecute, loading: true, requestId: 'sync-run-1' } as never;
    const began = (operationId: string) =>
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              id: `started-${operationId}`,
              type: 'operation:started',
              timestamp: 1,
              payload: { operationId, module: 'sync', description: 'Sync 1 object(s)' },
            },
          }),
        );
      });
    render(<SyncPage />);
    expect(runControlsGiven.began).toBe(false);

    began('sync-run-other');
    expect(runControlsGiven.began).toBe(false);
    began('sync-run-1');
    expect(runControlsGiven.began).toBe(true);
  });

  it('keeps the run’s own configuration on screen while it writes: Back waits for it', () => {
    mockExecuteMutationState = { ...idleExecute, loading: true, requestId: 'sync-run-1' } as never;
    render(<SyncPage />);

    const back = screen.getByTestId('sync-wizard-back');
    expect(back.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(back);
    expect(screen.getByTestId('sync-run-controls')).toBeDefined();
    expect(
      screen.getAllByTestId('sync-step-execute').some((element) => element.tagName === 'DIV'),
    ).toBe(true);
  });

  it('offers only a stop while a simulation reads', () => {
    mockSimulateMutationState = { ...idleSimulate, loading: true, requestId: 'sync-sim-1' };

    render(<SyncPage />);

    expect(screen.queryByTestId('sync-pause')).toBeNull();
    expect(screen.getByTestId('sync-cancel').textContent).toBe('Stop the simulation');
    expect(screen.getByText('Simulating...')).toBeDefined();
  });

  it('keeps the keyboard on the progress of the run it starts, then on the sentence that says how it ended', () => {
    const { rerender } = render(<SyncPage />);
    pressFromTheKeyboard(screen.getByTestId('sync-run'));
    mockExecuteMutationState = { ...idleExecute, loading: true, requestId: 'sync-run-1' } as never;
    rerender(<SyncPage />);
    expect(keyboardOn()).toBe('sync-run-progress');
    expect(screen.getByRole('group', { name: 'Syncing data...' })).toBe(document.activeElement);

    mockExecuteMutationState = { ...idleExecute, data: historyEntry.result } as never;
    rerender(<SyncPage />);
    expect(keyboardOn()).toBe('sync-result-sentence');
  });

  it('keeps the keyboard on the progress of a simulation, then on what it says a run would write', () => {
    const { rerender } = render(<SyncPage />);
    pressFromTheKeyboard(screen.getByTestId('sync-simulate'));
    mockSimulateMutationState = { ...idleSimulate, loading: true, requestId: 'sync-sim-1' };
    rerender(<SyncPage />);
    expect(screen.getByRole('group', { name: 'Simulating...' })).toBe(document.activeElement);

    mockSimulateMutationState = {
      ...idleSimulate,
      data: {
        configId: 'c',
        operationId: 'sync-sim-1',
        direction: 'source_to_target',
        conflictStrategy: 'source_wins',
        objects: [],
        duration: 3,
        timestamp: '2026-10-06T00:00:00.000Z',
      },
    };
    rerender(<SyncPage />);
    expect(keyboardOn()).toBe('sync-simulation-summary');
  });

  it('shows the results step in its simulation state once a simulation answers', () => {
    const { rerender } = render(<SyncPage />);
    fireEvent.click(screen.getByTestId('sync-simulate'));
    mockSimulateMutationState = {
      ...idleSimulate,
      data: {
        configId: 'c',
        operationId: 'sync-sim-1',
        direction: 'source_to_target',
        conflictStrategy: 'source_wins',
        objects: [
          {
            objectApiName: 'Account',
            operation: 'insert',
            read: 2,
            insert: 2,
            update: 0,
            delete: 0,
            skipped: 0,
            refused: 0,
            conflicts: 0,
            conflictFields: [],
            notes: [],
          },
        ],
        duration: 3,
        timestamp: '2026-10-06T00:00:00.000Z',
      },
    };
    rerender(<SyncPage />);

    expect(screen.getByTestId('sync-simulation-results')).toBeDefined();
    expect(screen.queryByTestId('sync-result-summary')).toBeNull();

    fireEvent.click(screen.getByTestId('sync-run-after-simulation'));
    expect(mockExecuteMutate).toHaveBeenCalledTimes(1);
  });

  it('says a draft that asked for manual review now keeps the target values', () => {
    draft.value = {
      ...onExecuteStep(),
      currentStep: 0,
      conflictStrategy: 'manual',
      objectEntries: [
        {
          objectApiName: 'Account',
          operation: 'upsert',
          externalIdField: 'Ext__c',
          batchSize: 200,
        },
      ],
    };

    render(<SyncPage />);

    const notice = screen.getByTestId('sync-strategy-notice');
    expect(notice.getAttribute('role')).toBe('status');
    expect(notice.textContent).toContain("It now keeps the target's values");
    expect(
      (screen.getByLabelText('When the target already holds the record') as HTMLSelectElement)
        .value,
    ).toBe('target_wins');

    fireEvent.click(screen.getByTestId('sync-strategy-notice-dismiss'));
    expect(screen.queryByTestId('sync-strategy-notice')).toBeNull();
  });
});

describe('SyncPage Open on a saved configuration', () => {
  const idleExecute = mockExecuteMutationState;

  /** A configuration as `sync:config:load` reads it back from the store. */
  const savedConfig = {
    id: 'cfg-saved',
    name: 'Nightly accounts',
    description: 'Saved from Migration',
    sourceOrgId: 'org-1',
    targetOrgId: 'org-2',
    direction: 'source_to_target',
    mode: 'full',
    conflictStrategy: 'source_wins',
    objects: [
      {
        objectApiName: 'Account',
        operation: 'insert',
        externalIdField: '',
        batchSize: 200,
        fieldMappings: [],
        // A transform of this object alone, which the wizard cannot show.
        transformRules: [{ type: 'prefix', config: { prefix: 'QA-' } }],
        excludedFields: [],
        addOnFields: [],
        insertOrder: 0,
      },
    ],
    enableRollback: false,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
  };

  beforeEach(() => {
    useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: null });
    draft.value = null;
    savedConfigList.value = [
      {
        id: 'cfg-saved',
        name: 'Nightly accounts',
        description: 'Saved from Migration',
        updatedAt: '2026-10-01T00:00:00.000Z',
      },
    ];
    mockExecuteMutate.mockClear();
    mockSimulateMutate.mockClear();
    mockLoadConfigMutate.mockClear();
    mockLoadConfigMutationState = {
      mutate: mockLoadConfigMutate,
      data: null,
      loading: false,
      error: null,
      reset: vi.fn(),
    };
  });
  afterEach(() => {
    mockExecuteMutationState = idleExecute;
    savedConfigList.value = [];
    openedConfigAnswer.value = null;
    openedConfigAnswer.asked = [];
  });

  /** Open the Saved tab and click Open on the saved configuration. */
  function openSaved(): ReturnType<typeof render> {
    const view = render(<SyncPage />);
    fireEvent.click(screen.getByTestId('tab-schedules'));
    fireEvent.click(screen.getByTestId('open-saved-config-cfg-saved'));
    return view;
  }

  /** Open it, then press Run the sync once it is read. */
  function runSaved(): ReturnType<typeof render> {
    openedConfigAnswer.value = { config: savedConfig };
    const view = openSaved();
    fireEvent.click(screen.getByTestId('sync-run'));
    return view;
  }

  it('opens it on Simulate & run, says what each of its objects does, and runs nothing until asked', () => {
    // Run now sent it to sync:execute at once: no simulation, no checkpoint
    // first, no mute, and nothing of what it did on screen.
    openedConfigAnswer.value = { config: savedConfig };
    const { rerender } = openSaved();

    expect(screen.getByTestId('tab-sync').getAttribute('aria-selected')).toBe('true');
    // The wizard's step button shares the testid: the panel is the div.
    expect(
      screen.getAllByTestId('sync-step-execute').some((element) => element.tagName === 'DIV'),
    ).toBe(true);
    expect(openedConfigAnswer.asked).toContainEqual({ id: 'cfg-saved' });
    expect(screen.getByTestId('sync-saved-run').textContent).toBe(
      'Saved configuration: Nightly accounts',
    );
    expect(screen.getByTestId('sync-review-object-Account')).toBeDefined();
    expect(mockLoadConfigMutate).not.toHaveBeenCalled();
    expect(mockExecuteMutate).not.toHaveBeenCalled();

    // Simulate sends it as saved, and writes nothing.
    fireEvent.click(screen.getByTestId('sync-simulate'));
    expect(mockLoadConfigMutate).toHaveBeenCalledWith({ id: 'cfg-saved' });
    mockLoadConfigMutationState = { ...mockLoadConfigMutationState, data: { config: savedConfig } };
    rerender(<SyncPage />);
    expect(mockSimulateMutate).toHaveBeenCalledWith({ config: savedConfig });
    expect(mockExecuteMutate).not.toHaveBeenCalled();
  });

  it('runs it as saved from there, on the request the wizard runs with', () => {
    const { rerender } = runSaved();

    expect(mockLoadConfigMutate).toHaveBeenCalledWith({ id: 'cfg-saved' });
    expect(mockExecuteMutate).not.toHaveBeenCalled();

    mockLoadConfigMutationState = { ...mockLoadConfigMutationState, data: { config: savedConfig } };
    rerender(<SyncPage />);

    // Exactly what was saved, on sync:execute: the host checks it and asks
    // Production Guard as it does for the wizard's own run.
    expect(mockExecuteMutate).toHaveBeenCalledTimes(1);
    expect(mockExecuteMutate).toHaveBeenCalledWith({ config: savedConfig });
    expect(mockSimulateMutate).not.toHaveBeenCalled();

    // Sent once per answer, however often the page renders.
    rerender(<SyncPage />);
    expect(mockExecuteMutate).toHaveBeenCalledTimes(1);
  });

  it('says which saved configuration the run on the execute step is', () => {
    const { rerender } = runSaved();
    mockLoadConfigMutationState = { ...mockLoadConfigMutationState, data: { config: savedConfig } };
    mockExecuteMutationState = { ...idleExecute, loading: true, requestId: 'sync-run-1' } as never;
    rerender(<SyncPage />);

    expect(screen.getByTestId('sync-saved-run').textContent).toMatch(
      /^Saved configuration: Nightly accounts$/,
    );
    // Its Pause and Cancel are the page's, as for the wizard's own run.
    expect(screen.getByTestId('sync-cancel')).toBeDefined();
  });

  it("offers no Run of the wizard's while the saved configuration is read back", () => {
    const { rerender } = runSaved();
    mockLoadConfigMutationState = { ...mockLoadConfigMutationState, loading: true };
    rerender(<SyncPage />);

    expect(screen.queryByTestId('sync-run')).toBeNull();
    expect(screen.queryByTestId('sync-simulate')).toBeNull();
    expect(screen.getByTestId('sync-saved-run').textContent).toMatch(
      /^Saved configuration: Nightly accounts$/,
    );
  });

  it('says the objects of the one opened that a run matches and never writes, and what it found', () => {
    const matching = {
      ...savedConfig,
      matched: [{ objectApiName: 'Pricebook2', matchKey: ['Name'] }],
    };
    openedConfigAnswer.value = { config: matching };
    openSaved();

    expect(screen.getByTestId('sync-review-matched-only-Pricebook2').textContent).toContain(
      'Matched on Name, never written',
    );
  });

  it('says a configuration that deletes deletes, above Run, which runs it there', () => {
    // Run now sent it to sync:execute at once: its delete fired on a sandbox
    // or a Developer Edition with no word of what it deleted.
    const deleting = {
      ...savedConfig,
      objects: [{ ...savedConfig.objects[0], operation: 'delete', transformRules: [] }],
    };
    openedConfigAnswer.value = { config: deleting };
    const { rerender } = openSaved();

    expect(mockExecuteMutate).not.toHaveBeenCalled();
    expect(screen.getByTestId('sync-review-object-Account').textContent).toBe(
      "Account — Delete by Id: the target record holding the source record's Id is deleted.",
    );

    fireEvent.click(screen.getByTestId('sync-run'));
    expect(mockLoadConfigMutate).toHaveBeenCalledTimes(1);
    mockLoadConfigMutationState = { ...mockLoadConfigMutationState, data: { config: deleting } };
    rerender(<SyncPage />);

    expect(mockExecuteMutate).toHaveBeenCalledTimes(1);
    expect(mockExecuteMutate).toHaveBeenCalledWith({ config: deleting });
  });

  it('runs nothing, and says so, when the configuration is no longer saved', () => {
    const { rerender } = runSaved();
    mockLoadConfigMutationState = { ...mockLoadConfigMutationState, data: { config: null } };
    rerender(<SyncPage />);

    expect(mockExecuteMutate).not.toHaveBeenCalled();
    expect(screen.getByTestId('sync-error').textContent).toContain(
      'This configuration is no longer saved: nothing was run.',
    );
  });

  describe('opened by Migration’s Open in Sync', () => {
    beforeEach(() => {
      useAppStore.setState({
        navigationIntent: {
          route: 'sync',
          sourceOrgId: 'org-1',
          targetOrgId: 'org-2',
          syncConfig: { id: 'cfg-saved', name: 'Nightly accounts' },
        },
      });
      mockSimulateMutationState = { ...mockSimulateMutationState, data: null, loading: false };
      openedConfigAnswer.value = null;
      openedConfigAnswer.asked = [];
    });

    /** The configuration saved, an object of it deleting in the target. */
    const deleting = {
      ...savedConfig,
      objects: [
        { ...savedConfig.objects[0], transformRules: [] },
        { ...savedConfig.objects[0], objectApiName: 'Case', operation: 'delete', insertOrder: 1 },
      ],
    };

    it('says what each of its objects does above Run, a delete among them, and holds Run until it has', () => {
      // It said its name alone, and Back to Review put it away: an imported
      // Delete was one click from its run, never shown.
      openedConfigAnswer.value = null;
      const { rerender } = render(<SyncPage />);

      expect(openedConfigAnswer.asked).toContainEqual({ id: 'cfg-saved' });
      expect(screen.queryByTestId('sync-review-objects')).toBeNull();
      expect((screen.getByTestId('sync-run') as HTMLButtonElement).disabled).toBe(true);
      expect((screen.getByTestId('sync-simulate') as HTMLButtonElement).disabled).toBe(true);
      const reading = screen.getByTestId('sync-opened-unread');
      expect(reading.textContent).toBe(
        'Reading the saved configuration, to say what each of its objects does before it runs…',
      );
      expect(screen.getByTestId('sync-run').getAttribute('aria-describedby')).toBe(reading.id);
      fireEvent.click(screen.getByTestId('sync-run'));
      expect(mockLoadConfigMutate).not.toHaveBeenCalled();

      openedConfigAnswer.value = { config: deleting };
      rerender(<SyncPage />);

      const review = screen.getByTestId('sync-review-objects');
      expect(within(review).getByTestId('sync-review-object-Case').textContent).toBe(
        "Case — Delete by Id: the target record holding the source record's Id is deleted.",
      );
      expect(within(review).getByTestId('sync-review-object-Account').textContent).toBe(
        'Account — Insert: each record read is created in the target.',
      );
      expect(screen.queryByTestId('sync-opened-unread')).toBeNull();
      const run = screen.getByTestId('sync-run') as HTMLButtonElement;
      expect(run.disabled).toBe(false);
      // What it does is said above the button that runs it.
      expect(review.compareDocumentPosition(run) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      fireEvent.click(run);
      expect(mockLoadConfigMutate).toHaveBeenCalledWith({ id: 'cfg-saved' });
    });

    it('takes no answer of another configuration for this one', () => {
      openedConfigAnswer.value = { config: { ...deleting, id: 'cfg-other' } };
      render(<SyncPage />);

      expect(screen.queryByTestId('sync-review-objects')).toBeNull();
      expect((screen.getByTestId('sync-run') as HTMLButtonElement).disabled).toBe(true);
    });

    it('says the configuration is no longer saved, and offers no Run of it', () => {
      openedConfigAnswer.value = { config: null };
      render(<SyncPage />);

      const gone = screen.getByTestId('sync-opened-unread');
      expect(gone.getAttribute('role')).toBe('alert');
      expect(gone.textContent).toBe('This configuration is no longer saved: nothing was run.');
      expect((screen.getByTestId('sync-run') as HTMLButtonElement).disabled).toBe(true);
    });

    it('lands on the execute step, the configuration named above its own Simulate and Run', () => {
      render(<SyncPage />);

      expect(screen.getByTestId('tab-sync').getAttribute('aria-selected')).toBe('true');
      expect(
        screen.getAllByTestId('sync-step-execute').some((element) => element.tagName === 'DIV'),
      ).toBe(true);
      expect(screen.getByTestId('sync-saved-run').textContent).toBe(
        'Saved configuration: Nightly accounts',
      );
      expect(screen.getByTestId('sync-simulate')).toBeDefined();
      expect(screen.getByTestId('sync-run')).toBeDefined();
      // Opening runs nothing.
      expect(mockLoadConfigMutate).not.toHaveBeenCalled();
      expect(mockExecuteMutate).not.toHaveBeenCalled();
    });

    it('simulates it with the mute its box asks for', () => {
      openedConfigAnswer.value = { config: savedConfig };
      const { rerender } = render(<SyncPage />);
      fireEvent.click(screen.getByTestId('sync-mute-toggle'));
      fireEvent.click(screen.getByTestId('sync-simulate'));
      mockLoadConfigMutationState = {
        ...mockLoadConfigMutationState,
        data: { config: savedConfig },
      };
      rerender(<SyncPage />);

      expect(mockSimulateMutate).toHaveBeenCalledWith({
        config: savedConfig,
        muteAutomation: true,
      });
      expect(mockExecuteMutate).not.toHaveBeenCalled();
    });

    it('simulates it as saved, and names it above what the simulation found', () => {
      openedConfigAnswer.value = { config: savedConfig };
      const { rerender } = render(<SyncPage />);

      fireEvent.click(screen.getByTestId('sync-simulate'));
      expect(mockLoadConfigMutate).toHaveBeenCalledWith({ id: 'cfg-saved' });
      mockLoadConfigMutationState = {
        ...mockLoadConfigMutationState,
        data: { config: savedConfig },
      };
      rerender(<SyncPage />);
      expect(mockSimulateMutate).toHaveBeenCalledWith({ config: savedConfig });
      expect(mockExecuteMutate).not.toHaveBeenCalled();

      mockSimulateMutationState = {
        ...mockSimulateMutationState,
        data: {
          configId: 'cfg-saved',
          operationId: 'sim-1',
          direction: 'source_to_target',
          conflictStrategy: 'source_wins',
          objects: [],
          duration: 1,
          timestamp: '2026-10-31T00:00:00.000Z',
        },
      };
      rerender(<SyncPage />);

      expect(
        screen.getAllByTestId('sync-step-results').some((element) => element.tagName === 'DIV'),
      ).toBe(true);
      expect(screen.getByTestId('sync-saved-run').textContent).toBe(
        'Saved configuration: Nightly accounts',
      );
    });
  });

  it('offers no Open while a run is under way on the page', () => {
    mockExecuteMutationState = { ...idleExecute, loading: true, requestId: 'sync-run-1' } as never;
    render(<SyncPage />);
    fireEvent.click(screen.getByTestId('tab-schedules'));

    expect(screen.getByTestId('open-saved-config-cfg-saved')).toHaveProperty('disabled', true);
  });

  it('offers SFDMU Import from Saved, which opens it', () => {
    render(<SyncPage />);
    fireEvent.click(screen.getByTestId('tab-schedules'));

    fireEvent.click(screen.getByTestId('sync-saved-sfdmu-btn'));

    expect(useAppStore.getState().currentRoute).toBe('migration');
  });

  it('keeps a Saved tab whose chunk could not be fetched to its tab, and the Sync tab works', () => {
    // The page's boundary caught it: the wizard and its draft went with it.
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    schedulesUnreadable.value = true;
    try {
      render(<SyncPage />);
      fireEvent.click(screen.getByTestId('tab-schedules'));

      expect(screen.getByTestId('sync-schedules-failed').textContent).toContain(
        'This part did not load',
      );
      fireEvent.click(screen.getByTestId('tab-sync'));
      expect(screen.queryByTestId('sync-schedules-failed')).toBeNull();
      expect(screen.getByTestId('tab-sync').getAttribute('aria-selected')).toBe('true');
    } finally {
      schedulesUnreadable.value = false;
    }
  });
});

/** The aliases the ribbon under the page's header names, source first. */
function headerAliases(): Array<string | null> {
  if (screen.queryByTestId('org-ribbon') === null) return [];
  return [
    screen.getByTestId('org-ribbon-source-name').textContent,
    screen.getByTestId('org-ribbon-target-name').textContent,
  ];
}

describe('SyncPage header while Quick Sync is open', () => {
  beforeEach(() => {
    useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: null });
    // The wizard's draft left on one pair...
    draft.value = {
      currentStep: 0,
      direction: 'source_to_target',
      mode: 'full',
      conflictStrategy: 'source_wins',
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
      objectEntries: [],
      mappings: [],
      transforms: [],
    };
    // ...and Quick Sync on its preview between the same orgs the other way.
    quickSyncPersisted.value = {
      quickSyncDraft: {
        sourceOrgId: 'org-2',
        targetOrgId: 'org-1',
        selectedObjects: ['Account'],
        parentObjects: [],
      },
      quickSyncStep: 'preview',
      quickSyncPreview: {
        objects: [
          {
            objectApiName: 'Account',
            recordCount: 12,
            estimatedApiCalls: 1,
            isParentDependency: false,
          },
        ],
        totalRecords: 12,
        totalApiCalls: 1,
        estimatedDurationSec: 2,
      },
    };
  });
  afterEach(() => {
    quickSyncPersisted.value = {};
    draft.value = null;
  });

  it('names the pair Quick Sync copies between, not the wizard draft’s', () => {
    // It named the wizard's pair above Quick Sync's button: none with no
    // draft, another pair with one.
    render(<SyncPage />);
    expect(headerAliases()).toEqual(['dev1', 'dev2']);
    // It replaces the two badges the header held: nothing names the orgs twice.
    expect(screen.queryByTestId('page-header-actions')).toBeNull();

    fireEvent.click(screen.getByTestId('quick-sync-start-btn'));

    expect(headerAliases()).toEqual(['dev2', 'dev1']);
    expect(screen.getByTestId('quick-sync-go-btn').textContent).toBe('Sync into dev1');

    // Back to the wizard, the header is the wizard's again.
    fireEvent.click(screen.getByTestId('quick-sync-back-to-wizard'));
    expect(headerAliases()).toEqual(['dev1', 'dev2']);
  });

  it('fetches Quick Sync’s flow once the Sync tab has painted, for its card to open it at once', () => {
    quickSyncPreloaded.count = 0;
    render(<SyncPage />);
    expect(screen.getByTestId('quick-sync-card')).toBeDefined();
    expect(quickSyncPreloaded.count).toBeGreaterThan(0);
  });

  it('fetches what shows the results of a simulation and of a run, and its notes, once the Sync tab has painted, for them to show as each answers', () => {
    simulationPreloaded.count = 0;
    runResultPreloaded.count = 0;
    notesPreloaded.count = 0;
    render(<SyncPage />);
    expect(runResultPreloaded.count).toBeGreaterThan(0);
    expect(simulationPreloaded.count).toBeGreaterThan(0);
    expect(notesPreloaded.count).toBeGreaterThan(0);
  });

  /** The extension's word that it began the run of `operationId`, its guard past. */
  const began = (operationId: string) =>
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            id: `started-${operationId}`,
            type: 'operation:started',
            timestamp: 1,
            payload: { operationId, module: 'sync', description: 'Sync 1 object(s)' },
          },
        }),
      );
    });

  it('says of the run of a flow that broke that it waits for Production Guard until the extension begins it, and nothing once it is refused', () => {
    // Sent, a run was said to go on, to be stopped from Live Operations,
    // while the guard still asked: nothing had started, and nothing was there.
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    quickSyncBreaks.running = true;
    const said = () => screen.getByTestId('sync-quick-failed').textContent ?? '';
    const refuse = () =>
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              id: 'refused',
              type: 'sync:error',
              timestamp: 1,
              correlationId: 'op-quick',
              payload: { message: 'Refused', code: 'PRODUCTION_CONFIRMATION_DECLINED' },
            },
          }),
        );
      });
    try {
      const { unmount } = render(<SyncPage />);
      fireEvent.click(screen.getByTestId('quick-sync-start-btn'));
      fireEvent.click(screen.getByTestId('quick-sync-break'));
      expect(said()).toContain('has not started: it waits for Production Guard');
      expect(said()).not.toContain('The run goes on');

      // Another run beginning is not this one's.
      began('op-other');
      expect(said()).toContain('has not started');

      refuse();
      expect(said()).toContain('This part stopped with an error');
      expect(said()).not.toContain('Production Guard');
      expect(said()).not.toContain('The run goes on');
      unmount();

      render(<SyncPage />);
      fireEvent.click(screen.getByTestId('quick-sync-start-btn'));
      fireEvent.click(screen.getByTestId('quick-sync-break'));
      began('op-quick');
      expect(said()).toContain('The run goes on in the extension');
      expect(said()).not.toContain('has not started');
    } finally {
      quickSyncBreaks.running = null;
    }
  });

  it.each([
    // Monitor lists a run once it has started: one sent a moment ago is not
    // there yet, and the note says when it will be.
    [
      'under way',
      true,
      'The run goes on in the extension: once it has started, Monitor lists it under Live Operations',
    ],
    ['not started', false, null],
  ])(
    'says where Quick Sync’s flow broke whether its run goes on, its run %s',
    (_case, running, said) => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      quickSyncBreaks.running = running;
      try {
        render(<SyncPage />);
        fireEvent.click(screen.getByTestId('quick-sync-start-btn'));
        if (running) began('op-quick');
        fireEvent.click(screen.getByTestId('quick-sync-break'));

        const failed = screen.getByTestId('sync-quick-failed').textContent ?? '';
        expect(failed).toContain('This part stopped with an error');
        if (said === null) expect(failed).not.toContain('The run goes on');
        else expect(failed).toContain(said);
      } finally {
        quickSyncBreaks.running = null;
      }
    },
  );

  it.each([
    ['its answer', 'sync:execute:response'],
    ['its refusal', 'sync:error'],
  ])('no longer says the run of a flow that broke goes on once %s has come', (_case, type) => {
    // The flow alone said its run was over: broken, it left the note, and
    // Live Operations it names, over a run that had ended.
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    quickSyncBreaks.running = true;
    const said = () => screen.getByTestId('sync-quick-failed').textContent ?? '';
    const answer = (correlationId: string) =>
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: { id: `resp-${correlationId}`, type, timestamp: 1, correlationId, payload: {} },
          }),
        );
      });
    try {
      render(<SyncPage />);
      fireEvent.click(screen.getByTestId('quick-sync-start-btn'));
      began('op-quick');
      fireEvent.click(screen.getByTestId('quick-sync-break'));
      expect(said()).toContain('The run goes on in the extension');

      // Another run's changes nothing.
      answer('op-other');
      expect(said()).toContain('The run goes on in the extension');

      answer('op-quick');
      expect(said()).toContain('This part stopped with an error');
      expect(said()).not.toContain('The run goes on');
    } finally {
      quickSyncBreaks.running = null;
    }
  });

  it('names the pair Quick Sync copies between when the wizard has no draft', () => {
    draft.value = null;
    render(<SyncPage />);
    expect(headerAliases()).toEqual([]);

    fireEvent.click(screen.getByTestId('quick-sync-start-btn'));

    expect(headerAliases()).toEqual(['dev2', 'dev1']);
  });
});

describe('SyncPage saving a configuration under a name', () => {
  /** Review of a configuration between dev1 and dev2. */
  const review = {
    currentStep: 3,
    direction: 'source_to_target',
    mode: 'full',
    conflictStrategy: 'source_wins',
    sourceOrgId: 'org-1',
    targetOrgId: 'org-2',
    objectEntries: [
      {
        objectApiName: 'Account',
        operation: 'insert',
        externalIdField: '',
        batchSize: 200,
        where: '',
      },
    ],
    mappings: [],
    transforms: [],
  };

  beforeEach(() => {
    useOrgStore.setState({ orgs: mockOrgs, selectedOrgId: null });
    draft.value = review;
    savedConfigList.value = [];
    mockSaveConfigMutate.mockClear();
    mockSaveConfigMutationState = {
      mutate: mockSaveConfigMutate,
      data: null,
      loading: false,
      error: null,
      reset: vi.fn(),
    };
  });
  afterEach(() => {
    savedConfigList.value = [];
    draft.value = null;
  });

  /** The configuration the last save sent. */
  function lastSent(): { id: string; name: string } {
    const calls = mockSaveConfigMutate.mock.calls;
    return (calls[calls.length - 1][0] as { config: { id: string; name: string } }).config;
  }

  it('proposes the pair as its name, under the button Migration saves with', () => {
    render(<SyncPage />);

    const name = screen.getByLabelText('Name of the Sync configuration') as HTMLInputElement;
    expect(name.value).toBe('dev1 → dev2');
    const save = screen.getByTestId('sync-save-config');
    expect(save.textContent).toBe('Save as a Sync configuration');
    fireEvent.click(save);
    expect(lastSent().name).toBe('dev1 → dev2');
  });

  it('numbers the name proposed when a saved configuration already has it', () => {
    // The wizard saved every configuration under its pair's name, which
    // Migration then refused as taken.
    savedConfigList.value = [
      { id: 'cfg-a', name: 'dev1 → dev2', description: '', updatedAt: '2026-10-01T00:00:00Z' },
      { id: 'cfg-b', name: 'DEV1 → DEV2 (2)', description: '', updatedAt: '2026-10-02T00:00:00Z' },
    ];
    render(<SyncPage />);

    const name = screen.getByLabelText('Name of the Sync configuration') as HTMLInputElement;
    expect(name.value).toBe('dev1 → dev2 (3)');
    fireEvent.click(screen.getByTestId('sync-save-config'));
    expect(lastSent().name).toBe('dev1 → dev2 (3)');
  });

  it('saves under the name typed, and refuses to save under none', () => {
    render(<SyncPage />);
    const name = screen.getByLabelText('Name of the Sync configuration');

    fireEvent.change(name, { target: { value: '  Nightly accounts ' } });
    fireEvent.click(screen.getByTestId('sync-save-config'));
    expect(lastSent().name).toBe('Nightly accounts');

    fireEvent.change(name, { target: { value: '  ' } });
    expect((screen.getByTestId('sync-save-config') as HTMLButtonElement).disabled).toBe(true);
  });

  it('keeps the name of the configuration it saved while it stays the same', () => {
    // Saved, its own name is in the list read back: saving it again is not
    // a second configuration, and the name proposed stays its own.
    const { rerender } = render(<SyncPage />);
    fireEvent.click(screen.getByTestId('sync-save-config'));
    const first = lastSent();
    mockSaveConfigMutationState = {
      ...mockSaveConfigMutationState,
      data: { success: true, id: first.id },
    };
    savedConfigList.value = [
      { id: first.id, name: first.name, description: '', updatedAt: '2026-10-01T00:00:00Z' },
    ];
    rerender(<SyncPage />);

    const name = screen.getByLabelText('Name of the Sync configuration') as HTMLInputElement;
    expect(name.value).toBe('dev1 → dev2');
    expect(screen.getByTestId('sync-config-saved')).toBeDefined();
  });

  it('says the name was refused as another configuration’s, and that nothing was saved', () => {
    const { rerender } = render(<SyncPage />);
    fireEvent.change(screen.getByLabelText('Name of the Sync configuration'), {
      target: { value: 'Nightly accounts' },
    });
    fireEvent.click(screen.getByTestId('sync-save-config'));
    mockSaveConfigMutationState = {
      ...mockSaveConfigMutationState,
      data: { success: false, id: lastSent().id, code: 'DUPLICATE_NAME' },
    };
    rerender(<SyncPage />);

    expect(screen.getByRole('alert').textContent).toBe(
      'A saved Sync configuration is already named “Nightly accounts”. Pick another name: nothing was saved.',
    );
    expect(screen.queryByTestId('sync-config-saved')).toBeNull();

    // Another name typed, the refusal of the first goes.
    fireEvent.change(screen.getByLabelText('Name of the Sync configuration'), {
      target: { value: 'Nightly accounts, again' },
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('saves under that name from the execute step too, where files wait for a save', () => {
    draft.value = { ...review, currentStep: 4, files: { maxFileSizeMB: 10, maxRunMB: 100 } };
    render(<SyncPage />);

    const save = screen.getByTestId('sync-files-save');
    expect(save.textContent).toBe('Save as a Sync configuration');
    fireEvent.click(save);
    expect(lastSent().name).toBe('dev1 → dev2');
  });

  it('says the wizard’s results in the words Quick Sync says them', () => {
    // "Sync Complete" and "Total Processed" on the Sync tab, "Sync complete"
    // on Quick Sync's: one sentence for both, the totals under the objects.
    draft.value = { ...review, currentStep: 5 };
    mockExecuteMutationState = {
      ...mockExecuteMutationState,
      data: { ...historyEntry.result, totalSkipped: 0 },
    };
    try {
      render(<SyncPage />);
      const summary = screen.getByTestId('sync-result-summary');
      expect(screen.getByTestId('sync-result-sentence').textContent).toBe(
        'Synced 1 record into dev2.',
      );
      expect(summary.textContent).toContain('Total processed: 1');
      expect(summary.textContent).toContain('Total success: 1');
    } finally {
      mockExecuteMutationState = { ...mockExecuteMutationState, data: null };
    }
  });

  it('ends a run’s results on a new sync and on the run in History, which it opens', () => {
    // The results step hid the wizard's buttons and offered nothing else: no
    // new sync, and no way to the run's history entry, which Quick Sync had.
    draft.value = { ...review, currentStep: 5 };
    const openRun = vi.spyOn(useSyncHistoryStore.getState(), 'openRun');
    mockExecuteMutationState = {
      ...mockExecuteMutationState,
      data: { ...historyEntry.result, totalSkipped: 0 },
    };
    try {
      render(<SyncPage />);
      const results = screen.getAllByTestId('sync-step-results').find((el) => el.tagName === 'DIV');
      expect(within(results as HTMLElement).getByTestId('sync-new-sync').textContent).toBe(
        'New sync',
      );

      fireEvent.click(screen.getByTestId('sync-see-in-history'));

      expect(openRun).toHaveBeenCalledWith('op-1');
      expect(screen.getByTestId('tab-history').getAttribute('aria-selected')).toBe('true');
    } finally {
      openRun.mockRestore();
      mockExecuteMutationState = { ...mockExecuteMutationState, data: null };
    }
  });

  it('starts a new sync from the results, on the first step between the same two orgs', () => {
    draft.value = { ...review, currentStep: 5 };
    mockExecuteMutationState = {
      ...mockExecuteMutationState,
      data: { ...historyEntry.result, totalSkipped: 0 },
    };
    try {
      render(<SyncPage />);
      fireEvent.click(screen.getByTestId('sync-new-sync'));

      expect(mockExecuteReset).toHaveBeenCalled();
      expect(screen.getByTestId('sync-step-orgs')).toBeDefined();
      expect(headerAliases()).toEqual(['dev1', 'dev2']);
    } finally {
      mockExecuteMutationState = { ...mockExecuteMutationState, data: null };
    }
  });

  it('offers no History for a simulation, which writes nothing there', () => {
    draft.value = { ...review, currentStep: 4 };
    const { rerender } = render(<SyncPage />);
    fireEvent.click(screen.getByTestId('sync-simulate'));
    mockSimulateMutationState = {
      ...mockSimulateMutationState,
      data: {
        configId: 'c',
        operationId: 'wv-simulation',
        direction: 'source_to_target',
        conflictStrategy: 'source_wins',
        objects: [],
        duration: 1,
        timestamp: '2026-10-06T00:00:00.000Z',
      },
    };
    try {
      rerender(<SyncPage />);
      expect(screen.getByTestId('sync-new-sync')).toBeDefined();
      expect(screen.queryByTestId('sync-see-in-history')).toBeNull();
    } finally {
      mockSimulateMutationState = { ...mockSimulateMutationState, data: null };
    }
  });
});

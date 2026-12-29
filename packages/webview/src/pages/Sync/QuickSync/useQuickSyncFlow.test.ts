import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { QuickSyncPreview, SyncExecutionResult } from '@sandforge/shared';
import { useQuickSyncFlow } from './useQuickSyncFlow';

/* ------------------------------------------------------------------ */
/* Mocks                                                               */
/* ------------------------------------------------------------------ */
const mockPreviewMutate = vi.fn();
const mockPreviewReset = vi.fn();
const mockPrepareMutate = vi.fn();
const mockPrepareReset = vi.fn();
const mockSyncMutate = vi.fn();
const mockSyncReset = vi.fn();

let mockPreviewState = {
  mutate: mockPreviewMutate,
  data: null as Record<string, unknown> | null,
  loading: false,
  error: null as string | null,
  reset: mockPreviewReset,
};

let mockPrepareState = {
  mutate: mockPrepareMutate,
  data: null as Record<string, unknown> | null,
  loading: false,
  error: null as string | null,
  reset: mockPrepareReset,
};

let mockSyncState = {
  mutate: mockSyncMutate,
  data: null as Record<string, unknown> | null,
  loading: false,
  error: null as string | null,
  reset: mockSyncReset,
};

vi.mock('../../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: (type: string) => {
    if (type === 'quicksync:preview') return mockPreviewState;
    if (type === 'quicksync:execute') return mockPrepareState;
    if (type === 'sync:execute') return mockSyncState;
    return { mutate: vi.fn(), data: null, loading: false, error: null, reset: vi.fn() };
  },
}));

const mockSetDraft = vi.fn();
const mockSetStep = vi.fn();
const mockSetPreview = vi.fn();
const mockSetResult = vi.fn();

let persistedValues: Record<string, unknown> = {};

vi.mock('../../../hooks/useWebviewPersistedState', () => ({
  useWebviewPersistedState: (key: string, initial: unknown) => {
    if (!(key in persistedValues)) {
      persistedValues[key] = initial;
    }
    const setters: Record<string, ReturnType<typeof vi.fn>> = {
      quickSyncDraft: mockSetDraft,
      quickSyncStep: mockSetStep,
      quickSyncPreview: mockSetPreview,
      quickSyncResult: mockSetResult,
    };
    const setter = setters[key] ?? vi.fn();
    setter.mockImplementation((val: unknown) => {
      persistedValues[key] = val;
    });
    return [persistedValues[key], setter];
  },
}));

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */
const filledDraft = {
  sourceOrgId: 'org-1',
  targetOrgId: 'org-2',
  selectedObjects: ['Account'],
  parentObjects: [],
};

const fakePreview: QuickSyncPreview = {
  objects: [
    { objectApiName: 'Account', recordCount: 500, estimatedApiCalls: 3, isParentDependency: false },
  ],
  totalRecords: 500,
  totalApiCalls: 3,
  estimatedDurationSec: 6,
};

const fakeSyncConfig = {
  id: 'cfg-1',
  name: 'Quick Sync 2024',
  sourceOrgId: 'org-1',
  targetOrgId: 'org-2',
  direction: 'source_to_target',
  mode: 'full',
  objects: [{ objectApiName: 'Account', operation: 'upsert' }],
  conflictStrategy: 'source_wins',
};

const fakeResult: SyncExecutionResult = {
  configId: 'cfg-1',
  operationId: 'op-1',
  status: 'success',
  objectResults: [
    {
      objectApiName: 'Account',
      operation: 'upsert',
      processed: 500,
      success: 500,
      failed: 0,
      skipped: 0,
      conflictCount: 0,
      errors: [],
    },
  ],
  totalProcessed: 500,
  totalSuccess: 500,
  totalFailed: 0,
  totalSkipped: 0,
  duration: 1200,
  timestamp: '2024-01-01T00:00:00Z',
};

describe('useQuickSyncFlow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    persistedValues = {};
    mockPreviewState = {
      mutate: mockPreviewMutate,
      data: null,
      loading: false,
      error: null,
      reset: mockPreviewReset,
    };
    mockPrepareState = {
      mutate: mockPrepareMutate,
      data: null,
      loading: false,
      error: null,
      reset: mockPrepareReset,
    };
    mockSyncState = {
      mutate: mockSyncMutate,
      data: null,
      loading: false,
      error: null,
      reset: mockSyncReset,
    };
  });

  it('has initial state with step=orgs and empty selections', () => {
    const { result } = renderHook(() => useQuickSyncFlow());

    expect(result.current.state.step).toBe('orgs');
    expect(result.current.state.sourceOrgId).toBe('');
    expect(result.current.state.targetOrgId).toBe('');
    expect(result.current.state.selectedObjects).toEqual([]);
    expect(result.current.state.parentObjects).toEqual([]);
    expect(result.current.state.preview).toBeNull();
    expect(result.current.state.result).toBeNull();
    expect(result.current.state.isExecuting).toBe(false);
    expect(result.current.state.error).toBeNull();
  });

  it('resets a persisted step=executing back to the initial step on mount', () => {
    // Corpse from a webview killed mid-run: the operation is gone
    // (isExecuting is not persisted), so the flow must not restore the
    // dead execution screen.
    persistedValues = { quickSyncStep: 'executing' };

    renderHook(() => useQuickSyncFlow());

    expect(mockSetStep).toHaveBeenCalledWith('orgs');
    expect(persistedValues['quickSyncStep']).toBe('orgs');
  });

  it('says a run was under way on that page, until another one starts or the flow is reset', () => {
    persistedValues = { quickSyncStep: 'executing', quickSyncDraft: filledDraft };
    const { result } = renderHook(() => useQuickSyncFlow());
    expect(result.current.state.leftRunning).toBe(true);
    act(() => result.current.execute());
    expect(result.current.state.leftRunning).toBe(false);

    persistedValues = { quickSyncStep: 'executing', quickSyncDraft: filledDraft };
    const other = renderHook(() => useQuickSyncFlow());
    expect(other.result.current.state.leftRunning).toBe(true);
    act(() => other.result.current.reset());
    expect(other.result.current.state.leftRunning).toBe(false);
  });

  it('says nothing of a run on a step that has none', () => {
    persistedValues = { quickSyncStep: 'preview', quickSyncPreview: fakePreview };
    const { result } = renderHook(() => useQuickSyncFlow());

    expect(result.current.state.leftRunning).toBe(false);
    expect(mockSetStep).not.toHaveBeenCalled();
  });

  it('asks again for an estimate the page closed on: back to the objects', () => {
    persistedValues = { quickSyncStep: 'preview', quickSyncDraft: filledDraft };
    renderHook(() => useQuickSyncFlow());

    expect(persistedValues['quickSyncStep']).toBe('objects');
  });

  it('keeps a persisted non-executing step on mount', () => {
    persistedValues = { quickSyncStep: 'objects' };

    const { result } = renderHook(() => useQuickSyncFlow());

    expect(mockSetStep).not.toHaveBeenCalled();
    expect(result.current.state.step).toBe('objects');
  });

  it('setSourceOrg and setTargetOrg update state correctly', () => {
    const { result } = renderHook(() => useQuickSyncFlow());

    act(() => {
      result.current.setSourceOrg('org-1');
    });

    expect(mockSetDraft).toHaveBeenCalledWith(expect.objectContaining({ sourceOrgId: 'org-1' }));

    act(() => {
      result.current.setTargetOrg('org-2');
    });

    expect(mockSetDraft).toHaveBeenCalledWith(expect.objectContaining({ targetOrgId: 'org-2' }));
  });

  it('canGoToObjects is true when both orgs selected and different', () => {
    persistedValues = {
      quickSyncDraft: {
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        selectedObjects: [],
        parentObjects: [],
      },
      quickSyncStep: 'orgs',
    };

    const { result } = renderHook(() => useQuickSyncFlow());

    expect(result.current.canGoToObjects).toBe(true);
  });

  it('canGoToObjects is false when orgs are the same', () => {
    persistedValues = {
      quickSyncDraft: {
        sourceOrgId: 'org-1',
        targetOrgId: 'org-1',
        selectedObjects: [],
        parentObjects: [],
      },
      quickSyncStep: 'orgs',
    };

    const { result } = renderHook(() => useQuickSyncFlow());

    expect(result.current.canGoToObjects).toBe(false);
  });

  it('addObject and removeObject manage selectedObjects array', () => {
    const { result } = renderHook(() => useQuickSyncFlow());

    act(() => {
      result.current.addObject('Account');
    });

    expect(mockSetDraft).toHaveBeenCalledWith(
      expect.objectContaining({ selectedObjects: ['Account'] }),
    );

    // Simulate the updated state
    persistedValues['quickSyncDraft'] = {
      sourceOrgId: '',
      targetOrgId: '',
      selectedObjects: ['Account'],
      parentObjects: [],
    };

    const { result: result2 } = renderHook(() => useQuickSyncFlow());

    act(() => {
      result2.current.removeObject('Account');
    });

    expect(mockSetDraft).toHaveBeenCalledWith(expect.objectContaining({ selectedObjects: [] }));
  });

  it('canGoToPreview is true when at least 1 object selected', () => {
    persistedValues = {
      quickSyncDraft: filledDraft,
      quickSyncStep: 'objects',
    };

    const { result } = renderHook(() => useQuickSyncFlow());

    expect(result.current.canGoToPreview).toBe(true);
  });

  it('reset clears all state back to initial', () => {
    persistedValues = {
      quickSyncDraft: {
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        selectedObjects: ['Account'],
        parentObjects: ['Contact'],
      },
      quickSyncStep: 'preview',
      quickSyncPreview: {
        objects: [],
        totalRecords: 100,
        totalApiCalls: 5,
        estimatedDurationSec: 10,
      },
      quickSyncResult: null,
    };

    const { result } = renderHook(() => useQuickSyncFlow());

    act(() => {
      result.current.reset();
    });

    expect(mockSetDraft).toHaveBeenCalledWith({
      sourceOrgId: '',
      targetOrgId: '',
      selectedObjects: [],
      parentObjects: [],
    });
    expect(mockSetStep).toHaveBeenCalledWith('orgs');
    expect(mockSetPreview).toHaveBeenCalledWith(null);
    expect(mockSetResult).toHaveBeenCalledWith(null);
    // Transient execution state is real (non-persisted) React state.
    expect(result.current.state.isExecuting).toBe(false);
    expect(result.current.state.error).toBeNull();
    expect(mockPreviewReset).toHaveBeenCalledTimes(1);
    expect(mockPrepareReset).toHaveBeenCalledTimes(1);
    expect(mockSyncReset).toHaveBeenCalledTimes(1);
  });

  it('goes back to the orgs step keeping the orgs and every object picked', () => {
    // Back on the objects step reset the whole flow: going back to change the
    // target lost the source, the target and the objects.
    persistedValues = {
      quickSyncDraft: {
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        selectedObjects: ['Contact', 'Account'],
        parentObjects: ['Account'],
      },
      quickSyncStep: 'objects',
    };
    const { result, rerender } = renderHook(() => useQuickSyncFlow());

    act(() => {
      result.current.goToOrgs();
    });
    rerender();

    expect(result.current.state.step).toBe('orgs');
    expect(mockSetDraft).not.toHaveBeenCalled();
    expect(result.current.state.sourceOrgId).toBe('org-1');
    expect(result.current.state.targetOrgId).toBe('org-2');
    expect(result.current.state.selectedObjects).toEqual(['Contact', 'Account']);
    expect(result.current.state.parentObjects).toEqual(['Account']);
    expect(mockPreviewReset).not.toHaveBeenCalled();

    // Another target keeps the objects: they are the source's.
    act(() => {
      result.current.setTargetOrg('org-3');
    });
    rerender();
    expect(result.current.state.selectedObjects).toEqual(['Contact', 'Account']);

    // The same source picked again keeps them too.
    act(() => {
      result.current.setSourceOrg('org-1');
    });
    rerender();
    expect(result.current.state.selectedObjects).toEqual(['Contact', 'Account']);
    expect(result.current.state.parentObjects).toEqual(['Account']);
  });

  it('empties the objects picked when another source is set, keeping the target', () => {
    persistedValues = {
      quickSyncDraft: {
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        selectedObjects: ['Contact', 'Account'],
        parentObjects: ['Account'],
      },
      quickSyncStep: 'orgs',
    };
    const { result } = renderHook(() => useQuickSyncFlow());

    act(() => {
      result.current.setSourceOrg('org-3');
    });

    expect(mockSetDraft).toHaveBeenCalledWith({
      sourceOrgId: 'org-3',
      targetOrgId: 'org-2',
      selectedObjects: [],
      parentObjects: [],
    });
  });

  /* ---------------------------------------------------------------- */
  /* Bridge contract: payloads sent and responses consumed             */
  /* ---------------------------------------------------------------- */

  it('goToPreview posts the canonical quicksync:preview payload', () => {
    persistedValues = { quickSyncDraft: filledDraft, quickSyncStep: 'objects' };
    const { result } = renderHook(() => useQuickSyncFlow());

    act(() => {
      result.current.goToPreview();
    });

    expect(mockPreviewMutate).toHaveBeenCalledWith({
      sourceOrgId: 'org-1',
      targetOrgId: 'org-2',
      selectedObjects: ['Account'],
      parentObjects: [],
    });
    expect(mockSetStep).toHaveBeenCalledWith('preview');
  });

  it('drops the estimate of the last pick as it asks for the new one', () => {
    persistedValues = {
      quickSyncDraft: filledDraft,
      quickSyncStep: 'objects',
      quickSyncPreview: fakePreview,
    };
    const { result, rerender } = renderHook(() => useQuickSyncFlow());

    act(() => result.current.goToPreview());
    mockPreviewState.loading = true;
    rerender();

    expect(result.current.state.preview).toBeNull();
    expect(result.current.state.previewLoading).toBe(true);
  });

  it('unwraps the { preview } response envelope into state', () => {
    mockPreviewState.data = { preview: fakePreview as unknown as Record<string, unknown> };
    renderHook(() => useQuickSyncFlow());

    expect(mockSetPreview).toHaveBeenCalledWith(fakePreview);
  });

  it('execute posts quicksync:execute with a nested { config } payload', () => {
    persistedValues = { quickSyncDraft: filledDraft, quickSyncStep: 'preview' };
    const { result } = renderHook(() => useQuickSyncFlow());

    act(() => {
      result.current.execute();
    });

    expect(mockPrepareMutate).toHaveBeenCalledWith({
      config: {
        sourceOrgId: 'org-1',
        targetOrgId: 'org-2',
        selectedObjects: ['Account'],
        parentObjects: [],
      },
    });
    expect(result.current.state.isExecuting).toBe(true);
    expect(mockSetStep).toHaveBeenCalledWith('executing');
  });

  it('relays the prepared syncConfig to sync:execute', () => {
    mockPrepareState.data = {
      syncConfig: fakeSyncConfig,
      objectCount: 1,
    };
    renderHook(() => useQuickSyncFlow());

    expect(mockSyncMutate).toHaveBeenCalledWith({ config: fakeSyncConfig });
  });

  it('relays the run muted once the box beside Go was ticked as Go was pressed', () => {
    persistedValues = { quickSyncDraft: filledDraft, quickSyncStep: 'preview' };
    const { result, rerender } = renderHook(() => useQuickSyncFlow());
    expect(result.current.state.muteAutomation).toBe(false);

    act(() => {
      result.current.setMuteAutomation(true);
    });
    act(() => {
      result.current.execute();
    });
    mockPrepareState.data = { syncConfig: fakeSyncConfig, objectCount: 1 };
    rerender();

    expect(mockSyncMutate).toHaveBeenCalledWith({
      config: fakeSyncConfig,
      muteAutomation: true,
    });
  });

  it('relays the run taking a checkpoint first once its box was ticked as Go was pressed', () => {
    persistedValues = { quickSyncDraft: filledDraft, quickSyncStep: 'preview' };
    const { result, rerender } = renderHook(() => useQuickSyncFlow());
    expect(result.current.state.checkpointFirst).toBe(false);

    act(() => {
      result.current.setCheckpointFirst(true);
    });
    act(() => {
      result.current.execute();
    });
    // Unticked while the configuration is prepared: the run goes as Go found it.
    act(() => {
      result.current.setCheckpointFirst(false);
    });
    mockPrepareState.data = { syncConfig: fakeSyncConfig, objectCount: 1 };
    rerender();

    expect(mockSyncMutate).toHaveBeenCalledWith({ config: fakeSyncConfig, checkpointFirst: {} });
  });

  it('starts every Quick Sync with the boxes unticked', () => {
    persistedValues = { quickSyncDraft: filledDraft, quickSyncStep: 'preview' };
    const { result } = renderHook(() => useQuickSyncFlow());
    act(() => {
      result.current.setMuteAutomation(true);
      result.current.setCheckpointFirst(true);
    });
    act(() => {
      result.current.reset();
    });
    expect(result.current.state.muteAutomation).toBe(false);
    expect(result.current.state.checkpointFirst).toBe(false);
  });

  it('completes the flow when sync:execute returns the execution result', () => {
    mockSyncState.data = fakeResult as unknown as Record<string, unknown>;
    const { result } = renderHook(() => useQuickSyncFlow());

    expect(mockSetResult).toHaveBeenCalledWith(fakeResult);
    expect(result.current.state.isExecuting).toBe(false);
    expect(mockSetStep).toHaveBeenCalledWith('results');
  });

  it('names the run it sent while it runs, so the page can pause or cancel that run', () => {
    mockSyncState = {
      ...mockSyncState,
      loading: true,
      requestId: 'wv-quick-run',
    } as typeof mockSyncState;
    const { result } = renderHook(() => useQuickSyncFlow());

    expect(result.current.state.runOperationId).toBe('wv-quick-run');
  });

  it('names no run before the sync is sent or once it has answered', () => {
    mockSyncState = {
      ...mockSyncState,
      loading: false,
      requestId: 'wv-quick-run',
    } as typeof mockSyncState;
    const { result } = renderHook(() => useQuickSyncFlow());

    expect(result.current.state.runOperationId).toBeNull();
  });

  it('says the object its own run is at, and nothing of another run or once it is over', () => {
    Object.assign(mockSyncState, { loading: true, requestId: 'wv-quick-run' });
    const { result, rerender } = renderHook(() => useQuickSyncFlow());
    const says = (operationId: string, apiName: string): void =>
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              id: `evt-${apiName}`,
              type: 'operation:progress',
              timestamp: Date.now(),
              payload: {
                operationId,
                percentage: 10,
                processedRecords: 4,
                totalRecords: 9,
                currentStep: `Syncing ${apiName} (1 of 2)`,
                object: { apiName, at: 1, of: 2, sent: 4, rows: 9 },
              },
            },
          }),
        );
      });
    expect(result.current.state.underWay).toBeUndefined();

    says('wv-quick-run', 'Account');
    says('wv-another-run', 'Contact');
    const at = { apiName: 'Account', at: 1, of: 2, sent: 4, rows: 9 };
    expect(result.current.state.underWay).toEqual(at);

    Object.assign(mockSyncState, { loading: false });
    rerender();
    expect(result.current.state.underWay).toBeUndefined();
  });

  it('surfaces a prepare-step error and stops executing', () => {
    mockPrepareState.error = 'Quick Sync failed';
    const { result } = renderHook(() => useQuickSyncFlow());

    expect(result.current.state.error).toBe('Quick Sync failed');
    expect(result.current.state.isExecuting).toBe(false);
    // No run goes on: the step a page reopened on takes for one is left.
    expect(persistedValues['quickSyncStep']).toBe('preview');
  });

  it('surfaces a sync execution error and stops executing', () => {
    mockSyncState.error = 'sync timed out';
    const { result } = renderHook(() => useQuickSyncFlow());

    expect(result.current.state.error).toBe('sync timed out');
    expect(result.current.state.isExecuting).toBe(false);
    expect(persistedValues['quickSyncStep']).toBe('preview');
  });

  it('offers the checkpoint of a stopped run for the target it ran into alone', () => {
    persistedValues = { quickSyncDraft: filledDraft, quickSyncStep: 'preview' };
    const { result, rerender } = renderHook(() => useQuickSyncFlow());
    act(() => result.current.execute());
    Object.assign(mockSyncState, { requestId: 'run-1' });
    rerender();
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            id: 'ext-1',
            type: 'sync:error',
            timestamp: Date.now(),
            correlationId: 'run-1',
            payload: {
              message: 'stopped',
              checkpoint: {
                state: 'taken',
                checkpointId: 'ck-1',
                name: 'Before Sync run',
                takenAt: '2026-11-01T10:15:00.000Z',
                expiresAt: '2026-11-08T10:15:00.000Z',
                objects: ['Account'],
                records: 38,
                bytes: 2_200_000,
                requests: 68,
                added: [],
                notHeld: [],
              },
            },
          },
        }),
      );
    });
    expect(result.current.state.stoppedCheckpoint).toBeDefined();

    act(() => result.current.setTargetOrg('org-3'));
    rerender();

    expect(result.current.state.stoppedCheckpoint).toBeUndefined();
  });

  it('keeps the code a refusal came with, which the flow words it by', () => {
    // Shown as raw text, a refusal of the run's gate offered filters Quick
    // Sync does not have, and no hint was drawn under any other.
    Object.assign(mockSyncState, {
      error: 'The sync was refused before it wrote anything.',
      errorCode: 'SYNC_STORAGE_EXCEEDED',
    });
    const { result } = renderHook(() => useQuickSyncFlow());

    expect(result.current.state.errorCode).toBe('SYNC_STORAGE_EXCEEDED');
  });

  it('keeps no code for an error that came with none', () => {
    mockPrepareState.error = 'Quick Sync failed';
    const { result } = renderHook(() => useQuickSyncFlow());

    expect(result.current.state.errorCode).toBeNull();
  });

  it('walks the whole wizard chain: preview → execute → relay → result', () => {
    persistedValues = { quickSyncDraft: filledDraft, quickSyncStep: 'objects' };
    const { result, rerender } = renderHook(() => useQuickSyncFlow());

    // 1. Objects step → preview request
    act(() => {
      result.current.goToPreview();
    });
    expect(mockPreviewMutate).toHaveBeenCalledWith(
      expect.objectContaining({ sourceOrgId: 'org-1', selectedObjects: ['Account'] }),
    );

    // 2. Preview response arrives → stored
    mockPreviewState.data = { preview: fakePreview as unknown as Record<string, unknown> };
    rerender();
    expect(mockSetPreview).toHaveBeenCalledWith(fakePreview);

    // 3. User clicks "Sync into …" → prepare request with nested config
    act(() => {
      result.current.execute();
    });
    expect(mockPrepareMutate).toHaveBeenCalledWith({ config: { ...filledDraft } });

    // 4. Prepared config arrives → relayed to the real execution flow once
    mockPrepareState.data = { syncConfig: fakeSyncConfig, objectCount: 1 };
    rerender();
    expect(mockSyncMutate).toHaveBeenCalledTimes(1);
    expect(mockSyncMutate).toHaveBeenCalledWith({ config: fakeSyncConfig });

    // 5. Execution result arrives → results step
    mockSyncState.data = fakeResult as unknown as Record<string, unknown>;
    rerender();
    expect(mockSetResult).toHaveBeenCalledWith(fakeResult);
    expect(mockSetStep).toHaveBeenCalledWith('results');
    // The relay must not fire again for an unchanged prepared config
    expect(mockSyncMutate).toHaveBeenCalledTimes(1);
  });
});

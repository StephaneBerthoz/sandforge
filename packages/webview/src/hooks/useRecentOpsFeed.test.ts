import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const mockPostMessage = vi.fn();

vi.mock('./useVSCodeApi', () => ({
  useVSCodeApi: () => ({
    postMessage: mockPostMessage,
    getState: () => undefined,
    setState: () => undefined,
  }),
}));

import { useRecentOpsFeed } from './useRecentOpsFeed';
import { useRecentOpsStore } from '../stores/useRecentOpsStore';

/** Dispatch an extension -> webview message on the shared window dispatcher. */
function dispatchMessage(type: string, payload: Record<string, unknown>): void {
  window.dispatchEvent(
    new MessageEvent('message', {
      data: { id: `msg-${Date.now()}`, type, timestamp: Date.now(), payload },
    }),
  );
}

describe('useRecentOpsFeed', () => {
  beforeEach(() => {
    useRecentOpsStore.getState().clearOps();
  });

  it('adds a running op on operation:started', () => {
    renderHook(() => useRecentOpsFeed());

    act(() => {
      dispatchMessage('operation:started', {
        operationId: 'op-1',
        module: 'seed',
        description: 'Seeding Accounts',
      });
    });

    const ops = useRecentOpsStore.getState().ops;
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({
      id: 'op-1',
      type: 'seed',
      label: 'Seeding Accounts',
      status: 'running',
    });
  });

  it('maps the frozen module to its own category', () => {
    renderHook(() => useRecentOpsFeed());

    act(() => {
      dispatchMessage('operation:started', {
        operationId: 'op-frozen',
        module: 'frozen',
        description: 'Extracting dataset',
      });
    });

    expect(useRecentOpsStore.getState().ops[0]?.type).toBe('frozen');
  });

  it('files a Seed clone under Seed, the page a click on it opens, not under Automation', () => {
    renderHook(() => useRecentOpsFeed());

    act(() => {
      dispatchMessage('operation:started', {
        operationId: 'op-clone',
        module: 'clone',
        description: 'Clone 3 object(s)',
      });
    });

    expect(useRecentOpsStore.getState().ops[0]?.type).toBe('seed');
  });

  it('files a checkpoint being taken under Checkpoints, with what it does and the org: it read "Automation"', () => {
    renderHook(() => useRecentOpsFeed());

    act(() => {
      dispatchMessage('operation:started', {
        operationId: 'op-take',
        module: 'checkpoint',
        description: 'Taking a checkpoint of DEV',
        action: 'checkpoint_take',
        orgId: 'org-1',
      });
    });

    expect(useRecentOpsStore.getState().ops[0]).toMatchObject({
      type: 'checkpoint',
      action: 'checkpoint_take',
      orgId: 'org-1',
    });
  });

  it('marks the op as success on operation:completed and keeps the label', () => {
    renderHook(() => useRecentOpsFeed());

    act(() => {
      dispatchMessage('operation:started', {
        operationId: 'op-2',
        module: 'sync',
        description: 'Syncing Contacts',
      });
    });
    act(() => {
      dispatchMessage('operation:completed', {
        operationId: 'op-2',
        result: { totalProcessed: 1200 },
      });
    });

    const op = useRecentOpsStore.getState().ops[0];
    expect(op?.status).toBe('success');
    expect(op?.label).toBe('Syncing Contacts');
    expect(op?.recordCount).toBe(1200);
  });

  it('marks the op as failed when it completes with a failure status', () => {
    // A seed that wrote nothing, a sync whose every record the org refused:
    // the run ends, says it failed, and was listed as a success.
    renderHook(() => useRecentOpsFeed());

    act(() => {
      dispatchMessage('operation:started', {
        operationId: 'op-4',
        module: 'seed',
        description: 'Seed data generation',
      });
    });
    act(() => {
      dispatchMessage('operation:completed', {
        operationId: 'op-4',
        result: { status: 'failure', totalRecords: 0 },
      });
    });

    expect(useRecentOpsStore.getState().ops[0]?.status).toBe('failed');
  });

  it.each([
    ['a Forge discovery or a snapshot, completed as aborted', { aborted: true }],
    ['a pipeline run, completed with a cancelled status', { status: 'cancelled', stepResults: 1 }],
  ])('marks the op as cancelled, not as a success: %s', (_what, result) => {
    renderHook(() => useRecentOpsFeed());

    act(() => {
      dispatchMessage('operation:started', {
        operationId: 'op-5',
        module: 'dataops',
        description: 'Backup 3 object(s)',
      });
    });
    act(() => {
      dispatchMessage('operation:completed', { operationId: 'op-5', result });
    });

    expect(useRecentOpsStore.getState().ops[0]?.status).toBe('cancelled');
  });

  it.each([
    ['a run that wrote part of what it was asked', { status: 'partial' }],
    ['a backup a cap cut short', { status: 'partial', totalRecords: 1500 }],
    ['a pipeline that carried on past a failed step', { status: 'completed_with_warnings' }],
    ['a Frozen load the org refused part of', { status: 'completed-with-errors' }],
    ['a rewind the org changed again under its writes', { status: 'unstable' }],
  ])('marks the op as partial, not as a success: %s', (_what, result) => {
    renderHook(() => useRecentOpsFeed());

    act(() => {
      dispatchMessage('operation:started', {
        operationId: 'op-6',
        module: 'seed',
        description: 'Seed data generation',
      });
    });
    act(() => {
      dispatchMessage('operation:completed', { operationId: 'op-6', result });
    });

    expect(useRecentOpsStore.getState().ops[0]?.status).toBe('partial');
  });

  it('marks the op as failed when it completes refused: a rewind or a take a gate held back', () => {
    renderHook(() => useRecentOpsFeed());

    act(() => {
      dispatchMessage('operation:started', {
        operationId: 'op-7',
        module: 'checkpoint',
        description: "Rewinding DEV-SB to 'Before UAT'",
      });
    });
    act(() => {
      dispatchMessage('operation:completed', {
        operationId: 'op-7',
        result: { status: 'refused', code: 'UNDELETABLE_UNATTENDED' },
      });
    });

    expect(useRecentOpsStore.getState().ops[0]?.status).toBe('failed');
  });

  it('marks the op as failed on operation:failed', () => {
    renderHook(() => useRecentOpsFeed());

    act(() => {
      dispatchMessage('operation:started', {
        operationId: 'op-3',
        module: 'forge',
        description: 'Executing forge operation',
      });
    });
    act(() => {
      dispatchMessage('operation:failed', {
        operationId: 'op-3',
        error: 'boom',
        retryable: false,
      });
    });

    expect(useRecentOpsStore.getState().ops[0]?.status).toBe('failed');
  });

  it('updates in place when operation:started repeats for the same id', () => {
    renderHook(() => useRecentOpsFeed());

    act(() => {
      dispatchMessage('operation:started', {
        operationId: 'op-4',
        module: 'seed',
        description: 'First attempt',
      });
    });
    act(() => {
      dispatchMessage('operation:started', {
        operationId: 'op-4',
        module: 'seed',
        description: 'Retry',
      });
    });

    const ops = useRecentOpsStore.getState().ops;
    expect(ops).toHaveLength(1);
    expect(ops[0]?.label).toBe('Retry');
  });

  it('ignores terminal events for unknown operations', () => {
    renderHook(() => useRecentOpsFeed());

    act(() => {
      dispatchMessage('operation:completed', { operationId: 'ghost', result: {} });
    });

    expect(useRecentOpsStore.getState().ops).toHaveLength(0);
  });
});

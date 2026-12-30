import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { SyncExecutionResult } from '@sandforge/shared';
import { useStoppedSyncRun } from './useStoppedSyncRun';

const RUN: SyncExecutionResult = {
  configId: 'cfg',
  operationId: 'run-1',
  status: 'failure',
  objectResults: [
    {
      objectApiName: 'Account',
      operation: 'insert',
      processed: 2,
      success: 2,
      failed: 0,
      skipped: 0,
      conflictCount: 0,
      errors: [],
    },
  ],
  totalProcessed: 2,
  totalSuccess: 2,
  totalFailed: 0,
  totalSkipped: 0,
  duration: 1,
  timestamp: '2026-12-01T10:15:00.000Z',
};

const stopped = (correlationId: string, payload: Record<string, unknown>) =>
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { id: 'e1', type: 'sync:error', correlationId, payload },
      }),
    );
  });

describe('useStoppedSyncRun', () => {
  it('gives what the run had done by then, without the error its page says, until another request goes', () => {
    const { result, rerender } = renderHook(({ id }) => useStoppedSyncRun(id), {
      initialProps: { id: 'run-1' as string | null },
    });
    expect(result.current).toBeUndefined();

    stopped('run-1', { message: 'Refused', result: { ...RUN, error: 'Refused' } });
    expect(result.current).toEqual(RUN);

    rerender({ id: 'run-2' });
    expect(result.current).toBeUndefined();
  });

  it('gives nothing of another request, of a run that wrote nothing, nor of a result it cannot draw', () => {
    const { result } = renderHook(() => useStoppedSyncRun('run-1'));

    stopped('run-2', { message: 'Refused', result: RUN });
    stopped('run-1', { message: 'Refused' });
    stopped('run-1', { message: 'Refused', result: { status: 'failure' } });
    expect(result.current).toBeUndefined();
  });
});

import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { runIdOf, useStoppedSeedRun } from './useStoppedSeedRun';

const stopped = (type: string, correlationId: string, payload: Record<string, unknown>) =>
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', { data: { id: 'e1', type, correlationId, payload } }),
    );
  });

describe('useStoppedSeedRun', () => {
  it('names the run its request’s error names, until another request goes', () => {
    const { result, rerender } = renderHook(({ id }) => useStoppedSeedRun('seed:error', id), {
      initialProps: { id: 'req-1' as string | null },
    });
    expect(result.current).toBeUndefined();

    stopped('seed:error', 'req-1', { message: 'INVALID_SESSION_ID', runId: 'run-1' });
    expect(result.current).toBe('run-1');

    rerender({ id: 'req-2' });
    expect(result.current).toBeUndefined();
  });

  it('leaves another request’s error, another channel, and an error that names no run', () => {
    const { result } = renderHook(() => useStoppedSeedRun('seed:csv:error', 'req-1'));

    stopped('seed:csv:error', 'req-2', { runId: 'run-1' });
    stopped('seed:error', 'req-1', { runId: 'run-1' });
    stopped('seed:csv:error', 'req-1', { message: 'refused' });
    expect(result.current).toBeUndefined();
  });

  it('names nothing before a request was sent', () => {
    const { result } = renderHook(() => useStoppedSeedRun('seed:error', null));

    stopped('seed:error', 'req-1', { runId: 'run-1' });
    expect(result.current).toBeUndefined();
  });
});

describe('runIdOf', () => {
  it('reads an id, and nothing else, of what a message carried', () => {
    expect(runIdOf({ runId: 'run-1' })).toBe('run-1');
    expect(runIdOf({ runId: '' })).toBeUndefined();
    expect(runIdOf({ runId: 4 })).toBeUndefined();
    expect(runIdOf(undefined)).toBeUndefined();
  });
});

import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveOperationSnapshot } from '@sandforge/shared';
import '../../i18n';
import { useNotificationStore } from '../../stores/useNotificationStore';
import { useRunPause } from './useRunPause';

interface Sent {
  id: string;
  type: string;
  payload?: unknown;
}

const posted = vi.hoisted(() => ({ messages: [] as unknown[] }));
const vscodeApi = vi.hoisted(() => ({
  postMessage: (envelope: { payload: unknown }) => {
    posted.messages.push(envelope.payload);
  },
  getState: () => undefined,
  setState: () => undefined,
}));
vi.mock('../../hooks/useVSCodeApi', () => ({
  getVscodeApi: () => vscodeApi,
  useVSCodeApi: () => vscodeApi,
}));

const listed = (operationId: string, module: string): LiveOperationSnapshot => ({
  operationId,
  module,
  description: 'Run',
  status: 'running',
  percentage: 0,
  processedRecords: 0,
  totalRecords: 0,
  currentStep: 'Run',
  startedAt: '2026-11-01T10:15:00.000Z',
  elapsedMs: 0,
  recordsPerSecond: 0,
  pausable: true,
});

const OPERATIONS = [
  listed('sync-1', 'sync'),
  listed('forge-execute-1', 'forge'),
  listed('wv-autopilot', 'autopilot'),
];

const last = (): Sent => posted.messages.at(-1) as Sent;

/** The extension answers the last request. */
function answer(payload: Record<string, unknown>): void {
  const { id, type } = last();
  const data = { id: 'h-1', type: `${type}:response`, timestamp: 0, correlationId: id, payload };
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data }));
  });
}

describe('useRunPause', () => {
  beforeEach(() => {
    posted.messages = [];
    useNotificationStore.getState().clearAll();
  });

  it.each([
    ['sync-1', 'sync'],
    ['forge-execute-1', 'forge'],
    ['wv-autopilot', 'autopilot'],
  ])('holds %s and lets it go on, on the channels of %s', (operationId, module) => {
    const readAgain = vi.fn();
    const { result } = renderHook(() => useRunPause(OPERATIONS, readAgain));

    act(() => result.current.pause(operationId));
    expect(last()).toMatchObject({ type: `${module}:pause`, payload: { operationId } });
    answer({ success: true, operationId, paused: true });
    expect(readAgain).toHaveBeenCalledTimes(1);

    act(() => result.current.resume(operationId));
    expect(last()).toMatchObject({ type: `${module}:resume`, payload: { operationId } });
    answer({ success: true, operationId, paused: false });
    expect(readAgain).toHaveBeenCalledTimes(2);
    expect(useNotificationStore.getState().notifications).toEqual([]);
  });

  it.each([
    ['sync-1', 1],
    ['forge-execute-1', 1],
    // The extension says it itself, to every panel.
    ['wv-autopilot', 0],
  ])('says once that %s could not be paused, and reads the list again', (operationId, times) => {
    const readAgain = vi.fn();
    const { result } = renderHook(() => useRunPause(OPERATIONS, readAgain));

    act(() => result.current.pause(operationId));
    answer({ success: false, operationId, paused: false, error: 'It has ended' });

    expect(useNotificationStore.getState().notifications.map(({ title }) => title)).toEqual(
      Array.from({ length: times }, () => 'Could not pause or resume the run'),
    );
    expect(readAgain).toHaveBeenCalledTimes(1);
  });
});

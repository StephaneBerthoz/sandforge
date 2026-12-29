import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import type { AutopilotGraph, AutopilotNodeProgress, ExecutionPlan } from '@sandforge/shared';
import '../../../i18n';
import { useAutopilotStore } from '../../../stores/useAutopilotStore';
import { applyNodeProgress, applyRunCompleted } from '../autopilotRun';
import { LiveStats } from './LiveStats';

const elapsed = (): string | null => screen.getByTestId('live-stats-elapsed').textContent;

describe('LiveStats', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    const store = useAutopilotStore.getState();
    store.reset();
    store.setExecutionStatus('executing');
    store.updateLiveStats({ currentWave: 1, totalWaves: 2 });
  });
  afterEach(() => vi.useRealTimers());

  it('says how long the run has been going, and once it ended how long it took', () => {
    const store = useAutopilotStore.getState();
    store.setRun({ requestId: 'run-1', sentAt: Date.now() });
    render(<LiveStats />);
    // Sent, and still being checked: it has not started.
    expect(elapsed()).toBe('—');

    act(() => store.setRun({ requestId: 'run-1', sentAt: Date.now(), startedAt: Date.now() }));
    act(() => vi.advanceTimersByTime(7000));
    expect(elapsed()).toBe('7s');

    act(() => {
      store.setRun(null);
      store.setExecutionStatus('completed');
      store.updateLiveStats({ elapsedMs: 14_000 });
    });
    expect(elapsed()).toBe('14s');
  });

  it('says the wave under way out of those of the plan', () => {
    render(<LiveStats />);
    expect(screen.getByTestId('live-stats-wave').textContent).toBe('1 / 2');
  });

  it('says, of a run stopped in its first wave, that wave and not the last', () => {
    const waves = ['Account', 'Contact', 'Case', 'Order', 'Asset'];
    const store = useAutopilotStore.getState();
    store.setPlan({
      waves: waves.map((name, order) => ({ order, objects: [name], dependsOn: [] })),
    } as unknown as ExecutionPlan);
    store.setGraph({
      nodes: waves.map((objectApiName) => ({ objectApiName, status: 'pending' })),
      edges: [],
    } as unknown as AutopilotGraph);
    store.setRun({ requestId: 'run-1', sentAt: Date.now() });
    store.updateLiveStats({ totalWaves: 5 });
    const settle = (status: AutopilotNodeProgress['payload']['status']): void =>
      waves.forEach((objectName, wave) =>
        applyNodeProgress({
          id: 'ext-1',
          type: 'autopilot:node-progress',
          timestamp: Date.now(),
          correlationId: 'run-1',
          payload: { nodeId: objectName, objectName, status, wave },
        }),
      );
    settle('processing');
    settle('stopped');
    applyRunCompleted({
      id: 'ext-2',
      type: 'autopilot:completed',
      timestamp: Date.now(),
      correlationId: 'run-1',
      payload: {
        status: 'partial',
        totalRecords: 0,
        totalSuccessCount: 0,
        totalFailureCount: 0,
        totalElapsedMs: 900,
        totalApiCalls: 1,
        stopped: true,
      },
    });
    render(<LiveStats stopped />);

    expect(screen.getByTestId('live-stats-wave').textContent).toBe('1 / 5');
  });
});

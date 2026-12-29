import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import '../../../i18n';
import { useAutopilotStore } from '../../../stores/useAutopilotStore';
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
});

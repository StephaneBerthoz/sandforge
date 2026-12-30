import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import '../../i18n';
import { useSyncRunControls } from './useSyncRunControls';
import { useSyncRunsHeld } from './syncRunsHeld';

const posted = vi.hoisted(() => ({ messages: [] as Array<Record<string, unknown>> }));
const notified = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }));

const vscodeApi = vi.hoisted(() => ({
  postMessage: (envelope: { payload: Record<string, unknown> }) => {
    posted.messages.push(envelope.payload);
  },
  getState: () => undefined,
  setState: () => undefined,
}));

vi.mock('../../hooks/useVSCodeApi', () => ({
  getVscodeApi: () => vscodeApi,
  useVSCodeApi: () => vscodeApi,
}));

vi.mock('../../stores/useNotificationStore', () => ({
  useNotificationStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      addNotification: (n: Record<string, unknown>) => {
        notified.calls.push(n);
        return 'n';
      },
    }),
}));

/** The last request of `type` the page sent. */
function sent(type: string): Record<string, unknown> {
  const message = [...posted.messages].reverse().find((m) => m.type === type);
  if (!message) throw new Error(`no ${type} was sent`);
  return message;
}

/** The host answers the request `to`. */
function answer(type: string, to: Record<string, unknown>, payload: Record<string, unknown>) {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          id: `host-${String(to.id)}`,
          type,
          timestamp: Date.now(),
          correlationId: to.id,
          payload,
        },
      }),
    );
  });
}

describe('useSyncRunControls', () => {
  beforeEach(() => {
    useSyncRunsHeld.setState({ held: new Set() });
    posted.messages = [];
    notified.calls = [];
  });

  it('cancels on the channel Live Operations cancels on, naming its own run', () => {
    const { result } = renderHook(() => useSyncRunControls('wv-run-1', 'run'));

    act(() => result.current.cancel());

    expect(sent('execution:abort').payload).toEqual({ operationId: 'wv-run-1' });
    expect(result.current.cancelRequested).toBe(true);
  });

  it('says so when the extension refuses the cancel, and offers it again', () => {
    const { result } = renderHook(() => useSyncRunControls('wv-run-1', 'run'));

    act(() => result.current.cancel());
    answer('execution:abort:response', sent('execution:abort'), {
      success: false,
      error: 'Operation already finished',
    });

    expect(result.current.cancelRequested).toBe(false);
    expect(notified.calls).toEqual([
      expect.objectContaining({
        level: 'warning',
        title: 'Could not stop the run',
        message: 'The run is no longer in progress, or it was not started from this window.',
      }),
    ]);
  });

  // The same refusal said "Could not cancel the run" under Stop the run, and
  // named a run under the simulation's button: each says it in its button's
  // words, Stop the simulation.
  it('says a simulation could not be stopped in the words of its own button', () => {
    const { result } = renderHook(() => useSyncRunControls('wv-dry-1', 'simulation'));

    act(() => result.current.cancel());
    answer('execution:abort:response', sent('execution:abort'), {
      success: false,
      error: 'Operation already finished',
    });

    expect(notified.calls).toEqual([
      expect.objectContaining({
        level: 'warning',
        title: 'Could not stop the simulation',
        message: 'The simulation is no longer in progress, or it was not started from this window.',
      }),
    ]);
  });

  it('is paused only once the extension says the run is held, and resumed the same way', () => {
    const { result } = renderHook(() => useSyncRunControls('wv-run-1', 'run'));

    act(() => result.current.pause());
    expect(sent('sync:pause').payload).toEqual({ operationId: 'wv-run-1' });
    expect(result.current.paused).toBe(false);
    expect(result.current.pending).toBe(true);

    answer('sync:pause:response', sent('sync:pause'), {
      success: true,
      operationId: 'wv-run-1',
      paused: true,
    });
    expect(result.current.paused).toBe(true);
    expect(result.current.pending).toBe(false);

    act(() => result.current.resume());
    answer('sync:resume:response', sent('sync:resume'), {
      success: true,
      operationId: 'wv-run-1',
      paused: false,
    });
    expect(result.current.paused).toBe(false);
  });

  it('comes back paused, with its Resume, once the History tab was looked at meanwhile', () => {
    const { result, unmount } = renderHook(() => useSyncRunControls('wv-run-1', 'run'));
    act(() => result.current.pause());
    answer('sync:pause:response', sent('sync:pause'), {
      success: true,
      operationId: 'wv-run-1',
      paused: true,
    });
    unmount();

    const again = renderHook(() => useSyncRunControls('wv-run-1', 'run'));
    expect(again.result.current.paused).toBe(true);
  });

  it('follows the pause and the resume asked from Live Operations', () => {
    const { result } = renderHook(() => useSyncRunControls('wv-run-1', 'run'));
    const fromTheMonitor = { id: 'monitor-1' };

    answer('sync:pause:response', fromTheMonitor, {
      success: true,
      operationId: 'wv-run-1',
      paused: true,
    });
    expect(result.current.paused).toBe(true);
    answer('sync:resume:response', fromTheMonitor, {
      success: true,
      operationId: 'wv-run-1',
      paused: false,
    });
    expect(result.current.paused).toBe(false);
    expect(notified.calls).toEqual([]);
  });

  it('says a pause was refused for a run that is no longer there, and stays unpaused', () => {
    const { result } = renderHook(() => useSyncRunControls('wv-run-1', 'run'));

    act(() => result.current.pause());
    answer('sync:pause:response', sent('sync:pause'), {
      success: false,
      operationId: 'wv-run-1',
      paused: false,
      error: 'No sync with this id is running',
    });

    expect(result.current.paused).toBe(false);
    expect(notified.calls).toEqual([
      expect.objectContaining({ title: 'Could not pause or resume the run' }),
    ]);
  });

  it('starts another run as nothing has been asked of it', () => {
    const { result, rerender } = renderHook(({ id }) => useSyncRunControls(id, 'run'), {
      initialProps: { id: 'wv-run-1' as string | null },
    });
    act(() => result.current.pause());
    answer('sync:pause:response', sent('sync:pause'), {
      success: true,
      operationId: 'wv-run-1',
      paused: true,
    });
    expect(result.current.paused).toBe(true);

    rerender({ id: 'wv-run-2' });
    expect(result.current.paused).toBe(false);
    expect(result.current.cancelRequested).toBe(false);
  });

  it('sends nothing when there is no run to name', () => {
    const { result } = renderHook(() => useSyncRunControls(null, 'run'));

    act(() => {
      result.current.pause();
      result.current.cancel();
    });

    expect(posted.messages).toEqual([]);
  });
});

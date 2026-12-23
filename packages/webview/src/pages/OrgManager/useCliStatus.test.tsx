import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import '../../i18n';
import { useCliStatus } from './useCliStatus';

const postMessage = vi.fn();
const vscodeApi = { postMessage, getState: () => undefined, setState: () => undefined };
vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => vscodeApi,
  getVscodeApi: () => vscodeApi,
}));

/** The ids of the checks asked of the host, in order. */
function checks(): string[] {
  return postMessage.mock.calls
    .map(([envelope]) => (envelope as { payload: { id: string; type: string } }).payload)
    .filter((message) => message.type === 'org:cli-status')
    .map((message) => message.id);
}

function fromHost(message: Record<string, unknown>): void {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data: { timestamp: 0, ...message } }));
  });
}

/** Answer the last check asked. */
function answer(payload: Record<string, unknown>): void {
  fromHost({
    id: 'host',
    type: 'org:cli-status:response',
    correlationId: checks().at(-1),
    payload,
  });
}

const missing = { available: false, cli: 'missing', orgCount: 0 };
const found = { available: true, cli: 'found', orgCount: 2 };
const comeBack = (): void => {
  act(() => {
    window.dispatchEvent(new Event('focus'));
  });
};

describe('useCliStatus', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    postMessage.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits longer than the 30 s the host gives a slow CLI, so its answer still arrives', () => {
    const { result } = renderHook(() => useCliStatus(false, vi.fn()));
    act(() => {
      vi.advanceTimersByTime(31_000);
    });

    answer({ available: false, cli: 'timedOut', orgCount: 1 });

    expect(result.current.state).toBe('timedOut');
    expect(result.current.checking).toBe(false);
  });

  it('asks again when the window comes back to the page while the CLI is missing', () => {
    const { result } = renderHook(() => useCliStatus(false, vi.fn()));
    answer(missing);
    expect(result.current).toMatchObject({ state: 'missing', checkedAgain: false });

    comeBack();
    comeBack();
    // One check at a time, however often the window is left meanwhile.
    expect(checks()).toHaveLength(2);
    expect(result.current).toMatchObject({
      state: 'missing',
      checking: true,
      checkedAgain: true,
      askedAgain: false,
    });

    answer(found);
    expect(result.current).toMatchObject({ state: 'found', orgCount: 2 });
    comeBack();
    expect(checks()).toHaveLength(2);
  });

  it('asks again when the tab of the page is shown, not when it is hidden', () => {
    renderHook(() => useCliStatus(false, vi.fn()));
    answer(missing);

    fromHost({ id: 'v1', type: 'panel:visibility', payload: { visible: false } });
    expect(checks()).toHaveLength(1);
    fromHost({ id: 'v2', type: 'panel:visibility', payload: { visible: true } });
    expect(checks()).toHaveLength(2);
  });

  it('asks again on return once a connection was stopped for want of the CLI', () => {
    const { rerender } = renderHook(({ refused }) => useCliStatus(refused, vi.fn()), {
      initialProps: { refused: false },
    });
    answer(found);
    rerender({ refused: true });

    comeBack();

    expect(checks()).toHaveLength(2);
  });

  it('tells of each answer, which is newer than the refusal it follows', () => {
    const onAnswer = vi.fn();
    const { result } = renderHook(() => useCliStatus(true, onAnswer));
    answer(missing);
    act(() => result.current.check());
    answer(found);

    expect(onAnswer).toHaveBeenCalledTimes(2);
  });

  it('reads an answer that says only whether the CLI is available', () => {
    const { result } = renderHook(() => useCliStatus(false, vi.fn()));
    expect(result.current.state).toBeUndefined();
    answer({ available: false, orgCount: 0 });

    expect(result.current.state).toBe('missing');
  });
});

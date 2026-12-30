import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useNow } from './useNow';

/** Hide the page, or show it again, as the editor does. */
function pageHidden(hidden: boolean): void {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(hidden);
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('useNow', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000 });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reads the time again at each interval, and no more once gone', () => {
    const { result, unmount } = renderHook(() => useNow(1_000));
    expect(result.current).toBe(1_000_000);

    act(() => vi.advanceTimersByTime(3_000));
    expect(result.current).toBe(1_003_000);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops while the page is hidden, and reads the time as it is shown again', () => {
    const { result } = renderHook(() => useNow(1_000));

    act(() => pageHidden(true));
    expect(vi.getTimerCount()).toBe(0);
    act(() => vi.advanceTimersByTime(60_000));
    expect(result.current).toBe(1_000_000);

    act(() => pageHidden(false));
    expect(result.current).toBe(1_060_000);
    act(() => vi.advanceTimersByTime(1_000));
    expect(result.current).toBe(1_061_000);
  });

  it('reads it once when nothing is to be followed', () => {
    renderHook(() => useNow(null));
    expect(vi.getTimerCount()).toBe(0);
  });
});

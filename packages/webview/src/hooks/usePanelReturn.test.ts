import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { usePanelReturn } from './usePanelReturn';

const shown = (visible: boolean): void => {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { id: 'v-1', type: 'panel:visibility', timestamp: 1, payload: { visible } },
      }),
    );
  });
};
const windowGets = (event: 'blur' | 'focus'): void => {
  act(() => {
    window.dispatchEvent(new Event(event));
  });
};

describe('usePanelReturn', () => {
  it('tells of the tab shown again, not of one already shown', () => {
    const onReturn = vi.fn();
    const { result } = renderHook(() => usePanelReturn(onReturn));
    shown(true);
    expect(onReturn).not.toHaveBeenCalled();
    shown(false);
    expect(result.current.current).toBe(true);
    shown(true);
    expect(onReturn).toHaveBeenCalledTimes(1);
    expect(result.current.current).toBe(false);
  });

  it('tells of the window brought back to the front, not of the focus the page opens with', () => {
    const onReturn = vi.fn();
    renderHook(() => usePanelReturn(onReturn));
    windowGets('focus');
    expect(onReturn).not.toHaveBeenCalled();
    windowGets('blur');
    windowGets('focus');
    windowGets('focus');
    expect(onReturn).toHaveBeenCalledTimes(1);
  });

  it('calls the latest function given, and none once the page is gone', () => {
    const [first, second] = [vi.fn(), vi.fn()];
    const { rerender, unmount } = renderHook(({ then }) => usePanelReturn(then), {
      initialProps: { then: first },
    });
    rerender({ then: second });
    shown(false);
    shown(true);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    unmount();
    windowGets('blur');
    windowGets('focus');
    expect(second).toHaveBeenCalledTimes(1);
  });
});

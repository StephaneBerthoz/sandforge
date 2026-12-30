import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { throttle } from './throttle.js';

describe('throttle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends the first call at once, then the last one of each delay', () => {
    const sent = vi.fn();
    const post = throttle(sent, 100);

    post(1);
    post(2);
    post(3);
    expect(sent.mock.calls).toEqual([[1]]);

    vi.advanceTimersByTime(99);
    expect(sent.mock.calls).toEqual([[1]]);
    vi.advanceTimersByTime(1);
    expect(sent.mock.calls).toEqual([[1], [3]]);

    // The delay over, the next goes at once.
    vi.advanceTimersByTime(100);
    post(4);
    expect(sent.mock.calls).toEqual([[1], [3], [4]]);
  });

  it('sends on a flush the call it holds, once, and nothing when it holds none', () => {
    const sent = vi.fn();
    const post = throttle(sent, 100);

    post.flush();
    expect(sent).not.toHaveBeenCalled();

    post(1);
    post(2);
    post.flush();
    post.flush();
    vi.advanceTimersByTime(500);
    expect(sent.mock.calls).toEqual([[1], [2]]);
  });
});

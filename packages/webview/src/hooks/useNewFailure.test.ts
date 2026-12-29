import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useNewFailure } from './useNewFailure';

const draw = (...first: (string | null)[]) => {
  const told = vi.fn();
  const { rerender } = renderHook(({ failures }) => useNewFailure(failures, told), {
    initialProps: { failures: first },
  });
  return { told, now: (...failures: (string | null)[]) => rerender({ failures }) };
};

describe('useNewFailure', () => {
  it('tells of the failure that came, whatever stands before it', () => {
    const { told, now } = draw(null, null);
    now('The restore was refused', null);
    now('The restore was refused', 'The masking was refused');
    expect(told.mock.calls).toEqual([['The restore was refused'], ['The masking was refused']]);
  });

  it('tells of it once, and again when the same request fails of it again', () => {
    const { told, now } = draw('Refused');
    now('Refused');
    expect(told).toHaveBeenCalledTimes(1);
    now(null);
    now('Refused');
    expect(told).toHaveBeenCalledTimes(2);
  });
});

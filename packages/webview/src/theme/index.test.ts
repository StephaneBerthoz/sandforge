import { describe, it, expect } from 'vitest';
import { cn } from './index';

describe('cn', () => {
  it('should merge simple classes', () => {
    expect(cn('px-2', 'py-1')).toBe('px-2 py-1');
  });

  it('should resolve conflicting Tailwind classes', () => {
    const result = cn('px-2', 'px-4');
    expect(result).toBe('px-4');
  });

  it('should handle conditional classes via clsx', () => {
    // `false && 'x'` collapses to `false` — feed the falsy value directly
    // (constant-binary expressions are lint-gated).
    const result = cn('base', false, 'visible');
    expect(result).toBe('base visible');
  });

  it('should handle undefined and null inputs', () => {
    const result = cn('base', undefined, null, 'end');
    expect(result).toBe('base end');
  });

  it('should handle object syntax', () => {
    const result = cn({ 'text-status-error': true, 'text-status-info': false });
    expect(result).toBe('text-status-error');
  });
});

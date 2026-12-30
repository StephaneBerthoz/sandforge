import { describe, expect, it, vi } from 'vitest';
import { heldButton } from './heldButton';

describe('heldButton', () => {
  it('answers its clicks while nothing holds it', () => {
    const start = vi.fn();
    const props = heldButton(start, { busy: false });
    expect(props).toEqual({
      disabled: false,
      'aria-disabled': undefined,
      'aria-busy': undefined,
      onClick: start,
    });
  });

  it('says it is busy and ignores its clicks while its work goes on, never disabled, which loses the keyboard', () => {
    const props = heldButton(vi.fn(), { busy: true, unavailable: true });
    expect(props).toEqual({
      disabled: false,
      'aria-disabled': true,
      'aria-busy': true,
      onClick: undefined,
    });
  });

  it('is disabled while it has nothing to act on', () => {
    expect(heldButton(vi.fn(), { busy: false, unavailable: true }).disabled).toBe(true);
  });
});

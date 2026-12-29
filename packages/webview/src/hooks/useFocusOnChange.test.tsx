import { describe, it, expect, afterEach, vi } from 'vitest';
import React, { StrictMode, useRef } from 'react';
import { cleanup, render } from '@testing-library/react';
import { useFocusOnChange } from './useFocusOnChange';

interface ScreenProps {
  phase: string;
  onMount?: boolean;
}

/** A screen that draws one phase at a time, each with its control and its heading. */
function Screen({ phase, onMount }: ScreenProps): React.ReactElement {
  const scope = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useFocusOnChange(heading, phase, { scope, onMount });
  return (
    <>
      <button data-testid="outside">outside</button>
      <div ref={scope} data-testid="scope">
        <h2 ref={heading} tabIndex={-1} data-testid="heading">
          {phase}
        </h2>
        <button key={phase} data-testid={`control-${phase}`}>
          {phase}
        </button>
        <button data-testid="kept">kept</button>
      </div>
    </>
  );
}

function byTestId(id: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  if (!el) throw new Error(`missing ${id}`);
  return el;
}

afterEach(() => {
  cleanup();
});

describe('useFocusOnChange', () => {
  it('leaves the focus alone on the first render', () => {
    render(<Screen phase="confirm" />);
    expect(document.activeElement).toBe(document.body);
  });

  it('takes the focus on the first render when asked to, once under StrictMode', () => {
    render(
      <StrictMode>
        <Screen phase="confirm" onMount />
      </StrictMode>,
    );
    expect(document.activeElement).toBe(byTestId('heading'));
  });

  it('hands the target the focus the control that changed the phase dropped', () => {
    const { rerender } = render(<Screen phase="confirm" />);
    byTestId('control-confirm').focus();
    rerender(<Screen phase="executing" />);
    expect(document.activeElement).toBe(byTestId('heading'));
  });

  it('takes the focus from a control inside the screen that stayed', () => {
    const { rerender } = render(<Screen phase="confirm" />);
    byTestId('kept').focus();
    rerender(<Screen phase="results" />);
    expect(document.activeElement).toBe(byTestId('heading'));
  });

  it('leaves the focus on a control outside the screen', () => {
    const { rerender } = render(<Screen phase="confirm" />);
    byTestId('outside').focus();
    rerender(<Screen phase="results" />);
    expect(document.activeElement).toBe(byTestId('outside'));
  });

  it('leaves the page where it is when the screen already starts in sight, and scrolls to one that does not', () => {
    // A step taller than what is left of the window was scrolled whole into
    // view, and took the header, the ribbon and the steps above it out of it.
    const { rerender } = render(<Screen phase="confirm" />);
    const heading = byTestId('heading');
    const focus = vi.spyOn(heading, 'focus');
    const startsAt = (top: number): void => {
      vi.spyOn(heading, 'getBoundingClientRect').mockReturnValue({ top } as DOMRect);
    };

    startsAt(245);
    rerender(<Screen phase="executing" />);
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });

    // Above the window, the page scrolled down, or low in it: brought into sight.
    startsAt(-300);
    rerender(<Screen phase="results" />);
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: false });
    startsAt(window.innerHeight - 10);
    rerender(<Screen phase="confirm" />);
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: false });
    expect(focus).toHaveBeenCalledTimes(3);
  });

  it('does nothing when the key did not change', () => {
    const { rerender } = render(<Screen phase="confirm" />);
    byTestId('kept').focus();
    rerender(<Screen phase="confirm" />);
    expect(document.activeElement).toBe(byTestId('kept'));
  });
});

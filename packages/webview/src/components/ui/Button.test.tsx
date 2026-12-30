import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Button } from './Button';

/* Mock framer-motion to render plain elements in tests */
const MOTION_KEYS = new Set([
  'variants',
  'initial',
  'animate',
  'whileHover',
  'whileTap',
  'transition',
  'exit',
]);

vi.mock('framer-motion', async () => {
  const React = await import('react');
  const mockButton = React.forwardRef<HTMLButtonElement, Record<string, unknown>>((props, ref) => {
    const filtered: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(props)) {
      if (!MOTION_KEYS.has(k)) filtered[k] = v;
    }
    return React.createElement('button', { ...filtered, ref });
  });
  const mockDiv = React.forwardRef<HTMLDivElement, Record<string, unknown>>((props, ref) => {
    const filtered: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(props)) {
      if (!MOTION_KEYS.has(k)) filtered[k] = v;
    }
    return React.createElement('div', { ...filtered, ref });
  });
  return {
    m: { button: mockButton, div: mockDiv },
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  };
});

describe('Button', () => {
  it('should render children text', () => {
    render(<Button>Click me</Button>);
    expect(screen.getByRole('button', { name: 'Click me' })).toBeDefined();
  });

  it('should apply primary variant classes by default', () => {
    render(<Button>Primary</Button>);
    const btn = screen.getByRole('button');
    expect(btn.className).toContain('bg-(--vscode-button-background');
  });

  it('should apply secondary variant classes', () => {
    render(<Button variant="secondary">Sec</Button>);
    const btn = screen.getByRole('button');
    expect(btn.className).toContain('bg-(--vscode-button-secondaryBackground');
    // Its outline is what shows where a theme gives it no background.
    expect(btn.className).toContain('outline-(--sf-button-secondary-border)');
  });

  it('should apply danger variant classes', () => {
    render(<Button variant="danger">Delete</Button>);
    const btn = screen.getByRole('button');
    // The severity token as fill, the editor background as label: white on
    // errorForeground read 2.5:1 on Dark+.
    expect(btn.className).toContain('bg-status-error');
    expect(btn.className).toContain('text-(--sf-bg-primary)');
    expect(btn.className).not.toContain('text-white');
  });

  it('should apply size classes', () => {
    render(<Button size="lg">Large</Button>);
    const btn = screen.getByRole('button');
    expect(btn.className).toContain('px-4');
  });

  it('should be disabled when disabled prop is set', () => {
    render(<Button disabled>Disabled</Button>);
    const btn = screen.getByRole('button') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
  });

  it('answers no click while it loads, and keeps the keyboard of the press that started it', () => {
    const handler = vi.fn();
    const { rerender } = render(<Button onClick={handler}>Scan</Button>);
    const btn = screen.getByRole('button') as HTMLButtonElement;
    btn.focus();

    // With another reason to be off beside it, as a page that is busy gives.
    for (const disabled of [false, true]) {
      rerender(
        <Button loading disabled={disabled} onClick={handler}>
          Scan
        </Button>,
      );
      expect(btn.disabled).toBe(false);
      expect(btn.getAttribute('aria-disabled')).toBe('true');
      expect(btn.getAttribute('aria-busy')).toBe('true');
      expect(btn.querySelector('[role="status"]')).not.toBeNull();
      expect(btn.className).toContain('opacity-50');
      expect(document.activeElement).toBe(btn);
      fireEvent.click(btn);
    }
    expect(handler).not.toHaveBeenCalled();

    rerender(<Button onClick={handler}>Scan</Button>);
    expect(btn.getAttribute('aria-disabled')).toBeNull();
    expect(document.activeElement).toBe(btn);
  });

  it('should call onClick handler', () => {
    const handler = vi.fn();
    render(<Button onClick={handler}>Click</Button>);
    fireEvent.click(screen.getByRole('button'));
    expect(handler).toHaveBeenCalledOnce();
  });

  it('should render icon when provided', () => {
    render(<Button icon={<span data-testid="icon">★</span>}>With Icon</Button>);
    expect(screen.getByTestId('icon')).toBeDefined();
  });

  it('should merge custom className', () => {
    render(<Button className="my-custom">Custom</Button>);
    const btn = screen.getByRole('button');
    expect(btn.className).toContain('my-custom');
  });

  describe('kept focusable while disabled', () => {
    // A focused button that takes the `disabled` attribute hands the focus to
    // the page; one that says it is disabled keeps it.

    it('says it is disabled instead of taking the attribute, looks it, and ignores its click', () => {
      const handler = vi.fn();
      render(
        <Button disabled focusableWhenDisabled onClick={handler}>
          Next
        </Button>,
      );
      const btn = screen.getByRole('button') as HTMLButtonElement;

      expect(btn.disabled).toBe(false);
      expect(btn.getAttribute('aria-disabled')).toBe('true');
      expect(btn.className).toContain('opacity-50');
      fireEvent.click(btn);
      expect(handler).not.toHaveBeenCalled();
    });

    it('is an ordinary button while it can be used', () => {
      const handler = vi.fn();
      render(
        <Button focusableWhenDisabled onClick={handler}>
          Next
        </Button>,
      );
      const btn = screen.getByRole('button') as HTMLButtonElement;

      expect(btn.getAttribute('aria-disabled')).toBeNull();
      expect(btn.className).not.toContain('opacity-50');
      fireEvent.click(btn);
      expect(handler).toHaveBeenCalledOnce();
    });

    it('takes the attribute as before without being asked to stay focusable', () => {
      render(<Button disabled>Next</Button>);
      const btn = screen.getByRole('button') as HTMLButtonElement;

      expect(btn.disabled).toBe(true);
      expect(btn.getAttribute('aria-disabled')).toBeNull();
    });
  });
});

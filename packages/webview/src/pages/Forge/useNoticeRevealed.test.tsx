import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { useForgeRunGateStore } from './runGate';
import { useNoticeRevealed } from './useNoticeRevealed';

/** Whether the system asks for reduced motion, as framer-motion reads it. */
const motion = vi.hoisted(() => ({ reduced: false }));
vi.mock('framer-motion', async (importOriginal) => ({
  ...(await importOriginal<typeof import('framer-motion')>()),
  useReducedMotion: () => motion.reduced,
}));

const Notice = ({ shown }: { shown: object | null }): React.ReactElement | null => {
  const ref = useNoticeRevealed(shown);
  return shown ? <div ref={ref} tabIndex={-1} data-testid="notice" /> : null;
};

/** Let the frame the notice waits for pass. */
const nextFrame = (): Promise<void> =>
  act(() => new Promise<void>((resolve) => void requestAnimationFrame(() => resolve())));

const scrollIntoView = vi.fn();
const SHOWN = { code: 'RETRY_TOO_SOON' };

beforeEach(() => {
  motion.reduced = false;
  scrollIntoView.mockClear();
  Element.prototype.scrollIntoView = scrollIntoView;
  useForgeRunGateStore.getState().clear();
});

afterEach(() => {
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
});

describe('a notice brought into view', () => {
  it('scrolls to it and hands it the keyboard, once', async () => {
    const first = render(<Notice shown={SHOWN} />);
    await nextFrame();
    expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({
      block: 'nearest',
      behavior: 'smooth',
    });
    expect(document.activeElement).toBe(screen.getByTestId('notice'));
    expect(useForgeRunGateStore.getState().revealed).toBe(true);

    // The page left and come back to draws it again, and moves nothing.
    first.unmount();
    render(<Notice shown={SHOWN} />);
    await nextFrame();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it('jumps rather than glides where motion is reduced', async () => {
    motion.reduced = true;
    render(<Notice shown={SHOWN} />);
    await nextFrame();
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', behavior: 'auto' });
  });

  it('leaves the keyboard where the user put it', async () => {
    render(
      <>
        <button type="button" data-testid="elsewhere" />
        <Notice shown={SHOWN} />
      </>,
    );
    screen.getByTestId('elsewhere').focus();
    await nextFrame();
    expect(document.activeElement).toBe(screen.getByTestId('elsewhere'));
  });

  it('does nothing while there is none', async () => {
    render(<Notice shown={null} />);
    await nextFrame();
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(useForgeRunGateStore.getState().revealed).toBe(false);
  });
});

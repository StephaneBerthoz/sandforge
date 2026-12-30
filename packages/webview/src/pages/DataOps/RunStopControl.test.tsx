import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '../../i18n';
import en from '../../i18n/locales/en.json';
import { RunStopControl } from './RunStopControl';
import { keyboardOn, pressFromTheKeyboard } from '../../test/keyboardFocus';
import { useOutcomeFocus } from '../../hooks/useOutcomeFocus';

describe('RunStopControl', () => {
  it('sends the cancel once clicked, and says nothing more until it is sent', () => {
    const onStop = vi.fn();
    render(<RunStopControl onStop={onStop} requested={false} testId="backup-stop" />);

    expect(screen.queryByTestId('backup-stop-stopping')).toBeNull();
    fireEvent.click(screen.getByTestId('backup-stop'));

    expect(onStop).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('backup-stop').textContent).toBe(en.common.stopRun);
  });

  it('keeps the keyboard once pressed, and hands it to what says how the run ended', () => {
    function Run({ requested = false, ended = false }) {
      const line = useOutcomeFocus<HTMLParagraphElement>(ended ? 'ended' : null);
      return ended ? (
        <p ref={line} tabIndex={-1} data-testid="run-ended" />
      ) : (
        <RunStopControl onStop={vi.fn()} requested={requested} testId="run-stop" />
      );
    }
    // A run the page was opened on: no button of it started the run.
    const { rerender } = render(<Run />);
    pressFromTheKeyboard(screen.getByTestId('run-stop'));
    rerender(<Run requested />);
    expect(keyboardOn()).toBe('run-stop');

    rerender(<Run ended />);
    expect(keyboardOn()).toBe('run-ended');
  });

  it('is not offered twice once sent, and says what happens to what the run did', () => {
    const onStop = vi.fn();
    render(<RunStopControl onStop={onStop} requested testId="restore-stop" />);

    expect(screen.getByTestId('restore-stop').getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByTestId('restore-stop'));
    expect(onStop).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toBe(en.common.runStopping);
  });
});

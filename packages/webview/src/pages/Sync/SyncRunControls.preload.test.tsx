import { beforeEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '../../i18n';
import type { DangerConfirmProps } from '../../components/ui/DangerConfirm';

/**
 * The question Stop asks, fetched as a run starts. Its module is evaluated once
 * for as long as its registry lasts, and a test that drew it would have it in
 * before the next one asks for it: each test has a registry of its own.
 */
const question = { evaluated: 0, fails: false };

let SyncRunControls: (typeof import('./SyncRunControls'))['SyncRunControls'];
beforeEach(async () => {
  vi.resetModules();
  question.evaluated = 0;
  question.fails = false;
  vi.doMock('../../components/ui/DangerConfirm', () => {
    question.evaluated += 1;
    return {
      DangerConfirm: ({ open, onClose }: DangerConfirmProps) => {
        if (question.fails) throw new Error('question render failed');
        return (
          <button data-testid="question" data-open={open} onClick={onClose}>
            keep running
          </button>
        );
      },
    };
  });
  ({ SyncRunControls } = await import('./SyncRunControls'));
});

describe('SyncRunControls, the question Stop asks', () => {
  it('is fetched as a run starts, never for a simulation, and is drawn the moment Stop is pressed', async () => {
    const { rerender } = render(<SyncRunControls operationId="wv-sim-1" kind="simulation" />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(question.evaluated).toBe(0);

    rerender(<SyncRunControls operationId="wv-run-1" kind="run" />);
    await waitFor(() => expect(question.evaluated).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByTestId('question')).toBeNull();

    // On the spot: nothing awaited between the click and the question.
    fireEvent.click(screen.getByTestId('sync-cancel'));
    expect(screen.getByTestId('question').getAttribute('data-open')).toBe('true');

    // Closed, it stays to play its way out.
    fireEvent.click(screen.getByTestId('question'));
    expect(screen.getByTestId('question').getAttribute('data-open')).toBe('false');
  });

  it('says the run goes on when the question fails, and keeps the run’s controls', async () => {
    const reportedError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    question.fails = true;
    render(<SyncRunControls operationId="wv-run-1" kind="run" />);

    fireEvent.click(screen.getByTestId('sync-cancel'));
    const failed = await screen.findByTestId('sync-stop-failed');
    expect(failed.textContent).toContain('Monitor lists it under Live Operations');
    expect(screen.getByTestId('sync-stop-failed-reload')).toBeDefined();
    expect(screen.getByTestId('sync-pause')).toBeDefined();
    reportedError.mockRestore();
  });

  it('says the run waits for Production Guard when the question fails before the extension has begun it', async () => {
    const reportedError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    question.fails = true;
    render(<SyncRunControls operationId="wv-run-1" kind="run" began={false} />);

    fireEvent.click(screen.getByTestId('sync-cancel'));
    const failed = await screen.findByTestId('sync-stop-failed');
    expect(failed.textContent).toContain('has not started: it waits for Production Guard');
    expect(failed.textContent).not.toContain('The run goes on');
    reportedError.mockRestore();
  });
});

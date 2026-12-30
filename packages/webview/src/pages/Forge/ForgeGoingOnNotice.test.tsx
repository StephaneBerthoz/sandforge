import { beforeAll, describe, it, expect, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import i18n from '../../i18n';
import { ForgeGoingOnNotice } from './ForgeGoingOnNotice';
import { useForgeRunGateStore, type ForgeGoingOnRefused } from './runGate';
import { loadHintWords } from '../../hooks/useHintWords';

const refuse = (fields: Partial<ForgeGoingOnRefused>): void =>
  act(() =>
    useForgeRunGateStore
      .getState()
      .setRefused({ how: 'retry', forgeId: 'forge-1', message: '', ...fields }),
  );

const TOO_SOON =
  '6 Contact row(s) went in a call the target may still be running: retry the run from 10:28:23.';

beforeEach(() => {
  act(() => useForgeRunGateStore.getState().clear());
});

// The words of a hint, fetched by the first one shown, are in.
beforeAll(async () => {
  await loadHintWords();
});

describe('ForgeGoingOnNotice', () => {
  it('says nothing while nothing was refused, nor over the results of another run', () => {
    const { rerender } = render(<ForgeGoingOnNotice runId="forge-1" />);
    expect(screen.queryByTestId('forge-going-on-notice')).toBeNull();

    refuse({ code: 'RETRY_TOO_SOON', message: TOO_SOON });
    rerender(<ForgeGoingOnNotice runId="forge-2" />);
    expect(screen.queryByTestId('forge-going-on-notice')).toBeNull();
  });

  it('says a retry asked too soon with its hour, and nothing of a run unknown here', () => {
    // A frame under it said that what the run wrote was not known here, and
    // to clone again from Review: both false, and a second account the cost.
    refuse({ code: 'RETRY_TOO_SOON', message: TOO_SOON });
    render(<ForgeGoingOnNotice runId="forge-1" />);

    const notice = screen.getByTestId('forge-going-on-notice');
    expect(notice.getAttribute('role')).toBe('alert');
    expect(screen.getByTestId('forge-going-on-lead').textContent).toBe('The retry did not start.');
    expect(screen.getByTestId('forge-going-on-said').textContent).toBe(TOO_SOON);
    expect(within(notice).queryByTestId('error-hint')).toBeNull();
    expect(notice.textContent).toContain('Below are the results of the run it was to go on from.');
  });

  it.each([
    'RETRY_UNAVAILABLE',
    'RETRIED_SINCE',
    'RETRIED_SINCE_DELETED',
    'RETRY_ROOTS_GONE',
    'RESUME_UNAVAILABLE',
  ])('says %s in the language of the page alone, with its way out', (code) => {
    refuse({ code, message: 'The host says it in English.' });
    render(<ForgeGoingOnNotice runId="forge-1" />);

    expect(screen.queryByTestId('forge-going-on-said')).toBeNull();
    expect(screen.getByTestId('error-hint')).toBeTruthy();
  });

  it('sends a guard’s refusal back to these results, never to Review, with the reason it gave', () => {
    refuse({ code: 'GUARD_BLOCKED', message: 'Operation blocked by Production Guard: PRD.' });
    render(<ForgeGoingOnNotice runId="forge-1" />);

    expect(screen.getByTestId('forge-going-on-said').textContent).toContain('PRD.');
    const hint = screen.getByTestId('error-hint').textContent ?? '';
    expect(hint).toContain(i18n.t('errors.guardBlocked.goingOnAction'));
    expect(hint).not.toContain(i18n.t('errors.guardBlocked.action'));
  });

  it('says one that began and wrote nothing it reported apart from one that never started', () => {
    refuse({ code: 'FORGE_EXECUTE_ERROR', message: 'INVALID_SESSION_ID: Session expired' });
    const { rerender } = render(<ForgeGoingOnNotice runId="forge-1" />);
    expect(screen.getByTestId('forge-going-on-lead').textContent).toBe(
      i18n.t('forgeRun.wentOn.retryStopped'),
    );

    refuse({ how: 'resume', code: 'FORGE_EXECUTE_ERROR', message: 'INVALID_SESSION_ID: x' });
    rerender(<ForgeGoingOnNotice runId="forge-1" />);
    expect(screen.getByTestId('forge-going-on-lead').textContent).toBe(
      i18n.t('forgeRun.wentOn.resumeStopped'),
    );

    refuse({ how: 'resume', code: 'RESUME_ENDED', message: 'x' });
    rerender(<ForgeGoingOnNotice runId="forge-1" />);
    expect(screen.getByTestId('forge-going-on-lead').textContent).toBe(
      i18n.t('forgeRun.wentOn.resumeNotStarted'),
    );
  });

  it('tells, without alarm, of one the user stopped', () => {
    refuse({ code: 'CANCELLED', message: 'Cancelled', cancelled: true });
    render(<ForgeGoingOnNotice runId="forge-1" />);

    expect(screen.getByTestId('forge-going-on-notice').getAttribute('role')).toBe('status');
    expect(screen.getByTestId('forge-going-on-lead').textContent).toBe(
      i18n.t('forgeRun.wentOn.cancelled'),
    );
    expect(screen.queryByTestId('forge-going-on-said')).toBeNull();
  });

  it('goes once dismissed', () => {
    refuse({ code: 'RETRY_TOO_SOON', message: TOO_SOON });
    render(<ForgeGoingOnNotice runId="forge-1" />);
    fireEvent.click(screen.getByTestId('forge-going-on-dismiss'));
    expect(screen.queryByTestId('forge-going-on-notice')).toBeNull();
  });
});

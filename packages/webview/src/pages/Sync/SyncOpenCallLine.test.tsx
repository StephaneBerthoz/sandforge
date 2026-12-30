import { beforeEach, describe, expect, it } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import type { SyncRunRemovalInfo } from '@sandforge/shared';
import '../../i18n';
import { useRunDeletionStore } from '../../stores/useRunDeletionStore';
import { SyncOpenCallLine } from './SyncOpenCallLine';

const RUN: SyncRunRemovalInfo = {
  runId: 'run-9',
  configId: 'cfg-1',
  configName: 'Accounts',
  sourceOrgId: 'org-source',
  targetOrgId: 'org-dev',
  startedAt: '2026-10-14T08:00:00.000Z',
  created: 3,
  left: [{ objectApiName: 'Account', count: 3 }],
  inFlight: { objectApiName: 'Contact', rows: 1200 },
};

describe('SyncOpenCallLine', () => {
  beforeEach(() => useRunDeletionStore.setState({ byRun: {} }));

  it('names the call a run left without its answer', () => {
    render(<SyncOpenCallLine run={RUN} testId="call" />);
    expect(screen.getByTestId('call').textContent).toBe(
      'Its call of 1,200 Contact rows never got its answer back: those the target took are in ' +
        'the org but not listed here.',
    );
  });

  it('goes once a removal settled that call, and stays while one left it open', () => {
    // The list it came from is read once: it said the rows were in the org
    // over a removal that had swept them.
    render(<SyncOpenCallLine run={RUN} testId="call" />);
    const { note } = useRunDeletionStore.getState();
    act(() => note('run-9', { at: '2026-10-14T09:00:00.000Z', whole: false }));
    expect(screen.getByTestId('call')).toBeTruthy();

    act(() => note('run-9', { at: '2026-10-14T09:30:00.000Z', whole: true, callSettled: true }));
    expect(screen.queryByTestId('call')).toBeNull();
  });

  it('says nothing of a run with no such call, nor of one another window still writes', () => {
    const answered = { ...RUN };
    delete answered.inFlight;
    const { container, rerender } = render(<SyncOpenCallLine run={answered} testId="call" />);
    expect(container.textContent).toBe('');
    rerender(<SyncOpenCallLine run={{ ...RUN, runningElsewhere: true }} testId="call" />);
    expect(container.textContent).toBe('');
  });
});

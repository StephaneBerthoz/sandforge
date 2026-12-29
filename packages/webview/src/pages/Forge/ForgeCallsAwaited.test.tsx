import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import '../../i18n';
import { ForgeCallsAwaited } from './ForgeCallsAwaited';
import { useForgeStore } from '../../stores/useForgeStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { developerOrg } from '../Checkpoint/testing/checkpointFixtures';

/*
 * A run taken up a moment after it was killed wrote the ten contacts of its
 * last call a second time, the org still running that call. It waits for the
 * call, minutes at times: the screen says what for, and for how long at most.
 */
describe('ForgeCallsAwaited', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-01-05T14:02:00.000Z') });
    useForgeStore.getState().reset();
    useOrgStore.setState({ orgs: [developerOrg({ id: 'org-tgt', alias: 'dev' })] });
    useForgeStore.getState().setConfig({
      inputMode: 'org',
      depth: 'all',
      sourceOrgId: 'org-src',
      targetOrgId: 'org-tgt',
      anonymizePII: false,
      skipEmpty: false,
      batchSize: 'auto',
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('says nothing while no call is waited for', () => {
    render(<ForgeCallsAwaited />);

    expect(screen.queryByTestId('forge-calls-awaited')).toBeNull();
  });

  it('says the rows waited for and what is left, which goes down until the next word of it', () => {
    useForgeStore.setState({
      callsAwaited: {
        objects: [
          { objectApiName: 'Contact', rows: 10 },
          { objectApiName: 'Case', rows: 1_200 },
        ],
        leftMs: 480_000,
        saidAt: Date.now(),
      },
    });
    render(<ForgeCallsAwaited />);

    const why = screen.getByTestId('forge-calls-awaited-why');
    expect(why.getAttribute('role')).toBe('status');
    expect(why.textContent).toBe(
      'Waiting before anything is written: dev may still be running calls this run sent before it stopped, for Contact (10), Case (1,200). Written again now, those records could be there twice.',
    );
    const left = screen.getByTestId('forge-calls-awaited-left');
    expect(left.textContent).toBe(
      'The org is looked at again until it shows them, for 08:00 at most. “Stop the run” ends the wait, with nothing more written.',
    );

    act(() => {
      vi.advanceTimersByTime(61_000);
    });

    expect(left.textContent).toContain('for 06:59 at most');
  });

  it('never counts below nothing', () => {
    useForgeStore.setState({
      callsAwaited: {
        objects: [{ objectApiName: 'Contact', rows: 10 }],
        leftMs: 2_000,
        saidAt: Date.now(),
      },
    });
    render(<ForgeCallsAwaited />);

    act(() => {
      vi.advanceTimersByTime(30_000);
    });

    expect(screen.getByTestId('forge-calls-awaited-left').textContent).toContain('for 00:00');
  });
});

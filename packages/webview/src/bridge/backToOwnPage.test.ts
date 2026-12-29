import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import '../i18n';
import { backToOwnPage, notePageChanged, notePageLeft, useHoldsPage } from './backToOwnPage';
import { ALL_ROUTES, useAppStore, type ModuleRoute } from '../stores/useAppStore';
import { useNotificationStore } from '../stores/useNotificationStore';
import { useRecentOpsStore, type RecentOp } from '../stores/useRecentOpsStore';

describe('backToOwnPage', () => {
  const shown = () => useAppStore.getState().currentRoute;
  const notices = () => useNotificationStore.getState().notifications;
  const showing = (route: ModuleRoute): void => {
    useAppStore.setState({ currentRoute: route, navigationIntent: null });
  };
  const running = (type: RecentOp['type'], status: RecentOp['status'] = 'running'): void => {
    useRecentOpsStore.setState({ ops: [{ id: 'op', type, label: 'Run', status, timestamp: 1 }] });
  };

  beforeEach(() => {
    notePageLeft();
    useRecentOpsStore.setState({ ops: [] });
    // The notice of the test before goes with a return that is made.
    showing('recovery');
    backToOwnPage('recovery');
    useNotificationStore.setState({ notifications: [] });
  });

  it.each(ALL_ROUTES.filter((route) => route !== 'recovery'))(
    'comes back from %s when it holds nothing',
    (route) => {
      showing(route);

      backToOwnPage('recovery');

      expect(shown()).toBe('recovery');
      expect(notices()).toEqual([]);
    },
  );

  it('keeps a page something was changed on, says why and offers the way back', () => {
    showing('checkpoint');
    notePageChanged();

    backToOwnPage('recovery');

    expect(shown()).toBe('checkpoint');
    expect(notices()).toHaveLength(1);
    expect(notices()[0]).toMatchObject({
      title: 'Checkpoints stays open',
      message:
        'A run is under way there, or you changed something that leaving would lose. When you are done with it, click “Back to Back into service”.',
    });

    notices()[0].actions?.[0].onAction?.();
    expect(shown()).toBe('recovery');
  });

  it('keeps a page that waits for its own write, until it is answered', () => {
    showing('checkpoint');
    const { rerender, unmount } = renderHook(({ holds }) => useHoldsPage(holds), {
      initialProps: { holds: true },
    });

    backToOwnPage('recovery');
    expect(shown()).toBe('checkpoint');

    act(() => rerender({ holds: false }));
    backToOwnPage('recovery');
    expect(shown()).toBe('recovery');
    // The notice of the page that was kept goes with the return.
    expect(notices()).toEqual([]);

    showing('checkpoint');
    act(() => rerender({ holds: true }));
    act(() => unmount());
    backToOwnPage('recovery');
    expect(shown()).toBe('recovery');
  });

  it.each([
    ['sync', 'sync'],
    ['seed', 'seed'],
    ['forge', 'forge'],
    ['dataops', 'dataops'],
    ['checkpoint', 'automation'],
    ['autopilot', 'automation'],
  ] as const)('keeps %s while a run of it is under way, and not once it ended', (route, type) => {
    showing(route);
    running(type);
    backToOwnPage('home');
    expect(shown()).toBe(route);

    running(type, 'partial');
    backToOwnPage('home');
    expect(shown()).toBe('home');
  });

  it('is not held by the run of another page', () => {
    showing('monitor');
    running('sync');

    backToOwnPage('home');

    expect(shown()).toBe('home');
  });

  it('always comes back from Settings and Organizations, where a key was typed or an org picked', () => {
    for (const route of ['settings', 'orgs'] as const) {
      showing(route);
      notePageChanged();
      backToOwnPage('ai');
      expect(shown(), route).toBe('ai');
    }
  });

  it('keeps one notice whatever the number of times the command is run', () => {
    showing('checkpoint');
    notePageChanged();
    for (let run = 0; run < 5; run += 1) backToOwnPage('recovery');

    expect(notices()).toHaveLength(1);
  });
});

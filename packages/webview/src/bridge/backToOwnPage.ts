import { useEffect } from 'react';
import i18n from 'i18next';
import { useAppStore, type ModuleRoute } from '../stores/useAppStore';
import { useNotificationStore } from '../stores/useNotificationStore';
import { useRecentOpsStore, type RecentOp } from '../stores/useRecentOpsStore';

/**
 * The pages a module sends its user to before it can serve: Settings for the
 * AI key, Organizations for an org. The panel always comes back from them.
 */
const SET_UP_PAGES: ReadonlySet<string> = new Set(['settings', 'orgs']);

/**
 * What the list of recent runs files the runs of each page under: those of a
 * page it has no name for go under Automation (`toRecentOpType`).
 */
const RUNS_OF_PAGE: Partial<Record<ModuleRoute, RecentOp['type']>> = {
  forge: 'forge',
  seed: 'seed',
  sync: 'sync',
  compare: 'compare',
  dataops: 'dataops',
  frozen: 'frozen',
  automation: 'automation',
  checkpoint: 'automation',
  autopilot: 'automation',
  recovery: 'automation',
};

/** What the page shown is doing, one entry each: see {@link useHoldsPage}. */
const holding = new Set<symbol>();

/** Whether something was typed, ticked or picked on the page shown. */
let changed = false;

/** The notice of the last time a page was kept: the next one takes its place. */
let notice: string | undefined;

/** The page shown was changed by hand: a field typed in, a box ticked, a value picked. */
export function notePageChanged(): void {
  changed = true;
}

/** Another page is shown: what was changed by hand on the last one went with it. */
export function notePageLeft(): void {
  changed = false;
}

/**
 * Keep the page shown while `holds`: it waits on what it asked for, or holds
 * a draft nothing else keeps. Let go when the component goes.
 */
export function useHoldsPage(holds: boolean): void {
  useEffect(() => {
    if (!holds) return undefined;
    const key = Symbol('held');
    holding.add(key);
    return () => {
      holding.delete(key);
    };
  }, [holds]);
}

/** Whether leaving the page `route` would lose the Stop of a run, or what was changed on it. */
function wouldLose(route: ModuleRoute): boolean {
  if (changed || holding.size > 0) return true;
  const runs = RUNS_OF_PAGE[route];
  return useRecentOpsStore.getState().ops.some((op) => op.status === 'running' && op.type === runs);
}

/**
 * Bring the panel back to its own page, `route`: its command was run while it
 * showed another one, which a step of the page, a link of it or the palette
 * had led to. It stayed there until its tab was closed.
 *
 * Leaving a page drops what it holds: the Stop of a run under way, a form half
 * filled. Such a page stays, and a notice says so and offers the way back,
 * which the top of the panel offers too.
 */
export function backToOwnPage(route: ModuleRoute): void {
  const { currentRoute, navigate } = useAppStore.getState();
  const { addNotification, removeNotification } = useNotificationStore.getState();
  if (notice !== undefined) removeNotification(notice);
  notice = undefined;
  if (currentRoute === route || SET_UP_PAGES.has(currentRoute) || !wouldLose(currentRoute)) {
    navigate(route);
    return;
  }
  const page = i18n.t(`nav.${route}`);
  const back = i18n.t('bridge.away.back', { page });
  notice = addNotification({
    level: 'info',
    title: i18n.t('bridge.away.keptTitle', { shown: i18n.t(`nav.${currentRoute}`) }),
    message: i18n.t('bridge.away.keptMessage', { back }),
    actions: [
      {
        label: back,
        command: 'panel-back',
        onAction: () => useAppStore.getState().navigate(route),
      },
    ],
  });
}

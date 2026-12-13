import { lazy } from 'react';
import { lazyOnce, loadOnce } from '../../utils/loadOnce';

/*
 * The Sync page's tabs past its first, and Quick Sync's flow, each a chunk of
 * its own fetched the first time the tab or the flow opens. The page opens on
 * its Sync tab and parsed them all before it painted: the Saved tab's saved
 * configurations and cron builder, and the tables of History and of Real-Time
 * and its Conflicts, with the virtual list under them, which took the page to
 * its first-paint budget.
 */

/** The Saved tab: the saved configurations, then the schedules. */
export const SyncSchedulePanel = lazy(() =>
  import('./SyncSchedulePanel').then((module) => ({ default: module.SyncSchedulePanel })),
);

/** The History tab. */
export const SyncHistoryPanel = lazy(() =>
  import('./SyncHistoryPanel').then((module) => ({ default: module.SyncHistoryPanel })),
);

/** The Real-Time tab. */
export const RealTimeSyncPanel = lazy(() =>
  import('./RealTimeSyncPanel').then((module) => ({ default: module.RealTimeSyncPanel })),
);

/** The list of the changes held for a decision, under Conflicts on the Real-Time tab. */
export const ConflictListPanel = lazy(() =>
  import('./ConflictListPanel').then((module) => ({ default: module.ConflictListPanel })),
);

/** Quick Sync's flow, loaded once for its `lazy` and its preload alike (`loadOnce`). */
const loadQuickSyncFlow = loadOnce(() =>
  import('./QuickSync/QuickSyncFlow').then((module) => ({ default: module.QuickSyncFlow })),
);

/**
 * Quick Sync's flow, which its card on the Sync tab opens: its three steps
 * and their preview, 24 kB of script the page parsed before it painted, for a
 * flow it never opens on. Fetched once the Sync tab has painted
 * ({@link preloadQuickSyncFlow}), it is drawn on the card's click as it was
 * when the page parsed it: loaded at the click, the card and the wizard gave
 * way to a skeleton for some 300 ms, then to the flow and the ribbon of its
 * two orgs.
 */
export const QuickSyncFlow = lazyOnce(loadQuickSyncFlow);

/**
 * Fetch Quick Sync's flow without drawing it. A fetch that fails is left to
 * the flow's own loader, which says so in its place when the card opens it.
 */
export function preloadQuickSyncFlow(): void {
  loadQuickSyncFlow().then(
    () => undefined,
    () => undefined,
  );
}

/** The decision on the conflict picked in that list. */
export const ConflictResolutionPanel = lazy(() =>
  import('./ConflictResolutionPanel').then((module) => ({
    default: module.ConflictResolutionPanel,
  })),
);

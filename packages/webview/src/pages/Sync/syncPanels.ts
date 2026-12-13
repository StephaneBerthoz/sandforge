import { lazy } from 'react';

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

/**
 * Quick Sync's flow, which its card on the Sync tab opens: its three steps
 * and their preview, 24 kB of script the page parsed before it painted, for a
 * flow it never opens on.
 */
export const QuickSyncFlow = lazy(() =>
  import('./QuickSync/QuickSyncFlow').then((module) => ({ default: module.QuickSyncFlow })),
);

/** The decision on the conflict picked in that list. */
export const ConflictResolutionPanel = lazy(() =>
  import('./ConflictResolutionPanel').then((module) => ({
    default: module.ConflictResolutionPanel,
  })),
);

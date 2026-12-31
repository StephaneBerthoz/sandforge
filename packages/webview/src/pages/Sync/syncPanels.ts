import { withEnglish } from '../../i18n/englishNamespaces';
import { lazyOnce, lazyPart, loadOnce } from '../../utils/loadOnce';

/*
 * The Sync page's tabs past its first, and Quick Sync's flow, each a chunk of
 * its own fetched the first time the tab or the flow opens. The page opens on
 * its Sync tab and parsed them all before it painted: the Saved tab's saved
 * configurations and cron builder, and the tables of History and of Real-Time
 * and its Conflicts, with the virtual list under them, which took the page to
 * its first-paint budget.
 */

/** The Saved tab: the saved configurations, then the schedules. */
export const SyncSchedulePanel = lazyPart(() =>
  import('./SyncSchedulePanel').then((module) => ({ default: module.SyncSchedulePanel })),
);

/** The History tab. */
export const SyncHistoryPanel = lazyPart(() =>
  withEnglish(
    () => import('./SyncHistoryPanel'),
    ['common-rowNote', 'readAs', 'runResults-written', 'sync-results'],
  )().then((module) => ({ default: module.SyncHistoryPanel })),
);

/** The Real-Time tab. */
export const RealTimeSyncPanel = lazyPart(() =>
  import('./RealTimeSyncPanel').then((module) => ({ default: module.RealTimeSyncPanel })),
);

/** The list of the changes held for a decision, under Conflicts on the Real-Time tab. */
export const ConflictListPanel = lazyPart(() =>
  import('./ConflictListPanel').then((module) => ({ default: module.ConflictListPanel })),
);

/** Quick Sync's flow, loaded once for its `lazy` and its preload alike (`loadOnce`). */
const loadQuickSyncFlow = loadOnce(() =>
  withEnglish(
    () => import('./QuickSync/QuickSyncFlow'),
    ['common-rowNote', 'readAs', 'runResults-written', 'sync-results'],
  )().then((module) => ({ default: module.QuickSyncFlow })),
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

/** A simulation's results, loaded once for their `lazy` and their preload alike (`loadOnce`). */
const loadSimulationResults = loadOnce(() =>
  withEnglish(
    () => import('./SyncSimulationResults'),
    ['productionEndpoints', 'readAs', 'runResults-written', 'sync-results', 'syncNotes'],
  )().then((module) => ({ default: module.SyncSimulationResults })),
);

/**
 * What a simulation found, which the page shows once Simulate has answered,
 * with the wordings its notes are told by in the language of the panel and
 * their English (`syncNotes`): some 60 kB that, parsed with the page, took it
 * past what a page may parse before it paints. Fetched once the Sync tab has
 * painted ({@link preloadSimulationResults}).
 */
export const SyncSimulationResults = lazyOnce(loadSimulationResults);

/** Fetch a simulation's results without drawing them, as {@link preloadQuickSyncFlow} does. */
export function preloadSimulationResults(): void {
  loadSimulationResults().then(
    () => undefined,
    () => undefined,
  );
}

/** What a run did, loaded once for its `lazy` and its preload alike (`loadOnce`). */
const loadRunResult = loadOnce(() =>
  withEnglish(
    () => import('./SyncRunResult'),
    ['common-rowNote', 'readAs', 'runResults-written', 'sync-results'],
  )().then((module) => ({ default: module.SyncRunResult })),
);

/**
 * What a run did, which the page shows once one has ended: some 40 kB of
 * lines on what it wrote, linked, left out and had refused, which the page
 * parsed before it painted, past what a page may. Fetched once the Sync tab
 * has painted ({@link preloadRunResult}), with the words of a run's results.
 */
export const SyncRunResult = lazyOnce(loadRunResult);

/** Fetch a run's results without drawing them, as {@link preloadQuickSyncFlow} does. */
export function preloadRunResult(): void {
  loadRunResult().then(
    () => undefined,
    () => undefined,
  );
}

/** The decision on the conflict picked in that list. */
export const ConflictResolutionPanel = lazyPart(() =>
  import('./ConflictResolutionPanel').then((module) => ({
    default: module.ConflictResolutionPanel,
  })),
);

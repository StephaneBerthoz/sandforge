import React, { Suspense, useEffect, useState } from 'react';
import { withEnglish, type EnglishNamespace } from './i18n/englishNamespaces';
import { Spinner } from './components/ui/Spinner';
import { lazyOnce, loadOnce, loadedNow, type Thenable } from './utils/loadOnce';

/**
 * A page of the panel: its component, and the loader it is drawn from, run
 * once for the page and for a panel that loads it ahead alike (`loadOnce`).
 */
interface PanelPage {
  Component: React.LazyExoticComponent<React.ComponentType>;
  load: () => Thenable<{ default: React.FC }>;
}

/**
 * A page loaded the first time its route is shown, with the namespaces of the
 * English catalogue it renders beyond the shell's.
 *
 * Every panel shows one module, and loaded all seventeen: one 2.7 MB bundle
 * holding Forge, the charts of Monitor and Reports and the graph library of
 * Forge, Autopilot and Reports, parsed before the Organizations page or Settings
 * could paint. Each page is now a chunk of its own, fetched from the panel's
 * `webview-dist` by the module script the shell loads, so a panel parses the
 * code shared by every page and its own page's — and its own page's English:
 * the whole catalogue was in the code every page shares. A namespace named
 * here and not rendered is parsed for nothing, one rendered and not named
 * shows its keys: src/PanelRouter.english.test.ts reads each list against
 * the keys its page spells, and the parts it loads on demand.
 */
function page<K extends string>(
  load: () => Promise<Record<K, React.FC>>,
  name: K,
  english: readonly EnglishNamespace[],
): PanelPage {
  const loadPage = loadOnce(() =>
    withEnglish(load, english)().then((module) => ({ default: module[name] })),
  );
  return { Component: lazyOnce(loadPage), load: loadPage };
}

/** Map of module IDs to their pages. */
const panelComponents: Record<string, PanelPage> = {
  home: page(() => import('./pages/Home/HomePage'), 'HomePage', [
    // The copy of the line that plans the workspace's sandforge.yaml, and
    // what it says of an org with no alias of its own.
    'adminCopy',
    'asCode',
    'errors',
    'home',
    'moduleSummary',
    // The launcher's groups and its heroes' words, which Home says the same.
    'sidePanel',
    'status',
  ]),
  orgs: page(() => import('./pages/OrgManager/OrgManagerPage'), 'OrgManagerPage', [
    'auth',
    'errors',
    'org',
    'orgManager',
  ]),
  forge: page(() => import('./pages/Forge/ForgePage'), 'ForgePage', [
    'emptyState',
    'errors',
    'forge',
    'home',
    'howTo',
    'moduleSummary',
    'runResults',
  ]),
  frozen: page(() => import('./pages/Frozen/FrozenPage'), 'FrozenPage', [
    'errors',
    'frozen',
    'howTo',
    // The launcher's phrase, under the page's name and on its empty state.
    'moduleSummary',
    'orgAutomation',
    // Said of an extraction read as a user without View All Data.
    'readAs',
    'runResults',
  ]),
  checkpoint: page(() => import('./pages/Checkpoint/CheckpointPage'), 'CheckpointPage', [
    'automationMute',
    'checkpoint',
    'emptyState',
    'errors',
    'howTo',
    'moduleSummary',
  ]),
  recovery: page(() => import('./pages/Recovery/RecoveryPage'), 'RecoveryPage', [
    'emptyState',
    'errors',
    'howTo',
    // What the audit of a sandbox finds still naming production, which the
    // pages that write into a sandbox say before they run.
    'productionEndpoints',
    'recovery',
  ]),
  monitor: page(() => import('./pages/Monitor/MonitorPage'), 'MonitorPage', [
    'emptyState',
    'errors',
    'home',
    'howTo',
    'monitor',
  ]),
  compare: page(() => import('./pages/Compare/ComparePage'), 'ComparePage', [
    'compare',
    'compareParts',
    'emptyState',
    'errors',
    'howTo',
    'list',
    'moduleSummary',
  ]),
  dataops: page(() => import('./pages/DataOps/DataOpsPage'), 'DataOpsPage', [
    // What the org runs as a masking, a restore or a cleanup writes, listed
    // by the confirmation as Forge's removal lists it, with the mute's box.
    'automationMute',
    // With what Verify the masking says of a clone's copies, which Forge's
    // Verify the values shows.
    'dataops',
    'emptyState',
    'errors',
    'howTo',
    'moduleSummary',
    'orgAutomation',
    // Said of a backup taken as a user without View All Data.
    'readAs',
    'runResults',
  ]),
  automation: page(() => import('./pages/Automation/AutomationPage'), 'AutomationPage', [
    'ai',
    'automation',
    'compareParts',
    'emptyState',
    'errors',
    'howTo',
    'moduleSummary',
    'syncParts',
  ]),
  migration: page(() => import('./pages/Migration/MigrationPage'), 'MigrationPage', [
    'errors',
    'howTo',
    'migration',
    'syncParts',
  ]),
  reports: page(() => import('./pages/Reports/ReportsContainer'), 'ReportsContainer', [
    // The copy of the line that takes a run of the command line back, on In this org.
    'adminCopy',
    'asCode',
    'errors',
    'howTo',
    // The launcher's phrase, under the page's name.
    'moduleSummary',
    'reports',
  ]),
  settings: page(() => import('./pages/Settings/SettingsPage'), 'SettingsPage', [
    'config',
    'errors',
    'settings',
  ]),
  help: page(() => import('./pages/Help/HelpPage'), 'HelpPage', [
    'help',
    'home',
    'howTo',
    'moduleSummary',
    // The launcher's group names, which head Help's groups of sections.
    'sidePanel',
  ]),
  // Legacy routes (kept for backwards compat)
  // The gallery's own words: each way to seed past it, and the seeds kept
  // under it, load theirs as they open (pages/Seed/seedFlows.ts).
  seed: page(() => import('./pages/Seed/SeedPage'), 'SeedPage', [
    // A run's line and resource of sandforge.yaml, copied on its results and
    // written beside the gallery's import and export of a template
    // (SeedTemplateFiles.tsx), 1 kB together.
    'adminCopy',
    'asCode',
    'emptyState',
    'errors',
    'howTo',
    'moduleSummary',
    'seed',
  ]),
  sync: page(() => import('./pages/Sync/SyncPage'), 'SyncPage', [
    // A saved configuration's command line, copied on Saved.
    'adminCopy',
    // Said on Review, when every personal field is to be anonymized.
    'anonymizationMode',
    'asCode',
    'automationMute',
    'checkpointNotes',
    'emptyState',
    'errors',
    'grappe',
    'howTo',
    'list',
    'moduleSummary',
    'pagination',
    // The line that names the integrations of a sandbox which still call production.
    'productionEndpoints',
    'quickSync',
    // Said on Review of a source read as a user without View All Data.
    'readAs',
    'runResults',
    'sync',
    // The name field and the button its Review saves with are Migration's
    // too: one rule and one text for the two pages that save a configuration.
    'syncParts',
  ]),
  autopilot: page(() => import('./pages/Autopilot/AutopilotPage'), 'AutopilotPage', [
    // What the objects the target lacks or will not let be created need of its admin.
    'adminCopy',
    'automationMute',
    'autopilot',
    'checkpointNotes',
    'emptyState',
    'errors',
    'grappe',
    'howTo',
    'moduleSummary',
    'runResults',
  ]),
  ai: page(() => import('./pages/AI/AIPage'), 'AIPage', ['ai', 'errors', 'howTo']),
};

/** How long a page's chunk is waited for before the wait is shown. */
const PAGE_WAIT_SHOWN_AFTER_MS = 300;

/**
 * What a page shows while its chunk loads: nothing at first, then a spinner.
 * From a local disk the wait is a few milliseconds, too short for anything
 * to be worth drawing; on a remote workspace each round of fetches is a
 * network round trip, and the panel stayed empty with no sign that it was
 * loading.
 */
const PageLoading: React.FC = () => {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), PAGE_WAIT_SHOWN_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div
      className="h-full flex items-center justify-center"
      aria-busy="true"
      data-testid="panel-loading"
    >
      {shown && <Spinner size="lg" />}
    </div>
  );
};

/** Props for PanelRouter. */
export interface PanelRouterProps {
  moduleId: string;
}

/**
 * Renders the page component for a given moduleId.
 * Used inside WebviewPanels to display a single module at full width.
 */
export const PanelRouter: React.FC<PanelRouterProps> = ({ moduleId }) => {
  const entry = panelComponents[moduleId];

  if (!entry) {
    return (
      <div className="flex items-center justify-center h-full" data-testid="panel-unknown">
        <p className="text-(--sf-text-secondary)">Unknown module: {moduleId}</p>
      </div>
    );
  }

  return <PanelPageSlot key={moduleId} entry={entry} />;
};

/**
 * A page, drawn once its loader has it, and its wait until then.
 *
 * The wait is this component's own state, not a Suspense fallback: React
 * holds back the content of a boundary until 300 ms after its fallback was
 * shown, so every page waited that long with its code and English already
 * there. A load that failed goes to the error boundary as it came: drawn all
 * the same, the page asked for its code again, and a remote workspace that
 * does not answer was waited for a third time before anything was said.
 */
const PanelPageSlot: React.FC<{ entry: PanelPage }> = ({ entry }) => {
  const [ready, setReady] = useState(() => loadedNow(entry.load));
  const [failed, setFailed] = useState<{ reason: unknown } | undefined>();
  useEffect(() => {
    if (ready) return undefined;
    let current = true;
    entry.load().then(
      () => {
        if (current) setReady(true);
      },
      (reason: unknown) => {
        if (current) setFailed({ reason });
      },
    );
    return () => {
      current = false;
    };
  }, [entry, ready]);

  if (failed) throw failed.reason;
  if (!ready) return <PageLoading />;
  const { Component } = entry;
  return (
    <Suspense fallback={<PageLoading />}>
      <Component />
    </Suspense>
  );
};

/**
 * Loads the page of `moduleId` and its English ahead, for a panel about to
 * show it: a page loaded before its first render is drawn on that render.
 * Settles once the load did, whether it failed or not; a route the panel has
 * not loads nothing.
 */
export function preloadPage(moduleId: string): Promise<void> {
  const entry = panelComponents[moduleId];
  if (!entry) return Promise.resolve();
  return new Promise((resolve) => {
    entry.load().then(
      () => resolve(),
      () => resolve(),
    );
  });
}

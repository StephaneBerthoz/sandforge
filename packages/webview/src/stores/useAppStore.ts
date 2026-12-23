import { create } from 'zustand';
import type { OrgPageAction } from '@sandforge/shared';

/** Available module routes for webview navigation */
export type ModuleRoute =
  | 'home'
  | 'orgs'
  | 'forge'
  | 'frozen'
  | 'checkpoint'
  | 'recovery'
  | 'monitor'
  | 'seed'
  | 'sync'
  | 'compare'
  | 'dataops'
  | 'automation'
  | 'migration'
  | 'ai'
  | 'autopilot'
  | 'reports'
  | 'settings'
  | 'welcome'
  | 'help';

/** All available routes as a constant array */
export const ALL_ROUTES: readonly ModuleRoute[] = [
  'home',
  'orgs',
  'forge',
  'frozen',
  'checkpoint',
  'recovery',
  'monitor',
  'seed',
  'sync',
  'compare',
  'dataops',
  'automation',
  'migration',
  'ai',
  'autopilot',
  'reports',
  'settings',
  'welcome',
  'help',
] as const;

/**
 * Where a navigation should land inside its page, set by a caller that knows
 * more than the route — Home's recommended action — and read once by the page
 * it opens. A plain navigation clears it, so it never outlives its trip.
 */
export interface NavigationIntent {
  route: ModuleRoute;
  /**
   * Seed mode to open on: the clone wizard, the quick-seed template gallery,
   * or CSV Upload, where Migration sends a CSV file of records. `fill`, of the
   * org `targetOrgId` names, has Seed read the org's own objects first: the
   * wizard opens on those that hold no record, ticked, else the gallery does
   * (`fillIntentOf`).
   */
  seedMode?: 'clone' | 'quick-seed' | 'csv' | 'fill';
  /**
   * With `fill`, its Fill again: the org was filled, and Seed opens on its
   * gallery, where the first fill opens CRM Starter's confirmation.
   */
  fillAgain?: true;
  /** Org to read from (clone source, sync source). */
  sourceOrgId?: string;
  /** Org to write to (clone target, sync target), or the one a checkpoint is to be taken of. */
  targetOrgId?: string;
  /**
   * What Organizations starts as it opens: an import from the Salesforce CLI
   * or the browser sign-in, asked by the launcher's first card.
   */
  orgAction?: OrgPageAction;
  /** Org whose Reconnect Organizations runs as it opens: one whose session expired mid-run. */
  reconnectOrgId?: string;
  /**
   * The record Forge starts a run from, typed in Home's hero field. Home
   * handed it over through the Forge store, which put zod and the store's
   * module on Home for one id.
   */
  recordId?: string;
  /**
   * The table Forge opens on, as a query of all its records
   * (`SELECT Id FROM` it), between `sourceOrgId` and `targetOrgId`:
   * Compare's Data section, for an object the source holds records of and
   * the target none.
   */
  forgeTable?: string;
  /**
   * Open Checkpoints on a take of the selected org: Home's "Take a checkpoint",
   * and "Take a checkpoint now" on the result of a run that filled an org,
   * which selects that org and names it in `targetOrgId`.
   */
  takeCheckpoint?: true;
  /**
   * Open Checkpoints on what a rewind of the selected org to this checkpoint
   * would do: Home's "Rewind…", for the org's latest, and a run's "Rewind to
   * before this run…", for the checkpoint it took first.
   */
  previewCheckpointId?: string;
  /**
   * The preview of `previewCheckpointId` opens with its mute ticked: the run
   * whose checkpoint it is muted the target's automation, and its rewind
   * fires the same automation.
   */
  previewMuted?: true;
  /**
   * Open Checkpoints on the replay of this checkpoint of the selected org in
   * another org: Home's "Replay…", for a checkpoint of the sandbox before its
   * refresh, which rewinds nothing any more.
   */
  replayCheckpointId?: string;
  /**
   * A saved Sync configuration to open on Sync's execute step, by its id and
   * the name it was saved under: Migration's "Open in Sync", with the two
   * orgs it runs between in `sourceOrgId` and `targetOrgId`. Sync's own
   * Simulate, run, results and removal then apply to it.
   */
  syncConfig?: { id: string; name: string };
  /** The Settings section to open at: every "Open AI settings" asks for the AI section. */
  settingsTab?: 'ai';
  /**
   * Open DataOps on Cleanup, its Empty objects section with these objects
   * picked, for the org `targetOrgId` names and the page has selected: the
   * Review of a clone of the whole org, whose target already holds records
   * of the objects it copies.
   */
  emptyObjects?: string[];
  /**
   * The DataOps tab to open on, by the id the page names it with: Back into
   * service opens Masking (`anonymize`). `emptying` names Empty objects and
   * Empty the org, taken out of Cleanup into a tab of their own. `restore`
   * opens Backups and `quality` Cleanup, the tabs that took them in.
   */
  dataopsTab?: 'backup' | 'restore' | 'anonymize' | 'gdpr' | 'cleanup' | 'quality' | 'emptying';
  /**
   * The objects Masking opens with picked, for the org `targetOrgId` names:
   * those of the last masking template, after a refresh copied production's
   * data into a sandbox.
   */
  maskObjects?: string[];
  /** The Frozen Dataset tab to open on: Back into service opens Load. */
  frozenTab?: 'extract' | 'load';
  /** The org a Frozen Dataset load is to write to, picked as the page opens. */
  frozenTargetOrgId?: string;
  /** The name a checkpoint take opens with, in place of the default one: "Testers' start". */
  checkpointName?: string;
  /** The days a checkpoint take keeps it, as `checkpoint:take` reads them: 0 keeps it until deleted. */
  checkpointKeepDays?: number;
  /** The org Compare reads from as it opens. */
  compareSourceOrgId?: string;
  /** The org Compare compares it with, and deploys to. */
  compareTargetOrgId?: string;
  /**
   * The Compare tab to open on, by the id the page names it with: Org
   * overview (`overview`) took in Objects, Permissions and Drift.
   */
  compareTab?: 'diff' | 'deploy' | 'overview';
  /** The Sync tab to open on, by the id the page names it with. */
  syncTab?: 'sync' | 'history' | 'schedules' | 'realtime' | 'conflicts';
  /** The Seed template the gallery opens on, by its id: with `seedMode: 'quick-seed'`. */
  seedTemplateId?: string;
  /**
   * The part of Seed's start the page opens on: its test data for an
   * Agentforce agent, under the template gallery, which the launcher's row
   * under Fill an org names.
   */
  seedSection?: 'scenario';
  /** The Help section to open, by its id: a module's, or a guide's. */
  helpSection?: string;
  /**
   * The pipeline template Automation opens on, by its id: Back into service's
   * "Automate after each refresh" opens Sandbox Refresh Post-Processing.
   */
  automationTemplateId?: string;
  /**
   * The Reports tab to open on, by the id the page names it with: Sync's
   * history opens Executions, where its runs are listed, and Automation's the
   * Audit trail, where the writes of its steps are.
   */
  reportsTab?: 'executions' | 'audit' | 'lineage';
}

/** Application-level state for routing, sidebar, and extension readiness */
export interface AppState {
  currentRoute: ModuleRoute;
  /** Landing instructions for the page `navigate` last opened, until it reads them. */
  navigationIntent: NavigationIntent | null;
  /**
   * The built-in template a link named while no org was connected: Seed opens
   * it once one is, on the way back from the page the org was connected on.
   */
  linkedSeedTemplateId?: string;
  sidebarCollapsed: boolean;
  isLoading: boolean;
  extensionReady: boolean;
  showWelcome: boolean;
  showWhatsNew: boolean;
  whatsNewVersion: string;
  /**
   * The version last opened before `whatsNewVersion`, when the extension
   * knows it: What's New lists every release after it, not the current one
   * alone, so an upgrade that skipped 1.69 still shows it.
   */
  whatsNewSince: string;
  /**
   * Whether a version that lists nothing shows the newest release listed
   * before it: asked from Help, a patch release opened an empty overlay.
   */
  whatsNewStandIn: boolean;
  aiAvailable: boolean;
  /** Whether VS Code shows this panel; a hidden one keeps running. */
  panelVisible: boolean;
  navigate: (route: ModuleRoute, intent?: Omit<NavigationIntent, 'route'>) => void;
  /** Called by the page that read the intent, so a later visit opens normally. */
  clearNavigationIntent: () => void;
  /** Keep the template of a link for when an org is connected, or let go of it. */
  keepLinkedSeedTemplate: (templateId: string | undefined) => void;
  toggleSidebar: () => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  setLoading: (loading: boolean) => void;
  setExtensionReady: (ready: boolean) => void;
  setShowWelcome: (show: boolean) => void;
  setShowWhatsNew: (show: boolean, version?: string, since?: string, standIn?: boolean) => void;
  setAiAvailable: (available: boolean) => void;
  setPanelVisible: (visible: boolean) => void;
}

/** Zustand store for application-level state */
export const useAppStore = create<AppState>((set) => ({
  currentRoute: 'home',
  navigationIntent: null,
  sidebarCollapsed: false,
  isLoading: false,
  extensionReady: false,
  showWelcome: false,
  showWhatsNew: false,
  whatsNewVersion: '',
  whatsNewSince: '',
  whatsNewStandIn: false,
  aiAvailable: false,
  panelVisible: true,

  navigate(route: ModuleRoute, intent?: Omit<NavigationIntent, 'route'>): void {
    set({ currentRoute: route, navigationIntent: intent ? { route, ...intent } : null });
  },

  clearNavigationIntent(): void {
    set({ navigationIntent: null });
  },

  keepLinkedSeedTemplate(templateId: string | undefined): void {
    set({ linkedSeedTemplateId: templateId });
  },

  toggleSidebar(): void {
    set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed }));
  },

  setSidebarCollapsed(collapsed: boolean): void {
    set({ sidebarCollapsed: collapsed });
  },

  setLoading(loading: boolean): void {
    set({ isLoading: loading });
  },

  setExtensionReady(ready: boolean): void {
    set({ extensionReady: ready });
  },

  setShowWelcome(show: boolean): void {
    set({ showWelcome: show });
  },

  setShowWhatsNew(show: boolean, version?: string, since?: string, standIn = false): void {
    set({
      showWhatsNew: show,
      whatsNewVersion: version ?? '',
      whatsNewSince: since ?? '',
      whatsNewStandIn: standIn,
    });
  },

  setAiAvailable(available: boolean): void {
    set({ aiAvailable: available });
  },

  setPanelVisible(visible: boolean): void {
    set({ panelVisible: visible });
  },
}));

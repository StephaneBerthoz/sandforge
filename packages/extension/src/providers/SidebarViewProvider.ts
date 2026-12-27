import type * as vscode from 'vscode';
import type {
  AuditAction,
  AuditOutcome,
  CliOrgPresumedKind,
  OrgFailureFacts,
  OrgListResponse,
  RecoveryProgress,
  SalesforceOrg,
} from '@sandforge/shared';
import { orgDisplayName, sidepanelLocaleSubset } from '@sandforge/shared';
import { registeredIn, type CliOrgOnFile } from '../core/connection/sfCliOrgs.js';
import { join } from 'node:path';
import { buildWebviewHtml } from './webviewHtml';
import { LANDING_COMMAND, SIDEBAR_ROUTE_COMMANDS } from '../composition/moduleCommands';
import { moduleIntentSchema } from '../composition/moduleIntent';
import type { MessageBroker } from '../bridge/MessageBroker';
import { isSupportedLocaleCode, readLocaleBundle } from '../core/i18n/localeBundles';
import { extractErrorMessage } from '../core/common/extractErrorMessage.js';
import type { RecoveryProgressSource } from '../modules/recovery/recoveryProgress.js';

/** Factory for URI path joining — uses vscode.Uri for type safety. */
export type SidebarUriJoinPath = (base: vscode.Uri, ...segments: string[]) => vscode.Uri;

/** The latest checkpoint of an org that can be rewound to, as the line under Checkpoints names it. */
export interface SidebarLastCheckpoint {
  checkpointId: string;
  name: string;
  /** When its take ended, on the org's clock. */
  takenAt: string;
}

/**
 * The last run that wrote to an org, as the launcher's Activity line names
 * it: its module, how it ended, and when. Read from this machine's audit
 * trail, whichever surface started it, so it is still there once the window
 * is reloaded.
 */
export interface SidebarLastRun {
  id: string;
  /** What the run did: a removal files under the module of the run it takes back. */
  action?: AuditAction;
  module: string;
  outcome?: AuditOutcome;
  timestamp: string;
}

/**
 * How long the line under Checkpoints is answered from what was read last,
 * without reading the store again: VS Code recreates the view at every
 * reveal, and the sidebar asks at each, at each change of org, and every
 * minute. A checkpoint taken, changed or deleted in this window clears it at
 * once. One taken from the command line or another window shows at the
 * sidebar's first ask after it has run out: within two minutes, since the
 * ask a minute after the read may come just before.
 */
export const LAST_CHECKPOINT_CACHE_MS = 60_000;

/**
 * What the launcher's hero reads of the refreshed sandboxes: each one not yet
 * back into service, n of N steps, and when that may have changed.
 */
export interface SidebarAfterRefreshSource {
  /** Every registered sandbox whose refresh was noticed and whose way back into service is not finished. */
  list(): RecoveryProgress[];
  /** Calls `listener` each time the list may have changed; the returned object stops the calls. */
  onDidChange(listener: () => void): { dispose(): void };
}

/**
 * An org of the Salesforce CLI that SandForge does not hold, as the
 * launcher's "New in your CLI" line names it: by its alias, else its
 * Organization Id, never its username alone (`orgDisplayName`).
 */
export interface SidebarNewCliOrg {
  /** The user its import signs in as: what the line's click sends back. */
  username: string;
  name: string;
  presumed: SidebarOfferedKind;
}

/**
 * The kinds of org the line offers to import and fill: an empty org of the
 * developer's own. A sandbox is never offered, whatever its kind: a Partial
 * Copy or a Full holds production's data, and its kind is read only once it
 * is saved; one of a client's was named, imported and opened on a fill.
 */
const OFFERED_KINDS: ReadonlySet<CliOrgPresumedKind> = new Set(['scratch', 'developer']);

/** A kind of org the "New in your CLI" line offers. */
type SidebarOfferedKind = Extract<CliOrgPresumedKind, 'scratch' | 'developer'>;

/**
 * Whether the org an import saved is one the line fills: a scratch org or a
 * Developer Edition by what it said it is. A sandbox, a production org, or
 * one that could not be asked — typed production — is imported and selected,
 * not filled.
 */
function fillsFromTheLine(org: SalesforceOrg): boolean {
  return org.status === 'connected' && (org.orgType === 'Scratch' || org.orgType === 'Developer');
}

/** What a click on the line says while another import from it runs. */
const CLI_IMPORT_RUNNING_MESSAGE =
  'An import from this line is running: try again once it has ended.';

/** What the launcher reaches of the Salesforce CLI for its "New in your CLI" line. */
export interface SidebarCliOrgSource {
  /** The orgs the CLI holds, read from its files: no process, no org called. */
  list(): Promise<readonly CliOrgOnFile[]>;
  /**
   * Import the org of one user, and no other, as the Organizations page
   * imports one: the org as saved, or why none was.
   */
  importOne(
    username: string,
  ): Promise<{ org: SalesforceOrg } | ({ error: string } & OrgFailureFacts)>;
}

/** What {@link sidebarAfterRefreshSource} reads. */
export interface SidebarAfterRefreshDeps {
  /** How far each refreshed sandbox is back into service. */
  progress: Pick<RecoveryProgressSource, 'progressOf' | 'onDidChange'>;
  /** The registered orgs, by their SandForge id. */
  orgIds(): readonly string[];
  /** Calls `listener` at each refresh noticed: `SandboxRefreshDetector.onRefreshDetected`. */
  onRefreshDetected(listener: () => void): () => void;
}

/**
 * The refreshed sandboxes as the launcher's hero shows them, read from the
 * progress of each registered org. The list changes with a refresh noticed,
 * and with a step done, skipped or finished when the progress can say so: the
 * hero followed only the view's reveals, and a refresh noticed with the
 * launcher open showed at the next one.
 */
export function sidebarAfterRefreshSource(
  deps: SidebarAfterRefreshDeps,
): SidebarAfterRefreshSource {
  return {
    list: () =>
      deps.orgIds().flatMap((orgId) => {
        const progress = deps.progress.progressOf(orgId);
        return progress ? [progress] : [];
      }),
    onDidChange(listener) {
      const stopRefreshes = deps.onRefreshDetected(listener);
      const progressChanges = deps.progress.onDidChange?.(listener);
      return {
        dispose: () => {
          stopRefreshes();
          if (progressChanges) progressChanges.dispose();
        },
      };
    },
  };
}

/**
 * A message the provider posts straight to the sidebar webview, outside the
 * broker envelope. Each channel names the payload it carries: the org list
 * used to travel with an undeclared `selectedOrgId` that the sidebar read back
 * through a cast, and nothing checked the two ends agreed.
 */
export type SidebarOutboundMessage =
  | {
      type: 'org:list:response';
      payload: {
        orgs: Record<string, unknown>[];
        selectedOrgId?: OrgListResponse['payload']['selectedOrgId'];
      };
    }
  | {
      type: 'settings:response';
      payload: { settings: Record<string, unknown> };
    }
  | {
      type: 'sidebar:cliOrgs';
      /** How many orgs the Salesforce CLI holds that SandForge could import. */
      payload: { count: number };
    }
  | {
      type: 'sidebar:lastCheckpoint';
      /**
       * The org asked about, and its latest usable checkpoint: none, no line.
       * `unread` when the store could not be read, which says nothing of
       * whether the org has one.
       */
      payload: { orgId: string; checkpoint?: SidebarLastCheckpoint; unread?: true };
    }
  | {
      type: 'sidebar:lastRun';
      /**
       * The org asked about, and the last run that wrote to it, as this
       * machine's audit trail keeps it: none, no line. `unread` when the
       * trail could not be read, which says nothing of whether one wrote.
       */
      payload: { orgId: string; run?: SidebarLastRun; unread?: true };
    }
  | {
      type: 'sidebar:newCliOrgs';
      /**
       * The orgs of the CLI SandForge does not hold, taken for a scratch org
       * or a Developer Edition, newest written first: told with the org
       * list, and after each import from the line or the first card. A
       * scratch org past its date, and a Dev Hub, are not among them.
       */
      payload: { orgs: SidebarNewCliOrg[] };
    }
  | {
      type: 'sidebar:cliOrgImported';
      /**
       * How the line's import of `username` ended: the org saved, and whether
       * Seed opened on its fill — only on an org that said it is a scratch org
       * or a Developer Edition —; or why nothing was imported, `notNew` when
       * the org was no longer a new one of the CLI.
       */
      payload: OrgFailureFacts & {
        username: string;
        orgId?: string;
        filling?: boolean;
        error?: string;
        notNew?: true;
      };
    }
  | {
      type: 'sidebar:afterRefresh';
      /**
       * Every registered sandbox whose refresh was noticed and whose way back
       * into service is not finished, n of N steps: the launcher's hero leads
       * with the one selected, else the newest.
       */
      payload: RecoveryProgress[];
    }
  | {
      id: string;
      type: 'i18n:locale:response';
      timestamp: number;
      correlationId?: string;
      payload: { lng: string; bundle?: Record<string, unknown>; error?: string };
    };

/**
 * Provides a WebviewView for the SandForge sidebar.
 * Loads the same React bundle as the main panels but with
 * `__SANDFORGE_MODULE__="sidepanel"` to render the sidebar navigation.
 *
 * Listens for navigation messages from the sidebar and executes
 * the corresponding VSCode commands to open module panels.
 *
 * When a {@link MessageBroker} is injected the view is registered with
 * `{ inbound: false }` so broker broadcasts (`postToWebview`) reach the
 * sidebar — its Running / Last operation blocks are driven by those. The
 * sidebar's own outbound messages stay on the provider's raw
 * `onDidReceiveMessage` subscription: they carry no id/timestamp envelope
 * and would fail broker validation + rate limiting.
 */
export class SidebarViewProvider {
  /** The view ID registered in package.json. */
  static readonly viewType = 'sandforge.sidebarView';

  private view?: vscode.WebviewView;
  /**
   * Disposable for the `onDidReceiveMessage` subscription registered the last
   * time the view was resolved. Kept so we can release the previous listener
   * if the view is re-resolved (VSCode resolves views on reveal, not once).
   */
  private messageSubscription?: vscode.Disposable;
  /** Broker registration for the currently resolved view (outbound-only). */
  private brokerRegistration?: vscode.Disposable;
  /** Subscription to the current view's `onDidDispose`. */
  private viewDisposeSubscription?: vscode.Disposable;
  /** Subscription to the current view's `onDidChangeVisibility`. */
  private viewVisibilitySubscription?: vscode.Disposable;
  /**
   * The line under Checkpoints last read for each org, with when its read
   * began. Kept across views: the view is recreated at every reveal.
   */
  private readonly lastCheckpoints = new Map<
    string,
    { readAt: number; checkpoint?: SidebarLastCheckpoint }
  >();
  /**
   * Raised each time the checkpoints change: a read begun before is not kept,
   * since it may have listed the store before the change.
   */
  private lastCheckpointGeneration = 0;
  /** The org the sidebar last asked the line of: the one told again when the checkpoints change. */
  private lastCheckpointOrg?: string;
  /** Listening to the refreshed sandboxes' progress, for as long as the provider lives. */
  private afterRefreshSubscription?: { dispose(): void };
  /** Whether a "New in your CLI" import is running: a click meanwhile imports nothing. */
  private importingCliOrg = false;
  /** The editor's URI scheme, announced to the shell (`setUriScheme`). */
  private uriScheme?: string;

  constructor(
    private extensionUri: vscode.Uri,
    private uriJoinPath: SidebarUriJoinPath,
    private executeCommand: (command: string, ...args: unknown[]) => Thenable<unknown>,
    private orgGetter?: () => Record<string, unknown>[],
    private onOrgSelected?: (orgId: string) => void,
    private broker?: MessageBroker,
    private settingsGetter?: () => Record<string, unknown>,
    private selectedOrgGetter?: () => string | undefined,
    /**
     * Configured UI language for `<html lang>`. Separate from settingsGetter
     * on purpose: the shell is rebuilt on every reveal, and folding it into
     * the settings-request path would tie two unrelated read cadences.
     */
    private languageGetter?: () => string | undefined,
    /** Editor display language (`vscode.env.language`) for the `auto` setting. */
    private editorLanguageGetter?: () => string | undefined,
    /**
     * How many orgs the Salesforce CLI holds, read from its own files. Asked
     * only while no org is registered, for the launcher's first card.
     */
    private cliOrgCounter?: () => Promise<number>,
    /**
     * The registered org's latest checkpoint that can be rewound to, read
     * from this machine's store: nothing for a production org.
     */
    private lastCheckpointGetter?: (orgId: string) => Promise<SidebarLastCheckpoint | undefined>,
    /**
     * The refreshed sandboxes not yet back into service, which the launcher's
     * hero leads with: told with the org list, and again at each change.
     */
    private afterRefreshSource?: SidebarAfterRefreshSource,
    /**
     * Told each time the view is shown, resolved or made visible again: a
     * click on SandForge's icon opens Home beside the launcher.
     */
    private onShown?: () => void,
    /**
     * The last run that wrote to an org, read from this machine's audit
     * trail (`machineTrail.ts`): the launcher's Activity line once no run is
     * in flight.
     */
    private lastRunGetter?: (orgId: string) => SidebarLastRun | undefined,
    /**
     * The orgs of the Salesforce CLI and the import of one of them: the
     * launcher's first card while no org is registered, then its "New in
     * your CLI" line.
     */
    private cliOrgSource?: SidebarCliOrgSource,
  ) {
    this.afterRefreshSubscription = afterRefreshSource?.onDidChange(() => this.tellAfterRefresh());
  }

  /**
   * Announce `scheme`, the editor's own (`installSchemeOf`), to the sidebar's
   * shell: the launcher's agent row offers VS Code's own install link of the
   * MCP server, built on that scheme.
   */
  setUriScheme(scheme: string | undefined): void {
    this.uriScheme = scheme;
  }

  /**
   * Release the message listener + broker registration (test hook + manual
   * tear-down for hosts that dispose providers outside VSCode's normal
   * lifecycle).
   */
  dispose(): void {
    this.messageSubscription?.dispose();
    this.messageSubscription = undefined;
    this.afterRefreshSubscription?.dispose();
    this.afterRefreshSubscription = undefined;
    this.releaseView();
  }

  /** Called by VSCode when the sidebar view becomes visible. */
  resolveWebviewView(webviewView: vscode.WebviewView, _context: unknown, _token: unknown): void {
    this.view = webviewView;

    const webview = webviewView.webview;
    webview.options = {
      enableScripts: true,
      // Only the bundle folder: the sidebar shell loads nothing else, and the
      // locales are read from disk by the host (answerLocaleRequest).
      localResourceRoots: [this.uriJoinPath(this.extensionUri, 'webview-dist')],
    };

    webview.html = this.buildHtml(webview);

    // Release any prior subscription in case the view is re-resolved.
    this.messageSubscription?.dispose();

    // Register the view with the broker so broadcasts (operation lifecycle,
    // state sync) reach the sidebar. Outbound-only: inbound sidebar traffic
    // stays on the raw subscription below. VSCode destroys WebviewViews when
    // they are hidden, so the previous registration is disposed first and the
    // new one is released on the view's own onDidDispose (no leak — same bug
    // class as the 1.3.0 fix).
    this.brokerRegistration?.dispose();
    this.brokerRegistration = this.broker?.registerPanel(webviewView, { inbound: false });
    this.viewDisposeSubscription?.dispose();
    this.viewDisposeSubscription = webviewView.onDidDispose(() => {
      this.releaseView(webviewView);
    });

    // Handle navigation messages from the sidebar React component
    this.messageSubscription = webview.onDidReceiveMessage((message: Record<string, unknown>) => {
      const type = message.type as string | undefined;
      const payload = message.payload as Record<string, unknown> | undefined;

      // Enveloped bridge request from the bundle's i18n locale loader. The
      // sidebar's inbound lane bypasses the MessageBroker (raw shapes would
      // fail envelope validation), so locale requests are answered here with
      // the same contract as the I18nHandler.
      if (type === undefined && payload?.['type'] === 'i18n:locale') {
        void this.answerLocaleRequest(payload as { id?: unknown; payload?: unknown });
        return;
      }

      if (type === 'sidebar:navigate') {
        const route = payload?.route as string | undefined;
        if (route) {
          // Map derived from MODULE_COMMANDS (composition/moduleCommands.ts) —
          // an unknown route opens Home, the landing page.
          const command = SIDEBAR_ROUTE_COMMANDS[route] ?? LANDING_COMMAND;
          // What to start on the page it opens, from the launcher's first
          // card: checked here, where the raw lane enters, and again by the
          // command that hands it to the panel.
          const intent = moduleIntentSchema.safeParse(payload?.intent);
          if (payload?.intent !== undefined && intent.success) {
            void this.executeCommand(command, intent.data);
          } else {
            void this.executeCommand(command);
          }
        }
      }

      // The full UI is Home: the recommended next step, the orgs and the
      // recent runs, rather than Monitor's API limits.
      if (type === 'sidebar:openFull') {
        void this.executeCommand(LANDING_COMMAND);
      }

      if (type === 'sidebar:requestOrgs' && this.orgGetter) {
        const orgs = this.orgGetter();
        // Carry the current selection so a re-resolved sidebar (VS Code
        // recreates the view on hide/show) restores it — same contract as
        // state:sync for panels.
        this.postMessage({
          type: 'org:list:response',
          payload: { orgs, selectedOrgId: this.selectedOrgGetter?.() },
        });
        // No org yet: say how many the Salesforce CLI would bring in, so the
        // launcher's first card can offer them.
        if (orgs.length === 0 && this.cliOrgCounter) {
          void this.cliOrgCounter()
            .then((count) => this.postMessage({ type: 'sidebar:cliOrgs', payload: { count } }))
            .catch(() => undefined);
        }
        // The orgs of the CLI SandForge does not hold yet: the first card
        // offers one to import and fill, as the "New in your CLI" line does
        // once an org is registered. Nothing is imported here.
        void this.tellNewCliOrgs();
        // The view is recreated at every reveal: the hero is told again with
        // the orgs it reads the list against.
        this.tellAfterRefresh();
      }

      // The sidebar cannot reach the broker's settings:get (its inbound
      // traffic is raw, unenveloped) — answer its settings request here so it
      // can sync its UI language with the configured one.
      if (type === 'sidebar:requestSettings' && this.settingsGetter) {
        const settings = this.settingsGetter();
        this.postMessage({ type: 'settings:response', payload: { settings } });
      }

      if (type === 'sidebar:selectOrg' && this.onOrgSelected) {
        const orgId = payload?.orgId as string | undefined;
        if (orgId) {
          this.onOrgSelected(orgId);
        }
      }

      // The line under Checkpoints, of the org selected.
      if (type === 'sidebar:requestLastCheckpoint') {
        const orgId = payload?.orgId;
        if (typeof orgId === 'string' && orgId !== '') {
          void this.answerLastCheckpoint(orgId);
        }
      }

      // The Activity line: the last run that wrote to the org selected. A
      // trail that cannot be read is said so: answered as an org with none,
      // the launcher offered a fill where Home, told of it, led with Forge.
      if (type === 'sidebar:requestLastRun' && this.lastRunGetter) {
        const orgId = payload?.orgId;
        if (typeof orgId === 'string' && orgId !== '') {
          let answer: { run?: SidebarLastRun; unread?: true };
          try {
            const run = this.lastRunGetter(orgId);
            answer = run ? { run } : {};
          } catch {
            answer = { unread: true };
          }
          this.postMessage({ type: 'sidebar:lastRun', payload: { orgId, ...answer } });
        }
      }

      // The click on "Import and fill" of the "New in your CLI" line or of
      // the first card: the only thing that imports an org from them.
      if (type === 'sidebar:importCliOrg') {
        const username = payload?.username;
        if (typeof username === 'string' && username !== '') {
          void this.importNewCliOrg(username);
        }
      }

      // Launcher dropdown "open in browser" action — the command owns the
      // org lookup, URL validation, and error surfacing.
      if (type === 'sidebar:openOrgInBrowser') {
        const orgId = payload?.orgId as string | undefined;
        if (orgId) {
          void this.executeCommand('sandforge.openOrgInBrowser', orgId);
        }
      }
    });

    // VS Code resolves the view again when it is shown after being hidden,
    // or keeps it and says it is visible again: either is a showing.
    this.viewVisibilitySubscription?.dispose();
    this.viewVisibilitySubscription = webviewView.onDidChangeVisibility(() => {
      if (webviewView.visible) this.onShown?.();
    });
    this.onShown?.();
  }

  /** Post a message to the sidebar webview (if visible). */
  postMessage(message: SidebarOutboundMessage): void {
    if (this.view) {
      void this.view.webview.postMessage(message);
    }
  }

  /**
   * The checkpoints kept on this machine have changed in this window: what
   * was read of them is let go, and the org the sidebar shows is told again.
   */
  checkpointsChanged(): void {
    this.lastCheckpoints.clear();
    this.lastCheckpointGeneration++;
    if (this.view && this.lastCheckpointOrg !== undefined) {
      void this.answerLastCheckpoint(this.lastCheckpointOrg);
    }
  }

  /**
   * Tell the shown view which refreshed sandboxes are not yet back into
   * service. A list that cannot be read tells nothing: the hero keeps what it
   * was told last, and the next change or reveal tells it again.
   */
  private tellAfterRefresh(): void {
    const source = this.afterRefreshSource;
    if (!source || !this.view) return;
    let list: RecoveryProgress[];
    try {
      list = source.list();
    } catch {
      return;
    }
    this.postMessage({ type: 'sidebar:afterRefresh', payload: list });
  }

  /**
   * The orgs of the CLI SandForge does not hold — by Organization Id or by
   * username — taken for a scratch org or a Developer Edition, newest written
   * first. The line fills what it imports: a sandbox or an org taken for
   * production is never offered, nor a Dev Hub, which holds the developer's
   * own work; the import from Organizations lists them.
   */
  private async newCliOrgs(): Promise<SidebarNewCliOrg[]> {
    const source = this.cliOrgSource;
    if (!source) return [];
    const held = registeredIn(this.orgGetter?.() ?? []);
    return (await source.list()).flatMap((org) =>
      !OFFERED_KINDS.has(org.presumed) || org.devHub === true || held(org)
        ? []
        : [
            {
              username: org.username,
              name: orgDisplayName(org, org.orgId),
              presumed: org.presumed as SidebarOfferedKind,
            },
          ],
    );
  }

  /** Tell the shown view the orgs of the CLI it may import; a list that cannot be read tells nothing. */
  private async tellNewCliOrgs(): Promise<void> {
    if (!this.cliOrgSource || !this.view) return;
    let orgs: SidebarNewCliOrg[];
    try {
      orgs = await this.newCliOrgs();
    } catch {
      return;
    }
    this.postMessage({ type: 'sidebar:newCliOrgs', payload: { orgs } });
  }

  /**
   * Import the org of `username` from the "New in your CLI" line, then open
   * Seed on its fill. Only an org the line may offer is imported: one the CLI
   * still holds, that SandForge does not, taken for a scratch org or a
   * Developer Edition — whatever the click names. The org is selected
   * everywhere once saved; Seed opens on it only when it said it is a scratch
   * org or a Developer Edition. Every click is answered: one while an import
   * runs — from a view recreated since — was left on "Importing…".
   */
  private async importNewCliOrg(username: string): Promise<void> {
    const source = this.cliOrgSource;
    if (!source) {
      this.postMessage({ type: 'sidebar:cliOrgImported', payload: { username, notNew: true } });
      return;
    }
    if (this.importingCliOrg) {
      this.postMessage({
        type: 'sidebar:cliOrgImported',
        payload: {
          username,
          error: CLI_IMPORT_RUNNING_MESSAGE,
          failure: { code: 'importRunning' },
        },
      });
      return;
    }
    this.importingCliOrg = true;
    try {
      const offered = (await this.newCliOrgs()).some((org) => org.username === username);
      if (!offered) {
        this.postMessage({ type: 'sidebar:cliOrgImported', payload: { username, notNew: true } });
        return;
      }
      const outcome = await source.importOne(username);
      if ('error' in outcome) {
        this.postMessage({
          type: 'sidebar:cliOrgImported',
          payload: { username, ...outcome },
        });
        return;
      }
      const { org } = outcome;
      this.onOrgSelected?.(org.id);
      if (this.orgGetter) {
        this.postMessage({
          type: 'org:list:response',
          payload: { orgs: this.orgGetter(), selectedOrgId: org.id },
        });
      }
      const filling = fillsFromTheLine(org);
      this.postMessage({
        type: 'sidebar:cliOrgImported',
        payload: { username, orgId: org.id, filling },
      });
      if (filling) {
        void this.executeCommand(SIDEBAR_ROUTE_COMMANDS.seed ?? LANDING_COMMAND, {
          seedMode: 'fill',
          targetOrgId: org.id,
        });
      }
    } catch (err: unknown) {
      this.postMessage({
        type: 'sidebar:cliOrgImported',
        payload: { username, error: extractErrorMessage(err) },
      });
    } finally {
      this.importingCliOrg = false;
      await this.tellNewCliOrgs();
    }
  }

  /**
   * Answer the line under Checkpoints for `orgId`: from what was read within
   * {@link LAST_CHECKPOINT_CACHE_MS}, else from the store. A read that fails
   * is said unread, apart from an org with none, and is not kept: the next
   * request reads again. It answered "no checkpoint", and the launcher's hero
   * offered a take of an org whose store it could not read. With no store to
   * read it answers unread too: the hero waits on the answer.
   */
  private async answerLastCheckpoint(orgId: string): Promise<void> {
    const getter = this.lastCheckpointGetter;
    if (!getter) {
      this.postMessage({ type: 'sidebar:lastCheckpoint', payload: { orgId, unread: true } });
      return;
    }
    this.lastCheckpointOrg = orgId;
    const kept = this.lastCheckpoints.get(orgId);
    let checkpoint: SidebarLastCheckpoint | undefined;
    if (kept !== undefined && Date.now() - kept.readAt < LAST_CHECKPOINT_CACHE_MS) {
      checkpoint = kept.checkpoint;
    } else {
      const generation = this.lastCheckpointGeneration;
      const readAt = Date.now();
      let failed = false;
      try {
        checkpoint = await getter(orgId);
      } catch {
        failed = true;
      }
      // The checkpoints changed while this read listed them: it may be of
      // the store before, and the read the change began answers in its place.
      if (generation !== this.lastCheckpointGeneration) return;
      if (failed) {
        this.postMessage({ type: 'sidebar:lastCheckpoint', payload: { orgId, unread: true } });
        return;
      }
      this.lastCheckpoints.set(orgId, { readAt, checkpoint });
    }
    this.postMessage({
      type: 'sidebar:lastCheckpoint',
      payload: checkpoint ? { orgId, checkpoint } : { orgId },
    });
  }

  /**
   * Answer an `i18n:locale` request from the sidebar webview with the packaged
   * locale JSON (`<extension>/webview-dist/locales/<lng>.json`), cut to the
   * namespaces the sidebar renders: the whole catalogue, about 320 kB, went
   * to it at every reveal for some fifty keys. The locale code is whitelisted
   * before it reaches the filesystem; failures answer with `{ lng, error }`
   * so the sidebar falls back to English.
   *
   * @param request - The inner bridge message (`envelope.payload`).
   */
  private async answerLocaleRequest(request: { id?: unknown; payload?: unknown }): Promise<void> {
    const lng = (request.payload as { lng?: unknown } | undefined)?.lng;
    const base = {
      id: `i18n-locale-${Date.now()}`,
      type: 'i18n:locale:response',
      timestamp: Date.now(),
      // Correlated like a broker buildResponse so the webview loader matches
      // this answer to its pending request.
      correlationId: typeof request.id === 'string' ? request.id : undefined,
    } as const;
    if (!isSupportedLocaleCode(lng)) {
      this.postMessage({
        ...base,
        payload: { lng: typeof lng === 'string' ? lng : '', error: 'Unsupported locale code.' },
      });
      return;
    }
    try {
      const bundle = await readLocaleBundle(
        join(this.extensionUri.fsPath, 'webview-dist', 'locales'),
        lng,
      );
      this.postMessage({ ...base, payload: { lng, bundle: sidepanelLocaleSubset(bundle) } });
    } catch (err: unknown) {
      this.postMessage({ ...base, payload: { lng, error: extractErrorMessage(err) } });
    }
  }

  /**
   * Release the broker registration + dispose subscription tied to a resolved
   * view. When called from the view's own `onDidDispose`, only a matching
   * view clears `this.view` (a stale dispose event must not detach a newer
   * re-resolved view).
   */
  private releaseView(disposedView?: vscode.WebviewView): void {
    this.brokerRegistration?.dispose();
    this.brokerRegistration = undefined;
    this.viewDisposeSubscription?.dispose();
    this.viewDisposeSubscription = undefined;
    this.viewVisibilitySubscription?.dispose();
    this.viewVisibilitySubscription = undefined;
    if (!disposedView || this.view === disposedView) {
      this.view = undefined;
    }
  }

  /**
   * Build the HTML content for the sidebar webview.
   * The shell (strict CSP + crypto nonce) is shared with the panel
   * manager — see ./webviewHtml.ts.
   */
  private buildHtml(webview: vscode.Webview): string {
    const joinPath = this.uriJoinPath;
    const scriptUri = webview.asWebviewUri(
      joinPath(this.extensionUri, 'webview-dist', 'assets', 'sidepanel.js'),
    );
    const styleUri = webview.asWebviewUri(
      joinPath(this.extensionUri, 'webview-dist', 'assets', 'sidepanel.css'),
    );

    return buildWebviewHtml({
      cspSource: webview.cspSource,
      scriptUri,
      styleUri,
      title: 'SandForge Sidebar',
      moduleId: 'sidepanel',
      // Stamped on the first paint, before the bundle has restored its own
      // language — the i18n `languageChanged` listener keeps it in step after.
      lang: this.languageGetter?.(),
      editorLanguage: this.editorLanguageGetter?.(),
      uriScheme: this.uriScheme,
    });
  }
}

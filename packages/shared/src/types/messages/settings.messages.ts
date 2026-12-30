import type { BaseMessage } from './base.messages.js';
import type { OrgFailureFacts } from './org.messages.js';
import type { MaskingEndedShort } from '../maskingStopped.types.js';
import type { RestoreEndedShort } from '../restoreEnded.types.js';
import type { ActiveOperation } from '../execution.types.js';
import type { ForgeGraphView } from '../forge.types.js';
import type {
  AnonymizationModeSetting,
  RunAnonymizationMode,
} from '../../utils/anonymization-mode.js';
import type { SchemaIssue } from '../../utils/schema-issue-words.js';

/** Settings messages */
export interface SettingsGetRequest extends BaseMessage {
  type: 'settings:get';
}

/** Request to update a single setting value */
export interface SettingsUpdateRequest extends BaseMessage {
  type: 'settings:update';
  payload: { key: string; value: unknown };
}

/**
 * Response containing the current application settings.
 *
 * NOTE: `settings` is a flat key/value bag straight from
 * `ConfigStore.getByCategory('settings')` (e.g. `{ theme: 'dark' }`), NOT the
 * nested {@link AppSettings} structure from `settings.types.ts`.
 *
 * `forgeGraphView` is the `sandforge.forge.graphView` editor setting, which
 * the blob does not hold. Sent with every answer, and again, with no request
 * behind it, whenever the setting changes. `anonymizationMode` is
 * `sandforge.anonymization.mode`, sent the same way: what a clone, a copy or
 * a masking anonymizes by default.
 */
export interface SettingsResponse extends BaseMessage {
  type: 'settings:response';
  payload: {
    settings: Record<string, unknown>;
    forgeGraphView?: ForgeGraphView;
    anonymizationMode?: AnonymizationModeSetting;
  };
}

/**
 * The question a run started from the panel asks while
 * `sandforge.anonymization.mode` is `ask`: "Anonymize everything by
 * default?". The extension asks it, keeps the answer in the setting, and
 * says the mode the run goes in.
 */
export interface AnonymizationModeAskRequest extends BaseMessage {
  type: 'anonymization:mode:ask';
  payload: Record<string, never>;
}

/**
 * The mode the run goes in, and the setting as it stands: `kept` says the
 * answer was written in the setting. A question closed unanswered keeps
 * `ask`, and the run goes `standard`; a setting answered meanwhile is not
 * asked about again.
 */
export interface AnonymizationModeAskResponse extends BaseMessage {
  type: 'anonymization:mode:ask:response';
  payload: {
    mode: RunAnonymizationMode;
    setting: AnonymizationModeSetting;
    kept: boolean;
  };
}

/**
 * Lazy locale loading (WebView → Extension). The webview bundles only English
 * statically; every other locale JSON is packaged with the extension and
 * crosses the bridge on demand (the webview CSP forbids fetch/dynamic import).
 */
export interface I18nLocaleRequest extends BaseMessage {
  type: 'i18n:locale';
  payload: { lng: string };
}

/**
 * Response carrying the requested locale bundle (Extension → WebView).
 * `bundle` is the parsed locale JSON (nested key/value object); on failure
 * `error` is set instead and the webview keeps its current language.
 */
export interface I18nLocaleResponse extends BaseMessage {
  type: 'i18n:locale:response';
  payload: { lng: string; bundle?: Record<string, unknown>; error?: string };
}

/** Notification message */
export interface NotificationMessage extends BaseMessage {
  type: 'notification';
  payload: OrgFailureFacts & {
    level: 'info' | 'success' | 'warning' | 'error';
    title: string;
    message: string;
    actions?: NotificationAction[];
    autoDismissMs?: number;
    /**
     * What the notification says, as a code the panel words in the
     * interface language; `message` is the host's English, shown when the
     * panel knows no wording for the code.
     */
    code?: string;
    /** What the panel's wording of `code` says of this one: a count, an org's name. */
    params?: Record<string, string | number>;
    /**
     * Why, in the sentences the run or the org gave it in: the panel says each
     * in the interface language when it knows it, as it came otherwise, and
     * its wording of `code` holds them together as `said`.
     */
    said?: string[];
    /** What a masking that left something did, for the panel to say it in place of the message. */
    maskingEnded?: MaskingEndedShort;
    /** The same, of a restore. */
    restoreEnded?: RestoreEndedShort;
  };
}

/** Notification action button */
export interface NotificationAction {
  label: string;
  command: string;
  args?: Record<string, unknown>;
  /**
   * External page the button opens, rendered as a link.
   *
   * The webview has no channel that runs a `command` on the host, so a button
   * that only carries one does nothing when clicked. A URL it can open itself
   * is the one action an extension-sent notification can actually offer.
   */
  url?: string;
}

/** Onboarding messages (Extension → WebView) */
/** Instructs the WebView to display the onboarding wizard */
export interface OnboardingShowMessage extends BaseMessage {
  type: 'onboarding:show';
  payload: Record<string, never>;
}

/** Instructs the WebView to display the "What's New" panel for a version */
export interface WhatsNewShowMessage extends BaseMessage {
  type: 'whats-new:show';
  payload: {
    version: string;
    /**
     * The version this machine last opened, before `version`: the panel lists
     * every release after it. Absent when nothing was recorded.
     */
    since?: string;
  };
}

/**
 * What a run's "Report this run" link fills the bug form with, of the
 * extension host: VS Code's version, the system the host runs on, the first
 * line of `sf --version`. Asked by the link as it shows; nothing of an org.
 * Answered at once, with the CLI's line only when the connection has already
 * read it; with `cli: true`, once the CLI has said its version. With
 * `connection: true`, asked by the report of a connection that failed, the
 * answer also says what tells its causes apart.
 */
export interface ReportContextRequest extends BaseMessage {
  type: 'report:context';
  payload?: { cli?: boolean; connection?: boolean };
}

/**
 * Each field only when it has the shape the bug form asks for, left out
 * otherwise: `sfcli` when the CLI answered, `os` on the three systems the
 * form lists. `sfInstalls` and `proxy` only when asked for a connection: how
 * many folders of the window's PATH hold an `sf`, and whether a proxy
 * variable is set. A count and a yes or no: never a path, never a value.
 */
export interface ReportContextResponse extends BaseMessage {
  type: 'report:context:response';
  payload: {
    vscode?: string;
    os?: 'Windows' | 'macOS' | 'Linux';
    sfcli?: string;
    sfInstalls?: number;
    proxy?: boolean;
  };
}

/**
 * Asked as a fill succeeds: whether to say, once on this machine, "Worked on
 * your org?". The first ask is answered yes and recorded on the machine, in
 * the editor's global state; every ask after it, from any panel, is answered
 * no. Nothing is sent anywhere.
 */
export interface ReviewOfferClaimRequest extends BaseMessage {
  type: 'report:review:claim';
}

/** `offer` once per machine; `false` where the extension has nowhere to record it was asked. */
export interface ReviewOfferClaimResponse extends BaseMessage {
  type: 'report:review:claim:response';
  payload: { offer: boolean };
}

/** Telemetry management */
export interface TelemetryStatusRequest extends BaseMessage {
  type: 'telemetry:status';
}

/** Response containing the telemetry opt-in and the number of events recorded locally */
export interface TelemetryStatusResponse extends BaseMessage {
  type: 'telemetry:status:response';
  payload: { enabled: boolean; eventCount: number };
}

/** Request to enable or disable telemetry collection */
export interface TelemetryToggleRequest extends BaseMessage {
  type: 'telemetry:toggle';
  payload: { enabled: boolean };
}

/** Response after toggling telemetry */
export interface TelemetryToggleResponse extends BaseMessage {
  type: 'telemetry:toggle:response';
  payload: { success: boolean; enabled: boolean; error?: string };
}

// ─── Config Profile Messages ─────────────────────────────────────────────────

/** Request to export a configuration profile. */
export interface ConfigExportRequest extends BaseMessage {
  type: 'config:export';
  payload: {
    categories: Array<
      'syncMappings' | 'forgePlans' | 'pipelines' | 'anonymizationTemplates' | 'seedTemplates'
    >;
  };
}

/** Response containing the exported profile JSON. */
export interface ConfigExportResponse extends BaseMessage {
  type: 'config:export:response';
  payload: {
    success: boolean;
    json?: string;
    categoriesExported: number;
    entriesExported: number;
    error?: string;
  };
}

/** Why a text is no profile: its English, and what a page says it from. */
export interface ConfigProfileRefusal {
  /** The rules it breaks, or what the parser said, in English. */
  error?: string;
  /** Each rule it breaks, and where. */
  issues?: SchemaIssue[];
  /** True when the text is no JSON: `error` is the parser's. */
  notJson?: true;
}

/** Request to import a configuration profile. */
export interface ConfigImportRequest extends BaseMessage {
  type: 'config:import';
  payload: {
    json: string;
    overwrite: boolean;
  };
}

/** Response after importing a configuration profile. */
export interface ConfigImportResponse extends BaseMessage {
  type: 'config:import:response';
  payload: {
    success: boolean;
    categoriesImported: number;
    entriesImported: number;
    warnings: string[];
  } & ConfigProfileRefusal;
}

/** Request to list available config categories and their counts. */
export interface ConfigCategoriesRequest extends BaseMessage {
  type: 'config:categories';
}

/** Response containing config category counts. */
export interface ConfigCategoriesResponse extends BaseMessage {
  type: 'config:categories:response';
  payload: {
    categories: Array<{
      category: string;
      entryCount: number;
    }>;
  };
}

/** Request to validate a config profile JSON without importing. */
export interface ConfigValidateRequest extends BaseMessage {
  type: 'config:validate';
  payload: { json: string };
}

/** Response with validation results. */
export interface ConfigValidateResponse extends BaseMessage {
  type: 'config:validate:response';
  payload: {
    valid: boolean;
    categories?: string[];
  } & ConfigProfileRefusal;
}

/**
 * The `sandforge.yaml` files of the open workspace: what Home's tile reads to
 * offer the line that plans one. Read from the workspace's files, never from
 * an org; nothing of the file but its path is read.
 */
export interface ConfigEnvFilesRequest extends BaseMessage {
  type: 'config:env-files';
}

/** The files found, each by its path from its workspace folder; none with no folder open. */
export interface ConfigEnvFilesResponse extends BaseMessage {
  type: 'config:env-files:response';
  payload: { files: string[] };
}

// ─── State Synchronization Messages ─────────────────────────────────────────

/** State snapshot that gets pushed to connected webviews. */
export interface WebviewState {
  orgs: Record<string, unknown>[];
  settings: Record<string, unknown>;
  activeOperations: ActiveOperation[];
  extensionReady: boolean;
  /** Currently selected org (extension-side source of truth); null = none. */
  selectedOrgId?: string | null;
}

/** Message shape for state synchronization pushes (`state:sync`). */
export interface StateSyncMessage extends BaseMessage {
  type: 'state:sync';
  payload: WebviewState;
}

/** Error response for settings/hint/plugins/telemetry update failures (emitted via sendHandlerError). */
export interface SettingsErrorResponse extends BaseMessage {
  type: 'settings:error';
  payload: { message: string; code: string; retryable: boolean };
}

/** Error response for config profile export/import/validate failures (emitted via sendHandlerError). */
export interface ConfigErrorResponse extends BaseMessage {
  type: 'config:error';
  payload: { message: string; code: string; retryable: boolean };
}

/**
 * `easter-egg:show`. Extension -> WebView.
 *
 * Deliberately payload-less: broadcast by commandsComposition via
 * `WebviewPanelManager.postToAllPanels({ type: 'easter-egg:show' })` (a raw
 * postMessage outside the MessageBroker envelope, so no id/timestamp on the
 * wire). PanelApp listens on the bare `type` and shows the overlay.
 */
export interface EasterEggShowMessage extends BaseMessage {
  type: 'easter-egg:show';
  payload?: Record<string, never>;
}

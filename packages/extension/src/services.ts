import * as vscode from 'vscode';

import { TelemetryAdapter, StorageAdapter, FsAdapter } from './adapters/index.js';
import {
  createAIClientFactory,
  type AIClientFactory,
  type AIProviderType,
} from './adapters/ai/index.js';
import { SessionBudget } from './adapters/ai/tokenBudget/index.js';
import type { AIMessageKind } from './adapters/ai/errorMessages.js';
import { aiErrorMessage } from './composition/aiErrorMessage.js';
import { beforeRunName } from './composition/beforeRunName.js';
import { figure } from './composition/figures.js';
import type { ConfigStore } from './core/storage/ConfigStore.js';
import type { TelemetryAdapterOptions } from './adapters/telemetry/TelemetryAdapter.js';

import { SeedOrchestrator } from './modules/seed/SeedOrchestrator.js';
import type { SeedOrchestratorDependencies } from './modules/seed/SeedOrchestrator.js';
import { SyncOrchestrator } from './modules/sync/SyncOrchestrator.js';
import type { SyncOrchestratorDeps } from './modules/sync/SyncOrchestrator.js';
import { CompareOrchestrator } from './modules/compare/CompareOrchestrator.js';
import type { CompareDependencies } from './modules/compare/CompareOrchestrator.js';
import { PipelineOrchestrator } from './modules/automation/PipelineOrchestrator.js';
import type { PipelineOrchestratorDependencies } from './modules/automation/PipelineOrchestrator.js';
import type { ApprovalAnswer } from './modules/automation/ApprovalGate.js';
import type {
  CheckpointBeforeRunModule,
  PipelineRunOrigin,
  RunAnonymizationMode,
} from '@sandforge/shared';

/** What the approval notification names: the pipeline, the step, its message, and when it stops waiting. */
export interface ApprovalQuestionText {
  pipelineName?: string;
  stepName: string;
  message?: string;
  /** When the step stops waiting, as an ISO date. */
  expiresAt: string;
}

/** When an approval stops waiting, as the clock of the window reads it. */
function approvalDeadline(expiresAt: string): string {
  const at = new Date(expiresAt);
  return Number.isNaN(at.getTime())
    ? expiresAt
    : at.toLocaleTimeString(vscode.env.language, { hour: '2-digit', minute: '2-digit' });
}

/**
 * CoreServices — the cross-cutting adapter bundle.
 * Every orchestrator and handler receives this subset via constructor
 * injection so telemetry, storage and filesystem IO stay centralised.
 */
export interface CoreServices {
  /** The active VSCode extension context (used by adapters that need it). */
  context: vscode.ExtensionContext;
  /** Storage facade (globalState / workspaceState / SecretStorage). */
  storage: StorageAdapter;
  /** Telemetry + structured logger facade. */
  telemetry: TelemetryAdapter;
  /** Safe filesystem wrapper constrained to workspace root. */
  fs: FsAdapter;
  /**
   * VS Code-globalState-backed config store. Optional — populated by
   * extension.ts after both `services` and the ConfigStore are created
   * (legacy ordering). Modules that need it should branch on its presence.
   */
  configStore?: ConfigStore;
  /**
   * AI client factory, memoised per provider. The first call constructs
   * an `AnthropicAdapter` and lazily reads `sandforge.ai.anthropic.key`
   * from SecretStorage on its first SDK request — never at activate.
   * Call `aiClient.invalidate()` when `sandforge.ai.*` settings change so
   * the next call rebuilds adapters from the current provider/model.
   */
  aiClient: AIClientFactory;
  /**
   * True when AI features are enabled via the `sandforge.ai.enabled`
   * setting (default false). Read at call time so setting changes take
   * effect without a reload.
   */
  isAIEnabled: () => boolean;
  /**
   * What a failed AI call, or an AI request answered without one, says in the
   * editor's language. Optional so partial Services bundles still compile:
   * absent, the AI handlers say it in English.
   */
  aiErrorMessage?: (kind: AIMessageKind) => string;
  /**
   * What a checkpoint taken before a run is called, in the editor's language,
   * its `{date}` still to fill. Optional as {@link aiErrorMessage} is: absent,
   * it is named in English, as a terminal names it.
   */
  beforeRunName?: (module: CheckpointBeforeRunModule) => string;
  /**
   * Read a `sandforge.*` VS Code setting (e.g. `'safety.auditLogging'`)
   * with the manifest default as fallback. Read at call time so setting
   * changes take effect without a reload. Handlers and core services use
   * this instead of importing `vscode` themselves (keeps them testable).
   */
  getSandforgeSetting: <T>(key: string, fallback: T) => T;
  /**
   * Persist a `sandforge.*` VS Code setting at Global (user) scope.
   * Optional so tests that construct partial Services bundles still compile;
   * handlers must degrade honestly when it is absent.
   * (`PromiseLike` because vscode's `WorkspaceConfiguration.update` returns a Thenable.)
   */
  setSandforgeSetting?: <T>(key: string, value: T) => PromiseLike<void>;
  /**
   * Absolute fs paths of the open workspace folders (empty when no folder is
   * open). Used by file-ingest handlers (migration import) to bound webview-
   * supplied paths to an allowed base. Optional for the same test reason.
   */
  getWorkspaceFolders?: () => string[];
  /**
   * The files of the open workspace that `include` matches and `exclude`
   * does not, `maxResults` at most, each by its path from its own workspace
   * folder: VS Code's search, which keeps to the user's `files.exclude`.
   * Optional for the same test reason; absent, no file is found.
   */
  findWorkspaceFiles?: (include: string, exclude: string, maxResults: number) => Promise<string[]>;
  /**
   * Show a notification in the VS Code window, outside any panel, and return
   * without waiting for it to be read: what a pipeline's Notification step
   * does. Optional for the same test reason; where it is absent, a
   * Notification step is refused before the run.
   */
  showNotification?: (message: string) => void;
  /**
   * Ask the person at the VS Code window to approve a pipeline's Approval
   * step: a notification, not a modal — the run may be one a schedule started
   * while nobody watches — with Approve and Reject. Resolves with the button
   * pressed, or undefined when the notification was closed without one.
   * Optional for the same test reason; where it is absent, an Approval step is
   * refused before the run.
   */
  askApproval?: (question: ApprovalQuestionText) => Promise<ApprovalAnswer | undefined>;
  /**
   * Ask, once, whether a clone, a copy or a masking anonymizes every personal
   * field by default: the question a run started from a panel asks while
   * `sandforge.anonymization.mode` is `ask`. A modal: the run waits on it.
   * Resolves with the answer, or undefined when it was closed unanswered.
   * Optional for the same test reason; where it is absent, the run goes as
   * `standard` and the setting stays `ask`.
   */
  askAnonymizationMode?: () => Promise<RunAnonymizationMode | undefined>;
  /**
   * Where this host's pipelines run: in the VS Code window (absent), or from
   * the command line, which has no window — a Notification step prints its
   * message, and an Approval step is asked at the terminal, or answered ahead
   * with `--approve`.
   */
  runsFrom?: PipelineRunOrigin;
  /**
   * Tell the person who pressed Approve or Reject on a question that no
   * longer waits — answered on the page, out of time, its run cancelled —
   * that the press changed nothing.
   */
  approvalTooLate?: (question: ApprovalQuestionText) => void;
  /**
   * The window's one AI token counter, shared by every AI feature. `aiClient`
   * builds each adapter with it, so rebuilding the AI stack (any
   * `sandforge.ai.*` change, a new key) keeps the count and no adapter is ever
   * unmetered; only a window reload or `sandforge.ai.resetTokenBudget` starts
   * a new one. `wireBudgetReporting` connects it to the webview and host
   * notices once the broker exists.
   */
  sessionBudget: SessionBudget;
  /**
   * The current `sandforge.ai.tokenBudgetMaxPerSession`, or the manifest
   * default when the setting holds nothing usable. Applied to
   * `sessionBudget` when that setting changes.
   */
  readTokenBudget: () => number;
  /**
   * Drop the memoised AI adapters and re-run the AI composition. Late-injected
   * by extension.ts (the composition needs the handlers and broker built
   * after these services). Optional so partial test bundles still compile.
   */
  reinitAI?: () => Promise<void>;
}

/**
 * Factory signatures for orchestrators.
 *
 * Orchestrators are NOT eagerly constructed by `createServices` because their
 * per-operation dependencies (jsforce connection, runtime callbacks) are only
 * known when a webview message arrives. Instead, factories capture the
 * adapters and build fully-wired orchestrators on demand from handlers.
 */
/**
 * Token budget applied when the setting holds nothing usable. The manifest
 * declares the same default for the Settings editor; services.test holds the
 * two together.
 */
const DEFAULT_TOKEN_BUDGET = 200_000;

export interface OrchestratorFactories {
  seedOrchestrator: (deps: SeedOrchestratorDependencies) => SeedOrchestrator;
  /**
   * A run's or a simulation's: one built without what the record types of the
   * target take would name, or write, the first value of a field's list where
   * the other has the first the record's type takes.
   */
  syncOrchestrator: (
    deps: SyncOrchestratorDeps & Required<Pick<SyncOrchestratorDeps, 'refusalReads'>>,
  ) => SyncOrchestrator;
  compareOrchestrator: (deps: CompareDependencies) => CompareOrchestrator;
  /** Always null: DataOps has no single orchestrator to build. */
  dataopsOrchestrator: null;
  automationOrchestrator: (deps: PipelineOrchestratorDependencies) => PipelineOrchestrator;
}

/**
 * Services — the complete composition root result.
 *
 * Combines cross-cutting adapters with lazily-constructed orchestrator factories.
 * Every module in the extension should receive this object (or a subset) via
 * constructor injection rather than instantiating dependencies inline.
 */
export type Services = CoreServices & OrchestratorFactories;

/**
 * Compose the full service graph for the extension host.
 *
 * Construction order is a pure DAG:
 *   telemetry (no deps)
 *     → storage (no deps)
 *       → fs (telemetry)
 *         → orchestrator factories (capture the above)
 *
 * After wiring, `runSecretMigration` is invoked (fire-and-forget) to silently
 * move legacy credentials (globalState and legacy SecretStorage AI keys) into
 * their unified SecretStorage locations.
 *
 * @param context - The VSCode extension context.
 * @param opts - Optional TelemetryAdapter options (e.g. a Pino destination
 *   routed to the extension's OutputChannel instead of stdout).
 * @returns A fully wired Services object ready to be passed to handlers.
 */
export function createServices(
  context: vscode.ExtensionContext,
  opts?: TelemetryAdapterOptions,
): Services {
  // `sandforge.telemetry` (manifest default false) gates telemetry emissions
  // (breadcrumbs / captureException) at the point of emission — read live so
  // toggling the setting takes effect without a reload. The operational Pino
  // logger (OutputChannel) is intentionally NOT gated.
  const telemetry = new TelemetryAdapter({
    ...opts,
    isEnabled: () =>
      vscode.workspace.getConfiguration('sandforge').get<boolean>('telemetry', false),
  });
  const storage = new StorageAdapter(context);
  const fs = new FsAdapter(telemetry);

  const readTokenBudget = (): number => {
    const configured = vscode.workspace
      .getConfiguration('sandforge.ai')
      .get<number>('tokenBudgetMaxPerSession', DEFAULT_TOKEN_BUDGET);
    // `minimum` in the manifest guards the settings editor, not a hand-edited
    // settings.json: 0, a negative number or a string reach us unchanged, and
    // SessionBudget refuses them. This runs at activation and on a setting
    // change, so a throw here would leave AI silently unavailable.
    return typeof configured === 'number' && Number.isFinite(configured) && configured > 0
      ? configured
      : DEFAULT_TOKEN_BUDGET;
  };
  const sessionBudget = new SessionBudget({
    sessionId: `ai-window-${Date.now()}`,
    budget: readTokenBudget(),
    logger: telemetry.getLogger(),
  });

  const aiClient = createAIClientFactory({
    storage,
    telemetry,
    logger: telemetry.getLogger(),
    budget: sessionBudget,
    budgetRefusalMessage: (state) =>
      vscode.l10n.t(
        'AI token budget exceeded for this session ({0} tokens used). Raise sandforge.ai.tokenBudgetMaxPerSession in Settings, or run SandForge: Reset AI Token Budget, to continue.',
        `${figure(state.used.total)}/${figure(state.budget)}`,
      ),
    errorMessage: aiErrorMessage,
    getProvider: () => {
      const cfg = vscode.workspace.getConfiguration('sandforge.ai');
      return (cfg.get<AIProviderType>('provider') ?? 'anthropic') as AIProviderType;
    },
    getModel: () => {
      const cfg = vscode.workspace.getConfiguration('sandforge.ai');
      return cfg.get<string>('model');
    },
  });

  const services: Services = {
    context,
    storage,
    telemetry,
    fs,
    aiClient,
    isAIEnabled: () =>
      vscode.workspace.getConfiguration('sandforge.ai').get<boolean>('enabled', false),
    aiErrorMessage,
    beforeRunName,
    getSandforgeSetting: <T>(key: string, fallback: T): T =>
      vscode.workspace.getConfiguration('sandforge').get<T>(key, fallback),
    setSandforgeSetting: <T>(key: string, value: T): PromiseLike<void> =>
      vscode.workspace
        .getConfiguration('sandforge')
        .update(key, value, vscode.ConfigurationTarget.Global),
    getWorkspaceFolders: (): string[] =>
      vscode.workspace.workspaceFolders?.map((folder) => folder.uri.fsPath) ?? [],
    findWorkspaceFiles: async (include, exclude, maxResults) =>
      (await vscode.workspace.findFiles(include, exclude, maxResults)).map((uri) =>
        vscode.workspace.asRelativePath(uri, false),
      ),
    showNotification: (message: string): void => {
      void vscode.window.showInformationMessage(message);
    },
    askApproval: async (question) => {
      // The labels double as the answer, so they are compared in the
      // language they were shown in.
      const approve = vscode.l10n.t('Approve');
      const reject = vscode.l10n.t('Reject');
      const asked = vscode.l10n.t(
        'SandForge: pipeline "{0}" waits for your approval at step "{1}", until {2}.',
        question.pipelineName ?? '',
        question.stepName,
        approvalDeadline(question.expiresAt),
      );
      const choice = await vscode.window.showInformationMessage(
        question.message ? `${asked} ${question.message}` : asked,
        approve,
        reject,
      );
      if (choice === approve) return 'approve';
      if (choice === reject) return 'reject';
      return undefined;
    },
    askAnonymizationMode: async () => {
      // The labels double as the answer, so they are compared in the
      // language they were shown in.
      const everything = vscode.l10n.t('Anonymize everything');
      const standard = vscode.l10n.t('Keep each module as it is');
      const choice = await vscode.window.showInformationMessage(
        vscode.l10n.t('Anonymize everything by default?'),
        {
          modal: true,
          detail: vscode.l10n.t(
            'Every Forge clone, Autopilot run and DataOps masking would anonymize by default what SandForge recognizes as personal: names of people and accounts, addresses, email addresses, phone numbers, birthdates, the fields the org classifies, and what it finds in texts. A field it does not recognize is copied as it is. The answer is kept in the sandforge.anonymization.mode setting. Closed unanswered, this run goes as each module does today, and the next one asks again.',
          ),
        },
        everything,
        standard,
      );
      if (choice === everything) return 'everything';
      if (choice === standard) return 'standard';
      return undefined;
    },
    approvalTooLate: (question) => {
      void vscode.window.showInformationMessage(
        vscode.l10n.t(
          'SandForge: step "{0}" no longer waits for an answer, so this one changed nothing.',
          question.stepName,
        ),
      );
    },
    sessionBudget,
    readTokenBudget,
    seedOrchestrator: (deps) => new SeedOrchestrator(deps),
    syncOrchestrator: (deps) => new SyncOrchestrator(deps),
    compareOrchestrator: (deps) => new CompareOrchestrator(deps),
    dataopsOrchestrator: null,
    automationOrchestrator: (deps) => new PipelineOrchestrator(deps),
  };

  // Fire-and-forget: do not block activation on keychain IO.
  void runSecretMigration(storage, telemetry, context);

  return services;
}

/** Shape of a per-org record persisted in globalState under `sandforge.orgs`. */
interface LegacyOrgRecord {
  orgId: string;
  [key: string]: unknown;
}

/** Unified SecretStorage key for the Anthropic API key (read by AnthropicAdapter). */
const AI_SECRET_KEY = 'sandforge.ai.anthropic.key';

/** Legacy globalState key holding the AI API key. */
const AI_SECRET_KEY_LEGACY_GLOBALSTATE = 'ai.apiKey';

/** Legacy SecretStorage keys holding the AI API key (migrated to AI_SECRET_KEY). */
const AI_SECRET_KEYS_LEGACY = ['sandforge.ai-api-key', 'sandforge.ai:apiKey', 'ai:apiKey'];

/**
 * Move a legacy SecretStorage key to the unified AI key.
 * Never overwrites an existing target value; the legacy key is deleted either
 * way so the migration is idempotent.
 *
 * @returns true when a legacy value existed (and was migrated or superseded).
 */
async function migrateLegacySecretKey(
  context: vscode.ExtensionContext,
  oldKey: string,
  newKey: string,
): Promise<boolean> {
  const value = await context.secrets.get(oldKey);
  if (value === undefined || value === null) {
    return false;
  }
  const existing = await context.secrets.get(newKey);
  if (existing === undefined || existing === null) {
    await context.secrets.store(newKey, value);
  }
  await context.secrets.delete(oldKey);
  return true;
}

/**
 * Silently move legacy credentials from `globalState` into `SecretStorage`.
 *
 * Targets:
 *  - `ai.apiKey` (globalState) → `sandforge.ai.anthropic.key`
 *  - legacy AI secret keys (`sandforge.ai-api-key`, `sandforge.ai:apiKey`,
 *    `ai:apiKey`) → `sandforge.ai.anthropic.key`
 *  - `sandforge.${orgId}.accessToken` → same key in SecretStorage
 *  - `sandforge.${orgId}.refreshToken` → same key in SecretStorage
 *
 * Idempotent: keys already migrated (i.e. absent in globalState / SecretStorage)
 * are skipped without failure. Emits a single telemetry breadcrumb summarising
 * the run.
 *
 * @param storage - StorageAdapter instance.
 * @param telemetry - TelemetryAdapter for breadcrumb emission.
 * @param context - Extension context (used to enumerate org identifiers).
 * @returns `{ count, success }` — count is the number of keys migrated.
 */
export async function runSecretMigration(
  storage: StorageAdapter,
  telemetry: TelemetryAdapter,
  context: vscode.ExtensionContext,
): Promise<{ count: number; success: boolean }> {
  let count = 0;
  let success = true;

  try {
    if (await storage.migrateLegacyKey(AI_SECRET_KEY_LEGACY_GLOBALSTATE, AI_SECRET_KEY, true)) {
      count++;
    }

    // Legacy SecretStorage AI keys. `sandforge.ai-api-key` was written through
    // SecretVault (prefix `sandforge.` + `ai-api-key`); `sandforge.ai:apiKey`
    // is the prefixed form of the `ai:apiKey` key SeedOpsHandler used to read.
    for (const oldKey of AI_SECRET_KEYS_LEGACY) {
      if (await migrateLegacySecretKey(context, oldKey, AI_SECRET_KEY)) {
        count++;
      }
    }

    const orgIds = collectOrgIds(context);
    for (const orgId of orgIds) {
      const accessKey = `sandforge.${orgId}.accessToken`;
      const refreshKey = `sandforge.${orgId}.refreshToken`;
      if (await storage.migrateLegacyKey(accessKey, accessKey, true)) {
        count++;
      }
      if (await storage.migrateLegacyKey(refreshKey, refreshKey, true)) {
        count++;
      }
    }
  } catch (err) {
    success = false;
    telemetry.captureException(err, { stage: 'secret_migration' });
  }

  telemetry.addBreadcrumb(
    `secret_migration count=${count} success=${success}`,
    'storage',
    success ? 'info' : 'error',
  );

  // Also log to Pino so operators see migration stats in Output → SandForge
  // regardless of whether Sentry is enabled. Safe: no key material logged.
  try {
    telemetry
      .getLogger()
      .info({ event: 'secret_migration', count, success }, 'secret migration complete');
  } catch {
    // logger unavailable in degraded test envs — swallow.
  }

  return { count, success };
}

/**
 * Collect org identifiers from legacy globalState shapes.
 * Checks `sandforge.orgs` (preferred) then falls back to `orgs` for older installs.
 */
function collectOrgIds(context: vscode.ExtensionContext): string[] {
  const ids = new Set<string>();
  const candidates: unknown[] = [
    context.globalState.get('sandforge.orgs'),
    context.globalState.get('orgs'),
  ];
  for (const raw of candidates) {
    if (!Array.isArray(raw)) continue;
    for (const entry of raw as LegacyOrgRecord[]) {
      if (entry && typeof entry === 'object' && typeof entry.orgId === 'string') {
        ids.add(entry.orgId);
      }
    }
  }
  return [...ids];
}

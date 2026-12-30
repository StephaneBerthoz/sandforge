import type {
  AuditFit,
  AuditOutcome,
  CheckpointRefusal,
  CompiledScenario,
  ExtensionToWebViewType,
  GuardDecision,
  PayloadOf,
  RunCheckpointEstimate,
  RunCheckpointInfo,
  RunCheckpointRequest,
  RunCheckpointTaken,
  RunDeliverability,
  ScenarioCompileOptions,
  ScenarioPack,
  SeedTemplate,
  SeedTemplateImportResponse,
  PersonaMsg,
  SeedExecutionResult,
  SeedExecuteRequest,
  SeedScenarioRunInfo,
  SeedScenarioTestFileOutcome,
} from '@sandforge/shared';
import {
  auditMutedOf,
  integerDigitsOf,
  sanitizeSoqlObjectName,
  guardTierOf,
  seedTemplateKeyIssues,
  stillRunningOf,
  type ForgeAutomationWrite,
  type ForgeTargetAutomation,
  type MutedAutomation,
  orgDisplayName,
  readSeedTemplateFile,
  seedObjectNames,
  seedObjectRecords,
  schemaIssueOf,
} from '@sandforge/shared';
import {
  isMuteRefusedError,
  muteForRun,
  muteOrgOf,
  mutePartOf,
  type MuteLeaseOptions,
  type RunMute,
} from '../../modules/forge/AutomationMuteLease.js';
import type {
  HandlerDeps,
  DomainHandler,
  GrappeEventEnvelope,
  InboundRequest,
  OperationFailureContext,
  Undeclared,
} from './HandlerTypes.js';
import {
  buildResponse,
  sendHandlerError,
  sendOperationStarted,
  sendOperationProgress,
  sendOperationCompleted,
  sendOperationFailed,
  objectsFailureContext,
  postGrappeEvent,
  readGrappeConfig,
  robustnessConfigOf,
  bulkManagerOf,
  PRODUCTION_GUARD_MISSING,
  GUARD_REFUSAL,
  guardBlockedError,
  guardRefusalCode,
  syntheticRequest,
  ABORTED_BEFORE_START,
} from './HandlerTypes.js';
import {
  PIPELINE_SEED_REFUSAL,
  pipelineSeedAsked,
  pipelineSeedRefusal,
  pipelineSeedTierRefusal,
  type PipelineSeedOutcome,
  type PipelineSeedPreview,
  type PipelineSeedRequest,
  type SeedAsked,
} from './seedPipeline.js';
import { blankFieldNames } from '../../modules/seed/blankFields.js';
import { SeedTemplateStore } from '../../modules/seed/SeedTemplateStore.js';
import { SeedTemplateManager } from '../../modules/seed/SeedTemplateManager.js';
import { seedRunLinksOf } from '../../modules/seed/seedRunLinks.js';
import { AIPersonaManager } from '../../modules/ai/AIPersonaManager.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { isNetworkError } from '../../core/common/isNetworkError.js';
import {
  payloadIssueList,
  validatePayload,
  opaqueIdSchema,
  seedExecutePayloadSchema,
  seedDescribeGlobalPayloadSchema,
  seedDescribeObjectPayloadSchema,
  seedTemplateIdPayloadSchema,
  seedTemplateSavePayloadSchema,
  seedTemplateImportPayloadSchema,
  seedCreatePersonaPayloadSchema,
  seedAutomationPayloadSchema,
  seedTemplatePayloadSchema,
  seedScenarioPacksPayloadSchema,
  seedScenarioPreparePayloadSchema,
  seedScenarioExecutePayloadSchema,
  seedScenarioAgentsPayloadSchema,
  seedScenarioSavePayloadSchema,
  seedScenarioTestFilePayloadSchema,
} from '../validatePayload.js';
import { RetryableOperation } from '../../core/engine/RetryableOperation.js';
import { TimeoutManager } from '../../core/engine/TimeoutManager.js';
import { seedInsert, type SeedInsertConnection } from '../../modules/seed/seedInsert.js';
import { seedInsertCalls } from '../../modules/seed/seedRunCalls.js';
import { splitAllowanceAnswerOf } from '../../core/common/governorLimit.js';
import type { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import type { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import type { InsertResult, SeedProgressEvent } from '../../modules/seed/SeedOrchestrator.js';
import type { SeedRunCreations } from '../../modules/seed/SeedRunCreations.js';
import { keepOrgClock } from '../../modules/sync/clockReadings.js';
import { keepRunUser } from '../../modules/sync/runUser.js';
import {
  personRecordTypes,
  seedRecordTypeOptions,
  templateForAccountKinds,
} from '../../modules/seed/seedRecordTypes.js';
import { ACCOUNT } from '../../core/common/platformRecords.js';
import { consultProductionGuard } from '../../core/precheck/consultProductionGuard.js';
import {
  withGivenAnswer,
  type ProductionGuard,
  type RunConfirmationAnswer,
  type WriteConfirmation,
} from '../../core/precheck/ProductionGuard.js';
import { StepCancelledError } from '../../modules/automation/StepExecutor.js';
import {
  SEED_STORAGE_EXCEEDED,
  seedFitBudgetOf,
  seedPartitionOf,
  seedRunSlicesOf,
  seedStorageGate,
  type SeedWritePath,
} from '../../modules/seed/seedStorage.js';
import { duplicateRulesOf } from '../../modules/seed/seedDuplicateRules.js';
import {
  seedAuditFitOf,
  seedFitProposalOf,
  seedLeavesEmptyOf,
  seedRoomOf,
  seedWritesOf,
  seedWritesOfObjects,
  type SeedWrites,
} from '../../modules/seed/seedFit.js';
import {
  API_BUDGET_EXCEEDED,
  automationReadRequests,
  CHECKPOINT_REFUSED,
  confirmationApiOf,
  confirmationStorageOf,
  deliverabilityPartOf,
  EMAILS_NOT_ACCEPTED,
  formatMB,
  limitsOfOrg,
  storageCountedOf,
  readEmailLimits,
  takeCheckpointFirst,
} from '../../modules/forge/ForgeRunGate.js';
import {
  NO_APEX_IN_PRODUCTION,
  readEmailDeliverability,
  runEmailsOf,
  type RunEmails,
} from '../../modules/forge/targetDeliverability.js';
import {
  BEFORE_RUN_DELETED_WORDS,
  beforeRunFailedWords,
  beforeRunProgressWords,
  type BeforeRunAsk,
  type BeforeRunCheckpoints,
} from '../../modules/checkpoint/beforeRunCheckpoint.js';
import {
  SEED_EMAILS_EXCEEDED,
  readSeedAutomation,
  seedAutomationLines,
  seedEmailGate,
  type SeedAutomationRead,
} from '../../modules/seed/seedAutomation.js';
import type { TargetAutomationReader } from '../../modules/forge/TargetAutomationReader.js';
import { seedLocaleOf } from '../../modules/seed/seedLocale.js';
import { ownObjectsOrgOf, readOrgOwnObjects } from '../../modules/seed/orgOwnObjects.js';
import { emptyCounts, noteRunBegun, recordWriteRun } from '../../modules/audit/auditTrail.js';
import { RUN_CANCELLED } from '../../modules/forge/forgeAudit.js';
import { removalOrg } from '../../modules/forge/ForgeRunRemoval.js';
import { datesIn } from '../../modules/forge/movedDates.js';
import { RUN_FILE_UNWRITTEN, runFileStoppedWords } from '../../core/engine/callLines.js';
import { organizationIdsNowOf } from './organizationIdNow.js';
import { endedByItsFile, endStoppedRun } from './stoppedRunEnd.js';
import { aiSentence, noAssistantSentence } from './ai/aiSentences.js';
import { isUncopyableObject } from '@sandforge/shared';
import type { ToolingQueries } from '../../modules/seed/scenario/scenarioOrg.js';
import type { KnowledgeOrg } from '../../modules/seed/seedKnowledge.js';

/** The code a seed the user declined at its write question is answered with. */
export const SEED_WRITE_DECLINED = 'SEED_WRITE_DECLINED';

/**
 * How long reading what the org runs as a seed's records are created may
 * take, before the confirmation and before the run: as a removal's sweep
 * reads it. Past it, the read is said to have failed, and the seed is not
 * held back.
 */
const AUTOMATION_TIMEOUT_MS = 60_000;

/** What a seed runs with once its request is read. */
interface SeedRunPayload {
  orgId: string;
  template: Record<string, unknown>;
  /** The objects written as person accounts (`templateForAccountKinds`). */
  personObjects: string[];
  /** The locale its people and places are drawn in. */
  locale: string;
  /** The mute it was asked for, planned before its gate: held while it writes. */
  mute?: RunMute;
  /** The fit its counts were taken from, as the audit trail says it. */
  fit?: AuditFit;
  /**
   * The emails of what still runs, as its gate judged them, and whether they
   * were accepted: the lease is checked against them, and the audit trail
   * says them.
   */
  emails?: SeedEmails;
}

/**
 * Why a seed is not run, found before its first write: what the page's
 * `seed:error` says, and what its `operation:failed` says when the refusal
 * ends the run's lifecycle; a pipeline's step fails with the message.
 */
interface SeedRefusal {
  code: string;
  message: string;
  /** What the page's `seed:error` carries beside its code. */
  extraPayload?: Record<string, unknown>;
  /** Set when `operation:failed` follows: whether SandForge worded the refusal (`authored`). */
  failed?: { authored: boolean };
}

/** A run's emails as its gate judged them, and whether its question's answer accepted them. */
export interface SeedEmails {
  read: RunEmails;
  accepted: boolean;
}

/**
 * What the audit trail says of a run's emails: what was read of the org,
 * and that they were accepted. Nothing when nothing that ran sends one.
 */
export function emailsAuditDetails(
  emails: SeedEmails | undefined,
): { details: Record<string, string> } | Record<string, never> {
  const read = emails?.read.gate.audit;
  if (read === undefined) return {};
  return {
    details: {
      deliverability: read,
      ...(emails?.accepted === true ? { confirmed: 'emails' } : {}),
    },
  };
}

/**
 * Why a run of the Seed page asked to take a checkpoint first takes none, in
 * a window whose checkpoints its handler was never given: the run is refused,
 * nothing written, rather than run without the rewind the option promised.
 */
const NO_CHECKPOINTS_HERE = 'the checkpoints of this window are not open to the Seed page';

/**
 * The checkpoint a run of the Seed page — a seed, a CSV import, a clone —
 * asked to take first, as its gate scoped it: what the take is asked, and
 * what the question said it would hold and cost.
 */
export interface SeedCheckpointPlanned {
  ask: BeforeRunAsk;
  planned: RunCheckpointEstimate;
}

/**
 * A run of the Seed page that stops before its first write for the
 * checkpoint it takes first: its scope unread, its take refused, failed, or
 * stopped by its Stop while it read. Nothing was written, and its lease
 * assigned nothing. `refusal` is the take's own, by its code, when it gave one.
 * So does one whose lease, read back, left running a sender of emails no
 * question named (`EMAILS_NOT_ACCEPTED`): the lease is given back first.
 */
export class SeedCheckpointStopped extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly refusal?: CheckpointRefusal,
  ) {
    super(message);
    this.name = 'SeedCheckpointStopped';
  }
}

/** What a run of the Seed page says of its progress, as the take of its checkpoint goes. */
export type SeedCheckpointProgress = (
  percent: number,
  processed: number,
  total: number,
  label: string,
) => void;

/**
 * What the checkpoint a run of the Seed page asked to take first would hold
 * and cost, read at its gate through the window's checkpoints, no record
 * read: the refusal a real run would meet is in it, for the run's gate to
 * refuse it by. The run's file is begun by its first write: none of its own
 * refuses the scope.
 *
 * @throws {SeedCheckpointStopped} When the scope cannot be read, or the
 *   window keeps no checkpoints: the run is refused, nothing written.
 */
export async function scopeSeedCheckpoint(
  checkpoints: BeforeRunCheckpoints | undefined,
  ask: BeforeRunAsk,
): Promise<SeedCheckpointPlanned> {
  try {
    if (!checkpoints) throw new Error(NO_CHECKPOINTS_HERE);
    return { ask, planned: await checkpoints.scope(ask, {}) };
  } catch (err: unknown) {
    throw new SeedCheckpointStopped(CHECKPOINT_REFUSED, beforeRunFailedWords(err));
  }
}

/**
 * Take the checkpoint a run of the Seed page asked for first, once its
 * question was answered and before the mute's lease: under the run's Stop,
 * its progress the run's, held to what the question said it takes, the run's
 * own file, by its id, left out of what refuses it.
 *
 * @throws {SeedCheckpointStopped} When the take is refused, fails, or the
 *   run's Stop comes while it reads: nothing is kept, nothing written.
 */
export async function takeSeedCheckpoint(
  checkpoints: BeforeRunCheckpoints | undefined,
  checkpoint: SeedCheckpointPlanned,
  runId: string,
  signal: AbortSignal,
  progress: SeedCheckpointProgress,
): Promise<RunCheckpointTaken> {
  const took = await takeCheckpointFirst(async () => {
    if (!checkpoints) throw new Error(NO_CHECKPOINTS_HERE);
    return checkpoints.take(
      checkpoint.ask,
      { runId },
      {
        planned: checkpoint.planned,
        signal,
        onProgress: ({ percentage, processedObjects, totalObjects }) =>
          progress(
            Math.round(percentage),
            processedObjects,
            totalObjects,
            beforeRunProgressWords(percentage),
          ),
      },
    );
  });
  if ('stop' in took) {
    throw new SeedCheckpointStopped(took.stop.code, took.stop.message, took.stop.refusal);
  }
  return took.checkpoint;
}

/**
 * What becomes of the checkpoint a run of the Seed page took first, once it
 * has ended: kept when it sent a record, whatever became of it after; deleted
 * when it sent none — its lease refused after the take, its Stop before its
 * first write. One the store would not delete, or could not be told of,
 * stays, said in the log.
 *
 * @param label - The run, as its log lines name it.
 */
export async function settleSeedCheckpoint(
  checkpoints: BeforeRunCheckpoints | undefined,
  taken: RunCheckpointTaken | undefined,
  wrote: boolean,
  log: (line: string) => void,
  label: string,
): Promise<RunCheckpointInfo | undefined> {
  if (!taken || !checkpoints) return undefined;
  try {
    return await checkpoints.settle(taken, wrote);
  } catch (err: unknown) {
    log(
      `[WARN] ${label}: the checkpoint '${taken.name}' taken before the run is kept: ` +
        extractErrorMessage(err),
    );
    return taken;
  }
}

/**
 * What a CSV import or a clone writes of each object, as the target's
 * automation fires on it: an insert, and an update where it writes records
 * again — an upsert, and a clone's second pass, which fills the lookups its
 * inserts left empty on the records it created.
 */
export function seedImportWrites(
  objects: readonly string[],
  updates: boolean,
): (objectApiName: string, write: ForgeAutomationWrite) => boolean {
  const written = new Set(objects);
  return (objectApiName, write) =>
    written.has(objectApiName) && (write === 'insert' || (updates && write === 'update'));
}

/**
 * What still runs of the target's automation as a CSV import or a clone
 * writes, for the scope of the checkpoint it takes first: neither mutes, so
 * all of it. A read that failed or took too long names nothing, and the
 * checkpoint then holds the objects the run writes alone.
 */
export function seedImportRunning(
  read: ForgeTargetAutomation | { unread: string },
  writes: (objectApiName: string, write: ForgeAutomationWrite) => boolean,
): BeforeRunAsk['running'] {
  return typeof read.unread === 'string'
    ? { firing: [] }
    : stillRunningOf(read as ForgeTargetAutomation, undefined, writes);
}

/** A seed held to every gate before its first write, ready to run. */
interface SeedCleared {
  conn: Awaited<ReturnType<typeof getJsforceConnection>>;
  /** What the run runs with: the template as the org takes it, and its locale. */
  run: SeedRunPayload;
  plannedRecords: number;
  /** The data storage its gate let it through to take, in MB. */
  storageMB: number;
  /** What its gate weighed a record of each object at, in bytes: what its end is weighed by. */
  rowBytes?: Record<string, number>;
  guardDecision: GuardDecision;
  /** What the org runs as the records are created, or why it could not be read. */
  automation: SeedAutomationRead;
  /** The org, as the user knows it. */
  orgName: string;
  /** What could not be read or counted, the seed going on: each said in the log. */
  warnings: string[];
  /** The checkpoint the seed takes first, as its question showed it; absent when not asked. */
  checkpoint?: SeedCheckpointPlanned;
  /**
   * The smaller calls its gate allows the run when the target's automation
   * refuses a call for a Salesforce limit (`splitAllowanceAnswerOf`): absent
   * when the gate could not read the org's requests.
   */
  splitAllowance?: number;
}

/**
 * What a seed's gates read before Production Guard is asked, for a dry run:
 * what the run would meet, and the question it would put, unasked.
 */
interface SeedGatesRead {
  preview: PipelineSeedPreview;
  /** The storage gate's reading, for the question's words. */
  storage: Awaited<ReturnType<typeof seedStorageGate>>;
  /** Whether the run would put its question before its first write, and about its emails. */
  asks: boolean;
  emailsAsked: boolean;
  emails: RunEmails;
}

/** Why a seed's emails were not accepted, nobody being there to answer: said on the page's channels or as the step's failure. */
function emailsUnanswered(
  emails: RunEmails,
  org: string,
  unanswered: SeedQuestions['unanswered'],
): { code: string; message: string } {
  if (unanswered === 'refuse') {
    return {
      code: PIPELINE_SEED_REFUSAL.unanswered,
      message:
        `The seed needed an answer before it wrote — ${org} delivers the emails what still ` +
        'runs sends, or would not say whether it does — and no Approval step before it ' +
        'approved the run: put one before it. Nothing was written.',
    };
  }
  return {
    code: EMAILS_NOT_ACCEPTED,
    message:
      emails.gate.stop?.message ?? 'The seed was refused for its emails. Nothing was written.',
  };
}

/** A seed as the page asks for one: the pipeline's, with what only the page asks. */
type SeedAskedOfThePage = SeedAsked & {
  muteAutomation?: boolean;
  checkpointFirst?: RunCheckpointRequest;
};

/**
 * Who answers the question a seed puts before its first write, when the org
 * would not say what storage it has left or the run would leave it short of
 * today's API requests; and what comes of a question nobody could answer.
 */
interface SeedQuestions {
  ask: (guard: ProductionGuard, question: WriteConfirmation) => Promise<RunConfirmationAnswer>;
  /** `goOn` for the page's seed, said in the log; `refuse` for a pipeline's, which nobody watches. */
  unanswered: 'goOn' | 'refuse';
}

/** The Seed page's: its user, through the guard's confirmation. */
const PANEL_QUESTIONS: SeedQuestions = {
  ask: (guard, question) => guard.confirmRun(question),
  unanswered: 'goOn',
};

/** How a seed's run ended: its result, whole, or what it failed with. */
type SeedRunEnd = { result: SeedExecutionResult } | { error: unknown };

/** What a scenario's seed hands the run beside its template: what its companion file is made from. */
interface ScenarioSeedRun {
  pack: ScenarioPack;
  /** The options the pack was compiled with, as the page sent them. */
  options: ScenarioCompileOptions;
  compiled: CompiledScenario;
}

/** What a pipeline's Seed step hands the run beside what the page's does. */
interface SeedPipelineRun {
  /** The pipeline, which the run's file names. */
  pipeline: { name: string };
  /** Told how the run ended, once the page has been. */
  ended: (end: SeedRunEnd) => void;
}

/** Why a pipeline's seed needed an answer before its first write, in a phrase. */
function unansweredWhy(storage: Awaited<ReturnType<typeof seedStorageGate>>, org: string): string {
  const why: string[] = [];
  if (storage.check.verdict === 'unread') {
    why.push(`the data storage ${org} has left could not be read (${storage.check.unread})`);
  }
  if (storage.api.verdict === 'near') {
    why.push(
      `it would leave ${org} ${storage.api.remaining - storage.api.estimate} of its ` +
        `${storage.api.max} daily API requests`,
    );
  }
  return why.join(', and ');
}

/** Why a pipeline's seed is refused when its question had no Approval to answer it, its run's and its dry run's alike. */
function unansweredWords(
  storage: Awaited<ReturnType<typeof seedStorageGate>>,
  org: string,
): string {
  return (
    `The seed needed an answer before it wrote — ${unansweredWhy(storage, org)} — and no ` +
    'Approval step before it approved the run: put one before it. Nothing was written.'
  );
}

/**
 * Extra `operation:failed` payload for transport-level seed failures.
 *
 * Seeds are INSERTs — replaying a whole template after partial inserts would
 * duplicate records, so failed seeds are NEVER queued for offline replay
 * (sync upserts are quasi-idempotent and keep the auto-replay). On a network
 * error the failure payload carries an explicit hint instead: the user
 * re-runs the template manually from the Seed module once the org is
 * reachable again, with validation and production guards re-applied.
 *
 * Returns undefined for non-network errors (no hint added).
 */
function buildOfflineReplayHint(
  err: unknown,
  operationId: string,
  log: (msg: string) => void,
): Record<string, unknown> | undefined {
  if (!isNetworkError(err)) {
    return undefined;
  }
  log(`[OFFLINE] seed NOT queued for replay (inserts are not idempotent): ${operationId}`);
  return {
    offlineReplayAvailable: false,
    retryHint:
      'Seed operations are not queued for offline replay (inserts are not idempotent — replaying could duplicate records). Re-run the template manually once the org is reachable again.',
  };
}

/**
 * Created ids and error messages posted back per object, at most. The whole
 * lists went over the bridge: a 50,000-record seed serialised 50,000 ids into
 * one message for a results step that shows counts. recordsCreated and
 * recordsFailed keep the totals, and `truncated` says the lists were cut.
 */
const MAX_RESULT_ENTRIES_PER_OBJECT = 1_000;

/** The issues of a refused template file said at most, the first ones. */
const IMPORT_ISSUES_SAID = 10;

/** What the id of a template SandForge ships begins with: an imported file does not keep it. */
const BUILT_IN_SEED_TEMPLATE = 'prebuilt-';

/** Why a file was not read as a template, before its schema is. */
const SEED_FILE_UNREAD = {
  too_large: 'the file is larger than a seed template is',
  not_json: 'the file is not JSON',
  not_template: 'the file holds no objects: it is not a seed template',
} as const;

/** The result as it is posted to the webview, with its per-object lists capped. */
function capResultForBridge(result: SeedExecutionResult): SeedExecutionResult {
  if (!Array.isArray(result.objectResults)) return result;
  return {
    ...result,
    objectResults: result.objectResults.map((objectResult) => {
      const truncated =
        objectResult.createdIds.length > MAX_RESULT_ENTRIES_PER_OBJECT ||
        objectResult.errors.length > MAX_RESULT_ENTRIES_PER_OBJECT;
      if (!truncated) return objectResult;
      return {
        ...objectResult,
        createdIds: objectResult.createdIds.slice(0, MAX_RESULT_ENTRIES_PER_OBJECT),
        errors: objectResult.errors.slice(0, MAX_RESULT_ENTRIES_PER_OBJECT),
        truncated,
      };
    }),
  };
}

/** A connection's Tooling API query and its next pages, as an agent's catalog is read through. */
function toolingOf(conn: Awaited<ReturnType<typeof getJsforceConnection>>): ToolingQueries {
  return {
    query: async (soql) => conn.tooling.query<Record<string, unknown>>(soql),
    queryMore: async (url) => conn.tooling.queryMore<Record<string, unknown>>(url),
  };
}

/** Why a seed that wrote nothing failed: the first thing one of its objects was refused for. */
function seedFailureReason(result: SeedExecutionResult): string {
  const first = result.objectResults.flatMap((object) => object.errors)[0];
  return first ?? 'The seed wrote no records.';
}

/** Message types handled by SeedOpsHandler. */
const SEED_TYPES = new Set([
  'seed:execute',
  'seed:automation',
  'seed:describe-global',
  'seed:own-objects',
  'seed:describe-object',
  'seed:template:save',
  'seed:template:load',
  'seed:template:list',
  'seed:template:delete',
  'seed:template:import',
  'seed:list-personas',
  'seed:create-persona',
  'seed:scenario:packs',
  'seed:scenario:prepare',
  'seed:scenario:execute',
  'seed:scenario:agents',
  'seed:scenario:save',
  'seed:scenario:test-file',
]);

/**
 * Domain handler for seed-related webview-to-extension messages.
 *
 * Routes seed:* message types to schema description and data generation
 * operations against Salesforce orgs, with production guard checks,
 * performance tracking, retry, timeout, and bulk API support.
 */
export class SeedOpsHandler implements DomainHandler {
  /** Persistence facade for seed templates. */
  private readonly seedTemplateStore: SeedTemplateStore;

  /** Template manager backed by persistent store. */
  private readonly templateManager: SeedTemplateManager;

  /** AI persona manager for built-in and custom personas. */
  private readonly personaManager: AIPersonaManager;

  /** Background operation registry for detached execution. */
  private registry?: BackgroundOperationRegistry;

  /** Live operation tracker feeding the Monitor "live operations" panel. */
  private liveTracker?: LiveOperationTracker;

  /** What each run created, kept on disk for its removal. */
  private runCreations?: SeedRunCreations;

  /**
   * Reads what the org runs as a seed's records are created: a reader of the
   * handler's own, over its connections, loaded on its first read, off the
   * activation path.
   */
  private targetAutomation: Pick<TargetAutomationReader, 'read'> = {
    read: async (orgId, objectApiNames) => (await this.ownReader()).read(orgId, objectApiNames),
  };

  /** The reader {@link targetAutomation} reads through, once loaded. */
  private reader?: Promise<TargetAutomationReader>;

  /** @param deps - Injected handler dependencies. */
  constructor(private readonly deps: HandlerDeps) {
    this.seedTemplateStore = new SeedTemplateStore(deps.configStore);
    this.templateManager = new SeedTemplateManager(
      () => crypto.randomUUID(),
      () => new Date().toISOString(),
      this.seedTemplateStore,
    );
    this.personaManager = new AIPersonaManager({
      unreadableMessage: () => aiSentence(deps, 'unreadable'),
    });
  }

  /**
   * Set the background operation registry for detached execution.
   * Called from ExtensionHandlers after construction.
   *
   * @param registry - The shared BackgroundOperationRegistry instance.
   */
  setRegistry(registry: BackgroundOperationRegistry): void {
    this.registry = registry;
  }

  /**
   * Inject the live operation tracker so seed executions show up in the
   * Monitor "live operations" panel. Called from ExtensionHandlers.
   *
   * @param tracker - The shared LiveOperationTracker instance.
   */
  setLiveOperationTracker(tracker: LiveOperationTracker): void {
    this.liveTracker = tracker;
  }

  /**
   * Where each run keeps what it created, whole, for its removal from the
   * results (`seed:remove`): the results the page gets carry the first
   * thousand ids of an object at most.
   */
  setRunCreations(store: SeedRunCreations): void {
    this.runCreations = store;
  }

  /**
   * The runs this window is writing now, by the id their creations are kept
   * under: kept as they write, they have no end until they end, and the list
   * of earlier seeds read one as a run whose window had closed.
   */
  private readonly runningRuns = new Set<string>();

  /** Whether the run kept under `runId` is still writing, in this window. */
  isRunning(runId: string): boolean {
    return this.runningRuns.has(runId);
  }

  /** Another reader of what the org runs as a seed's records are created than the handler's own. */
  setTargetAutomation(reader: Pick<TargetAutomationReader, 'read'>): void {
    this.targetAutomation = reader;
  }

  /** The handler's own reader of the org's automation, as Forge reads it. */
  private ownReader(): Promise<TargetAutomationReader> {
    this.reader ??= import('../../modules/forge/TargetAutomationReader.js').then(
      ({ TargetAutomationReader, targetAutomationQueries }) =>
        new TargetAutomationReader(
          targetAutomationQueries((orgId) =>
            getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager),
          ),
        ),
    );
    return this.reader;
  }

  /**
   * What the org runs as a seed creates the records of `objects`, and the
   * daily email limits it has left when a record sends any; a read that fails
   * or takes too long says why, and holds nothing back.
   *
   * @param transport - The org's connection, which reads its limits.
   * @param org - The org, as the panel names it.
   * @param writes - The writes the run makes (`seedWritesOf`): what the mute
   *   it would hold is planned for, as the run plans its own.
   * @param given - What was read of the org already, or why it could not be:
   *   a run's gate reads it once, before its storage, and a run that mutes
   *   hands what still runs, what its mute keeps quiet held quiet.
   * @param deliverability - What that gate read of the emails, said as it is.
   */
  private readAutomation(
    orgId: string,
    transport: Parameters<typeof readEmailLimits>[0],
    objects: readonly string[],
    org: string,
    writes: SeedWrites,
    given?: ForgeTargetAutomation | { unread: string },
    deliverability?: RunDeliverability,
  ): Promise<SeedAutomationRead> {
    const reader = this.targetAutomation;
    return readSeedAutomation({
      org,
      objects,
      writes,
      readAutomation: (names) =>
        given === undefined
          ? new TimeoutManager(AUTOMATION_TIMEOUT_MS).withTimeout('seed automation', () =>
              reader.read(orgId, names),
            )
          : typeof given.unread === 'string'
            ? Promise.reject(new Error(given.unread))
            : Promise.resolve(given as ForgeTargetAutomation),
      readLimits: () => readEmailLimits(transport),
      ...(deliverability ? { deliverability } : {}),
      // The page's read, ahead of a run, says whether the emails go out too.
      ...(given === undefined
        ? {
            readDeliverability: () =>
              guardTierOf(this.deps.orgManager.getOrg(orgId)) === 'production'
                ? Promise.resolve(NO_APEX_IN_PRODUCTION)
                : readEmailDeliverability(transport),
          }
        : {}),
    });
  }

  /** Where and how a seed that mutes keeps its lease, in place of the home directory's. */
  setMuteLeases(options: MuteLeaseOptions): void {
    this.muteLeases = options;
  }

  /** Where and how the mute leases are kept, when not the home directory's. */
  private muteLeases: MuteLeaseOptions = {};

  /**
   * The checkpoints of this window, which a seed asked to take one of what it
   * writes before its first write (Checkpoint first) takes it through, as
   * every module's run does. Unset, such a seed is refused, nothing written.
   */
  setBeforeRunCheckpoints(checkpoints: BeforeRunCheckpoints): void {
    this.beforeRunCheckpoints = checkpoints;
  }

  /** See {@link setBeforeRunCheckpoints}. */
  private beforeRunCheckpoints?: BeforeRunCheckpoints;

  /** The seed's progress, and Live Operations', while its checkpoint is taken. */
  private checkpointProgress(operationId: string): SeedCheckpointProgress {
    return (percent, processed, total, label) => {
      sendOperationProgress(this.deps, operationId, percent, processed, total, label);
      this.liveTracker?.updateProgress(operationId, percent, processed, total, label);
    };
  }

  /**
   * `seed:automation`: what the org runs as a seed creates the records of the
   * objects named — the confirmation's account of it, before Start — read
   * only. A read the org refuses in part is answered with what was read and
   * what was not; one that cannot run at all, on `seed:automation:error`.
   */
  private async handleAutomation(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const validated = validatePayload(
      seedAutomationPayloadSchema,
      msg,
      'seed:automation:error',
      this.deps,
    );
    if (!validated) return;
    try {
      const conn = await getJsforceConnection(
        validated.orgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const org = this.deps.orgManager.getOrg(validated.orgId);
      // The mute it offers is planned for what the run writes: the objects
      // asked about inserted, and the article versions written again when
      // the run publishes them, a scenario's.
      const [read, contactPoints] = await Promise.all([
        this.readAutomation(
          validated.orgId,
          conn,
          validated.objects,
          orgDisplayName(org, validated.orgId),
          seedWritesOfObjects(validated.objects, validated.publishes === true),
        ),
        // The fields that hold an email or a phone number, and the rules that
        // may refuse those the run writes: said beside, and a read of them
        // that fails holds nothing back.
        import('../../modules/seed/seedContactPointRules.js').then(({ readSeedContactPoints }) =>
          readSeedContactPoints(conn, validated.objects, (what, reads) =>
            new TimeoutManager(AUTOMATION_TIMEOUT_MS).withTimeout(what, reads),
          ),
        ),
      ]);
      if ('error' in read) throw new Error(read.error);
      const response = buildResponse(this.deps, msg, 'seed:automation:response', {
        orgId: validated.orgId,
        objects: validated.objects,
        preview: { ...read.preview, ...contactPoints },
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'seed:automation', 'seed:automation:error', msg, err, {
        retryable: true,
      });
    }
  }

  /**
   * Handle an incoming bridge message.
   *
   * @param msg - The typed base message from the webview.
   * @returns `true` if the message was handled, `false` otherwise.
   */
  async handle(msg: InboundRequest): Promise<boolean> {
    if (!SEED_TYPES.has(msg.type)) return false;

    switch (msg.type) {
      case 'seed:describe-global':
        await this.handleDescribeGlobal(msg);
        return true;
      case 'seed:own-objects':
        await this.handleOwnObjects(msg);
        return true;
      case 'seed:describe-object':
        await this.handleDescribeObject(msg);
        return true;
      case 'seed:execute':
        await this.handleExecute(msg);
        return true;
      case 'seed:automation':
        await this.handleAutomation(msg);
        return true;
      case 'seed:template:save':
        await this.handleTemplateSave(msg);
        return true;
      case 'seed:template:load':
        await this.handleTemplateLoad(msg);
        return true;
      case 'seed:template:list':
        await this.handleTemplateList(msg);
        return true;
      case 'seed:template:delete':
        await this.handleTemplateDelete(msg);
        return true;
      case 'seed:template:import':
        this.handleTemplateImport(msg);
        return true;
      case 'seed:list-personas':
        await this.handleListPersonas(msg);
        return true;
      case 'seed:create-persona':
        await this.handleCreatePersona(msg);
        return true;
      case 'seed:scenario:packs':
        await this.handleScenarioPacks(msg);
        return true;
      case 'seed:scenario:prepare':
        await this.handleScenarioPrepare(msg);
        return true;
      case 'seed:scenario:execute':
        await this.handleScenarioExecute(msg);
        return true;
      case 'seed:scenario:agents':
        await this.handleScenarioAgents(msg);
        return true;
      case 'seed:scenario:save':
        await this.handleScenarioSave(msg);
        return true;
      case 'seed:scenario:test-file':
        await this.handleScenarioTestFile(msg);
        return true;
      default:
        return false;
    }
  }

  /** The folders of the workspace, in VS Code's order: where packs and test files are. */
  private workspaceFolders(): string[] {
    return this.deps.services?.getWorkspaceFolders?.() ?? [];
  }

  /** Answer a scenario request on its response channel. */
  private answerScenario<T extends ExtensionToWebViewType, P extends PayloadOf<T>>(
    msg: InboundRequest,
    type: T,
    payload: P & Undeclared<T, P>,
  ): void {
    const response = buildResponse<T, P>(this.deps, msg, type, payload);
    this.deps.broker.postToWebview(response);
    this.deps.log(`[TX] ${response.type} id=${response.id}`);
  }

  /**
   * `seed:scenario:packs`: the packs SandForge ships, then the workspace's
   * `*.sandforge-scenario.json` files, each read or said why it is not one.
   */
  private async handleScenarioPacks(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    if (!validatePayload(seedScenarioPacksPayloadSchema, msg, 'seed:error', this.deps)) return;
    try {
      const { listScenarioPacks, nodeScenarioPackFiles } =
        await import('../../modules/seed/scenario/scenarioPackFiles.js');
      const folders = this.workspaceFolders();
      const packs = await listScenarioPacks(nodeScenarioPackFiles(), folders);
      this.answerScenario(msg, 'seed:scenario:packs:response', {
        packs,
        workspace: folders.length > 0,
      });
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'seed:scenario:packs', 'seed:error', msg, err);
    }
  }

  /**
   * `seed:scenario:prepare`: the pack compiled for an org, read only — its
   * case statuses, what its articles can hold — so the confirmation says
   * what the run writes, and the run is sent with what was read.
   */
  private async handleScenarioPrepare(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(seedScenarioPreparePayloadSchema, msg, 'seed:error', this.deps);
    if (!parsed) return;
    try {
      const conn = await getJsforceConnection(
        parsed.orgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const { prepareScenario, readScenarioCaseStatus, scenarioKnowledge } =
        await import('../../modules/seed/scenario/scenarioOrg.js');
      const { seedObjectAccess } = await import('../../modules/seed/seedObjectAccess.js');
      const caseStatus = await readScenarioCaseStatus(
        async (soql) => (await conn.query<Record<string, unknown>>(soql)).records,
      );
      const knowledge = await scenarioKnowledge(seedObjectAccess(conn), (objectApiName) =>
        conn.describe(objectApiName),
      );
      const prepared = prepareScenario(parsed.pack, {
        caseStatus,
        knowledge,
        ...(parsed.seed !== undefined ? { seed: parsed.seed } : {}),
        ...(parsed.articleBodyField !== undefined
          ? { articleBodyField: parsed.articleBodyField }
          : {}),
      });
      this.answerScenario(msg, 'seed:scenario:prepare:response', { ...prepared });
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'seed:scenario:prepare', 'seed:error', msg, err, {
        retryable: true,
      });
    }
  }

  /**
   * `seed:scenario:execute`: seed an org from a pack, compiled here again
   * with the options its preparation answered, through every gate a
   * template's seed goes through, and answered as one: `seed:execute:response`
   * once it has ended, its `scenario` set, or `seed:error`.
   */
  private async handleScenarioExecute(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(seedScenarioExecutePayloadSchema, msg, 'seed:error', this.deps);
    if (!parsed) return;
    const { compileScenario, ScenarioCompileError } =
      await import('../../modules/seed/scenario/compileScenario.js');
    let compiled: CompiledScenario;
    try {
      compiled = compileScenario(parsed.pack, parsed.options);
    } catch (err: unknown) {
      if (!(err instanceof ScenarioCompileError)) throw err;
      sendHandlerError(this.deps, 'seed:scenario:execute', 'seed:error', msg, err, {
        code: 'SCENARIO_INVALID',
        retryable: false,
        extraPayload: { issues: err.issues.map(schemaIssueOf) },
      });
      return;
    }
    // Held to what any template the page sends is held to.
    const template = seedTemplatePayloadSchema.safeParse(compiled.template);
    if (!template.success) {
      sendHandlerError(
        this.deps,
        'seed:scenario:execute',
        'seed:error',
        msg,
        new Error(
          `The scenario compiled to a template the seed refuses: ${template.error.issues[0]?.message ?? 'invalid'}`,
        ),
        {
          code: 'SCENARIO_INVALID',
          retryable: false,
          extraPayload: { issues: payloadIssueList(template.error) },
        },
      );
      return;
    }
    await this.runAsked(
      msg,
      {
        orgId: parsed.orgId,
        template: template.data,
        ...(parsed.locale !== undefined ? { locale: parsed.locale } : {}),
        ...(parsed.muteAutomation !== undefined ? { muteAutomation: parsed.muteAutomation } : {}),
        ...(parsed.checkpointFirst ? { checkpointFirst: parsed.checkpointFirst } : {}),
      },
      { pack: parsed.pack, options: parsed.options, compiled },
    );
  }

  /**
   * A scenario's companion file, written beside its run's once the run has
   * ended: the open cases' ids by key, which its test file is written from.
   * No file for a run that wrote no open case; a file that cannot be written
   * is said, and the run ends as it did.
   */
  private async keepScenario(
    result: SeedExecutionResult,
    scenario: ScenarioSeedRun,
    caseIds: Readonly<Record<string, string>>,
  ): Promise<SeedScenarioRunInfo> {
    const { compiled, pack } = scenario;
    const openCases = compiled.tests.filter((test) => test.openCase !== undefined);
    const openCaseKeys = new Set(openCases.map((test) => test.openCase?.caseKey));
    const openCasesWritten = Object.keys(caseIds).filter((key) => openCaseKeys.has(key)).length;
    const info = {
      packId: pack.id,
      packName: pack.name,
      tests: compiled.tests.length,
      openCasesWritten,
      openCases: openCaseKeys.size,
    };
    if (openCasesWritten === 0) return { ...info, companion: { kind: 'none' } };
    const store = this.runCreations;
    if (!store) {
      return {
        ...info,
        companion: { kind: 'failed', message: 'The runs are not kept in this window.' },
      };
    }
    try {
      const { nodeScenarioSidecarFiles, scenarioRunSidecar, writeScenarioRunSidecar } =
        await import('../../modules/seed/scenario/scenarioRunSidecar.js');
      await writeScenarioRunSidecar(
        nodeScenarioSidecarFiles(),
        store.storagePath,
        scenarioRunSidecar({
          runId: result.operationId,
          pack,
          compiled,
          options: scenario.options,
          caseIds,
        }),
      );
      return { ...info, companion: { kind: 'kept' } };
    } catch (err: unknown) {
      const message = extractErrorMessage(err);
      this.deps.log(
        `[WARN] seed:scenario:execute ${result.operationId}: the companion file could not be ` +
          `written, so its test file cannot be: ${message}`,
      );
      return { ...info, companion: { kind: 'failed', message } };
    }
  }

  /**
   * `seed:scenario:agents`: an org's Agentforce agents, by SOQL on the
   * catalog objects alone, with where a test file would be written and the
   * org's Case picklist values. Read only; an org without an agent is
   * answered so, not refused.
   */
  private async handleScenarioAgents(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(seedScenarioAgentsPayloadSchema, msg, 'seed:error', this.deps);
    if (!parsed) return;
    try {
      const conn = await getJsforceConnection(
        parsed.orgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const { readAgentCatalog } = await import('../../modules/agentforce/agentCatalog.js');
      const { scenarioCasePicklists, toolingQueryAll } =
        await import('../../modules/seed/scenario/scenarioOrg.js');
      const { scenarioProjectOf } = await import('../../modules/seed/scenario/scenarioTestFile.js');
      const read = await readAgentCatalog(toolingQueryAll(toolingOf(conn)));
      const casePicklists = await scenarioCasePicklists((objectApiName) =>
        conn.describe(objectApiName),
      );
      this.answerScenario(msg, 'seed:scenario:agents:response', {
        orgId: parsed.orgId,
        agents: read.kind === 'agents' ? { kind: 'agents', agents: read.catalog.agents } : read,
        project: await scenarioProjectOf(this.workspaceFolders()),
        ...(casePicklists ? { casePicklists } : {}),
      });
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'seed:scenario:agents', 'seed:error', msg, err, {
        retryable: true,
      });
    }
  }

  /** `seed:scenario:save`: save a reviewed pack in the workspace, never over a file there unless told. */
  private async handleScenarioSave(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(seedScenarioSavePayloadSchema, msg, 'seed:error', this.deps);
    if (!parsed) return;
    try {
      const { nodeScenarioPackFiles, saveScenarioPack } =
        await import('../../modules/seed/scenario/scenarioPackFiles.js');
      const outcome = await saveScenarioPack(
        nodeScenarioPackFiles(),
        this.workspaceFolders(),
        parsed.pack,
        parsed.overwrite === true,
      );
      this.answerScenario(msg, 'seed:scenario:save:response', { outcome });
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'seed:scenario:save', 'seed:error', msg, err);
    }
  }

  /**
   * `seed:scenario:test-file`: write the Agentforce test file of a
   * scenario's run into the workspace, for the org the run wrote to, as
   * its companion file and the pack it was seeded from make it. Never
   * deployed, never run: the commands that do are answered for the page.
   */
  private async handleScenarioTestFile(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(seedScenarioTestFilePayloadSchema, msg, 'seed:error', this.deps);
    if (!parsed) return;
    const answer = (outcome: SeedScenarioTestFileOutcome): void =>
      this.answerScenario(msg, 'seed:scenario:test-file:response', {
        runId: parsed.runId,
        outcome,
      });
    try {
      const store = this.runCreations;
      const run = store ? await store.get(parsed.runId) : undefined;
      const org = run ? this.deps.orgManager.getOrg(run.targetOrgId) : undefined;
      if (!store || !run || !org) {
        answer({
          kind: 'unavailable',
          reason: 'run-unknown',
          message: !run
            ? 'Nothing of this run is kept any more.'
            : 'The org this run wrote to is no longer connected to SandForge: reconnect it on ' +
              'the Organizations page, then write the test file again.',
        });
        return;
      }
      const conn = await getJsforceConnection(
        run.targetOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const { readAgentCatalog } = await import('../../modules/agentforce/agentCatalog.js');
      const { nodeAgentTestSpecFiles } = await import('../../modules/agentforce/testSpecWriter.js');
      const { toolingQueryAll } = await import('../../modules/seed/scenario/scenarioOrg.js');
      const { findScenarioPack, nodeScenarioPackFiles } =
        await import('../../modules/seed/scenario/scenarioPackFiles.js');
      const { nodeScenarioSidecarFiles } =
        await import('../../modules/seed/scenario/scenarioRunSidecar.js');
      const { scenarioProjectOf, writeRunTestFile } =
        await import('../../modules/seed/scenario/scenarioTestFile.js');
      const folders = this.workspaceFolders();
      const outcome = await writeRunTestFile(
        { sidecar: nodeScenarioSidecarFiles(), spec: nodeAgentTestSpecFiles() },
        {
          runId: parsed.runId,
          storagePath: store.storagePath,
          project: await scenarioProjectOf(folders),
          alias: orgDisplayName(org, run.targetOrgId),
          choice: parsed.choice,
          ...(parsed.overwrite !== undefined ? { overwrite: parsed.overwrite } : {}),
          readCatalog: () => readAgentCatalog(toolingQueryAll(toolingOf(conn))),
          findPack: (packId, fingerprint) =>
            findScenarioPack(nodeScenarioPackFiles(), folders, packId, fingerprint),
        },
      );
      answer(outcome);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'seed:scenario:test-file', 'seed:error', msg, err, {
        retryable: true,
      });
    }
  }

  /** Save a seed template (create new or update existing). */
  private async handleTemplateSave(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(seedTemplateSavePayloadSchema, msg, 'seed:error', this.deps);
    if (!parsed) return;
    try {
      const template = parsed.template as unknown as SeedTemplate;

      if (template.id && this.templateManager.get(template.id)) {
        const updated = this.templateManager.update(template.id, template);
        const response = buildResponse(this.deps, msg, 'seed:template:save:response', {
          success: true,
          id: updated.id,
        });
        this.deps.broker.postToWebview(response);
        this.deps.log(`[TX] ${response.type} id=${response.id}`);
      } else {
        const created = this.templateManager.create(template);
        const response = buildResponse(this.deps, msg, 'seed:template:save:response', {
          success: true,
          id: created.id,
        });
        this.deps.broker.postToWebview(response);
        this.deps.log(`[TX] ${response.type} id=${response.id}`);
      }
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'seed:template:save', 'seed:error', msg, err);
    }
  }

  /**
   * Import…: a template's file, read with `readSeedTemplateFile` and checked
   * by `seedTemplatePayloadSchema`, the schema `seed:execute` and `sandforge
   * seed --template-file` check a template with, so the gallery lists no
   * template a run would refuse. A file whose id a saved template has
   * replaces it, as a run of the command line takes the file as it is; any
   * other is saved as a new one, under the file's id. A refusal says the
   * first issues, each with where it is, and saves nothing.
   *
   * A file whose id no template here had was saved under a new id: a
   * teammate's file, imported again once changed, found nothing to replace
   * and the gallery listed it twice. It keeps its id now, as Sync's import
   * keeps a configuration's, save a built-in template's (`prebuilt-*`): saved
   * under it, it would stand in for the built-in in a pipeline's Seed step,
   * and a pipeline's export would leave it out as one SandForge ships.
   */
  private handleTemplateImport(msg: InboundRequest): void {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(seedTemplateImportPayloadSchema, msg, 'seed:error', this.deps);
    if (!parsed) return;
    const answer = (payload: SeedTemplateImportResponse['payload']): void => {
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'seed:template:import:response', payload),
      );
    };
    try {
      const read = readSeedTemplateFile(parsed.content);
      if (!read.ok) {
        answer({ success: false, issues: [SEED_FILE_UNREAD[read.reason]] });
        return;
      }
      const checked = seedTemplatePayloadSchema.safeParse(read.template);
      const unread = seedTemplateKeyIssues(read.template);
      if (!checked.success || unread.length > 0) {
        answer({
          success: false,
          issues: [...unread, ...(checked.error?.issues ?? [])]
            .slice(0, IMPORT_ISSUES_SAID)
            .map((issue) => `${issue.path.join('.') || 'the template'}: ${issue.message}`),
        });
        return;
      }
      const given = checked.data as unknown as SeedTemplate;
      const id = typeof given.id === 'string' && given.id !== '' ? given.id : undefined;
      const replaced = id !== undefined && this.templateManager.get(id) !== undefined;
      const template = {
        ...given,
        version: typeof given.version === 'number' ? given.version : 1,
        objects: checked.data.objects.map((object) => ({
          ...object,
          batchSize: object.batchSize ?? 200,
        })),
      } as SeedTemplate;
      const kept =
        id !== undefined &&
        !id.startsWith(BUILT_IN_SEED_TEMPLATE) &&
        opaqueIdSchema.safeParse(id).success
          ? id
          : undefined;
      const saved = replaced
        ? this.templateManager.update(id, template)
        : this.templateManager.create(template, kept);
      this.deps.log(
        `[TX] seed:template:import:response ${replaced ? 'replaced' : 'saved'} ${saved.id}`,
      );
      const blankFields = blankFieldNames(saved);
      answer({
        success: true,
        id: saved.id,
        name: saved.name,
        replaced,
        ...(blankFields.length > 0 ? { blankFields } : {}),
      });
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'seed:template:import', 'seed:error', msg, err);
    }
  }

  /** Load a seed template by ID. */
  private async handleTemplateLoad(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(seedTemplateIdPayloadSchema, msg, 'seed:error', this.deps);
    if (!parsed) return;
    try {
      const template = this.seedTemplateStore.load(parsed.id);
      const response = buildResponse(this.deps, msg, 'seed:template:load:response', {
        template: template ?? null,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'seed:template:load', 'seed:error', msg, err);
    }
  }

  /** List all seed templates (summary view). */
  private async handleTemplateList(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    try {
      const templates = this.seedTemplateStore.list();
      const summaries = templates.map((t) => ({
        id: t.id,
        name: t.name,
        description: t.description,
        tags: t.tags,
        updatedAt: t.updatedAt,
        objectCount: seedObjectNames(t.objects).length,
        totalRecords: t.objects.reduce((sum, o) => sum + o.recordCount, 0),
      }));
      const response = buildResponse(this.deps, msg, 'seed:template:list:response', {
        templates: summaries,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'seed:template:list', 'seed:error', msg, err);
    }
  }

  /** Delete a seed template by ID. */
  private async handleTemplateDelete(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(seedTemplateIdPayloadSchema, msg, 'seed:error', this.deps);
    if (!parsed) return;
    try {
      const success = this.seedTemplateStore.delete(parsed.id);
      const response = buildResponse(this.deps, msg, 'seed:template:delete:response', { success });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'seed:template:delete', 'seed:error', msg, err);
    }
  }

  /** List all built-in and custom personas. */
  private async handleListPersonas(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    try {
      const builtIn = this.personaManager.getBuiltInPersonas();
      const custom = this.personaManager.getCustomPersonas();
      const personas: PersonaMsg[] = [...builtIn, ...custom].map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        industry: p.industry,
        locale: p.locale,
        dataPatterns: p.dataPatterns,
      }));
      const response = buildResponse(this.deps, msg, 'seed:list-personas:response', { personas });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'seed:list-personas', 'seed:error', msg, err);
    }
  }

  /** Create a custom persona from a text description using AI. */
  private async handleCreatePersona(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(seedCreatePersonaPayloadSchema, msg, 'seed:error', this.deps);
    if (!parsed) return;
    try {
      const payload = parsed;
      if (!payload.description || payload.description.trim().length === 0) {
        const response = buildResponse(this.deps, msg, 'seed:create-persona:response', {
          persona: {
            id: '',
            name: '',
            description: '',
            industry: '',
            locale: '',
            dataPatterns: {},
          },
          success: false,
          error: aiSentence(this.deps, 'persona-not-described'),
        });
        this.deps.broker.postToWebview(response);
        return;
      }

      const services = this.deps.services;
      if (!services?.isAIEnabled()) {
        throw new Error(await noAssistantSentence(this.deps));
      }
      // Route through the unified AI client (breaker + budget + redaction).
      // A missing key surfaces AnthropicAdapter's explicit "not configured" error.
      const aiProvider = async (prompt: string): Promise<string> => {
        const result = await services.aiClient().chat({
          messages: [{ role: 'user', content: prompt }],
        });
        return result.text;
      };

      const persona = await this.personaManager.createCustomPersona(
        payload.description,
        aiProvider,
      );
      const personaMsg: PersonaMsg = {
        id: persona.id,
        name: persona.name,
        description: persona.description,
        industry: persona.industry,
        locale: persona.locale,
        dataPatterns: persona.dataPatterns,
      };
      const response = buildResponse(this.deps, msg, 'seed:create-persona:response', {
        persona: personaMsg,
        success: true,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'seed:create-persona', 'seed:error', msg, err);
    }
  }

  /**
   * Build the AI call function for seed data generation.
   * When AI is enabled, routes prompts through the unified client (breaker +
   * budget). When AI is disabled — or when a call fails (missing key, open
   * breaker, token budget, network, or an answer the model declined, cut off
   * or left empty) — returns '[]': FieldMapper then fills every ai_generate
   * field the call left empty with a generated sentence, so the run continues
   * and the refusal is only logged.
   */
  private buildSeedCallAI(): (prompt: string) => Promise<string> {
    const services = this.deps.services;
    if (!services?.isAIEnabled()) {
      return async () => '[]';
    }
    return async (prompt: string): Promise<string> => {
      try {
        const result = await services.aiClient().chat({
          messages: [{ role: 'user', content: prompt }],
        });
        return result.text;
      } catch (err: unknown) {
        this.deps.log(
          `[AI] seed data generation failed, falling back to faker: ${extractErrorMessage(err)}`,
        );
        return '[]';
      }
    };
  }

  private async handleDescribeGlobal(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(seedDescribeGlobalPayloadSchema, msg, 'seed:error', this.deps);
    if (!parsed) return;
    const payload = parsed;
    const config = robustnessConfigOf(this.deps);

    try {
      const conn = await getJsforceConnection(
        payload.orgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );

      const timeout = new TimeoutManager(config.timeouts.describeGlobal);
      const result = await timeout.withTimeout('describe-global', () => conn.describeGlobal());

      const objects = result.sobjects
        .filter((s: { createable: boolean }) => s.createable)
        // See SeedCloneHandler: `createable` is not "a copy can make one".
        .filter((s: { name: string }) => !isUncopyableObject(s.name))
        .map((s: { name: string; label: string }) => ({
          apiName: s.name,
          label: s.label,
          recordCount: 0,
          dependencies: [],
        }));

      const response = buildResponse(this.deps, msg, 'seed:describe-global:response', { objects });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'seed:describe-global', 'seed:error', msg, err);
    }
  }

  /**
   * The org's own objects, with the records each holds (`orgOwnObjects.ts`):
   * pinned in the wizard's list, and what a fill of the org opens the wizard
   * on when they hold none. Bounded by the global describe's timeout, as the
   * list of objects is.
   */
  private async handleOwnObjects(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(seedDescribeGlobalPayloadSchema, msg, 'seed:error', this.deps);
    if (!parsed) return;
    const config = robustnessConfigOf(this.deps);
    try {
      const conn = await getJsforceConnection(
        parsed.orgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const objects = await new TimeoutManager(config.timeouts.describeGlobal).withTimeout(
        'own-objects',
        () => readOrgOwnObjects(ownObjectsOrgOf(conn)),
      );
      const response = buildResponse(this.deps, msg, 'seed:own-objects:response', {
        orgId: parsed.orgId,
        objects,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'seed:own-objects', 'seed:error', msg, err);
    }
  }

  private async handleDescribeObject(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(seedDescribeObjectPayloadSchema, msg, 'seed:error', this.deps);
    if (!parsed) return;
    const payload = parsed;
    const config = robustnessConfigOf(this.deps);

    try {
      const conn = await getJsforceConnection(
        payload.orgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const safeObjectName = sanitizeSoqlObjectName(payload.objectApiName);
      const { activeValues } = await import('../../modules/seed/describedFields.js');

      const timeout = new TimeoutManager(config.timeouts.describe);
      const result = await timeout.withTimeout('describe-object', () =>
        conn.describe(safeObjectName),
      );

      const fields = (
        result.fields as {
          name: string;
          label: string;
          type: string;
          nillable: boolean;
          defaultedOnCreate: boolean;
          defaultValue?: unknown;
          unique?: boolean;
          picklistValues?: { value: string; active?: boolean }[];
          referenceTo?: string[];
          length: number;
          createable: boolean;
          precision?: number;
          scale?: number;
          digits?: number;
        }[]
      )
        .filter((f) => f.createable)
        .map((f) => ({
          fieldApiName: f.name,
          label: f.label,
          type: f.type,
          required: !f.nillable && !f.defaultedOnCreate,
          ...(f.defaultValue != null ? { hasDefault: true as const } : {}),
          // Those the org still takes: an inactive one was offered, and drawn.
          picklistValues: activeValues(f),
          referenceTo: f.referenceTo ?? [],
          length: f.length,
          integerDigits: integerDigitsOf(f),
          unique: f.unique === true,
          // The wizard gives each field its first rule from this description
          // alone, and a name field holds a person's name on a contact and a
          // company's on an account.
          objectApiName: payload.objectApiName,
        }));

      // The record types the panel lets a seed choose, a person account's
      // marked: it offered none, and person accounts were seeded from the
      // command line only.
      const recordTypes = seedRecordTypeOptions(
        safeObjectName,
        (result as { recordTypeInfos?: unknown }).recordTypeInfos,
        safeObjectName === ACCOUNT ? await personRecordTypes(conn) : [],
      );
      const response = buildResponse(this.deps, msg, 'seed:describe-object:response', {
        objectApiName: payload.objectApiName,
        objectLabel: (result as { label: string }).label,
        fields,
        recordTypes,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'seed:describe-object', 'seed:error', msg, err);
    }
  }

  private async handleExecute(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const validated = validatePayload(seedExecutePayloadSchema, msg, 'seed:error', this.deps);
    if (!validated) return;
    // The declared message type must accept what the schema lets through:
    // this assignment fails to compile when the two drift apart.
    const parsed: SeedExecuteRequest['payload'] & typeof validated = validated;
    // Seed has no dry run. The flag used to return `{ dryRun: true,
    // insertedCount: 0, results: [] }` before generating anything: nothing was
    // written, but nothing was previewed either, and the answer read as a
    // preview that had passed. Refused here, before the org is touched.
    if (parsed.dryRun === true) {
      sendHandlerError(
        this.deps,
        'seed:execute',
        'seed:error',
        msg,
        new Error('Seed has no dry run: remove "dryRun" from this request to run the seed.'),
        { code: 'DRY_RUN_UNSUPPORTED', retryable: false },
      );
      return;
    }
    await this.runAsked(msg, parsed);
  }

  /**
   * Run a seed the page asked for — a template's, or a scenario's compiled —
   * held to its gates, in the background.
   *
   * @param scenario - The pack the template was compiled from, for a scenario's seed.
   */
  private async runAsked(
    msg: InboundRequest,
    parsed: SeedAskedOfThePage,
    scenario?: ScenarioSeedRun,
  ): Promise<void> {
    // The request id is the operation id, as for sync: the page knows the id of
    // the request it sent, so it can match operation:* events and aim
    // execution:abort at its own run rather than whichever run reported last.
    const operationId = msg.id;
    const failure: OperationFailureContext = { module: 'seed', operation: msg.type };

    try {
      // A scenario's run publishes its articles once written: written again.
      const cleared = await this.clearSeed(
        parsed,
        operationId,
        failure,
        PANEL_QUESTIONS,
        scenario !== undefined,
      );
      if ('refusal' in cleared) {
        // Settle the in-flight useBridgeMutation listener on seed:error (same
        // dual-channel contract as sync — without it the mutation spun until
        // its 120 s timeout), correlated to the request so the webview can
        // drop stale error responses; and end the run's lifecycle when the
        // refusal has one.
        const { refusal } = cleared;
        sendHandlerError(this.deps, 'seed:execute', 'seed:error', msg, new Error(refusal.message), {
          code: refusal.code,
          retryable: false,
          ...(refusal.extraPayload ? { extraPayload: refusal.extraPayload } : {}),
        });
        if (refusal.failed) {
          sendOperationFailed(this.deps, operationId, refusal.message, false, {
            context: failure,
            ...(refusal.failed.authored ? { authored: true } : {}),
          });
        }
        return;
      }

      const description = scenario
        ? `Seed of the scenario ${scenario.pack.name}`
        : 'Seed data generation';
      const { abortController, execution } = this.beginSeed(
        msg,
        cleared,
        operationId,
        failure,
        description,
        undefined,
        scenario,
      );

      // Register with BackgroundOperationRegistry if available
      if (this.registry) {
        this.registry.register(operationId, 'seed', description, execution, abortController);
      } else {
        // Fallback: await directly when no registry is available
        await execution;
      }

      // Return immediately -- execution continues in background
    } catch (err: unknown) {
      this.deps.infraServices?.performanceTracker?.complete(operationId);
      // No-op when the operation never reached registration (connection or
      // guard failure happens before sendOperationStarted).
      this.liveTracker?.fail(operationId, extractErrorMessage(err));
      // Dual channel, single display (same contract as sync): `operation:failed`
      // carries the lifecycle; `seed:error` settles the in-flight webview
      // mutation (useBridgeMutation listens on seed:execute:response /
      // seed:error — without it the user stared at a 120 s timeout). Both
      // carry the offline retryHint on transport failures.
      const offlineHint = buildOfflineReplayHint(err, operationId, this.deps.log);
      sendHandlerError(this.deps, 'seed:execute', 'seed:error', msg, err, {
        code: guardRefusalCode(err),
        retryable: true,
        extraPayload: offlineHint,
      });
      sendOperationFailed(this.deps, operationId, extractErrorMessage(err), true, {
        extraPayload: offlineHint,
        context: failure,
      });
    }
  }

  /**
   * Hold a seed to everything it is held to before its first write, the Seed
   * page's and a pipeline's alike: the record types it writes accounts as,
   * the data storage and the daily API requests the org has left, the emails
   * its records make the org send, Production Guard, and the question put
   * when the storage could not be read or the requests would run short. Each
   * stop is recorded in the audit trail here; the caller says it, on the
   * page's channels or as the step's failure. A refusal of the guard is
   * thrown, as every write path throws it.
   *
   * What the org runs is read first, and the mute planned from it, before
   * the storage: a refusal for the storage or the requests carries the
   * counts that fit (`fit`), room kept for what still runs of the org's
   * automation, computed from what was read for the refusal.
   *
   * A dry run (`dryRun`) is held to the same gates, reads what they read and
   * meets their refusals, and stops before Production Guard is asked: it
   * records nothing in the audit trail, and answers what the gates read.
   *
   * @param asked - The seed as it was asked for.
   * @param failure - The run's failure context, given the objects it writes.
   * @param questions - Who answers the question before the first write.
   * @param publishes - Whether the run publishes its articles once written (a scenario's).
   */
  private clearSeed(
    asked: SeedAskedOfThePage,
    operationId: string,
    failure: OperationFailureContext,
    questions: SeedQuestions,
    publishes?: boolean,
  ): Promise<SeedCleared | { refusal: SeedRefusal }>;
  private clearSeed(
    asked: SeedAskedOfThePage,
    operationId: string,
    failure: OperationFailureContext,
    questions: SeedQuestions,
    publishes: boolean,
    dryRun: true,
  ): Promise<SeedGatesRead | { refusal: SeedRefusal }>;
  private async clearSeed(
    asked: SeedAskedOfThePage,
    operationId: string,
    failure: OperationFailureContext,
    questions: SeedQuestions,
    publishes = false,
    dryRun = false,
  ): Promise<SeedCleared | SeedGatesRead | { refusal: SeedRefusal }> {
    // A dry run's stops are not runs stopped: nothing of them goes to the audit trail.
    const recordStop = (entry: Parameters<typeof recordWriteRun>[1]): void => {
      if (!dryRun) recordWriteRun(this.deps, entry);
    };
    // Fill per-object batch sizes from the `sandforge.seed.defaultBatchSize`
    // setting when the webview omitted them.
    const defaultBatchSize =
      this.deps.services?.getSandforgeSetting?.('seed.defaultBatchSize', 200) ?? 200;
    const objects = asked.template.objects.map((o) => ({
      ...o,
      batchSize: o.batchSize ?? defaultBatchSize,
    }));
    Object.assign(failure, objectsFailureContext(objects));
    const conn = await getJsforceConnection(
      asked.orgId,
      this.deps.orgRegistry,
      this.deps.orgManager,
    );

    // Each account written as the kind its record types give it, as the
    // command line writes them: a person account without Name, a business
    // account without a person's fields. A person type and a business type
    // chosen together are refused before the guard is asked or anything is
    // written.
    const asTemplate = { ...asked.template, objects } as unknown as SeedTemplate;
    const kinds = asTemplate.objects.some((o) => o.objectApiName === ACCOUNT)
      ? templateForAccountKinds(asTemplate, await personRecordTypes(conn))
      : { template: asTemplate, personObjects: [] };
    if ('refusal' in kinds) {
      return { refusal: { code: 'RECORD_TYPES_MIXED', message: kinds.refusal } };
    }
    const payload: SeedRunPayload = {
      orgId: asked.orgId,
      template: kinds.template as unknown as Record<string, unknown>,
      personObjects: kinds.personObjects,
      // The people and places of a seed are drawn in the org's own locale
      // unless the request names one: the panel drew every seed in en_US.
      locale: await seedLocaleOf(asked.locale, conn),
    };

    // Planned record total, known upfront from the template. It feeds the
    // Production Guard impact summary (the sentence the user reads in the
    // production confirmation modal) and the Monitor "live operations" panel.
    const plannedRecords = asked.template.objects.reduce((sum, o) => sum + o.recordCount, 0);
    /** What could not be read or counted, the seed going on: each said in the log. */
    const warnings: string[] = [];
    const warn = (line: string): void => {
      warnings.push(line);
      this.deps.log(`[WARN] seed:execute ${operationId}: ${line}`);
    };

    const org = this.deps.orgManager.getOrg(payload.orgId);
    const orgName = orgDisplayName(org, payload.orgId);
    // An object the template gives more than once is read, held and asked
    // about once, with the records of all its entries.
    const written = seedObjectRecords(kinds.template.objects);
    // What the org runs as the records are created, read once and first: the
    // mute is planned from it, the emails counted from it, and the room its
    // flows take under the records from what of it still runs, before the
    // storage is held against what the records take — a refusal for the
    // storage then proposes counts that fit, room for those flows kept,
    // without a read more. A read that fails is said, and holds nothing back.
    const reader = this.targetAutomation;
    const read = await new TimeoutManager(AUTOMATION_TIMEOUT_MS)
      .withTimeout('seed automation', () =>
        reader.read(
          payload.orgId,
          written.map((o) => o.objectApiName),
        ),
      )
      .catch((err: unknown) => ({ unread: extractErrorMessage(err) }));
    // Asked to mute, the seed plans it from what the target runs on the
    // objects it creates; refused on a production org or for a user who
    // cannot assign, it writes nothing. The lease is taken before its first
    // write, below.
    const writes = seedWritesOf(kinds.template, publishes);
    let mute: RunMute | undefined;
    // The panel's request may ask it; a pipeline's Seed step never does.
    if ('muteAutomation' in asked && asked.muteAutomation === true) {
      try {
        mute = await muteForRun(async () => muteOrgOf(conn), read, {
          ...this.muteLeases,
          writes,
        });
      } catch (err: unknown) {
        if (!isMuteRefusedError(err)) throw err;
        recordStop({
          action: 'seed_execute',
          module: 'seed',
          operationId,
          orgId: payload.orgId,
          outcome: 'stopped',
          code: err.code,
        });
        return {
          refusal: {
            code: err.code,
            message: err.message,
            extraPayload: {},
            failed: { authored: true },
          },
        };
      }
    }
    if (mute) payload.mute = mute;
    const auditFit = seedAuditFitOf(asked.fit, plannedRecords);
    if (auditFit) payload.fit = auditFit;
    // The describes the gate reads of the objects the seed writes, read once
    // and counted with its requests: the slices it prices its inserts in, and
    // which of its records leave a field empty.
    const { describedFieldsOf, requiredForAccountKinds } =
      await import('../../modules/seed/describedFields.js');
    let slicesRead = 0;
    const gateFields = describedFieldsOf(async (objectApiName) => {
      slicesRead++;
      return conn.describe(objectApiName);
    });
    // What still runs of it once the mute's plan holds, nothing assigned, and
    // the room what it creates takes under the records: what a fit keeps and
    // the gate counts. A flow whose start condition requires a field the seed
    // leaves empty on every record starts for none of them.
    const stillRunning = seedRoomOf(
      read,
      mute?.plan,
      writes,
      await seedLeavesEmptyOf(kinds.template, read, gateFields.unset),
    );
    // Whether the org delivers the emails of what still runs, read once the
    // plan says what does and only when something may send one, before the
    // gates count its requests; asked below, with the seed's one question. A
    // seed writes the addresses its template holds, and those the faker draws
    // are on reserved domains, not under .invalid. No Apex runs in a
    // production org, which this path writes to once a person answered the
    // guard.
    const emailsOfRun = await runEmailsOf({
      read,
      ...(mute?.plan ? { plan: mute.plan } : {}),
      writes,
      readDeliverability: () =>
        guardTierOf(org) === 'production'
          ? Promise.resolve(NO_APEX_IN_PRODUCTION)
          : readEmailDeliverability(conn),
      accepted: false,
      target: orgName,
      run: 'seed',
      keepsAddresses: true,
    });
    const emailsSeen: SeedEmails = { read: emailsOfRun, accepted: false };
    payload.emails = emailsSeen;
    const emailsAsked = emailsOfRun.gate.verdict === 'asks';

    // The checkpoint asked first, scoped from the objects the seed creates
    // and what still runs as it creates them, the mute's plan holding, so it
    // holds what those flows create too: no record read, nothing kept. Its
    // requests are counted with the seed's, and its refusal is the seed's,
    // before the guard is asked. A scope that cannot be read refuses the
    // seed: the option promised a rewind the seed could not then have.
    let checkpoint: SeedCheckpointPlanned | undefined;
    if (asked.checkpointFirst !== undefined) {
      const ask: BeforeRunAsk = {
        module: 'seed',
        orgId: payload.orgId,
        operationId,
        written: written.filter((o) => o.recordCount > 0).map((o) => o.objectApiName),
        running: stillRunning.running ?? { firing: [] },
        request: asked.checkpointFirst,
      };
      try {
        checkpoint = await scopeSeedCheckpoint(this.beforeRunCheckpoints, ask);
      } catch (err: unknown) {
        if (!(err instanceof SeedCheckpointStopped)) throw err;
        recordStop({
          action: 'seed_execute',
          module: 'seed',
          operationId,
          orgId: payload.orgId,
          outcome: 'stopped',
          code: err.code,
        });
        return {
          refusal: {
            code: err.code,
            message: err.message,
            extraPayload: {},
            failed: { authored: true },
          },
        };
      }
    }

    // The storage the records take against what the org has left, before the
    // guard is asked and before anything is written: a template three times
    // a Developer Edition's 5 MB filled the org part way through its run.
    const { seedObjectAccess, templateTheOrgTakes } =
      await import('../../modules/seed/seedObjectAccess.js');
    // What it counts: an optional object the org does not take is skipped by the run.
    const taken = await templateTheOrgTakes(kinds.template, seedObjectAccess(conn));
    // Each object priced in the slices its run cuts it in, from the rules it
    // generates its records from once the org's describe is read: a field
    // the org requires and the template names no rule for shrinks a wide
    // object's slices, and the gate priced them from the template's rules.
    // Read from describes of the gate's own, counted with the run's: the run
    // reads its own once its lease is taken, which may open fields.
    const partition = seedPartitionOf(readGrappeConfig(this.deps.services), kinds.template);
    const slices = await seedRunSlicesOf(
      taken,
      {
        describeCreateableFields: gateFields.createable,
        describeRequiredFields: requiredForAccountKinds(gateFields, kinds.personObjects),
      },
      partition,
    );
    // Its requests priced as its insert sends them: an object a duplicate
    // rule watches through REST, as the automation read above found the
    // rules, each partition of a run the setting partitions on its own, and
    // a job past the threshold the run's insert is given; that read itself,
    // as it says what it sent; and the lease of its mute.
    const writePath: SeedWritePath = {
      duplicateRules: duplicateRulesOf(read),
      partition,
      slices,
      slicesRead,
      datesRead: (objects) => datesIn(payload.orgId).readsAtMost(objects),
      bulkThreshold: robustnessConfigOf(this.deps).bulk.threshold,
      automationRead: automationReadRequests(read),
    };
    // What still runs creates under the records counted with them, as the
    // fit below keeps room for it: weighed alone, a seed whose flows open a
    // task under each account went through past what the org had left.
    const storage = await seedStorageGate(
      limitsOfOrg(conn, payload.orgId),
      taken,
      kinds.personObjects,
      orgDisplayName(org, payload.orgId),
      checkpoint?.planned,
      { ...deliverabilityPartOf(emailsOfRun.ofRun), ...mutePartOf(mute?.plan) },
      writePath,
      stillRunning.room,
    );
    if (storage.check.verdict === 'unread') {
      warn(
        `the data storage the org has left could not be read (${storage.check.unread}): ` +
          'whether the records fit is not known',
      );
    }
    if (storage.refusal) {
      // Refused for its checkpoint, the seed is refused under the code every
      // module's run is refused for one, with the take's own beside it: the
      // page said the data storage was exceeded for a checkpoint this
      // machine had no disk for.
      const checkpointRefused = storage.refusedFor === 'checkpoint';
      const code = checkpointRefused
        ? CHECKPOINT_REFUSED
        : storage.refusedFor === 'apiRequests'
          ? API_BUDGET_EXCEEDED
          : SEED_STORAGE_EXCEEDED;
      const takeRefusal = checkpointRefused ? storage.checkpointRefusal?.code : undefined;
      recordStop({
        action: 'seed_execute',
        module: 'seed',
        operationId,
        orgId: payload.orgId,
        outcome: 'stopped',
        code,
        ...(takeRefusal !== undefined ? { details: { checkpointRefusal: takeRefusal } } : {}),
      });
      const check = storage.check;
      // The counts that fit, by share, from the same /limits, room kept for
      // what the flows that still run create: for the person to apply, after
      // which the seed meets its gate again. A checkpoint's refusal is not
      // one a smaller seed answers.
      const fit = checkpointRefused
        ? undefined
        : seedFitProposalOf(
            seedFitBudgetOf(storage),
            taken,
            kinds.personObjects,
            stillRunning.room,
            writePath,
          );
      return {
        refusal: {
          code,
          message: storage.refusal,
          extraPayload: {
            ...(check.verdict === 'unread' || code !== SEED_STORAGE_EXCEEDED
              ? {}
              : {
                  estimateMB: Number(formatMB(check.estimateMB)),
                  remainingMB: check.remainingMB,
                  ...storageCountedOf(check),
                  maxMB: check.maxMB,
                  org: orgDisplayName(org, payload.orgId),
                }),
            ...(takeRefusal !== undefined ? { checkpointRefusal: takeRefusal } : {}),
            ...(fit ? { fit } : {}),
          },
          failed: { authored: true },
        },
      };
    }

    // The emails the records make the org send, against what it has left
    // today, counted from what it runs as they are created, before the guard
    // is asked and before anything is written: a seed of 75 contacts left a
    // Developer Edition at -60 of its 15 single emails, its workflow rule
    // emailing each one. A run that mutes counts what still runs.
    const automation = await this.readAutomation(
      payload.orgId,
      conn,
      written.map((o) => o.objectApiName),
      orgName,
      writes,
      mute?.automation ?? read,
      emailsOfRun.gate.deliverability,
    );
    const emails = seedEmailGate(automation, written, orgName);
    for (const line of emails.unknown ?? []) warn(line);
    if (emails.refusal) {
      recordStop({
        action: 'seed_execute',
        module: 'seed',
        operationId,
        orgId: payload.orgId,
        outcome: 'stopped',
        code: SEED_EMAILS_EXCEEDED,
      });
      return {
        refusal: {
          code: SEED_EMAILS_EXCEEDED,
          message: emails.refusal,
          // A scenario's counts are its pack's, set under Edit as JSON: the
          // page says that, not to set an object to 0, which it has no field for.
          extraPayload: {
            ...(emails.figures ? { ...emails.figures } : {}),
            ...(publishes ? { scenario: true } : {}),
          },
          failed: { authored: true },
        },
      };
    }

    // A dry run ends here, every gate met, the guard not asked: what the run
    // would meet, and whether it would put its question first.
    if (dryRun) {
      return {
        preview: {
          records: taken.objects.reduce((total, o) => total + o.recordCount, 0),
          objects: seedObjectNames(taken.objects).length,
          storage: storage.check,
          apiRequests: storage.api,
          automation: seedAutomationLines(automation, orgName),
          warnings,
        },
        storage,
        asks:
          storage.check.verdict === 'unread' ||
          storage.api.verdict === 'near' ||
          checkpoint !== undefined ||
          emailsAsked,
        emailsAsked,
        emails: emailsOfRun,
      };
    }

    // Production guard check. No write without it: a guard that was never
    // injected refuses the run instead of waving it through.
    const guard = this.deps.infraServices?.productionGuard;
    if (!guard) {
      recordWriteRun(this.deps, {
        action: 'seed_execute',
        module: 'seed',
        operationId,
        orgId: payload.orgId,
        outcome: 'stopped',
        code: PRODUCTION_GUARD_MISSING.code,
      });
      return {
        refusal: {
          code: PRODUCTION_GUARD_MISSING.code,
          message: PRODUCTION_GUARD_MISSING.message,
          failed: { authored: false },
        },
      };
    }
    const guardRequest = {
      orgId: payload.orgId,
      orgTier: guardTierOf(org),
      operation: 'insert' as const,
      objectName: 'SeedData',
      recordCount: plannedRecords,
      module: 'seed',
    };
    const { check, decision } = await consultProductionGuard(guard, guardRequest);
    if (decision === 'refused' || decision === 'declined') {
      recordWriteRun(this.deps, {
        action: 'seed_execute',
        module: 'seed',
        operationId,
        orgId: payload.orgId,
        outcome: 'stopped',
        guard: decision,
      });
    }
    if (decision === 'refused') {
      throw guardBlockedError(check.blockedReason ?? check.impactSummary);
    }
    // Production Guard's question, which every write to a production org is
    // asked and no setting turns off: the user's explicit consent.
    if (decision === 'declined') {
      // The code is the one every write path declines with, so the page says
      // it in the interface language instead of showing this English prose.
      return {
        refusal: {
          code: GUARD_REFUSAL.declined,
          message: 'Operation cancelled by user (confirmation declined).',
          failed: { authored: false },
        },
      };
    }

    // Asked before the first write when the org would not say what storage
    // it has left, or the seed would leave it short of today's API
    // requests: said only in the log, nobody saw either. With nobody to ask,
    // the page's seed goes on, said in the log as before; a pipeline's is
    // refused, nobody having approved it. A checkpoint asked first is always
    // asked about, its cost that of the target's whole tables, and with
    // nobody to answer for it the seed is refused, nothing taken. So are the
    // emails of an org that delivers them all or would not say: going on is
    // the accord to send them, and nobody's silence is one.
    if (
      storage.check.verdict === 'unread' ||
      storage.api.verdict === 'near' ||
      checkpoint !== undefined ||
      emailsAsked
    ) {
      const answer = await questions.ask(guard, {
        stage: 'write',
        module: 'seed',
        org: orgName,
        orgTier: guardTierOf(org),
        objects: written
          .map((o) => ({ objectApiName: o.objectApiName, rows: o.recordCount }))
          .sort((a, b) => b.rows - a.rows),
        total: plannedRecords,
        storage: confirmationStorageOf(storage.check),
        counted: true,
        ...confirmationApiOf(storage.api),
        ...(checkpoint ? { checkpoint: checkpoint.planned } : {}),
        ...emailsOfRun.gate.confirmation,
      });
      if (answer === 'confirmed' && emailsAsked) emailsSeen.accepted = true;
      if (answer === 'declined') {
        recordWriteRun(this.deps, {
          action: 'seed_execute',
          module: 'seed',
          operationId,
          orgId: payload.orgId,
          outcome: 'stopped',
          guard: decision,
          code: SEED_WRITE_DECLINED,
          ...emailsAuditDetails(emailsSeen),
        });
        return {
          refusal: {
            code: SEED_WRITE_DECLINED,
            message: 'The seed was cancelled before it wrote anything. Nothing was written.',
            failed: { authored: true },
          },
        };
      }
      if (answer === 'unavailable' && emailsAsked) {
        const refused = emailsUnanswered(emailsOfRun, orgName, questions.unanswered);
        recordWriteRun(this.deps, {
          action: 'seed_execute',
          module: 'seed',
          operationId,
          orgId: payload.orgId,
          outcome: 'stopped',
          guard: decision,
          code: refused.code,
          ...emailsAuditDetails(emailsSeen),
        });
        return { refusal: { ...refused, failed: { authored: true } } };
      }
      if (answer === 'unavailable' && checkpoint !== undefined) {
        recordWriteRun(this.deps, {
          action: 'seed_execute',
          module: 'seed',
          operationId,
          orgId: payload.orgId,
          outcome: 'stopped',
          guard: decision,
          code: PIPELINE_SEED_REFUSAL.unanswered,
        });
        return {
          refusal: {
            code: PIPELINE_SEED_REFUSAL.unanswered,
            message:
              `The seed needed an answer before it wrote — the checkpoint it takes first reads ` +
              `whole tables of ${orgName} — and there was no one to ask. Nothing was written.`,
            failed: { authored: true },
          },
        };
      }
      if (answer === 'unavailable' && questions.unanswered === 'refuse') {
        recordWriteRun(this.deps, {
          action: 'seed_execute',
          module: 'seed',
          operationId,
          orgId: payload.orgId,
          outcome: 'stopped',
          guard: decision,
          code: PIPELINE_SEED_REFUSAL.unanswered,
        });
        return {
          refusal: {
            code: PIPELINE_SEED_REFUSAL.unanswered,
            message: unansweredWords(storage, orgName),
            failed: { authored: true },
          },
        };
      }
      if (answer === 'unavailable') {
        this.deps.log(
          `[WARN] seed:execute ${operationId}: nobody could be asked about the storage or the ` +
            'API requests the org has left; the seed goes on',
        );
      }
    }
    return {
      conn,
      run: payload,
      plannedRecords,
      storageMB: storage.check.estimateMB,
      ...(storage.rowBytes ? { rowBytes: storage.rowBytes } : {}),
      guardDecision: decision,
      automation,
      orgName,
      warnings,
      ...(checkpoint ? { checkpoint } : {}),
      ...splitAllowanceAnswerOf(storage.api),
    };
  }

  /**
   * Start a seed held to its gates: tracked, announced on `operation:started`,
   * listed in Live Operations, and run in the background.
   *
   * @param description - What Live Operations and the activity feed list it as.
   * @param pipeline - The pipeline step it runs for, when one does.
   * @returns The controller that cancels it, and its run.
   */
  private beginSeed(
    msg: InboundRequest,
    cleared: SeedCleared,
    operationId: string,
    failure: OperationFailureContext,
    description: string,
    pipeline?: SeedPipelineRun,
    scenario?: ScenarioSeedRun,
  ): { abortController: AbortController; execution: Promise<{ status: 'failure' } | void> } {
    // Start performance tracking
    this.deps.infraServices?.performanceTracker?.start(operationId, 'seed');

    sendOperationStarted(this.deps, operationId, 'seed', description);
    // Feed the Monitor "live operations" panel with the same planned total.
    this.liveTracker?.register(operationId, 'seed', description, cleared.plannedRecords);
    // What its gate let it through to write, for a gate of the same org to
    // take off while it writes, until its entry ends it: two seeds at once
    // did not see each other. With the id of its file, which its removal
    // from a terminal knows it by.
    const runId = crypto.randomUUID();
    noteRunBegun(
      { action: 'seed_execute', orgId: cleared.run.orgId, operationId, keptAs: runId },
      { mb: cleared.storageMB, ...(cleared.rowBytes ? { rowBytes: cleared.rowBytes } : {}) },
    );

    // Create AbortController for this operation
    const abortController = new AbortController();

    // Build the execution promise (runs detached in the background)
    const execution = this.executeSeed(
      msg,
      cleared.conn,
      cleared.run,
      operationId,
      runId,
      abortController,
      failure,
      cleared.guardDecision,
      pipeline,
      scenario,
      cleared.checkpoint,
      cleared.splitAllowance,
    );
    return { abortController, execution };
  }

  /**
   * The seed a pipeline's Seed step asks for, or its refusal before anything
   * is read of the org: an org SandForge does not know; a production org,
   * whatever the answer; a sandbox marked Staging with no approval; a
   * template no longer saved, one that no longer reads, or one with an AI rule.
   *
   * @throws With a code (`PIPELINE_SEED_REFUSAL`) when it is refused.
   */
  private pipelineSeedOf(request: PipelineSeedRequest): SeedAsked {
    const org = this.deps.orgManager.getOrg(request.orgId);
    if (!org) {
      throw pipelineSeedRefusal(
        PIPELINE_SEED_REFUSAL.orgUnknown,
        `The org the seed writes to is not connected to SandForge (${request.orgId}): connect ` +
          'it, or choose another. Nothing was written.',
      );
    }
    const tierRefusal = pipelineSeedTierRefusal(
      guardTierOf(org),
      request.answer,
      orgDisplayName(org, request.orgId),
    );
    if (tierRefusal) throw tierRefusal;
    const chosen = pipelineSeedAsked(request.orgId, request.templateId, (id) =>
      this.seedTemplateStore.load(id),
    );
    if ('refusal' in chosen) throw chosen.refusal;
    return chosen.asked;
  }

  /**
   * What a pipeline's Seed step would meet before its first write, read as
   * its run reads it (`clearSeed`): the refusals before the org is read, then
   * the record types, the data storage and the daily API requests the org has
   * left, the emails its records make it send, and the question the run would
   * put first, answered by the Approval before the step or refused without
   * one. Production Guard is not asked, nothing is written, and nothing goes
   * to the audit trail: what a pipeline's dry run says of its Seed step.
   *
   * A dry run said "Seed has no dry run of its own" and read nothing, and a
   * seed of 5.86 MB into an org with 5 MB left passed it, to be refused by
   * its run.
   *
   * @param request - The org, the template, the pipeline and the Approval's answer.
   * @param signal - The step's: aborted, the dry run of the step is stopped.
   * @throws With a code (`PIPELINE_SEED_REFUSAL`, or the page's) when the run
   *   would be refused before it writes; a {@link StepCancelledError} when stopped.
   */
  async previewForPipeline(
    request: PipelineSeedRequest,
    signal?: AbortSignal,
  ): Promise<PipelineSeedPreview> {
    const asked = this.pipelineSeedOf(request);
    const failure: OperationFailureContext = { module: 'seed', operation: 'seed:pipeline' };
    const questions: SeedQuestions = {
      ask: () => Promise.resolve(request.answer.approved ? 'confirmed' : 'unavailable'),
      unanswered: 'refuse',
    };
    const read = await this.clearSeed(asked, crypto.randomUUID(), failure, questions, false, true);
    if ('refusal' in read) throw pipelineSeedRefusal(read.refusal.code, read.refusal.message);
    if (signal?.aborted) {
      throw new StepCancelledError(
        'The simulation of the seed was stopped before it said what the seed would meet. Nothing ' +
          'was written.',
      );
    }
    // The question its run would put first, which the Approval before the
    // step answers: without one, the run is refused, in the run's words.
    if (read.asks && !request.answer.approved) {
      const orgName = orgDisplayName(this.deps.orgManager.getOrg(request.orgId), request.orgId);
      if (read.emailsAsked) {
        const refused = emailsUnanswered(read.emails, orgName, questions.unanswered);
        throw pipelineSeedRefusal(refused.code, refused.message);
      }
      throw pipelineSeedRefusal(
        PIPELINE_SEED_REFUSAL.unanswered,
        unansweredWords(read.storage, orgName),
      );
    }
    return read.preview;
  }

  /**
   * Seed an org for a pipeline's Seed step as a seed of the Seed page runs,
   * with nobody to watch it: held to the same gates (`clearSeed`), kept in the
   * same run file — which names the pipeline — and so listed in Seed's Recent
   * runs and taken back from there, registered in Live Operations, recorded
   * in the audit trail. It resolves once the run has ended.
   *
   * Before anything is read of the org, it is refused: in an org SandForge
   * does not know; in a production org, whatever the answer; in a sandbox
   * marked Staging with no approval; for a template no longer saved, one that
   * no longer reads, or one with an AI rule. Then every question is answered
   * by the request's answer (`withGivenAnswer`): Production Guard's, and the
   * one the page puts when the storage could not be read or the requests
   * would run short — refused without an approval, where the page's seed goes
   * on when nobody can be asked.
   *
   * @param request - The org, the template, the pipeline and the Approval's answer.
   * @param signal - The step's: aborted, the run is cancelled as Cancel in
   *   Live Operations cancels it, and ends with what it wrote before the stop.
   * @returns How the run ended: its result, whole, a cancelled one included.
   * @throws With a code (`PIPELINE_SEED_REFUSAL`, or the page's) when the seed
   *   is refused before it writes; a {@link StepCancelledError} when the step
   *   is cancelled before the run starts; the run's error when it fails.
   */
  async seedForPipeline(
    request: PipelineSeedRequest,
    signal?: AbortSignal,
  ): Promise<PipelineSeedOutcome> {
    const asked = this.pipelineSeedOf(request);

    // No page waits on a pipeline's run: its origin is a listed synthetic
    // request, whose id doubles as the operation id, as a pipeline's Sync.
    const msg = syntheticRequest('seed:pipeline', crypto.randomUUID(), 'seed:execute');
    const operationId = msg.id;
    const failure: OperationFailureContext = { module: 'seed', operation: msg.type };
    const questions: SeedQuestions = {
      ask: () => Promise.resolve(request.answer.approved ? 'confirmed' : 'unavailable'),
      unanswered: 'refuse',
    };
    return withGivenAnswer(request.answer, async () => {
      const cleared = await this.clearSeed(asked, operationId, failure, questions);
      if ('refusal' in cleared) {
        throw pipelineSeedRefusal(cleared.refusal.code, cleared.refusal.message);
      }
      // Cancelled while the org was read or the guard consulted: nothing is written.
      if (signal?.aborted) {
        recordWriteRun(this.deps, {
          action: 'seed_execute',
          module: 'seed',
          operationId,
          orgId: request.orgId,
          outcome: 'stopped',
          guard: cleared.guardDecision,
          code: ABORTED_BEFORE_START,
        });
        throw new StepCancelledError(
          'The seed was cancelled before it wrote anything. Nothing was written.',
        );
      }
      // What the page's confirmation shows before Start, said before the first write.
      const automation = seedAutomationLines(cleared.automation, cleared.orgName);
      for (const line of automation) this.deps.log(`[INFO] seed:execute ${operationId}: ${line}`);

      let ended: SeedRunEnd | undefined;
      const description = `Pipeline seed of ${asked.template.name}`;
      const { abortController, execution } = this.beginSeed(
        msg,
        cleared,
        operationId,
        failure,
        description,
        {
          pipeline: request.pipeline,
          ended: (end) => {
            ended = end;
          },
        },
      );
      // Registered as the page's run is: Live Operations lists it, and its
      // Cancel and the step's both reach the run through the registry.
      this.registry?.register(operationId, 'seed', description, execution, abortController);
      const onAbort = (): void => {
        if (this.registry) this.registry.abort(operationId);
        else abortController.abort();
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        await execution;
      } finally {
        signal?.removeEventListener('abort', onAbort);
      }
      const end = ended as SeedRunEnd | undefined;
      if (end === undefined) throw new Error('The seed ended without a result.');
      if ('error' in end) {
        throw end.error instanceof Error ? end.error : new Error(extractErrorMessage(end.error));
      }
      return {
        operationId,
        runId: end.result.operationId,
        result: end.result,
        automation,
        warnings: cleared.warnings,
      };
    });
  }

  /**
   * Execute seed operation in the background.
   * Extracted from handleExecute to allow detached execution via BackgroundOperationRegistry.
   *
   * Failures are reported on `seed:error` + `operation:failed` and converted to
   * a `{ status: 'failure' }` result rather than a rejection — the same
   * contract as executeSync. The registry reads that status and marks the
   * operation 'failed' (resolving `undefined` would mark a failed seed
   * 'completed' and fire a lying "seed completed" notification); a rejection
   * would double-emit on the no-registry fallback path where handleExecute
   * awaits this promise inside its own try/catch.
   *
   * A run the registry's abort stopped ends as cancelled, with the objects it
   * reached answered to the page and recorded. An error thrown while a cancel
   * is pending is still a failure: only the orchestrator, stopping at the
   * cancel, says a run was cancelled.
   *
   * A pipeline's run (`pipeline`) names its pipeline in the run's file, and
   * is told how the run ended, its result whole, once the page has been.
   *
   * A seed asked to take a checkpoint first (`checkpoint`) takes it here,
   * under its Stop, once its question was answered and before the mute's
   * lease: refused, failed or stopped, the seed writes nothing and assigns
   * nothing. Once it has ended the checkpoint is kept when it sent a record,
   * and deleted when it sent none.
   */
  private async executeSeed(
    msg: InboundRequest,
    conn: Awaited<ReturnType<typeof getJsforceConnection>>,
    payload: SeedRunPayload,
    operationId: string,
    runId: string,
    abortController: AbortController,
    failure: OperationFailureContext,
    guardDecision?: GuardDecision,
    pipeline?: SeedPipelineRun,
    scenario?: ScenarioSeedRun,
    checkpoint?: SeedCheckpointPlanned,
    splitAllowance?: number,
  ): Promise<{ status: 'failure' } | void> {
    const robustnessConfig = robustnessConfigOf(this.deps);
    const startedAt = new Date().toISOString();
    /** The checkpoint the seed took first, once it took one. */
    let taken: RunCheckpointTaken | undefined;
    /** Whether the seed sent a record to the org: its checkpoint is kept once it did. */
    let wrote = false;
    /** The records it created, and the run they are deleted by, once an error ended it with all of them kept. */
    let created = 0;
    let removable: string | undefined;
    /** The id each case of a scenario was given, by its row key: what its tests are about. */
    const caseIds: Record<string, string> = {};
    const templateName = (payload.template as { name?: unknown }).name;
    /** Where the records came from: the template the generator filled in. */
    const source = {
      origin: 'generator' as const,
      ...(typeof templateName === 'string' ? { label: templateName } : {}),
    };

    try {
      // Build robustness-aware insert function
      const bulkManager = bulkManagerOf(this.deps);
      const retryOp = new RetryableOperation({
        retryConfig: robustnessConfig.retry,
        // A batch the org failed on is not sent again once the seed is
        // cancelled, and its backoff is not waited out, as in the writer Sync
        // writes through.
        signal: abortController.signal,
        onRetry: (attempt, classified, delay) => {
          this.deps.log(
            `[RETRY] seed insert attempt=${attempt} code=${classified.originalError.statusCode} delay=${delay}ms`,
          );
        },
      });
      const handlerDeps = this.deps;
      // What the run creates, written down as each insert returns: a window
      // closed under the run, or a host that stopped, left what it had
      // inserted with nothing to take it back from, the run being kept once
      // it ended. The orchestrator runs under its id, which its result and
      // the page's removal name.
      const kept = this.runCreations?.recorder({
        runId,
        targetOrgId: payload.orgId,
        startedAt,
        ...(pipeline ? { pipeline: pipeline.pipeline } : {}),
        // The Organization Id beside the name: its removal and its verification
        // from the command line are by an alias, which reaches the org it names
        // or is refused.
        ...organizationIdsNowOf(this.deps, { targetOrgId: payload.orgId }),
        // The lookups it fills, as its template declares them: what its
        // verification checks each against, a seed having no source to read.
        links: seedRunLinksOf(payload.template as unknown as SeedTemplate),
        // Told to keep the addresses and numbers its template sets: its
        // verification expects some someone can be reached at.
        ...(payload.template.keepContactPoints === true
          ? { keepContactPoints: true as const }
          : {}),
      });
      // The user it writes as, kept in its file for the sweep of its removal:
      // asked as the run begins, and waited for by nothing.
      keepRunUser(kept, () => conn.identity(), `seed:execute ${operationId}`);
      keepOrgClock(kept, () => conn, `seed:execute ${operationId}`);
      // Records written before the insert now running, and the run's total,
      // from the orchestrator's report before each object and each partition.
      // The bulk paths count within one insert call; offsetting them keeps the
      // overall bar from dropping back to 0 when the next call starts.
      const runProgress = { base: 0, total: 0 };
      const reportInsertProgress = (processed: number, total: number, step: string): void => {
        const overall = runProgress.base + processed;
        const overallTotal = Math.max(runProgress.total, overall, total, 1);
        const pct = Math.round((overall / overallTotal) * 100);
        sendOperationProgress(handlerDeps, operationId, pct, overall, overallTotal, step);
        this.liveTracker?.updateProgress(operationId, pct, overall, overallTotal, step);
      };

      // The write path the command line takes too: see `seedInsert`.
      const sending = seedInsert({
        conn: conn as unknown as SeedInsertConnection,
        bulkThreshold: robustnessConfig.bulk.threshold,
        bulkManager,
        retry: retryOp,
        signal: abortController.signal,
        label: `seed:execute ${operationId}`,
        // What a limit of the target's automation may cost in smaller calls,
        // out of what the gate read the org has left, as a clone's.
        ...(splitAllowance !== undefined ? { splitAllowance } : {}),
        log: (line) => this.deps.log(line),
        onProgress: reportInsertProgress,
        // Kept call by call, before each goes — a job with its id once the
        // org opened it — and as each answers: the insert notes them all
        // again once it returns, which the recorder keeps once.
        ...(kept ? { calls: seedInsertCalls(kept) } : {}),
      });
      // What it dates anew of the records of other runs, kept for their removals.
      const dates = datesIn(payload.orgId, operationId);
      const insertRecords = dates.inserting(removalOrg(conn, 'seed:execute'), sending);
      const insertFn = async (
        orgId: string,
        objectApiName: string,
        records: Record<string, unknown>[],
        batchSize: number,
      ): Promise<InsertResult> => {
        if (records.length > 0) wrote = true;
        const answer = await insertRecords(orgId, objectApiName, records, batchSize);
        kept?.note(objectApiName, answer.successIds);
        created += answer.successIds.length;
        return answer;
      };
      /** Say a run's creations could not all be kept, and let the run end as it did. */
      const keptFailed = (err: unknown): void =>
        this.deps.log(
          `[WARN] seed:execute ${operationId}: what the run created could not all be kept, ` +
            `so deleting it may leave some of it in the org: ${extractErrorMessage(err)}`,
        );

      // Lazy-import seed dependencies
      const { SeedValidator } = await import('../../modules/seed/SeedValidator.js');
      const { DataPlanBuilder } = await import('../../modules/seed/DataPlanBuilder.js');
      const { FieldMapper } = await import('../../modules/seed/FieldMapper.js');
      const { ReferenceLinker } = await import('../../modules/seed/ReferenceLinker.js');
      const { AIDataGenerator } = await import('../../modules/seed/AIDataGenerator.js');
      const { FakerFallback } = await import('../../modules/seed/FakerFallback.js');
      const { readExistingParentIds, readPresentParentIds } =
        await import('../../modules/seed/existingParents.js');
      const { seedObjectAccess } = await import('../../modules/seed/seedObjectAccess.js');
      const { describedFieldsOf, requiredForAccountKinds } =
        await import('../../modules/seed/describedFields.js');
      const { seedTargetOf } = await import('../../modules/seed/seedPlatformRoles.js');
      const seedKnowledge = scenario
        ? (await import('../../modules/seed/seedKnowledge.js')).seedKnowledge
        : undefined;

      const aiGenerator = new AIDataGenerator(this.buildSeedCallAI());
      const fakerFallback = new FakerFallback(payload.locale);
      const fieldMapper = new FieldMapper({ aiGenerator, fakerFallback });
      const referenceLinker = new ReferenceLinker();
      const validator = new SeedValidator();
      const planBuilder = new DataPlanBuilder();

      const { SeedGrappeAdapter } = await import('../../modules/seed/SeedGrappeAdapter.js');

      const grappeConfig = readGrappeConfig(this.deps.services);

      // One describe of the org per object, kept for the run. A template names
      // fields an org may not have: without this, one missing field refuses
      // every record of the object. See `describeCreateableFields`. The same
      // describe gives the values of its picklists, which a template's random
      // picks are kept to (`describePicklistValues`).
      const describedFields = describedFieldsOf((objectApiName) => conn.describe(objectApiName));

      const seedDeps = {
        validator,
        describeCreateableFields: describedFields.createable,
        describeVisibleFields: describedFields.visible,
        describeComputedFields: describedFields.computed,
        describePicklistValues: describedFields.picklistValues,
        describeFieldLengths: describedFields.lengths,
        describeFieldTypes: describedFields.types,
        // The page words these in its own language; a pipeline's run says
        // what its result notes, in the log and on the command line.
        drawsFigures: pipeline === undefined,
        // The addresses the org holds to state and country picklists, from the
        // same describe: a drawn address is written by the codes they list.
        describeAddressPicklists: describedFields.addressPicklists,
        // What the org requires and the template names no rule for, less what
        // the kind of account written does not take, as the gate cut the
        // slices by.
        describeRequiredFields: requiredForAccountKinds(describedFields, payload.personObjects),
        // An object the org has not, or the user may not create, is skipped
        // with the reason, before its records are generated.
        objectAccess: seedObjectAccess(conn),
        // A relation may draw its parents from records already in this org.
        readExistingParentIds: (objectApiName: string, where: string | undefined, limit: number) =>
          readExistingParentIds(conn, objectApiName, where, limit),
        // And from records it names by id, checked before the first write.
        readPresentParentIds: (objectApiName: string, ids: readonly string[]) =>
          readPresentParentIds(conn, objectApiName, ids),
        describeKeyPrefix: describedFields.keyPrefix,
        // The contact role the platform writes with each of the run's
        // opportunities, read: the role the seed generated for that contact
        // is linked to it and given its fields, not written beside it.
        ...seedTargetOf(conn, kept?.callsOut),
        planBuilder,
        fieldMapper,
        referenceLinker,
        insert: insertFn,
        generateId: () => crypto.randomUUID(),
        now: () => new Date().toISOString(),
        services: this.deps.services,
        // Grappe stays sequential unless `sandforge.grappe.enabled` is on AND
        // the template crosses the threshold — but adapter, config and callback
        // must all be present, or the run's Grappe panel stays empty.
        grappeAdapter: new SeedGrappeAdapter(() => crypto.randomUUID(), grappeConfig?.grappeSize),
        grappeConfig,
        onGrappeEvent: (event: GrappeEventEnvelope) => postGrappeEvent(this.deps, event),
        onProgress: (event: SeedProgressEvent) => {
          runProgress.base = event.processedRecords;
          runProgress.total = event.totalRecords;
          reportInsertProgress(0, event.totalRecords, `Insert ${event.objectApiName}`);
        },
        // The controller the registry aborts: the Seed page's Cancel and Live
        // Operations' both reach the run through it.
        signal: abortController.signal,
        // A scenario's tests know its cases by key: the id each became is
        // kept beside the run for its test file. Once every object is
        // written, its articles are published and each closed case linked to
        // the article of its topic: an agent's data library indexes
        // published articles alone, and reads a customer's history through
        // the links. Each of those calls is kept with the run, so that its
        // removal reads what they dated as the run's own. An org without
        // Knowledge has no article written, and the step says so without a
        // call.
        ...(scenario && seedKnowledge
          ? {
              onRowIds: (objectApiName: string, ids: Readonly<Record<string, string>>) => {
                if (objectApiName === 'Case') Object.assign(caseIds, ids);
              },
              knowledge: seedKnowledge({
                org: conn as unknown as KnowledgeOrg,
                plan: { publish: true, links: scenario.compiled.closedCaseArticles },
                ...(kept ? { journal: kept } : {}),
                signal: abortController.signal,
              }),
            }
          : {}),
      };
      if (!this.deps.services) {
        throw new Error(
          'SeedOpsHandler: composition-root services not injected. Wire ExtensionHandlersDeps.services in extension.ts.',
        );
      }
      const orchestrator = this.deps.services.seedOrchestrator(seedDeps);

      const template = payload.template as unknown as import('@sandforge/shared').SeedTemplate;
      sendOperationProgress(
        this.deps,
        operationId,
        0,
        0,
        1,
        'Validating template and building plan',
      );
      let result: Awaited<ReturnType<typeof orchestrator.execute>>;
      // Running until its end is kept: a removal of it is refused until then.
      this.runningRuns.add(runId);
      /** What the seed muted of the target's automation, once it ended. */
      const mute = payload.mute;
      let mutedAutomation: MutedAutomation | undefined = mute?.muted;
      try {
        // The checkpoint asked first, taken once the question was answered,
        // under the seed's Stop, and before the lease: refused, it refuses
        // the seed with nothing assigned. Only the seed's own file, by its
        // id, is left out of what refuses it.
        if (checkpoint) {
          taken = await takeSeedCheckpoint(
            this.beforeRunCheckpoints,
            checkpoint,
            runId,
            abortController.signal,
            this.checkpointProgress(operationId),
          );
          // Named in the run's file, with its first line: what the list of
          // earlier seeds offers a rewind from, once the page is reloaded.
          kept?.checkpoint?.(taken);
        }
        // The lease is taken before the first write and given back as the
        // seed ends, written, failed, stopped or thrown alike.
        const held = mute?.prepared ? await mute.prepared.acquire(runId) : undefined;
        if (held) mutedAutomation = held.outcome;
        // A set the lease does not hold leaves running what it was to keep
        // quiet: a sender of it no question named refuses the seed, the lease
        // given back and nothing written.
        const relit =
          held && payload.emails
            ? payload.emails.read.afterLease(held.outcome, payload.emails.accepted)
            : undefined;
        if (held && relit) {
          mutedAutomation = await held.release();
          throw new SeedCheckpointStopped(relit.code, relit.message);
        }
        result = await orchestrator.execute(template, payload.orgId, runId).finally(async () => {
          if (held) mutedAutomation = await held.release();
        });
        if (mutedAutomation) result = { ...result, mutedAutomation };
        // Kept once the seed sent a record, deleted when it sent none.
        const settled = await settleSeedCheckpoint(
          this.beforeRunCheckpoints,
          taken,
          wrote,
          this.deps.log,
          `seed:execute ${operationId}`,
        );
        // Settled once: what fails after is no reason to settle it again.
        taken = undefined;
        if (settled) result = { ...result, checkpoint: settled };
      } catch (err: unknown) {
        // What it inserted before it threw stays removable, the run ended failed.
        await kept
          ?.end({ status: 'failure', finishedAt: new Date().toISOString(), objectResults: [] })
          .then(() => {
            if (created > 0) removable = runId;
          })
          .catch(keptFailed);
        this.runningRuns.delete(runId);
        throw err;
      }
      // Stopped with no cancel, the run's own file refused the line of a call:
      // recorded as it ended, under the code that names why, as a CSV import
      // is.
      const stoppedByFile = result.cancelled === true && !abortController.signal.aborted;
      const stoppedWhy = stoppedByFile
        ? (result.stoppedByFile ??
          runFileStoppedWords((await kept?.unwritten?.()) ?? 'no reason given'))
        : undefined;
      if (stoppedByFile) {
        const status = endedByItsFile(result.totalRecordsCreated > 0, kept?.callBroke?.());
        result = { ...result, status };
      }
      // Kept whole before the lists are cut for the page, a stopped run's too:
      // what it wrote before the cancel can be taken back from its results,
      // or after a reload from the list of earlier seeds. A store that cannot
      // keep it is said, and the run ends as it did.
      await kept
        ?.end({
          finishedAt: new Date().toISOString(),
          status: result.status,
          ...(result.cancelled ? { cancelled: true } : {}),
          objectResults: result.objectResults,
        })
        .catch(keptFailed);
      // A scenario's companion file, beside the run's, once the run's is kept:
      // the open cases' ids, by key, which its test file is written from.
      if (scenario) {
        result = { ...result, scenario: await this.keepScenario(result, scenario, caseIds) };
      }
      this.runningRuns.delete(runId);
      if (!result.cancelled) {
        sendOperationProgress(this.deps, operationId, 100, 1, 1, 'Seed complete');
      }
      // What the orchestrator reports it wrote. A cast to an `insertedIds`
      // array no result ever carried reported every finished run as 0 records.
      const totalRecords = result.totalRecordsCreated;
      /** The records it went through, written or refused, for Live Operations. */
      const wentThrough = {
        records: result.objectResults.reduce((n, o) => n + o.recordsCreated + o.recordsFailed, 0),
        ...(runProgress.total > 0 ? { of: runProgress.total } : {}),
      };
      this.deps.infraServices?.performanceTracker?.update(operationId, totalRecords, 1);
      this.deps.infraServices?.performanceTracker?.complete(operationId);
      /** How a seed stopped before its end was listed; undefined for one that reached it. */
      let stoppedAs: ReturnType<typeof endStoppedRun> | undefined;
      if (result.cancelled) {
        // Never with the status its objects came to: the recent operations and
        // Home listed a run the user had stopped as failed or succeeded, and
        // Live Operations kept it running.
        stoppedAs = endStoppedRun(
          this.deps,
          { registry: this.registry, liveTracker: this.liveTracker },
          operationId,
          {
            why: stoppedWhy,
            wrote: result.status !== 'failure',
            counts: { totalRecords },
            wentThrough,
          },
        );
      } else {
        // The run's own status, the way the other write paths report theirs.
        // A template the validator refused, or one whose every record the org
        // turned down, ends here with a failure status, and was announced as
        // completed: Live Operations listed it done, "seed completed" popped
        // up and Home showed a success.
        sendOperationCompleted(this.deps, operationId, { status: result.status, totalRecords });
        if (result.status === 'failure') {
          this.liveTracker?.fail(operationId, seedFailureReason(result), wentThrough);
        } else if (result.status === 'partial') {
          this.liveTracker?.partial(operationId, undefined, wentThrough);
        } else {
          this.liveTracker?.complete(operationId, wentThrough);
        }
      }
      // Stopped by the user: cancelled once it wrote a record or had one
      // refused, stopped under the code of a run cancelled before it wrote
      // otherwise, as a Sync run is recorded. A stopped seed's status is
      // partial whether or not it wrote, and the trail read it as a seed the
      // org had refused records of.
      const touched = result.objectResults.some(
        (object) => object.recordsCreated + object.recordsFailed > 0,
      );
      const outcome: AuditOutcome =
        result.cancelled !== true
          ? result.status
          : !touched
            ? 'stopped'
            : stoppedByFile
              ? result.status
              : 'cancelled';
      recordWriteRun(this.deps, {
        action: 'seed_execute',
        module: 'seed',
        operationId,
        orgId: payload.orgId,
        outcome,
        ...(stoppedByFile
          ? { code: RUN_FILE_UNWRITTEN }
          : outcome === 'stopped'
            ? { code: RUN_CANCELLED }
            : {}),
        guard: guardDecision,
        objects: result.objectResults.map((object) => ({
          ...emptyCounts(object.objectApiName),
          created: object.recordsCreated,
          failed: object.recordsFailed,
        })),
        source,
        ...(result.mutedAutomation ? { muted: auditMutedOf(result.mutedAutomation) } : {}),
        ...(result.checkpoint?.state === 'taken'
          ? { checkpointId: result.checkpoint.checkpointId }
          : {}),
        ...(payload.fit ? { fit: payload.fit } : {}),
        ...emailsAuditDetails(payload.emails),
      });

      const response = buildResponse(
        this.deps,
        msg,
        'seed:execute:response',
        capResultForBridge(result),
      );
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
      pipeline?.ended({ result });
      // A failure status, not a bare resolve, so the registry marks the run
      // failed — see the method docstring for the contract. A cancelled run
      // is aborted there already.
      if (stoppedAs === 'failure' || (result.status === 'failure' && !result.cancelled)) {
        return { status: 'failure' };
      }
    } catch (err: unknown) {
      this.deps.infraServices?.performanceTracker?.complete(operationId);
      // The checkpoint it took first, kept once it sent a record, deleted
      // when it sent none: its lease refused after the take among them.
      const settled = await settleSeedCheckpoint(
        this.beforeRunCheckpoints,
        taken,
        wrote,
        this.deps.log,
        `seed:execute ${operationId}`,
      );
      const said =
        settled?.state === 'deleted'
          ? `${extractErrorMessage(err)} ${BEFORE_RUN_DELETED_WORDS}`
          : undefined;
      const failed = said !== undefined ? new Error(said) : err;
      // Stopped for its checkpoint, or by what the lease did not hold, before
      // its first write: nothing was written and nothing stays assigned,
      // recorded as stopped under its code, the take's own beside it, which
      // the page words. Its Stop during the take ends it as a stopped seed
      // ends.
      if (err instanceof SeedCheckpointStopped) {
        if (err.code === RUN_CANCELLED) {
          this.registry?.abort(operationId);
          sendOperationCompleted(this.deps, operationId, { aborted: true, totalRecords: 0 });
          this.liveTracker?.cancel(operationId, { records: 0 });
        } else {
          const message = extractErrorMessage(failed);
          this.liveTracker?.fail(operationId, message);
          sendOperationFailed(this.deps, operationId, message, false, {
            context: failure,
            authored: true,
          });
        }
        const takeRefusal = err.refusal?.code;
        recordWriteRun(this.deps, {
          action: 'seed_execute',
          module: 'seed',
          operationId,
          orgId: payload.orgId,
          outcome: 'stopped',
          guard: guardDecision,
          code: err.code,
          ...(takeRefusal !== undefined || payload.emails?.read.gate.audit !== undefined
            ? {
                details: {
                  ...emailsAuditDetails(payload.emails).details,
                  ...(takeRefusal !== undefined ? { checkpointRefusal: takeRefusal } : {}),
                },
              }
            : {}),
        });
        sendHandlerError(this.deps, 'seed:execute', 'seed:error', msg, failed, {
          code: err.code,
          retryable: false,
          ...(takeRefusal !== undefined
            ? { extraPayload: { checkpointRefusal: takeRefusal } }
            : {}),
        });
        pipeline?.ended({ error: err });
        // Aborted in the registry already, as a stopped seed is.
        return err.code === RUN_CANCELLED ? undefined : { status: 'failure' };
      }
      this.liveTracker?.fail(operationId, extractErrorMessage(failed));
      // A lease refused stopped the seed before its first record, what it had
      // assigned taken back: stopped under its code, as a Forge run's is. It
      // ended a failure under none.
      const muteRefused = isMuteRefusedError(err) ? err : undefined;
      // What the run inserted before it threw is not counted here: it is
      // kept, for its removal, with the run's creations.
      recordWriteRun(this.deps, {
        action: 'seed_execute',
        module: 'seed',
        operationId,
        orgId: payload.orgId,
        outcome: muteRefused ? 'stopped' : 'failure',
        guard: guardDecision,
        source,
        ...(muteRefused ? { code: muteRefused.code } : {}),
        ...(settled?.state === 'taken' ? { checkpointId: settled.checkpointId } : {}),
        ...(payload.fit ? { fit: payload.fit } : {}),
        ...emailsAuditDetails(payload.emails),
      });
      // Dual channel, single display (see handleExecute): seed:error settles
      // the in-flight webview mutation, operation:failed carries the
      // lifecycle. Both carry the offline retryHint on transport failures.
      const offlineHint = buildOfflineReplayHint(err, operationId, this.deps.log);
      // The page says what became of the checkpoint itself, in its language.
      sendHandlerError(this.deps, 'seed:execute', 'seed:error', msg, err, {
        ...(muteRefused ? { code: muteRefused.code } : {}),
        retryable: true,
        extraPayload: {
          ...offlineHint,
          ...(settled ? { checkpoint: settled } : {}),
          // What it had written by then, and its deletion, under the error.
          ...(removable !== undefined ? { runId: removable } : {}),
        },
      });
      sendOperationFailed(this.deps, operationId, extractErrorMessage(failed), true, {
        extraPayload: offlineHint,
        context: failure,
      });
      pipeline?.ended({ error: failed });
      // Failure-status result (not a rejection, not a bare resolve) so the
      // BackgroundOperationRegistry marks the operation 'failed' — see the
      // method docstring for the contract.
      return { status: 'failure' };
    }
  }
}

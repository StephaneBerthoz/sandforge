import type {
  CheckpointInvalidReason,
  CompareResult,
  GuardTier,
  MaskingVerification,
  MutedAutomation,
  PipelineApprovalRecord,
  PipelineMaskingTemplateInfo,
  PipelineRewindStepInfo,
  PipelineRunOrigin,
  PipelineSeedTemplateInfo,
  PipelineStep,
  PipelineStepResult,
  PipelineSyncConfigInfo,
  RewindResult,
  RunAnonymizationMode,
  SeedTemplate,
  SyncConfig,
  SyncDeltaOutcome,
  SyncFullReadReason,
  SyncExecutionResult,
  SyncObjectResult,
  TriggerType,
} from '@sandforge/shared';
import {
  APPROVAL_DEFAULT_TIMEOUT_MINUTES,
  APPROVAL_MAX_MESSAGE_LENGTH,
  APPROVAL_MAX_TIMEOUT_MINUTES,
  COMPARE_DIFFERENCE_COUNT,
  PRECHECK_VARIABLES,
  PREBUILT_SEED_TEMPLATES,
  approvalDefect,
  approvalTimeoutMinutes,
  groupRecordErrors,
  pipelineAnonymizeStepConfigSchema,
  pipelineCheckpointStepConfigSchema,
  pipelineRewindStepConfigSchema,
  pipelineSeedStepConfigSchema,
  pipelineWriteVerdict,
  filterInWords,
  syncDeletesOf,
} from '@sandforge/shared';
import * as z from 'zod';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { readAsSentence } from '../../core/metadata/readAs.js';
import type { GivenAnswer } from '../../core/precheck/ProductionGuard.js';
import { grantRefusalWords, type GrantRefusal } from '../../modules/automation/RewindGrants.js';
import { mutedOfError, muteLines } from '../../modules/forge/AutomationMuteLease.js';
import type { PipelineSyncSimulation } from '../../modules/sync/SyncRunGate.js';
import { earlierCopiesWords } from '../../modules/sync/earlierRunCopies.js';
import { runReadCutSaid } from '../../modules/sync/syncReadCap.js';
import { fieldsSinceSaid } from '../../modules/sync/fieldsSince.js';
import { textsOwedSaid } from '../../modules/sync/textsOwed.js';
import { inPartWords, leftByTheStep, recordsInPart } from '../../modules/dataops/maskedInPart.js';
import { changedMeanwhile, saysChangedMeanwhile } from '../../modules/dataops/changedMeanwhile.js';
import { namesElsewhereSaid } from '../../modules/dataops/namesElsewhere.js';
import { namesNotReadSaid } from '../../modules/dataops/namesInTexts.js';
import {
  RetryableStepFailure,
  StepCancelledError,
  type StepCheck,
  type StepCheckContext,
  type StepContext,
  type StepExecutor,
  type StepHandler,
} from '../../modules/automation/StepExecutor.js';
import type { HealthSignal } from '../../modules/monitor/HealthCheck.js';
import type { HealthSignalName } from '../../modules/monitor/MonitorOpsFactory.js';
import { notesWords } from '../../modules/dataops/backupNotes.js';
import { historyRunSentence } from '../../modules/dataops/historyPurge.js';
import { attestationOf } from '../../modules/dataops/maskingAttestation.js';
import { syncFilesProblem, syncModeWords } from './pipelineSyncMode.js';
import { historyStillHeld, pipelineMaskingAsked, verificationWords } from './anonymizePipeline.js';
import type {
  MaskingResult,
  PipelineMaskingOutcome,
  PipelineMaskingPreview,
  PipelineMaskingRequest,
} from './anonymizePipeline.js';
import {
  CheckpointStepRefused,
  type CheckpointPipelineRewindOutcome,
  type CheckpointPipelineRewindPreview,
  type CheckpointPipelineRewindRequest,
  type CheckpointPipelineTakeEstimate,
  type CheckpointPipelineTakeOutcome,
  type CheckpointPipelineTakeRequest,
  type VerifiedRewindGrant,
} from './CheckpointHandler.js';
import type { BackupTaken } from './DataOpsHandler.js';
import { aiRuleFields, pipelineSeedAsked } from './seedPipeline.js';
import type {
  PipelineSeedOutcome,
  PipelineSeedPreview,
  PipelineSeedRequest,
} from './seedPipeline.js';
import {
  compareExecutePayloadSchema,
  dataOpsBackupPayloadSchema,
  orgIdSchema,
  seedTemplatePayloadSchema,
  sfApiNameSchema,
  syncExecutePayloadSchema,
} from '../validatePayload.js';

/**
 * The pipeline steps that run through a module's own flow: Backup takes a
 * DataOps snapshot, Compare runs the Compare page's diff, Pre-check reads the
 * Monitor's health signals, Notification shows a VS Code notification,
 * Approval waits for a person's answer in VS Code, Sync runs a saved Sync
 * configuration, Seed seeds with a template of the Seed page, Anonymize masks
 * with a template of the DataOps page, Checkpoint takes a checkpoint and
 * Rewind puts an org back to one.
 *
 * Four of them write to an org, each only as its own module writes, and a
 * pipeline may run where nobody watches:
 * - Sync runs the configuration saved on the Sync page, through the run its
 *   schedule makes, which consults Production Guard. A Sync step whose target
 *   the guard asks about — a production org, a sandbox marked Staging — is
 *   refused before the run unless an Approval step comes before it; the
 *   person's answer to that step is the answer the guard takes;
 * - Seed and Anonymize never write to a production org, whatever an Approval
 *   step answered, and write to a sandbox marked Staging only behind an
 *   approved one (`pipelineWriteVerdict`); every question their page would
 *   put is answered by that Approval, and refused without it, but for what
 *   the org runs as Anonymize masks, which its own settings accept, as a
 *   Rewind step's do. Neither is ever tried again: a second try writes a
 *   second set of records, or masks again what the first masked;
 * - Rewind runs only once a person has confirmed it, by typing the org's
 *   alias below its preview, for its configuration as saved; the
 *   confirmation is this machine's (`RewindGrants`), and the step's bounds
 *   stand in for the person who would read the preview.
 * Restore and Delete are not here: each runs from its own page.
 *
 * A step's configuration is read before the run with the schema its module's
 * own request is read with, so a step is refused for the same reasons the
 * panel would refuse the request, and said so before anything starts.
 */

/** The checks a Pre-check step can run, and the Monitor signal each one reads. */
const PRECHECK_SIGNALS: Readonly<Record<PrecheckName, HealthSignalName>> = {
  apiLimits: 'apiLimits',
  storage: 'storage',
  recentErrors: 'recentErrors',
  failedJobs: 'activeJobs',
};

/** A check a Pre-check step can run. */
type PrecheckName = 'apiLimits' | 'storage' | 'recentErrors' | 'failedJobs';

/** Every check a Pre-check step can run, in the order a result lists them. */
const PRECHECK_NAMES = Object.keys(PRECHECK_SIGNALS) as PrecheckName[];

/**
 * What each check hands on to the steps after it: the name a Condition tests,
 * and the reading it takes. `apiUsagePercent` is what the Marketplace's API
 * Limit Monitoring template tests.
 */
const HANDED_ON: Readonly<
  Record<PrecheckName, { variable: string; read: (signal: HealthSignal) => number | undefined }>
> = {
  apiLimits: { variable: PRECHECK_VARIABLES.apiLimits, read: (signal) => signal.percent },
  storage: { variable: PRECHECK_VARIABLES.storage, read: (signal) => signal.percent },
  recentErrors: { variable: PRECHECK_VARIABLES.recentErrors, read: (signal) => signal.count },
  failedJobs: { variable: PRECHECK_VARIABLES.failedJobs, read: (signal) => signal.count },
};

/** The longest message a Notification step shows. */
const MAX_NOTIFICATION_LENGTH = 500;

const precheckConfigSchema = z.object({
  orgId: orgIdSchema,
  checks: z
    .array(z.enum(['apiLimits', 'storage', 'recentErrors', 'failedJobs']))
    .min(1)
    .refine((checks) => new Set(checks).size === checks.length),
});

const notificationConfigSchema = z.object({
  message: z.string().trim().min(1).max(MAX_NOTIFICATION_LENGTH),
});

/** What an Approval step asks: the step, its pipeline, and how long it waits. */
export interface ApprovalAsk {
  stepId: string;
  stepName: string;
  pipelineName?: string;
  /** What the step says with its question; absent, it asks with the names alone. */
  message?: string;
  /** How long it waits for an answer, in milliseconds. */
  timeoutMs: number;
}

/**
 * What Production Guard does with a Sync run of a configuration, worked out
 * from its check alone, before anyone is asked anything: lets it through,
 * asks a person first, or refuses it whatever anyone answers.
 */
export type SyncGuardVerdict =
  | { decision: 'allowed' }
  | { decision: 'asks' }
  | { decision: 'refused'; reason: string };

/**
 * What the steps run on: the flows the modules' own panels run, on the same
 * handler instances, so a pipeline's snapshot and one taken from the DataOps
 * page wait on the same per-org lock.
 */
export interface PipelineStepRunners {
  /** The name the user knows a registered org by; undefined when no org is registered under the id. */
  orgName(orgId: string): string | undefined;
  /** A new id for each snapshot a Backup step takes: a retry is a new snapshot. */
  newId(): string;
  /**
   * DataOps's snapshot flow (`DataOpsHandler.backupForPipeline`). Rejects with
   * a `StepCancelledError` when a cancel from Live Operations stopped the
   * snapshot, which ends the step without a retry.
   */
  backup(
    request: { operationId: string; orgId: string; objects: string[] },
    signal?: AbortSignal,
  ): Promise<BackupTaken>;
  /**
   * The Compare page's diff (`CompareHandler.compareOrgs`). `signal` stops it
   * reading the orgs: it makes no request once aborted.
   */
  compare(
    request: {
      sourceOrgId: string;
      targetOrgId: string;
      types: string[];
    },
    signal?: AbortSignal,
  ): Promise<CompareResult>;
  /** The Monitor's health signals (`MonitorOpsHandler.readOrgHealth`). */
  readOrgHealth(orgId: string, signals: readonly HealthSignalName[]): Promise<HealthSignal[]>;
  /** Shows a notification in the VS Code window; absent where there is no window. */
  notify?: (message: string) => void;
  /**
   * Puts an Approval step's question to the person — a VS Code notification
   * with Approve and Reject, and the same choice beside the step on the
   * Automation page for a run it started — and resolves with the first
   * answer, or with the end of the wait or of the run. Never rejects. Absent
   * where there is no window to ask in.
   */
  askApproval?: (ask: ApprovalAsk, signal?: AbortSignal) => Promise<PipelineApprovalRecord>;
  /** A saved Sync configuration as it is stored, by id; undefined when none is saved under it. */
  savedSyncConfig?: (configId: string) => unknown;
  /** Every saved Sync configuration as it is stored, as the Sync page lists them. */
  listSyncConfigs?: () => unknown[];
  /** What Production Guard does with a run of `config`, without asking anyone (see {@link SyncGuardVerdict}). */
  syncGuard?: (config: SyncConfig) => SyncGuardVerdict;
  /**
   * The mode `sandforge.anonymization.mode` gives the run of a Sync step, as
   * it gives the Sync page's (`SyncOpsHandler.anonymizationMode`). Absent
   * where no editor setting is read: `standard`.
   */
  syncMode?: () => RunAnonymizationMode;
  /**
   * Sync's own run of a saved configuration: the run its schedule makes
   * (`SyncOpsHandler.executeScheduled`), which consults Production Guard, with
   * `answer` standing for the guard's question. `signal` cancels the run, as
   * Cancel in Live Operations does. Resolves with Sync's own result; rejects
   * when the guard stops the run or the configuration does not validate.
   */
  runSync?: (
    config: SyncConfig,
    answer: GivenAnswer,
    signal?: AbortSignal,
  ) => Promise<SyncExecutionResult>;
  /**
   * The guard's tier of a registered org (`guardTierOf`), which the steps that
   * write read their verdict from; undefined for an org not registered.
   */
  orgTier?: (orgId: string) => GuardTier | undefined;
  /**
   * The Organization Ids a registered org is known by: the one it was
   * registered with, and the one it answered as last. A Rewind step's
   * checkpoint is of the org only when it was taken of one of them.
   */
  organizationIdsOf?: (orgId: string) => string[];
  /** The pipeline the steps are checked and run for, by id: a Rewind step's confirmation is kept under it. */
  pipelineId?: string;
  /** How the run the steps are of was started: recorded with a rewind in the audit trail. */
  trigger?: TriggerType;
  /** A template the Seed page saved, as stored, by id; undefined when none is saved under it. */
  savedSeedTemplate?: (templateId: string) => SeedTemplate | undefined;
  /** Every template the Seed page saved, as stored. */
  listSeedTemplates?: () => unknown[];
  /**
   * Seed's own run of a template for a pipeline (`SeedOpsHandler.seedForPipeline`):
   * its gates, its History entry, Live Operations and the audit trail.
   * Rejects with a `code` when it is refused before it writes.
   */
  seed?: (request: PipelineSeedRequest, signal?: AbortSignal) => Promise<PipelineSeedOutcome>;
  /** Every masking template, those DataOps ships first, with the fields their rules name. */
  maskingTemplates?: () => ReadonlyArray<MaskingTemplate>;
  /**
   * DataOps's own masking run for a pipeline (`DataOpsHandler.anonymizeForPipeline`):
   * coverage first, Production Guard, the snapshot always, then the masking.
   * Rejects with a `code` when it is refused before it writes or fails.
   */
  anonymize?: (
    request: PipelineMaskingRequest,
    signal?: AbortSignal,
  ) => Promise<PipelineMaskingOutcome>;
  /**
   * DataOps's own verification of a masking (`DataOpsVerifyHandler.verify`):
   * the records it masked read again by Id against the snapshot it took, in
   * the audit trail as the page's. Rejects with a `code` when it is refused.
   */
  verifyMasking?: (
    request: { orgId: string; backupId: string },
    signal?: AbortSignal,
  ) => Promise<MaskingVerification>;
  /**
   * The take of a checkpoint for a pipeline (`CheckpointHandler.takeForPipeline`).
   * Rejects with a {@link CheckpointStepRefused} when the take is refused.
   */
  takeCheckpoint?: (
    request: CheckpointPipelineTakeRequest,
    signal?: AbortSignal,
  ) => Promise<CheckpointPipelineTakeOutcome>;
  /**
   * The confirmation kept on this machine for a Rewind step of the pipeline
   * `pipelineId`, given for the configuration it runs with; otherwise why not
   * (`RewindGrants.verify`).
   */
  rewindGrant?: (
    pipelineId: string,
    step: Pick<PipelineStep, 'id' | 'config'>,
  ) => { grant: VerifiedRewindGrant } | { refusal: GrantRefusal };
  /**
   * A checkpoint a Rewind step names, as read from this machine before the
   * check; undefined when it was not read, and the run reads it then.
   */
  checkpointKept?: (checkpointId: string) => RewindCheckpoint | undefined;
  /**
   * A checkpoint as read from this machine, without contacting its org: what
   * {@link checkpointKept} answers from, read before each check and run of a
   * pipeline that holds a Rewind step, and as a confirmation is given.
   */
  readCheckpoint?: (checkpointId: string) => Promise<RewindCheckpoint>;
  /**
   * The rewind of an org for a pipeline (`CheckpointHandler.rewindForPipeline`):
   * a preview of its own, the bounds, then the rewind. Rejects with a
   * {@link CheckpointStepRefused} when it is refused.
   */
  rewind?: (
    request: CheckpointPipelineRewindRequest,
    signal?: AbortSignal,
  ) => Promise<CheckpointPipelineRewindOutcome>;
  /**
   * Where the steps run: in the VS Code window (absent), or from the command
   * line, which has no window: a Notification step prints its message there,
   * and an Approval step asks at the terminal, or takes the answer given
   * ahead with `--approve`.
   */
  ranFrom?: PipelineRunOrigin;
  /**
   * What the steps that write do in a dry run, each through its module's own
   * reading of the org and nothing written (`pipelineDryRun.ts`). Sync's
   * simulation of a saved configuration (`SyncOpsHandler.simulateForPipeline`):
   * both orgs read and compared as its run reads them, its watermarks among
   * them, no guard asked, and what its run would be stopped for at its gate,
   * the Approval before it answering `answer`. Rejects as the run would be
   * refused before it reads.
   */
  simulateSync?: (
    config: SyncConfig,
    signal?: AbortSignal,
    answer?: GivenAnswer,
  ) => Promise<PipelineSyncSimulation>;
  /**
   * What a pipeline's seed would meet before its first write — the data
   * storage and the daily API requests the org has left, the emails its
   * records make it send, every refusal on the way — and nothing written, no
   * guard asked (`SeedOpsHandler.previewForPipeline`). Rejects with a `code`
   * as the run would be refused.
   */
  previewSeed?: (
    request: PipelineSeedRequest,
    signal?: AbortSignal,
  ) => Promise<PipelineSeedPreview>;
  /**
   * What a masking for a pipeline would mask, and the refusal it would meet
   * before Production Guard is asked (`DataOpsHandler.previewMaskingForPipeline`).
   */
  previewMasking?: (
    request: PipelineMaskingRequest,
    signal?: AbortSignal,
  ) => Promise<PipelineMaskingPreview>;
  /**
   * The scope of a take for a pipeline, its estimate and the refusal it would
   * meet (`CheckpointHandler.estimateTakeForPipeline`).
   */
  estimateTake?: (
    request: CheckpointPipelineTakeRequest,
    signal?: AbortSignal,
  ) => Promise<CheckpointPipelineTakeEstimate>;
  /**
   * A rewind's own preview and its bounds, as the step reads them before it
   * writes (`CheckpointHandler.previewRewindForPipeline`).
   */
  previewRewind?: (
    request: CheckpointPipelineRewindRequest,
    signal?: AbortSignal,
  ) => Promise<CheckpointPipelineRewindPreview>;
}

/** A masking template as a pipeline's Anonymize step reads it: what its rules name, and where it comes from. */
export interface MaskingTemplate {
  id: string;
  name: string;
  builtIn: boolean;
  rules: ReadonlyArray<{ fieldPattern: string }>;
}

/**
 * A checkpoint a Rewind step names, as read from this machine without
 * contacting the org: not kept here, or kept, of an Organization Id, and
 * whether it can be rewound to and why not (`CheckpointListEntry`).
 */
export type RewindCheckpoint =
  | { kept: false }
  | {
      kept: true;
      /** The Organization Id it was taken of; absent for one whose file does not read. */
      organizationId?: string;
      name?: string;
      valid: boolean;
      why?: CheckpointInvalidReason;
    };

/** `count` and `noun`, the noun in the plural unless the count is one. */
function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** The result of a step that did its work. */
function completed(
  step: PipelineStep,
  startTime: string,
  output: Record<string, unknown>,
  summary: string,
): PipelineStepResult {
  const endTime = new Date().toISOString();
  return {
    stepId: step.id,
    stepName: step.name,
    stepType: step.type,
    status: 'completed',
    output,
    summary,
    startTime,
    endTime,
    duration: new Date(endTime).getTime() - new Date(startTime).getTime(),
  };
}

/** The result of a step that ran and found what keeps the run from going on. */
function failed(
  step: PipelineStep,
  startTime: string,
  output: Record<string, unknown>,
  error: string,
): PipelineStepResult {
  const endTime = new Date().toISOString();
  return {
    stepId: step.id,
    stepName: step.name,
    stepType: step.type,
    status: 'failed',
    output,
    error,
    startTime,
    endTime,
    duration: new Date(endTime).getTime() - new Date(startTime).getTime(),
  };
}

/**
 * What is wrong with the org a step names, or undefined when it names one
 * that is registered.
 * @param who - How the reason names the step ("Backup step "Nightly"")
 * @param orgId - The org id the step's configuration holds
 * @param role - What the org is to the step ("the org it backs up")
 */
function orgProblem(
  runners: PipelineStepRunners,
  who: string,
  orgId: unknown,
  role: string,
): string | undefined {
  if (typeof orgId !== 'string' || orgId.trim() === '') {
    return `${who} names no org: choose ${role}.`;
  }
  if (runners.orgName(orgId) === undefined) {
    return `${who} names an org SandForge does not know (${orgId}): connect it, or choose ${role} again.`;
  }
  return undefined;
}

/** The entries of a list a step's configuration holds; undefined when it holds none. */
function listed(value: unknown): unknown[] | undefined {
  return Array.isArray(value) && value.length > 0 ? value : undefined;
}

function checkBackup(runners: PipelineStepRunners): StepCheck {
  return (step) => {
    const who = `Backup step "${step.name}"`;
    const config = step.config ?? {};
    const problem = orgProblem(runners, who, config['orgId'], 'the org it backs up');
    if (problem) return problem;
    const objects = listed(config['objects']);
    if (!objects) {
      return `${who} names no object: list the API names of the objects it backs up.`;
    }
    const notNames = objects.filter((name) => !sfApiNameSchema.safeParse(name).success);
    if (notNames.length > 0) {
      return `${who} names what is not an object API name: ${notNames.map(String).join(', ')}.`;
    }
    // The DataOps request's own schema, so the step is refused for whatever
    // the Backup button's request would be refused for.
    if (!dataOpsBackupPayloadSchema.safeParse({ orgId: config['orgId'], objects }).success) {
      return `${who} backs up more objects than one backup takes: at most 100.`;
    }
    return undefined;
  };
}

function checkCompare(runners: PipelineStepRunners): StepCheck {
  return (step) => {
    const who = `Compare step "${step.name}"`;
    const config = step.config ?? {};
    const problem =
      orgProblem(runners, who, config['sourceOrgId'], 'the org it compares from') ??
      orgProblem(runners, who, config['targetOrgId'], 'the org it compares with');
    if (problem) return problem;
    if (config['sourceOrgId'] === config['targetOrgId']) {
      return `${who} compares an org with itself: choose two different orgs.`;
    }
    const types = listed(config['types']);
    if (!types) {
      return `${who} names no component type: choose what it compares.`;
    }
    const parsed = compareExecutePayloadSchema.safeParse({
      sourceOrgId: config['sourceOrgId'],
      targetOrgId: config['targetOrgId'],
      types,
    });
    if (!parsed.success) {
      return `${who} names component types the Compare page would not send: at most 50, each a type name.`;
    }
    return undefined;
  };
}

function checkPrecheck(runners: PipelineStepRunners): StepCheck {
  return (step) => {
    const who = `Pre-check step "${step.name}"`;
    const config = step.config ?? {};
    const problem = orgProblem(runners, who, config['orgId'], 'the org it checks');
    if (problem) return problem;
    const checks = listed(config['checks']);
    if (!checks) {
      return `${who} names no check: choose what it checks (${PRECHECK_NAMES.join(', ')}).`;
    }
    const unknown = checks.filter(
      (check) => typeof check !== 'string' || !(PRECHECK_NAMES as string[]).includes(check),
    );
    if (unknown.length > 0) {
      return `${who} names checks SandForge does not have: ${unknown.map(String).join(', ')}. It can check ${PRECHECK_NAMES.join(', ')}.`;
    }
    if (!precheckConfigSchema.safeParse({ orgId: config['orgId'], checks }).success) {
      return `${who} names the same check twice.`;
    }
    return undefined;
  };
}

function checkNotification(runners: PipelineStepRunners): StepCheck {
  return (step) => {
    const who = `Notification step "${step.name}"`;
    if (!runners.notify) {
      return `${who} cannot show a notification: there is no VS Code window to show it in.`;
    }
    const message = (step.config ?? {})['message'];
    if (typeof message !== 'string' || message.trim() === '') {
      return `${who} has no message: write what the notification says.`;
    }
    if (!notificationConfigSchema.safeParse({ message }).success) {
      return `${who} has a message longer than ${MAX_NOTIFICATION_LENGTH} characters.`;
    }
    return undefined;
  };
}

function backupHandler(runners: PipelineStepRunners): StepHandler {
  return async (step: PipelineStep, context: StepContext) => {
    const startTime = new Date().toISOString();
    const { orgId, objects } = dataOpsBackupPayloadSchema.parse({
      orgId: step.config['orgId'],
      objects: step.config['objects'],
    });
    const taken = await runners.backup(
      { operationId: runners.newId(), orgId, objects },
      context.signal,
    );
    const org = runners.orgName(orgId) ?? orgId;
    const cut = taken.objects.filter((o) => o.truncated).map((o) => o.objectApiName);
    // A partial snapshot is still the step's work, and still better than none,
    // but the history says what it is not.
    // Read as a user without View All Data, it holds what that user saw: a
    // step nobody watches says it in its history, not only in the log.
    const bound = readAsSentence(taken.readAs, org);
    const summary =
      `Backed up ${counted(taken.totalRecords, 'record')} of ` +
      `${counted(taken.objects.length, 'object')} from ${org}` +
      (cut.length > 0
        ? `; only part of ${cut.join(', ')}: the org holds more rows than one backup reads.`
        : '.') +
      (bound !== undefined ? ` ${bound}` : '') +
      notesWords(taken.objects)
        .map((words) => ` ${words}.`)
        .join('');
    return completed(
      step,
      startTime,
      {
        operationId: taken.operationId,
        orgId,
        objects: taken.objects,
        totalRecords: taken.totalRecords,
        partial: taken.partial,
        ...(taken.readAs ? { readAs: taken.readAs } : {}),
      },
      summary,
    );
  };
}

function compareHandler(runners: PipelineStepRunners): StepHandler {
  return async (step: PipelineStep, context: StepContext) => {
    const startTime = new Date().toISOString();
    const { sourceOrgId, targetOrgId, types } = compareExecutePayloadSchema.parse({
      sourceOrgId: step.config['sourceOrgId'],
      targetOrgId: step.config['targetOrgId'],
      types: step.config['types'],
    });
    // The step's signal, which the run's cancel and time budget and the
    // step's own timeout abort. Without it a comparison given up on went on
    // listing and reading both orgs to its end, unobserved.
    const result = await runners.compare({ sourceOrgId, targetOrgId, types }, context.signal);
    const { added, removed, modified, unchanged, notCompared } = result.summary;
    const source = runners.orgName(sourceOrgId) ?? sourceOrgId;
    const target = runners.orgName(targetOrgId) ?? targetOrgId;
    // The counts only: every diff of a large org is the Compare page's to
    // show, and a history entry that carried them would grow without bound.
    // They are named by the org that holds them, as the Compare page names
    // them: DiffEngine's `added` is a component only the target holds, which
    // "added" read as one the run had created.
    // How many components differ, handed on for a Condition after the step
    // ("Compare found more than N differences"): what is only in one org,
    // only in the other, or modified. What could not be compared is no
    // difference anyone found.
    return completed(
      step,
      startTime,
      {
        sourceOrgId,
        targetOrgId,
        types,
        summary: result.summary,
        content: result.content,
        variables: { [COMPARE_DIFFERENCE_COUNT]: String(added + removed + modified) },
      },
      `Compared ${counted(types.length, 'component type')} of ${source} with ${target}: ` +
        `${removed} only in ${source}, ${added} only in ${target}, ${modified} modified, ` +
        `${unchanged} unchanged, ${notCompared} not compared.`,
    );
  };
}

/** How a reading reads in a result: the Monitor's own words, and what they mean here. */
function describeReading(signal: HealthSignal): string {
  switch (signal.status) {
    case 'critical':
      return `${signal.message} (critical)`;
    case 'unknown':
      return `${signal.message} (could not be read)`;
    case 'warning':
      return `${signal.message} (warning)`;
    default:
      return signal.message;
  }
}

function precheckHandler(runners: PipelineStepRunners): StepHandler {
  return async (step: PipelineStep) => {
    const startTime = new Date().toISOString();
    const { orgId, checks } = precheckConfigSchema.parse({
      orgId: step.config['orgId'],
      checks: step.config['checks'],
    });
    const org = runners.orgName(orgId) ?? orgId;
    const signals = await runners.readOrgHealth(
      orgId,
      checks.map((check) => PRECHECK_SIGNALS[check]),
    );

    const readings = checks.map((check, index) => ({ check, signal: signals[index] }));
    const variables: Record<string, string> = {};
    for (const { check, signal } of readings) {
      const value = signal ? HANDED_ON[check].read(signal) : undefined;
      if (value !== undefined && signal.status !== 'unknown') {
        variables[HANDED_ON[check].variable] = String(value);
      }
    }
    const output = {
      orgId,
      checks: readings.map(({ check, signal }) => ({
        check,
        status: signal?.status ?? 'unknown',
        message: signal?.message ?? 'Not read',
      })),
      variables,
    };

    // A check fails the step when the Monitor calls its reading critical, or
    // cannot read it at all: a pre-check that cannot see the org has checked
    // nothing, and the steps after it would run on a guess.
    const failing = readings.filter(
      ({ signal }) => !signal || signal.status === 'critical' || signal.status === 'unknown',
    );
    if (failing.length > 0) {
      const result = failed(
        step,
        startTime,
        output,
        `Pre-check "${step.name}" failed on ${org}: ` +
          `${failing.map(({ check, signal }) => (signal ? describeReading(signal) : `${check} was not read`)).join('; ')}.`,
      );
      // A reading the org did not answer may come on a next try; a critical
      // one would only be read again. The Monitor's read never throws, so the
      // step's retries were never used.
      if (failing.every(({ signal }) => signal?.status !== 'critical')) {
        throw new RetryableStepFailure(result);
      }
      return result;
    }
    return completed(
      step,
      startTime,
      output,
      `${readings.length === 1 ? 'The check' : `${readings.length} checks`} passed on ${org}: ` +
        `${readings.map(({ signal }) => describeReading(signal)).join('; ')}.`,
    );
  };
}

function notificationHandler(runners: PipelineStepRunners): StepHandler {
  return async (step: PipelineStep, context: StepContext) => {
    const startTime = new Date().toISOString();
    const { message } = notificationConfigSchema.parse({ message: step.config['message'] });
    if (!runners.notify) {
      return failed(
        step,
        startTime,
        {},
        `Notification step "${step.name}" cannot show a notification: there is no VS Code window to show it in.`,
      );
    }
    // Shown, not awaited: a notification stays until it is read, and the run
    // does not wait for someone to read it.
    runners.notify(context.pipelineName ? `${context.pipelineName}: ${message}` : message);
    // Said where it went: the command line has no window, and its run printed
    // the message while the step said it showed one in VS Code.
    return completed(
      step,
      startTime,
      { message },
      runners.ranFrom === 'commandLine'
        ? 'Printed the message: a run from the command line has no VS Code window to show it in.'
        : 'Showed a notification in VS Code.',
    );
  };
}

/**
 * Why an Approval step has nobody to ask, where the steps run: no VS Code
 * window in a host of the extension; no terminal on the command line, where
 * the step is answered ahead with `--approve` — unless it stands before a
 * write to a sandbox marked Staging, which only a person at a terminal
 * approves. Checked on its own, as it runs, the step is not told what comes
 * after it, and is sent to a terminal.
 */
function nobodyToAsk(
  runners: PipelineStepRunners,
  step: PipelineStep,
  context: StepCheckContext | undefined,
): string {
  const who = `Approval step "${step.name}"`;
  if (runners.ranFrom !== 'commandLine') {
    return `${who} cannot ask anyone: there is no VS Code window to ask in.`;
  }
  const noTerminal = `${who} cannot ask anyone: this run has no terminal to ask in.`;
  if (context === undefined) return `${noTerminal} Run it in a terminal.`;
  const staging = stagingWriteAfter(runners, context);
  return staging !== undefined
    ? `${noTerminal} Run it in a terminal: it stands before a write to ${staging}, a sandbox ` +
        'marked Staging, which only a person at a terminal approves, never --approve.'
    : `${noTerminal} Run it in a terminal, or answer it ahead with --approve "${step.name}".`;
}

/**
 * The org marked Staging a step after the Approval checked writes to, before
 * the next Approval step: a Sync, a Seed or an Anonymize step whose
 * Production Guard question that Approval's answer stands for. Undefined
 * when none does.
 */
function stagingWriteAfter(
  runners: PipelineStepRunners,
  context: StepCheckContext,
): string | undefined {
  for (const later of context.steps.slice(context.index + 1)) {
    if (later.type === 'approval') return undefined;
    let orgId: string | undefined;
    if (later.type === 'sync') {
      const saved = readSavedSync(runners, later);
      orgId = 'problem' in saved ? undefined : saved.config.targetOrgId;
    } else if (later.type === 'seed' || later.type === 'anonymize') {
      orgId = text((later.config ?? {})['orgId']);
    }
    if (orgId !== undefined && runners.orgTier?.(orgId) === 'staging') {
      return runners.orgName(orgId) ?? orgId;
    }
  }
  return undefined;
}

function checkApproval(runners: PipelineStepRunners): StepCheck {
  return (step, context) => {
    const who = `Approval step "${step.name}"`;
    if (!runners.askApproval) return nobodyToAsk(runners, step, context);
    switch (approvalDefect(step.config)) {
      case 'timeout':
        return `${who} waits for a time it cannot keep: set a whole number of minutes from 1 to ${APPROVAL_MAX_TIMEOUT_MINUTES} (a day).`;
      case 'message':
        return `${who} has a message that is not text, or is longer than ${APPROVAL_MAX_MESSAGE_LENGTH} characters.`;
      default:
        return undefined;
    }
  };
}

/** Where an answer was given, as a sentence goes on: " on the Automation page". */
function answeredVia(record: PipelineApprovalRecord): string {
  switch (record.via) {
    case 'page':
      return ' on the Automation page';
    case 'notification':
      return ' in the VS Code notification';
    case 'terminal':
      return ' at the terminal';
    case 'commandLine':
      return ' ahead, on the command line (--approve)';
    default:
      return '';
  }
}

function approvalHandler(runners: PipelineStepRunners): StepHandler {
  return async (step: PipelineStep, context: StepContext) => {
    const startTime = new Date().toISOString();
    const who = `Approval step "${step.name}"`;
    if (!runners.askApproval) {
      return failed(step, startTime, {}, nobodyToAsk(runners, step, undefined));
    }
    const minutes = approvalTimeoutMinutes(step.config) ?? APPROVAL_DEFAULT_TIMEOUT_MINUTES;
    const text = step.config?.['message'];
    const message = typeof text === 'string' && text.trim() !== '' ? text.trim() : undefined;
    // The step's signal, which the run's cancel and time budget abort: a run
    // given up on leaves no question open that an answer would act on.
    const record = await runners.askApproval(
      {
        stepId: step.id,
        stepName: step.name,
        ...(context.pipelineName ? { pipelineName: context.pipelineName } : {}),
        ...(message ? { message } : {}),
        timeoutMs: minutes * 60_000,
      },
      context.signal,
    );
    const output = { approval: record };
    switch (record.decision) {
      case 'approved':
        return {
          ...completed(step, startTime, output, `Approved${answeredVia(record)} at ${record.at}.`),
          approval: record,
        };
      case 'rejected':
        return {
          ...failed(
            step,
            startTime,
            output,
            `${who} was rejected${answeredVia(record)} at ${record.at}.`,
          ),
          approval: record,
        };
      case 'timedOut':
        return {
          ...failed(
            step,
            startTime,
            output,
            `${who} was not approved in time: nobody answered within ${counted(minutes, 'minute')}.`,
          ),
          approval: record,
        };
      case 'cancelled':
        return {
          ...failed(step, startTime, output, `${who} was stopped before anyone answered.`),
          approval: record,
        };
    }
  };
}

/** A saved Sync configuration read for a step: as stored and checked, or what is wrong with it. */
export type SavedSync = { config: SyncConfig; name: string } | { problem: string };

/**
 * The Sync configuration a step names, read as Sync's schedule reads one: the
 * stored configuration, checked with the schema a run from the Sync page is
 * checked with. A configuration deleted on the Sync page, or one an older
 * release wrote that no longer reads, refuses the step.
 */
export function readSavedSync(runners: PipelineStepRunners, step: PipelineStep): SavedSync {
  const who = `Sync step "${step.name}"`;
  const configId = (step.config ?? {})['configId'];
  if (typeof configId !== 'string' || configId.trim() === '') {
    return { problem: `${who} names no saved Sync configuration: choose the one it runs.` };
  }
  const stored = runners.savedSyncConfig?.(configId);
  if (stored === undefined || stored === null) {
    return {
      problem: `${who} names a Sync configuration that is no longer saved (${configId}): choose another.`,
    };
  }
  const parsed = syncExecutePayloadSchema.safeParse({ config: stored });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      problem:
        `${who} names a Sync configuration that no longer validates ` +
        // The path within the configuration, not within the request it is read as.
        `(${issue.path.slice(1).join('.')}: ${issue.message}): open it on the Sync page and save it again.`,
    };
  }
  // The configuration as stored, as Sync's schedule hands it to the run,
  // which fills in what the store left out the way a run from its page does.
  const config = stored as SyncConfig;
  const name = typeof config.name === 'string' && config.name !== '' ? config.name : configId;
  return { config, name };
}

/**
 * Each saved Sync configuration as a Sync step sees it: whether it reads as
 * Sync's schedule reads one, the orgs it names, and what Production Guard
 * does with a run of it. The page checks a Sync step against these before
 * Run, with the same reading the step's own check makes.
 * @param runners - The flows the steps run on
 */
export function describeSyncConfigs(runners: PipelineStepRunners): PipelineSyncConfigInfo[] {
  const stored = runners.listSyncConfigs?.() ?? [];
  return stored.flatMap((raw): PipelineSyncConfigInfo[] => {
    if (typeof raw !== 'object' || raw === null) return [];
    const { id, name } = raw as Record<string, unknown>;
    if (typeof id !== 'string' || id === '') return [];
    const label = typeof name === 'string' && name !== '' ? name : id;
    if (!syncExecutePayloadSchema.safeParse({ config: raw }).success) {
      return [{ id, name: label, valid: false }];
    }
    const config = raw as SyncConfig;
    const deletes = syncDeletesOf(config);
    return [
      {
        id,
        name: label,
        valid: true,
        sourceOrgId: config.sourceOrgId,
        targetOrgId: config.targetOrgId,
        ...(runners.syncGuard ? { guard: runners.syncGuard(config).decision } : {}),
        ...(deletes ? { deletes } : {}),
      },
    ];
  });
}

/**
 * Whether an Approval step comes before the step checked. A step checked on
 * its own, as it runs, was checked in its pipeline before the run started;
 * at run time the guard takes the answer of the Approval step the run took,
 * and declines its question when there is none.
 */
function approvalBefore(context: StepCheckContext | undefined): boolean {
  return (
    context === undefined ||
    context.steps.slice(0, context.index).some((step) => step.type === 'approval')
  );
}

function checkSync(runners: PipelineStepRunners): StepCheck {
  return (step, context) => {
    const who = `Sync step "${step.name}"`;
    if (!runners.runSync || !runners.savedSyncConfig || !runners.syncGuard) {
      return `${who} cannot run here: Sync is not available in this window.`;
    }
    const saved = readSavedSync(runners, step);
    if ('problem' in saved) return saved.problem;
    const { config } = saved;
    const problem =
      orgProblem(runners, who, config.sourceOrgId, 'the source org of its configuration') ??
      orgProblem(runners, who, config.targetOrgId, 'the target org of its configuration') ??
      // A timed-out try is given up on, not settled: the next started beside
      // it, and an insert of a job not yet answered was copied twice.
      retriesProblem(
        step,
        who,
        'a try that timed out may still be writing, and a second one would copy its records again',
      ) ??
      syncFilesProblem(who, config, runners.syncMode?.() ?? 'standard');
    if (problem) return problem;
    const verdict = runners.syncGuard(config);
    if (verdict.decision === 'refused') {
      return `${who} writes where Production Guard refuses it, whatever anyone answers: ${verdict.reason}.`;
    }
    if (verdict.decision === 'asks' && !approvalBefore(context)) {
      const target = runners.orgName(config.targetOrgId) ?? config.targetOrgId;
      return (
        `${who} writes to ${target}, which Production Guard asks about before a write, and ` +
        `nobody may be there to answer when the pipeline runs: put an Approval step before it.`
      );
    }
    return undefined;
  };
}

/**
 * The answer the Approval step before this one gave, for the guard's
 * question: the last Approval the run took, approved or not. None — no
 * Approval step ran, its condition passed it over, a route jumped it — is no
 * approval, and a question the guard puts is declined.
 */
function givenAnswer(context: StepContext): GivenAnswer {
  const approvals = context.previousResults.filter((result) => result.stepType === 'approval');
  const last = approvals[approvals.length - 1];
  return {
    approved: last?.status === 'completed' && last.approval?.decision === 'approved',
  };
}

/** Why an object that had a watermark is read whole, before the objects are named. */
const WHOLE_READ_WORDS: Readonly<Record<Exclude<SyncFullReadReason, 'first_run'>, string>> = {
  target_refreshed: 'the target sandbox was refreshed since the last run',
  target_emptied: 'the target held none of its records',
  source_refreshed: 'the source sandbox was refreshed since the last run',
  anonymization_rule_changed:
    'SandForge was updated with other anonymization rules since the last run',
  anonymization_changed:
    'the last run did not anonymize as this one does, or under another SANDFORGE_FROZEN_SALT',
  scope_changed: 'its filter, fields, mapping, key or files changed since the last run',
  removed: 'a removal deleted copies the last runs wrote',
  related_only: 'only the records related to those of the other objects are read, all each run',
  reset: 'a full run was asked',
  unreadable: 'the watermark this store kept could not be read',
  no_modstamp: 'the source gives no SystemModstamp to read from',
  not_saved: 'the configuration is not a saved one, and keeps no watermark',
};

/**
 * How a delta configuration's objects are read, said beside the counts: those
 * read whole for want of a watermark in this store — on a machine, or a
 * command line's store, that never ran the configuration —, those read whole
 * for another reason, a refresh of the target or other anonymization rules,
 * and those read from the last run's watermark, with the fields that came
 * since a whole read and the texts an earlier run left out, whose values this
 * one reads past. A dry run says what its run
 * would read, a run what it read: its dry run said "Lead read from the last
 * run's watermark", and the run that followed said only "0 records written …
 * of 0 read".
 * @param objects - The objects simulated or run, each with how it was read
 * @param ran - Whether they were run, not simulated
 */
export function deltaReadWords(
  objects: ReadonlyArray<{ objectApiName: string; delta?: SyncDeltaOutcome }>,
  ran: boolean,
): string[] {
  const words: string[] = [];
  const firstRun = objects
    .filter((o) => o.delta?.read === 'full' && o.delta.reason === 'first_run')
    .map((o) => o.objectApiName);
  if (firstRun.length > 0) {
    words.push(
      `first run from this store for ${firstRun.join(', ')}: no watermark yet, every record ` +
        `${ran ? 'was' : 'is'} read`,
    );
  }
  for (const [reason, why] of Object.entries(WHOLE_READ_WORDS)) {
    const whole = objects.filter((o) => o.delta?.reason === reason).map((o) => o.objectApiName);
    if (whole.length === 0) continue;
    words.push(
      `${why}: every record of ${whole.join(', ')} ${ran ? 'was' : 'is'} read` +
        (reason === 'anonymization_rule_changed' ? ', once' : ''),
    );
  }
  const fromWatermark = objects.filter((o) => o.delta?.read === 'delta');
  if (fromWatermark.length > 0) {
    words.push(
      `${fromWatermark.map((o) => o.objectApiName).join(', ')} read from the last run's watermark`,
    );
  }
  words.push(...fieldsSinceSaid(objects));
  const owed = textsOwedSaid(objects);
  if (owed !== undefined) words.push(owed);
  return words;
}

/** How many of the org's reasons a Sync step's line says before it counts the rest. */
const SYNC_REASONS_SAID = 3;

/**
 * What a Sync run's objects were refused for, as its step says it: by object,
 * the refusals grouped by code and the fields named, each with how many and
 * the first one's words, as `sandforge sync` and the Sync page name them. Run
 * from a terminal, a step whose org refused two leads said "2 failed" and
 * nothing more, in its line and its JSON: a run of a schedule, whose output
 * is all there is, left nothing to act on.
 */
function syncRefusedWords(objects: readonly SyncObjectResult[]): string {
  const reasons = objects
    .filter((object) => object.failed > 0)
    .flatMap((object) =>
      groupRecordErrors(object.errors).map(
        (group) => `${object.objectApiName}, ${group.count} × ${group.example}`,
      ),
    );
  if (reasons.length === 0) return '';
  const more = reasons.length - SYNC_REASONS_SAID;
  return (
    `; refused: ${reasons.slice(0, SYNC_REASONS_SAID).join('; ')}` +
    (more > 0 ? `; and ${counted(more, 'other reason')}` : '')
  );
}

function syncHandler(runners: PipelineStepRunners): StepHandler {
  return async (step: PipelineStep, context: StepContext) => {
    const startTime = new Date().toISOString();
    const saved = readSavedSync(runners, step);
    // Checked before the run, and read again here: the Sync page can delete
    // or change the configuration while the steps before this one run.
    if ('problem' in saved) throw new Error(saved.problem);
    if (!runners.runSync) {
      throw new Error(
        `Sync step "${step.name}" cannot run here: Sync is not available in this window.`,
      );
    }
    const { config, name } = saved;
    const mode = runners.syncMode?.() ?? 'standard';
    const result = await runners.runSync(config, givenAnswer(context), context.signal);
    const target = runners.orgName(config.targetOrgId) ?? config.targetOrgId;
    // Sync's counts, and the summary its run gives beside them, passed on as
    // the run gave it.
    const runSummary = (result as unknown as Record<string, unknown>)['summary'];
    const output: Record<string, unknown> = {
      configId: config.id,
      configName: name,
      operationId: result.operationId,
      status: result.status,
      totalProcessed: result.totalProcessed,
      totalSuccess: result.totalSuccess,
      totalFailed: result.totalFailed,
      totalSkipped: result.totalSkipped,
      objects: result.objectResults.map((object) => {
        // What the org refused, grouped as the step's line says it.
        const refusals = object.failed > 0 ? groupRecordErrors(object.errors) : [];
        return {
          objectApiName: object.objectApiName,
          operation: object.operation,
          processed: object.processed,
          success: object.success,
          failed: object.failed,
          skipped: object.skipped,
          // Of those skipped, the records an earlier run of the configuration copied.
          ...(object.alreadyCopied !== undefined ? { alreadyCopied: object.alreadyCopied } : {}),
          ...(refusals.length > 0 ? { refusals } : {}),
          // Refused as first sent, and left there by the stop, with what a run made again does.
          ...(object.notSentAgain ? { notSentAgain: object.notSentAgain } : {}),
          ...(object.delta ? { delta: object.delta } : {}),
        };
      }),
      ...(typeof runSummary === 'object' && runSummary !== null ? { summary: runSummary } : {}),
    };
    // With what it wrote: the run's line names its removal from it.
    if (result.cancelled) {
      throw new StepCancelledError(
        `Sync step "${step.name}" was cancelled: ${result.error ?? 'the run stopped before it synced every object.'}`,
        output,
      );
    }
    const read = deltaReadWords(result.objectResults, true)
      .map((words) => `; ${words}`)
      .join('');
    const counts =
      `${counted(result.totalSuccess, 'record')} written, ${result.totalFailed} failed and ` +
      `${result.totalSkipped} skipped of ${result.totalProcessed} read${read}` +
      syncModeWords(config, mode, result.anonymization) +
      earlierCopiesWords(config, mode, result.objectResults);
    // A run that wrote some records and failed others is no success: the
    // steps after it would go on as if every record were there. Nor is one
    // whose read of an object the bound cut, or whose texts were written
    // without names the source did not give, which says so.
    if (result.status !== 'success') {
      const why = [result.error, runReadCutSaid(result), namesNotReadSaid(result)].filter(
        (part): part is string => part !== undefined && part !== '',
      );
      return failed(
        step,
        startTime,
        output,
        `Sync step "${step.name}" ran "${name}" into ${target} and did not complete: ${counts}` +
          syncRefusedWords(result.objectResults) +
          (why.length > 0 ? `; ${why.join('; ')}` : '.'),
      );
    }
    return completed(step, startTime, output, `Synced "${name}" into ${target}: ${counts}.`);
  };
}

// ─── The steps that seed, mask, take a checkpoint and rewind ─────────────────

/** A step's configuration read as text, an empty one as none: the page clears a field to ''. */
function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/** The first issue of a schema's refusal, as "path: message". */
function firstIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return 'its configuration is not one';
  return issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message;
}

/** Whether two Organization Ids name one org: the 15-character id and its 18-character form alike. */
function sameOrganization(a: string | undefined, b: string | undefined): boolean {
  return a !== undefined && b !== undefined && a.length >= 15 && a.slice(0, 15) === b.slice(0, 15);
}

/** How the pipeline a step runs in is named, to the module its step runs. */
function pipelineNameOf(context: StepContext): string {
  return context.pipelineName ?? context.pipelineId;
}

/**
 * Why a step that writes may not write to its org, whatever it writes, or
 * undefined when it may (`pipelineWriteVerdict`): a production org, or one
 * SandForge cannot tell is not one, whatever an Approval step answers; a
 * sandbox marked Staging, with no Approval step before it.
 * @param does - What the step does there, as a sentence goes on: "seeds", "masks"
 */
function writeVerdictProblem(
  runners: PipelineStepRunners,
  who: string,
  orgId: string,
  does: string,
  context: StepCheckContext | undefined,
): string | undefined {
  const org = runners.orgName(orgId) ?? orgId;
  const verdict = pipelineWriteVerdict(runners.orgTier?.(orgId) ?? 'production');
  if (verdict === 'refused') {
    return (
      `${who} writes to ${org}, a production org or one SandForge cannot tell is not: a ` +
      `pipeline never ${does} one, whatever an Approval step answers. Choose a sandbox, a ` +
      'scratch org or a Developer Edition org.'
    );
  }
  if (verdict === 'needsApproval' && !approvalBefore(context)) {
    return (
      `${who} writes to ${org}, a sandbox marked Staging, which a pipeline ${does} only once ` +
      'an Approval step before it has approved the run: put an Approval step before it.'
    );
  }
  return undefined;
}

/** Why a step that writes may not be tried again, or undefined when it is given no retry. */
function retriesProblem(step: PipelineStep, who: string, why: string): string | undefined {
  return step.retries !== undefined && step.retries > 0
    ? `${who} is given retries, and is never tried again: ${why}. Set its retries to 0.`
    : undefined;
}

/** A refusal before a step wrote, carried as an error with a `code`: its code, or undefined. */
function refusalCode(err: unknown): string | undefined {
  if (err instanceof StepCancelledError) return undefined;
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

function checkSeed(runners: PipelineStepRunners): StepCheck {
  return (step, context) => {
    const who = `Seed step "${step.name}"`;
    if (!runners.seed || !runners.savedSeedTemplate) {
      return `${who} cannot run here: Seed is not available in this window.`;
    }
    const config = step.config ?? {};
    const problem = orgProblem(runners, who, config['orgId'], 'the org it seeds');
    if (problem) return problem;
    const templateId = text(config['templateId']);
    if (templateId === undefined) {
      return `${who} names no Seed template: choose the one it seeds with.`;
    }
    const orgId = String(config['orgId']);
    const chosen = pipelineSeedAsked(orgId, templateId, (id) => runners.savedSeedTemplate?.(id));
    if ('refusal' in chosen) return `${who}: ${chosen.refusal.message}`;
    return (
      retriesProblem(step, who, 'a second try would write a second set of records') ??
      writeVerdictProblem(runners, who, orgId, 'seeds', context)
    );
  };
}

function seedHandler(runners: PipelineStepRunners): StepHandler {
  return async (step: PipelineStep, context: StepContext) => {
    const startTime = new Date().toISOString();
    const who = `Seed step "${step.name}"`;
    if (!runners.seed) {
      throw new Error(`${who} cannot run here: Seed is not available in this window.`);
    }
    const { orgId, templateId } = pipelineSeedStepConfigSchema.parse({
      orgId: step.config['orgId'],
      templateId: text(step.config['templateId']),
    });
    const org = runners.orgName(orgId) ?? orgId;
    let outcome: PipelineSeedOutcome;
    try {
      outcome = await runners.seed(
        {
          orgId,
          templateId,
          pipeline: { name: pipelineNameOf(context) },
          answer: givenAnswer(context),
        },
        context.signal,
      );
    } catch (err: unknown) {
      const code = refusalCode(err);
      if (code === undefined) throw err;
      return failed(
        step,
        startTime,
        { orgId, templateId, code },
        `${who}: ${(err as Error).message}`,
      );
    }
    const { result } = outcome;
    const output: Record<string, unknown> = {
      orgId,
      templateId,
      operationId: outcome.operationId,
      runId: outcome.runId,
      status: result.status,
      totalRecordsCreated: result.totalRecordsCreated,
      totalRecordsFailed: result.totalRecordsFailed,
      objects: result.objectResults.map((object) => ({
        objectApiName: object.objectApiName,
        recordsCreated: object.recordsCreated,
        recordsFailed: object.recordsFailed,
      })),
      ...(outcome.automation.length > 0 ? { automation: outcome.automation } : {}),
    };
    const created = counted(result.totalRecordsCreated, 'record');
    // What a seed wrote stays in the org until someone takes it back, a seed
    // stopped part way included: the step says from where.
    const takeBack = "delete them from Seed's History";
    // Nobody asked for this stop: the step failed, as a Sync step whose run's
    // file stopped it.
    if (result.stoppedByFile !== undefined) {
      // Partial with nothing counted: a call broke once it was out.
      const wrote =
        result.totalRecordsCreated > 0
          ? `It had created ${created} in ${org}; ${takeBack}. `
          : result.status === 'failure'
            ? `Nothing was created in ${org}. `
            : `A call it sent was never answered, so ${org} may hold records of it: look in ` +
              "Seed's History. ";
      return failed(
        step,
        startTime,
        output,
        `${who} stopped before its end: ${result.stoppedByFile} ${wrote}` +
          "Free some disk space, or restore the right to write in the extension's storage " +
          'folder, before running it again.',
      );
    }
    if (result.cancelled) {
      throw new StepCancelledError(
        `${who} was cancelled: it had created ${created} in ${org}, which stay there; ${takeBack}.`,
        output,
      );
    }
    if (result.status !== 'success') {
      return failed(
        step,
        startTime,
        output,
        `${who} seeded ${org} and did not complete: ${created} created, ` +
          `${result.totalRecordsFailed} refused; ${takeBack}.`,
      );
    }
    return completed(step, startTime, output, `Seeded ${created} into ${org}: ${takeBack}.`);
  };
}

/**
 * Each Seed template as a Seed step sees it: those the Seed page saved, then
 * those SandForge ships, whether it reads as a run of the page is read, and
 * whether it holds an AI rule. The page checks a Seed step against these
 * before Run, as the step's own check does.
 * @param runners - The flows the steps run on
 */
export function describeSeedTemplates(runners: PipelineStepRunners): PipelineSeedTemplateInfo[] {
  const saved = (runners.listSeedTemplates?.() ?? []).map((raw) => ({ raw, builtIn: false }));
  const shipped = PREBUILT_SEED_TEMPLATES.map((raw) => ({ raw: raw as unknown, builtIn: true }));
  const seen = new Set<string>();
  return [...saved, ...shipped].flatMap(({ raw, builtIn }): PipelineSeedTemplateInfo[] => {
    if (typeof raw !== 'object' || raw === null) return [];
    const { id, name } = raw as Record<string, unknown>;
    // A saved template shadows a shipped one of the same id, as the step reads it.
    if (typeof id !== 'string' || id === '' || seen.has(id)) return [];
    seen.add(id);
    const label = typeof name === 'string' && name !== '' ? name : id;
    const parsed = seedTemplatePayloadSchema.safeParse(raw);
    return [
      {
        id,
        name: label,
        builtIn,
        valid: parsed.success,
        usesAi: parsed.success && aiRuleFields(parsed.data).length > 0,
      },
    ];
  });
}

/** The objects a masking template's rules name, by API name, in the order they come. */
function maskedObjectsOf(template: MaskingTemplate): string[] {
  const objects: string[] = [];
  for (const rule of template.rules) {
    const object = rule.fieldPattern.split('.')[0];
    if (object && !objects.includes(object)) objects.push(object);
  }
  return objects;
}

/**
 * Each masking template as an Anonymize step sees it: those DataOps ships,
 * then those its page saved, with the objects their rules name, which a
 * masking run of it writes to unless the step names one.
 * @param runners - The flows the steps run on
 */
export function describeMaskingTemplates(
  runners: PipelineStepRunners,
): PipelineMaskingTemplateInfo[] {
  return (runners.maskingTemplates?.() ?? []).map((template) => ({
    id: template.id,
    name: template.name,
    builtIn: template.builtIn,
    objects: maskedObjectsOf(template),
  }));
}

function checkAnonymize(runners: PipelineStepRunners): StepCheck {
  return (step, context) => {
    const who = `Anonymize step "${step.name}"`;
    if (!runners.anonymize || !runners.maskingTemplates) {
      return `${who} cannot run here: DataOps is not available in this window.`;
    }
    const config = step.config ?? {};
    const problem = orgProblem(runners, who, config['orgId'], 'the org it masks');
    if (problem) return problem;
    const templateId = text(config['templateId']);
    if (templateId === undefined) {
      return `${who} names no masking template: choose the one it masks with.`;
    }
    const orgId = String(config['orgId']);
    const templates = runners.maskingTemplates();
    const object = text(config['object']);
    const where = text(config['where']);
    const chosen = pipelineMaskingAsked(
      {
        orgId,
        templateId,
        ...(object !== undefined ? { object } : {}),
        ...(where !== undefined ? { where } : {}),
        ...(step.retries !== undefined ? { retries: step.retries } : {}),
      },
      (id) => templates.some((template) => template.id === id),
    );
    if ('refusal' in chosen) return `${who}: ${chosen.refusal.message}`;
    // Its acceptances and settings, read as the run reads them: one that is
    // no yes or no would fail the step once the pipeline had started.
    const parsed = pipelineAnonymizeStepConfigSchema.safeParse({
      orgId,
      templateId,
      ...acceptancesOf(config),
    });
    if (!parsed.success) return `${who} does not read (${firstIssue(parsed.error)}).`;
    if (parsed.data.verify && !runners.verifyMasking) {
      return (
        `${who} cannot verify the masking here: DataOps's verification is not available in ` +
        'this window. Turn off its verification, or run the pipeline where it is.'
      );
    }
    return writeVerdictProblem(runners, who, orgId, 'masks', context);
  };
}

/**
 * What an Anonymize step's configuration says of each acceptance, and of
 * deleting the field history and the feed posts and verifying the masking,
 * those it does not name left out.
 */
export function acceptancesOf(config: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return Object.fromEntries(
    [
      ...['acceptAutomation', 'acceptEmails', 'muteAutomation'],
      ...['purgeHistory', 'purgeCommentedPosts', 'verify'],
    ].flatMap((key) => (config[key] === undefined ? [] : [[key, config[key]]])),
  );
}

/** How many of the org's reasons a step says before it counts the rest. */
const MASKING_REASONS_SAID = 3;

/**
 * Why rows a masking left still hold their values: the org's reasons for
 * those it refused, each once per object, as the run samples them; or, when
 * it refused none, what the run said of those it never reached — past the
 * org's API requests. On the trap org, a validation rule the mute does not
 * lift refused every contact, and the step said only that they held their
 * values, where the page's answer gave the rule's message. Beside a refusal,
 * the rows left because the snapshot holds no copy of them, or created too
 * late for the run to mask them, are counted apart: the org refused nothing
 * of those. So are the copies of events Salesforce did not write.
 */
function maskingLeftWhy(
  result: Pick<
    MaskingResult,
    'errors' | 'message' | 'recordsNotInSnapshot' | 'objects' | 'lateNotCounted' | 'mutedAutomation'
  >,
): string {
  const changed = changedMeanwhile(result.objects);
  const refused = result.errors.filter(({ message }) => !saysChangedMeanwhile(message));
  const reasons = [...new Set(refused.map((error) => `${error.objectApiName}: ${error.message}`))];
  if (reasons.length === 0 && changed === 0) return result.message ? ` (${result.message})` : '';
  const more = reasons.length - MASKING_REASONS_SAID;
  const during = result.objects.reduce((sum, object) => sum + (object.createdDuring ?? 0), 0);
  const own = result.objects.reduce((sum, object) => sum + (object.createdByRunUser ?? 0), 0);
  const copies = result.objects.reduce((sum, object) => sum + (object.copiesLeft ?? 0), 0);
  return (
    (reasons.length > 0
      ? `, refused by the org: ${reasons.slice(0, MASKING_REASONS_SAID).join('; ')}`
      : '') +
    (more > 0 ? `; and ${counted(more, 'other reason')}` : '') +
    (changed > 0
      ? `; ${changed} of them changed by someone while their update waited to go again, and left ` +
        'so: the step masks them as it runs again'
      : '') +
    (result.recordsNotInSnapshot
      ? `; ${result.recordsNotInSnapshot} of them because the snapshot holds no copy of them, ` +
        'left as they are until the step runs again'
      : '') +
    (during > 0
      ? `; ${during} of them created while the step ran, too late for it to mask them: they ` +
        'keep their values until it runs again'
      : '') +
    (own > 0
      ? `; ${own} of them created by the user the step writes as, most likely by a flow or a ` +
        'trigger its updates start, which the step would start again: ' +
        (result.mutedAutomation
          ? 'turn off what the mute left running'
          : 'muteAutomation in the step keeps quiet what the org has a bypass for')
      : '') +
    (copies > 0
      ? `; ${copies} of them copies of events in invitees' calendars, which Salesforce writes ` +
        'with their event alone: mask the event itself, or widen the filter of the step'
      : '') +
    (result.lateNotCounted ? `; ${maskingUntold(result.lateNotCounted)}` : '')
  );
}

/** What a step says of the objects of which it cannot tell whether records came while it ran. */
function maskingUntold(objects: readonly string[]): string {
  return (
    `it could not check whether records were created in ${objects.join(', ')} while it ran. ` +
    'Any that were keep their values: run it again while nothing else writes to the org'
  );
}

function anonymizeHandler(runners: PipelineStepRunners): StepHandler {
  return async (step: PipelineStep, context: StepContext) => {
    const startTime = new Date().toISOString();
    const who = `Anonymize step "${step.name}"`;
    if (!runners.anonymize) {
      throw new Error(`${who} cannot run here: DataOps is not available in this window.`);
    }
    const object = text(step.config['object']);
    const where = text(step.config['where']);
    const {
      orgId,
      templateId,
      acceptAutomation,
      acceptEmails,
      muteAutomation,
      purgeHistory,
      purgeCommentedPosts,
      verify,
    } = pipelineAnonymizeStepConfigSchema.parse({
      orgId: step.config['orgId'],
      templateId: text(step.config['templateId']),
      ...(object !== undefined ? { object } : {}),
      ...(where !== undefined ? { where } : {}),
      ...acceptancesOf(step.config),
    });
    const org = runners.orgName(orgId) ?? orgId;
    // What its mute assigned, silenced and left running, and whether it was taken back.
    const mutedWords = (muted: MutedAutomation | undefined): string =>
      muted
        ? ` ${muteLines(muted, org)
            .map((line) => line.trim())
            .join('; ')}.`
        : '';
    let outcome: PipelineMaskingOutcome;
    try {
      outcome = await runners.anonymize(
        {
          orgId,
          templateId,
          ...(object !== undefined ? { object } : {}),
          ...(where !== undefined ? { where } : {}),
          ...(step.retries !== undefined ? { retries: step.retries } : {}),
          // Refused before it writes where the history cannot be deleted.
          ...(purgeHistory ? { purgeHistory: true } : {}),
          ...(purgeCommentedPosts ? { purgeCommentedPosts: true } : {}),
          // Each off unless the step says yes: the masking is refused, nothing
          // written, on what fires that they do not accept.
          accord: { acceptAutomation, acceptEmails, muteAutomation },
          pipeline: { name: pipelineNameOf(context) },
          answer: givenAnswer(context),
        },
        context.signal,
      );
    } catch (err: unknown) {
      const code = refusalCode(err);
      if (code === undefined) throw err;
      const snapshot = (err as { snapshot?: { operationId?: unknown } }).snapshot;
      const muted = mutedOfError(err);
      return failed(
        step,
        startTime,
        {
          orgId,
          templateId,
          code,
          ...(snapshot !== undefined ? { snapshot } : {}),
          ...(muted ? { mutedAutomation: muted } : {}),
        },
        `${who}: ${(err as Error).message}` +
          (typeof snapshot?.operationId === 'string'
            ? ` The snapshot ${snapshot.operationId} it took keeps the values it wrote over, in ` +
              'clear, until it is deleted on the DataOps page.'
            : '') +
          mutedWords(muted),
      );
    }
    const { result } = outcome;
    const kept = result.snapshot
      ? `the snapshot ${result.snapshot.operationId} keeps the values it wrote over, in clear, ` +
        'until it is deleted on the DataOps page, where a restore writes them back'
      : 'no snapshot was kept';
    // Counted apart from those written: a record read may hold nothing to mask, or be a copy.
    const nothingToMask = result.objects.reduce((sum, each) => sum + (each.nothingToMask ?? 0), 0);
    const recordsMasked = counted(result.recordsProcessed - nothingToMask, 'record');
    // Not among those said to hold nothing: the copies of events, which Salesforce writes.
    const { recordsNothingToMask } = result;
    const nothingWords = recordsNothingToMask
      ? ` (${recordsNothingToMask} more held nothing to mask)`
      : '';
    const output: Record<string, unknown> = {
      orgId,
      templateId,
      ...(object !== undefined ? { object } : {}),
      // The history keeps it; the pipeline holds it whole, for the next run.
      ...(where !== undefined ? { where: filterInWords(where) } : {}),
      operationId: outcome.operationId,
      status: result.status,
      recordsProcessed: result.recordsProcessed,
      ...(recordsNothingToMask ? { recordsNothingToMask } : {}),
      recordsFailed: result.recordsFailed,
      recordsNotMasked: result.recordsNotMasked,
      ...(result.maskedInPart ? { maskedInPart: result.maskedInPart } : {}),
      ...(result.recordsNotInSnapshot ? { recordsNotInSnapshot: result.recordsNotInSnapshot } : {}),
      ...(result.leftNotKept ? { leftNotKept: true } : {}),
      ...(result.lateNotCounted ? { lateNotCounted: result.lateNotCounted } : {}),
      ...(result.namesNotRead ? { namesNotRead: result.namesNotRead } : {}),
      ...(result.namesElsewhere ? { namesElsewhere: result.namesElsewhere } : {}),
      ...(result.activitiesElsewhere ? { activitiesElsewhere: result.activitiesElsewhere } : {}),
      ...(result.feedsNotFollowed ? { feedsNotFollowed: result.feedsNotFollowed } : {}),
      // Counts and names: the Ids stay with the run, not in a pipeline's history.
      objects: result.objects.map(
        ({
          notInSnapshotIds: _ids,
          createdDuringIds: _late,
          changedSinceIds: _changed,
          contactPointIds: _points,
          copiesLeftIds: _copies,
          ...counts
        }) => counts,
      ),
      message: result.message,
      errors: result.errors,
      ...(result.snapshot ? { snapshot: result.snapshot } : {}),
      ...(result.mutedAutomation ? { mutedAutomation: result.mutedAutomation } : {}),
      ...(purgeHistory ? { purgeHistory: true } : {}),
      ...(purgeCommentedPosts ? { purgeCommentedPosts: true } : {}),
      ...(verify ? { verify: true } : {}),
      ...(result.history ? { history: result.history } : {}),
      ...(result.tied ? { tied: result.tied } : {}),
    };
    const mutedSaid = mutedWords(result.mutedAutomation);
    // What it did with the field history of what it masked, said before the verdict.
    // And where names it masked may stay that it does not read.
    const historyWords = [
      result.history ? historyRunSentence(result.history.objects) : '',
      namesElsewhereSaid(result),
    ]
      .filter((said) => said !== '')
      .map((said) => ` ${said}`)
      .join('');
    const inPart = result.maskedInPart ?? [];
    if (result.cancelled) {
      const whole = result.recordsNotMasked - recordsInPart(inPart);
      const left = [
        ...(whole > 0 || inPart.length === 0 ? [`${whole} still hold their values`] : []),
        ...(inPart.length > 0 ? [inPartWords(inPart)] : []),
      ].join(', and ');
      throw new StepCancelledError(
        `${who} was cancelled: it masked ${recordsMasked} in ${org}${nothingWords} ` +
          `before the stop, and ${left}; ${kept}.` +
          historyWords +
          mutedSaid,
        output,
      );
    }
    // Asked for, the masking is read again once it ended, whatever it left:
    // what it left is said with the rest.
    const verified = verify
      ? await verifyStepMasking(runners, orgId, result, context.signal)
      : undefined;
    Object.assign(output, verified?.output ?? {});
    if (context.signal?.aborted) {
      throw new StepCancelledError(
        `${who} was cancelled as it verified the masking: it masked ` +
          `${recordsMasked} in ${org}${nothingWords}; ${kept}.${historyWords}` +
          mutedSaid,
        output,
      );
    }
    const verifiedWords = verified ? ` ${verified.words}` : '';
    // Rows the org refused, or left unreached, still hold what the template
    // masks: the steps after it would go on as if the org were masked.
    if (result.recordsNotMasked > 0) {
      const unmasked = leftByTheStep(result.objects, inPart) + maskingLeftWhy(result);
      return failed(
        step,
        startTime,
        output,
        `${who} masked ${org} and did not complete: ${unmasked}; ${kept}.` +
          `${historyWords}${verifiedWords}${mutedSaid}`,
      );
    }
    const scope =
      object !== undefined
        ? where !== undefined
          ? `the ${object} rows where ${filterInWords(where)}`
          : `every ${object} row`
        : `every row of ${result.objects.map((entry) => entry.objectApiName).join(', ')}`;
    const masked = `Masked ${recordsMasked} in ${org}, ${scope}${nothingWords}; ${kept}.`;
    // A value its history still holds, or one the verification found, is
    // personal data the steps after it would take for masked; a run that
    // could not keep with its snapshot what it left, or tell whether records
    // came while it went, ended partial.
    const unsaid =
      (result.leftNotKept
        ? ' Yet that it left none could not be kept with its snapshot, whose verification says ' +
          'incomplete: this machine took no more writes.'
        : '') +
      (result.lateNotCounted ? ` Yet ${maskingUntold(result.lateNotCounted)}.` : '') +
      (result.namesNotRead
        ? ` Yet the run could not tell, in ${result.namesNotRead.join(', ')}, whom the texts it ` +
          'masked are about: names may stay in those texts, which a verification of the masking ' +
          'finds.'
        : '');
    const stillHeld = historyStillHeld(result.history);
    if (stillHeld !== undefined || verified?.fails === true || unsaid !== '') {
      return failed(
        step,
        startTime,
        output,
        `${who}: ${masked}${historyWords}` +
          (stillHeld !== undefined ? ` Yet ${stillHeld}.` : '') +
          `${unsaid}${verifiedWords}${mutedSaid}`,
      );
    }
    return completed(
      step,
      startTime,
      output,
      `${masked}${historyWords}${verifiedWords}${mutedSaid}`,
    );
  };
}

/**
 * The verification of an Anonymize step's masking, once its run ended: the
 * records it masked read again against the snapshot it took, as Verify the
 * masking reads them. Its words, whether it fails the step — a value left, a
 * record not read, a refusal —, and what goes into the step's output: the
 * attestation of it, counts and names, never a record Id, or the refusal.
 */
async function verifyStepMasking(
  runners: PipelineStepRunners,
  orgId: string,
  result: MaskingResult,
  signal: AbortSignal | undefined,
): Promise<{ words: string; fails: boolean; output: Record<string, unknown> }> {
  if (!result.snapshot) {
    return result.recordsProcessed === 0
      ? { words: 'Nothing to verify: the run masked no record.', fails: false, output: {} }
      : {
          words:
            'Yet its verification has nothing to read the records against: the run kept no snapshot.',
          fails: true,
          output: {},
        };
  }
  if (!runners.verifyMasking) {
    return {
      words: "Yet its masking was not verified: DataOps's verification is not available here.",
      fails: true,
      output: {},
    };
  }
  try {
    const verification = await runners.verifyMasking(
      { orgId, backupId: result.snapshot.operationId },
      signal,
    );
    return {
      words: verificationWords(verification),
      fails: verification.verdict !== 'clean',
      output: { verification: attestationOf(verification) },
    };
  } catch (err: unknown) {
    const code = refusalCode(err);
    const message = extractErrorMessage(err);
    return {
      words: `Yet its verification was refused${code !== undefined ? ` (${code})` : ''}: ${message}`,
      fails: true,
      output: { verifyRefused: { ...(code !== undefined ? { code } : {}), message } },
    };
  }
}

function checkCheckpoint(runners: PipelineStepRunners): StepCheck {
  return (step) => {
    const who = `Checkpoint step "${step.name}"`;
    if (!runners.takeCheckpoint) {
      return `${who} cannot run here: Checkpoints are not available in this window.`;
    }
    const config = step.config ?? {};
    const problem = orgProblem(runners, who, config['orgId'], 'the org it takes');
    if (problem) return problem;
    const orgId = String(config['orgId']);
    if ((runners.orgTier?.(orgId) ?? 'production') === 'production') {
      return (
        `${who} names ${runners.orgName(orgId) ?? orgId}, a production org or one SandForge ` +
        'cannot tell is not: SandForge takes no checkpoint of one.'
      );
    }
    const parsed = pipelineCheckpointStepConfigSchema.safeParse(config);
    if (!parsed.success) return `${who} does not read (${firstIssue(parsed.error)}).`;
    return undefined;
  };
}

/** How many bytes, in the unit a person reads them in. */
function sizeOf(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function checkpointHandler(runners: PipelineStepRunners): StepHandler {
  return async (step: PipelineStep, context: StepContext) => {
    const startTime = new Date().toISOString();
    const who = `Checkpoint step "${step.name}"`;
    if (!runners.takeCheckpoint) {
      throw new Error(`${who} cannot run here: Checkpoints are not available in this window.`);
    }
    const config = pipelineCheckpointStepConfigSchema.parse(step.config);
    const org = runners.orgName(config.orgId) ?? config.orgId;
    let taken: CheckpointPipelineTakeOutcome;
    try {
      taken = await runners.takeCheckpoint(
        {
          config,
          origin: {
            pipeline: pipelineNameOf(context),
            step: step.name,
            trigger: runners.trigger ?? 'manual',
          },
        },
        context.signal,
      );
    } catch (err: unknown) {
      if (!(err instanceof CheckpointStepRefused)) throw err;
      return failed(step, startTime, { orgId: config.orgId, code: err.code }, err.message);
    }
    const moved = taken.movedWhileTaken;
    const movedCount = moved.changed + moved.deleted + moved.created;
    return completed(
      step,
      startTime,
      {
        orgId: config.orgId,
        operationId: taken.operationId,
        checkpointId: taken.checkpointId,
        name: taken.name,
        records: taken.records,
        objects: taken.objects,
        bytes: taken.bytes,
        movedWhileTaken: moved,
      },
      `Took the checkpoint '${taken.name}' of ${org}: ${counted(taken.records, 'record')} of ` +
        `${counted(taken.objects, 'object')}, ${sizeOf(taken.bytes)} on this machine, ` +
        (config.keepDays === 0
          ? 'kept until it is deleted'
          : `kept ${counted(config.keepDays, 'day')}`) +
        (movedCount > 0 ? `; ${counted(movedCount, 'record')} changed while it was taken.` : '.'),
    );
  };
}

/**
 * Why a checkpoint a Rewind step names cannot be rewound to, as a clause that
 * goes on from its name. One of a sandbox refreshed since, or of a scratch org
 * expired, no longer rewinds its org, and is still exported and replayed in
 * another: the step said it could only be deleted.
 */
const CHECKPOINT_UNUSABLE: Readonly<Record<CheckpointInvalidReason, string>> = {
  damaged: 'whose file cannot be read: it can only be deleted',
  taking: 'whose take is under way or never ended',
  failed: 'whose take failed: it can only be deleted',
  refreshed:
    'of the org a sandbox was before its refresh: the sandbox is another org now, which the ' +
    'checkpoint no longer rewinds; exported, it is still replayed in another org. Take a ' +
    'checkpoint of the sandbox again, and choose it',
  scratchExpired:
    'of a scratch org that has expired, which it no longer rewinds; exported, it is still ' +
    'replayed in another org',
};

/**
 * Why the checkpoint a Rewind step names cannot be rewound to, as read from
 * this machine before the run, or undefined when it can — or was not read,
 * which leaves it to the run.
 */
function checkpointProblem(
  runners: PipelineStepRunners,
  who: string,
  orgId: string,
  checkpointId: string,
): { why: NonNullable<PipelineRewindStepInfo['why']>; problem: string } | undefined {
  const kept = runners.checkpointKept?.(checkpointId);
  if (kept === undefined) return undefined;
  if (!kept.kept) {
    return {
      why: 'missing',
      problem:
        `${who} rewinds to the checkpoint ${checkpointId}, which is not kept on this machine: ` +
        'it was deleted or expired, or the pipeline came from another machine. Take a ' +
        'checkpoint here, choose it, and confirm the step again.',
    };
  }
  const named = kept.name !== undefined ? `'${kept.name}'` : checkpointId;
  if (!kept.valid) {
    const why = kept.why ?? 'damaged';
    return {
      why,
      problem: `${who} rewinds to the checkpoint ${named}, ${CHECKPOINT_UNUSABLE[why]}.`,
    };
  }
  const ids = runners.organizationIdsOf?.(orgId) ?? [];
  if (
    kept.organizationId !== undefined &&
    !ids.some((id) => sameOrganization(id, kept.organizationId))
  ) {
    return {
      why: 'otherOrg',
      problem:
        `${who} rewinds ${runners.orgName(orgId) ?? orgId} to the checkpoint ${named}, which ` +
        'was taken of another org.',
    };
  }
  return undefined;
}

function checkRewind(runners: PipelineStepRunners): StepCheck {
  return (step) => {
    const who = `Rewind step "${step.name}"`;
    if (!runners.rewind || !runners.rewindGrant) {
      return `${who} cannot run here: Checkpoints are not available in this window.`;
    }
    const config = step.config ?? {};
    const problem = orgProblem(runners, who, config['orgId'], 'the org it rewinds');
    if (problem) return problem;
    const orgId = String(config['orgId']);
    if ((runners.orgTier?.(orgId) ?? 'production') === 'production') {
      return (
        `${who} writes to ${runners.orgName(orgId) ?? orgId}, a production org or one SandForge ` +
        'cannot tell is not: SandForge rewinds none.'
      );
    }
    const parsed = pipelineRewindStepConfigSchema.safeParse(config);
    if (!parsed.success) return `${who} does not read (${firstIssue(parsed.error)}).`;
    const retries = retriesProblem(
      step,
      who,
      'a second try would read the org after the first one wrote, with nobody to read its preview',
    );
    if (retries) return retries;
    // Kept on this machine for the configuration the run holds: an edit not
    // saved, or saved since the confirmation, is no confirmed rewind.
    const granted = runners.rewindGrant(runners.pipelineId ?? '', step);
    if ('refusal' in granted) return grantRefusalWords(step.name, granted.refusal);
    return checkpointProblem(runners, who, orgId, parsed.data.checkpointId)?.problem;
  };
}

/** How many records a rewind wrote, by what it did to them. */
function rewound(result: RewindResult): {
  deleted: number;
  gaveBack: number;
  broughtBack: number;
  madeAgain: number;
} {
  return {
    deleted: result.deleted.reduce((sum, object) => sum + object.deleted, 0),
    gaveBack: result.restored.reduce(
      (sum, object) => sum + object.restored + (object.restoredWithout ?? 0),
      0,
    ),
    broughtBack: result.undeleted.reduce((sum, object) => sum + object.undeleted, 0),
    madeAgain: (result.recreated ?? []).reduce((sum, object) => sum + object.created, 0),
  };
}

/** What a rewind did, in the words of its result. */
function rewoundWords(result: RewindResult): string {
  const done = rewound(result);
  return (
    `${done.deleted} deleted, ${done.gaveBack} given their values back, ` +
    `${done.broughtBack} brought back from the recycle bin` +
    (done.madeAgain > 0 ? `, ${done.madeAgain} made again with new Ids` : '')
  );
}

/**
 * Why a rewind kept the records it left as they are, in its own words, each
 * reason once with the records it holds for: the count alone said they still
 * differ, and not what to do. A refusal's words are the org's, which may
 * quote a value, and are left to the rewind's own result.
 */
function keptWords(residual: RewindResult['residual']): string {
  const byReason = new Map<string, string[]>();
  for (const { objectApiName, reason, count, message } of residual) {
    if (reason !== 'kept' || message === undefined) continue;
    const said = byReason.get(message) ?? [];
    said.push(`${objectApiName} (${count})`);
    byReason.set(message, said);
  }
  return [...byReason].map(([message, objects]) => ` ${objects.join(', ')}: ${message}`).join('');
}

/** What someone changed in the second before a rewind wrote it, which nothing else says is lost. */
function writtenOverWords(writtenOver: RewindResult['writtenOver']): string {
  const over = (writtenOver ?? []).reduce((sum, { count }) => sum + count, 0);
  return over > 0
    ? `, and what someone changed on ${counted(over, 'record')} in the second before the rewind ` +
        'wrote them may have been written over'
    : '';
}

/** Until when Undo, on the Checkpoints page, takes a rewind back, as a clause. */
function undoWords(result: RewindResult): string {
  return result.undo
    ? `Undo on the Checkpoints page reverses it until ${result.undo.until}`
    : 'it wrote nothing Undo would reverse';
}

function rewindHandler(runners: PipelineStepRunners): StepHandler {
  return async (step: PipelineStep, context: StepContext) => {
    const startTime = new Date().toISOString();
    const who = `Rewind step "${step.name}"`;
    if (!runners.rewind || !runners.rewindGrant) {
      throw new Error(`${who} cannot run here: Checkpoints are not available in this window.`);
    }
    const config = pipelineRewindStepConfigSchema.parse(step.config);
    // Read again here: the confirmation can be taken back, by a save in
    // another window, while the steps before this one run.
    const granted = runners.rewindGrant(context.pipelineId, step);
    if ('refusal' in granted) {
      return failed(
        step,
        startTime,
        { orgId: config.orgId, checkpointId: config.checkpointId, code: 'NOT_CONFIRMED' },
        grantRefusalWords(step.name, granted.refusal),
      );
    }
    const org = runners.orgName(config.orgId) ?? config.orgId;
    // What it assigned, silenced and left running, and whether it was taken back.
    const mutedWords = (muted: MutedAutomation | undefined): string =>
      muted
        ? ` ${muteLines(muted, org)
            .map((line) => line.trim())
            .join('; ')}.`
        : '';
    let outcome: CheckpointPipelineRewindOutcome;
    try {
      outcome = await runners.rewind(
        {
          config,
          grant: granted.grant,
          origin: {
            pipeline: pipelineNameOf(context),
            step: step.name,
            trigger: runners.trigger ?? 'manual',
          },
        },
        context.signal,
      );
    } catch (err: unknown) {
      // What its mute assigned, and whether it was taken back, said as every
      // other ending says it: of a deletion nobody could be asked about once
      // the rewind wrote, of a refusal or an error that came under the lease.
      const muted =
        (err instanceof CheckpointStepRefused ? err.result?.mutedAutomation : undefined) ??
        mutedOfError(err);
      if (!(err instanceof CheckpointStepRefused)) {
        if (!muted || err instanceof StepCancelledError) throw err;
        return failed(
          step,
          startTime,
          { orgId: config.orgId, checkpointId: config.checkpointId, mutedAutomation: muted },
          `${extractErrorMessage(err).replace(/\.$/, '')}.${mutedWords(muted)}`,
        );
      }
      return failed(
        step,
        startTime,
        {
          orgId: config.orgId,
          checkpointId: config.checkpointId,
          code: err.code,
          // Every other refusal, each with its code, as the page's rewind is answered.
          ...(err.alsoRefused.length > 0 ? { alsoRefused: [...err.alsoRefused] } : {}),
          ...(err.result ? { status: err.result.status, ...rewound(err.result) } : {}),
          ...(muted ? { mutedAutomation: muted } : {}),
        },
        `${err.message}${mutedWords(muted)}`,
      );
    }
    const { result } = outcome;
    const left = result.residual.reduce((sum, residual) => sum + residual.count, 0);
    const output: Record<string, unknown> = {
      orgId: config.orgId,
      checkpointId: outcome.checkpointId,
      operationId: outcome.operationId,
      rewindId: result.rewindId,
      status: result.status,
      ...rewound(result),
      residual: left,
      ...(result.undo ? { undoUntil: result.undo.until } : {}),
      apiRequests: result.apiRequests.used,
      ...(result.mutedAutomation ? { mutedAutomation: result.mutedAutomation } : {}),
    };
    const mutedSaid = mutedWords(result.mutedAutomation);
    if (result.status === 'cancelled') {
      throw new StepCancelledError(
        `${who} was stopped part way in ${org}: ${rewoundWords(result)}; ${undoWords(result)}.${mutedSaid}`,
        output,
      );
    }
    if (result.status !== 'success') {
      return failed(
        step,
        startTime,
        output,
        `${who} rewound ${org} and did not complete (${result.status}): ${rewoundWords(result)}; ` +
          `${counted(left, 'record')} still ${left === 1 ? 'differs' : 'differ'} from the checkpoint` +
          (result.unread && result.unread.length > 0
            ? `, and ${result.unread.map((unread) => unread.objectApiName).join(', ')} could not be read`
            : '') +
          writtenOverWords(result.writtenOver) +
          `; ${undoWords(result)}.${keptWords(result.residual)}${mutedSaid}`,
      );
    }
    return completed(
      step,
      startTime,
      output,
      `Rewound ${org} to the checkpoint ${outcome.checkpointId}: ${rewoundWords(result)}, with ` +
        `${counted(result.apiRequests.used, 'API request')}; ${undoWords(result)}.${mutedSaid}`,
    );
  };
}

/**
 * A Rewind step of a saved pipeline as the extension sees it on this
 * machine: whether its checkpoint can be rewound to, and the confirmation
 * kept for it, with whether it was given for the configuration as saved.
 * @param checkpoint - Its checkpoint as read from this machine; undefined
 *   when its configuration names none that reads
 * @param kept - The confirmation kept for it, if one is
 */
export function rewindStepInfo(
  runners: PipelineStepRunners,
  step: Pick<PipelineStep, 'id' | 'config'>,
  checkpoint: RewindCheckpoint | undefined,
  kept: { grantedAt: string; matches: boolean } | undefined,
): PipelineRewindStepInfo {
  const granted = kept ? { granted: { at: kept.grantedAt, digestMatches: kept.matches } } : {};
  const parsed = pipelineRewindStepConfigSchema.safeParse(step.config ?? {});
  if (!parsed.success) return { stepId: step.id, valid: false, why: 'config', ...granted };
  const { orgId, checkpointId } = parsed.data;
  const problem = checkpointProblem(
    { ...runners, checkpointKept: () => checkpoint },
    'The step',
    orgId,
    checkpointId,
  );
  return {
    stepId: step.id,
    checkpointId,
    valid: problem === undefined,
    ...(problem ? { why: problem.why } : {}),
    ...granted,
  };
}

/**
 * Give `executor` the Backup, Compare, Pre-check, Notification, Approval,
 * Sync, Seed, Anonymize, Checkpoint and Rewind steps, each with the check
 * that reads its configuration before the run.
 * @param executor - The step executor of one run
 * @param runners - The flows the steps run on
 */
export function registerPipelineSteps(executor: StepExecutor, runners: PipelineStepRunners): void {
  executor.registerHandler('backup', backupHandler(runners), checkBackup(runners));
  executor.registerHandler('compare', compareHandler(runners), checkCompare(runners));
  executor.registerHandler('precheck', precheckHandler(runners), checkPrecheck(runners));
  executor.registerHandler(
    'notification',
    notificationHandler(runners),
    checkNotification(runners),
  );
  executor.registerHandler('approval', approvalHandler(runners), checkApproval(runners));
  executor.registerHandler('sync', syncHandler(runners), checkSync(runners));
  executor.registerHandler('seed', seedHandler(runners), checkSeed(runners));
  executor.registerHandler('anonymize', anonymizeHandler(runners), checkAnonymize(runners));
  executor.registerHandler('checkpoint', checkpointHandler(runners), checkCheckpoint(runners));
  executor.registerHandler('rewind', rewindHandler(runners), checkRewind(runners));
}

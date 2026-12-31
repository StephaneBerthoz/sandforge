import type { UUID, ISODateString } from './common.types.js';
import type { CheckpointInvalidReason } from './checkpoint.types.js';

/** Pipeline run status */
export type PipelineRunStatus =
  | 'idle'
  | 'queued'
  | 'running'
  | 'completed'
  | 'completed_with_warnings'
  | 'failed'
  | 'cancelled';

/**
 * Pipeline step type — the building blocks of a pipeline. A Checkpoint step
 * takes a checkpoint of an org; a Rewind step puts an org back to a
 * checkpoint kept on this machine, once a person has confirmed its
 * configuration by typing the org's alias.
 */
export type PipelineStepType =
  | 'seed'
  | 'sync'
  | 'backup'
  | 'restore'
  | 'anonymize'
  | 'delete'
  | 'checkpoint'
  | 'rewind'
  | 'compare'
  | 'precheck'
  | 'notification'
  | 'approval'
  | 'delay'
  | 'condition';

/**
 * Step types earlier releases offered and SandForge no longer has. None of
 * them ever ran: a Script, Loop or Parallel step was refused before its
 * pipeline started, release after release. A pipeline saved with one still
 * reads — the step is shown, marked as no longer supported — and is refused
 * before it starts, naming the step.
 */
export type RetiredPipelineStepType = 'script' | 'loop' | 'parallel';

/**
 * How an Approval step ended: a person approved or rejected it, nobody
 * answered within its time, or its run was cancelled while it waited.
 */
export type PipelineApprovalDecision = 'approved' | 'rejected' | 'timedOut' | 'cancelled';

/**
 * Where a person answered an Approval step: the VS Code notification, the
 * Automation page, the terminal a command-line run asked in (`terminal`), or
 * the command line itself, answered ahead by `--approve "<step>"`
 * (`commandLine`).
 */
export type PipelineApprovalChannel = 'notification' | 'page' | 'terminal' | 'commandLine';

/** Who answered an Approval step, when, and how: what the run history and the audit trail keep. */
export interface PipelineApprovalRecord {
  decision: PipelineApprovalDecision;
  /** Where the answer was given; absent when nobody answered. */
  via?: PipelineApprovalChannel;
  /** When the step was answered, or gave up waiting. */
  at: ISODateString;
  /**
   * Who answered: the account the VS Code window, or the command line, runs
   * under, as a short hash (`sha256:` and twelve hex characters), never the
   * account name itself. Absent when nobody answered, or when the account
   * could not be read.
   */
  by?: string;
}

/**
 * A saved Sync configuration as a pipeline's Sync step sees it: whether Sync
 * can run it as it is stored, the orgs it names, and what Production Guard
 * does with a run of it — before anyone is asked.
 */
export interface PipelineSyncConfigInfo {
  id: string;
  name: string;
  /** Whether the stored configuration reads as one Sync can run. */
  valid: boolean;
  sourceOrgId?: string;
  targetOrgId?: string;
  /**
   * What Production Guard does with a run of it: lets it through, asks a
   * person first (a production org, a sandbox marked Staging), or refuses it
   * whatever anyone answers. Absent for a configuration that does not read.
   */
  guard?: 'allowed' | 'asks' | 'refused';
  /** What a run of it deletes in its target; absent when it deletes nothing. */
  deletes?: PipelineSyncDeletes;
}

/** What a run of a Sync configuration deletes in its target, by either way it has, or both. */
export interface PipelineSyncDeletes {
  /** What was deleted in its source: a delta run that carries the deletions over. */
  carried?: true;
  /** The objects of which it deletes the records that hold the ids read in the source. */
  byId?: string[];
}

/**
 * A Seed template as a pipeline's Seed step sees it: one the Seed page saved,
 * or one SandForge ships (`prebuilt-*`), whether it reads as a run of the page
 * is read, and whether it holds an AI rule, which a pipeline refuses: such a
 * rule sends field names to Anthropic on each run, with nobody there to see it.
 */
export interface PipelineSeedTemplateInfo {
  id: string;
  name: string;
  /** Whether SandForge ships it, rather than the Seed page having saved it. */
  builtIn: boolean;
  /** Whether it reads as one a seed can run, offline: its payload, then the Seed validator. */
  valid: boolean;
  /** Whether a rule of it is an AI rule. */
  usesAi: boolean;
}

/**
 * A masking template as a pipeline's Anonymize step sees it: one DataOps
 * ships (`tpl-*`), or one the DataOps page saved, and the objects its rules
 * name, which a masking run of it writes to unless the step names one.
 */
export interface PipelineMaskingTemplateInfo {
  id: string;
  name: string;
  /** Whether DataOps ships it, rather than the DataOps page having saved it. */
  builtIn: boolean;
  /** The objects its rules name, by API name. */
  objects: string[];
}

/**
 * Why a Rewind step's saved configuration cannot rewind, as the extension
 * reads it on this machine: its configuration does not read (`config`), its
 * checkpoint is not kept here (`missing`: deleted, expired, or the pipeline
 * came from another machine), the checkpoint is of another org than the one
 * the step names (`otherOrg`), or it is kept and can no longer be rewound to
 * ({@link CheckpointInvalidReason}).
 */
export type PipelineRewindStepInvalidReason =
  | 'config'
  | 'missing'
  | 'otherOrg'
  | CheckpointInvalidReason;

/**
 * A Rewind step of a saved pipeline as the extension sees it on this machine:
 * whether the checkpoint it names can be rewound to, and whether a person
 * confirmed it by typing the org's alias. The confirmation is kept on this
 * machine beside the pipeline, never in it: a pipeline imported, installed
 * from the Marketplace or drafted by the AI arrives unconfirmed.
 */
export interface PipelineRewindStepInfo {
  stepId: string;
  /** The checkpoint its saved configuration names; absent when the configuration does not read. */
  checkpointId?: string;
  /** Whether the step could rewind as saved, its confirmation aside. */
  valid: boolean;
  /** Why it could not, when it could not. */
  why?: PipelineRewindStepInvalidReason;
  /**
   * The confirmation kept for it, when one is: when it was given, and whether
   * it was given for the configuration saved now (`rewindGrantDigest`). One
   * that no longer matches does not let the step run.
   */
  granted?: { at: ISODateString; digestMatches: boolean };
}

/** Trigger type for automated pipeline execution */
export type TriggerType =
  | 'manual'
  | 'schedule'
  | 'event'
  | 'webhook'
  | 'sandbox_refresh'
  | 'deployment_complete';

/** Condition operator for conditional routing */
export type ConditionOperator =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'contains'
  | 'not_contains'
  | 'matches'
  | 'is_empty'
  | 'is_not_empty';

/** Pipeline definition — the configuration */
export interface PipelineDefinition {
  id: UUID;
  name: string;
  description: string;
  version: number;
  steps: PipelineStep[];
  triggers: PipelineTrigger[];
  variables: PipelineVariable[];
  tags: string[];
  createdAt: ISODateString;
  updatedAt: ISODateString;
  /**
   * Set when its schedule was handed over to a launcher at export: the
   * editor's schedule triggers are then off, and the page says who starts
   * the pipeline instead, since when, and from which file.
   */
  runsOutside?: PipelineRunsOutside;
}

/**
 * What starts a pipeline whose schedule was handed over at export: cron
 * with the bash launcher, Task Scheduler with the PowerShell one, or a
 * GitHub Actions workflow.
 */
export type PipelineOutsideRunner = 'cron' | 'taskScheduler' | 'githubActions';

/** A pipeline started outside the editor since an export (see {@link PipelineDefinition.runsOutside}). */
export interface PipelineRunsOutside {
  /** When the schedule was handed over. */
  since: ISODateString;
  runner: PipelineOutsideRunner;
  /** The pipeline file's name, without its folder: a path would carry the account's home folder. */
  file: string;
  /**
   * The digest of the file exported (`SandforgePipelineFile.digest`): a save
   * that changes what an export would write no longer matches it, and the
   * page says the file lacks the change.
   */
  digest: string;
}

/** Pipeline step definition */
export interface PipelineStep {
  id: UUID;
  name: string;
  type: PipelineStepType;
  config: Record<string, unknown>;
  continueOnError: boolean;
  timeout?: number;
  retries?: number;
  condition?: PipelineCondition;
  onSuccess?: UUID;
  onFailure?: UUID;
}

/** Pipeline trigger definition */
export interface PipelineTrigger {
  id: UUID;
  type: TriggerType;
  enabled: boolean;
  config: TriggerConfig;
}

/** Trigger configuration — varies by type */
export interface TriggerConfig {
  cron?: string;
  timezone?: string;
  eventType?: string;
  webhookSecret?: string;
  orgId?: string;
}

/** Pipeline variable */
export interface PipelineVariable {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'secret';
  defaultValue?: string;
  required: boolean;
  description: string;
}

/** Conditional routing rule */
export interface PipelineCondition {
  field: string;
  operator: ConditionOperator;
  value: string | number | boolean;
  logicalGroup?: 'and' | 'or';
}

/** Pipeline execution run */
export interface PipelineRun {
  id: UUID;
  pipelineId: UUID;
  pipelineName: string;
  status: PipelineRunStatus;
  triggeredBy: TriggerType;
  stepResults: PipelineStepResult[];
  variables: Record<string, string>;
  startTime: ISODateString;
  endTime?: ISODateString;
  duration?: number;
  error?: string;
}

/** Pipeline step result */
export interface PipelineStepResult {
  stepId: UUID;
  stepName: string;
  stepType: PipelineStepType;
  /**
   * `stopped`: a person stopped the step, or the run it belongs to, before it
   * finished — a Cancel, on the page or in Live Operations, or the work it
   * started cancelled from there, a Backup's snapshot. It is no failure: it
   * was not tried again, its run ends cancelled, and `error` says what the
   * stop left. A step's own timeout is a failure.
   */
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped' | 'stopped';
  output?: Record<string, unknown>;
  /**
   * What the step did, in one sentence: the records a backup took, the
   * differences a comparison found. Written by the host in English, like
   * `error`, for the run history and the execution view.
   */
  summary?: string;
  error?: string;
  /** For an Approval step: who answered it, when, and how — or that nobody did. */
  approval?: PipelineApprovalRecord;
  startTime?: ISODateString;
  endTime?: ISODateString;
  duration?: number;
}

/** One step of a finished run, as the run history keeps it. */
export interface PipelineHistoryStep {
  stepName: string;
  stepType: PipelineStepType;
  status: PipelineStepResult['status'];
  /** How long the step ran, in milliseconds; absent for a step that did not run. */
  duration?: number;
  /** What the step did (see {@link PipelineStepResult.summary}). */
  summary?: string;
  /** Why the step failed, or what its stop left. */
  error?: string;
  /** For an Approval step: who answered it, when, and how (see {@link PipelineStepResult.approval}). */
  approval?: PipelineApprovalRecord;
}

/**
 * The status of a history entry: how a run ended, or `missed` for a start a
 * trigger owed and did not make (see {@link PipelineMissedStart}). No run is
 * ever missed; only the history records one.
 */
export type PipelineHistoryStatus = PipelineRunStatus | 'missed';

/**
 * Why a trigger fired and no run started:
 *
 * - `closed`: the schedule fell due while VS Code was closed.
 * - `asleep`: it fell due while VS Code could not check it — the computer
 *   asleep, the extension host held up — and the check came too late.
 * - `busy`: a run of the same pipeline was still going.
 * - `cannotRun`: a sandbox was refreshed, or a schedule fell due, and a step of
 *   the pipeline cannot run.
 *
 * None of them is started late: a missed start is reported, never replayed.
 */
export type PipelineMissedReason = 'closed' | 'asleep' | 'busy' | 'cannotRun';

/** A start a trigger owed and did not make, as the history keeps it. */
export interface PipelineMissedStart {
  reason: PipelineMissedReason;
  /**
   * How many starts were missed for this reason. The entry's `startTime` is
   * when the first of them fell due.
   */
  count: number;
  /** Whether more fell due than `count` says: a long absence is counted up to a bound. */
  atLeast?: boolean;
  /** When the last of them fell due, when there was more than one. */
  lastDueAt?: ISODateString;
  /** For `busy`: when the run that was still going had started. */
  busySince?: ISODateString;
  /** For `cannotRun`: why the pipeline cannot run, in the host's words (English). */
  detail?: string;
}

/** Pipeline history entry */
export interface PipelineHistoryEntry {
  runId: UUID;
  pipelineId: UUID;
  pipelineName: string;
  status: PipelineHistoryStatus;
  triggeredBy: TriggerType;
  /** When the run started — for a `missed` entry, when the start fell due. */
  startTime: ISODateString;
  duration: number;
  stepCount: number;
  errorCount: number;
  /**
   * Each step of the run, in order, with what it did. Absent from the entries
   * written before steps that read an org could run.
   */
  steps?: PipelineHistoryStep[];
  /** Why no run started, on a `missed` entry. */
  missed?: PipelineMissedStart;
  /**
   * Where the run ran: in the editor, or by the command line on this machine
   * (`sandforge pipeline run`), whose history the editor reads beside its
   * own. Absent from the entries the editor wrote before the command line
   * ran pipelines: they ran in the editor.
   */
  ranFrom?: PipelineRunOrigin;
}

/** Where a pipeline run ran: in the editor, or by the command line. */
export type PipelineRunOrigin = 'editor' | 'commandLine';

/**
 * Why a schedule or sandbox refresh trigger starts nothing:
 *
 * - `disabled`: it is switched off.
 * - `noCron`, `badCron`, `badTimezone`, `noNextRun`: its schedule gives no
 *   time — no expression, one that does not parse, a time zone that does not
 *   exist, or an expression no date of the coming year matches.
 * - `noSandbox`, `unknownSandbox`, `notSandbox`: it names no sandbox, one
 *   SandForge does not know, or an org that is not a sandbox.
 * - `cannotRun`: a step of the pipeline cannot run in a pipeline.
 * - `stopped`: nothing watches triggers in this host (the extension's
 *   trigger scheduler was not started).
 */
export type PipelineTriggerIdleReason =
  | 'disabled'
  | 'noCron'
  | 'badCron'
  | 'badTimezone'
  | 'noNextRun'
  | 'noSandbox'
  | 'unknownSandbox'
  | 'notSandbox'
  | 'cannotRun'
  | 'stopped';

/**
 * What a saved schedule or sandbox refresh trigger will do, as the extension
 * sees it. The page reads it for the saved pipeline: an edit on the canvas
 * changes nothing until it is saved.
 */
export interface PipelineTriggerStatus {
  pipelineId: UUID;
  triggerId: UUID;
  type: 'schedule' | 'sandbox_refresh';
  /** Whether the trigger starts runs. */
  armed: boolean;
  /** Why it starts nothing, when it is not armed. */
  idle?: PipelineTriggerIdleReason;
  /**
   * What lies behind `idle`, in the host's words (English): the cron parser's
   * message, or why a step cannot run.
   */
  detail?: string;
  /** When its schedule next starts the pipeline (an armed schedule trigger). */
  nextRunAt?: ISODateString;
  /** The time zone its schedule is read in: its own, or the extension host's. */
  timezone?: string;
  /** When it last fired, and whether a run started then. */
  lastFiredAt?: ISODateString;
  lastOutcome?: 'started' | 'missed';
}

import type { BaseMessage } from './base.messages.js';
import type { PipelineExportOutcome, PipelineOutsideStatus } from '../pipelineExport.types.js';
import type {
  PipelineMaskingTemplateInfo,
  PipelineRewindStepInfo,
  PipelineRewindStepInvalidReason,
  PipelineSeedTemplateInfo,
  PipelineSyncConfigInfo,
  PipelineTriggerStatus,
} from '../automation.types.js';

/**
 * Response for `pipeline:execute` — the pipeline execution
 * result bag (`{ status, stepResults, ... }`). No shared TS mirror of the
 * orchestrator result exists yet; the webview consumes it as
 * `Record<string, unknown>` (useAutomationPageData).
 */
export interface PipelineRunResponse extends BaseMessage {
  type: 'pipeline:run:response';
  payload: Record<string, unknown>;
}

/**
 * One step of a running pipeline, as it starts and as it ends, so the page's
 * execution view follows the run rather than showing every step pending until
 * the answer arrives. `operationId` is the id of the `pipeline:execute`
 * request that started the run.
 */
export interface PipelineStepUpdate extends BaseMessage {
  type: 'pipeline:step';
  payload: {
    operationId: string;
    stepId: string;
    status: 'running' | 'completed' | 'failed' | 'skipped' | 'stopped';
    /** How long the step ran, in milliseconds, once it has ended. */
    duration?: number;
    /** What the step did (see `PipelineStepResult.summary`). */
    summary?: string;
    /** Why the step failed, or what its stop left. */
    error?: string;
    /**
     * Set while an Approval step waits for an answer: the message it asks
     * with, and when it stops waiting. The page offers Approve and Reject
     * beside the step, as the VS Code notification does.
     */
    approval?: { message?: string; expiresAt: string };
  };
}

/**
 * The page's answer to an Approval step of the run it started, as Approve or
 * Reject beside the step. The first answer — this one or the notification's —
 * is the step's; one that comes after it changes nothing. No reply: the step's
 * end arrives on `pipeline:step`.
 */
export interface PipelineApprovalAnswerRequest extends BaseMessage {
  type: 'pipeline:approval';
  payload: { operationId: string; stepId: string; decision: 'approved' | 'rejected' };
}

/** The saved Sync configurations a pipeline's Sync step can run. */
export interface PipelineSyncConfigsRequest extends BaseMessage {
  type: 'pipeline:sync-configs';
}

/**
 * Each saved Sync configuration, with whether it reads and what Production
 * Guard does with a run of it — what the page checks a Sync step against
 * before Run, as the extension does before the run.
 */
export interface PipelineSyncConfigsResponse extends BaseMessage {
  type: 'pipeline:sync-configs:response';
  payload: { configs: PipelineSyncConfigInfo[] };
}

/** The Seed templates a pipeline's Seed step can run: those the Seed page saved, and those SandForge ships. */
export interface PipelineSeedTemplatesRequest extends BaseMessage {
  type: 'pipeline:seed-templates';
}

/**
 * Each Seed template, with whether it reads and whether it holds an AI rule —
 * what the page checks a Seed step against before Run, as the extension does
 * before the run.
 */
export interface PipelineSeedTemplatesResponse extends BaseMessage {
  type: 'pipeline:seed-templates:response';
  payload: { templates: PipelineSeedTemplateInfo[] };
}

/** The masking templates a pipeline's Anonymize step can run: those DataOps ships, and those its page saved. */
export interface PipelineMaskingTemplatesRequest extends BaseMessage {
  type: 'pipeline:masking-templates';
}

/** Each masking template, with the objects its rules name: what an Anonymize step offers to pick from. */
export interface PipelineMaskingTemplatesResponse extends BaseMessage {
  type: 'pipeline:masking-templates:response';
  payload: { templates: PipelineMaskingTemplateInfo[] };
}

/**
 * The Rewind steps of a saved pipeline, as the extension reads them on this
 * machine: whether each can rewind, and whether it is confirmed for its
 * configuration as saved. Asked again once the pipeline is saved: an edit on
 * the canvas changes nothing until then.
 */
export interface PipelineRewindStepsRequest extends BaseMessage {
  type: 'pipeline:rewind-steps';
  payload: { pipelineId: string };
}

/** The saved pipeline's Rewind steps, in pipeline order; none for a pipeline that is not saved. */
export interface PipelineRewindStepsResponse extends BaseMessage {
  type: 'pipeline:rewind-steps:response';
  payload: { pipelineId: string; steps: PipelineRewindStepInfo[] };
}

/**
 * Confirm a Rewind step of a saved pipeline, as the person typed it below its
 * preview: the org's alias, or its username when it has none. The extension
 * reads the step from the pipeline as saved, never from the page, compares
 * `typed` to the org it names character for character, checks the checkpoint
 * is kept here, valid and of that org, and keeps the confirmation on this
 * machine, bound to the step's configuration (`rewindGrantDigest`): saving a
 * change to it voids the confirmation, and changing it back does not bring
 * it back.
 */
export interface PipelineRewindGrantRequest extends BaseMessage {
  type: 'pipeline:rewind-grant';
  payload: { pipelineId: string; stepId: string; typed: string };
}

/**
 * Why a Rewind step's confirmation was not kept, as a code the page words in
 * the reader's language:
 *
 * - `NOT_SAVED`: the saved pipeline holds no Rewind step of that id — the
 *   page shows a pipeline or a step not saved yet, or one deleted since;
 * - `CONFIG_INVALID`: the saved step's configuration does not read
 *   (`pipelineRewindStepConfigSchema`); `reason` is its first issue;
 * - `ORG_UNKNOWN`: the org it names is not registered here;
 * - `CHECKPOINT_INVALID`: its checkpoint cannot be rewound to here; `why`
 *   says which way (`PipelineRewindStepInvalidReason`);
 * - `TYPED_MISMATCH`: what was typed is not the org's alias, or its username
 *   when it has none, character for character.
 */
export type PipelineRewindGrantRefusal =
  | 'NOT_SAVED'
  | 'CONFIG_INVALID'
  | 'ORG_UNKNOWN'
  | 'CHECKPOINT_INVALID'
  | 'TYPED_MISMATCH';

/** The step as it stands once confirmed, or why its confirmation was not kept: nothing kept then. */
export interface PipelineRewindGrantResponse extends BaseMessage {
  type: 'pipeline:rewind-grant:response';
  payload:
    | { granted: true; pipelineId: string; stepId: string; step: PipelineRewindStepInfo }
    | {
        granted: false;
        pipelineId: string;
        stepId: string;
        code: PipelineRewindGrantRefusal;
        /** With `CHECKPOINT_INVALID`: why the checkpoint cannot be rewound to. */
        why?: PipelineRewindStepInvalidReason;
        /** With `CONFIG_INVALID`: the schema's first issue. */
        reason?: string;
      };
}

/**
 * Take back a Rewind step's confirmation: the step no longer runs until a
 * person confirms it again. Nothing else of the pipeline changes.
 */
export interface PipelineRewindRevokeRequest extends BaseMessage {
  type: 'pipeline:rewind-revoke';
  payload: { pipelineId: string; stepId: string };
}

/** Whether a confirmation was kept for the step, and is no longer. */
export interface PipelineRewindRevokeResponse extends BaseMessage {
  type: 'pipeline:rewind-revoke:response';
  payload: { pipelineId: string; stepId: string; revoked: boolean };
}

/** Error response for pipeline operations (emitted via sendHandlerError). */
export interface PipelineErrorResponse extends BaseMessage {
  type: 'pipeline:error';
  payload: { message: string; code: string; retryable: boolean };
}

/** Pipeline templates */
export interface PipelineTemplatesRequest extends BaseMessage {
  type: 'pipeline:templates';
}

/** Response containing available pipeline templates */
export interface PipelineTemplatesResponse extends BaseMessage {
  type: 'pipeline:templates:response';
  payload: {
    templates: ReadonlyArray<{
      id: string;
      name: string;
      description: string;
      category: string;
      steps: ReadonlyArray<{ name: string; type: string; description: string }>;
    }>;
  };
}

/**
 * Runs a pipeline from an inline definition (AutomationHandler.handlePipelineRun);
 * answers on `pipeline:run:response`.
 */
export interface PipelineExecuteRequest extends BaseMessage {
  type: 'pipeline:execute';
  payload: {
    pipeline: Record<string, unknown>;
    variables?: Record<string, string>;
    /**
     * A dry run: the steps that write say what they would do, the ones that
     * read run, and neither the history nor the audit trail keeps it. The
     * run's answer carries `dryRun: true`.
     */
    dryRun?: boolean;
    /**
     * The steps that write over or delete a person agreed to before the run,
     * by id (`pipelineActs`): a run, but for a dry one, is refused with
     * `RUN_NOT_CONFIRMED` while one of its own is not among them.
     */
    confirmed?: string[];
  };
}

/** Request to list saved pipelines from ConfigStore. */
export interface PipelineListRequest extends BaseMessage {
  type: 'pipeline:list';
}

/**
 * Response containing the saved pipelines (`pipelines` category in
 * ConfigStore), and what each of their schedule and sandbox refresh triggers
 * will do. Beside the pipelines rather than inside them: a pipeline loaded
 * from this list is saved back as it is, and the status is not its own.
 */
export interface PipelineListResponse extends BaseMessage {
  type: 'pipeline:list:response';
  payload: {
    pipelines: Array<Record<string, unknown>>;
    triggers?: PipelineTriggerStatus[];
    /**
     * Each pipeline whose schedule was handed over at an export
     * (`runsOutside`), with whether the file exported then still holds what
     * an export would write now.
     */
    outside?: PipelineOutsideStatus[];
  };
}

/** Request to list pipeline execution history from ConfigStore. */
export interface PipelineHistoryRequest extends BaseMessage {
  type: 'pipeline:history';
}

/** Response containing pipeline execution history, sorted by timestamp descending. */
export interface PipelineHistoryResponse extends BaseMessage {
  type: 'pipeline:history:response';
  payload: { history: Array<Record<string, unknown>> };
}

/** Request to persist a pipeline configuration to ConfigStore. */
export interface PipelineSaveRequest extends BaseMessage {
  type: 'pipeline:save';
  payload: { id: string; config: Record<string, unknown> };
}

/** Response after persisting a pipeline configuration. */
export interface PipelineSaveResponse extends BaseMessage {
  type: 'pipeline:save:response';
  payload: { success: boolean; id: string };
}

/**
 * Delete a saved pipeline (AutomationHandler): its schedules and sandbox
 * refresh triggers no longer start it, and the confirmations of its Rewind
 * steps are taken back. Its runs stay in the history. A pipeline a run holds,
 * from the page, a trigger or another window, is refused on `pipeline:error`
 * with the code `PIPELINE_RUNNING`, and stays saved.
 */
export interface PipelineDeleteRequest extends BaseMessage {
  type: 'pipeline:delete';
  payload: { id: string };
}

/**
 * Response after deleting a saved pipeline. `deleted` is false when nothing
 * was saved under `id`: another window deleted it first.
 */
export interface PipelineDeleteResponse extends BaseMessage {
  type: 'pipeline:delete:response';
  payload: { id: string; deleted: boolean };
}

/**
 * Export a saved pipeline (Export… on the Automation page): its pipeline
 * file, and the launchers that start it with VS Code closed. Read from the
 * pipeline as saved, never from the page. Nothing is written: the page saves
 * the file and a launcher through `file:save`.
 */
export interface PipelineExportRequest extends BaseMessage {
  type: 'pipeline:export';
  payload: {
    pipelineId: string;
    /** The name the file was saved under, once it is: the launchers of the answer run it. */
    savedAs?: string;
  };
}

/** The pipeline exported, or why it was not (see {@link PipelineExportOutcome}). */
export interface PipelineExportResponse extends BaseMessage {
  type: 'pipeline:export:response';
  payload: PipelineExportOutcome;
}

/**
 * Browse… on the Migration page: the window's open dialog, for an SFDMU
 * export.json. The page had only a field to type an absolute path in.
 */
export interface MigrationPickFileRequest extends BaseMessage {
  type: 'migration:pick-file';
}

/**
 * The file picked, or no path when the dialog was closed. The page fills its
 * File path with it; the import then checks it as it checks a typed one.
 */
export interface MigrationPickFileResponse extends BaseMessage {
  type: 'migration:pick-file:response';
  payload: { filePath?: string };
}

/** Migration import (SFDMU) */
export interface MigrationImportSfdmuRequest extends BaseMessage {
  type: 'migration:import-sfdmu';
  payload: { filePath: string };
}

/**
 * Why an export.json was refused, as a code the page words in the reader's
 * language. Nothing of a refused file is imported.
 *
 * - `TARGET_OBJECT_MAPPED`: it sends an object to another object, which a Sync
 *   configuration cannot say.
 * - `NOT_JSON`: the file is not JSON.
 * - `NO_OBJECTS`: it lists no object, under `objects` or `objectSets`.
 * - `OBJECT_NOT_NAMED`: an entry names no object, in its query or under `name`.
 * - `INVALID_EXPORT`: a value is not of the kind SFDMU's format holds there.
 */
export type MigrationImportRefusal =
  | 'TARGET_OBJECT_MAPPED'
  | 'NOT_JSON'
  | 'NO_OBJECTS'
  | 'OBJECT_NOT_NAMED'
  | 'INVALID_EXPORT';

/**
 * What an imported export.json asked that the Sync configuration does not do
 * as SFDMU would, as a code the page words in the reader's language.
 *
 * An object read and never written: `readonlyMatched`, its records found in
 * the target by the fields its detail names, for the lookups of the others;
 * `readonlyWhereLeft`, beside it, its filter one Sync cannot run, left out;
 * `readonly`, keyed on Id, its lookups left with the ids the source holds;
 * `readonlyNoKey`, its key, as the file writes it, one Sync cannot find by.
 *
 * An object left out of the configuration: `excluded`, `noQuery`,
 * `unknownOperation`, `deletesElsewhere`, `mockAllFields`, `duplicate`;
 * `notCopied`, one no copy of Sync writes; `csvSource`, one whose records the
 * export reads from a CSV file, its detail the file's name.
 *
 * An object kept, doing less or more than SFDMU would: `delete`,
 * `fieldMappingOff`, `valueRows`, `notMaster`, `limit`, `queryClause`,
 * `queryUnread`, `whereRefused`, `deleteOldData`, `mockFields`, `nameDiffers`,
 * `settings`, and `everyField`, whose query's SELECT names no list of fields:
 * its detail is what it names instead, `Id`, `all`, `FIELDS(ALL)` or another of
 * SFDMU's keywords.
 *
 * How an object kept finds its records in the target: `updateKey` and
 * `upsertKey`, on fields, its detail their names; `defaultKey`, the same where
 * the export names no key; `personNameKey`, beside one of these, `Name` of a
 * contact or a lead being its last and first names; `unusableKey`,
 * `parentKey` and `unnamedParentKey`, a key not carried, as the file writes
 * it, the last through a relationship no object of the export is named after,
 * its lookup beside it; `contactPointKey`, the fields of its key named for an
 * email or a phone, which a run writes as read.
 *
 * The file as a whole: `contactPoints`, `objectSets`, `mappingFileUnread`,
 * and `settings` when it names no object.
 */
export type MigrationImportNoteCode =
  | 'excluded'
  | 'readonly'
  | 'readonlyMatched'
  | 'readonlyWhereLeft'
  | 'readonlyNoKey'
  | 'noQuery'
  | 'unknownOperation'
  | 'deletesElsewhere'
  | 'mockAllFields'
  | 'notCopied'
  | 'csvSource'
  | 'duplicate'
  | 'delete'
  | 'updateKey'
  | 'defaultKey'
  | 'upsertKey'
  | 'personNameKey'
  | 'unusableKey'
  | 'parentKey'
  | 'unnamedParentKey'
  | 'contactPointKey'
  | 'fieldMappingOff'
  | 'valueRows'
  | 'notMaster'
  | 'limit'
  | 'queryClause'
  | 'queryUnread'
  | 'whereRefused'
  | 'deleteOldData'
  | 'mockFields'
  | 'nameDiffers'
  | 'settings'
  | 'everyField'
  | 'contactPoints'
  | 'objectSets'
  | 'mappingFileUnread';

/** One thing an import did not carry over as SFDMU would have done it. */
export interface MigrationImportNote {
  code: MigrationImportNoteCode;
  /** The object it is about, by its API name. A note on the whole file names none. */
  object?: string;
  /** What it names, as the file spells it: fields, settings, a clause, a number. */
  detail?: string;
  /** Of `unnamedParentKey`, the lookup of the relationship the key goes through: a field to match on. */
  lookup?: string;
}

/** Response after importing an SFDMU export.json with detected dependencies */
export interface MigrationImportSfdmuResponse extends BaseMessage {
  type: 'migration:import-sfdmu:response';
  payload: {
    success: boolean;
    config?: Record<string, unknown>;
    dependencies?: Array<{ from: string; to: string }>;
    /** With a success: what the file asked that the configuration does not do as SFDMU would. */
    notes?: MigrationImportNote[];
    error?: string;
    /** Why it was refused, as a code the page words in the reader's language. */
    code?: MigrationImportRefusal;
    /**
     * With a refusal, what it is about: with `TARGET_OBJECT_MAPPED` each object,
     * as `Account → Lead (Name → Company)`, and with `OBJECT_NOT_NAMED` and
     * `INVALID_EXPORT` each entry, by its place in the file.
     */
    objects?: string[];
  };
}

/**
 * Save the configuration the Migration page holds — as edited there, with
 * the two orgs picked there — as a Sync configuration under `name`: one the
 * Sync page lists among its saved configurations and a schedule can run.
 * Checked with the schema Sync checks its saved configurations with.
 */
export interface MigrationSaveSyncConfigRequest extends BaseMessage {
  type: 'migration:save-sync-config';
  payload: { name: string; config: Record<string, unknown> };
}

/**
 * Why a migration was not saved as a Sync configuration, as a code the page
 * words in the reader's language.
 *
 * - `NAME_REQUIRED`: no name was given.
 * - `DUPLICATE_NAME`: a saved Sync configuration already has that name.
 * - `SYNC_CANNOT_COPY`: Sync does not copy the objects in `objects`.
 * - `INVALID_CONFIG`: Sync's schema refuses the configuration; `reason` is
 *   its first issue, as the schema words it.
 */
export type MigrationSaveSyncConfigRefusal =
  | 'NAME_REQUIRED'
  | 'DUPLICATE_NAME'
  | 'SYNC_CANNOT_COPY'
  | 'INVALID_CONFIG';

/** The Sync configuration saved, or why none was. */
export interface MigrationSaveSyncConfigResponse extends BaseMessage {
  type: 'migration:save-sync-config:response';
  payload:
    | { success: true; id: string; name: string }
    | {
        success: false;
        code: MigrationSaveSyncConfigRefusal;
        /** With `SYNC_CANNOT_COPY`: the objects Sync does not copy. */
        objects?: string[];
        /** With `INVALID_CONFIG`: the schema's first issue. */
        reason?: string;
      };
}

/** Error response for migration import failures (emitted via sendHandlerError). */
export interface MigrationErrorResponse extends BaseMessage {
  type: 'migration:error';
  payload: { message: string; code: string; retryable: boolean };
}

/** Pipeline marketplace */
export interface MarketplaceListRequest extends BaseMessage {
  type: 'marketplace:list';
  payload?: { category?: string; query?: string };
}

/** Response containing available marketplace pipeline templates */
export interface MarketplaceListResponse extends BaseMessage {
  type: 'marketplace:list:response';
  payload: {
    success: boolean;
    templates?: Array<{
      id: string;
      name: string;
      description: string;
      category: string;
      author: string;
      /** The type of each step, so a card can say which of them cannot run in a pipeline yet. */
      stepTypes?: string[];
    }>;
    error?: string;
  };
}

/** Request to install a pipeline template from the marketplace */
export interface MarketplaceInstallRequest extends BaseMessage {
  type: 'marketplace:install';
  payload: { templateId: string };
}

/** Response after installing a marketplace template */
export interface MarketplaceInstallResponse extends BaseMessage {
  type: 'marketplace:install:response';
  payload: { success: boolean; pipeline?: Record<string, unknown>; error?: string };
}

import type { AuditMutedAutomation } from '../utils/automation-mute.js';
import type { UUID, ISODateString } from './common.types.js';
import type { CheckpointBeforeRunModule } from './checkpoint.types.js';
import type {
  ForgeGapDecisionKind,
  ForgeSampleDraw,
  ForgeVerificationVerdict,
  WholeOrgSampleLimit,
  WholeOrgSampleResult,
} from './forge.types.js';

/** Report type */
export type ReportType =
  | 'forge_execution'
  | 'seed_execution'
  | 'sync_execution'
  | 'compare_result'
  | 'backup_result'
  | 'anonymization_result'
  | 'pipeline_run'
  | 'data_quality'
  | 'org_health'
  | 'audit_trail'
  | 'custom';

/** Export format */
export type ExportFormat = 'json' | 'csv' | 'html' | 'pdf' | 'xlsx' | 'sarif';

/** Audit log action category */
export type AuditAction =
  | 'org_connect'
  | 'org_disconnect'
  | 'seed_execute'
  | 'sync_execute'
  | 'backup_create'
  | 'backup_restore'
  | 'anonymize_execute'
  /** A masking read again against the values kept before it: reads only, its counts in `details`. */
  | 'masking_verify'
  | 'delete_execute'
  | 'compare_execute'
  | 'pipeline_run'
  | 'pipeline_approval'
  | 'settings_change'
  | 'template_create'
  | 'template_update'
  | 'template_delete'
  | 'forge_execute'
  | 'forge_verify'
  /** What a Sync run wrote, read back from its target: reads only, its counts in `details`. */
  | 'sync_verify'
  /** What a Seed run wrote, read back from its target: reads only, its counts in `details`. */
  | 'seed_verify'
  | 'forge_rehearse'
  | 'seed_csv_import'
  | 'seed_clone'
  | 'autopilot_execute'
  | 'frozen_load'
  | 'metadata_deploy'
  | 'realtime_sync'
  | 'subject_erase'
  | 'cleanup_delete'
  | 'empty_undo'
  | 'checkpoint_take'
  | 'checkpoint_rewind'
  | 'checkpoint_undo'
  | 'checkpoint_export'
  | 'checkpoint_import'
  | 'checkpoint_replay'
  /** The users of a sandbox set up from the Back into service page, as `sandforge users apply` does. */
  | 'users_apply';

/**
 * How a recorded run ended. `stopped` is a run stopped before it wrote
 * anything: by Production Guard — refused by the guard, or declined at its
 * confirmation, which the entry's `guard` says — or by a check of its own path
 * or a cancel, which the entry's `details.code` names. `cancelled` is a run
 * the user stopped once it had written, or had a write refused — a Forge
 * clone, a Frozen load, an Autopilot run, a masking run, a Sync run — its
 * counts saying what it did by then; and a removal of the records a run or a
 * load created that the user stopped once it had started, its counts saying
 * what it deleted by then. Each was recorded as partial, or failed when it had
 * written nothing, and only Live Operations said the user had stopped it. A
 * run the org or a limit stopped keeps the outcome its counts give it.
 * `unsettled` is a run sent to the org that SandForge left running there,
 * its end unknown: a metadata deployment from the moment the org takes it until
 * it ends, or one that outlasted its wait, that a command line stopped waiting
 * on, or whose window was closed or killed. It goes on in the org, which no stop calls
 * back, and the org's own record says how it ended: Setup › Deployment
 * Status, under the id the entry's `details.deployId` gives once the org gave
 * one. It had no entry, or one that said it failed.
 */
export type AuditOutcome =
  | 'success'
  | 'partial'
  | 'failure'
  | 'stopped'
  | 'cancelled'
  | 'unsettled';

/**
 * What Production Guard decided about a run.
 *
 * `confirmed` means a person answered the production confirmation; a run the
 * guard would have asked about, on a host with no one to ask, is `allowed`.
 */
export type GuardDecision = 'allowed' | 'confirmed' | 'declined' | 'refused';

/**
 * Where a run was started: the editor's panel, a command line typed or
 * scripted (`sandforge seed`, `sandforge env apply`…), a tool an AI agent
 * called through `sandforge mcp`, or a step of `sandforge pipeline run`.
 */
export type AuditSurface = 'panel' | 'cli' | 'mcp' | 'pipeline';

/**
 * What one run did to one object of the org it wrote, in counts.
 *
 * Counts only, never a record, an id or a field value: an audit trail that
 * kept what was written would be a second copy of the data, outside every
 * control the org puts on it.
 */
export interface AuditObjectCounts {
  objectApiName: string;
  created: number;
  updated: number;
  deleted: number;
  failed: number;
  /**
   * Records an upsert wrote without the run knowing whether it created or
   * updated them, counted apart rather than guessed into either column. An
   * upsert whose answer says which, record by record, counts its records as
   * created or updated instead. Absent when there are none.
   */
  upserted?: number;
  /**
   * Records the run never deleted that the org took back itself because of
   * what the run deleted: a permission set license, which Salesforce takes
   * back with the last permission set that needs it, held before the run
   * and no longer once the run took its sets back. Not among the deleted,
   * which counts the run's own deletes; one someone took back before the run
   * is not counted. Absent when there are none.
   */
  goneWithTheRun?: number;
  /**
   * Records deleted since a backup that its restore brought back from the
   * recycle bin, with the values they were deleted with. Not among the
   * created; one the restore then wrote over is among the updated too.
   * Absent when there are none; the least there were when the entry's
   * `details.broughtBackAtLeast` is true.
   */
  broughtBack?: number;
  /**
   * Of the records written, those the target refused on fields it named — a
   * validation rule, or a restricted picklist refusing their value — and that
   * went in once those fields were left out, or, for a Frozen load whose
   * picklist rule replaces a rejected value, given that value: counted among
   * the created or updated too, and said apart because they lack a value the
   * source held. Absent when there are none.
   */
  writtenWithoutFields?: number;
  /**
   * Records the run had to write and never sent: its cancel came while the
   * object was written, or the failure it ended on, and kept them from the
   * target. Neither written nor failed, they were counted nowhere, and an
   * object the cancel cut short read as written whole. Absent when there are
   * none.
   */
  notSent?: number;
  /**
   * Of the records written, those a stopped run left with a lookup empty that
   * its second pass would have filled: the stop sends no update after it.
   * Absent when there are none.
   */
  lookupsLeftEmpty?: number;
  /**
   * Of the records written, those left with a lookup empty that the run tried
   * to fill: its update was refused, or the record the lookup names was refused
   * or never written. They stand in the target without their link. Absent when
   * there are none.
   */
  lookupsNotFilled?: number;
  /**
   * Of the records written, those a stopped run wrote at a draft status and
   * never gave back the status they had in the source: they stay drafts.
   * Absent when there are none.
   */
  statusesNotGivenBack?: number;
  /**
   * Of the records written, those written at a draft status whose status from
   * the source the target refused once the run gave it back: they stay
   * drafts. Each counted once, however many reasons the target gave. Absent
   * when there are none.
   */
  statusesNotApplied?: number;
  /**
   * Records of a call whose answer never came back: the target may hold any
   * of them under an id the run never learned. Counted among the failed, and
   * apart, because they may be in the org all the same. Absent when there are
   * none.
   */
  mayHaveBeenWritten?: number;
  /**
   * Set when the run skipped the object whole and sent none of it: a record
   * its rows cannot be written without failed, the target takes no insert of
   * it, or the user skipped it. `counted` when the run knew how many rows it
   * held, which `failed` counts — `notSent` for an object the user skipped;
   * `uncounted` when it never learned how many there were, which no column
   * can then say. Counted as nothing, such an object was not listed, and a
   * run that lost it read as one that never met it. Absent otherwise.
   */
  skipped?: 'counted' | 'uncounted';
  /**
   * Of a Sync object matched on fields (`SyncObjectConfig.matchKey`): the
   * target fields its records were found by, names alone. The records found
   * are among the updated, those found by none among the created. Absent
   * for any other object.
   */
  matchedOn?: string[];
}

/** Report definition */
export interface ReportDefinition {
  id: UUID;
  name: string;
  type: ReportType;
  description: string;
  template?: string;
  createdAt: ISODateString;
}

/** Generated report */
export interface GeneratedReport {
  id: UUID;
  definitionId: UUID;
  type: ReportType;
  title: string;
  summary: string;
  sections: ReportSection[];
  metadata: ReportMetadata;
  generatedAt: ISODateString;
}

/** Report section */
export interface ReportSection {
  title: string;
  type: 'text' | 'table' | 'chart' | 'summary' | 'detail';
  content: Record<string, unknown>;
  order: number;
}

/** Report metadata */
export interface ReportMetadata {
  orgId?: string;
  operationId?: string;
  module: string;
  /** The saved configuration a Sync run ran, when it has a name. */
  configuration?: string;
  duration?: number;
  recordCount?: number;
  exportedAs?: ExportFormat;
}

/** Audit log entry */
export interface AuditLogEntry {
  id: UUID;
  action: AuditAction;
  module: string;
  /** The org the run wrote to. */
  orgId?: string;
  /**
   * How it was named when the entry was written — its alias, else its own
   * name, else its Organization Id, never a username (`orgDisplayName`): an
   * alias can be renamed, the id cannot.
   */
  orgAlias?: string;
  /**
   * Set as the trail is listed, never kept: of a run an earlier version filed
   * under an alias alone (`orgId` is that alias), the Organization Id the
   * alias has named at another time. The run may have written to that org, or
   * to another one that bore the alias before it: listed with its runs, and
   * said so, never counted among them.
   */
  likelyOrgId?: string;
  /** The org the records were read from, when they came from one. */
  sourceOrgId?: string;
  sourceOrgAlias?: string;
  /** The run's operation id — the one its `operation:*` messages carried. */
  operationId?: string;
  outcome?: AuditOutcome;
  /** Production Guard's decision, when the guard was consulted. */
  guard?: GuardDecision;
  /** Per object, what the run did. Empty when it wrote nothing. */
  objects?: AuditObjectCounts[];
  /**
   * Set on a removal of the records a run or a load created that took up what
   * an earlier removal of them left in the org: when that one ended. Its
   * counts are of those records alone.
   */
  leftBy?: ISODateString;
  /**
   * Set on the verification of a run's records (`forge_verify`,
   * `sync_verify`, `seed_verify`): what it concluded. Its counts are in
   * `details`.
   */
  verdict?: ForgeVerificationVerdict;
  /**
   * The user the run wrote as, by the username this machine's org registry
   * holds for the org: `sha256:` and the first twelve hex characters of the
   * SHA-256 of that username in lower case. Never the username itself, which
   * often carries a person's name; whoever knows it can tell it from the
   * entry. Absent when the registry holds no username for the org, and from
   * entries recorded before it was kept.
   */
  userId?: string;
  /** How the run was set up and let through, beside what it wrote; see {@link AuditRunContext}. */
  context?: AuditRunContext;
  /**
   * What the run muted of the target's automation, when it was asked to: the
   * permission sets assigned to the user it wrote as for its duration, and
   * whether they were taken back; the automations silenced and still running,
   * counted, never named.
   */
  muted?: AuditMutedAutomation;
  /**
   * Of a run that took a checkpoint of what it writes before its first write
   * (`Checkpoint first`), the checkpoint's id: what to rewind to. Absent when
   * it took none, or deleted it as it wrote nothing.
   */
  checkpointId?: string;
  /**
   * Of a take (`checkpoint_take`) made before a run, the run it was made for:
   * its module and operation id. Absent from a take made by hand.
   */
  beforeRun?: AuditBeforeRun;
  /** Of a run whose plan was fitted to the target's storage, what the fit kept; see {@link AuditFit}. */
  fit?: AuditFit;
  /**
   * What the target's automation did because of the run, read as it ended;
   * see {@link AuditOrgReaction}. Absent from a run that did not read it.
   */
  orgReaction?: AuditOrgReaction;
  /**
   * Where the run was started. A command line's run, an MCP tool's and a
   * pipeline step's are kept in this machine's trail on disk, which Reports
   * reads beside the panel's own; an entry the panel recorded says nothing
   * here, and is listed as the panel's.
   */
  surface?: AuditSurface;
  details: Record<string, unknown>;
  timestamp: ISODateString;
  ipAddress?: string;
}

/**
 * The run a checkpoint was taken before, as the take's entry names it: by
 * the module the checkpoint names it by, so that a module a checkpoint can be
 * taken before is one its entry names.
 */
export interface AuditBeforeRun {
  module: CheckpointBeforeRunModule;
  operationId: string;
}

/**
 * What the audit trail keeps of a fit to the target's storage: the module,
 * the share applied or the caps, the bound asked, and the records kept of
 * those the source held. Counts, never ids. Of Forge's, a sample of the
 * whole org: its seed, its draw, how its roots were chosen and the bound
 * that held it besides.
 */
export interface AuditFit {
  module: 'seed' | 'autopilot' | 'forge';
  /** The share kept, 0 < share ≤ 1; absent when caps alone fitted it. */
  share?: number;
  /** Whether per-object caps were applied. */
  capped?: true;
  withinMB?: number;
  /** Of a sample of the whole org, the seed its roots were drawn by. */
  seed?: number;
  /** Of a sample of the whole org, how its roots were drawn. */
  draw?: ForgeSampleDraw;
  /** Of a sample of the whole org, the first bound that held it. */
  limitedBy?: WholeOrgSampleLimit;
  /**
   * Of a sample of the whole org whose roots were chosen, how: its window,
   * the objects whose roots were filtered and the fields they were
   * stratified by — never a filter's text nor a stratum's value.
   */
  roots?: WholeOrgSampleResult['roots'];
  /** Records the fitted run set out to write, and those the unfitted one would have. */
  kept: number;
  inSource: number;
}

/**
 * What the audit trail keeps of the read made as a command-line run ended
 * (`RunOrgReaction`): per object what the target's automation made tied to
 * the run's records, made late, and what the run's user created tied to
 * nothing of it; the Apex jobs that user queued in the run's window, by type
 * and status; the objects looked at and not. Counts only, never a reason, a
 * name or an id, as {@link AuditMutedAutomation}.
 */
export interface AuditOrgReaction {
  made: AuditOrgReactionCount[];
  late: AuditOrgReactionCount[];
  untied: AuditOrgReactionCount[];
  /** Taken off the three: what the run may have written itself, in calls no answer came for. Absent when none. */
  ofCalls?: AuditOrgReactionCount[];
  jobs: Array<{ jobType: string; status: string; count: number; errors: number }>;
  looked: number;
  notLooked: number;
  /** Set when the read stopped at its budget of requests. */
  cut?: true;
  notObserved?: 'noWindow' | 'noUser' | 'apiBudget' | 'stopped' | 'failed';
}

/** Records of one object, counted. */
export interface AuditOrgReactionCount {
  objectApiName: string;
  count: number;
}

/** A part of the target's automation a read before a run could not take. */
export type AuditAutomationPart =
  | 'flows'
  | 'triggers'
  | 'processes'
  | 'workflowRules'
  | 'automation';

/**
 * What fires in the target as a run inserts its records, by kind, as the run
 * read it and put it to the user before it read anything: counts, never the
 * name of a flow or a trigger.
 */
export interface AuditFiredOnInsert {
  flow: number;
  trigger: number;
  process: number;
  workflowRule: number;
  /**
   * What the read could not take of what fires on insert, which may hide
   * more than the counts say; `automation` when none of it could be read.
   */
  unread: AuditAutomationPart[];
}

/**
 * What fires in the target as a run updates the records it inserted — a
 * lookup filled in once its record exists, an order given back its status —
 * by kind, put to the user in the same question as what fires on insert:
 * counts, never the name of a flow or a trigger. What could not be read is
 * said with what fires on insert.
 */
export interface AuditFiredOnUpdate {
  flow: number;
  trigger: number;
  process: number;
  workflowRule: number;
}

/**
 * A kind of decision the run's config held — taken on Review's Gaps tab, or
 * kept by a template — how many of it, and the rows those changed as the run
 * wrote them. Never what a decision maps from or to.
 */
export interface AuditDecisionCount {
  kind: ForgeGapDecisionKind;
  /** Decisions of the kind the config held. */
  count: number;
  /**
   * Rows they changed, as the run counted them. Absent when the run counted
   * none: a run stopped before it wrote, or a kind it does not count by row.
   */
  rows?: number;
}

/**
 * A question of a run's gate a person answered by going on: `automation`,
 * what fires in the target as the run inserts its records and updates those
 * it writes a second time; `volume`, the
 * records the run had read and was about to write — past the volume that
 * asks, or near the data storage the target has left, or with that storage
 * unread; `emails`, the emails its automation sends to an org that delivers
 * them all, or would not say whether it does.
 */
export type AuditConfirmation = 'automation' | 'volume' | 'emails';

/**
 * How a run was set up and let through, beside what it wrote: what a reader of
 * the trail asks of a run that wrote into an org — whether it anonymized, what
 * it did with email addresses and phone numbers, whether it was reviewed,
 * simulated or rehearsed first, what fired as it inserted and updated, what
 * the user confirmed and decided. Words and counts, never a value of a record.
 */
export interface AuditRunContext {
  /** Whether the run anonymized the personal data of the fields selected for it. */
  anonymized: boolean;
  /**
   * Present when the run anonymized every personal field (the mode
   * `everything`): names, addresses, birthdates and long texts too.
   */
  anonymizationMode?: 'everything';
  /**
   * What the run did with the email addresses and phone numbers it wrote, as
   * its config chose: neutralized, or kept as the source holds them. Said of a
   * run stopped before it wrote too, which never reports counts.
   */
  contactPoints: 'neutralized' | 'kept';
  /** Started with no stop on the discovery and Review screens (Clone directly). */
  reviewSkipped: boolean;
  /**
   * Minutes between the end of a simulation of the same case — the same orgs,
   * the same input, the same objects discovered, whatever was decided since —
   * and the request of the run, when one ended in the half hour before it.
   */
  simulatedMinutesBefore?: number;
  /** As {@link simulatedMinutesBefore}, for a rehearsal. */
  rehearsedMinutesBefore?: number;
  /** What fires as the run inserts, as it was put to the user; absent when the run never got there. */
  firedOnInsert?: AuditFiredOnInsert;
  /**
   * What fires as the run updates the records it inserted, put to the user
   * with what fires on insert; absent when the run never got there.
   */
  firedOnUpdate?: AuditFiredOnUpdate;
  /** The questions of the run's gate a person answered by going on, in the order they were put. */
  confirmed?: AuditConfirmation[];
  /** The decisions the run's config held, kind by kind; absent when it held none. */
  decisions?: AuditDecisionCount[];
  /**
   * Whether the target delivered the emails what still ran sends, as read
   * before the run's question: `all`, `withheld` — System email only or No
   * access — or `unread`. Absent when nothing that ran sends one, so it was
   * not read.
   */
  deliverability?: 'all' | 'withheld' | 'unread';
}

/** Every module and org an audit trail holds: what its filters can offer. */
export interface AuditFacets {
  modules: string[];
  /** Each org under the alias it was last recorded with. */
  orgs: Array<{ orgId: string; orgAlias?: string }>;
}

/** Analytics data point */
export interface AnalyticsDataPoint {
  metric: string;
  value: number;
  timestamp: ISODateString;
  dimensions: Record<string, string>;
}

/** Analytics time series */
export interface AnalyticsTimeSeries {
  metric: string;
  points: AnalyticsDataPoint[];
  aggregation: 'sum' | 'avg' | 'min' | 'max' | 'count';
  interval: 'minute' | 'hour' | 'day' | 'week' | 'month';
}

/**
 * Where the records of a run came from, when a lineage names its source.
 * `org` is another org; the others are what the run read instead of one: a
 * seed generator, a CSV file, a backup, a frozen dataset, a checkpoint
 * replayed without its org.
 */
export type LineageOrigin = 'org' | 'generator' | 'csv' | 'backup' | 'dataset' | 'checkpoint';

/** Data lineage node — tracks data flow through the system */
export interface LineageNode {
  id: UUID;
  /** `object` is one object whose records the run carried. */
  type: 'source' | 'transform' | 'filter' | 'object' | 'destination';
  /** An org alias, an object API name, or what the source is called. */
  label: string;
  objectApiName?: string;
  orgId?: string;
  /** On a source node: what kind of source it is. */
  origin?: LineageOrigin;
  /** On an object node: the records of that object the run carried. */
  recordCount?: number;
  config?: Record<string, unknown>;
}

/** Data lineage edge — connection between nodes */
export interface LineageEdge {
  sourceId: UUID;
  targetId: UUID;
  label?: string;
  recordCount?: number;
}

/** A run whose lineage is kept, as a list of runs names it. */
export interface LineageRunSummary {
  operationId: UUID;
  generatedAt: ISODateString;
  module?: string;
  action?: AuditAction;
  /** Label of the org the run wrote to. */
  targetLabel?: string;
}

/** Complete data lineage graph */
export interface DataLineageGraph {
  nodes: LineageNode[];
  edges: LineageEdge[];
  operationId: UUID;
  generatedAt: ISODateString;
  /** The module whose run this graph traces. */
  module?: string;
  /** The audit action of that run, so a list of runs can name each one. */
  action?: AuditAction;
}

import type { MutedAutomation } from '../utils/automation-mute.js';
import type { RunAnonymizationMode } from '../utils/anonymization-mode.js';
import type { ForgeRunGateStop } from '../utils/forge-run-gate.js';
import type { NumberRoom } from '../utils/personal-numbers.js';
import type {
  AnonymizationMethod,
  CurrencyReplaced,
  RecordTypeGiven,
  SentAgainForALock,
  UncountedWrites,
  UnreadCode,
} from './common.types.js';
import type { RunCheckpointEstimate, RunCheckpointInfo } from './checkpoint.types.js';
import type { OrgFieldClassification } from './dataops.types.js';
import type { EarlierCopies } from './earlierCopies.types.js';
import type { ProductionEndpoints } from './env.types.js';
import type { MaskingVerification } from './maskingVerification.types.js';
import type { RunNotice } from './restoreEnded.types.js';

/**
 * Mode used to specify the input for a Forge operation.
 *
 * `org` starts from nothing at all: a clone of the whole source org, every
 * object the target can take and every record of each. It goes with the
 * `all` depth and with no other, and takes none of the other modes' inputs.
 */
export type ForgeInputMode = 'record' | 'soql' | 'template' | 'ai' | 'org';

/**
 * How far discovery walks the relationships from the run's root: the depths
 * a run from a record, a query, a template or an AI draft can take, and the
 * only ones `sandforge.yaml` and the command line accept.
 */
export type ForgeTraversalDepth = 'direct' | 'full' | 'custom';

/**
 * The depth of a Forge run: a walk from its root, or `all`, which walks
 * nothing and takes every object of the source org the target can take.
 * `all` goes with the `org` input mode and with no other.
 */
export type ForgeDepth = ForgeTraversalDepth | 'all';

/**
 * Status of a single node within the Forge dependency graph.
 *
 * `stopped` is a node a cancel stopped while it was being written: some of
 * its rows may be in the target, the others were never sent. It ended with
 * `done` before, and the graph drew it as finished beside the nodes that were.
 * One whose calls mostly failed ends `error`, as a failed node does. A node
 * the cancel reached before its write began keeps the status it had.
 */
export type ForgeNodeStatus =
  | 'idle'
  | 'scanning'
  | 'running'
  | 'done'
  | 'error'
  | 'skipped'
  | 'stopped';

/**
 * How the discovery, Review and execution screens show a graph's objects, as
 * the `sandforge.forge.graphView` setting says: drawn as a graph up to a
 * number of objects and as a table past it (`auto`), or always one way.
 */
export type ForgeGraphView = 'auto' | 'graph' | 'table';

/** What a clone from a query copies: see `ForgeConfig.queryScope`. */
export type ForgeQueryScope = 'records' | 'tables';

/**
 * Configuration for a Forge operation.
 *
 * Describes the input source, traversal depth, source/target orgs,
 * and data-handling options such as PII anonymization and batch sizing.
 */
export interface ForgeConfig {
  /**
   * How input records are specified. `org` — the whole source org — goes with
   * the `all` depth and with no other, and leaves `recordId`, `soqlQuery`,
   * `templateId`, `aiPrompt` and `customDepth` unset (`wholeOrgConfigIssue`);
   * `maxNodes` has nothing to cap there and is ignored. `sample` goes with
   * it alone.
   */
  inputMode: ForgeInputMode;
  /** Salesforce record ID when inputMode is 'record' */
  recordId?: string;
  /** SOQL query string when inputMode is 'soql' */
  soqlQuery?: string;
  /**
   * What a query (`soql`) clones, and with it alone: `records`, each record
   * it returns with what the clone of that record would copy — the records
   * it reaches, each shared one read and written once —, its WHERE, ORDER BY
   * and LIMIT choosing them; `tables`, the object after FROM read under the
   * WHERE and every object discovery reaches read from its whole table.
   * Absent is `tables`: a run, a journal or a template from before 1.81.0
   * does what it did. See `isRecordScoped`.
   */
  queryScope?: ForgeQueryScope;
  /**
   * With `queryScope: 'records'` alone: the most records the query may
   * choose, 1 to `FORGE_ROOTS_MAX` (`FORGE_ROOTS_DEFAULT` when absent). A
   * query choosing more, with no LIMIT that holds it, is refused before
   * anything else is read (`ROOTS_EXCEEDED`).
   */
  maxRoots?: number;
  /** Template identifier when inputMode is 'template' */
  templateId?: string;
  /** Natural-language AI prompt when inputMode is 'ai' */
  aiPrompt?: string;
  /**
   * How deep to traverse relationships; `all` with the `org` input mode, and
   * only with it, for every object of the source org.
   */
  depth: ForgeDepth;
  /** Maximum traversal levels when depth is 'custom' */
  customDepth?: number;
  /**
   * How many objects discovery may reach before it stops.
   *
   * Depth says how far from the root to walk; this says how much. A CRM graph
   * is wide as well as deep, and the default of fifty is reached long before
   * a real org runs out of objects a write depends on — the preview says so,
   * and until this existed it said so with nothing to do about it. The CLI
   * has had `--max-nodes` since 1.26.0; this is the same dial.
   */
  maxNodes?: number;
  /** Alias or ID of the source Salesforce org */
  sourceOrgId: string;
  /** Alias or ID of the target Salesforce org */
  targetOrgId: string;
  /** Whether to anonymize personally identifiable information */
  anonymizePII: boolean;
  /**
   * What the run anonymizes when it anonymizes: `everything` adds, to the
   * fields the detector names and those the org classifies, account and
   * company names, an assistant's name, the rest of most addresses, a
   * birthdate under a name such as `Born_On__c` and the texts (redacted where
   * they stand). Absent or
   * `standard`, the detector's and the org's fields, the first and last names
   * of people among them, as before the setting.
   */
  anonymizationMode?: RunAnonymizationMode;
  /** Whether to skip objects with zero matching records */
  skipEmpty: boolean;
  /** Batch size for bulk operations — 'auto' lets the engine decide */
  batchSize: 'auto' | number;
  /**
   * When `true`, the executor performs single-hop fetch+insert of any
   * required reference field whose target wasn't in the discovery graph.
   * Defaults to `false`. See `ForgeExecutor.ExecuteOptions`
   * for the cap and the underlying mechanism.
   */
  expandOrphanParents?: boolean;
  /**
   * Write email addresses and phone numbers as the source holds them.
   *
   * Absent or false — the default — every row the run writes has them
   * neutralized first, whether it anonymizes or not: an email field's address
   * goes in under `.invalid`, as Salesforce does to the users of a refreshed
   * sandbox, and a phone field's number as a fictional one, in a range no
   * line is ever given; so does a text field whose API name gives it to
   * either. Run into a client's sandbox, a clone met record-triggered flows
   * that email and text the contacts they are created for.
   */
  keepContactPoints?: boolean;

  /**
   * Whether the target's active assignment rules apply to the Cases, Leads
   * and Accounts the run creates or writes again.
   *
   * Forge sets each record's owner itself. Its writes go through REST, where
   * a request that says nothing has the target apply its active assignment
   * rules, which hand the records to whoever they route to and can mail the
   * new owner. Absent or false, every write says `Sforce-Auto-Assign: FALSE`;
   * true says `TRUE`.
   */
  applyAssignmentRules?: boolean;
  /**
   * Per-object record cap applied during execution. Translates into a
   * `LIMIT N` on each scoped SOQL query. `undefined` = no cap (full clone).
   * Used as a safety knob for big orgs / sample-only runs.
   */
  maxRecordsPerObject?: number;
  /**
   * Per-object field exclusions. Field names listed are stripped from
   * every record before insert. Common BA use case: clone Accounts but
   * skip `Description` (long-text PII) or `NumberOfEmployees`
   * (org-specific calculated value).
   */
  fieldExclusions?: Record<string, string[]>;
  /**
   * Map source-org user IDs to target-org user IDs for OwnerId remap.
   * Without this, records authored by users that don't exist on the
   * target sandbox (e.g. ex-employees) reject with INVALID_OWNER.
   */
  ownerMappings?: Record<string, string>;
  /**
   * Whose the records the run writes are, past those `ownerMappings` gives:
   * `same`, each record keeping its owner where the target holds the same
   * active user — by Id, or by username once a sandbox's name is taken off —
   * or the same queue taking the object, and any other lookup at a user
   * keeping its user so; `me`, the user the run writes as. Absent, a clone of
   * a record or of a query's records gives them the user the run writes as,
   * and a clone of whole tables or of the whole org keeps the owners the
   * target holds under their Id: see {@link ForgeOwnersChoice}.
   */
  owners?: ForgeOwnersChoice;
  /**
   * Per-object SOQL WHERE filter, wrapped in parens.
   * Example: `{ Case: "Status = 'Open' AND CreatedDate > LAST_N_DAYS:30" }`.
   * In record-scoped mode it is AND-joined to the scope clause; in the other
   * modes it is the object's whole WHERE clause. SOQL mode fills it with the
   * query's WHERE clause, under the object after FROM.
   */
  objectSoqlFilters?: Record<string, string>;
  /**
   * Per-object source→target field rename. Handles schema drift when the
   * target sandbox uses different API names for the same logical field
   * (managed-package re-key, namespace change, Person Account `__c`/`__pc`
   * variant, etc.).
   *
   * Example: `{ Account: { 'Region__c': 'Region__pc' } }` writes the
   * source `Region__c` value into `Region__pc` on the target Account.
   * The source key is dropped from the cleaned record.
   */
  fieldMappings?: Record<string, Record<string, string>>;
  /**
   * Run as a simulation: the run reads, cleans and checks every row as a real
   * run would, through the write stage, and writes nothing. Its result lists
   * the gaps the target holds against the rows (`ForgeExecutionResult.gaps`).
   */
  dryRun?: boolean;
  /**
   * A picklist value the target refuses, written as another: `to: null`
   * leaves the field out of the rows that hold it. Scoped to one record type
   * of the target (its name, `ns__DeveloperName` for a package's) when set,
   * to every row of the object otherwise. Decided on Review's Gaps tab, kept
   * in templates.
   */
  picklistValueMappings?: ForgePicklistValueMapping[];
  /**
   * A source record type written as a target one, or as the object's default
   * (`to: null`), each by its name: `ns__DeveloperName` for a package's.
   */
  recordTypeMappings?: ForgeRecordTypeMapping[];
  /** A value given to a field the target requires and the rows leave empty. */
  defaultValues?: ForgeDefaultValue[];
  /** Text fields cut to the length the target holds, rather than refused. */
  truncateFields?: ForgeFieldRef[];
  /** Objects of the graph the run does not write, kept with the run and its template. */
  excludedObjects?: string[];
  /** Gaps (`ForgeGap.id`) the user chose to leave as they are. */
  ignoredGaps?: string[];
  /**
   * Gaps whose rows the run holds back rather than writes: the rows of the
   * object that hold the value the gap names in its field — for the record
   * type it names, when it names one. Offered only on the gaps where those
   * rows are exactly the ones the gap is about (`skip_rows`).
   */
  skippedRows?: ForgeSkippedRows[];
  /**
   * Copy a sample of the whole org that fits the target, rather than every
   * record: roots drawn from each object, with their children and the
   * records they name, none left without a record it cannot be written
   * without. Set on a clone of the whole org alone (`wholeOrgConfigIssue`);
   * absent, the clone copies every record, as it did before. Never set
   * unasked: a sample changes what the target holds of the source.
   */
  sample?: ForgeSampleOptions;
}

/**
 * How a sample of the whole org draws its roots: `uniform`, spread over each
 * object by a seeded hash of the ids, which reads every root's id; `recent`,
 * the records made last first, by the date each was made, which reads only
 * those it keeps; `oldest`, the records made first, the same way. An org's
 * ids follow the making of its records within a load only: an object with
 * no creation date the org orders by is read by its ids, and the sample says
 * so (`WholeOrgSample.newestByIds`, `WholeOrgSample.oldestByIds`).
 */
export type ForgeSampleDraw = 'uniform' | 'recent' | 'oldest';

/**
 * The dates a sample draws its roots in (`ForgeSampleOptions.window`): those
 * made (`CreatedDate`), or last modified (`LastModifiedDate`), from `from`,
 * included, to before `to`, both instants in UTC written to the second
 * (`2025-07-01T00:00:00Z`), either left out; or within the last `lastDays`
 * days, fixed when the sample is drawn, with neither. A record under a root,
 * or above it as its parent, comes whatever its date.
 */
export interface ForgeSampleWindow {
  field: 'CreatedDate' | 'LastModifiedDate';
  from?: string;
  to?: string;
  lastDays?: number;
}

/**
 * What a sample does with a record outside it that an optional lookup of a
 * record it keeps names: copies it, without its children (`all`), or leaves
 * the lookup empty (`required`). A lookup the record cannot be written
 * without always has its record copied.
 */
export type ForgeSampleParents = 'all' | 'required';

/**
 * The options of a sample of the whole org (`ForgeConfig.sample`), each the
 * command line's `--fit-*` flag of the same sense. One left out takes its
 * default (`FORGE_SAMPLE_DEFAULTS`).
 */
export interface ForgeSampleOptions {
  /** The most MB of the target's data storage the sample may take, beside what the target has left (`--fit-within`). */
  withinMB?: number;
  /** The most records the sample may hold (`--max-total`): the command line's bound; the panel sets none. */
  maxTotal?: number;
  /** The seed the roots are drawn by (`--fit-seed`): the same seed draws the same ids. */
  seed?: number;
  /** How the roots are drawn (`--fit-draw`). */
  draw?: ForgeSampleDraw;
  /** What an optional lookup to a record outside the sample becomes (`--fit-parents`). */
  parents?: ForgeSampleParents;
  /**
   * The most children of a record the sample takes through each relation
   * other than a master-detail one, the newest by the date each was made, or
   * `all` (`--fit-children`). A master-detail record always comes with every
   * detail.
   */
  children?: number | 'all';
  /** Objects copied whole beside those the sample copies whole of itself (`--fit-whole`). */
  whole?: string[];
  /** Roots kept of each object that has any, whatever the share (`--fit-floor`). */
  floor?: number;
  /**
   * The plan of a dry run whose ids the run writes rather than draw its own
   * (`--fit-plan`), by the path its dry run printed: refused when it was
   * drawn of another org or setup, or no longer holds what it held. The
   * command line's alone; never read by a resume, which reads the plan its
   * journal names.
   */
  plan?: string;
  /**
   * The dates the roots are drawn in (`--fit-window`): of each object that
   * has the field, its roots made or modified in them alone. An object
   * without the field has no root in the draw, and is said apart
   * (`WholeOrgSampleRoots.notWindowed`).
   */
  window?: ForgeSampleWindow;
  /**
   * A SOQL condition, without WHERE, per object (`--fit-where Object=…`): its
   * roots drawn among the records it selects alone. Unlike a filter of the
   * object (`objectSoqlFilters`), it is never applied to the records the
   * sample reads under its roots or above them, and no lookup is left empty
   * for it.
   */
  rootWhere?: Record<string, string>;
  /**
   * Fields the roots are stratified by (`--fit-strata`): `Field`, of every
   * object drawn that has it, or `Object.Field`, of that object, before the
   * other form. The sample keeps the same share of the roots of each value —
   * a picklist's, a checkbox's or a lookup's —, and at least `floor` of each.
   */
  strata?: string[];
}

/** See `ForgeConfig.skippedRows`. */
export interface ForgeSkippedRows {
  object: string;
  /** The gap (`ForgeGap.id`) whose rows are held back. */
  gapId: string;
}

/** A field of an object, by API names. */
export interface ForgeFieldRef {
  object: string;
  field: string;
}

/** See `ForgeConfig.picklistValueMappings`. */
export interface ForgePicklistValueMapping extends ForgeFieldRef {
  /**
   * The target record type the mapping holds for, by its name
   * (`ns__DeveloperName` for a package's); every one when absent.
   */
  recordType?: string;
  from: string;
  /** The value written instead; `null` leaves the field out of those rows. */
  to: string | null;
}

/** See `ForgeConfig.recordTypeMappings`. */
export interface ForgeRecordTypeMapping {
  object: string;
  /**
   * The source record type: `ns__Retail` names package `ns`'s; a bare name,
   * the one record type of the object that carries it — the org's own when a
   * package's carries it too, and none, the decision not applied, when two
   * packages' do and the org's own does not.
   */
  from: string;
  /** The target record type, named the same way; `null` for the object's default. */
  to: string | null;
}

/** See `ForgeConfig.defaultValues`. */
export interface ForgeDefaultValue extends ForgeFieldRef {
  value: string | number | boolean;
}

/**
 * What the target holds against the rows a run is about to write, that would
 * refuse a row, change it, or say nothing and surprise the user:
 * - read from its metadata before the run (validation and duplicate rules,
 *   fields only the target requires, lookup filters, the API budget);
 * - found by a simulation, row by row (a picklist value a record type
 *   refuses, a text longer than the field, a unique value already there);
 * - or the platform's own verdict, from a rehearsal it rolled back.
 */
export type ForgeGapKind =
  | 'picklist_value_refused'
  | 'dependent_value_invalid'
  | 'picklist_value_absent'
  | 'required_field_missing'
  | 'value_too_long'
  | 'number_out_of_range'
  | 'record_type_unmapped'
  | 'record_type_unavailable'
  | 'currency_inactive'
  | 'unique_value_collision'
  | 'lookup_filter'
  | 'validation_rule'
  | 'duplicate_rule'
  | 'api_budget'
  /**
   * The target has the object, and the user the run writes as may not create
   * its records there: Execute skips it whole, after the objects before it.
   */
  | 'object_not_createable'
  /**
   * The target says no user can ever create the object's records: the
   * platform writes them itself — a calendar, an entitlement process. Not a
   * gap any grant closes: Execute skips the object whole, and asks nothing.
   */
  | 'object_platform_only'
  /**
   * No user can create the object's records in the target, not even one
   * with Modify All Data, and no permission set gives Create on it: setup
   * the org keeps as records — a report, an app, a tab — or what the
   * platform writes itself. Execute skips it whole, and asks nothing.
   */
  | 'object_setup_only'
  /**
   * A permission set can give Create on the object, yet the user the run
   * writes as holds Modify All Data and still may not create its records: a
   * feature or licence the target has not turned on for them keeps it
   * closed. Execute skips it whole, after the objects before it.
   */
  | 'object_feature_off'
  /**
   * No permission set gives Create on the object, and the user the run
   * writes as lacks Modify All Data: what opens it is Edit on the records it
   * hangs from (`detail.editOn`), or nothing does. Execute skips it whole,
   * after the objects before it.
   */
  | 'object_through_parent'
  | 'rehearsal_refusal'
  /**
   * The platform refused, in a rehearsal, an update the run makes after its
   * inserts — a lookup a second pass fills in, a status given back — of a
   * record it created there: the record goes in, without what the update
   * gives it.
   */
  | 'rehearsal_update_refusal'
  /**
   * A relation of a contact without an account in the target — one the run
   * sends without its account, outside the clone, or one the target held
   * already without one: a contact without an account is private, and the
   * target refuses its relations. The run holds them back. Its detail counts
   * the accounts to add to the clone (`accountsToAdd`) and the target's
   * contacts without one (`targetContactsWithoutAccount`).
   */
  | 'private_contact';

/** `blocking`: rows will be refused; `warning`: rows may be, or change; `info`: nothing is refused. */
export type ForgeGapSeverity = 'blocking' | 'warning' | 'info';

/** What the user may decide about a gap, each recorded in `ForgeConfig`. */
export type ForgeGapDecisionKind =
  | 'map_value'
  | 'leave_empty'
  | 'set_default'
  | 'truncate'
  | 'map_record_type'
  | 'exclude_object'
  | 'skip_rows'
  | 'ignore';

/** Where a gap was found. */
export type ForgeGapSource = 'metadata' | 'simulation' | 'rehearsal';

/** One gap. Never a record's data: a picklist value at most, or lengths and counts. */
export interface ForgeGap {
  /** Stable across reads: `forgeGapId(kind, object, field, recordType, value)`. */
  id: string;
  kind: ForgeGapKind;
  severity: ForgeGapSeverity;
  source: ForgeGapSource;
  objectApiName: string;
  field?: string;
  /**
   * The target record type's name (`ns__DeveloperName` for a package's), when
   * the gap holds for one.
   */
  recordType?: string;
  /** A picklist value, or a status code for a rehearsal refusal; never a text value. */
  value?: string;
  /** How many rows of the run it touches (0 when read from metadata alone). */
  rows: number;
  /** What the gap is about: allowed values, a length, a rule's name and message… */
  detail?: Record<string, string | number | boolean | string[]>;
  /** The decisions the user can make about it, in the order they are offered. */
  decisions: ForgeGapDecisionKind[];
  /** What the run does about it when the user decides nothing. */
  defaultDecision?: ForgeGapDecisionKind;
}

/**
 * Why a row of a rehearsal got no verdict:
 * - `parent_refused`: a record it names, which the run creates, was refused —
 *   or, of a row the platform writes itself, the record it writes it with;
 * - `beyond_a_call`: the records it needs before it are more, or deeper, than
 *   one transaction holds;
 * - `call_budget`: the rehearsal used the calls it said it might before the
 *   row's turn came;
 * - `platform_record`: it names a record the platform writes itself with one of
 *   the run, whose id no call knows, or hangs from one that does;
 * - `record_linked`: left to the platform, which writes it with a record the
 *   run creates, while the calls showed that record linked to one that exists:
 *   the run links it to the target's own, or sends it, and no call did. The
 *   relation of a contact held without an account, it holds back.
 */
export type ForgeRehearsalNotJudgedReason =
  | 'parent_refused'
  | 'beyond_a_call'
  | 'call_budget'
  | 'platform_record'
  | 'record_linked';

/**
 * The platform's own verdict on the rows a run would write, from a rehearsal:
 * a sample of them created in the target inside one transaction per call,
 * which the call then fails on purpose, so that every write is rolled back.
 */
export interface ForgeRehearsal {
  /** Each refusal, as a gap (`source: 'rehearsal'`): the status code, the field, how many rows. */
  gaps: ForgeGap[];
  /** Rows the run would create. */
  rows: number;
  /** Rows sent: the sample, with the records the run creates that its rows name. */
  sampled: number;
  /** Rows sent that got a verdict. */
  judged: number;
  /** Rows judged that would save. */
  passed: number;
  /**
   * Rows judged that the target refused for a record it already holds, named
   * in its refusal: the run links to that record, as its writer does, and the
   * rows under it are judged with it as their parent. Neither saved nor
   * refused; absent from a rehearsal that counted none apart.
   */
  linked?: number;
  /**
   * Rows judged that a duplicate rule of the target refused, and that the run
   * links only if the rule matched them on values written as read: those of a
   * run that writes values of its own, and those whose refusal names no
   * record, which the run sends again on their own to learn it. Apart from
   * `linked`, and never saved; absent from a rehearsal that counted none apart.
   */
  linkedIfMatchedAsRead?: number;
  /**
   * Rows sent that got no verdict, and the rows left to the platform with a
   * record the calls showed refused, or linked to one that exists.
   */
  notJudged: number;
  /** Per object, the rows that got no verdict and why. */
  notJudgedWhy: Array<{
    objectApiName: string;
    rows: number;
    reason: ForgeRehearsalNotJudgedReason;
  }>;
  /**
   * Updates the run makes after its inserts — the lookups a second pass fills
   * in, the statuses it gives back — each of one record.
   */
  updates: number;
  /**
   * Updates sent that got a verdict: in the call that created their record,
   * after its inserts and before the step that rolls it back. Up to 19, every
   * update is sent; past that, one per object and set of fields.
   */
  updatesJudged: number;
  /** Updates judged that would save. */
  updatesPassed: number;
  /**
   * Updates of the run no judged update stands for: one of a record the
   * target already held, which a rehearsal never writes; one whose record was
   * refused, or that no call could hold; and those of its shape.
   */
  updatesNotRehearsed: number;
  /**
   * Per object, the rows read that the run does not send, the platform writing
   * them itself with a record the run creates: counted as the run counts them
   * (`ExecutionSummary.writtenByThePlatform`), and in none of the counts
   * above. One written with a record the calls showed refused, or linked to
   * one that exists, is not among them, but among `notJudged`. Absent when
   * there are none.
   */
  writtenByThePlatform?: Array<{ objectApiName: string; rows: number }>;
  /** Composite calls sent. */
  calls: number;
  /** Composite calls planned before the first was sent. */
  plannedCalls: number;
}

/** How far a rehearsal has got, for the line Review shows under its action. */
export interface ForgeRehearsalProgress {
  /**
   * `reading`: reading and preparing the rows as the run would, nothing sent
   * to the target; `confirming`: waiting on the user's answer; `rehearsing`:
   * sending the calls.
   */
  phase: 'reading' | 'confirming' | 'rehearsing';
  /** The object being read, while reading. */
  objectApiName?: string;
  /** The call under way, and the calls planned, while rehearsing. */
  call?: number;
  calls?: number;
}

/** What a read of the target's gaps found, and what it could not read. */
export interface ForgeTargetGaps {
  gaps: ForgeGap[];
  unread: Array<{ part: string; reason: string }>;
  requests: number;
}

/**
 * A decision of the run's config, as the run applied it: what it changed, and
 * on how many rows. A value, at most a picklist value or a record type's name,
 * or the default the user gave; never a record's own data.
 */
export interface ForgeDecisionApplied {
  kind: Extract<
    ForgeGapDecisionKind,
    'map_value' | 'leave_empty' | 'set_default' | 'truncate' | 'map_record_type' | 'skip_rows'
  >;
  objectApiName: string;
  field?: string;
  /** The target record type a picklist mapping is scoped to. */
  recordType?: string;
  /** The value or record type read; absent for a default and a cut. For rows held back, the value they hold. */
  from?: string;
  /** What the rows got instead; absent when the field was left out, or cut. */
  to?: string;
  rows: number;
}

/** What a node keeps of a personal field beside its name: of one of numbers, the digits it takes too. */
export interface ForgePiiFieldFacts extends NumberRoom {
  /** The field's Salesforce type. */
  type: string;
  /** Set when the source requires the field: a run that would empty it makes a value up. */
  required?: true;
  /** Set when the org computes the field: no run writes it, and no copy holds the source's value. */
  computed?: true;
  /**
   * Set on the `Name` of an object an admin added whose own fields say its
   * records are people, a first or last name, a birthdate, a private email or
   * phone: the mode `everything` replaces it as a person's whole name.
   */
  ofItsPeople?: true;
}

/**
 * A node in the Forge dependency graph representing a single SObject.
 *
 * Tracks record/field counts, processing status, PII fields, and errors.
 */
export interface ForgeGraphNode {
  /** Salesforce API name of the object (e.g. 'Account') */
  objectApiName: string;
  /**
   * The object's label, as discovery's describe of the source gave it: what a
   * sentence names a record of the object by ("Open the Invoice cloned"),
   * where the graph and the tables name the object by its API name. Absent
   * when the describe failed, and on a graph built before it was kept.
   */
  label?: string;
  /** Number of records to be processed for this object */
  recordCount: number;
  /**
   * Whether nobody counted this node's records, so its `recordCount` is a
   * placeholder zero rather than an empty table.
   *
   * Discovery counts every table it reaches. A starter template's graph skips
   * discovery and starts each count at zero, and Review read those zeros as
   * counted: "Will clone 0 objects", every object of the template "Skipped
   * (empty)", before a run that clones them all. The run counts what it
   * reads. Absent on every node discovery counted.
   */
  recordCountUnknown?: boolean;
  /**
   * Whether `recordCount` is the org's own approximation rather than a count.
   *
   * A clone of the whole org counts each object it takes, and an object whose
   * count timed out keeps the figure the org's record-count endpoint gave for
   * it rather than being left out: the run copies every record it reads,
   * whatever the figure said. Absent on every node that was counted.
   */
  recordCountApproximate?: boolean;
  /** Number of fields included in the operation */
  fieldCount: number;
  /** Current processing status of this node */
  status: ForgeNodeStatus;
  /** Processing progress from 0 to 100 */
  progress: number;
  /** Whether this node is included in the current operation */
  included: boolean;
  /**
   * Whether the user took this node out of the run on the Forge page.
   *
   * Discovery leaves nodes out too — the empty tables, the objects it could
   * not describe or count — and never marks them. A run treats a node the user
   * left out as an object excluded by name: it holds back the rows that cannot
   * be written without one of its records, and says so. Unmarked, those rows
   * were sent, and the target refused each. Absent on a graph built before
   * the page marked them, and on every node the user did not take out.
   */
  leftOutByUser?: boolean;
  /** API names of fields detected as containing PII */
  piiFields: string[];
  /**
   * What discovery's describe of the source said of the fields of
   * `piiFields`, by API name: what the compliance report says a run writes
   * each with. Absent on a node with none, on a graph built before they were
   * kept, and for a field only the org's classification names.
   */
  piiFieldFacts?: Record<string, ForgePiiFieldFacts>;
  /** API names of fields selected for anonymization */
  anonymizeFields: string[];
  /**
   * The checkboxes recognized as personal by name or label that say what the
   * person chose, an opt-out or a refusal: in neither list above, as every
   * run copies them as the source holds them, and named for whoever
   * anonymizes. Those the org alone classifies are in the read of its
   * classification (`ForgeClassificationRead.copied`). Absent when none.
   */
  optOuts?: string[];
  /**
   * The fields of `piiFields` the source org classifies as personal in Setup
   * (Compliance Categorization, Data Sensitivity Level), by API name: read
   * for the objects of a run that anonymizes, and anonymized as the fields
   * the detector names are. A field the detector names too is in both.
   * Absent until the classification is read.
   */
  orgClassified?: Record<string, OrgFieldClassification>;
  /** Topological level in the dependency graph (0 = root). Set during discovery. */
  level: number;
  /** Number of successfully processed records. Updated during execution. */
  successCount: number;
  /** Number of failed records. Updated during execution. */
  failureCount: number;
  /** Error messages accumulated during processing */
  errors: string[];
  /** Number of createable fields (can be set on insert). */
  createableFieldCount: number;
  /** Estimated data size in MB for this object. */
  estimatedSizeMB: number;
  /** Estimated API calls for this object. */
  estimatedApiCalls: number;
  /** Batch strategy override (default: 'auto'). */
  batchStrategy: ForgeBatchStrategy;
}

/**
 * An edge in the Forge dependency graph representing a relationship
 * between two SObjects.
 */
export interface ForgeGraphEdge {
  /** API name of the parent (source) object */
  sourceObject: string;
  /** API name of the child (target) object */
  targetObject: string;
  /** Salesforce relationship name (e.g. 'Contacts') */
  relationshipName: string;
  /** Type of the Salesforce relationship */
  type: 'master-detail' | 'lookup';
  /**
   * Whether the child cannot be written without this parent.
   *
   * A lookup that may be left null can be nullified at insert and repaired by
   * the second pass, so the order of the two objects does not matter much.
   * One that may not has to be written first or the child is refused outright
   * and there is nothing left for the second pass to repair. Optional: an
   * edge that does not say is treated as the forgiving kind.
   */
  required?: boolean;
  /**
   * Whether a row of the child can be written with this lookup set, at insert
   * or by the second pass's update: false when no field of the child that
   * names the parent can be set by either — a person account's
   * `PersonContactId`, a quote's `AccountId`. The platform fills such a field
   * itself, so the edge orders nothing: neither the write order nor the plan
   * waits on it, and a parent that fails takes nothing down through it. It
   * stays in the graph for what it reaches: a scoped read follows it to the
   * rows under a parent in scope. Optional: an edge that does not say is one
   * a row can set.
   */
  settable?: boolean;
  /**
   * Whether a field of the child that names the parent is one only an insert
   * sets: createable, not updateable — an email's case. The second pass
   * fills in a lookup by an update, which the platform refuses for it, so a
   * row written before its parent keeps it empty for good: the parent goes
   * first wherever the required edges leave the order free. Not a parent the
   * child cannot be written without, unless `required` says so too. Optional:
   * an edge that does not say is one an update can set.
   */
  insertOnly?: boolean;
  /**
   * False for a relation between two objects of the graph that discovery read
   * at its last depth and did not walk through: it says what a row of the
   * child goes without when the parent is left out, and which of the two is
   * written first, and brings nothing — no read takes the rows under that
   * parent, and the picture of the graph does not draw it. Optional: an edge
   * that does not say is one discovery followed.
   */
  followed?: boolean;
}

/**
 * Complete dependency graph for a Forge operation.
 *
 * Contains all objects (nodes), their relationships (edges),
 * and aggregated size/duration estimates.
 */
export interface ForgeGraph {
  /** All SObject nodes in the graph */
  nodes: ForgeGraphNode[];
  /** All relationship edges between nodes */
  edges: ForgeGraphEdge[];
  /** Total number of records across all nodes */
  totalRecords: number;
  /** Estimated total data size in megabytes */
  estimatedSizeMB: number;
  /** Estimated total duration of the operation in seconds */
  estimatedDurationSeconds: number;
  /** True when discovery stopped at one of its limits and the graph is incomplete. */
  truncated?: boolean;
  /**
   * The objects discovery had examined, empty tables included, when it is
   * having examined its most that stopped it: a multiple of the node cap,
   * which raising the cap raises. Absent when the cap itself stopped it.
   */
  examined?: number;
  /**
   * The objects of the source org a clone of the whole org does not take,
   * each with why: never a node, so Review and the confirmation can name what
   * the run leaves behind rather than leave it out unsaid. Absent on a graph
   * walked from a root, whose objects are only those it reached.
   */
  leftOut?: ForgeLeftOutObject[];
  /**
   * Set on the graph the history keeps of a clone of the whole org, which
   * keeps its nodes without their relations (`ForgeExecutionResult.leftOutCounts`):
   * run as it is, its parents would go unordered and its lookups unmapped,
   * so a run of it is refused, and the org discovered again. Absent from
   * every graph discovery builds.
   */
  withoutEdges?: true;
  /**
   * Set on the graph a run that anonymizes keeps: the personal fields its
   * nodes name and do not select were left as they are by who started it.
   * Absent, nothing says so: a version before 1.96.0 ran it, which could take
   * for such a choice the fields another run had not anonymized.
   */
  leftAsChosen?: true;
  /**
   * The API requests the panel's discovery of this graph sent each org, as
   * its reads sent them: what Review says discovery cost, before any row is
   * read. Absent from a graph the session's cache served, which sent
   * nothing; and from a graph a run or its history carries, which no
   * schema keeps it in (`forgeGraphSchema`).
   */
  discoveryRequests?: { source: number; target: number };
  /**
   * The read of how the source org classifies the fields of the graph's
   * objects, once it was made: the Tooling requests it sent, and the objects
   * whose read the org refused, with its answer. Absent until it is read.
   */
  classification?: ForgeClassificationRead;
}

/** What the read of how the source org classifies the fields of a graph sent, and what it was refused. */
export interface ForgeClassificationRead {
  /**
   * The objects it was read for, as Review keeps them: one put back in the run
   * since is read in its turn. Absent, it was read for every object of the run.
   */
  readFor?: string[];
  /** Tooling requests sent: one per object, and one more for Contact behind person accounts. */
  requests: number;
  /** The objects whose read the org refused, with its answer: their fields stand as the detector names them. */
  refused: Array<{ objectApiName: string; message: string }>;
  /**
   * The fields the org classifies as personal that the user the source is
   * read as cannot see: not read, so not copied. Absent when none.
   */
  hidden?: Array<{
    objectApiName: string;
    fieldApiName: string;
    classification: OrgFieldClassification;
  }>;
  /**
   * The fields the org classifies as personal that a run copies as the source
   * holds them, and why: a checkbox, which the mode `everything` alone unticks
   * (`forgeClassificationInMode`); what the person chose (`optOut`: an
   * opt-out, a refusal or a consent), which no run unticks, as the copy would
   * say they chose otherwise; a time, which no method replaces. Absent
   * when none.
   */
  copied?: Array<{
    objectApiName: string;
    fieldApiName: string;
    classification: OrgFieldClassification;
    kind: 'checkbox' | 'optOut' | 'time';
  }>;
}

/** How the source org classifies the fields of the objects of a graph, as `forge:classification` answers. */
export interface ForgeClassificationResult extends ForgeClassificationRead {
  /** Per object read, the fields a run writes that its classification designates as personal. */
  objects: Array<{ objectApiName: string; fields: Record<string, OrgFieldClassification> }>;
}

/**
 * The texts of a run's objects whose values read as the first and last name of
 * a person, as `forge:texts-like-names` answers: counts over the last records
 * of the source, with the names of the objects and fields, never a value.
 */
export interface ForgeTextsLikeNames {
  /** The most records read of an object. */
  rowsMost: number;
  /** Per object read, how many records were, and how many hold such a value in each field that has one. */
  objects: Array<{
    objectApiName: string;
    rows: number;
    fields: Array<{ fieldApiName: string; count: number }>;
  }>;
  /** Queries sent. */
  requests: number;
  /** The objects the org refused to read, with its answer. */
  refused: Array<{ objectApiName: string; message: string }>;
  /** The objects not read: past the most one read takes, or past its time. */
  notRead: string[];
}

/**
 * Why a clone of the whole org leaves an object of the source org out.
 *
 * - `missingInTarget`: the target org has no such object.
 * - `notQueryable`: the source org does not let the user query it.
 * - `empty`: the source holds no record of it.
 * - `unreadable`: the source refused to count or read it.
 * - `notWritable`: the target does not let the user create, edit and delete
 *   its records, which the run's insert, its second pass and a rewind need;
 *   `detail: 'feature'` when a feature or licence the target has not turned
 *   on keeps it closed even to a user with Modify All Data, `'parent'` when
 *   no permission set opens it and the records it hangs from may.
 * - `createOnly`: the target lets the user create its records, but not edit
 *   them (`detail: 'noEdit'`) or not delete them (`'noDelete'`), or neither
 *   (no `detail`): the run's second pass edits what it wrote, and its
 *   removal and a rewind delete it.
 * - `setup`: users, permissions and the rest of setup, the org's logs and
 *   jobs, and what no user can create in the target, not even one with
 *   Modify All Data; `detail: 'noLayout'` when it is one the org gives no
 *   page layout.
 * - `platformCreated`: records Salesforce alone creates as a feature runs —
 *   approvals, Einstein's insights, invoices and the like.
 * - `metadata`: served by the Tooling API: deployed, not kept as data.
 * - `chatter`, `history`, `sharing`, `changeEvent`: a feed, a history
 *   object, a sharing object, a change event — what the org keeps itself.
 * - `unsupportedKind`: a big object, an external or Data Cloud object, a
 *   Knowledge version or a platform event.
 * - `customSetting`: a custom setting the run was not asked to take:
 *   configuration — an integration's endpoint, a switch an admin flipped —
 *   which no clone writes into another org unasked.
 * - `files`: a file or what hangs on one, copied with the records it hangs
 *   on rather than as an object of its own (`detail: 'withTheirRecords'`),
 *   or a document of the Documents tab.
 * - `excludedByUser`: the user asked for it to be left out.
 * - `notDescribed`: its describe could not be read.
 */
export type ForgeLeftOutReason =
  | 'missingInTarget'
  | 'notQueryable'
  | 'empty'
  | 'unreadable'
  | 'notWritable'
  | 'createOnly'
  | 'setup'
  | 'platformCreated'
  | 'metadata'
  | 'chatter'
  | 'history'
  | 'sharing'
  | 'changeEvent'
  | 'unsupportedKind'
  | 'customSetting'
  | 'files'
  | 'excludedByUser'
  | 'notDescribed';

/** An object of the source org a clone of the whole org leaves out, with why. */
export interface ForgeLeftOutObject {
  objectApiName: string;
  reason: ForgeLeftOutReason;
  /**
   * More of why, where there is more to say. Either one of the words the page
   * translates — `noLayout` for setup the org gives no page layout,
   * `withTheirRecords` for a file the run copies with the records it hangs
   * on, `feature` and `parent` for an object the user may not create and
   * another user might, `noEdit` and `noDelete` for one they may create and
   * not edit, or not delete — or, for an object `unreadable` or `notDescribed`,
   * the org's own words, shown as the org said them.
   */
  detail?: string;
}

/**
 * How many objects a clone of the whole org left out for one reason: what its
 * entry in the history keeps of `ForgeGraph.leftOut`, which lists thousands
 * of them by name (`ForgeExecutionResult.leftOutCounts`).
 */
export interface ForgeLeftOutCount {
  reason: ForgeLeftOutReason;
  count: number;
}

/**
 * A Bulk API job a run closed and could not read back that was still running
 * — or could not be read at all — when the run gave back the mute of the
 * target's automation (`ForgeExecutionResult.bulkJobsPastMute`).
 */
export interface ForgeBulkJobPastMute {
  objectApiName: string;
  /** The id the org gave the job; absent when its close went before the org told it. */
  jobId?: string;
}

/**
 * The parts of the target's API requests a clone of the whole org takes, as
 * its dry run says them apart: its own writes, the checkpoint taken first,
 * the lease of the mute, the read-backs, the deliverability read and the fit.
 */
export interface ForgeWholeOrgRequestParts {
  run: number;
  checkpoint?: number;
  mute?: number;
  readBack?: number;
  deliverability?: number;
  fit?: number;
  /** The records a duplicate rule may refuse, each sent again on its own, at most. */
  duplicates?: number;
}

/**
 * One of an org's allowances of the day as the dry run of a clone of the
 * whole org weighs it: what the run takes against what is left, `near` when
 * it would leave less than a tenth, or why what is left could not be read.
 */
export type ForgeWholeOrgAllowanceCheck =
  | {
      verdict: 'fits' | 'near' | 'exceeds';
      estimate: number;
      max: number;
      remaining: number;
      parts?: ForgeWholeOrgRequestParts;
    }
  | { verdict: 'unread'; estimate: number; unread: string; parts?: ForgeWholeOrgRequestParts };

/**
 * A storage of the target as the dry run of a clone of the whole org weighs
 * it, in MB. Of the data storage, `automationMB` is the part of `estimateMB`
 * the target's automation that still runs creates under the records, counted
 * with them; absent when nothing is.
 */
export type ForgeWholeOrgStorageCheck =
  | {
      verdict: 'fits' | 'near' | 'exceeds';
      estimateMB: number;
      maxMB: number;
      remainingMB: number;
      automationMB?: number;
      /** Of `remainingMB`, what runs from this machine wrote that the org has not counted yet: taken off. */
      uncountedWrites?: UncountedWrites;
    }
  | { verdict: 'unread'; estimateMB: number; unread: string; automationMB?: number };

/**
 * Why a run that writes the events of an org invites no user in the target,
 * where Salesforce then makes no copy of them in an invitee's calendar: it
 * gives its records to the user it writes as (`owners`), it does not take
 * `EventRelation` (`relations`), both, or it copies no user in any case
 * (`never`).
 */
export type EventInvitesNobody = 'owners' | 'relations' | 'ownersAndRelations' | 'never';

/** The copies of events in the calendars of the users they invite, which no run writes. */
export interface EventCopiesLeftOut {
  objectApiName: string;
  rows: number;
  /** Why none of those users is invited in the target; absent when they are, and Salesforce makes the copies. */
  invitesNobody?: EventInvitesNobody;
}

/**
 * A refusal the run of a clone of the whole org would meet at its write gate,
 * as its dry run names it: the code such a run is refused under, the host's
 * words, and what a stop of that code carries (`ForgeRunGateStop`). A code
 * the page has no sentence of its own for is said in the host's words.
 */
export interface ForgeWholeOrgRefusal extends Pick<
  ForgeRunGateStop,
  'storage' | 'api' | 'readBound' | 'sample'
> {
  code: string;
  message: string;
  /** For a checkpoint first refused: the take's refusal. */
  refusal?: { code: string; message: string };
}

/**
 * What the dry run of a clone of the whole org says, stopped at its write
 * gate once the source is counted: past the counts, only the ids of the
 * records its run would hold back or leave aside and of the contact roles
 * the platform writes itself read, and the size of the emails and files;
 * nothing written, no journal kept. Its answer carries it beside the result
 * (`forge:execute:response`).
 */
export interface ForgeWholeOrgDryRun {
  /** Per object, the records the run would insert, the most first, and how many go in Bulk API jobs or by REST. */
  wouldInsert: Array<{ objectApiName: string; rows: number; jobs: number; byRest: number }>;
  /** The records in all. */
  totalRows: number;
  /** The target's API requests, every part together, against what it has left today. */
  targetRequests: ForgeWholeOrgAllowanceCheck;
  /** The requests its reads would still take of the source, against what the source has left today. */
  sourceRequests: ForgeWholeOrgAllowanceCheck;
  /** The target's daily Bulk API batches its jobs would take; absent when it would send none. */
  bulkBatches?: ForgeWholeOrgAllowanceCheck;
  /** The data storage its records would take, emails by their text, against what the target has left. */
  storage: ForgeWholeOrgStorageCheck;
  /**
   * The files it would copy against the target's file storage: absent when it
   * copies none, `unmeasured` when the source would neither sum nor list them.
   */
  files?: { count: number; check: ForgeWholeOrgStorageCheck } | { unmeasured: true };
  /** The seconds its writes would take, about. */
  durationSeconds: number;
  /**
   * What it leaves out: the objects of the source, each with why, how many
   * for each reason, and of the objects it writes, the rows it would not
   * write.
   */
  leftOut: {
    objects: ForgeLeftOutObject[];
    counts: ForgeLeftOutCount[];
    rows?: {
      writtenBefore: number;
      heldBack: Array<{ objectApiName: string; rows: number }>;
      /** Rows held back for a record type the target has none of, which it would refuse. */
      recordTypeNotInTarget?: Array<{ objectApiName: string; rows: number }>;
      byThePlatform?: Array<{ objectApiName: string; rows: number }>;
      linkedByValue?: Array<{ objectApiName: string; rows: number; fields: readonly string[] }>;
      /** Rows held back with a record they cannot be written without, held back itself. */
      withoutParent?: Array<{ objectApiName: string; rows: number }>;
      /** Rows left aside: a lookup they may not leave empty names a record the source does not hold. */
      noParentInSource?: Array<{ objectApiName: string; rows: number }>;
      /** Rows left aside: a lookup they may not leave empty names a record outside its object's filter. */
      outsideFilter?: Array<{ objectApiName: string; rows: number }>;
      /** Rows linked to the target's own record of the same standing, never written: the standard price book. */
      linkedToTarget?: Array<{ objectApiName: string; rows: number }>;
      /** Prices in a currency the target lacks, left out for the source's own price in the currency written. */
      currencyReplaced?: Array<{ objectApiName: string; rows: number }>;
      /** Copies of events in the calendars of the users they invite, and why it invites none there. */
      eventCopies?: EventCopiesLeftOut[];
      /** Series of events or tasks, written as their occurrences, and what hangs from one. */
      series?: Array<{ objectApiName: string; rows: number }>;
    };
  };
  /** Per object it writes, the personal fields it would copy as they are. */
  personalAsIs: Array<{ objectApiName: string; fields: string[] }>;
  /** Every refusal the run would meet, in the order it meets them; none when it would go through. */
  wouldBeRefused: ForgeWholeOrgRefusal[];
  /**
   * Of the accounts it writes, the source's person accounts the target, which
   * has none, takes as business accounts, their contacts going in as
   * contacts of their own. Absent when none is.
   */
  personAccountsAsBusiness?: number;
  /**
   * Of a sample (`ForgeConfig.sample`), what it drew and how, said before the
   * rest: the counts above are then the plan's. Absent when every record is
   * copied.
   */
  sample?: WholeOrgSample;
}

/**
 * The first bound that held a sample of the whole org, past which the next
 * share would not fit: the target's data storage, the MB asked
 * (`--fit-within`), the records asked (`--max-total`), the target's daily
 * API requests or Bulk API batches, the source's daily API requests;
 * `heavyRoots` when every root fits but those set aside, each past a tenth
 * of the room the target has (`WholeOrgSample.heavyRoots`), the share then
 * every other root; `whole` when the whole org fits, and copying every
 * record is the better run; `draw` when every root of a draw held to a
 * window or filters on its roots fits: all the roots it may take are in it,
 * and widening those takes more — never the whole org, which the draw did
 * not weigh. Strata alone keep every root in the draw, and say `whole`.
 */
export type WholeOrgSampleLimit =
  | 'storage'
  | 'within'
  | 'maxTotal'
  | 'targetRequests'
  | 'bulkBatches'
  | 'sourceRequests'
  | 'heavyRoots'
  | 'whole'
  | 'draw';

/**
 * What a sample of the whole org may take, and what it is drawn from: "3.6 MB
 * the sample may take (80 % of 5 MB left, 0.5 MB off for rounding, 0.1 MB for
 * flows)".
 */
export interface WholeOrgSampleBudget {
  /** The bytes the sample's records may take: the least of the bounds below, the room of the target's automation taken off. */
  bytes: number;
  /**
   * What the target's `/limits` say it has left and holds, in MB, the share
   * of what is left past `roundingMB` the sample may take, and the MB kept
   * for that rounding: absent together when the target would not say, the
   * sample then held to `withinMB` or `maxTotal` alone.
   */
  remainingMB?: number;
  maxMB?: number;
  share?: number;
  roundingMB?: number;
  /**
   * The MB kept, past the rounding, for what runs from this machine wrote to
   * the target that its `/limits` had not counted yet as the sample was drawn
   * (`UncountedWrites`); absent when nothing was.
   */
  uncountedMB?: number;
  /** The MB kept for what the target's automation that still runs creates under the sample's records; absent when none is. */
  automationMB?: number;
  /** The MB asked (`ForgeSampleOptions.withinMB`); absent when none was. */
  withinMB?: number;
  /** The records asked (`ForgeSampleOptions.maxTotal`); absent when none was. */
  maxTotal?: number;
  /** What held it; before the sample is drawn, which bound gives `bytes`. */
  limitedBy: WholeOrgSampleLimit;
}

/**
 * Why a sample copies an object whole, every record of it, and draws none of
 * it: reference data matched by name, never written; the price catalog, when
 * it fits a quarter of the room the target has — what it has left, the MB
 * and records asked aside — and the records per object; a small parent, an
 * object of few records that drawn objects name and that needs none of
 * theirs to be written, while the small parents fit a quarter of that room;
 * or `asked` (`ForgeSampleOptions.whole`).
 * Whole, an object carries no draw down: a lookup to it would let every
 * record naming it in.
 */
export type WholeOrgSampleWholeReason = 'referenceData' | 'catalog' | 'smallParent' | 'asked';

/** An object a sample copies whole, and why. */
export interface WholeOrgSampleWhole {
  objectApiName: string;
  why: WholeOrgSampleWholeReason;
}

/**
 * Why a sample leaves a record out that its draw reached, never sent: a
 * lookup it cannot be written without names a record the source does not
 * hold (`noParentInSource`), one outside its object's filter
 * (`outsideFilter`), one of an object the run leaves out (`excludedObject`),
 * or one so left out itself (`withoutParent`); or its own record type is
 * closed to the user the run writes as (`heldBack`), or one the target has
 * none of (`recordTypeNotInTarget`) — the words a run's gate says them in.
 */
export type WholeOrgSampleDropReason =
  | 'noParentInSource'
  | 'outsideFilter'
  | 'excludedObject'
  | 'withoutParent'
  | 'heldBack'
  | 'recordTypeNotInTarget';

/**
 * What a sample keeps of one object, of what the source holds, and how each
 * record came in: drawn as a root, reached under a record above it, copied
 * as a record a kept one names, or with the whole object.
 */
export interface WholeOrgSampleObject {
  objectApiName: string;
  /** The records the source holds, as the plan counted them. */
  sourceRows: number;
  /** The records the sample keeps: `roots` + `below` + `asParents`, or all of them for an object copied whole. */
  kept: number;
  roots: number;
  below: number;
  asParents: number;
  /** Set on an object copied whole; why, in `WholeOrgSample.whole`. */
  whole?: true;
  /**
   * The children the cap on each relation left out (`children`), by the
   * lookup of this object that names their parent. Absent when none was.
   */
  childrenCut?: Array<{ field: string; rows: number }>;
  /**
   * Of a draw held to a window or a filter on the object's roots, the roots
   * the source holds of the object and those in the draw: the share is of
   * the second. Absent from an object the draw does not restrict, and the
   * first from one the window cannot date, which is not counted.
   */
  rootsInTheSource?: number;
  rootsInTheDraw?: number;
}

/**
 * How a sample chose its roots, when it was told to (`window`, `rootWhere`,
 * `strata`): the window with its instants resolved — `lastDays` kept beside
 * them —, the objects drawn that have no such date and so no root in the
 * draw, the filter of each object's roots, and per stratified object the
 * roots and the roots kept of each value, the fifty most first, the others
 * counted (`more`). A record type is named by its DeveloperName, a picklist
 * value as the API writes it, an owner or another lookup by its id.
 */
export interface WholeOrgSampleRoots {
  window?: ForgeSampleWindow;
  notWindowed?: string[];
  where?: Array<{ objectApiName: string; where: string }>;
  strata?: Array<{
    objectApiName: string;
    field: string;
    values: Array<{
      value: string | boolean | null;
      label?: string;
      roots: number;
      kept: number;
    }>;
    more?: number;
  }>;
}

/**
 * A master of a sample that keeps part of its details: copied whole, of the
 * details the source holds, those the sample keeps (`kept`, `sourceRows`);
 * drawn, its records brought in as a parent (`asParents`), whose details come
 * only as far as the sample drew them on their own.
 */
export interface WholeOrgSamplePartialMaster {
  /** The master object. */
  objectApiName: string;
  /** The detail object, and its field that names the master. */
  details: string;
  field: string;
  kept?: number;
  sourceRows?: number;
  asParents?: number;
}

/**
 * What a sample of the whole org drew, how, and what it left out: what the
 * dry run says before anything is written, and the command line's
 * `wholeOrg.sample`. Counts and names; the ids are in the plan, on disk, but
 * for the roots set aside.
 */
export interface WholeOrgSample {
  /** The options it was drawn with, each as applied: an option left out, at its default. */
  seed: number;
  draw: ForgeSampleDraw;
  floor: number;
  parents: ForgeSampleParents;
  children: number | 'all';
  /** The share of each object's roots the sample keeps, 0 to 1. */
  share: number;
  budget: WholeOrgSampleBudget;
  /** The records it keeps in all, and the data storage they take. */
  rows: number;
  storageBytes: number;
  /** Per object it keeps a record of, the most first. */
  objects: WholeOrgSampleObject[];
  /** The objects copied whole, and why. */
  whole: WholeOrgSampleWhole[];
  /**
   * The roots set aside: each would have brought in more than a tenth of
   * the room the target has — what it has left, the MB and records asked
   * aside, so that a smaller sample sets aside the same roots —, by the
   * relation that swells it — the child object and its lookup. Named by id,
   * the one id the report holds, so that it can be left out or looked at.
   */
  heavyRoots: Array<{
    objectApiName: string;
    id: string;
    rows: number;
    relation: { objectApiName: string; field: string };
  }>;
  /** Records the draw reached and left out, per object and why. */
  dropped: Array<{ objectApiName: string; rows: number; reason: WholeOrgSampleDropReason }>;
  /** Lookups of the records kept that are written empty, per object and field. */
  leftEmpty: Array<{ objectApiName: string; field: string; rows: number }>;
  /**
   * The objects of the run whose source holds records of which the sample
   * keeps none: said apart, never as empty. `noRootInTheDraw`: the window
   * or the filter of its roots left it none to draw.
   */
  noRecordDrawn: Array<{ objectApiName: string; sourceRows: number; noRootInTheDraw?: true }>;
  /**
   * How the roots were chosen, when the sample was told to: see
   * {@link WholeOrgSampleRoots}. Absent from a draw among every root.
   */
  roots?: WholeOrgSampleRoots;
  /** The requests drawing the plan sent the source. */
  planRequests: { source: number };
  /**
   * The masters in the sample that keep part of their details, by the
   * detail's field naming them: what a master sums of its details — an
   * opportunity's amount of its line items, a roll-up summary — counts those
   * written alone. Run for real, opportunities copied whole kept 3 of their 4
   * line items, and nothing said their amounts were short. Absent when there
   * are none.
   */
  partialMasters?: WholeOrgSamplePartialMaster[];
  /**
   * The objects whose newest were taken in the order of their ids, having no
   * creation date the org orders by — the roots of a draw of the most recent
   * (`draw: 'recent'`), or the children a record kept under the cap
   * (`children`) where it left some out: an object's ids follow the making of
   * its records within a load, not from one load to the next. Absent when
   * there are none.
   */
  newestByIds?: string[];
  /**
   * The objects whose oldest roots were taken in the order of their ids, of
   * a draw of the oldest (`draw: 'oldest'`), having no creation date the org
   * orders by. Absent when there are none.
   */
  oldestByIds?: string[];
  /**
   * The plan on disk: its path, the SHA-256 of its ids, when it was drawn,
   * and whether by this run or by a dry run it takes up — the panel's last
   * Simulate, or the command line's `--fit-plan`. `drawnAgain` says why a run
   * drew its own when a plan was at hand: the simulation's was more than a
   * day old, set up otherwise, held records of an object the run no longer
   * reaches (`objectsNotReached`), or was taken up by a run that wrote with
   * it already (`planTaken`), or the plan of the run it retries was gone
   * (`planGone`). `ofTheRunRetried` says a retry took up the plan of the run
   * it retries, which that run drew or took up in its turn. `takenUp` says a
   * run before this one — the one it retries, or the part of it a stop cut
   * short — wrote records already: only the rest of the plan may be left.
   */
  plan: {
    path: string;
    sha256: string;
    drawnAt: string;
    drawnBy: 'run' | 'dryRun';
    drawnAgain?: WholeOrgSampleDrawnAgain;
    ofTheRunRetried?: true;
    takenUp?: true;
  };
}

/**
 * Why a run of a sample drew its own plan when one was at hand: the
 * simulation's was a day old or more (`tooOld`), drawn for another setup
 * (`setUpOtherwise`), holds records of an object the run no longer reaches
 * (`objectsNotReached`), or taken up by a run that wrote with it already
 * (`planTaken`); or the plan of the run it retries was gone (`planGone`).
 */
export type WholeOrgSampleDrawnAgain =
  | 'tooOld'
  | 'setUpOtherwise'
  | 'objectsNotReached'
  | 'planTaken'
  | 'planGone';

/** What a run of a sample wrote of one object, beside what its plan kept. */
export interface WholeOrgSampleWritten extends WholeOrgSampleObject {
  /** Records of the plan written, or linked to a record the target held. */
  written: number;
  /** Records of the plan the source no longer held when the run read them: not written, and no failure. */
  goneSinceTheSample: number;
  /**
   * Records of the plan held back as the run read them: a record they
   * cannot be written without had changed since the plan. Failures: never
   * sent without it.
   */
  changedSinceTheSample: number;
}

/**
 * What a run of a sample of the whole org did, as its result and its entry in
 * the history keep it: how the sample was drawn, the plan by its SHA-256, and
 * per object what was written of it. No id: the plan's go with its journal.
 */
export interface WholeOrgSampleResult {
  seed: number;
  draw: ForgeSampleDraw;
  share: number;
  sha256: string;
  drawnAt: string;
  /**
   * Whether the run drew its plan or took up a simulation's, why it drew its
   * own when a simulation's was at hand, and whether it took up the plan of
   * the run it retries: what its question said, kept for its results. Absent
   * from a result kept before they were.
   */
  drawnBy?: 'run' | 'dryRun';
  drawnAgain?: WholeOrgSampleDrawnAgain;
  ofTheRunRetried?: true;
  /**
   * How its roots were chosen, as its results and its history say it: the
   * window, the objects whose roots were filtered and the fields they were
   * stratified by. The filters' text is in the run's config, the values of
   * the strata in its plan. Absent from a draw among every root.
   */
  roots?: { window?: ForgeSampleWindow; whereObjects?: string[]; strataFields?: string[] };
  objects: WholeOrgSampleWritten[];
  /**
   * Lookups the run wrote empty because they name a record outside its plan,
   * or one gone from the source since it, per object and field: no failure,
   * the run never setting out to write that record. Absent when none was.
   */
  leftEmpty?: Array<{ objectApiName: string; field: string; rows: number }>;
}

/**
 * What Review reads of the target before a sample is simulated: what every
 * record would take against what the target has left — "about 412 MB for
 * 4.5 MB left", and the offer of a sample past it —, what a sample may take
 * with the options asked, the objects it copies whole of itself, and about
 * what drawing it reads of the source.
 */
export interface ForgeSampleBudget {
  /** Every record of the whole org, by discovery's counts and the documented sizes, against the target's data storage. */
  wholeOrg: ForgeWholeOrgStorageCheck;
  /**
   * What a sample may take with the options asked, or their defaults when
   * every record is: absent when the target would not say its storage and no
   * bound was asked, which no sample can be drawn against.
   */
  budget?: WholeOrgSampleBudget;
  /** The objects the sample copies whole of itself, and why; those asked besides are the config's. */
  whole: WholeOrgSampleWhole[];
  /**
   * About the requests drawing the plan reads of the source with the draw
   * asked, by discovery's counts, against what the source has left today,
   * and the seconds it takes: past a tenth of the day, the draw `recent` or a
   * filter is offered. `atMost`: the draw is held to a window or filters on
   * its roots, which discovery's counts know nothing of — what it reads is at
   * most that. Strata drawn by date read a statement per value besides,
   * which no count of discovery tells.
   */
  planReads: { source: ForgeWholeOrgAllowanceCheck; seconds: number; atMost?: true };
}

/**
 * Where the drawing of a sample stands, before the run's gate: counting each
 * object's roots, reading their ids (`drawing`), closing the sample over the
 * records they reach and name (`closing`), cutting it to the budget
 * (`fitting`), keeping the plan on disk (`saving`).
 */
export interface ForgeSamplingProgress {
  step: 'counting' | 'drawing' | 'closing' | 'fitting' | 'saving';
  /** The object it is on, where the step goes object by object. */
  objectApiName?: string;
  /** Of a step that goes object by object, the objects done, of how many. */
  done?: number;
  total?: number;
  /** The records the plan has read so far. */
  rows: number;
  /** The requests it has sent the source so far, and about how many it was priced at. */
  requests: number;
  pricedAt?: number;
}

/**
 * An insert or upsert call a run sent and never had the answer of, which the
 * org may still be running: Salesforce lets one run for ten minutes at most,
 * and what it wrote is known once they have passed.
 */
export interface ForgeCallUnderway {
  objectApiName: string;
  /** Its rows no record of the org was found for. */
  rows: number;
  /** When it went, ISO 8601, by the clock of the machine that sent it. */
  sentAt: string;
  /** When it is over at the latest, ISO 8601, by the clock of the machine that looked for it. */
  until: string;
}

/**
 * What a run taken up waits for before it writes: the calls the part before
 * it left under way, looked for again until each is over or its rows are all
 * found. Said before each wait, and once more with no object as the last ends.
 */
export interface ForgeCallsAwaited {
  /** Per object, the rows of those calls not found yet; none once the wait is over. */
  objects: Array<{ objectApiName: string; rows: number }>;
  /** How long until the last of them is over at the latest, in milliseconds. */
  leftMs: number;
}

/** Sample of a record that failed insertion, with the platform errors. */
export interface ForgeExecutionErrorSample {
  /** Compact key=value summary of up to 4 fields, used for UI display. */
  recordSummary: string;
  /** Error messages returned by Salesforce — `STATUS_CODE: message` form. */
  messages: string[];
}

/** Aggregated error report for a single object during execution. */
export interface ForgeExecutionError {
  /**
   * API name of the object, or the key of the step of the run the report is
   * of, which `forgeReportName` says in words.
   */
  objectApiName: string;
  /** Stage where the failure happened. */
  stage: 'query' | 'insert' | 'scope';
  /** Number of records that failed at this stage. */
  failedCount: number;
  /** Total records attempted at this stage (0 for `'scope'` stage skips). */
  attemptedCount: number;
  /** Up to 3 sample failures, kept small enough to render in the wizard. */
  samples: ForgeExecutionErrorSample[];
  /**
   * Set on the report of reference data rows the target holds no match for by
   * name. Matched, never written, they are neither created nor failed, and
   * the run counts them among neither. The other `'scope'` reports that count
   * rows count the ones the run held back before sending them, which it
   * counts as failed. Absent from every other report.
   */
  referenceData?: boolean;
  /**
   * Set on the report of an object skipped whole: a record its rows cannot be
   * written without failed in this run, or the target takes no insert of it
   * and the clone holds records of it. `failedCount` counts the rows the run
   * had read of it, which it counts as failed; skipped before its read, or
   * read only to know whether the clone holds any, it counts none, the run
   * never having learned how many there were. The object is named either
   * way, where a `'scope'` report that counts no row is otherwise a note.
   * Absent from every other report.
   */
  skipped?: boolean;
  /**
   * Set on the report of records written as drafts, as the platform wants an
   * order or a contract, that the run could not give the status they have in
   * the source, or of Knowledge articles, which it creates as drafts, that the
   * run could not publish: the target refused it, or the run stopped first. They are in
   * the target and counted among the created: `failedCount` counts how many
   * stay drafts, which the run counts as failed nowhere. Absent from every
   * other report.
   */
  leftDraft?: boolean;
  /**
   * Of the records of a `leftDraft` report, how many may have their status:
   * the answer to the call that wrote it never came, or the target did not
   * say whether they are still drafts. Absent when it said so of each.
   */
  perhapsDraft?: number;
  /**
   * Set on the report of records left drafts because the run excludes what
   * their status needs: they are in the target, as those of `leftDraft` are,
   * and the run, which did as it was asked, ends no less a success for them.
   * Absent from every other report.
   */
  leftDraftAsAsked?: boolean;
  /**
   * Of the lookups the second pass left empty, those it could not set though
   * the target refused none of them: the network broke their call each time it
   * went, or a record they need stayed locked. The run still owes them: its
   * journal keeps them, and taking it up or retrying it sets them. Counted in
   * `failedCount`. Absent when the pass left none so.
   */
  lookupsOwed?: ForgeLookupsOwed[];
  /**
   * Set on the report of the rows of an object that the earlier parts of a run
   * taken up counted as failed and this part does not send again: how many, and
   * the status codes the target refused them with. `failedCount` is 0, as this
   * part's count holds none of them; the run ends `partial` all the same. Why
   * each was refused is in the summary of the part that sent it. Absent from
   * every other report.
   */
  refusedEarlier?: { rows: number; codes: string[] };
  /**
   * Set on the report of an object a run that takes another up, or retries it,
   * finds records of gone from the source org: of `startedFrom`, those the
   * clone starts from, whether their copies went in or not; and of `rows`,
   * those the run before was still to write, the first of them in `ids`. All
   * by source id. `failedCount` is 0, as none was tried; the run ends
   * `partial` all the same. Absent from every other report.
   */
  goneFromSource?: { rows: number; ids: string[]; startedFrom?: string[] };
  /**
   * The lookups the run left empty, in this part or an earlier one, and
   * someone set to another record since: left as they are, and owed no more.
   * Absent when there are none.
   */
  lookupsSetSince?: ForgeLookupsOwed[];
  /**
   * The other fields the run sets once its records are in, an order's status
   * for one, that someone set to another value since: left as they are. Told
   * as {@link lookupsSetSince} is, and absent when there are none.
   */
  valuesSetSince?: ForgeLookupsOwed[];
  /**
   * Of the parents brought along for records that cannot be written without
   * them, those that could not be copied, by object. Absent from every other
   * report, and from those of a run of a version that did not count them.
   */
  parentsNotCopied?: Array<{ objectApiName: string; count: number }>;
  /**
   * Of `failedCount`, the records no call carried to the target: the target
   * refused none of them, and the run taken up sends them. Absent when each
   * was sent.
   */
  notSent?: number;
  /**
   * Why they were not: `ORG_TEMPORARILY_UNREACHABLE` for a target no call
   * reached, `PROXY_REFUSED` for the proxy of the machine, `SESSION_REFUSED`
   * for a session it no longer takes, `REQUEST_LIMIT_EXCEEDED` for a day's
   * requests all used. Absent when nothing told it.
   */
  code?: string;
}

/** The rows of an object a run was to write and did not. */
export interface ForgeRowsLeft {
  objectApiName: string;
  /** By their ids in the source. */
  sourceIds: string[];
  /** How many more the entry of a run in the history counts, past the ids it holds. */
  more?: number;
}

/** The lookups of one field a run could not set, and the records they are of. */
export interface ForgeLookupsOwed {
  /** API name of the object of the records. */
  objectApiName: string;
  /** API name of the lookup. */
  field: string;
  /** How many records it was not set on. */
  count: number;
  /** The first of those records, by their ids in the target. */
  recordIds: string[];
}

/**
 * The rows of one object the target org refused because it already held them.
 *
 * Salesforce names the record a row collided with — a unique index in its
 * message, a duplicate rule in its match list — and a run that reads it links
 * the row's children to that record instead of leaving them pointing at
 * nothing. Neither created nor failed, so reported on its own.
 */
export interface ForgeExistingRecords {
  /** API name of the object. */
  objectApiName: string;
  /** Rows linked to the record the target already held; their children point at it. */
  linked: number;
  /**
   * Of `linked`, the rows whose record is one the run created itself: the
   * target refused them as copies of a record the run had just written, a
   * value it keeps unique repeated in the source. Absent when there were none.
   */
  linkedToCreated?: number;
  /**
   * Rows refused as duplicates without one record the run could trust. Counted
   * as failed, and their children lost the lookup to them.
   */
  unidentified: number;
}

/**
 * Per object, the rows a Forge run mapped from the source to the target: the
 * ones it created, and the ones it linked to a record the target already held.
 * Counts only — the ids stay in `idRemapTable`.
 */
export interface ForgeRemapObjectCounts {
  /** API name of the object. */
  objectApiName: string;
  /** Rows the run created in the target. */
  created: number;
  /** Rows linked to a record the target already held, never written to. */
  linked: number;
  /**
   * Rows an upsert matched by their external id and wrote over: records the
   * target held before the run. Absent when the run upserted none.
   */
  updated?: number;
}

/**
 * The rows of one object a Forge run read from the source to clone: the
 * records of it the clone held, whatever each came to — created, updated,
 * linked to one the target already held, failed or held back.
 */
export interface ForgeReadRecords {
  /** API name of the object. */
  objectApiName: string;
  /** Rows read. */
  read: number;
  /**
   * Of a clone from the records a query chose (`ForgeExecutionResult.roots`),
   * how the rows read came in: as roots, the query's own; read under a
   * record of the clone (`under`), a child of it; or read because a record
   * of the clone names it (`named`), a parent. Absent from any other run.
   */
  origin?: { roots: number; under: number; named: number };
  /**
   * Of the same clone, the objects whose records this one was read under: a
   * parent read by id brings its other children, as a clone of one record
   * does — "Case read under Account". Absent when it was read under none.
   */
  readUnder?: string[];
}

/**
 * The rows of one object a Forge run created, by their source ids — the keys
 * `idRemapTable` maps to the records written in the target.
 */
export interface ForgeCreatedRecords {
  /** API name of the object. */
  objectApiName: string;
  /** Source ids of the rows created, in the order the run wrote them. */
  sourceIds: string[];
}

/** How a removal of a run's records ended. */
export type ForgeUndoStatus = 'success' | 'partial' | 'failure' | 'cancelled';

/**
 * Files a removal leaves in the org: attached to records it deleted, and not
 * created by what it took back.
 */
export interface ForgeRemovalFilesLeft {
  /** How many. */
  count: number;
  /**
   * The first few by their title, as the org has it — by their id where the
   * title could not be read.
   */
  names: string[];
}

/**
 * Records a user other than the run's was the last to modify that a removal
 * or its sweep takes all the same, that user having modified nearly all the
 * run wrote: read as the target's automation's doing. How many, and the users
 * by Id: only a reader knows one of them for a colleague. `afterRun` counts,
 * of them, those that user changed once the run had ended, within ten seconds
 * of their creation. Absent when none.
 */
export interface ForgeRedatedByAutomation {
  count: number;
  users: string[];
  afterRun?: number;
}

/**
 * What removing the records a Forge run created did to one object.
 *
 * Every record the run created of the object is in exactly one of the counts
 * past `planned`, unless the removal was stopped before it was done with the
 * object.
 */
export interface ForgeUndoObjectResult {
  /** API name of the object. */
  objectApiName: string;
  /** Records of this object the run created: what the removal set out to delete. */
  planned: number;
  /** Records deleted — sent to the org's recycle bin. */
  deleted: number;
  /** Records no longer in the org when the removal reached them. */
  alreadyGone: number;
  /**
   * Records kept because they were modified after the run ended, or by
   * someone else while it was still writing.
   */
  keptChanged: number;
  /**
   * Of `keptChanged`, on a run that was cut or killed, those the run's own
   * user was the last to modify. The org dates a record so for a call it ended
   * once the run had stopped, or for an automation that went on
   * after the answer, and that date hides who changed the record before:
   * kept, and never said changed by someone. Absent when there were none.
   */
  keptRedated?: number;
  /**
   * Of `keptChanged`, those someone else than the run's user changed while
   * the run was still writing: deleted with the rest, unsaid, by a version
   * before. Absent when there were none.
   */
  keptChangedDuring?: number;
  /**
   * Records of the run someone else was the last to modify, as it wrote or
   * right after, kept for none of it. Absent when there were none. Those a
   * user the platform itself works as changed while the run wrote are not
   * counted.
   */
  redatedByAutomation?: ForgeRedatedByAutomation;
  /**
   * What the run wrote under the ones counted in `keptChanged` that the
   * removal took all the same: how many, and their objects by API name. The
   * lines of an order in Draft go though the order stays; what the platform
   * locks under one that is activated stays with it. Absent when none went so,
   * from a removal of anything but a Forge run, and from one made before it
   * was said.
   */
  takenUnderKept?: { count: number; objects: string[] };
  /**
   * Of `deleted`, those that hung from a record of another part of the run
   * changed since that part, which its own removal keeps: how many, and the
   * objects of those records. The run cut and taken up, its parts removed one
   * by one: the items a resume wrote go from under an order of the first part
   * a colleague changed. Absent when none went so, and from a removal made
   * before it was said.
   */
  takenUnderOtherParts?: { count: number; objects: string[] };
  /**
   * Records kept because records that stay in the org would be deleted along
   * with them — one from before the run, one of the run's own the removal keeps
   * or the org refused to delete, and, unless the request included what changed
   * since the run, one added or changed since — or would have the org refuse
   * their delete: a record pointing at them through a lookup the org restricts
   * the delete by, a custom price holding its product's standard one, an
   * active price its selling model option, an order past Draft that stays
   * the items and actions the platform locks under it, and an activated
   * contract that stays its item prices.
   */
  keptDependents: number;
  /** Records the org refused to delete. */
  refused: number;
  /**
   * Records no query found when the removal began, and that are not in the
   * org's recycle bin either: out of the sight of the user the removal ran as
   * — sharing, an owner whose records it does not reach — or deleted for good,
   * which some objects always are. Never counted as removed: they may still
   * be in the org. Absent when there were none.
   */
  notVisible?: number;
  /**
   * The recycle bin could not be read for the records of `notVisible`, which
   * may be in it. Absent when it was read, or when there were none.
   */
  binUnread?: true;
  /**
   * Records so found nowhere that whoever ran the removal said are gone
   * (`sandforge clone --remove --accept-not-visible`): settled at their word,
   * in no other count, and left no more. Absent when there were none.
   */
  acceptedGone?: number;
  /**
   * Records a removal stopped before it was through never reached: left in
   * the org as they were, for a removal of what it left to take. An object it
   * never reached is listed with every record of it. Absent when there were
   * none.
   */
  notReached?: number;
  /**
   * The objects whose records, staying in the org, hold the ones counted in
   * `keptDependents`, by API name.
   */
  heldBy: string[];
  /**
   * Of `keptDependents`, those kept as the org did not say all that hangs from
   * them, no record known to hold them: the same removal, run again, reads it
   * again. Absent when none, and from a removal made before they were told
   * apart, which names nothing in `heldBy` when it could read none
   * (`heldUnreadOf`); 0 where `heldBy` names nothing for another reason, which
   * `reasons` says.
   */
  heldUnread?: number;
  /**
   * Of `keptDependents`, those kept as the org refused a record of the run
   * they go with, or one its user may not delete: including what changed since
   * the run takes none of them, and settling that refusal does. Absent when
   * none, and from a removal made before they were told apart.
   */
  heldByRefused?: number;
  /** The objects of the records the org refused that hold those of `heldByRefused`, by API name. */
  refusedHolders?: string[];
  /**
   * Of `keptDependents`, those held by records created under the run's own
   * during the run, as its user — likely by the target's automation — which
   * a sweep takes. Absent when none, and from a removal made before they
   * were told apart.
   */
  heldByAutomation?: number;
  /**
   * Of `heldByAutomation`, those held only by records that hang from them
   * through a relationship the org deletes along: a sweep does not delete
   * those first, it lets them hold the run's records no more, and they go
   * with them as the removal deletes them. The others are held by a record
   * that restricts their delete, which a sweep deletes first. Absent when
   * none.
   */
  heldByAutomationAlong?: number;
  /**
   * Of `heldByAutomation`, those held by a record created after the last
   * write of the run, or of its part that wrote them, as the org dated it:
   * within a sweep's minute of them, so the target's automation run late —
   * or a person working as the run's user. Absent when none.
   */
  heldByAutomationAfterRun?: number;
  /** The objects of the records counted in `heldByAutomation`, by API name. */
  automationHolders?: string[];
  /**
   * Records that were not the run's — added under its records since the run,
   * or changed since — that the org deleted along with the ones counted in
   * `deleted`, as the request including what changed since the run asked:
   * how many, and their objects by API name. Absent when none went so.
   */
  tookAlong?: { count: number; objects: string[] };
  /**
   * Records the run did not write that came with its records — made by the
   * platform or the target's automation as it wrote, unchanged since — and
   * that the org deleted along with the ones counted in `deleted`: the
   * contact a trigger made with an account of the run, the contact role the
   * platform made with its opportunity. How many, and their objects by API
   * name. Absent when none went so.
   */
  cameAlong?: { count: number; objects: string[] };
  /**
   * Of a run cut and taken up, removed a part at a time: the records another
   * part wrote under the ones counted in `deleted`, that the org deletes only
   * with them — the items the part that took the run up wrote under an order
   * it then activated. How many, and their objects by API name; that part
   * counts them no more among what it left. Absent when none went so.
   */
  tookOfOtherParts?: { count: number; objects: string[] };
  /**
   * Of `planned`, the records the platform copied as the run wrote — the
   * quote lines of a quote the run synced with its opportunity — that the
   * run's id map does not hold: part of the run, in its plan and named
   * there. Absent when none.
   */
  platformCopies?: number;
  /**
   * The objects the org deletes along with this one's records that cannot be
   * read by the record they depend on, by API name: whether a record of theirs
   * stays was not checked, and it goes with its parent.
   */
  unchecked: string[];
  /**
   * Why records were refused, or could not be checked, in the org's words,
   * and a status the removal set to Draft for a delete and gave back, or could
   * not: each reason once, and a few at most.
   */
  reasons: string[];
  /**
   * The files attached to the records the removal deleted, which the run did
   * not create — a PDF the org generated as an order was activated. The org
   * keeps a file when the record it was attached to goes, linked to whoever
   * owns it; the removal names them and leaves them there. Absent when there
   * were none.
   */
  filesLeft?: ForgeRemovalFilesLeft;
}

/** What removing the records a Forge run created did, object by object. */
export interface ForgeUndoResult {
  /** The run whose records were removed. */
  forgeId: string;
  /**
   * The names of the users `redatedByAutomation` names, in `objects` and in
   * `sweep`, by Id, where the org said them: read for whoever reads the
   * result, and kept with nothing of the run. Absent when it names none.
   */
  userNames?: Record<string, string>;
  /**
   * What the run muted of the target's automation, when it was asked to
   * (`muteAutomation`): the permission sets assigned to the user it wrote as
   * for its duration, what they silenced, what still ran, and whether they
   * were taken back. Absent when it was not asked.
   */
  mutedAutomation?: MutedAutomation;
  /** How the removal ended. */
  status: ForgeUndoStatus;
  /** Whether records modified since the run, and what was added to them since, went too. */
  includeChanged: boolean;
  /** Per object, in the order they were removed: children before their parents. */
  objects: ForgeUndoObjectResult[];
  /** ISO 8601 timestamp of when the removal ended. */
  finishedAt: string;
  /**
   * Set on a removal of what an earlier removal of the run left in the org:
   * when that one ended, ISO 8601. It set out to take only those records.
   */
  leftBy?: string;
  /**
   * Rows of the run a call may have written before its answer was lost
   * (`ForgeExecutionResult.mayHaveBeenWritten`): they may sit in the org, and
   * the removal, which knows no id of theirs, cannot reach them. Absent when
   * there were none.
   */
  mayHaveBeenWritten?: number;
  /**
   * Per object, how many records of the org hold the values of rows those
   * calls sent, while another run of this machine whose records nothing names
   * may have written them, and which: left, as nothing tells whose they are.
   * Absent when there is none.
   */
  callsBeside?: Array<ForgeRemovalLeftCount & { runs: ForgeRunBeside[] }>;
  /**
   * What the removal did not look for in the org before it planned, and why.
   * `callsAfterRemoval`: insert calls the run's journal still holds open, of
   * a run an earlier removal marked — the calls under way are looked for
   * before the first removal only — whatever they may have written staying in
   * the org. `notJournaled`: of `mayHaveBeenWritten`, the rows no call the
   * journal holds names, which went by upsert, whose calls it does not keep.
   * Absent when the removal looked for every one.
   */
  notLookedFor?: { callsAfterRemoval?: number; notJournaled?: number };
  /**
   * What looking in the org for the calls the run had under way when it
   * stopped found, for the page to word. Set on the answer a page is sent
   * alone: the command line says it as it goes. Absent when none was under way.
   */
  notices?: RunNotice[];
  /**
   * What the sweep asked with the removal did: the records the target's
   * automation created during the run, taken back before the run's own.
   * Absent when no sweep was asked.
   */
  sweep?: ForgeSweepResult;
  /**
   * Set on the removal of a clone of the whole org asked without its sweep,
   * as it is unless asked: what the target's automation created during the
   * run's hours, which the run's id map does not hold, was not looked for and
   * stays in the org. Its sweep looks at 300 objects at most, over a window
   * as long as the run, and is asked for on its own.
   */
  wholeOrgNotSwept?: true;
  /**
   * Of a run cut and taken up, the other parts no removal was asked for yet
   * whose records are of objects among those holding what this removal kept
   * for records that stay, each with those objects: most often the part that
   * took the run up, whose quote and lines hang from the opportunity the cut
   * part wrote. Removing that part takes them; this one's removal, asked
   * again, then takes what it kept, without including what changed since.
   * Absent when nothing was so kept.
   */
  heldByOtherParts?: Array<{ forgeId: string; objects: string[] }>;
  /**
   * Of a run cut and taken up, the other parts an earlier removal left
   * records of, with how many: records of this part may have been what held
   * them, and that part's removal, asked again, takes them. Each part is
   * removed after its own confirmation, which counts its records alone.
   * Absent when no other part has records an earlier removal left.
   */
  otherPartsLeft?: Array<{ forgeId: string; records: number }>;
  /**
   * Of a run cut and taken up, or retried, the other parts no removal was
   * asked for yet, with how many records each holds: this removal took its
   * own part alone, and said the run's records were removed while the other
   * part still held every one of its own. Absent when no other part holds any.
   */
  otherPartsNotRemoved?: Array<{ forgeId: string; records: number }>;
  /**
   * What became of the relations of contacts the target held before the run
   * whose empty fields it had filled (`ForgeDirectRelations.filled`): the
   * removal empties them again, and deletes none. Absent when it filled none,
   * or an earlier removal gave them all back.
   */
  relations?: ForgeRelationsGivenBack;
}

/**
 * What a removal did with the relations of contacts the target held whose
 * empty fields the run had filled; in a preview, what it would do.
 */
export interface ForgeRelationsGivenBack {
  /** The relations it set out to empty those fields of again. */
  planned: number;
  /** Those it emptied them of. */
  givenBack: number;
  /** Those that hold none of them any more, or are no longer in the org. */
  alreadyEmpty: number;
  /** Those it left as they are: someone modified them since the run. */
  keptChanged: number;
  /** Those the org refused, or did not let it read. */
  refused: number;
  /**
   * Those it found neither in the org nor in its recycle bin: out of its
   * user's sight, never taken for gone. Absent when none.
   */
  notVisible?: number;
  /** Set when the recycle bin could not be read for them: they may be in it. */
  binUnread?: true;
  /** Those a stop kept it from reaching. Absent when it reached every one. */
  notReached?: number;
  /** The org's words on those refused, each once. */
  reasons: string[];
}

/**
 * A Bulk API job a run left that the org has not ended, or would not let be
 * read back: what a removal finds still writing, and takes once it is asked
 * again after the job's end.
 */
export interface ForgeJobUnderway {
  objectApiName: string;
  /** The job, by the id the org gave it. */
  jobId: string;
  /** The rows it holds that the run's journal does not name yet. */
  rows: number;
  /** Its state as the org says it: `Open`, `UploadComplete` or `InProgress`. */
  state?: string;
  /** The rows the org has processed of it so far. */
  processed?: number;
  /** For a job still open, from when a removal aborts it if it is open still, ISO 8601. */
  openUntil?: string;
  /**
   * Why the org would not let the job be read back, as one another user sent:
   * whether it has ended is not known.
   */
  notRead?: string;
  /** Of a job not read back, from when it is waited for no longer, ISO 8601. */
  retryAt?: string;
  /**
   * Of a job not read back, whether the org says it holds it no longer, or a
   * person that it has ended: waited for until it is priced to have.
   */
  settled?: true;
}

/**
 * The span a sweep looks in, by the target's clock, ISO 8601: the run's
 * writes (`ForgeWrittenBetween`), from a second before its first to a minute
 * after its last.
 */
export interface ForgeSweepWindow {
  from: string;
  to: string;
}

/** What a sweep found of one object, before it deletes anything. */
export interface ForgeSweepFound {
  objectApiName: string;
  /** Records the run's user created in the window that the run's id map does not hold. */
  count: number;
  /** A few of them by name, as the org names them; empty for an object whose records have none. */
  names: string[];
  /**
   * Set when the object holds more such records than a sweep takes of one
   * object: none of them is swept, and the count stops at the bound.
   */
  overBound?: true;
  /**
   * Of `count`, how many fall in each class of what a sweep tells the run's
   * from hand work ({@link ForgeSweepClasses}). Absent from an object past the
   * bound, none of whose records is swept.
   */
  classes?: ForgeSweepClasses;
  /**
   * Each record of a call of the run no answer came for (`classes.ofCall`), for
   * a person to look at before they confirm: known by its values alone, it
   * may be one loaded again by another tool. In a list read of the org alone,
   * never in what is kept.
   */
  callRecords?: ForgeSweepCallRecord[];
  /**
   * Of `count` less those of `classes.ofCall`, the most the run itself can
   * have written: the rows of its calls and of its Bulk API jobs no answer
   * came for, but those told to be its own. Absent when there is none, and
   * past the bound.
   */
  ofCalls?: number;
}

/** A record a sweep takes for one a call of the run wrote: see {@link ForgeSweepFound.callRecords}. */
export interface ForgeSweepCallRecord {
  id: string;
  /** As the org names it, where the object has a name. */
  name?: string;
  /** When the org created it, ISO 8601. */
  created: string;
}

/**
 * The classes of what a sweep found, by how a record is tied to the run:
 *
 * - `made`: it points at a record the run created, or such a record points
 *   at it, or it points at one that does, three links at most; created as
 *   the run's user at most a minute after that record. Swept with the sweep;
 *   `sameSave`, of them, those created within two seconds of it; `ofCall`,
 *   the records of a call of the run no answer came for, which nothing names
 *   and the values it sent tell, whatever they point at;
 * - `madeOver`: tied the same way to a record the run only wrote over — a
 *   Sync run's update or matched upsert —, and to none it created. Swept with
 *   the sweep;
 * - `late`: tied, but created a minute to fifteen minutes after its record,
 *   before the removal began, or created by the org's Automated Process user.
 *   Listed and kept, unless `sweepLate`;
 * - `untied`: created as the run's user in the run's window, tied to nothing
 *   of the run. Listed and kept, unless `sweepUntied`, refused when another
 *   run of this machine wrote in the window or hand work is seen;
 * - `changed`: of the classes above, those changed since the run by anything
 *   but a removal of it — someone else, or the run's own user after the run
 *   —, kept unless the removal includes what changed; `changedIn`, how many
 *   of them fall in each class, which a list counts out of what a class it
 *   takes would delete;
 * - `changedDuring`: of `changed`, those someone else than the run's user
 *   changed while the run was still writing. Absent when there were none, and
 *   from the sweep of anything but a Forge run;
 * - `redatedByAutomation`: by class, those someone else than the run's user
 *   was the last to modify, counted in no change: read as the target's
 *   automation's, and taken with their class. Absent as `changedDuring` is.
 */
export interface ForgeSweepClasses {
  made: number;
  sameSave?: number;
  ofCall?: number;
  madeOver: number;
  late: number;
  untied: number;
  changed?: number;
  changedIn?: Partial<Record<'made' | 'madeOver' | 'late' | 'untied', number>>;
  changedDuring?: number;
  redatedByAutomation?: Partial<
    Record<'made' | 'madeOver' | 'late' | 'untied', ForgeRedatedByAutomation>
  >;
}

/**
 * The reasons a sweep gives of its own for an object it could not look at:
 * the org does not let it be queried, or its records be deleted; it keeps no
 * creator nor date; which of its records the platform wrote may not be read;
 * the org has no such object; what one of its lookups points at could not be
 * read; more of its records were created than a sweep tells apart.
 */
export type ForgeSweepUnreadCode =
  | 'notQueryable'
  | 'notDeletable'
  | 'undated'
  | 'flagUnread'
  | 'noSuchObject'
  | 'tieUnread'
  | 'overBound'
  /** No answer came to its read, or none that stays: `said` is what was said in its place. */
  | 'notAnswered'
  /** Which objects hang from its records could not be read: none of them is looked at. */
  | 'childrenUnread'
  /** Which user the org's asynchronous automation runs as could not be read. */
  | 'automatedUserUnread';

/** An object a sweep could not look at, and why, in the org's words or the sweep's. */
export interface ForgeSweepUnread {
  objectApiName: string;
  reason: string;
  /**
   * Which of the sweep's own reasons `reason` is, for a page to word it in
   * its language. Left out where `reason` is what the org answered.
   */
  code?: ForgeSweepUnreadCode;
  /**
   * The field `flagUnread` and `tieUnread` name; absent from a `tieUnread` of
   * every lookup of the object, its describe unread.
   */
  field?: string;
  /** What the org, or the network, answered as it was read; absent of a reason that quotes none. */
  said?: string;
  /**
   * Set when the read failed for a reason that may pass, a connection cut
   * among them: what the object holds is not known, and the sweep is not
   * finished (`ForgeSweepResult.status` is no success then).
   */
  mayPass?: true;
  /**
   * Of `tieUnread`, the objects of which a record found may be the run's by
   * the lookup it names: the object that lookup points at, and those whose
   * records hang from the ones found of it. What is said tied to nothing there
   * may be the run's.
   */
  mayTie?: string[];
  /** How many records created in the window a sweep tells apart, of `overBound`. */
  bound?: number;
  /**
   * Set when no read by creator and date ever covers the object: it keeps
   * neither (`ContentDocumentLink`), and its records go with the records they
   * belong to. A fact of the object, not a read that failed: live, every
   * sweep and every read after a run named it, whatever the run.
   */
  undated?: true;
}

/**
 * Which of the product's own reasons refuses a sweep, or what it lists and
 * keeps, with what that reason names, for a page to word it in its language.
 * The English of each is `sweepRefusalWords`, which the command line prints.
 */
export type ForgeSweepRefusalReason =
  /** The target did not date the run's writes. */
  | { code: 'undatedRun' }
  /** The run created nothing, and nothing it wrote over tells its user. */
  | { code: 'userUntold' }
  /** The run's records name that many creators. */
  | { code: 'severalUsers'; users: number }
  /** The read that tells the run's user failed: `said` is what the org answered. */
  | { code: 'userUnread'; said: string }
  /** None of the run's records is left to tell its user, or the org answered `said`. */
  | { code: 'userGone'; said?: string }
  /** The run's ids were in a journal that is gone. */
  | { code: 'idsGone' }
  /** Production Guard refused the deletes, and why. */
  | { code: 'guardBlocked'; said: string }
  /** A person declined them at Production Guard's confirmation. */
  | { code: 'declined' }
  /** Records tied to nothing of the run, on objects people make by hand. */
  | { code: 'handWork'; objects: ForgeSweepHandWork[] }
  /** That many other runs of this machine wrote in the window, and those of them that never said they ended. */
  | { code: 'otherRuns'; runs: number; unended?: ForgeUnendedRun[] }
  /** Said after either of those two: the runs of another machine are not seen. */
  | { code: 'otherMachines' }
  /** What came late may be of a run whose records nothing names, and those of them that never said they ended. */
  | { code: 'lateOfAnotherRun'; unended?: ForgeUnendedRun[] };

/**
 * A run of this machine that never said it ended, as the refusal of a sweep
 * beside it names it: still writing, or killed.
 */
export interface ForgeUnendedRun {
  /** What it does, by its action in the audit trail: `backup_restore`. */
  action: string;
  /** When it began, on the clock of the machine that ran it. */
  begunAt: string;
  /** Up to when it is counted as writing beside another run, at most. */
  countedTo: string;
  /** Its process was seen gone: it was killed. Absent for one that may still write. */
  stopped?: true;
  /**
   * When a later run finished what it was stopped at: another rewind to the
   * same checkpoint, another undo of the same rewind. Absent when none did.
   */
  finishedAt?: string;
}

/**
 * Another run of this machine that may have written the rows of a call no
 * answer came for, as a list names it: see `ForgeSweepListing.callsBeside`.
 */
export interface ForgeRunBeside {
  /** What it does, by its action in the audit trail: `sync_execute`. Absent when nothing says. */
  action?: string;
  /** From when to when it wrote, or its own call may have, ISO 8601. Absent when nothing says. */
  from?: string;
  to?: string;
  /** Set when a call or a Bulk API job of its own that got no answer may have written them. */
  unanswered?: true;
  /** Of a run that cannot be read, so may have written them: its file, or the folder that keeps it. */
  notRead?: string;
}

/**
 * What a sweep could not tell of the target's automation: the objects it may
 * have created that the sweep does not look at.
 */
export interface ForgeSweepAutomationGaps {
  /** Flows and processes on the run's objects whose metadata was not read: what they create is unknown. */
  flowsNotRead: number;
  /** Apex triggers on the run's objects: no metadata says what they create. */
  triggers: number;
  /** Why the target's automation could not be read at all, when it could not. */
  error?: string;
  /**
   * Set when that is for a reason that may pass, a connection cut among them:
   * another sweep may read it, and this one is not finished.
   */
  mayPass?: true;
}

/**
 * What a sweep would take, read before anything is deleted: per object, the
 * records the run's user created during the run that the run's id map does
 * not hold — in the objects the run wrote, the objects the platform and its
 * automation commonly fill beside a record (tasks, events, feed, email
 * messages, notes, case comments, file links) and the objects the target's
 * flows create.
 */
export interface ForgeSweepListing {
  /**
   * Why the sweep will not run, when it will not: nothing is deleted. The
   * run's write window or its user could not be told. Hand work refuses no
   * sweep: only what is tied to nothing of the run, as `untied.refusal` says,
   * and what is tied goes.
   */
  refusal?: string;
  /** The reasons `refusal` gives, in its order, for a page to word them. */
  refusalReasons?: ForgeSweepRefusalReason[];
  /** The span looked in; absent when the run's writes were not dated. */
  window?: ForgeSweepWindow;
  /**
   * Per object a call of the run wrote with no answer, until when its records
   * are looked for, ISO 8601: ten minutes past the call, the most the org
   * lets one last. Absent when that is within `window`.
   */
  callWindows?: Array<{ objectApiName: string; until: string }>;
  /**
   * Of a run with a call no answer came for, when the list began to be read,
   * ISO 8601 by the org's clock: the org may have been running that call
   * still, whose records then came after it. Absent for any other run, and
   * when the org did not say its time.
   */
  readAt?: string;
  /** The objects looked at, by API name. */
  looked: string[];
  /** Per object, what was found; objects with nothing found are left out. */
  found: ForgeSweepFound[];
  /**
   * The names of the users `ForgeSweepClasses.redatedByAutomation` names, by
   * Id, where the org said them. Absent when it names none.
   */
  userNames?: Record<string, string>;
  /** The objects that could not be looked at. */
  unread: ForgeSweepUnread[];
  /** What of the target's automation could not be read; absent when all of it was. */
  automationGaps?: ForgeSweepAutomationGaps;
  /**
   * Records the run's user created in the window on objects people make by
   * hand, tied to nothing of the run, per object: said, never swept. They
   * refuse only what is tied to nothing (`untied.refusal`) — an asset a case
   * of the run names is the run's, not hand work.
   */
  handWork: ForgeSweepHandWork[];
  /**
   * Per object, how many of the records left hold the values of rows a call of
   * the run sent, while another run of this machine whose records nothing
   * names wrote in the time of that call, and which: the call's or that run's,
   * nothing tells, and none is taken for the call's. Absent when there is none.
   */
  callsBeside?: Array<ForgeRemovalLeftCount & { runs: ForgeRunBeside[] }>;
  /**
   * Per object, the records found of an object that is never deleted there —
   * a reload deactivates them (`undeletableObjects`) — and what hangs from
   * them alone: said, never swept, whatever the sweep is asked to take, and
   * counted in no other list. Absent when none was found.
   */
  leftInPlace?: ForgeRemovalLeftCount[];
  /**
   * Per object, the records found tied to nothing of the run (class
   * `untied`): listed and kept unless the removal asks for them
   * (`sweepUntied`), and why that ask would be refused, when it would.
   * Absent from a sweep refused before it read them.
   */
  untied?: {
    objects: ForgeRemovalLeftCount[];
    refusal?: string;
    /** The reasons `refusal` gives, in its order, for a page to word them. */
    refusalReasons?: ForgeSweepRefusalReason[];
  };
  /**
   * Per object, the records found tied to the run but created late (class
   * `late`): listed and kept unless the removal asks for them (`sweepLate`).
   * Absent from a sweep refused before it read them.
   */
  late?: ForgeRemovalLeftCount[];
  /**
   * Why asking for what came late would be refused, when it would: a run of
   * this machine whose records nothing names — a Frozen load, a replay of a
   * checkpoint, an Autopilot copy, a restore, a rewind — wrote to the target
   * by then, and what came late may be its. Absent when nothing came late.
   */
  lateRefusal?: string;
  /** The reasons `lateRefusal` gives, for a page to word them. */
  lateRefusalReasons?: ForgeSweepRefusalReason[];
  /**
   * Of what came late and of what is tied to nothing, which records they are,
   * per object, where asking for them is refused (`lateRefusal`,
   * `untied.refusal`): the person is asked to delete there what is the run's,
   * and looks them up by these. Absent when neither is refused with a record
   * in it; never in what is kept.
   */
  refusedRecords?: {
    late?: ForgeSweepRefusedRecords[];
    untied?: ForgeSweepRefusedRecords[];
  };
  /**
   * Of a run cut and taken up, per other part, what the run's user created in
   * the window that points at one of that part's records, per object: that
   * part's — the lines the platform copies under the quote a later part
   * synced — never taken by this sweep. Absent when none.
   */
  otherParts?: Array<{ part: number; objects: ForgeRemovalLeftCount[] }>;
  /**
   * The objects a sweep did not look at, past the most it looks at — children
   * of the run's objects counted beyond the bound — by API name. Absent when
   * it looked at every one.
   */
  notLooked?: string[];
  /**
   * What the run's mute kept quiet as it wrote, and what still ran: what
   * still ran is what may have made the records listed. Absent when the run
   * did not mute.
   */
  muted?: Pick<MutedAutomation, 'silenced' | 'stillRan'>;
  /**
   * How a sweep asked as the list was would end, the org refusing nothing.
   * Absent from a list read without saying what the sweep would take.
   */
  wouldEnd?: ForgeSweepWouldEnd;
}

/** How a sweep would end, read before it deletes anything, and what it would keep of what it takes. */
export interface ForgeSweepWouldEnd {
  /** As {@link ForgeSweepResult.status} would say it. */
  status: ForgeSweepResult['status'];
  /**
   * Per object, what it would keep, changed since the run or with records that
   * stay under it, and what the org would refuse it for a record of the run
   * that stays and points at it (`refused`). Absent when none.
   */
  kept?: Array<
    Pick<
      ForgeSweepObjectResult,
      | 'objectApiName'
      | 'keptChanged'
      | 'keptChangedDuring'
      | 'keptDependents'
      | 'heldBy'
      | 'heldUnread'
    > &
      Partial<Pick<ForgeSweepObjectResult, 'refused'>>
  >;
  /**
   * What the sweep could not read for a reason that may pass
   * (`ForgeSweepUnread.mayPass`): the objects, and the target's automation in
   * words. Another read may tell of them. Absent when none.
   */
  notRead?: string[];
}

/**
 * Apex jobs of one type in one status, as the read after a run counts the
 * AsyncApexJob rows its user created in its window: counts, never a job's
 * class, its message or its id.
 */
export interface RunOrgReactionJobs {
  jobType: string;
  status: string;
  count: number;
  /** The sum of the jobs' `NumberOfErrors`. */
  errors: number;
}

/**
 * Why the read after a run said nothing of what the target did: the run's
 * writes were not dated, the user it wrote as is not known, only that read
 * would have taken the run past the requests the org has left today, Ctrl-C,
 * or the read failed.
 */
export type RunOrgReactionSkip = 'noWindow' | 'noUser' | 'apiBudget' | 'stopped' | 'failed';

/**
 * What the target's automation did because of a run, read once the run's
 * last write is through, as the run's user: the read `--sweep-list` makes,
 * bounded, its classes counted per object and its names dropped; and the Apex
 * jobs that user queued in the run's window. Counts, object API names, job
 * types and statuses only: never a record's id, name or value.
 */
export interface RunOrgReaction {
  /** The span looked in, on the org's clock, as a sweep's (`ForgeSweepWindow`). */
  window?: ForgeSweepWindow;
  /** How long after the run's last write the read began, in milliseconds. */
  readAfterMs: number;
  /** Tied to the run's records, as the sweep's `made` and `madeOver`: what its automation made. */
  made: ForgeRemovalLeftCount[];
  /** Tied to them, but made late or by the org's Automated Process user. */
  late: ForgeRemovalLeftCount[];
  /** Created by the run's user in its window, tied to nothing of it. */
  untied: ForgeRemovalLeftCount[];
  /** Hand work in the window: never counted as the run's. */
  handWork: ForgeSweepHandWork[];
  /**
   * Taken off the three lists above it: what the run may have written itself,
   * in calls no answer came for, as many of an object as those calls carried
   * of it. Nothing in the org tells such a record from one the automation
   * made. Absent when every row it sent was answered, or when none was found.
   */
  ofCalls?: ForgeRemovalLeftCount[];
  jobs: RunOrgReactionJobs[];
  /** Set when the read of the jobs stopped at its bound: 200 or more. */
  jobsOverBound?: true;
  /** Why the jobs could not be read, when they could not. */
  jobsUnread?: string;
  /** Objects looked at, and those past the bound not looked at. */
  looked: number;
  notLooked: number;
  /** Objects that could not be looked at, and why. */
  unread: ForgeSweepUnread[];
  /**
   * Objects no read by creator and date covers, said apart from `unread`:
   * they keep no creator or creation date, and their records go with the
   * records they belong to (`ForgeSweepUnread.undated`). Absent when none.
   */
  undated?: string[];
  /** What the run's mute kept quiet and what still ran. */
  muted?: ForgeSweepListing['muted'];
  /** Requests the read sent the target. */
  requests: number;
  /** Set when the read stopped at its budget of requests, which this says: what it had not read is not counted. */
  cutAt?: number;
  notObserved?: RunOrgReactionSkip;
  /** Why it was not observed, in SandForge's words. */
  reason?: string;
}

/**
 * What the panel answers when asked, in a run's results, what the target did
 * because of it (`run:reaction`): the read a command-line run makes as it
 * ends, made when a person asks for it.
 */
export interface RunReactionAnswer {
  reaction: RunOrgReaction;
  /**
   * The API requests sent, those that read what the target's automation
   * creates among them: `RUN_REACTION_MOST` at most.
   */
  requests: number;
  /** What of the target's automation was not read: what it creates may not have been looked at. */
  automationGaps?: ForgeSweepListing['automationGaps'];
  /** Set for a run a removal took back, whole or in part: what is counted is what it left. */
  takenBack?: true;
  /**
   * Set for a run with a call or a job whose answer never came: the records
   * it wrote are named by nothing, and are counted apart (`ofCalls`).
   */
  callsOpen?: true;
}

/**
 * What a sweep found and left, of one class it keeps unless asked: the records
 * it found per object, and what takes them. A sweep that took all it was asked
 * to ends a success with these still in the org: said with its result, a
 * `success` no longer reads as nothing left.
 */
export interface ForgeSweepLeftClass {
  /** Tied to the run but made late, or tied to nothing of it (`ForgeSweepClasses`). */
  class: 'late' | 'untied';
  /** Per object, the records it left. */
  objects: ForgeRemovalLeftCount[];
  /** The command line's option that takes them; a removal's confirmation has a tick for each. */
  option: '--sweep-late' | '--sweep-untied';
  /**
   * Why that option takes nothing here, when it does not
   * (`ForgeSweepListing.untied.refusal`, `ForgeSweepListing.lateRefusal`).
   */
  refusal?: string;
  /** The reasons `refusal` gives, in its order, for a page to word them. */
  refusalReasons?: ForgeSweepRefusalReason[];
}

/** What a sweep did to one object's records. */
export interface ForgeSweepObjectResult {
  objectApiName: string;
  /** Records found, as the listing counted them. */
  found: number;
  deleted: number;
  /** Gone by the time their delete was sent: taken along with a parent. */
  alreadyGone: number;
  /** Modified since the run by someone other than a removal of it: kept unless the request included what changed. */
  keptChanged: number;
  /** Of `keptChanged`, those counted in `ForgeSweepClasses.changedDuring`. Absent when there were none. */
  keptChangedDuring?: number;
  /** Of those it set out to delete, the ones `ForgeSweepClasses.redatedByAutomation` counts. Absent when there were none. */
  redatedByAutomation?: ForgeRedatedByAutomation;
  /** Refused by the org. */
  refused: number;
  /** Why records were refused, in the org's words: each reason once, a few at most. */
  reasons: string[];
  /**
   * Of `deleted`, those deleted once the run's own records were: records a
   * record of the run points at through a lookup the org restricts the
   * delete by (`Case.AssetId`), which go only once it is gone; and those
   * counted in `afterRemovalUnder`. Absent when none waited.
   */
  afterRemoval?: number;
  /**
   * Of `afterRemoval`, those that hung from a record of the run through a
   * relationship the org deletes along, which the sweep left to go with it,
   * still in the org once the removal was through: the org had not taken
   * them along — the record of the run kept, or refused — and the sweep
   * deleted them then. Absent when none.
   */
  afterRemovalUnder?: number;
  /**
   * Of `alreadyGone`, those that hung from a record of the run through a
   * relationship the org deletes along, which the sweep left to go with it:
   * gone once the run's records were deleted, the org taking them along.
   * Absent when none went so.
   */
  withRemoval?: number;
  /**
   * Of `found`, records kept, never sent: records that stay in the org hang
   * from them — added by hand since, or that the sweep does not take — and
   * the org would delete those along with them. Absent when none was.
   */
  keptDependents?: number;
  /** The objects of the records that hold them, by API name. Absent with `keptDependents`. */
  heldBy?: string[];
  /** Of `keptDependents`, as a removal counts them: see `ForgeUndoObjectResult.heldUnread`. Absent when none. */
  heldUnread?: number;
}

/** What a sweep of a removal did, before the run's own records went. */
export interface ForgeSweepResult {
  /** How it ended; `refused` when it would not run, and deleted nothing. */
  status: ForgeUndoStatus | 'refused';
  /** Why it would not run, when it would not; or what it failed on. */
  refusal?: string;
  /** The reasons `refusal` gives, for a page to word them. Absent where it is what the org answered. */
  refusalReasons?: ForgeSweepRefusalReason[];
  window?: ForgeSweepWindow;
  /** Per object, children before their parents. */
  objects: ForgeSweepObjectResult[];
  unread: ForgeSweepUnread[];
  automationGaps?: ForgeSweepAutomationGaps;
  handWork: ForgeSweepHandWork[];
  /** As {@link ForgeSweepListing.leftInPlace}: found, and left whatever was asked. Absent when none was. */
  leftInPlace?: ForgeRemovalLeftCount[];
  /** What it found and left, by class, once it was through its question; absent when nothing was. */
  left?: ForgeSweepLeftClass[];
  /**
   * Of what it found and kept, by class, what the org no longer held once the
   * run's records were gone — taken along with them, for what hangs from
   * them —: never left, and not in `left`. Absent when none was.
   */
  goneAlong?: Array<Pick<ForgeSweepLeftClass, 'class' | 'objects'>>;
}

/** What a history entry remembers of the sweeps run with its removals. */
export interface ForgeSweepMark {
  /** ISO 8601 timestamp of when the last sweep ended. */
  sweptAt: string;
  /** Records deleted, by every sweep of the run. */
  deleted: number;
  /** Records the last sweep kept, changed since the run. */
  keptChanged: number;
  /** Of those, the ones someone else changed while the run was still writing. Absent when there were none. */
  keptChangedDuring?: number;
  /** Records the org refused the last sweep. */
  refused: number;
  /**
   * How many objects the last sweep could not read for a reason that may
   * pass, a connection cut among them, the target's automation counted as
   * one: a sweep again may find records in them. Absent when there were none.
   */
  notRead?: number;
  /** The last sweep was stopped before its end: it did not look everywhere. Absent otherwise. */
  stopped?: true;
  /**
   * Who was the last to modify what the first of them found, counted before
   * it took any: what is left is what the sweeps kept, or were refused, and
   * no longer tells the next one the user an automation works as. Absent when
   * nobody else than who created it had modified any.
   */
  lastModified?: ForgeLastModified[];
}

/**
 * What a history entry remembers of the removals of the records its run
 * created, once one deleted some or found some gone, whether it ended or was
 * cancelled: when the last such removal ended, the records deleted and found
 * gone by all of them, and what the last one left in the org — kept, refused,
 * or not reached before a cancel. One that left none in the org took the run
 * back, and is not offered again; one that left some is offered again, for
 * those.
 */
export interface ForgeUndoMark {
  /** ISO 8601 timestamp of when the last removal ended. */
  removedAt: string;
  /** Records deleted, by every removal that marked the run. */
  deleted: number;
  /** Records no longer in the org when a removal that marked the run reached them. */
  alreadyGone: number;
  /** Records the last removal kept: modified since the run, or holding records that stay. */
  kept: number;
  /** Records the org refused the last removal. */
  refused: number;
  /**
   * Records the last removal did not reach, cancelled before their turn: the
   * next removal takes them. Absent when it reached every record it set out
   * to take, and from marks kept before cancelled removals marked the run.
   */
  notReached?: number;
  /**
   * Records the last removal could not see, and found in no recycle bin
   * (`ForgeUndoObjectResult.notVisible`): a removal run by a user who sees
   * them takes them. Absent when there were none.
   */
  notVisible?: number;
  /**
   * Relations of contacts the target held that the last removal left with the
   * fields the run had filled (`ForgeUndoResult.relations`): kept, refused, or
   * not reached. None once they are all given back; absent from the mark of a
   * run that filled none.
   */
  relationsLeft?: number;
}

/** Records of one object, counted: what a removal leaves, or takes, of a run whose ids are in its journal. */
export interface ForgeRemovalLeftCount {
  objectApiName: string;
  count: number;
}

/**
 * Records a sweep names hand work, of one object: created by the run's user in
 * its window, tied to nothing of it, on an object people fill by hand.
 */
export interface ForgeSweepHandWork extends ForgeRemovalLeftCount {
  /**
   * Of `count`, the most the run itself can have written: the rows of its
   * calls and of its Bulk API jobs no answer came for, whose records nothing
   * names. Absent when every row it sent was answered; 0 when the sweep told
   * the record of every row that was not, and none of these can be the run's.
   */
  ofCalls?: number;
  /**
   * Which records, by Id, with the name the org gives each where it has one:
   * what a person looks at before they say whose they are. In a list read of
   * the org alone (`ForgeSweepListing.handWork`), never in what is kept.
   */
  records?: ForgeSweepHandWorkRecord[];
}

/** The records of an object a sweep names and is refused to take: see `ForgeSweepListing.refusedRecords`. */
export interface ForgeSweepRefusedRecords {
  objectApiName: string;
  /** By Id, with the name the org gives each where it has one. */
  records: ForgeSweepHandWorkRecord[];
}

/** A record a sweep names hand work: see {@link ForgeSweepHandWork.records}. */
export interface ForgeSweepHandWorkRecord {
  id: string;
  name?: string;
  /**
   * Set when it holds every value of a row the run's call sent, with nothing
   * to say whether the call wrote it or a person typed the same: one record
   * alone, or one of several alike.
   */
  alike?: true;
}

/**
 * What removing a run's records needs, kept apart from the run's history
 * entry so the run stays removable once the history has dropped it: ids and
 * dates only, never a value of a record.
 */
export interface ForgeRemovalPlan {
  /** The run, by its `forgeId`. */
  forgeId: string;
  /** The org it wrote to, by its id in this machine's org registry. */
  targetOrgId: string;
  /** When the run was recorded, ISO 8601, right after its last write. */
  timestamp: string;
  /** How long the run took, in milliseconds. */
  duration: number;
  /** How the run ended. */
  status: ForgeExecutionResult['status'];
  /** Set when a cancel stopped the run. */
  cancelled?: true;
  /** When the target dated the run's writes, when it could tell. */
  writtenBetween?: ForgeWrittenBetween;
  /** Of a run it could not date: see `ForgeExecutionResult.changedAsItWrote`. */
  changedAsItWrote?: string[];
  /**
   * The run this one retried or resumed, by its `forgeId`
   * (`ForgeExecutionResult.retryOf`): what ties the parts of one run together
   * once the history has dropped them, for the removal of one part to keep
   * on the others what it changed of their records. Absent from plans kept
   * before plans named it.
   */
  retryOf?: string;
  /**
   * Set when it took that run up where it stopped, and did not retry it.
   * Absent from plans kept before 1.96.0, whichever of the two they are of.
   */
  resumed?: true;
  /**
   * The records the run created, per object, by their target ids, in the
   * order a removal takes them (`forgeRunCreatedRecords`).
   */
  objects: Array<{ objectApiName: string; ids: string[] }>;
  /** Records the run linked to, which a removal leaves where they are. */
  linked: number;
  /**
   * The relations of contacts the target held whose empty fields the run
   * filled (`ForgeDirectRelations.filled`): what a removal empties again.
   */
  relationsFilled?: ForgeDirectRelations['filled'];
  /** Rows a call of the run may have written under ids it never learned. */
  mayHaveBeenWritten?: number;
  /** What the removals of the run's records did, once one took some. */
  undo?: ForgeUndoMark;
  /** See `ForgeExecutionResult.removalStamps`. */
  removalStamps?: Record<string, string>;
  /** See `ForgeExecutionResult.removalSpans`. */
  removalSpans?: ForgeRemovalSpan[];
  /** See `ForgeExecutionResult.removalLeft`. */
  removalLeft?: string[];
  /** See `ForgeExecutionResult.sweep`. */
  sweep?: ForgeSweepMark;
  /**
   * Set for a run whose ids are in its journal (`ForgeExecutionResult.remapInJournal`):
   * `objects` is empty, and the ids are read from that part of that journal,
   * what removals left beside it. `left` counts per object what a removal
   * takes now.
   */
  inJournal?: { journalId: string; part: number; left: ForgeRemovalLeftCount[] };
  /** Set, when the plans are listed, on one whose journal is gone. Never stored. */
  journalGone?: true;
}

/**
 * A run's choice to copy the files of the records it clones, as Review makes
 * it. A run that copies no file carries none.
 */
export interface ForgeFileCopyOption {
  /** Largest file copied, in MB: a larger one is left out and listed, never cut. */
  maxFileSizeMB: number;
  /**
   * Whether the user accepted, in a confirmation of its own, that files are
   * copied as they are: the content of a file cannot be anonymized. A run that
   * anonymizes its records copies no file without it.
   */
  acceptedAsIs: boolean;
}

/**
 * The object a copied file is counted under: a Salesforce File by its
 * document, whose removal takes its versions and links with it, and a legacy
 * attachment by itself.
 */
export type ForgeFileObject = 'ContentDocument' | 'Attachment';

/**
 * Why a file attached to a record in scope was not copied: larger than the
 * run's cap, kept outside Salesforce, or hanging only on records the run did
 * not create — linked to what the target already held, or refused.
 */
export type ForgeFileLeftOutReason = 'too-large' | 'external' | 'record-not-created';

/** One file attached to a record in scope. */
export interface ForgeFileEntry {
  /** The object the file is counted under. */
  objectApiName: ForgeFileObject;
  /** Its id in the source: the document, or the attachment. */
  sourceId: string;
  /** Its title or name, as the source holds it. */
  name: string;
  /** Its size in bytes. */
  bytes: number;
}

/** A file a run left out, and why. */
export interface ForgeFileLeftOut extends ForgeFileEntry {
  /** Why it was not copied. */
  reason: ForgeFileLeftOutReason;
}

/** What a run did with the files of one object. */
export interface ForgeFileObjectReport {
  /** The object the files are counted under. */
  objectApiName: ForgeFileObject;
  /** Files within the cap attached to records in scope: what the run set out to copy. */
  planned: number;
  /** Their size, in bytes. */
  plannedBytes: number;
  /** Files written to the target. None on a dry run. */
  copied: number;
  /** Files whose content could not be read, or that the target refused. */
  failed: number;
}

/**
 * The file a run is copying, as its progress says it: its place among those
 * it copies, and how many they are. A clone of the whole org, which reads its
 * files page by page, does not say how many.
 */
export interface ForgeFileUnderWay {
  at: number;
  of?: number;
}

/**
 * What a run did with the files attached to the records it cloned: Salesforce
 * Files, the latest version of each, and legacy attachments.
 */
export interface ForgeFilesReport {
  /** Largest file the run copied, in bytes. */
  maxFileBytes: number;
  /** Per object, what the run copied — or, on a dry run, would copy. */
  objects: ForgeFileObjectReport[];
  /** Links written to the other records in scope a copied file was linked to. */
  links: number;
  /** The files left out, each with why. */
  leftOut: ForgeFileLeftOut[];
  /** On a dry run, every file it would copy. Absent from a run that wrote. */
  wouldCopy?: ForgeFileEntry[];
  /**
   * The target's file storage left, in bytes, as read before anything was
   * written. Absent when there was no file to copy, so none was read.
   */
  remainingStorageBytes?: number;
  /**
   * On a dry run, why the files of its records could not all be looked up in
   * the source: the refusal a real run stops on before writing anything. The
   * files it lists are then only those the lookups that answered found.
   * Absent when every lookup answered, and from a run that wrote, which
   * never gets past it.
   */
  lookupFailure?: string;
}

/**
 * The fields of one object a run left out because they hold a file's content:
 * read through the API, each gave the address of its file, never the file. Or
 * because they are encrypted, and read masked.
 */
export interface ForgeFieldsLeftOut {
  /** API name of the object. */
  objectApiName: string;
  /** The fields left empty in every record of it the run wrote. */
  fields: string[];
  /**
   * Of encrypted fields, why the org would not say whether the user has View Encrypted Data, in
   * its words, when it would not: the fields are left out all the same.
   */
  encryptedUnread?: string;
}

/**
 * Why the target took none of the values a field of the source carried, the
 * source letting the run write it:
 *
 * - `absent`: the target does not define the field — the Tooling API's
 *   `FieldDefinition` does not list it there, or, of a part of a standard
 *   address, the address it is a part of;
 * - `hidden`: the target defines it, and field-level security hides it from
 *   the user the run writes as, whose describe leaves it out;
 * - `not-creatable`: that user's describe lists it, read only: field-level
 *   security grants no Edit, or the target computes it (a formula);
 * - `unclassified`: the target's describe leaves it out, and the read of
 *   `FieldDefinition` did not say which of the first two it is: the org
 *   refused it, the run ended before it, or it cannot tell — a part missing
 *   from an address the target shows, a part of a compound field whose
 *   compound is not known, a person account's or an activity's custom field
 *   it does not list.
 */
export type ForgeFieldNotWrittenReason = 'absent' | 'hidden' | 'not-creatable' | 'unclassified';

/**
 * A field of an object the source lets the run write and the target does not,
 * that rows the run sent carried a value of: left out of every one of them.
 * Pushed to a scratch org without the permission set that grants them,
 * custom fields went so, the clone a success and every one of them empty.
 */
export interface ForgeFieldNotWritten {
  /** API name of the object. */
  objectApiName: string;
  /** API name of the field, as the source names it. */
  field: string;
  /** Why the target took none of its values. */
  reason: ForgeFieldNotWrittenReason;
  /** Rows the run sent, or a dry run would send, that carried a value of it: written or refused alike. */
  rows: number;
  /** Of an `unclassified` field, the org's answer to the read of `FieldDefinition`, when it gave one. */
  unclassifiedBecause?: string;
}

/**
 * What the part of a run already in the target holds of personal data as the
 * source does, its graph having named or selected fewer fields than the part
 * that takes it up anonymizes.
 */
export interface ForgeCopiedAsRead {
  /** Per object it wrote, the personal fields it did not anonymize. */
  objects: ForgeFieldsAnonymized[];
  /** Of these objects, those whose fields could not be read again: others of them may have been copied too. */
  notRead?: string[];
  /** Its journal alone says what it wrote, not what it anonymized: it may have anonymized some of them. */
  unsure?: true;
  /** Someone may have unticked some of them for it: it did not keep who left them. */
  mayBeUnticked?: true;
}

/** The fields of one object a run anonymized in the rows it wrote, by their source names. */
export interface ForgeFieldsAnonymized {
  /** API name of the object. */
  objectApiName: string;
  fields: string[];
  /**
   * Of `anonymizedAsWritten`, the fields the run was to anonymize that the
   * target does not have, or does not show the user it wrote as: no row
   * carried them, and no copy holds a value of them. Absent when there is
   * none, and from runs recorded before it was kept, which name them among
   * `fields`.
   */
  notInTarget?: string[];
  /**
   * Of `copiedAsReadBefore`, the fields the source holds nothing in on the
   * records looked at, the first of those that part wrote: a list names them
   * last (`personalFieldsFirst`). Absent when there is none, and when nobody
   * looked.
   */
  empty?: string[];
}

/**
 * Per object, by API name, the texts of one line a run in the mode
 * `everything` left as read since a write finds records by them — an External
 * ID, a field an org holds unique —, and on how many records each holds
 * something the run replaces in every other text: a name, an email, a phone
 * number, an identifier. Counts and names of fields, never a value.
 */
export type HeldInKeys = Record<string, Record<string, number>>;

/**
 * By object, then by field under its source name, the records whose text was
 * cut to the length its field takes once it was read for personal data: a
 * made-up address or number can be longer than the one it replaces.
 */
export type TextsCut = Record<string, Record<string, number>>;

/**
 * The names a run in the mode `everything` read its texts for, besides those
 * of each record: the full names of its people, and the companies a record is
 * tied to. Counts and API names, never a name.
 */
export interface NamesInTexts {
  /** The people whose full name every text was read for. */
  people: number;
  /** The companies whose name the texts of the records tied to them were read for. */
  companies: number;
  /**
   * Of `people`, those who gave their name themselves, on a web form or as an
   * email's sender, with an address that does not say it is theirs: a tool's
   * or a shared box's as often as a person's. The texts about their own
   * message alone were read for these; absent for none.
   */
  sendersApart?: number;
  /**
   * Set when it read them in whole tables, those of records it does not copy
   * among them: a clone of whole tables reads them before its first write, in
   * all the rows of an object even under a cap, and a delta Sync in those that
   * did not change too. Absent when they are the names of the records it
   * copies alone: a clone of a record, of a query's records or of a sample,
   * and what reads its objects whole under their filters.
   */
  wholeTables?: true;
  /**
   * Set when the run keeps the owners by name (`ForgeConfig.owners`, `same`):
   * no text was read for the name of a user, those its records point at
   * included. Absent when they were looked for.
   */
  ownersKept?: true;
  /**
   * Set when the run read more people, or more companies, than it keeps
   * the names of (`most`): a text may still name one of the others.
   */
  past?: { most: number; people?: true; companies?: true };
  /**
   * The objects whose names it could not read, with why, as a code: a text
   * may still name one of them, and the run is partial. Of a delta Sync,
   * `next` says what the next run does of the texts not written meanwhile: it
   * reads their records again (`again`), the failure being one that may
   * pass, or it reads only what changed since (`changed`), and a full run
   * alone writes them.
   */
  unread?: Array<{ objectApiName: string; code: string; next?: 'again' | 'changed' }>;
  /**
   * Of a Sync that could not read them all, the texts it did not write, a
   * value each, none counted too: each may say a name it could not look for.
   * A record the target holds keeps the text it has, a new one goes without
   * it, or with a token where the target requires the field. Absent from a
   * Forge run, which writes them.
   */
  textsLeft?: number;
  /**
   * The requests to the source that read them, besides the run's own reads,
   * where they are said apart: a Sync run counts none of the source's.
   */
  requests?: number;
}

/**
 * A field the user left out (`ForgeConfig.fieldExclusions`) that names
 * nothing in the source: no object of that name (`missing: 'object'`), or no
 * field of that name on it (`'field'`). A name that differs from the source's
 * in case alone is no such field: it is matched, and left out. Typed
 * `Contact.Emial`, the run wrote every contact's email address, the field the
 * user believed left out.
 */
export interface ForgeFieldExclusionUnmatched {
  /** The object, as the source names it when it has it, as given otherwise. */
  objectApiName: string;
  /** The field, as given. */
  field: string;
  missing: 'object' | 'field';
  /** Of a field missing, the field of the object whose name is nearest the one given. */
  nearest?: string;
}

/**
 * One difference between the source's and the target's schema that Review's
 * Metadata tab names (`forge:metadata-diff:response`), each said by its code
 * and what it needs to be said in the page's language and acted on: the
 * object, the field, and per issue the types of both orgs, or the org that
 * would not describe the object with its own words. `details` says it all in
 * English, with what Execute does about it and what lifts it.
 */
export interface ForgeMetadataDiffEntry {
  objectApiName: string;
  /** Empty for an entry about the object as a whole. */
  fieldApiName: string;
  /**
   * `missing`: the target has no such field. `type_mismatch`: its type there
   * differs. `permission_denied`: the user the clone writes as may not set it
   * there. `object_missing`: the target has no such object, or the user cannot
   * see it. `unreadable`: an org could not describe it. `object_not_createable`:
   * the target has it, and the user may not create its records there.
   *
   * Of a field the source lets the clone write and the target's describe
   * leaves out, as the Tooling API's `FieldDefinition` of the target tells it
   * (`ForgeFieldNotWrittenReason`): `missing` when it does not list it;
   * `hidden` when it does, field-level security hiding it from the user the
   * clone writes as; `unclassified` when it could not tell, the org refusing
   * the read, or the field one it cannot tell of. Each was `missing`, with
   * "Deploy the field" to a field deployed and hidden.
   */
  issue:
    | 'missing'
    | 'type_mismatch'
    | 'permission_denied'
    | 'object_missing'
    | 'unreadable'
    | 'object_not_createable'
    | 'hidden'
    | 'unclassified';
  severity: 'info' | 'warning' | 'error';
  /** The difference in English, with what Execute does and what lifts it. */
  details: string;
  /** Of `object_not_createable`, who may create its records, as the target said. */
  notCreatableBy?: 'platform' | 'setup' | 'feature' | 'parent' | 'user';
  /** Of `type_mismatch`, the field's type in the source and in the target. */
  sourceType?: string;
  targetType?: string;
  /**
   * Of `unreadable`, the org that would not describe the object, and its own
   * words; of `unclassified`, the target's answer to the read of
   * `FieldDefinition`, when it refused it.
   */
  unreadIn?: 'source' | 'target';
  orgError?: string;
  /**
   * Of `unclassified`, when `orgError` is SandForge's own reason rather than
   * the org's — the read stopped, past the requests or the time it may take,
   * an answer of more than one page —, its code and the number it names, for
   * the page to say it in its language; `orgError` keeps the English.
   */
  orgErrorCode?: UnreadCode;
  orgErrorLimit?: number;
}

/** Records from outside a run copied for its rows (`expandOrphanParents`), of one object. */
export interface ForgeOrphanParentsCopied {
  objectApiName: string;
  rows: number;
}

/**
 * The parents a run brought along for rows that cannot be written without
 * them, and left alone in the target, of one object: each went in, no row it
 * was brought for did, and no other record of the run is tied to it. The
 * removal of the run deletes them with the rest it created.
 */
export interface ForgeParentsLeftAlone {
  objectApiName: string;
  rows: number;
  /** Their ids in the target, the first of them past twenty; of a simulation, in the source. */
  ids: readonly string[];
}

/**
 * The parents a run would have copied from outside it for its rows
 * (`expandOrphanParents`) and did not, the most it copies reached
 * (`maxOrphanParentExpansions`).
 */
export interface ForgeOrphanParentsCapped {
  /** The most parents the run copies from outside it. */
  cap: number;
  /** The parents past it, none copied. */
  notCopied: number;
  /** Their objects, in the order first met. */
  objects: string[];
}

/**
 * What refused a field rows went in without: a validation rule of the target
 * (`FIELD_CUSTOM_VALIDATION_EXCEPTION`), a restricted picklist of the target
 * that refused its value (`INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST`), or the
 * lookup filter of a lookup the target lets be empty, which refused the record
 * it names (`FIELD_FILTER_VALIDATION_EXCEPTION`). The picklist's refusal gets
 * past the check made before the write when the record type the row goes in
 * with was never given values of the field: it takes none of them, while the
 * target's UI API answers the field's every value for it.
 *
 * Or the target itself, holding the row's owner inactive
 * (`INACTIVE_OWNER_OR_USER`, which names no field): Forge's alone, and only of
 * `OwnerId`. A sandbox made from a production holds the production's users,
 * its inactive ones inactive, and refuses a record such a user owns unless the
 * user the run writes as may give one an inactive owner. The run leaves such an
 * owner out before the write when it can tell; one the target refuses all the
 * same — the refusal naming the owner the row was sent with, or naming no one
 * of a row that carries no audit field — has its row written again without it,
 * and the record goes to the user the run writes as. An owner the run's owner
 * mapping gives is never left out.
 *
 * Or the target itself again, not taking the value for an email address
 * (`INVALID_EMAIL_ADDRESS`), as it does not one of Salesforce's own sample data.
 */
export type ForgeFieldRefusal =
  | 'validation-rule'
  | 'restricted-picklist'
  | 'lookup-filter'
  | 'inactive-owner'
  | 'invalid-email';

/** A field the target refused rows on, left out as they were written again. */
export interface ForgeRefusedField {
  /** The field, by the API name the run writes it under. */
  field: string;
  /**
   * What refused it. Absent from runs recorded before a restricted picklist's
   * refusal was written again: a validation rule's was the only one then.
   */
  refusedBy?: ForgeFieldRefusal;
  /**
   * What the target refused the rows with, `STATUS_CODE: message`: the rule's
   * own words, the picklist's, which name the value it refused, the lookup
   * filter's, or those on an address, which goes unsaid (`<value>`).
   */
  reason: string;
  /**
   * Rows written without it: sent again without it once refused, or, its
   * value refused under the same record type earlier in the run, sent without
   * it from the start.
   */
  rows: number;
  /**
   * The value the rows went in with in place of the one refused: the first
   * their record type takes of the field's list, for one the target requires.
   * Absent when they went without the field.
   */
  replacedWith?: string;
  /** What `replacedWith` is the first value of; absent of one a rule declares. */
  firstOf?: ForgeFirstOf;
}

/**
 * What a value written in a picklist the target requires is the first of: the
 * values the record's type takes there, or the field's own list, for an object
 * without record types and where the target does not say what a type takes.
 */
export type ForgeFirstOf = 'record-type' | 'list';

/**
 * Of one article version object (`Knowledge__kav`), what became of the
 * articles a clone wrote: the platform creates each as a draft, and the clone
 * publishes those the source holds published once everything is written. Those
 * the target did not publish are among the errors, as records left drafts.
 */
export interface ForgeArticles {
  objectApiName: string;
  /** Published in the target; of a dry run, those a run would publish. */
  published: number;
  /** Left drafts, or, of a dry run, that would stay so: the source holds them as drafts, or archived. */
  asInSource: number;
  /** Of a dry run, those the source would not say it holds published, and why: a run asks again. */
  untold?: { count: number; reason: string };
}

/**
 * Of one object, the rows a clone sent again because the target could not
 * lock a record their write needed, by the operation they went by: the rows
 * it inserted or upserted, or the updates of rows it had written — the
 * lookups of its second pass, the statuses it gave back.
 */
export interface ForgeSentAgainForALock extends SentAgainForALock {
  objectApiName: string;
  write: 'insert' | 'upsert' | 'update';
  /** The most times one of them went again: three at most. */
  tries: number;
}

/** A relation the target held before a run, and the fields of it the run filled: ids and names alone. */
export interface ForgeRelationFilled {
  id: string;
  fields: string[];
  /**
   * When the relation was last modified before that, as the org dates it, and
   * by whom: what tells, of one two parts of a run filled, whether someone
   * wrote to it between the two.
   */
  found?: { at: string; by: string };
}

/**
 * The relations between contacts and accounts a clone linked to the direct
 * one the platform makes of a contact with its own account, rather than
 * insert, and what became of the source's fields they lacked.
 */
export interface ForgeDirectRelations {
  /** The relations linked. */
  records: number;
  /** Of them, those an update gave the source's fields they lacked. None in a dry run. */
  given: number;
  /** Why some were left as the target holds them, in its words. The run is `partial`. */
  refusal?: string;
  /** Those given the other fields without these, which the target refused. The run is `partial`. */
  without?: { records: number; fields: string[]; refusal: string };
  /** Those that keep their own value of these fields, which the source holds another of. */
  kept?: { records: number; fields: string[] };
  /** Of a dry run, those an update would give the source's fields they lack, and which. */
  wouldGive?: { records: number; fields: string[] };
  /**
   * Those of contacts the target held before the run, whose empty fields it
   * filled: a removal of the run empties them again. `relations` names the
   * first of them, and the run's journal every one. `sentAt` says when the
   * last of those updates went, on this machine's clock, of a run told by its
   * journal: killed then, no other date of it says when it stopped writing.
   */
  filled?: { records: number; relations: ForgeRelationFilled[]; sentAt?: string };
  /**
   * When the relations of `without` took what they took: a retry of the run
   * goes by it to give them the rest, and leaves one someone wrote to since.
   */
  givenShort?: ForgeRelationWrites;
}

/** The first and the last of some updates of a run, as the target dates them, ISO 8601, and whose they are. */
export interface ForgeRelationWrites {
  first: string;
  last: string;
  /** The user the run wrote as. */
  by: string;
}

/**
 * The rows of one object the target refused on fields it named — a validation
 * rule, a restricted picklist refusing their value, or the lookup filter of a
 * lookup the target lets be empty — written again without those fields and
 * taken that time. A validation rule that names none is read by its message,
 * and the addresses and numbers its formula reads stand for the fields named.
 * Any other row refused without a field named, or refused again with nothing
 * more it could go without, is a failure instead.
 */
export interface ForgeWrittenWithoutFields {
  /** API name of the object. */
  objectApiName: string;
  /** Rows written so: among the records the run created, or wrote over by an upsert. */
  rows: number;
  /** Each field left out of them, with the refusal that named it. */
  fields: ForgeRefusedField[];
}

/**
 * Why a run did not write a picklist value as it read it: the target has no
 * such value for the field, the record type the row goes in with does not keep
 * it, or the value of the field it depends on does not allow it.
 */
export type ForgePicklistRefusal = 'not-in-target' | 'record-type' | 'controlling-value';

/**
 * Why a run did not write a picklist as it read it: the target refuses the
 * value, or the run's own anonymization emptied a field the target requires,
 * whose rows were given a value of its list, no made-up one being on it.
 */
export type ForgePicklistChangeReason = ForgePicklistRefusal | 'anonymized';

/**
 * How what stands in the place of a picklist value refused was chosen:
 * `default`, the record type's default for the field; `decision`, the value the
 * user gives the field where a row leaves it empty; `first`, the first value
 * the record type allows, or the field's list holds where no record type was
 * read. The last two for a field the target requires, and sets no default for.
 */
export type ForgePicklistReplacement = 'default' | 'decision' | 'first';

/**
 * Picklist values of one field of one object that a run did not write as it
 * read them, for one reason, and what the rows were written with instead.
 */
export interface ForgePicklistValuesChanged {
  /** API name of the object. */
  objectApiName: string;
  /** API name of the field. */
  field: string;
  /** Why the target would have refused them, or that the run emptied the field. */
  reason: ForgePicklistChangeReason;
  /** The values read that it would have refused, each once; none for `anonymized`. */
  values: string[];
  /** The rows that carried one of them. */
  rows: number;
  /** The record type the rows went in with, by API name, when the run read what it allows. */
  recordType?: string;
  /** For `controlling-value`, the field whose value decides. */
  controllingField?: string;
  /** What the rows were written with instead; absent when the value was left out. */
  replacedBy?: string;
  /** How `replacedBy` was chosen. */
  replacement?: ForgePicklistReplacement;
  /**
   * What a `first` value is the first of, where `recordType` does not say it:
   * `record-type`, of the type the target gives a record that names none;
   * `list`, where the target did not say what `recordType` takes. Absent, it
   * is `recordType`'s, or, with none, the field's list's.
   */
  firstOf?: ForgeFirstOf;
  /**
   * Set where the value was left out of records an upsert found in the target
   * with a value of their own there, which they keep.
   */
  keptInTarget?: true;
}

/** What a contact point field holds: email addresses, or phone numbers. */
export type ForgeContactPointKind = 'email' | 'phone';

/** One field whose values a run neutralized, and how many of them. */
export interface ForgeContactPointField {
  /** API name of the object. */
  objectApiName: string;
  /** The field, by the API name the run writes it under. */
  field: string;
  /** What it holds. */
  kind: ForgeContactPointKind;
  /** The values neutralized, in the rows the run sent. */
  values: number;
}

/**
 * A field a validation rule of the target reads that a run makes unreachable
 * before it writes it — an address put under `.invalid`, a phone number made
 * a fictional one — as a plan names it beside the rule: read off the rule's
 * formula, never evaluated.
 */
export interface ForgeContactPointRead {
  /** The field, by its API name in the target. */
  field: string;
  /** What it holds. */
  kind: ForgeContactPointKind;
}

/**
 * Of one field a run made unreachable, the rows a validation rule of the
 * target refused under the first form the run wrote, and what became of
 * them: written under another form, as unreachable — an address under
 * `.test`, a phone number in another layout of the same fictional number —
 * or, every form refused, without the field.
 */
export interface ForgeContactPointRefusal {
  /** API name of the object. */
  objectApiName: string;
  /** The field, by the API name the run writes it under. */
  field: string;
  /** What it holds. */
  kind: ForgeContactPointKind;
  /** The rows written under another form of the field's value. */
  otherForm: number;
  /** The rows written without the field. */
  withoutField: number;
}

/**
 * Whose the records a run writes are (`ForgeConfig.owners`), the words of a
 * checkpoint's replay (`--owners same|me`):
 *
 * - `same`: a record keeps its owner where the target holds the same active
 *   standard user — under its Id, which two sandboxes of one production
 *   share, or under its username once a sandbox's name is taken off — or a
 *   queue of the same Id or developer name that takes the object; any other
 *   lookup at a user keeps its user so. A clone of whole tables or of the
 *   whole org carries as read the owners the target holds under their Id, as
 *   it always did, and looks for the others under their username or
 *   developer name.
 * - `me`: every record goes to the user the run writes as.
 *
 * An owner mapping (`ownerMappings`) comes first either way.
 */
export type ForgeOwnersChoice = 'same' | 'me';

/**
 * Whose the records a run wrote went in as (`ForgeConfig.owners`), counted
 * by record, as a checkpoint's replay counts them: kept, or given to the user
 * the run writes as, with why. A dry run counts what it would send. Of the
 * records whose object has an owner the run writes; the rest is not counted.
 */
export interface ForgeOwnersReport {
  /** The choice the run went by, its default when none was given. */
  choice: ForgeOwnersChoice;
  /** Records sent with their owner kept: the same user or queue, or the one a mapping gives. */
  kept: number;
  /** Of `kept`, those whose user was found under its username, a sandbox's name taken off. */
  byUsername: number;
  /** Records sent without their owner, which the target gives the user the run writes as. */
  toRunningUser: number;
  /**
   * Of `toRunningUser`, why, when it was not the choice: the target holds no
   * such user, holds it inactive or not as a standard user, or holds no
   * queue of the name taking the object.
   */
  reasons: { notInTarget: number; inactive: number; queueMissing: number };
  /**
   * The other lookups at a user — an approver, a reviewer. Of a run under
   * `same`: values kept for the same user, under its Id or found under its
   * username, and values left empty for want of one. Of a clone of records
   * under `me`: the values left empty, as it sends no user of the source.
   * Absent from any other run under `me`.
   */
  userLookups?: { kept: number; leftEmpty: number };
  /**
   * The source owners a mapping names that own no record the run read: an id
   * mistyped, or a user who owns nothing of what was cloned. Absent when each
   * owns one, and from a run that did not read all it set out to, or that
   * takes up or retries another.
   */
  mappedNotMet?: string[];
}

/**
 * What a run did with the email addresses and phone numbers of the rows it
 * wrote: neutralized them, unless it was told to keep them as they are
 * (`ForgeConfig.keepContactPoints`). Counted once the target took their row,
 * in the fields the write may set: nothing of a record refused, held back or
 * linked to one the target holds, nor of a field nobody may write, such as the
 * phone a case shows of its contact. A dry run counts those a run would write.
 */
export interface ForgeContactPointsReport {
  /**
   * Whether the run neutralized them: every address under `.invalid`, every
   * phone number a fictional one. False when it kept them as the source holds
   * them, and then nothing is counted.
   */
  neutralized: boolean;
  /** Each field that had a value neutralized, objects in the order the run wrote them. */
  fields: ForgeContactPointField[];
  /**
   * The values neutralized, every field together, with those a record went
   * without, which `numbersExhausted` and `refusedForms` say.
   */
  values: number;
  /**
   * The values the rows written held unreachable already, and the run left as
   * they were: an address under `.invalid` or `.test`, a number of the range
   * kept for fiction, as an anonymization writes them. Zero of a run that
   * neutralized nothing for want of any; absent of one that neutralized some
   * and met none.
   */
  alreadyUnreachable?: number;
  /**
   * The phone numbers left out, their field empty, because every fictional
   * number of the range was already given to another number of the run: the
   * range holds 10 000. Absent when none was.
   */
  numbersExhausted?: number;
  /**
   * Per field, the rows a validation rule of the target refused under the
   * first form the run wrote, written under another or without the field:
   * the address under `.test` once the target refused `.invalid`. Absent
   * when the target refused none.
   */
  refusedForms?: ForgeContactPointRefusal[];
  /**
   * Of an Autopilot run that kept them under a framework: the email and phone
   * fields a rule of the framework replaced on the objects written, never in
   * the target as the source holds them. Absent when none was.
   */
  replacedByFramework?: Array<{ objectApiName: string; field: string }>;
}

/**
 * When the target org dated a run's writes, by its own clock: what removing
 * the run's records tells a change made since the run by.
 */
export interface ForgeWrittenBetween {
  /**
   * The earliest `CreatedDate` of the records the run created, ISO 8601 — the
   * system stamp of a record whose audit dates the run may have copied from
   * the source, both orgs letting its user set them.
   */
  first: string;
  /**
   * The latest `LastModifiedDate` the run left on them, read as it ended —
   * the system stamp, likewise: a record modified after it was changed since
   * the run. ISO 8601.
   */
  last: string;
  /**
   * Of a run dated from its journal, when it stopped writing: when it ended,
   * or its last call went, on the clock of the machine that ran it, ISO 8601.
   * A call it was killed during may have ended long after, and `last` with
   * it: what someone else than the run's user modified in between is theirs.
   */
  stoppedAt?: string;
  /**
   * How far the target's clock stood ahead of that machine's then, in
   * milliseconds, where the journal kept it. Absent, it is read as it stands
   * when the run is removed.
   */
  stoppedAheadMs?: number;
  /**
   * The objects of the records a call or a Bulk API job wrote long after that,
   * when one did: the records it dated anew under them no longer tell whether
   * someone had changed them.
   */
  landedLate?: string[];
  /**
   * Of a run dated from its journal, the statuses its last call was giving
   * back when it was killed, or whose answer was lost: a record the org dates
   * after the run for one of them was changed by the run.
   */
  statusesSent?: ForgeStatusSent[];
  /**
   * The updates of records whose answer the run never had, killed during one
   * or its connection broken: a record the org dates after the run for one of
   * them was changed by the run.
   */
  updatesSent?: ForgeUpdateSent[];
  /**
   * Who was the last to modify the records the run created, counted as it
   * read their dates back: what tells its removal the user an automation of
   * the target works as, who wrote to nearly all of them, from a colleague
   * who changed one while the run was still writing. Absent from a run of a
   * version before, one killed, and one of the whole org.
   */
  lastModified?: ForgeLastModified[];
  /**
   * The records someone changed while a call of the run waited to go again,
   * after the connection broke: changed since the run for its removal, though
   * the target dates them within it and names the run's own user. Absent when
   * no call told one.
   */
  changedAsItWrote?: string[];
}

/** A status a run sent to give back to a record it wrote as a draft, no answer said. */
export interface ForgeStatusSent {
  objectApiName: string;
  /** The record, by its Id in the target. */
  id: string;
  status: string;
  /** When its call went, on the clock of the machine that ran it, ISO 8601. */
  at: string;
}

/** An update a run sent and had no answer of: a lookup its records went in without, filled in since. */
export interface ForgeUpdateSent {
  objectApiName: string;
  /**
   * The records it wrote, by their Id in the target, each with a digest of
   * what it was sent for `fields`: never the values.
   */
  rows: Array<{ fields: string[]; records: Array<[id: string, digest: string]> }>;
  /** When its call first went, on the clock of the machine that ran it, ISO 8601. */
  at: string;
  /** When it last went, where the network broke it and it was sent again. */
  lastAt?: string;
  /** The Bulk API job it went as, once the org had opened it. */
  job?: string;
}

/** Of one object's records a run created, who was the last to modify them as it ended. */
export interface ForgeLastModified {
  /** API name of the object. */
  objectApiName: string;
  /** Records of it the target gave the dates of. */
  records: number;
  /**
   * The users, by Id: the records each was the last to modify, and of those
   * the ones modified within ten seconds of their creation (`soon`). The ten
   * with the most, at most. Counted by a removal, once the run had ended, the
   * records each modified since are left out, and said apart (`late`).
   */
  by: Array<{ userId: string; records: number; soon: number; late?: number }>;
  /**
   * Of the records the run wrote to again, those someone else had changed
   * since it created them, as it found each right before: the org names the
   * run as the last to have modified them since.
   */
  before?: ForgeChangeBefore[];
}

/** A change someone else than the run had made to a record of its own, which it wrote to again after. */
export interface ForgeChangeBefore {
  /** The record, by its Id in the target. */
  id: string;
  /** When the target dated it, ISO 8601. */
  at: string;
  /** The user, by Id. */
  by: string;
}

/**
 * What a verification of a run's records concluded: `verified` when every
 * record it read back is in the target and every lookup it checked points at
 * the record the run set it to; `partial` when a record is gone, deleted or
 * out of the user's sight, a lookup points elsewhere or is empty, or a part
 * could not be checked; `unstable` when no two readings of the target agreed
 * within the attempts, the target still being written to.
 */
export type ForgeVerificationVerdict = 'verified' | 'partial' | 'unstable';

/**
 * Why a lookup that does not point where the run set it is not broken:
 * `lookup-filter`, it is empty, a lookup filter of the target having refused
 * the record it named, and the run left it so, as it said; `automation`, it
 * points at a record the user the run wrote as created in the target during
 * the run, one the run did not create: the target's automation set it; `run`,
 * it is empty, the run leaving that lookup empty on every record, as it said:
 * a clone of the whole org leaves the quote an opportunity syncs with empty.
 */
export type ForgeVerificationLinkCause = 'lookup-filter' | 'automation' | 'run';

/** A lookup of a record the run created that no longer points where the run set it. */
export interface ForgeVerificationLink {
  /** The record, by its id in the target. */
  recordId: string;
  /** The lookup, by its API name in the target. */
  field: string;
  /**
   * The id the record's parent got in the target: what the run set the
   * lookup to. Of a lookup checked by what it points at (`parents`), the
   * object its parent is a record of.
   */
  expected: string;
  /** What the target holds in it now; null when it is empty. */
  found: string | null;
  /** Why it is not broken, when the target explains it. */
  cause?: ForgeVerificationLinkCause;
  /**
   * Set on a lookup of a run that keeps no source to read it from, a seed's,
   * checked by what it points at (`SeedRunVerifier`): a record the run
   * created (`run`), one the org held before it (`org`), one of the records
   * named by id (`ids`), or, a run that declared none, a record of the run or
   * one the org held before it (`run-or-org`).
   */
  parents?: SeedLinkParents;
}

/** Where a seed's lookup was to point: see `ForgeVerificationLink.parents`. */
export type SeedLinkParents = 'run' | 'org' | 'ids' | 'run-or-org';

/**
 * The lookups of one field of one object that a lookup filter of the target
 * refused and the run left empty — the row written again without the
 * lookup, or the lookup not filled in by the second pass — by the records'
 * ids in the target. What a verification tells from a lookup that broke.
 */
export interface ForgeLookupsLeftEmpty {
  /** API name of the object. */
  objectApiName: string;
  /** The lookup, by the API name the run wrote it under. */
  field: string;
  /** How many records the run left so. */
  records: number;
  /** Their ids in the target, the first few thousand. */
  recordIds: string[];
}

/** A record the run created that was modified after the run ended. */
export interface ForgeVerificationChange {
  /** The record, by its id in the target. */
  recordId: string;
  /** When the target last modified it, as the org wrote the date. */
  modifiedAt: string;
  /** The user who did, by id, when the object keeps who modified it. */
  modifiedById?: string;
}

/** What a verification found of one object's records the run created. */
export interface ForgeVerificationObject {
  /** API name of the object. */
  objectApiName: string;
  /** The records of the object the verification set out to read back. */
  expected: number;
  /** Read back from the target. */
  present: number;
  /** In the target's recycle bin. */
  deleted: number;
  /**
   * Neither read back nor in the recycle bin: emptied from the bin, or out of
   * the sight of the user the target is read as. Never taken for deleted.
   */
  notVisible: number;
  /**
   * Of the present, the records modified after the run ended, by someone or by
   * automation: a removal keeps them unless it is told to take them too.
   */
  changed: number;
  /** The first few of them. */
  changedRecords: ForgeVerificationChange[];
  /** The first few deleted, by id. */
  deletedIds: string[];
  /** The first few not visible, by id. */
  notVisibleIds: string[];
  /** The lookups checked on the sample of the object's records. */
  linksChecked: number;
  /**
   * Of those, the ones that point elsewhere than the run set them, or are
   * empty, the target explaining neither.
   */
  linksBroken: number;
  /** The first few of them. */
  brokenLinks: ForgeVerificationLink[];
  /**
   * The lookups found empty, by their fields, that the run may have left so,
   * what was read of it not saying which: the summary of an earlier version,
   * a journal, a configuration no longer kept, or a count of the records it
   * could not set one on, which names none of them. Each is counted in
   * `linksBroken` all the same. Absent when the run says them, or no lookup
   * was found empty.
   */
  emptyPerhapsByTheRun?: string[];
  /**
   * Of the lookups checked, those empty because a lookup filter of the target
   * refused the record they named, the run leaving them so: not broken.
   * Absent from verifications made before they were told apart.
   */
  linksLeftEmptyByFilter?: number;
  /**
   * Of the lookups checked, those pointing at a record the user the run
   * wrote as created during the run, which the run did not create: set by
   * the target's automation, not broken.
   */
  linksSetByAutomation?: number;
  /**
   * Of the lookups checked, those empty because the run leaves that lookup
   * empty on every record, and said so: not broken. Absent when none.
   */
  linksLeftEmptyByTheRun?: number;
  /** The first few of them all, each with its cause. */
  explainedLinks?: ForgeVerificationLink[];
  /** Why the object could not be read; nothing of it was judged then. */
  error?: string;
  /** Why its lookups could not be checked, when they could not. */
  linksUnchecked?: string;
  /** Why the recycle bin could not be read for the records not read back. */
  recycleBinUnread?: string;
  /**
   * Records of the object the platform wrote with one the run created — a
   * person account's contact, the task of an email, an opportunity's contact
   * role —, which the run links to and which go with their record, read back
   * in the target: the run's as much as those it wrote, created by its user
   * in its window. Each goes with its record, judged among the run's own: one
   * not read back lowers nothing. Of feed items, the records' creations the
   * platform posted in the run's window as its user, past those the run
   * wrote, are counted here too, as the posts it adds for a record of the run
   * — one an email of a case —, and so are the records it writes with one of
   * the run's that the run did not link to: a contact's direct relation to
   * its account. Absent when none was read back.
   */
  withTheirRecord?: number;
  /**
   * Records of the object the user the run wrote as created in the run's
   * window past those of the run read back that the target dated in it, and
   * those the platform wrote with them (`withTheirRecord`), each told by its
   * id rather than by a difference of counts: the target's automation,
   * another session writing as that user — or a call sent twice. A run
   * taken up from its journal wrote again the call it had under way when it
   * was killed, and every record the run wrote was there. Absent when none,
   * or when the run's window or user is not known.
   */
  moreInTheWindow?: number;
  /**
   * Of feed items, those of `moreInTheWindow` by the type the target gives
   * each (`CallLogPost`, `TextPost`): what tells a post someone wrote from
   * one the target made. Absent when the target does not say.
   */
  moreInTheWindowByType?: Record<string, number>;
  /**
   * Why the records the run's user created in the run's window could not be
   * counted, the org not having answered: whether it holds more than the run
   * wrote is not known, and the verification is partial. Absent when they
   * were counted, and when the org lets no one count them.
   */
  createdUnread?: string;
}

/**
 * A verification of what a run created, once the target has settled: every
 * record read back, a sample of each object's lookups checked against the
 * ids the run's parents got, and the records changed since the run, read
 * until two readings agree.
 */
export interface ForgeRunVerification {
  /** What it concluded. */
  verdict: ForgeVerificationVerdict;
  /** When it ended, ISO 8601. */
  verifiedAt: string;
  /** How many times the target was read: two that agree end it early. */
  attempts: number;
  /** Per object, in the order the run's records are listed. */
  objects: ForgeVerificationObject[];
  /**
   * Why no lookup was checked: the run did not keep the org it read from, or
   * that org could not be read. Absent when they were checked.
   */
  linksUnchecked?: string;
  /**
   * Why the records created during the run were not all looked for, of an
   * object that has no line of its own for it: the user the run wrote as, or
   * the target's list of objects, could not be read, the org not having
   * answered. Absent when they were.
   */
  createdUnread?: string;
  /**
   * Of a clone from records (`ForgeExecutionResult.roots`), its roots the
   * run wrote or linked to (`of`), and of them those the target holds
   * (`inTarget`): a root it created read back, or one it linked to. Absent
   * from any other run, and when the roots' object could not be read back.
   */
  roots?: { inTarget: number; of: number };
}

/**
 * When one removal of a run's records ran, by the target org's clock, and as
 * which user: what that user created in the org meanwhile is the org's answer
 * to the removal, not a record added since the run.
 */
export interface ForgeRemovalSpan {
  /** When it started, ISO 8601, to the second. */
  first: string;
  /** The latest the org can have dated what it made the org write, ISO 8601. */
  last: string;
  /** The id of the user it ran as. */
  userId: string;
  /** What it counted of the run's records as it began, of the parts no removal had counted before it. */
  counted?: ForgeRemovalCount;
  /**
   * The records someone changed while a call of it waited for the connection
   * to come back, by id: theirs, though dated within it and by its own user.
   */
  changedAsItWrote?: string[];
}

/**
 * Who was the last to modify the records of some parts of a run, as a removal
 * counted it before it deleted any: what it leaves no longer tells the next
 * one the user an automation of the target works as, who had written to
 * nearly all of them. Kept of a clone that counted nothing as it ended, too:
 * one of a version before, one killed, one of the whole org.
 */
export interface ForgeRemovalCount {
  /**
   * The parts whose every record it counted: of a run cut and taken up, their
   * places in its journal; in the panel, the runs, by their id.
   */
  parts: string[];
  lastModified: ForgeLastModified[];
}

/**
 * The records a query chose to clone, as its WHERE, ORDER BY and LIMIT read
 * them, each without its keyword and with the aliases of its FROM written
 * out: `{ where: "Industry = 'Energy'", orderBy: 'CreatedDate DESC', limit: 50 }`.
 * An absent ORDER BY reads as `Id`, an absent LIMIT as the most the run takes.
 */
export interface ForgeRootsQuery {
  where?: string;
  orderBy?: string;
  limit?: number;
}

/**
 * Where the roots of a clone from records came from: the query (`query`),
 * ids given one by one (`records`, the command line's repeated `--record`),
 * or a plan a dry run kept of them, which the run wrote rather than read
 * the query again (`plan`).
 */
export type ForgeRootsFrom = 'query' | 'records' | 'plan';

/**
 * What a clone from records did of its roots — "37 roots of 37 written": the
 * object, where they came from and by what query, the most it takes, the
 * ids it set out with (`asked`) and read (`read`), those the source no
 * longer held, never a failure (`gone`), the roots written and linked to a
 * record the target held, those refused with why, the SHA-256 of the ids,
 * sorted, and when they were read.
 */
export interface ForgeRunRoots {
  objectApiName: string;
  from: ForgeRootsFrom;
  query?: ForgeRootsQuery;
  cap: number;
  asked: number;
  read: number;
  gone: string[];
  /**
   * Of the records named one by one, those in the source that the filter
   * given their object leaves out: not written, nothing read under them, and
   * not in `gone`. Absent when there were none.
   */
  outsideFilter?: string[];
  /**
   * Of the roots read, those no run writes, each with which it is: the copy of
   * an event in the calendar of a user it invites (`copy`), which is cloned by
   * its event, the row of a whole series of events or tasks (`series`), which
   * is cloned by its occurrences, or another Salesforce writes itself
   * (`platform`), a tracked change or the relation of a task with what it is
   * about. Not written, nothing read under them, and not in `failed`. Absent
   * when there were none.
   */
  notCloned?: Array<{ id: string; why: 'copy' | 'series' | 'platform' }>;
  written: number;
  linked: number;
  /**
   * The roots neither written nor linked, each with why. `unanswered` when the
   * target refused none of its object's records: the run stopped, or set the
   * root aside, before it wrote it.
   */
  failed: Array<{ id: string; reason: string; unanswered?: true }>;
  sha256: string;
  readAt: string;
  /**
   * The roots a dry run kept, given to the run more than a day after they
   * were read, which read its query again in their place: how many there
   * were, and when they were read. Absent when no such plan was given.
   */
  readAgain?: { roots: number; readAt: string };
  /**
   * Of `written`, the roots an earlier part of the run wrote, in a run that
   * took up one that stopped: in the target before this part began. Absent
   * when there were none.
   */
  writtenEarlier?: number;
  /**
   * Of `written`, the roots the platform wrote with their person account,
   * which the run wrote in their place — a contact of a person account is
   * never sent on its own. Absent when there were none.
   */
  withTheirAccount?: number;
  /**
   * The roots one by one, in the order their SHA-256 was taken of them: each
   * source id with the id of its copy in the target — the record written, or
   * the one the target held that it was linked to —, none for a root gone,
   * refused or not written, and none on a dry run. What the results export
   * as the roots' copies, and what a retry writes again when the journal of
   * the run it retries is gone. At most `FORGE_ROOTS_MAX`, the most roots a
   * run takes; absent from a result kept before runs named them. `how` tells
   * a copy this part of the run did not write: one it linked to, or one an
   * earlier part wrote.
   */
  ids?: Array<{ source: string; target?: string; how?: 'linked' | 'earlierPart' }>;
  /** The roots `ids` leaves out past `FORGE_ROOTS_MAX`; absent when it names them all. */
  idsLeftOut?: number;
  /**
   * Of a retry, set when it wrote the roots of the run it retried, as that
   * run's journal, or its entry in the history, kept them — whatever their
   * age —, rather than read its query again. Absent from any other run.
   */
  ofTheRunRetried?: true;
}

/**
 * What a run that took up another where it stopped read of one object before
 * its first write: the records the parts before it created that were modified
 * since, by anyone. The org restamps a record when another is written under
 * it: a removal tells by this whether a person had changed it before the run
 * wrote under it, or the run alone did. Ids and dates, no value of a record.
 */
export interface ForgeFoundAtResume {
  objectApiName: string;
  /** Every change the org dates from then on is among `changed`. */
  from: string;
  changed: Array<{
    id: string;
    /** When it was last modified, as the org dated it. */
    at: string;
    /** The id of the user who did. */
    by: string;
  }>;
}

/**
 * How the writes of a run that took up another where it stopped found and
 * left one record of the parts before it, that they went to or under: the
 * org dates such a record anew, and a removal tells by this whether the run
 * alone did, or someone too. Ids and dates, no value of a record.
 */
export interface ForgeStampedAtResume {
  id: string;
  /** When the org said it was last modified, as the first of those writes found it. */
  from: string;
  /** The id of the user who had modified it then. */
  by: string;
  /** When the last of them left it modified. Absent when someone changed it between two of them. */
  to?: string;
  /**
   * Set when the last of them was never answered: `true` when the run stopped
   * before, or when it lost that answer, on its machine's clock.
   */
  unanswered?: true | string;
}

/**
 * What a run is asked beside its config: the method it replaces each kind of
 * personal value by, the files it copies, and whether it mutes the target's
 * automation. Review sends them with the run, and none is in its config: a
 * page that did not start the run runs it again, or takes it up, by these.
 */
export interface ForgeRunChoices {
  anonymizationRules?: Partial<Record<ForgeAnonymizationCategory, AnonymizationMethod>>;
  files?: ForgeFileCopyOption;
  muteAutomation?: boolean;
}

/**
 * Result returned after a Forge operation completes.
 *
 * Includes the final graph state, timing information, and the
 * count of remapped Salesforce IDs.
 */
export interface ForgeExecutionResult {
  /**
   * Of a run taken up where it stopped, what looking in the target for the
   * calls it had under way found, for the page to word. Set on the answer a
   * page is sent alone, and kept with nothing of the run.
   */
  notices?: RunNotice[];
  /** Unique identifier for this Forge execution */
  forgeId: string;
  /**
   * What the run muted of the target's automation, when it was asked to
   * (`muteAutomation`): the permission sets assigned to the user it wrote as
   * for its duration, what they silenced, what still ran, and whether they
   * were taken back. Absent when it was not asked.
   */
  mutedAutomation?: MutedAutomation;
  /**
   * The Bulk API jobs the run closed and lost that the org was still writing,
   * or whose id it never told, when the run gave back the mute of the
   * target's automation after waiting for them: what they wrote from then
   * went in with the flows, triggers and rules the mute kept quiet. Absent
   * when the run muted nothing, or every such job had ended.
   */
  bulkJobsPastMute?: ForgeBulkJobPastMute[];
  /**
   * Of a run of a sample of the whole org (`ForgeConfig.sample`), how it was
   * drawn and what it wrote of each object of the plan: its `success` says
   * every record of the plan was written or linked to. Absent from every
   * other run.
   */
  sample?: WholeOrgSampleResult;
  /**
   * Of a clone from the records a query chose, or from records named
   * (`ForgeConfig.queryScope: 'records'`), what it did of its roots: see
   * {@link ForgeRunRoots}. Absent from every other run, a clone of one
   * record among them.
   */
  roots?: ForgeRunRoots;
  /**
   * Of the same clone, the requests reading what its roots reach sent the
   * source, each page and describe counted: what its bound on them
   * (`ForgeRunGateStop.api.reading`) weighs. Absent from every other run.
   */
  reads?: { source: number };
  /**
   * Of a clone of the whole org as its entry in the history keeps it, how
   * many objects it left out for each reason: the entry's graph keeps its
   * nodes without their relations and without `leftOut`, which name
   * thousands of objects, in a history the extension's global state rewrites
   * whole at every change. Absent from every other run, and from the result
   * a run answers its page with, whose graph is whole.
   */
  leftOutCounts?: ForgeLeftOutCount[];
  /**
   * The checkpoint of what the run writes, when it was asked to take one
   * before its first write (`checkpointFirst`): taken, or deleted as the run
   * wrote nothing; of a simulation, what it would hold and cost, and the
   * refusal a real run would meet. Absent when it was not asked.
   */
  checkpoint?: RunCheckpointInfo | RunCheckpointEstimate;
  /**
   * Of a simulation, what the last clone between the two orgs created of
   * these records that is still in the target, which a run would insert
   * again. Absent when none is.
   */
  earlierCopies?: EarlierCopies;
  /**
   * The user the run wrote as, by Salesforce id: what a removal's sweep
   * holds the records the target's automation made to. Absent from a run
   * recorded before it was kept, whose removal reads it again.
   */
  runUserId?: string;
  /**
   * Per object, the record type the target gave — of a simulation, is to
   * give — the records the run created without one. Absent when there is
   * nothing to say: no such record, or an object whose target has no type
   * but Master.
   */
  recordTypesGiven?: RecordTypeGiven[];
  /** Overall outcome of the operation */
  status: 'success' | 'partial' | 'failure';
  /** Final state of the dependency graph */
  graph: ForgeGraph;
  /** Total wall-clock duration in milliseconds */
  duration: number;
  /** ISO 8601 timestamp of when the operation completed */
  timestamp: string;
  /** Number of Salesforce IDs remapped from source to target */
  idRemapCount: number;
  /**
   * Source record Id -> target record Id for everything the run created.
   *
   * The executor has always built and returned this (`IdRemapper.toJSON()`),
   * and the orchestrator kept only its length — so a finished clone could
   * report "312 records" without being able to tell you where any single one
   * of them landed. Answering "where did this Account go in the new sandbox?"
   * needs the map, not the count.
   *
   * Optional because runs recorded before this field existed do not carry it.
   */
  idRemapTable?: Record<string, string>;
  /**
   * Source ids whose `idRemapTable` entry is a record the target already held,
   * linked to rather than created. Optional for runs recorded before it.
   */
  idRemapExisting?: string[];
  /**
   * The linked records the platform wrote with one this run created. Of
   * `idRemapExisting`, those it deletes with it: the run never wrote them, so
   * a removal neither keeps them nor deletes them on their own. The contact of
   * a person account ("You can modify a person contact but you can't create or delete
   * a person contact … Instead, delete or modify the account": SOAP API
   * Developer Guide, "Person Account Record Types"); a contact's direct
   * relation to its account ("To remove a direct relationship between a
   * contact and an account, change the contact's primary account or delete
   * the contact": Salesforce Help, "Considerations for Relating a Contact to
   * Multiple Accounts"), and the relation of a task or an event to its who,
   * which goes with that one. The tasks of its emails too, one a contact:
   * Salesforce says it deletes the one an email names with it, and nothing of
   * the others, so `idRemapCreated` names them as well, for a removal to
   * delete each. Absent when there were none, and from runs recorded before
   * it was kept.
   */
  idRemapWithTheirRecord?: string[];
  /**
   * Of a run whose ids are in its journal (`remapInJournal`), the records of
   * `linkedExistingCount` the platform wrote with one the run created and
   * deletes with it: what `idRemapWithTheirRecord` lists of a run that keeps
   * its ids, counted. Absent when there were none.
   */
  withTheirRecordCount?: number;
  /**
   * The records of `linkedExistingCount` linked to a record the run created
   * itself — the target refused the row as a copy of a record the run had
   * just written — which its removal takes with the rest of the run's. Of a
   * run whose ids are in its journal (`remapInJournal`), what
   * `forgeRunLinkedKept` leaves out of a run that keeps its ids, counted.
   * Absent when there were none.
   */
  linkedToCreatedCount?: number;
  /**
   * The records of `linkedExistingCount` the platform wrote itself with one
   * the run created, or would on a dry run — the direct relation of a
   * contact to its account, the contact of a person account, the owner's
   * member and split of an opportunity, the task of an email, the relation
   * of a task's or an event's who (`ExecutionSummary.writtenByThePlatform`):
   * none was in the target before the run, which the results say apart.
   * Absent when there were none, and from runs recorded before it was kept.
   */
  writtenByThePlatformCount?: number;
  /** The same, per object. */
  writtenByThePlatform?: Array<{ objectApiName: string; rows: number }>;
  /**
   * Records this run created. The graph's per-node counts are never filled
   * in by a run, so without this the results read zero whatever was written.
   * Optional for runs recorded before it.
   */
  createdCount?: number;
  /**
   * Records an upsert matched by their external id and wrote over — the
   * target held them before the run. Absent when the run upserted none; the
   * wizard only ever inserts.
   */
  updatedCount?: number;
  /**
   * Records the target already held and named when it refused them: linked
   * to, never written, and counted in neither the created nor the failed
   * rows. Optional for runs recorded before it.
   */
  linkedExistingCount?: number;
  /**
   * Set when a cancel stopped the run before it was through. The result says
   * what it had done by then; its status is never `success`.
   */
  cancelled?: boolean;
  /**
   * Per object, the rows the target refused because it already held them.
   * Optional for runs recorded before it; empty when the target held none.
   */
  existingRecords?: ForgeExistingRecords[];
  /**
   * `idRemapTable` counted per object. The table alone cannot say which
   * object a row belongs to — a custom object's key prefix is the org's own —
   * so a run's lineage could not be drawn from it. Reference data matched by
   * name and the standard price book are mapped but never written, and are
   * left out. Optional for runs recorded before it.
   */
  idRemapByObject?: ForgeRemapObjectCounts[];
  /**
   * Per object, the rows this run created, objects in the order the run first
   * wrote one of them.
   *
   * `idRemapTable` minus `idRemapExisting` is not what a run created: the
   * table also maps rows the run only found — the standard price book,
   * reference data matched by name — and removing the run's records by it
   * would delete those. Optional for runs recorded before it; such a run
   * cannot have its records removed from the history.
   */
  idRemapCreated?: ForgeCreatedRecords[];
  /**
   * The records a Bulk API job of the run wrote that no row was matched to,
   * by target id, per object: rows whose every value is the same, whose
   * records no one can tell apart. The run's all the same, though no source
   * id maps to them, and taken by a removal with the rest of their object.
   * Absent when there were none, and from runs recorded before it was kept.
   */
  unattributed?: Array<{ objectApiName: string; ids: string[] }>;
  /**
   * Of a run whose ids are in its journal (`remapInJournal`), those records
   * counted: what `unattributed` lists of a run that keeps its ids.
   */
  unattributedCount?: ForgeRemovalLeftCount[];
  /**
   * Per object, the rows the run read from the source to clone, objects in
   * the order it read them: what the run set out to write.
   *
   * The graph's counts are discovery's, a count of each whole table. That is
   * what a run that reads whole tables reads; a record-scoped clone of a few
   * hundred records was measured against the tables they were cut from, tens
   * of thousands of rows. An object the run did not read — left out, skipped
   * before its read, or whose read failed — is not listed. Optional for runs
   * recorded before it.
   */
  readByObject?: ForgeReadRecords[];
  /**
   * Objects whose read from the source failed, in the order they failed:
   * nothing of them was cloned, and `readByObject` leaves them out, so what
   * it adds up to is not all the run set out to clone. A record-scoped run
   * never learned how many rows its scope held of them; each is a failure of
   * the run all the same. Optional for runs recorded before it.
   */
  failedReads?: string[];
  /**
   * The org the run wrote to, by its id in this machine's org registry.
   *
   * Kept beside `config`, which stays free of orgs so a re-run never replays
   * against yesterday's pair: removing what a run created has to go to the
   * org it wrote to, and to no other. On the answer of a run and on its
   * history entry; optional for runs recorded before it.
   */
  targetOrgId?: string;
  /**
   * The org the run read from, by its id in this machine's org registry, kept
   * beside `config` as `targetOrgId` is: a verification reads there what each
   * record pointed at, to check its lookups in the target. On the answer of
   * a run and on its history entry; absent from runs recorded before it was
   * kept.
   */
  sourceOrgId?: string;
  /**
   * The Organization Ids those two orgs answered with as the run began: a
   * sandbox refreshed since stays registered under the same id, and holds
   * nothing the run wrote, or nothing it read. Absent when an org did not say,
   * and from runs recorded before they were kept.
   */
  targetOrganizationId?: string;
  sourceOrganizationId?: string;
  /**
   * What the run was asked beside its config ({@link ForgeRunChoices}), empty
   * of a run asked nothing: its failures are run again from the history as it
   * ran. Absent from runs recorded before it was kept.
   */
  choices?: ForgeRunChoices;
  /**
   * The last verification of the records this run created, once one ran.
   * Absent until then, and from a simulation, which wrote nothing.
   */
  verification?: ForgeRunVerification;
  /**
   * The last verification of the values of the records this run created, for
   * a run that anonymized: each copy read in the target and set against its
   * source record, read again by Id (`MaskingVerification`, from `clone`).
   * Absent until one ran.
   */
  maskingVerification?: MaskingVerification;
  /**
   * Set once a removal of the records this run created deleted some, or found
   * some gone, cancelled or not: see {@link ForgeUndoMark}.
   */
  undo?: ForgeUndoMark;
  /**
   * The run this one retried, by its `forgeId`: the rows that run had written
   * were linked to and never written again, and this run's `idRemapTable`
   * holds them among the records the target already held. Absent from a run
   * started from Review.
   */
  retryOf?: string;
  /**
   * Set on a run that took up the one it names in `retryOf` where it
   * stopped, from its journal: each object read after where that run left
   * it, the lookups and statuses it owed given with this run's own.
   */
  resumed?: true;
  /**
   * Of a run that took up another where it stopped (`resumed`), or retried
   * it, the records the parts before it created that it wrote to, by target
   * id: a lookup one owed, filled in; a status given back, or whose call was never answered. A
   * removal of those parts reads what it wrote then as the run's doing, not as
   * a change since: removed part by part, the cut part's removal kept its
   * opportunity as changed since the run for the synced quote the resume had
   * given it. Absent when it wrote to none, from a run whose ids are in its
   * journal, and from runs recorded before.
   */
  wroteToEarlierParts?: string[];
  /**
   * Of such a run, what it found changed as it began among the records the
   * parts before it created, per object it could read: see
   * {@link ForgeFoundAtResume}. Kept by 1.93.0 alone: see
   * {@link stampedAtResume}.
   */
  foundAtResume?: ForgeFoundAtResume[];
  /**
   * Of such a run, how its writes found and left the records of the parts
   * before it they went to or under: see {@link ForgeStampedAtResume}. Empty
   * when it wrote to none, or when it kept more than the history takes: what
   * the org dated anew then reads as changed. Absent from a run whose ids are
   * in its journal, and from runs recorded before.
   */
  stampedAtResume?: ForgeStampedAtResume[];
  /**
   * The journal the extension keeps of the run while it can be taken up
   * where it stopped — a run stopped by a cancel, a failure or a closed
   * window — or while it holds the ids of a run past the bound
   * (`remapInJournal`). Absent from a run that ended otherwise, and from runs
   * recorded before.
   */
  journalId?: string;
  /** Which part of its journal the run is: the run, then each time it was taken up. */
  journalPart?: number;
  /**
   * Set on a run that mapped more records than the history keeps the ids of
   * (50 000): the ids of what it created and linked to are in its journal
   * (`journalId`, part `journalPart`), and `idRemapTable`, `idRemapExisting`
   * and `idRemapCreated` are left empty, but for the ids its disk refused —
   * the counts beside them stand, per object in `idRemapByObject`. Every reader of the ids reads them from the
   * journal: kept in the history, a run of a million records put them all in
   * the extension's global state, rewritten whole at every change.
   */
  remapInJournal?: true;
  /**
   * Of a run whose ids are in its journal (`remapInJournal`), the records its
   * removals left, per object: the ids are kept beside the journal. Absent
   * until a removal left some.
   */
  removalLeftByObject?: ForgeRemovalLeftCount[];
  /**
   * Set, when the history is listed, on a run whose ids are in its journal
   * when that journal is gone: its records can no longer be removed,
   * verified, retried against or exported from here. Never stored.
   */
  journalGone?: true;
  /**
   * Set, when the history is listed, on the run that can be taken up where
   * it stopped (`forge:resume-run`): the last part of its journal, its
   * records still in the target. Never stored.
   */
  resumable?: true;
  /**
   * Set on a run a closed window stopped — the extension host gone, the
   * machine asleep for good — found from its journal the next time the runs
   * were listed: what it created is what its journal says.
   */
  interrupted?: true;
  /** Per-object error reports — populated when at least one record or
   *  object failed. Empty when the run was fully successful. */
  errors?: ForgeExecutionError[];
  /**
   * Objects whose source read stopped on a bound (50 000 records or 500
   * pages) instead of at the end of the cursor: the rows past the bound were
   * never read and never cloned, and the run is otherwise a success.
   *
   * Optional because runs recorded before this field existed do not carry it.
   */
  truncatedObjects?: string[];
  /**
   * Objects whose read stopped at Records per object (`maxRecordsPerObject`,
   * `perObject`) with rows left in the source: those rows were never read nor
   * cloned. Absent when no read reached the cap, and from runs recorded
   * before it was kept.
   */
  cappedObjects?: { perObject: number; objects: string[] };
  /**
   * The fields the user left out (`fieldExclusions`) that name no field of
   * the source: those fields are not left out of anything. Absent when every
   * exclusion names a field, and from runs recorded before it was kept.
   */
  fieldExclusionsUnmatched?: ForgeFieldExclusionUnmatched[];
  /**
   * The parents of rows outside the run that the run would have copied for
   * them (`expandOrphanParents`) and did not, past the most it copies
   * (`maxOrphanParentExpansions`, `cap`): how many, of which objects. The rows
   * that cannot be written without them are refused. Absent when the run
   * stopped short of the cap, and from runs recorded before it was kept.
   */
  orphanParentsCapped?: ForgeOrphanParentsCapped;
  /**
   * The parents the run did copy from outside it for its rows
   * (`expandOrphanParents`), by object: counted in `createdCount`, or, of a
   * simulation, in `wouldInsertCount`. Absent when it copied none, and from
   * runs recorded before it was kept.
   */
  orphanParentsCopied?: ForgeOrphanParentsCopied[];
  /**
   * The parents the run brought along, copied or read by id, that ended alone
   * in the target, the rows they were brought for refused after them: by
   * object. Absent when none did, and from runs recorded before it was kept.
   */
  parentsLeftAlone?: ForgeParentsLeftAlone[];
  /**
   * What the run did with the files of the records it cloned. Absent from a
   * run that was not asked to copy them. The files it created are counted
   * among its objects too, and removing its records removes them.
   */
  files?: ForgeFilesReport;
  /**
   * Per object, the fields left out because they hold a file's content. Absent
   * when the run left none out, and from runs recorded before it was kept.
   */
  fileContentFieldsLeftOut?: ForgeFieldsLeftOut[];
  /**
   * Per object, the classic encrypted fields the user the source is read as
   * reads masked, lacking View Encrypted Data: left out of every record the
   * run wrote rather than copied as their masks. Absent when none was, and
   * from runs recorded before it was kept.
   */
  encryptedFieldsLeftOut?: ForgeFieldsLeftOut[];
  /**
   * Per object and field, the fields the source lets the run write and the
   * target does not, that rows it sent carried a value of, and why the target
   * took none. Absent when there were none, and from runs recorded before it
   * was kept.
   */
  fieldsNotWritten?: ForgeFieldNotWritten[];
  /**
   * Per object and field, the picklist values the run did not write as it read
   * them, the target being bound to refuse them — replaced or left out — and
   * why. Absent when there were none, and from runs recorded before it was kept.
   */
  picklistValuesChanged?: ForgePicklistValuesChanged[];
  /**
   * Per object, the rows written in another currency than they were read in —
   * the target does not hold theirs active, or the user mapped it — and
   * whether their amounts were converted, at the source's rates. Absent when
   * there were none, and from runs recorded before amounts were converted.
   */
  currenciesReplaced?: CurrencyReplaced[];
  /**
   * The order products created — of a simulation, that would be — without the
   * list price read, which take the amount of the price they point to: the
   * target refuses any other. Absent when there were none.
   */
  listPricesLeftOut?: number;
  /**
   * The prices created — of a simulation, that would be — that use the standard
   * price and went in at the amount the target holds it at, not the one read:
   * Salesforce refuses any other. Absent when there were none.
   */
  pricesAtStandard?: number;
  /**
   * Per object, the rows written again without the fields the target refused
   * them on: a validation rule's, a restricted picklist's refusing their
   * value, or a lookup filter's refusing the record a lookup names. Absent
   * when there were none, and from runs recorded before a refused row was
   * written again.
   */
  writtenWithoutFields?: ForgeWrittenWithoutFields[];
  /**
   * Per object and operation, the rows the target refused because it could
   * not lock a record their write needed, sent again on their own, and what
   * became of them; those still refused are among `errors`. Absent when none
   * met the lock, and from runs recorded before it was kept.
   */
  sentAgainForALock?: ForgeSentAgainForALock[];
  /**
   * The relations of contacts with their own accounts the run linked to the
   * ones the platform makes, and what it gave them. Absent when it linked
   * none, and from runs recorded before it was kept.
   */
  directRelations?: ForgeDirectRelations;
  /**
   * Per article version object, the Knowledge articles the run published, or,
   * of a dry run, would publish, and those it left drafts as the source holds
   * them. Absent when it wrote none, and from runs recorded before it was kept.
   */
  articles?: ForgeArticles[];
  /**
   * Whether the run neutralized the email addresses and phone numbers it
   * wrote, and how many fields and values. Absent from runs recorded before it
   * was kept, which wrote them as the source held them unless they anonymized.
   */
  contactPoints?: ForgeContactPointsReport;
  /**
   * Per object, the fields the run anonymized in the rows it wrote, under
   * their source names: as a node of its graph selected them, or as its
   * detector named them on an object no node knows the fields of — a parent
   * read from outside the graph, an orphan parent. Set by a run that
   * anonymized; absent from runs recorded before it was kept, whose graph
   * alone names what they anonymized, and not the detector's choices.
   */
  anonymizedAsWritten?: ForgeFieldsAnonymized[];
  /**
   * Of a run that took another up, retried or resumed, what that one wrote as
   * the source holds it of the personal fields this one anonymizes. Absent
   * when it left none.
   */
  copiedAsReadBefore?: ForgeCopiedAsRead;
  /**
   * Per object, the short texts the mode `everything` read for the personal
   * data they hold in the rows it wrote, under their source names: what
   * Verify the values compares as the run wrote them, an object it anonymized
   * no field of among them. Absent when it read none, and from runs recorded
   * before it was kept, whose short texts are not compared.
   */
  shortTexts?: ForgeFieldsAnonymized[];
  /**
   * In the mode `everything`, the keys it wrote as read that hold personal
   * data. Absent when none did, and from runs recorded before it was kept.
   */
  heldInKeys?: HeldInKeys;
  /**
   * The texts the run cut to the length their field takes, their end left out,
   * with how many records of each. Absent when it cut none.
   */
  textsCut?: TextsCut;
  /**
   * The names of its other records the mode `everything` read its texts for.
   * Absent when it held none, and from runs recorded before it was kept,
   * whose texts were read for the names of their own record alone.
   */
  namesInTexts?: NamesInTexts;
  /**
   * Whose the records it wrote went in as, kept or given to the user it wrote
   * as, with why (`ForgeConfig.owners`). Absent from a run that wrote no
   * record with an owner, and from runs recorded before it was kept.
   */
  owners?: ForgeOwnersReport;
  /** The gaps a simulation found, row by row; set by a run with `dryRun`. */
  gaps?: ForgeGap[];
  /**
   * Set on a simulation (`ForgeConfig.dryRun`): it read, cleaned and checked
   * every row through the write stage and wrote nothing. Its `createdCount` is
   * 0, and `wouldInsertCount` says what a real run would have created.
   */
  dryRun?: true;
  /** The records a simulation would have created; absent from a real run. */
  wouldInsertCount?: number;
  /**
   * The decisions of the run's config it applied, each with the rows it
   * changed: a picklist value written as another or left out, a record type
   * mapped, a default given, a text cut to the target's length. Absent when
   * none changed a row.
   */
  decisionsApplied?: ForgeDecisionApplied[];
  /**
   * Per object, the rows of a call whose answer never came back, by source id:
   * the target may hold any of them under an id the run never learned. Counted
   * as failed, left out of what the run created, and out of reach of the
   * removal of its records. Absent when every call was answered.
   */
  mayHaveBeenWritten?: Array<{ objectApiName: string; sourceIds: string[] }>;
  /**
   * Per object, the rows the run was to write and did not, by source id: a
   * retry reads its records anew, and says by them which the source no longer
   * holds. Absent when each was written, when the ids of the run are in its
   * journal (`remapInJournal`), which holds these too, and from runs recorded
   * before they were kept.
   */
  rowsLeft?: ForgeRowsLeft[];
  /**
   * The lookups a lookup filter of the target refused, which the run left
   * empty, per object and field, by record: a verification counts them as
   * left empty by the filter, never as broken. Absent when there were none,
   * from a simulation, and from runs recorded before they were kept.
   */
  lookupsLeftEmptyByFilter?: ForgeLookupsLeftEmpty[];
  /**
   * When the target dated the run's writes. Absent from a run that created
   * nothing, one whose dates could not all be read back, and runs recorded
   * before it was kept: removing their records dates them from the records
   * and from `timestamp` instead.
   */
  writtenBetween?: ForgeWrittenBetween;
  /**
   * Of a run whose dates could not be read back, the records someone changed
   * while a call of it waited to go again, which `writtenBetween` names of
   * any other run. Absent when no call told one.
   */
  changedAsItWrote?: string[];
  /**
   * The calls to Salesforce the run made, as it counted them: the record
   * types it read from both orgs before it started, its reads and each
   * further page of them, the describes and the record types' picklist values
   * it needed, its writes, the second pass and the files it copied — up to
   * where it ended or stopped.
   *
   * The graph's `estimatedApiCalls` are discovery's guess at the writes of
   * each whole table, 0 on a starter template's graph, and the results added
   * them up as the calls the run consumed. Absent from runs recorded before
   * the calls were counted, whose results can give that estimate alone.
   */
  apiCalls?: number;
  /**
   * What removals of the run's records left on records they did not delete —
   * an order set to Draft for a delete that did not happen, then given its
   * status back; an opportunity whose amount changed as its line items went —
   * by record id: the `LastModifiedDate` the org left on each. A later removal
   * reads a record modified no later than that as unchanged since the run.
   * Absent until a removal left one.
   */
  removalStamps?: Record<string, string>;
  /**
   * When the removals of the run's records that wrote to the org ran, and as
   * which user: what the org created in answer to one of them — a tracked
   * change in an opportunity's feed, as its amount changed with its line
   * items — a later removal takes for that removal's doing, not for a record
   * added since the run. Absent until a removal wrote.
   */
  removalSpans?: ForgeRemovalSpan[];
  /**
   * The records the run created that its removals have not deleted or found
   * gone, by target id: what the next removal sets out to take. A removal
   * that kept a few for a change since, or had them refused, left those, and
   * one cancelled left what it had not reached. Absent until a removal took
   * a record: the next one takes what the run created.
   */
  removalLeft?: string[];
  /**
   * What the sweeps asked with its removals took back of what the target's
   * automation created during the run. Absent until a sweep ran.
   */
  sweep?: ForgeSweepMark;
  /**
   * The configuration that produced this run, minus the org ids.
   *
   * History used to store graph + timings + remap table and nothing you could
   * re-run from: a past clone could be inspected and never repeated. Same
   * shape as {@link ForgeTemplate.config} — the org pair is deliberately
   * dropped, a re-run must re-pick source and target explicitly rather than
   * silently replay against whatever the last run touched.
   *
   * Optional because runs recorded before this field existed do not carry it;
   * a history entry without it simply cannot offer a re-run.
   */
  config?: Omit<ForgeConfig, 'sourceOrgId' | 'targetOrgId'>;
}

/** The personal fields of an object, as a template keeps the choice made of them. */
export interface ForgeTemplateFields {
  objectApiName: string;
  /** Those the run anonymized. */
  fieldNames: string[];
  /**
   * Those it copied as they were. The source org's classification is read
   * after the graph is discovered: without them, a field it classifies that
   * the person had taken out was anonymized by the next run. Absent from a
   * template with none, and from one saved before 1.96.0; of a run in the mode
   * `everything`, empty with none: any other field found since is anonymized.
   */
  asRead?: string[];
}

/**
 * The anonymization a run was reviewed with, as a template keeps it: the
 * method chosen for each PII category and the preset picked in Review, when
 * one was.
 */
export interface ForgeTemplateAnonymization {
  /** Id of the preset picked in Review (`FORGE_ANONYMIZATION_PRESETS`), when one was. */
  presetId?: string;
  /** Method per PII category. A category left out keeps the method the panel holds. */
  rules: Partial<Record<ForgeAnonymizationCategory, AnonymizationMethod>>;
  /**
   * The personal fields anonymized on each object, as Review left them: every
   * object that holds one, with the fields chosen on it, none included. Put
   * back on the graph a discovery of the template answers with, after its
   * preset, and only among the personal fields that discovery finds.
   */
  fields?: ForgeTemplateFields[];
}

/**
 * Reusable template that stores a Forge configuration along with
 * metadata such as object/record counts and usage timestamps.
 */
export interface ForgeTemplate {
  /** Unique template identifier */
  id: string;
  /** Human-readable template name */
  name: string;
  /** Description of what this template does */
  description: string;
  /** Forge configuration without org-specific fields */
  config: Omit<ForgeConfig, 'sourceOrgId' | 'targetOrgId'>;
  /**
   * The org the run wrote to, by its id in this machine's org registry.
   *
   * Kept apart from `config`, which stays free of orgs so a history entry
   * never replays against yesterday's pair. A template is a recipe someone
   * picks on purpose, and its target is part of the recipe. The id means
   * nothing on another machine: applying the template there leaves the target
   * to be picked.
   */
  targetOrgId?: string;
  /** The anonymization the run was reviewed with. Absent on templates saved before it was kept. */
  anonymization?: ForgeTemplateAnonymization;
  /**
   * The choice to copy the files of the cloned records, and the largest file
   * copied; absent when the run copied none. Never the acceptance that files
   * go as they are: each run asks for it again.
   */
  files?: { maxFileSizeMB: number };
  /** Number of objects covered by this template */
  objectCount: number;
  /** Total number of records the template was last used with */
  recordCount: number;
  /** ISO 8601 timestamp of template creation */
  createdAt: string;
  /** ISO 8601 timestamp of last usage */
  lastUsedAt: string;
}

/** PII category for anonymization UI grouping. */
export type ForgeAnonymizationCategory =
  | 'email'
  | 'phone'
  | 'name'
  | 'address'
  | 'ssn_id'
  | 'financial'
  | 'other';

/** Batch strategy for an object during execution. */
export type ForgeBatchStrategy = 'rest' | 'bulk' | 'auto';

/**
 * Cycle resolution strategy. `unbreakable`: a lookup the record may not leave
 * empty points at a record no order writes first, so the run cannot get
 * through the cycle and those records are refused.
 */
export type ForgeCycleStrategy =
  | 'two_pass'
  | 'upsert_external_id'
  | 'nullable_lookup'
  | 'unbreakable';

/** A group of objects that can be processed in parallel. */
export interface ForgeWave {
  /** Wave execution order (0-based). */
  order: number;
  /** Objects in this wave (no inter-dependencies). */
  objectApiNames: string[];
  /** Total records across all objects in this wave. */
  totalRecords: number;
  /** Estimated duration for this wave. */
  estimatedDurationSeconds: number;
  /** Estimated API calls for this wave. */
  estimatedApiCalls: number;
}

/** Execution plan with waves and cycle resolutions. */
export interface ForgePlan {
  /** Ordered execution waves. */
  waves: ForgeWave[];
  /** Total records across all waves. */
  totalRecords: number;
  /** Total estimated API calls. */
  totalApiCalls: number;
  /** Total estimated duration in seconds. */
  estimatedDurationSeconds: number;
  /** Detected cycles and their resolution strategies. */
  cycleResolutions: ForgeCycleResolution[];
}

/**
 * When a record-triggered flow of the target runs in the save of a record, as
 * `FlowDefinitionView.TriggerType` says it: `RecordBeforeSave`,
 * `RecordAfterSave`, `RecordBeforeDelete`.
 */
export type ForgeFlowTiming = 'beforeSave' | 'afterSave' | 'beforeDelete';

/**
 * The writes of a record that start a flow of the target, as
 * `FlowDefinitionView.RecordTriggerType` says them.
 */
export type ForgeFlowStart = 'create' | 'update' | 'createAndUpdate' | 'delete';

/** An event an Apex trigger of the target runs on, as its `Usage…` flags say. */
export type ForgeTriggerEvent =
  | 'beforeInsert'
  | 'afterInsert'
  | 'beforeUpdate'
  | 'afterUpdate'
  | 'beforeDelete'
  | 'afterDelete'
  | 'afterUndelete';

/**
 * A custom permission a flow's start condition names — or the Decision it
 * starts with, or a workflow rule's criteria.
 */
export interface ForgeFlowPermission {
  /** API name of the custom permission, as `$Permission.<name>` names it. */
  name: string;
  /**
   * Whether the condition keeps the flow from starting for a user who holds
   * the permission: `NOT({!$Permission.X})`, or the permission compared with
   * false. A permission named any other way may as well be what starts the
   * flow, and assigning it would not keep the flow quiet.
   */
  bypass: boolean;
  /**
   * `decision` when one of the flow's Decisions tests it rather than its start
   * condition: a bypass only when the Decision every path of the flow starts
   * with ends the flow on it, before it does anything. Absent for the start
   * condition.
   */
  where?: 'decision';
  /**
   * Whether the user the read ran as — the user the run writes as — holds the
   * permission, from the custom permissions that user is given
   * (`UserSetupEntityAccess`). Absent when it could not be read.
   */
  held?: boolean;
}

/**
 * Something other than a custom permission that a flow tests of the user who
 * writes or of the org's settings: a hierarchy custom setting (`$Setup`), a
 * field of the user (`$User`), the user's profile (`$Profile`), or a custom
 * metadata record (`$CustomMetadata`). Orgs keep their flows quiet for loads
 * with these as often as with a permission.
 */
export interface ForgeFlowSwitch {
  /**
   * The global as the flow writes it, without braces:
   * `$Setup.Bypass__c.Flows__c`, `$User.Bypass_Flows__c`, `$Profile.Name`,
   * `$CustomMetadata.Switch__mdt.Default.Off__c`.
   */
  reference: string;
  /**
   * The value that keeps the flow quiet when the global holds it, as the flow
   * writes it; absent for a checkbox that keeps it quiet when true.
   */
  value?: string;
  /**
   * Where the flow tests it: its start condition — a workflow rule's
   * criteria — or one of its Decisions.
   */
  where: 'start' | 'decision';
  /**
   * Whether that value keeps the flow from doing anything; false when the flow
   * only tests the global in one of its Decisions, which may or may not be a
   * way out of it.
   */
  bypass: boolean;
}

/**
 * A path of a record-triggered flow that runs once the save is committed: its
 * asynchronous path, or a scheduled path. What it does is out of the reach of
 * a rollback, and an email or a text message it sends is sent all the same.
 * Also what a workflow rule's time-dependent actions are.
 */
export interface ForgeFlowPath {
  /** `async`: as soon as the save is committed; `scheduled`: at a time set from it. */
  kind: 'async' | 'scheduled';
  /** Its label, when the flow's metadata was read. */
  label?: string;
  /** For a scheduled path, how far from its time source it runs; negative, before it. */
  offset?: number;
  /** For a scheduled path, the unit of the offset: `Minutes`, `Hours`, `Days` or `Months`. */
  unit?: string;
  /** For a scheduled path timed from a field of the record, that field; absent when timed from the save. */
  field?: string;
}

/** A daily email limit of an org, as its `/limits` name it. */
export type ForgeEmailLimit = 'SingleEmail' | 'DailyWorkflowEmails';

/**
 * An action of the target's automation that reaches someone outside the org:
 * an email alert or a Send Email, a custom notification, an outbound message,
 * or a text message.
 */
export interface ForgeMessageAction {
  /** What it sends. */
  kind: 'email' | 'notification' | 'outbound' | 'sms';
  /** The action's label, or its name. */
  name: string;
  /**
   * For an email, the daily limit it counts against, as the org's `/limits`
   * name it: a Send Email action's are single emails, an email alert's are
   * workflow emails. Past what is left of it, the action fails, and a flow
   * that fails in the save refuses its record.
   */
  limit?: ForgeEmailLimit;
  /**
   * True for a text message told from the name of an Apex action alone: the
   * platform has no action of its own for one, and what the class does is not
   * read.
   */
  guessed?: boolean;
  /**
   * For an outbound message, the name the action calls it by: a workflow
   * rule's, the message's own; a flow's, `Object.Name`. What its endpoint is
   * read by.
   */
  ref?: string;
  /**
   * For an outbound message whose endpoint names a production host, that
   * endpoint as an audit names it: its scheme, host and path, never its query
   * (`auditUrlOf`). Absent when it names none, or was not read.
   */
  production?: { url: string; host: string };
}

/**
 * An active record-triggered flow of the target, on an object a run writes.
 * A Process Builder process and a workflow rule are read into the same shape,
 * as what runs after the save.
 */
export interface ForgeTargetFlow {
  /** Its API name. */
  apiName: string;
  /** Its label, as Setup shows it. */
  label: string;
  /** When it runs in the save. */
  timing: ForgeFlowTiming;
  /** The writes that start it. */
  startsOn: ForgeFlowStart;
  /**
   * Whether its start condition was read — for a process or a workflow rule,
   * its definition: `notRead` past the bound the read keeps to, one request
   * each; `unreadable` when the org refused it, or gave it emptied of all it
   * does, as it gives the one a managed package hides.
   */
  condition: 'read' | 'notRead' | 'unreadable';
  /**
   * The package, by its namespace, that hides its definition: no user of the
   * org reads what it does. Absent for any other, and for one refused for
   * another reason.
   */
  hiddenByPackage?: string;
  /**
   * The fields of the record its start condition requires filled, each a term
   * the condition requires with the others — `NOT(ISBLANK({!$Record.AccountId}))`,
   * a filter "is null: false" its filters require together: a record saved
   * with one of them empty does not start it. Absent when it requires none,
   * or its condition was not read.
   */
  requiresFilled?: string[];
  /** The custom permissions its start condition names; empty when none, or not read. */
  permissions: ForgeFlowPermission[];
  /**
   * What runs of it once the save is committed. A flow's asynchronous path is
   * known before its metadata is read; its scheduled paths only from it.
   */
  paths?: ForgeFlowPath[];
  /**
   * Its actions that send something out of the org, as its metadata names
   * them; those of a flow it calls named after that flow, `Remind > Email`.
   */
  messages?: ForgeMessageAction[];
  /** The custom settings, user fields, profiles and custom metadata it tests. */
  switches?: ForgeFlowSwitch[];
  /**
   * The objects its record-create elements create, and those of the flows it
   * calls, as their metadata names them; absent when it creates none, and when
   * its metadata was not read (`condition`).
   */
  creates?: string[];
  /**
   * The flows it calls, however deep, whose definition could not be read:
   * they may send an email or create a record. Absent when it calls none, or
   * each was read.
   */
  callsUnread?: ForgeCalledFlowUnread[];
}

/** A flow another flow or a process calls, whose definition could not be read. */
export interface ForgeCalledFlowUnread {
  /** Its label, or the name it is called by where the org listed no active flow of it. */
  name: string;
  /** The package, by its namespace, that hides its definition. Absent for any other reason. */
  hiddenByPackage?: string;
}

/** An active Apex trigger of the target, on an object a run writes. */
export interface ForgeTargetTrigger {
  /** Its name, after its namespace when a package installed it. */
  name: string;
  /** The events it runs on. */
  events: ForgeTriggerEvent[];
}

/** An active assignment rule of the target, on the Cases or the Leads a run writes. */
export interface ForgeTargetAssignmentRule {
  /** Its name, as Setup shows it. */
  name: string;
}

/**
 * An active duplicate rule of the target, on an object a run writes. Whether
 * it alerts or blocks is in its metadata alone, which the read does not take.
 */
export interface ForgeTargetDuplicateRule {
  /** Its label, as Setup shows it. */
  name: string;
  /** Its API name. */
  developerName: string;
}

/**
 * What the target runs on one object a run writes. Every list the read made
 * is there, empty when it found nothing; one written before that part was
 * read leaves it out.
 */
export interface ForgeTargetObjectAutomation {
  objectApiName: string;
  flows: ForgeTargetFlow[];
  triggers: ForgeTargetTrigger[];
  /** Its active Process Builder processes, read into the shape of a flow that runs after the save. */
  processes?: ForgeTargetFlow[];
  /**
   * Its workflow rules, read into the shape of a flow that runs after the
   * save. A rule whose definition was read is active; one left unread may not
   * be, and is kept rather than left unsaid.
   */
  workflowRules?: ForgeTargetFlow[];
  /** Its active assignment rule: Case and Lead have one at most. */
  assignmentRules?: ForgeTargetAssignmentRule[];
  /** Its active duplicate rules. */
  duplicateRules?: ForgeTargetDuplicateRule[];
}

/** A part of the target's automation the read could not read, and why. */
export interface ForgeTargetAutomationUnread {
  /**
   * `flows`, `triggers`, `conditions` — the start conditions of flows —,
   * `processes`, `workflowRules`, `definitions` — those of processes and
   * workflow rules —, `assignmentRules`, `duplicateRules`,
   * `userPermissions` — the custom permissions of the user the read ran as —
   * or `permissionSets`: the permission sets that hold a bypass that user
   * does not.
   */
  part:
    | 'flows'
    | 'triggers'
    | 'conditions'
    | 'processes'
    | 'workflowRules'
    | 'definitions'
    | 'assignmentRules'
    | 'duplicateRules'
    | 'userPermissions'
    | 'permissionSets';
  /** The org's answer, or what kept the read from it. */
  reason: string;
  /**
   * Set when the org could not be reached at all, as the network names it
   * (`EAI_AGAIN`): `reason` then says so without the request's URL, and an
   * act refuses to be tried again rather than asks to go on without it.
   */
  unreachable?: string;
}

/**
 * A permission set of the target that includes a custom permission
 * (`SetupEntityAccess` joined to `PermissionSet`): one a user can be
 * assigned, neither a profile's own nor a permission set group's.
 */
export interface ForgePermissionSetGrant {
  /**
   * Its API name, as `sf org assign permset --name` takes it: after its
   * namespace's prefix and two underscores when a package installed it.
   */
  name: string;
  /** Its label, as Setup shows it. */
  label: string;
  /**
   * How much it grants: the custom permissions, Apex classes, pages, tabs
   * and other setup entities it gives access to, and the objects it gives
   * permissions on. The smallest gives the least beside the bypass.
   */
  grants: number;
  /**
   * The custom permissions it grants, as `$Permission.<name>` names them,
   * read from its `SetupEntityAccess` and `CustomPermission`: assigned for
   * one bypass, it lifts with it whatever else of the target tests these.
   * Run on the trap org, the set a mute assigned for a flow's bypass held a
   * validation rule's too, and a contact the rule refused was written,
   * unsaid. Absent when not read.
   */
  customPermissions?: string[];
  /** Why what it grants could not be read: what else it lifts is then not known. */
  customPermissionsUnread?: string;
}

/**
 * An active validation rule of the target whose formula keeps it from
 * refusing a record for the user who holds a custom permission
 * (`NOT($Permission.X)`): what a permission set assigned for a flow's
 * bypass lifts beside it when it grants that permission too.
 */
export interface ForgeValidationRuleBypass {
  objectApiName: string;
  /** Its name, after its package's namespace for a packaged one. */
  name: string;
  /** The custom permissions that keep it quiet, those the user the run writes as is known to hold left out. */
  permissions: string[];
}

/**
 * A custom permission that keeps a flow quiet for the user who holds it, and
 * the permission sets of the target that include it, the smallest first;
 * none when no permission set a user can be assigned holds it.
 */
export interface ForgeBypassGrant {
  /** The custom permission, as `$Permission.<name>` names it. */
  permission: string;
  permissionSets: ForgePermissionSetGrant[];
}

/**
 * What the target org runs on the objects a Forge run writes, read before the
 * run: its active record-triggered flows, Apex triggers, Process Builder
 * processes, workflow rules, assignment rules and duplicate rules, what of
 * them runs after the save is committed or sends messages, and what keeps a
 * flow quiet for the user the run writes as. A read that fails on one part
 * says so in `unread`, and never stops the run.
 */
export interface ForgeTargetAutomation {
  /** The objects the read looked at: those the run writes. */
  objectsRead: string[];
  /** The objects that run something, in the order the run's objects were given. */
  objects: ForgeTargetObjectAutomation[];
  /** What could not be read, and why; empty when everything was. */
  unread: ForgeTargetAutomationUnread[];
  /** Start conditions left unread past the bound. */
  conditionsNotRead: number;
  /**
   * The most start conditions the read reads: many a request where the host
   * sends them in composites, one a request otherwise.
   */
  conditionsBound: number;
  /**
   * Per object, in the order the run's objects were given, the flows whose
   * start condition was left unread past the bound. Absent when none was,
   * and from reads made before it was said.
   */
  conditionsNotReadOn?: Array<{ objectApiName: string; flows: number }>;
  /** Definitions of processes and workflow rules left unread past their bound. */
  definitionsNotRead?: number;
  /** The most definitions of processes and workflow rules the read reads. */
  definitionsBound?: number;
  /**
   * For each bypass the user the run writes as does not hold, the permission
   * sets that include it: what to assign to keep its flows quiet. Absent
   * when no such bypass was named, or the permission sets could not be read.
   */
  bypassGrants?: ForgeBypassGrant[];
  /**
   * Set when the org answered that the user the run writes as holds neither
   * Assign Permission Sets nor Manage Users: a mute, which assigns the sets
   * of `bypassGrants` to that user, would be refused, and is not offered.
   * Read only when a set is there to assign; absent when the user may, and
   * when the org would not say, which the mute asks again as its run starts.
   */
  cannotAssign?: true;
  /**
   * The validation rules of the objects read that a custom permission keeps
   * quiet, and those permissions: read when a permission set holds a bypass
   * the user lacks, as what assigning it may lift beside what it is assigned
   * for. Absent when not read.
   */
  validationRuleBypasses?: ForgeValidationRuleBypass[];
  /** Validation rules whose formula was not read — past the bound, or refused — so what they test is not known. */
  validationRulesNotRead?: number;
  /** Why the validation rules of the objects read could not be listed. */
  validationRulesUnread?: string;
  /**
   * What Change Data Capture publishes as the run writes the objects read,
   * and what of the target subscribes to it. Absent when nothing applies: no
   * object read is selected for it, and nothing subscribes to their change
   * events.
   */
  changeEvents?: ForgeChangeEvents;
  /** The requests of the target's day the read took: one of the Tooling API counts for two. */
  requests: number;
  /**
   * Whether the target delivers the emails its automation sends, read just
   * before the run's question when something that still runs sends one.
   * Absent when it was not read: nothing left to send.
   */
  deliverability?: EmailDeliverability;
  /**
   * Of a sandbox whose host deduces production's: its Named Credentials and
   * active Remote Sites that still name a production host, and the outbound
   * messages the read names whose endpoint does — read with the automation,
   * as `sandforge env audit` reads them, nothing written. Absent from any
   * other org, and from a read made without them.
   */
  endpoints?: ProductionEndpoints;
}

/**
 * Something of the target that subscribes to the change events of an object
 * a run writes: an Apex trigger on `<Object>ChangeEvent`, or a flow such an
 * event starts. Neither runs in the save: each runs once the write is
 * committed, as the Automated Process user, out of the reach of a
 * permission set assigned to the user the run writes as.
 */
export interface ForgeChangeEventSubscriber {
  /** The object whose change events it receives. */
  objectApiName: string;
  kind: 'trigger' | 'flow';
  /** The trigger's name, after its namespace; the flow's label. */
  name: string;
  /** The change event it is on, as the org names it: `AccountChangeEvent`, `Foo__ChangeEvent`. */
  event: string;
}

/**
 * What Change Data Capture publishes as a run writes the target, read before
 * the run with what the target runs (`PlatformEventChannelMember` over the
 * Tooling API): every record created, updated, deleted or undeleted of an
 * object selected for it publishes a change event, whoever writes it, and no
 * permission keeps it in. A rewind takes back none of what its subscribers
 * did with it. Said, never asked about: nothing here refuses a run.
 */
export interface ForgeChangeEvents {
  /**
   * The objects read that are selected for Change Data Capture, on its
   * standard channel or a custom one, in the order the run's objects were
   * given: what subscribes to them outside the org may receive their events.
   * A channel the platform keeps for its own activity features lists some
   * objects on orgs where nobody selected any: those alone are not counted.
   */
  published: string[];
  /** What of the target subscribes to the change events of the objects read, in their order. */
  subscribers: ForgeChangeEventSubscriber[];
  /**
   * Why the objects selected could not be read: whether the run publishes
   * change events is then not known, and the subscribers found are said.
   */
  unread?: string;
  /** Why the flows that change events start could not be read. */
  flowsUnread?: string;
}

/**
 * Whether an org delivers the emails its automation sends, as one line of
 * anonymous Apex that sends nothing reads it
 * (`Messaging.reserveSingleEmailCapacity(1)`):
 *
 * - `all`: it answered — Setup > Deliverability: All email;
 * - `withheld`: it refused with its `NoAccessException`, "The organization is
 *   not permitted to send email" — System email only, or No access, which the
 *   read does not tell apart and need not: under either, no email of a flow,
 *   a process, a workflow rule or Apex goes out;
 * - `unread`: any other answer, in the org's words, or why it was not read.
 *   Never taken for withheld: a run then asks as it would for `all`.
 */
export type EmailDeliverability = { level: 'all' } | { level: 'withheld' } | { unread: string };

/**
 * What of the target's automation may send an email as a run writes, and
 * why it counts: `email`, it has an email action; `notRead`, it fires and
 * its definition was not read, so it may; `assignment`, an assignment rule
 * the run applies, which can mail the owner it assigns.
 */
export interface EmailSender {
  objectApiName: string;
  kind: 'flow' | 'process' | 'workflowRule' | 'assignmentRule';
  /** The flow's, process's or rule's label. */
  name: string;
  why: 'email' | 'notRead' | 'assignment';
  /** Of one `notRead`, the package, by its namespace, that hides its definition. Absent for any other. */
  hiddenByPackage?: string;
}

/**
 * What a run's question and its result say of the emails that would leave
 * the org: what still runs that may send them, and whether the org delivers
 * them.
 */
export interface RunDeliverability {
  reading: EmailDeliverability;
  /**
   * Of a run's question: set when the records it writes keep the addresses
   * they hold (`--keep-contact-points`), so the question says the emails reach
   * them, where it says they are under `.invalid` otherwise.
   */
  keepsAddresses?: true;
  senders: EmailSender[];
  /**
   * Why what may send could not all be listed: a part of the target's
   * automation that sends emails, refused whole. Set, it is what a page says
   * when `senders` is empty and the run asks all the same.
   */
  sendersUnread?: string;
}

/**
 * What may refuse the removal of a run's records on one object it writes,
 * said before the run: a record-triggered flow that runs before a delete, an
 * Apex trigger on a delete — one a managed package installed, which no one in
 * the org can change, apart — or records that lock past Draft.
 */
export interface ForgeRemovalRisk {
  objectApiName: string;
  kind: 'flow' | 'trigger' | 'packageTrigger' | 'lock';
  /** The flow's label or the trigger's name; absent for a lock. */
  name?: string;
}

/** A lookup of a cycle: the object that carries it, and the one it points at. */
export interface ForgeCycleLookup {
  object: string;
  parent: string;
}

/** A detected dependency cycle with resolution strategy. */
export interface ForgeCycleResolution {
  /** Objects involved in the cycle. */
  objects: string[];
  /** Resolution strategy. */
  strategy: ForgeCycleStrategy;
  /** What the run does with the cycle, in English. */
  description: string;
  /** The lookups no order spares that a row may not leave empty: the org refuses their objects. */
  refused?: ForgeCycleLookup[];
  /** Those left empty at insert, which the second pass fills in. */
  filledIn?: ForgeCycleLookup[];
  /** Those left empty for good: only an insert sets them. */
  leftEmpty?: ForgeCycleLookup[];
}

/** Checkpoint for crash recovery during execution. */
export interface ForgeCheckpoint {
  /** Unique execution ID. */
  forgeId: string;
  /** Forge configuration used. */
  config: ForgeConfig;
  /** Graph state at checkpoint time. */
  graph: ForgeGraph;
  /** Execution plan. */
  plan: ForgePlan;
  /** Current wave index (0-based). */
  currentWaveIndex: number;
  /** Current object index within wave. */
  currentObjectIndex: number;
  /** Current batch index within object. */
  currentBatchIndex: number;
  /** Serialized IdRemapper state (oldId -> newId). */
  remapperState: Record<string, string>;
  /** Objects already fully completed. */
  completedObjects: string[];
  /** ISO 8601 timestamp. */
  timestamp: string;
}

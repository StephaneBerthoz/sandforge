/**
 * Frozen Reference Dataset — shared DTOs for the `frozen:*` bridge contract.
 *
 * These types mirror the extension-side engine types
 * (`packages/extension/src/modules/frozendataset`) as plain JSON shapes so the
 * webview never imports extension code. Two deliberate divergences from the
 * engine shapes:
 *
 *  - The selection summary is REDACTED: source-org record IDs stay in the sas
 *    and never cross the bridge (a real↔anonymized correspondence table must
 *    not leak into the UI layer either).
 *  - Control violation details may be truncated/redacted by the handler
 *    (a `clear-empty` residual can embed the offending value).
 *
 * Nothing here is client-specific: coverage axes, budgets, protected
 * environments, identity keys, undeletable objects and picklist rules are all
 * per-project configuration.
 */

import type { MutedAutomation } from '../utils/automation-mute.js';
import type {
  ForgeEmailLimit,
  ForgeFieldRefusal,
  ForgeLookupsOwed,
  ForgeRedatedByAutomation,
  ForgeRefusedField,
  ForgeSweepListing,
  ForgeSweepWouldEnd,
  ForgeSweepResult,
  ForgeUndoMark,
  ForgeUndoObjectResult,
  ForgeUndoStatus,
  RunDeliverability,
} from './forge.types.js';
import type {
  SyncObjectResult,
  SyncValidationRule,
  CallStaysWhy,
  CallUnchecked,
} from './sync.types.js';
import type { LinkedWithoutField } from './clone.types.js';
import type { SeedLimitCost } from './seed.types.js';
import type { RecordTypeGiven, SentAgainForALock, UncountedWrites } from './common.types.js';
import type { RunCheckpointEstimate, RunCheckpointInfo } from './checkpoint.types.js';
import type { ProductionEndpoints } from './env.types.js';

/**
 * The emails a load makes its target send against one daily limit, counted
 * on the records of the dataset — at most, as Production Guard counts a
 * load —, and what the target has left of it today.
 */
export interface FrozenLoadEmailCount {
  limit: ForgeEmailLimit;
  /** Per object: the records, the emails each sends, and what sends them. */
  objects: Array<{ objectApiName: string; rows: number; perRecord: number; sentBy: string[] }>;
  emails: number;
  /** Set where the target counts its email alerts against its single emails too. */
  alertsCounted?: true;
  /** `exceeds` past what the target has left today; `unread` when it did not say. */
  verdict: 'fits' | 'exceeds' | 'unread';
  remaining?: number;
  max?: number;
  unread?: string;
}

/**
 * The emails of what still runs as a load writes, as its gate judged them
 * before the first write: counted against the target's daily limits, and
 * whether the target delivers them. Said by a preview, a dry run, the
 * report, and a load refused for them.
 */
export interface FrozenLoadEmailsInfo {
  /** One per daily limit what still runs sends against as the records go in. */
  counted: FrozenLoadEmailCount[];
  /** Why the emails of the target's automation could not all be counted; absent when they were. */
  uncounted?: string;
  /**
   * `nothingSends`: nothing that still runs sends one; `withheld`: the target
   * delivers none (System email only, No access); `asks`: it delivers them,
   * or would not say, and the load goes on only with the accord.
   */
  verdict: 'nothingSends' | 'withheld' | 'asks';
  /** What still runs that sends, and what was read of the target; absent when nothing sends. */
  deliverability?: RunDeliverability;
  /** Whether the load came with the accord (`acceptEmails`, `--accept-emails`). */
  accepted: boolean;
  /** Why a load would be refused for them, nothing written; absent when it would not be. */
  refused?: { code: string; message: string };
}

/**
 * The API requests a load takes of its target, roughly, against the daily
 * requests it has left, as its gate judged them before anything was taken
 * for it: `near` when the load would leave it under a tenth of them,
 * `exceeds` past them — refused, as it would stop part way through —,
 * `unread` when the target would not say what it has left, which holds
 * nothing back. Said by a preview, a dry run, the report, and a load refused
 * for them.
 */
export interface FrozenLoadApiRequests {
  verdict: 'fits' | 'near' | 'exceeds' | 'unread';
  /** Every part together. */
  estimate: number;
  remaining?: number;
  max?: number;
  /** Why the target did not say what it has left. */
  unread?: string;
  /**
   * The requests beside the load's own (`run`): the checkpoint taken first,
   * the lease of the mute, the read of the target's deliverability. Absent
   * when the load's own are all there is.
   */
  parts?: { run: number; checkpoint?: number; mute?: number; deliverability?: number };
  /** Why a load would be refused for them, nothing written; absent when it would not be. */
  refused?: { code: string; message: string };
}

/** A flow, an Apex trigger, a process or a workflow rule the target runs as a load writes. */
export interface FrozenLoadAutomationEntry {
  objectApiName: string;
  kind: 'flow' | 'trigger' | 'process' | 'workflowRule';
  name: string;
  /** The writes of the load it runs on: as it inserts the records, as it updates them, or both. */
  writes: Array<'insert' | 'update'>;
}

/**
 * What the target runs as a load inserts its records and updates them —
 * what the mute keeps quiet held quiet, what a bypass the user holds keeps
 * quiet left out —, as the load's gate read it before its first write, and
 * whether the load was told to write all the same. Said by a preview, a dry
 * run, the report, and a load refused for it.
 */
export interface FrozenLoadAutomationInfo {
  /** What runs, object by object, in the order the platform runs it. */
  firing: FrozenLoadAutomationEntry[];
  /**
   * What could not be read of it, which may hide what runs: a part of the
   * read (`flows`, `triggers`, `processes`, `workflowRules`), or the whole
   * read (`automation`). Absent when everything was read.
   */
  unread?: Array<{
    part: 'flows' | 'triggers' | 'processes' | 'workflowRules' | 'automation';
    reason: string;
  }>;
  /** Whether the load came with the accord (`acceptAutomation`, `--accept-automation`). */
  accepted: boolean;
  /** Why a load would be refused for it, nothing written; absent when it would not be. */
  refused?: { code: 'AUTOMATION_NOT_ACCEPTED'; message: string };
  /**
   * The target's integrations that still name production, when something
   * runs as the run writes to call them: read with its automation, of a
   * sandbox alone (`productionEndpointsToSay`). Absent otherwise.
   */
  endpoints?: ProductionEndpoints;
}

/** One configurable coverage axis (aggregate SOQL enumerating observed values). */
export interface FrozenCoverageAxisConfig {
  /** Stable axis name (used in combination keys). */
  name: string;
  /** Human label (UI/reporting). */
  label: string;
  /** Field on the root object filtered by this axis' values when probing combinations. */
  filterField: string;
  /** Aggregate SOQL; rows must expose the value under the `axisValue` alias. `{{TOKEN}}` allowed. */
  valuesSoql: string;
}

/** A declared edge case: one extra root retained per data marker. */
export interface FrozenEdgeCaseConfig {
  /** Stable edge-case name. */
  name: string;
  /** Human label. */
  label: string;
  /** WHERE fragment selecting the marker in data (e.g. `Flag_Litige__c = true`). */
  whereFragment: string;
}

/** Declared rule applied when a picklist value is rejected by the target. */
export type FrozenPicklistRule = { action: 'clear' } | { action: 'replace'; value: string };

/** Placeholder spec for a required lookup absent from the dataset. */
export interface FrozenPlaceholderConfig {
  /** Technical record name — explicit and greppable in the org. */
  name: string;
  /** RecordType DeveloperName of the placeholder record (never a label). */
  recordTypeDeveloperName?: string;
  /** Placeholder object override (defaults to the lookup's first referenceTo). */
  targetObjectApiName?: string;
}

/** Injectable unmocked-callout detection via a custom metadata flag. */
export interface FrozenMockDetectionConfig {
  /** Custom metadata type API name carrying the mock flag (e.g. `Callout_Mock__mdt`). */
  metadataTypeApiName: string;
  /** Boolean field: true means callouts are mocked (e.g. `IsMocked__c`). */
  isMockedFieldApiName: string;
}

/**
 * Per-project frozen-dataset configuration, persisted by the extension
 * (ConfigStore, category `frozen`). Every list is client configuration —
 * nothing is hard-coded in the engine.
 */
export interface FrozenProjectConfig {
  /** API name of the root ("dossier") object. */
  rootObject: string;
  /** Coverage axes of the selection matrix. */
  axes: FrozenCoverageAxisConfig[];
  /** Declared edge cases (one extra root per marker). */
  edgeCases: FrozenEdgeCaseConfig[];
  /** Volumetry ceiling, records (default 2 500 — verified mechanically). */
  budgetMaxRecords?: number;
  /** Candidates probed per combination before declaring it uncovered. */
  candidatesPerCombination?: number;
  /** Objects every retained dossier must hold at least one record of. */
  expectedObjects?: string[];
  /**
   * How many objects discovery may reach from the root (10–500, default 50).
   * Past it, objects further out are not read — the selection and the
   * manifest say so when it happens.
   */
  maxNodes?: number;
  /**
   * Objects the dataset leaves out even when the graph reaches them — one
   * whose required content the rules clear, say, and which the target then
   * refuses.
   */
  excludedObjects?: string[];
  /** Per-object fields excluded from the extraction SELECT clause. */
  excludedFields?: Record<string, string[]>;
  /**
   * Take the tasks and events the source archived with the others: counted by
   * the selection, held by the dataset, loaded as any activity. Left out by
   * default, and counted by the extraction.
   */
  archivedActivities?: boolean;
  /** Sas directory override (default: `~/.sandforge-sas/<workspace>`). Must be outside the repo. */
  sasDir?: string;
  /** Frozen dataset output directory (default: `<sasDir>/dataset`). */
  datasetDir?: string;
  /** Path of the pseudonymization rules file (source of truth). */
  rulesFilePath?: string;
  /** Semver stamped on the next frozen dataset version. */
  datasetVersion?: string;
  /** Protected environment org IDs — the load refuses them outright. */
  protectedOrgIds?: string[];
  /**
   * Identity keys per object for reload-without-refresh reuse. An object the
   * platform never deletes has one by default, matched on every load: business
   * hours by `Name`; keys given here replace it.
   */
  identityKeys?: Record<string, string[]>;
  /** Undeletable objects: `ObjectApiName → deactivation field`. */
  undeletableObjects?: Record<string, string>;
  /** Placeholder specs keyed `Object.field` for required lookups missing from the dataset. */
  requiredLookupPlaceholders?: Record<string, FrozenPlaceholderConfig>;
  /**
   * Declared default values keyed `Object.field` for required scalar fields.
   * A text value may carry `{n}` — the record's rank among its object's
   * records in the dataset — or `{referenceId}`; one without either, given for
   * a field the target keeps unique or for the object's name, gets the rank
   * appended, so that each record has a value of its own.
   */
  requiredFieldDefaults?: Record<string, unknown>;
  /** Picklist rules keyed `Object.field` for values rejected by the target. */
  picklistRules?: Record<string, FrozenPicklistRule>;
  /** Fallback picklist rule when no field-specific rule is declared (default: clear). */
  defaultPicklistRule?: FrozenPicklistRule;
  /** Substrings marking a native duplicate-rejection error of the target. */
  duplicateErrorPatterns?: string[];
  /** Unmocked-callout detection (custom metadata flag). */
  mockDetection?: FrozenMockDetectionConfig;
  /** Mandatory lookups of the graph for the post-load orphan check. */
  mandatoryLookups?: Record<string, string[]>;
  /** Presence-by-key check: `ObjectApiName → key field` (e.g. ExternalId). */
  presenceKeys?: Record<string, string>;
}

/** One retained combination — REDACTED (no source record ID crosses the bridge). */
export interface FrozenSelectedCombination {
  /** Combination key, e.g. `prestation=RC|logiciel=Kairos`, or edge-case name. */
  combinationKey: string;
  /** Axis values of the combination (empty for edge cases). */
  axisValues: Record<string, string | null>;
  /** Set when this root was retained for an edge case. */
  edgeCase?: string;
}

/** A combination observed but without any healthy candidate. */
export interface FrozenUncoveredCombination {
  combinationKey: string;
  reason: string;
}

/** How far discovery reached — so a dataset cut short says so. */
export interface FrozenGraphCoverage {
  /** Objects discovery reached. */
  objects: number;
  /** Discovery stopped at one of its limits: objects further out were never read. */
  truncated: boolean;
  /** The object cap discovery ran with. */
  maxNodes: number;
  /** The objects it had examined, empty ones included, when that is the limit it met (`ForgeGraph.examined`). */
  examined?: number;
}

/**
 * Where the graph of a selection or an extraction came from: the one an
 * earlier step discovered, kept in the sas and reused — its source's schema
 * unchanged since — or a discovery of its own, and why the kept one would not
 * do.
 */
export type FrozenDiscoveryOrigin =
  | {
      /** The step that discovered the graph reused. */
      reusedFrom: 'select' | 'extract';
      /** When that step discovered it, ISO 8601. */
      discoveredAt: string;
    }
  | {
      /** Why the graph was discovered again: no graph kept, another org, the schema changed… */
      rediscovered: string;
    };

/**
 * Records of one object a frozen dataset leaves out because the platform
 * writes them itself and refuses one from a copy — a tracked change — or they
 * cannot go in without one it does.
 */
export interface FrozenLeftToThePlatform {
  /** The object of the records. */
  objectApiName: string;
  /** How many were left out. */
  count: number;
  /** Why, in words: `1 tracked change left out: the platform writes them itself`. */
  note: string;
  /**
   * What was missing to tie them, of relations of emails that name a contact,
   * a lead or a user: the platform writes those tied to nobody, but for the
   * ones whose address the target's email does not hold (`'address'`), which
   * are not in the target. Absent for any other record.
   */
  untied?: EmailRelationMissing;
}

/**
 * What is missing to tie the relation of an email to the contact, the lead or
 * the user it names: the record in the target, the record in a frozen dataset,
 * in a frozen dataset, which address of the email the relation is of, or the
 * address on the email in the target, which takes no new one once saved.
 */
export type EmailRelationMissing = 'target' | 'dataset' | 'type' | 'address';

/**
 * The prices a load leaves out for the ones it keeps, in a target of one
 * currency, which takes one price per product in a price book.
 */
export interface FrozenPricesStoodFor extends FrozenLeftToThePlatform {
  /**
   * The currencies of the prices left out for one kept in another; empty when
   * the dataset names none, or the prices of a pair differ by something else.
   */
  leftOutIn: string[];
  /** The currencies of the prices kept for them; empty when the dataset names none. */
  keptIn: string[];
  /**
   * The target's currency, when the target says it and a price is kept in
   * another: that one's amount goes in unconverted, read in this one.
   */
  writtenAs?: string;
}

/**
 * Records of one object a load does not look up in the target by its identity
 * keys: a key field stays empty in what the load writes — the dataset holds no
 * value of it, and no declared default fills it — so each is inserted, never
 * matched to the record the target holds.
 */
export interface FrozenKeysLeftEmpty extends FrozenLeftToThePlatform {
  /** The key fields left empty, by API name. */
  fields: string[];
}

/**
 * Records of one object that share their identity key with another record of
 * the dataset, under a key the target holds fewer records of, but some: each
 * target record goes to one of them, and the rest are inserted.
 */
export interface FrozenKeysShared extends FrozenLeftToThePlatform {
  /** How many of them are inserted. */
  inserted: number;
}

/**
 * Records of one object a frozen dataset holds that cannot be loaded as they
 * are, for an object `excludedObjects` leaves out: the record a lookup they
 * may not leave empty names, or — for an order past Draft — the items it is
 * activated with.
 */
export interface FrozenExclusionCost {
  /** The object of the records. */
  objectApiName: string;
  /** The object left out that they need. */
  excludedObject: string;
  /** How many. */
  count: number;
  /** What leaving it out costs them, in words. */
  note: string;
}

/**
 * The records of an object discovery stopped before, read for the status of
 * their parent's records, that the dataset does not hold: those of its
 * records in Draft, an order's items, which go in without them.
 */
export interface FrozenRowsOfDrafts {
  /** The object of the records. */
  objectApiName: string;
  /** The object of the records in Draft they are under. */
  parent: string;
  /** How many. */
  count: number;
}

/** People, or companies, the records of a dataset point at whose name it did not read. */
export interface FrozenPeopleNotRead {
  /** The object their records are of, or the one that ties them to a record. */
  object: string;
  /** How many they are; absent where the source did not say who they are. */
  people?: number;
  /**
   * The most people an extraction reads, which it met: those past them are
   * left. Absent for people the source did not give the name of.
   */
  past?: number;
}

/**
 * The tasks, or the events, the source archived among those the dataset's
 * records bring: Salesforce archives an activity once it is old, and a plain
 * query answers it no more.
 */
export interface FrozenArchivedActivities {
  /** `Task` or `Event`. */
  objectApiName: string;
  /**
   * How many the dataset holds when it takes them, how many it left out
   * otherwise. Null when the source would not count them.
   */
  count: number | null;
  /** Whether the configuration has the dataset take them (`archivedActivities`). */
  taken: boolean;
}

/**
 * The records of an object a reload deactivates that hang from what it keeps
 * in place, and that no load of the sas wrote, per object.
 */
export interface FrozenOthersUnderKept {
  /** Made by hand, or activated again since: no reload of the sas deactivated them as they are. */
  someones: Record<string, number>;
  /**
   * Inactive, by an earlier reload or by someone: the sas holds loads from
   * before reloads recorded what they deactivate.
   */
  untold: Record<string, number>;
}

/** The values of one field kept without a rule that a dataset holds empty. */
export interface FrozenValuesNotKept {
  /** The field, as `Object.Field`. */
  field: string;
  /** How many of its values. */
  values: number;
}

/**
 * The addresses, or the phone numbers, a dataset frozen by an earlier version
 * holds as its source does, in a field it kept without a rule.
 */
export interface FrozenContactPointsKept {
  /** The field, as `Object.Field`. */
  field: string;
  kind: 'email' | 'phone';
  /** How many of its values. */
  values: number;
}

/** The root records a selection kept that the extraction did not read, of how many. */
export interface FrozenRootsNotRead {
  /** Deleted since the selection, or no longer seen by the user the source is read as. */
  missing: number;
  /** The root records the selection kept. */
  of: number;
}

/** Manifest coverage: the graph, plus what was read without the time bound. */
export interface FrozenManifestCoverage extends FrozenGraphCoverage {
  /**
   * Root records of the selection the dataset goes without. Absent when none
   * is, and from manifests written before it was recorded.
   */
  rootsNotRead?: FrozenRootsNotRead;
  /** Objects read without `CreatedDate <= asOf`, having no such field. */
  unboundedObjects: string[];
  /** Objects left out because they carry files, whose bytes an extraction does not read. */
  filesLeftOut: string[];
  /**
   * Records left out because the platform writes them, or what they depend
   * on, itself. Absent when none was, and from manifests written before it
   * was recorded.
   */
  leftToThePlatform?: FrozenLeftToThePlatform[];
  /**
   * Records held that cannot be loaded as they are, for an object
   * `excludedObjects` leaves out. Absent when none is, and from manifests
   * written before it was recorded.
   */
  exclusionCosts?: FrozenExclusionCost[];
  /**
   * The records under one in Draft, of an object discovery stopped before,
   * which the dataset does not hold. Absent when there are none, and from
   * manifests written before it was recorded.
   */
  rowsOfDrafts?: FrozenRowsOfDrafts[];
  /**
   * The fields, as `Object.Field`, the source requires and the rules leave
   * empty, on one record or more: a load of the dataset asks a value for each,
   * or gives a picklist one of the target's list. Absent when none is.
   */
  requiredLeftEmpty?: string[];
  /**
   * The fields, as `Object.Field`, kept in clear text though the rules declare
   * no generator for them: the platform's own words. Absent when none is.
   */
  keptWithoutARule?: string[];
  /**
   * Of those fields, the values that are no such word — not in the list the
   * source gives their picklist, or an address or a number that reaches
   * someone — emptied, counted by field. Empty when none is. Absent from
   * manifests written before it was recorded, whose datasets may hold them:
   * see {@link FrozenManifestInfo.contactPointsKept}.
   */
  valuesNotKept?: FrozenValuesNotKept[];
  /**
   * The fields, as `Object.Field`, the rules file has no rule for and the
   * dataset holds empty for it, with how many values each held. Absent when
   * none is, and from manifests written before it was recorded.
   */
  clearedWithoutARule?: FrozenValuesNotKept[];
  /**
   * The fields, as `Object.Field`, whose text was cut to the length they take
   * once it was redacted, its end left out, with how many texts of each. Absent
   * when none was, and from manifests written before it was recorded.
   */
  textsCut?: FrozenValuesNotKept[];
  /**
   * The fields, as `Object.Field`, a draft of the rules proposed keeping and
   * no one approved, which records held a value in: cleared. Absent when none
   * is.
   */
  proposedKeepsCleared?: string[];
  /**
   * The fields, as `Object.Field`, not kept: classic encrypted fields the user
   * the source was read as reads masked, lacking View Encrypted Data, which
   * the dataset would have held as their masks. Empty when none is. Absent
   * from manifests written before it was recorded, and from those of 1.66.0
   * that named none: a load of such a dataset leaves out the fields the
   * target encrypts unless told to write them.
   */
  encryptedNotKept?: string[];
  /**
   * Why the org would not say whether that user has View Encrypted Data, in
   * its words, when it would not: the fields are left out all the same.
   */
  encryptedUnread?: string;
  /**
   * The first and last names of people, as `Object.Field`, the user the source
   * was read as does not see: not in the dataset, and looked for in no text of
   * it, which may still say them. Absent when none is, and from manifests
   * written before it was recorded.
   */
  hiddenNames?: string[];
  /**
   * The people and the companies the records with a redacted text point at,
   * which the dataset does not hold and whose name the source did not give, by
   * object: such a text may still say them. Absent when none is, when the
   * dataset holds no redacted text, and from manifests written before it was
   * recorded.
   */
  peopleNotRead?: FrozenPeopleNotRead[];
  /**
   * The tasks and events the source archived, per object read: how many the
   * dataset holds, or left out, none included. Absent when it read neither
   * object, and from manifests written before it was recorded.
   */
  archivedActivities?: FrozenArchivedActivities[];
}

/**
 * Where a selection was when it stopped short of its end — its time ran out,
 * or it was cancelled — and what it had not reached. What it had decided is
 * kept.
 */
export interface FrozenSelectionStop {
  reason: 'timeout' | 'cancelled';
  /** What it was doing: listing the axis values, probing a combination, or measuring what it kept. */
  during: 'axes' | 'combination' | 'measure';
  /** The combination, or `edge:<name>`, it was probing, when it was. */
  combinationKey?: string;
  /** The candidate of that combination it was judging, from 1. */
  candidate?: number;
  /** The candidates it would have probed for it at most. */
  candidates?: number;
  /** The combinations and edge cases it never reached. */
  notProbed: string[];
}

/** One step of a selection, said to the panel and printed by the command line. */
export interface FrozenSelectProgress {
  /**
   * `discovery`: the root object's graph, `objects` reached so far;
   * `axis`: an axis's observed values listed; `combination`: a combination,
   * `index` of `of`, being probed; `candidate`: one of its candidates judged
   * on its own records; `measure`: the kept roots measured together.
   */
  phase: 'discovery' | 'axis' | 'combination' | 'candidate' | 'measure';
  objects?: number;
  axis?: string;
  combinationKey?: string;
  index?: number;
  of?: number;
  candidate?: number;
  candidates?: number;
  roots?: number;
}

/** Selection summary returned to the webview (sas IDs redacted). */
export interface FrozenSelectionSummary {
  /** Retained combinations — exactly one root per combination / edge case. */
  combinations: FrozenSelectedCombination[];
  /** Combinations observed but without any healthy candidate. */
  uncovered: FrozenUncoveredCombination[];
  volumetry: {
    measured: Record<string, number>;
    total: number;
    budgetMax: number;
    /**
     * Set when the kept roots were not measured together — the selection
     * stopped first — and the figures are each root's own measure added up:
     * a record two roots share is counted twice.
     */
    summed?: true;
  };
  /** Set when the selection stopped short: where, and what it had not reached. */
  stopped?: FrozenSelectionStop;
  /** ISO timestamp of the selection (decision date for the manifest). */
  selectedAt: string;
  /** Sas path of the persisted selection.json. */
  selectionPath: string;
  /** How far discovery reached while the dossiers were measured. */
  graph?: FrozenGraphCoverage;
  /** Where that graph came from: kept in the sas by an earlier step, or discovered again. */
  discovery?: FrozenDiscoveryOrigin;
}

/** The four non-reidentification check names. */
export type FrozenControlCheckName = 'substitution' | 'clear-empty' | 'formats' | 'no-residual-id';

/** One concrete violation found by a check (detail may be redacted by the handler). */
export interface FrozenControlViolation {
  check: FrozenControlCheckName;
  objectApiName: string;
  referenceId: string;
  field?: string;
  detail: string;
}

/** Outcome of one of the four checks. */
export interface FrozenControlCheck {
  name: FrozenControlCheckName;
  passed: boolean;
  violations: FrozenControlViolation[];
}

/** Full four-point gate report, consigned in the manifest. */
export interface FrozenControlReport {
  passed: boolean;
  checks: FrozenControlCheck[];
  author: string;
  checkedAt: string;
}

/** Source-org identity recorded in the manifest. */
export interface FrozenManifestSource {
  orgId: string;
  orgAlias?: string;
  decisionDate: string;
}

/** Volumetry section: the ceiling plus what was actually measured. */
export interface FrozenManifestVolumetry {
  budgetMax: number;
  measured: Record<string, number>;
  measuredAt: string;
}

/** Dry-run load outcome consigned by the post-load verification. */
export interface FrozenDryRunLoadControl {
  status: 'pending' | 'passed' | 'failed';
  at?: string;
  detail?: string;
}

/** The frozen dataset manifest (identity card — no source data). */
export interface FrozenManifestInfo {
  version: string;
  status: 'frozen';
  frozenAt: string;
  source: FrozenManifestSource;
  /** SHA-256 fingerprint (12 hex) of the salt — never the salt itself. */
  saltFingerprint: string;
  rulesVersion: string;
  volumetry: FrozenManifestVolumetry;
  controls: {
    nonReidentification: FrozenControlReport;
    dryRunLoad: FrozenDryRunLoadControl | null;
    author: string;
    date: string;
  };
  /** What the extraction reached; absent from manifests written before 1.32.0. */
  coverage?: FrozenManifestCoverage;
  /**
   * The real addresses and phone numbers its dataset holds in fields an
   * earlier version kept without a rule, read from its files. Absent when it
   * holds none.
   */
  contactPointsKept?: FrozenContactPointsKept[];
  /**
   * The objects of such a field whose file in the dataset could not be read:
   * it may hold some, and nothing says it does not. Absent when each was read.
   */
  contactPointsUnread?: string[];
}

/**
 * An object the load does not send, with why: the extension's sentence in
 * `reason`, and in `cause` what the target lacks. `notInTarget`: the target
 * would not describe the object — it has no such object, or the user the load
 * writes as may not see it; `notCreateable`: that user may not create its
 * records. The panel builds the steps it copies for the target's admin from
 * `cause`. Absent from a report kept before it was given.
 */
export interface FrozenExcludedObject {
  objectApiName: string;
  /** Why, in the extension's English: what the command line prints. */
  reason: string;
  cause?: 'notInTarget' | 'notCreateable';
  /**
   * Of `notInTarget`, what the target said as its describe failed, in its own
   * words: the panel quotes it in a sentence of its language. Absent from
   * reports written before it was kept.
   */
  detail?: string;
  /**
   * Of `notCreateable`, the records of the dataset it leaves unloaded: the
   * panel counts them in its language. Absent from reports written before it
   * was kept.
   */
  records?: number;
}

/**
 * A field removed during schema alignment — always listed, never silent.
 * `may-hold-masks`: a field the target encrypts, of a dataset whose manifest
 * does not say its extraction left out the encrypted fields it read masked
 * (`FrozenManifestCoverage.encryptedNotKept`) — its values may be masks, such
 * as `****1234`; left out unless the load is told to write them.
 */
export interface FrozenFieldRemoval {
  objectApiName: string;
  field: string;
  reason: 'not-in-target' | 'not-createable' | 'may-hold-masks';
  affectedRecords: number;
}

/** A picklist value adjusted during schema alignment — always listed. */
export interface FrozenPicklistAdjustment {
  objectApiName: string;
  field: string;
  referenceId: string;
  /** The value the dataset holds; empty with the scope `empty`. */
  value: string;
  rule: FrozenPicklistRule;
  /** `empty`: the record holds none, and the target requires one. */
  scope: 'global' | 'record-type' | 'empty';
}

/**
 * What became of the values of one field the target's list does not take, in
 * the records a load writes: counts and names, never a value of the dataset.
 */
export interface FrozenPicklistValuesRewritten {
  objectApiName: string;
  field: string;
  /**
   * `record-type`: the field's list holds the value, and the record's record
   * type does not take it. `empty`: the records hold no value, and the target
   * requires one: the first of its list, no default being declared for it.
   */
  scope: FrozenPicklistAdjustment['scope'];
  /** The records that held such a value, or none. */
  records: number;
  /**
   * What they are written with instead: the value of the declared rule or
   * default, or the first of the list for a field the target requires. Absent
   * when they are written without the value.
   */
  replacedWith?: string;
}

/** A RecordType reference that could not be resolved in the target org. */
export interface FrozenRecordTypeIssue {
  objectApiName: string;
  referenceId: string;
  recordTypeName: string;
  detail: string;
}

/** A placeholder record created for a required lookup. */
export interface FrozenPlaceholderCreation {
  objectApiName: string;
  field: string;
  placeholderObjectApiName: string;
  placeholderName: string;
  placeholderId: string;
  affectedRecords: number;
}

/** A record skipped by the native anti-duplicate rules of the target. */
export interface FrozenSkippedRecord {
  objectApiName: string;
  referenceId: string;
  errors: string[];
}

/**
 * Why a link a load owed after its inserts was not made: the record holding
 * the lookup was not loaded, the record it points at was not, or the target
 * refused the update that set it. Only the first leaves no lookup empty on a
 * record the load wrote: the record went, and the link with it.
 */
export type FrozenUnresolvedLinkCause =
  | 'record-not-loaded'
  | 'target-not-loaded'
  | 'update-refused';

/**
 * A field the target refused records of one object on at their insert — a
 * validation rule, or a restricted picklist refusing their value — and that
 * they went in without once written again: left out, or, for a picklist whose
 * declared rule replaces a rejected value, with that value instead, or, for an
 * address or a number that reaches no one, in another form of it.
 */
export interface FrozenRefusedField extends ForgeRefusedField {
  refusedBy: ForgeFieldRefusal;
  /**
   * The value the declared picklist rule gave the field in place of the one
   * the target refused, or, in a field the target requires, the first of what
   * `firstOf` names, which no rule declared. Absent when the records went
   * without the field.
   */
  replacedWith?: string;
  /**
   * Set when the records hold the field in another form that reaches no one:
   * an address under `.test`, a number of the range kept for fiction in
   * another layout.
   */
  otherForm?: true;
  /**
   * Set when the records went without an address or a number the dataset
   * holds unreachable, each other form of it refused too.
   */
  contactPoint?: true;
}

/**
 * The records of one object the target refused on fields it named, that went
 * in once written again without their values: counted among the inserted. A
 * validation rule that names none is read by its message, and the addresses and
 * numbers its formula reads stand for the fields named. Any other record
 * refused without a field named, or refused again, is a failure instead.
 */
export interface FrozenWrittenWithoutFields {
  /** Records written so. */
  rows: number;
  /**
   * Of them, those that hold every field of the dataset, an address or a
   * number in another form: short of nothing. Absent when there is none.
   */
  otherFormOnly?: number;
  /** Each field they went without, with the refusal that named it. */
  fields: FrozenRefusedField[];
}

/**
 * Of the relations of emails a load wrote, those of emails the target held
 * already: as the load ties one, the platform deletes the task it names and
 * writes one a contact, and what a task deleted held goes to the one in its
 * place.
 */
export interface FrozenEmailsTiedLate {
  /** The emails so tied. */
  emails: number;
  /** What became of their tasks, a sentence each. */
  notes: string[];
  /** Set when a note says what is left to look at: the load ends with errors. */
  short?: true;
}

/** Per-object load accounting. */
export interface FrozenPerObjectLoadResult {
  objectApiName: string;
  fromFiles: number;
  inserted: number;
  reused: number;
  skippedDuplicates: FrozenSkippedRecord[];
  failed: FrozenSkippedRecord[];
  /**
   * Of the records inserted, those the target refused on fields it named and
   * took once written again without their values. Absent when there were
   * none, and from reports written before a refused record was written again.
   */
  writtenWithoutFields?: FrozenWrittenWithoutFields;
  /**
   * Of the records reused, those the platform wrote itself with a record the
   * load inserted — a contact's role with its opportunity, its relation with
   * its own account, an email's task — linked to rather than sent beside
   * them. Absent when there was none.
   */
  writtenByThePlatform?: number;
  /**
   * Of the records reused, the relations of contacts with their own accounts,
   * and what the load gave those of the contacts it wrote: `refusal` and
   * `without` end the load with errors. Absent when there was none, and from
   * reports written before a load gave them anything.
   */
  directRelations?: SyncObjectResult['directRelations'];
  /**
   * Of the tasks the platform wrote with the load's emails, given by an update
   * what the dataset's hold: the fields some went without, how many tasks, and
   * why. Absent when there was none.
   */
  linkedWithout?: LinkedWithoutField[];
  /**
   * What became of the tasks of the emails the target held that the relations
   * tie. Absent when there was none.
   */
  emailsTiedLate?: FrozenEmailsTiedLate;
  /**
   * Of the records inserted, the order products sent without the list price
   * read, which take the amount of the price they point to. Absent when none.
   */
  listPricesLeftOut?: number;
  /**
   * Of the prices inserted, those that use the standard price and went in at the
   * amount the target holds it at, not the one of the dataset. Absent when none.
   */
  pricesAtStandard?: number;
  /**
   * Of the records it sent, those the target refused because it could not
   * lock a record their write needed, sent again on their own, and what
   * became of them; those still refused are among `failed`. Absent when none
   * met the lock, and from reports written before they were said.
   */
  sentAgainForALock?: SentAgainForALock;
}

/**
 * Of one object, the records the target refused because it could not lock a
 * record their write needed, which the writer sent again on their own, of one
 * kind of write a load makes past its inserts — those of the inserts are on
 * each object's result ({@link FrozenPerObjectLoadResult.sentAgainForALock}).
 */
export interface FrozenSentAgainForALock extends SentAgainForALock {
  objectApiName: string;
  /**
   * `update`: a record the load updated — a link of its pass 2, a status set
   * aside at insert, the fields of a record the platform wrote, an activity's
   * relation's flags — or a reload's purge did — a deactivation, an order set
   * to Draft for its delete and given its status back; each update counted
   * on its own, `written` the ones the target took. `delete`: a record the
   * purge deleted, by the purge's last word on it, `written` the ones it
   * counts purged. `placeholder`: a technical placeholder the load created
   * for a required lookup, `written` the ones the target took; it has no
   * object's result to be said on. `insert`: a record of the dataset the load
   * inserted, only in what the error of a load a cancel or a failure stopped
   * carries (`frozen:load:error`, `sentAgainForALock`), which no report
   * follows — a report says those on each object's result.
   */
  write: 'insert' | 'placeholder' | 'update' | 'delete';
}

/**
 * Of one object and one kind of write of a load, what a limit of the
 * target's automation cost it: a trigger that runs a query per record passes
 * the 100 a transaction allows on a call of 200, the target refuses the whole
 * call, and the load sends its records again in smaller calls.
 */
export interface FrozenSmallerCalls {
  objectApiName: string;
  /**
   * `insert`: the records of the dataset and the technical placeholders;
   * `update`: the load's updates — the links of its pass 2, the statuses set
   * aside — and the statuses a reload's purge gives back; `delete`: the
   * purge's deletes.
   */
  write: 'insert' | 'update' | 'delete';
  /**
   * Each a sentence of the writer's, in English as the org's refusals are:
   * which trigger hit which limit on a call of how many, the size it went at
   * and the calls more, and the records left refused once the smaller calls
   * the load allows itself were spent, or because one sent on its own was
   * refused too.
   */
  notes: string[];
  /**
   * The same in figures, which the page words in its reader's language.
   * Absent from a report an earlier version kept.
   */
  cost?: SeedLimitCost;
}

/**
 * Of one object, what a load a cancel or a failure stopped had written to
 * its target before it stopped, as the error of that load carries it
 * (`frozen:load:error`, `writtenPerObject`): no report follows such a load,
 * and what it created per object was said in its English message alone.
 */
export interface FrozenWrittenBeforeStop {
  objectApiName: string;
  /** Records of the dataset it inserted. */
  inserted: number;
  /** Technical placeholders it created of this object for a required lookup. */
  placeholders: number;
  /** Records of the dataset the target refused. */
  failed: number;
  /** Records earlier loads created that its reload's purge deleted. */
  deleted: number;
  /** And those it deactivated, of an object the platform does not delete. */
  deactivated: number;
  /** Records of the dataset the stop kept from the target. Absent when none. */
  notSent?: number;
  /** The lookups its records of it were still to be given, by field. Absent when none. */
  lookupsLeft?: Array<{ field: string; records: number }>;
  /**
   * Its records whose status it had still to set: an order or a contract goes
   * in as a draft, and takes its own once every object is in. Absent when none.
   */
  statusesLeft?: number;
}

/**
 * A call of a load that creates records, sent, whose answer never came back:
 * the org may hold up to `rows` records of the object, under ids nothing
 * names (`mayHaveBeenWritten`, on a load's report and on the error of one a
 * cancel stopped).
 */
export interface FrozenCallUnanswered {
  objectApiName: string;
  rows: number;
}

/** Final load report — every exclusion/adjustment is listed. */
export interface FrozenLoadReportInfo {
  /**
   * How the load ended: `partial` for a reload that wrote all it was to and
   * whose sweep (`sweeps`) was refused or did not take all it was asked to,
   * as the removal a sweep goes with ends. Said `completed`, the panel drew a
   * green badge above a sweep Production Guard had refused. `partial` too for
   * a load the verification chained after it did not pass (`verification`).
   */
  status: 'completed' | 'completed-with-errors' | 'partial';
  /**
   * The real addresses and phone numbers the dataset holds in fields an
   * earlier version kept without a rule. Absent when it holds none, and from
   * a checkpoint replayed.
   */
  contactPointsKept?: FrozenContactPointsKept[];
  /**
   * The verdict of the verification chained after the load, when it did not
   * pass: a load that wrote all it was to ends `partial` on it. Said
   * `completed`, a load whose two opportunity products the platform deleted
   * after their write exited 0 above `verification: FAILED`. Absent when the
   * verification passed, was unstable, or could not run.
   */
  verification?: 'failed' | 'partial';
  /**
   * What the run muted of the target's automation, when it was asked to
   * (`muteAutomation`): the permission sets assigned to the user it wrote as
   * for its duration, what they silenced, what still ran, and whether they
   * were taken back. Absent when it was not asked.
   */
  mutedAutomation?: MutedAutomation;
  /**
   * The checkpoint of what the load writes, when it was asked to take one
   * before its first write (`checkpointFirst`): taken, or deleted as the load
   * wrote nothing. Absent when it was not asked.
   */
  checkpoint?: RunCheckpointInfo;
  /** The API requests its gate counted against what the target had left today. */
  apiRequests?: FrozenLoadApiRequests;
  /**
   * The user the load wrote as, by Salesforce id, as its journal keeps it:
   * what a removal's sweep holds the records the target's automation made
   * to. Absent from a load recorded before it was kept.
   */
  runUserId?: string;
  /**
   * Per object, the record type the target gave the records the load
   * created without one, as read back. Absent when there was nothing to say.
   */
  recordTypesGiven?: RecordTypeGiven[];
  orgId: string;
  mode: { pilot: boolean; reload: boolean };
  startedAt: string;
  durationMs: number;
  alignment: {
    excludedObjects: FrozenExcludedObject[];
    removals: FrozenFieldRemoval[];
    adjustments: FrozenPicklistAdjustment[];
    recordTypeIssues: FrozenRecordTypeIssue[];
  };
  placeholders: FrozenPlaceholderCreation[];
  requiredDefaults: Array<{
    objectApiName: string;
    field: string;
    /** The value declared: each record's own, when `perRecord` says so, is built from it. */
    value: unknown;
    affectedRecords: number;
    /** How each record got a value of its own. Absent when each got the value declared. */
    perRecord?: FrozenDefaultPerRecord;
  }>;
  perObject: FrozenPerObjectLoadResult[];
  /**
   * Per object, the updates and the purge's deletes the target refused
   * because it could not lock a record their write needed, sent again on
   * their own, and what became of them, in the order the load met them; those
   * still refused are among the refusals of their step. Absent when none met
   * the lock, and from reports written before they were said.
   */
  sentAgainForALock?: FrozenSentAgainForALock[];
  /**
   * The fields the load sets once its records are in — a link, a status, the
   * role of a contact — that someone set to another value meanwhile: left as
   * they are, the first records of each named. Absent when there are none,
   * and from reports written before they were said.
   */
  valuesSetSince?: ForgeLookupsOwed[];
  /**
   * The calls no answer came for: their rows are counted refused, and the org
   * may hold them. Absent when each call was answered, and from reports
   * written before they were said.
   */
  mayHaveBeenWritten?: FrozenCallUnanswered[];
  /**
   * Per object and kind of write, what a limit of the target's automation
   * cost the load in smaller calls, in the order it first refused one. Absent
   * when no limit refused a call, and from reports written before they were
   * said.
   */
  smallerCalls?: FrozenSmallerCalls[];
  pass2: {
    resolved: number;
    unresolved: Array<{
      objectApiName: string;
      referenceId: string;
      /** The lookup; the lookups, comma-separated, of a refused update of several. */
      field: string;
      cause: FrozenUnresolvedLinkCause;
      detail: string;
    }>;
  };
  /**
   * Each person account's contact: `restored` counts the ones linked to the
   * contact the platform wrote with their account; `sent` names the ones sent
   * as contacts of their own, the target holding their account as a business
   * account, and why; `unresolved` says why each other one is in the target
   * neither way.
   */
  personContact: {
    restored: number;
    /** Absent from a report written before loads sent any so. */
    sent?: Array<{ accountReferenceId: string; contactReferenceId: string; detail: string }>;
    /** A person account's link to its contact: `Account.PersonContactId`. */
    unresolved: Array<{
      accountReferenceId: string;
      contactReferenceId: string;
      cause: FrozenUnresolvedLinkCause;
      detail: string;
    }>;
  };
  /** Statuses applied after insert: an activated order is created as a draft. */
  statuses?: {
    restored: number;
    refused: Array<{ objectApiName: string; referenceId: string; status: string; detail: string }>;
  };
  purge: {
    deleted: Record<string, number>;
    /**
     * Per object, records earlier loads created that the target held no more
     * before the purge deleted anything. Absent when none was.
     */
    alreadyGone?: Record<string, number>;
    deactivated: Record<string, number>;
    failures: Array<{ objectApiName: string; recordId: string; errors: string[] }>;
    /**
     * Per object, records of a load whose mapping does not say what it
     * created, which the reload left in place: that load may have linked
     * them. Absent when none was left.
     */
    leftUnrecorded?: Record<string, number>;
    /**
     * Per object, records earlier loads created that the reload did not find
     * again and left in place: the platform does not delete them — business
     * hours. Absent when none was.
     */
    keptByThePlatform?: Record<string, number>;
    /**
     * Per object, records earlier loads created that the reload left in
     * place beside the ones it inserted: records of an object it deactivates
     * (`undeletableObjects`) hang from them, which their delete would take
     * along, or be refused over. Absent when none was.
     */
    keptUnderDeactivated?: Record<string, number>;
    /**
     * Of the records that hang from those of `keptUnderDeactivated`, the ones no
     * load of the sas wrote: someone's, or told as neither. Absent when none.
     */
    othersUnderKept?: FrozenOthersUnderKept;
    /**
     * Per object purged, what the target takes along with the records the
     * purge deletes that the loads did not write, come with them as they
     * wrote — a contact a trigger made with an account of a load —, as read
     * before the purge: how many, and their objects by API name. Absent when
     * none goes so.
     */
    cameAlong?: Record<string, { count: number; objects: string[] }>;
  };
  /**
   * Records the dataset carries and the load left out, by object: the
   * platform writes them, or what they depend on, itself. Absent when none was.
   */
  leftToThePlatform?: FrozenLeftToThePlatform[];
  /**
   * Records the dataset carries and the load left out, by object, because the
   * dataset does not carry a feed item's type, or they depend on such a feed
   * item: a tracked change cannot be told from a post. Extracted again, the
   * dataset loads them. Absent when none was.
   */
  untypedFeedItems?: FrozenLeftToThePlatform[];
  /**
   * Records the dataset carries and the load left out, by object: a lookup
   * the target will not take empty names an object `excludedObjects` leaves
   * out, and no placeholder is declared for it — or they cannot go in without
   * such a record. Absent when none was.
   */
  heldForExcludedParents?: FrozenLeftToThePlatform[];
  /**
   * The opportunities the load left unsynced with the quote the source syncs
   * them with, their products kept: it wrote fewer lines under the quote than
   * products under the opportunity, and a sync replaces an opportunity's
   * products with its quote's lines. Absent when it left none.
   */
  quotesLeftUnsynced?: FrozenLeftToThePlatform[];
  /**
   * Per object whose identity keys the load looked records up by — on a
   * reload, and on every load for an object the platform never deletes — the
   * records it did not look up: a key field stayed empty in what it wrote.
   * Absent when it looked up every one.
   */
  keysLeftEmpty?: FrozenKeysLeftEmpty[];
  /**
   * Per object, the records it inserted though they share an identity key
   * with a record the target holds: it held fewer records of that key than
   * the dataset. Absent when none was.
   */
  keysShared?: FrozenKeysShared[];
  /**
   * The prices the load left out because the target, which has one currency,
   * takes one per product in a price book: what names one was written with
   * the price kept. Absent when it sent every price.
   */
  pricesStoodFor?: FrozenPricesStoodFor[];
  /**
   * What the sweep asked with a reload did, per load it replaced, as a
   * removal of that load would have swept it: what the target's automation
   * made for the load, taken around the purge. Absent when no sweep was
   * asked, or the reload purged nothing.
   */
  sweeps?: FrozenReloadSweep[];
  /** The emails of what still ran as it wrote, as its gate judged them; absent when nothing sent one. */
  emails?: FrozenLoadEmailsInfo;
  /**
   * What the target ran as it wrote, which the load was told to write
   * through; absent when nothing ran and everything was read.
   */
  automation?: FrozenLoadAutomationInfo;
  mappingPath: string;
  contractPath: string;
}

/** What the sweep of one load a reload replaced did. */
export interface FrozenReloadSweep {
  /** When the load replaced wrote its last record (`FrozenLoadRecordsInfo.loadedAt`). */
  loadedAt: string;
  result: ForgeSweepResult;
  /** The names of the users `redatedByAutomation` names in it, by Id. Absent when none is named. */
  userNames?: Record<string, string>;
}

/** What the sweep of one load a reload replaces would take, read and nothing deleted. */
export interface FrozenReloadSweepListing {
  /** When the load replaced wrote its last record (`FrozenLoadRecordsInfo.loadedAt`). */
  loadedAt: string;
  listing: ForgeSweepListing;
  /** The calls of the load the org may still be running: what they write yet is not listed. */
  callsRunning?: FrozenCallRunning[];
}

/**
 * What a load would do with one object, read from the target and the sas
 * before anything is written.
 */
export interface FrozenLoadPlanObject {
  objectApiName: string;
  /** Records the dataset holds of it: of a pilot's root folder only, for a pilot. */
  fromFiles: number;
  /**
   * Records the load would send to be inserted. The target may still refuse
   * some, or skip one as a duplicate. Those the platform writes itself with
   * their parent are not counted here: see `writtenByThePlatform`.
   */
  toInsert: number;
  /**
   * Records a reload would find in the target by their identity keys, and
   * link; and the relations the target holds already of a contact and an
   * account found so (`AccountContactRelation`), which the load links.
   */
  reusedByKeys: number;
  /**
   * Records found in what the target holds of the catalog — the standard
   * price book, a selling model or option by its natural key, the price of a
   * product found by its identity keys — and linked.
   */
  reusedFromCatalog: number;
  /**
   * Records the platform writes itself with their parent, which the load
   * links once that parent is in, given the fields they lack: the role of the
   * contact an opportunity the load inserts goes in with, the relation of a
   * contact with its own account, the task of an email. Absent when none.
   */
  writtenByThePlatform?: number;
  /**
   * Of them, the relations of contacts with their own accounts an update
   * would give a field the target leaves empty as it makes them, and which
   * fields. Absent when none lacks one.
   */
  relationsToGive?: { records: number; fields: string[] };
  /**
   * Of an order's products to insert, those that go in without the list price
   * the dataset holds, as a load counts them
   * (`FrozenPerObjectLoadResult.listPricesLeftOut`). Absent when none.
   */
  listPricesLeftOut?: number;
  /**
   * Of the prices to insert, those that would go in at the amount of the
   * target's standard price (`FrozenPerObjectLoadResult.pricesAtStandard`).
   * Absent when none.
   */
  pricesAtStandard?: number;
  /** Fields of its records the target lacks or takes no value of: dropped from them. */
  fieldsDropped: number;
  /** Picklist values of its records the target refuses: cleared, or replaced as the rules declare. */
  picklistsRewritten: number;
  /**
   * Records the load would not send: the platform writes them itself, the
   * dataset does not carry a feed item's type, the target lacks the object or
   * takes no insert of it, or a lookup they may not leave empty names one of
   * those. A person account's contact is counted apart: see
   * `FrozenLoadPlanInfo.personContacts`.
   */
  notSent: number;
  /**
   * Of those, the relations of emails (`EmailMessageRelation`) of an address
   * their email goes in without: the rules emptied it, or the user of the load
   * may not write it in the target, which takes no new one on an email saved.
   * Absent when none.
   */
  emailRelationsWithoutAddress?: number;
  /**
   * Of those, the relations of emails that name a contact or a lead the load
   * neither sends nor links: the platform writes them from the email's
   * addresses, tied to nobody. Absent when none.
   */
  emailRelationsTiedToNobody?: number;
  /** On a reload, records earlier loads created that its purge would delete. */
  toPurge: number;
  /** On a reload, records earlier loads created that its purge would deactivate, undeletable. */
  toDeactivate: number;
  /**
   * The target's active validation rules on the object, which a preview
   * cannot evaluate: a record one of them refuses is counted to insert.
   * Listed for an object the load inserts records of; absent when it has none,
   * or when they could not be read (`FrozenLoadPlanInfo.validationRulesUnread`).
   * A rule whose formula holds only on a change of a record is not listed
   * here: see `validationRulesOnChange`.
   */
  validationRules?: SyncValidationRule[];
  /**
   * The names of the target's active rules on the object that a preview
   * leaves out of what may refuse its inserts: their formula holds only on a
   * change of a record (`ISCHANGED`, `PRIORVALUE`, a `NOT(ISNEW())` guard),
   * which an insert never is. Absent when none is.
   */
  validationRulesOnChange?: string[];
  /**
   * The lookups of the records it would insert that the target filters
   * (`filteredLookupInfo` in its describe), which a preview cannot check: a
   * record whose lookup the filter refuses is refused
   * (`FIELD_FILTER_VALIDATION_EXCEPTION`), and what hangs from it with it.
   * Each with the objects it looks up and how many of those records hold it.
   * Absent when none of them holds one.
   */
  lookupFilters?: Array<{ field: string; referenceTo: string[]; records: number }>;
}

/**
 * What a load would do, read from the target and the sas before anything is
 * written (`frozen:load:preview`): counts and names only — no record id.
 */
export interface FrozenLoadPlanInfo {
  /** The registered org the load would write to. */
  orgId: string;
  mode: { pilot: boolean; reload: boolean };
  /** When it was read, ISO 8601. */
  plannedAt: string;
  /**
   * The real addresses and phone numbers the dataset holds in fields an
   * earlier version kept without a rule. Absent when it holds none, and from
   * a checkpoint replayed.
   */
  contactPointsKept?: FrozenContactPointsKept[];
  /** Per object, in the order the load writes them, then the objects only a reload's purge reaches. */
  perObject: FrozenLoadPlanObject[];
  /** Each object the load would not send, and why. */
  excludedObjects: FrozenExcludedObject[];
  /** Each field dropped at alignment, and how many records hold a value of it. */
  removals: FrozenFieldRemoval[];
  /**
   * Per field, the values the target's list does not take, in the records the
   * load would write, and the picklists it requires that they leave empty,
   * with what each would be written with. Absent when there is none.
   */
  picklistValuesRewritten?: FrozenPicklistValuesRewritten[];
  /** The technical placeholders the load would create for required lookups, and the records each fills. */
  placeholders: Array<{
    objectApiName: string;
    field: string;
    placeholderObjectApiName: string;
    placeholderName: string;
    affectedRecords: number;
    /**
     * The target's active validation rules on the placeholder's object, which
     * may refuse it — a placeholder goes in with its name alone, and a refused
     * one stops the load. Listed here when the object's line in `perObject`
     * does not list them: when the load inserts no other record of it. Absent
     * when it has none, or when they could not be read.
     */
    validationRules?: SyncValidationRule[];
  }>;
  /** The declared defaults the load would give required fields, and the records each fills. */
  requiredDefaults: Array<{
    objectApiName: string;
    field: string;
    affectedRecords: number;
    /** How each record would get a value of its own. Absent when each would get the value declared. */
    perRecord?: FrozenDefaultPerRecord;
    /** The value the first record it fills would get, when each gets its own. */
    example?: string;
  }>;
  /** Record type references the target does not resolve. */
  recordTypeIssues: number;
  /**
   * The person accounts' contacts: the platform writes one with each person
   * account, and the load links it once the account is in — or sends it as a
   * contact of its own, where the target holds the account as a business
   * account. Counted apart from the contacts it would insert.
   */
  personContacts: number;
  /** How many loads into the target the sas mapping records: what a reload judges. */
  earlierLoads: number;
  /**
   * The records the load would leave out because a lookup the target will
   * not take empty names an object `excludedObjects` leaves out, with what
   * cannot go in without them: per object and reason, counted among the
   * records not sent. Absent when none would be.
   */
  heldForExcludedParents?: FrozenLeftToThePlatform[];
  /**
   * The opportunities the load would leave unsynced with the quote the
   * source syncs them with, keeping their products: it would write fewer
   * lines under the quote than products under the opportunity. Absent when
   * it would leave none.
   */
  quotesLeftUnsynced?: FrozenLeftToThePlatform[];
  /**
   * Per object whose identity keys the load would look records up by — on a
   * reload, and on every load for an object the platform never deletes — the
   * records it would not look up: a key field stays empty in what it would
   * write. Absent when it would look up every one.
   */
  keysLeftEmpty?: FrozenKeysLeftEmpty[];
  /**
   * Per object, the records it would insert though they share an identity
   * key with a record the target holds: it holds fewer records of that key
   * than the dataset. Absent when none would be.
   */
  keysShared?: FrozenKeysShared[];
  /**
   * The prices the load would leave out because the target, which has one
   * currency, takes one per product in a price book: what names one would be
   * written with the price kept. Absent when it would send every price.
   */
  pricesStoodFor?: FrozenPricesStoodFor[];
  /**
   * On a reload, per object, records of a load recorded before loads kept
   * what they created that the purge would leave in place: that load may have
   * linked them. Absent when none would be.
   */
  leftUnrecorded?: Record<string, number>;
  /**
   * On a reload, per object, records earlier loads created that the purge
   * would leave in place, the platform deleting none of them — business
   * hours the reload does not find again. Absent when none would be.
   */
  keptByThePlatform?: Record<string, number>;
  /**
   * On a reload, per object, records earlier loads created that the purge
   * would leave in place beside the ones the reload inserts: records of an
   * object it deactivates (`undeletableObjects`) hang from them, which their
   * delete would take along, or be refused over. Absent when none would be.
   */
  keptUnderDeactivated?: Record<string, number>;
  /**
   * Of the records that hang from those of `keptUnderDeactivated`, the ones no
   * load of the sas wrote: someone's, or told as neither. Absent when none.
   */
  othersUnderKept?: FrozenOthersUnderKept;
  /**
   * Why the target's active validation rules could not be listed, when it
   * refused to say: any of them may still refuse a record counted to insert.
   */
  validationRulesUnread?: string;
  /**
   * What the checkpoint a load asked to take one first would hold and cost,
   * and the refusal it would meet. Absent when not asked.
   */
  checkpoint?: RunCheckpointEstimate;
  /**
   * The emails of what still runs as the load would write, as its gate
   * judges them, nothing assigned: counted against the target's daily
   * limits, whether it delivers them, and the refusal a load would meet.
   * Absent when nothing that still runs sends one, or when they could not
   * be judged, which the log says.
   */
  emails?: FrozenLoadEmailsInfo;
  /**
   * The API requests the load would take of the target against what it has
   * left today, as its gate judges them, and the refusal a load would meet.
   * Absent when they could not be judged, which the log says.
   */
  apiRequests?: FrozenLoadApiRequests;
  /**
   * The data storage the dataset's records would take against what the
   * target has left, as the load's gate measures them, and the refusal a
   * load would meet past it. Absent of a pilot, which the gate lets through,
   * of a replay, whose part of the answer says it, and when the target would
   * not say.
   */
  storage?: FrozenLoadStorageInfo;
  /**
   * What the target runs as the load would insert its records and update
   * them, the mute planned when asked, nothing assigned, and the refusal a
   * load would meet without the accord. Absent when nothing runs and
   * everything was read, or when it could not be judged, which the log says.
   */
  automation?: FrozenLoadAutomationInfo;
  /**
   * Per object, the records the load would create without a record type, and
   * the type the describe of the user it writes as says the target gives
   * them. Absent when there is nothing to say.
   */
  recordTypesGiven?: RecordTypeGiven[];
}

/**
 * The data storage a load's records take against what the target has left,
 * as its gate measures them before the first write: the dataset's records at
 * the documented sizes, what the target's automation that still runs creates
 * under them, and on a reload what its purge frees first. With the refusal a
 * load would meet past it (`FROZEN_STORAGE_EXCEEDED`). A pilot's are of its
 * root folder alone.
 */
export interface FrozenLoadStorageInfo {
  estimateMB: number;
  /** Of `estimateMB`, what the target's automation that still runs creates under the records; absent when none. */
  automationMB?: number;
  remainingMB: number;
  maxMB: number;
  /** MB a reload's purge frees first, counted with what is left; absent for a first load. */
  freedMB?: number;
  /**
   * Of `remainingMB`, what runs from this machine wrote to the target, or are
   * still writing, that it has not counted yet, taken off what is left as the
   * gates of the other modules take it: absent when nothing is.
   */
  uncountedWrites?: UncountedWrites;
  /**
   * Of `remainingMB`, what the gate keeps for its rounding, which the target
   * says to the MB: only when that alone refused the load.
   */
  roundingMB?: number;
  /** Set when the figures are a pilot's, of its root folder alone: its refusal names no pilot. */
  pilot?: true;
  refusal?: { code: string; message: string };
}

/**
 * How each record a declared default fills gets a value of its own: `token`,
 * the value carries `{n}` or `{referenceId}`, replaced per record; `unique`,
 * the target keeps the field unique, and the record's rank is appended;
 * `name`, the field is the object's name — which the target, or a package of
 * its, may hold unique where its describe does not say so — and the rank is
 * appended.
 */
export type FrozenDefaultPerRecord = 'token' | 'unique' | 'name';

/**
 * Load/verify phases surfaced in progress events. `mapping` reads what earlier
 * loads wrote, from the sas, and `pilot` selects a pilot's root folder, both
 * between the entry guards and what the load reuses. `catalog` looks up what
 * the target already holds of the catalog — the standard price book, the
 * selling models and their options — after what a reload reuses and before
 * the alignment.
 */
export type FrozenLoadPhase =
  | 'guards'
  | 'mapping'
  | 'pilot'
  | 'reload'
  | 'catalog'
  | 'align'
  | 'placeholders'
  | 'insert'
  | 'pass2'
  | 'personcontact'
  | 'persist'
  | 'done'
  | 'verify';

/** Progress event pushed during load and verification. */
export interface FrozenLoadProgress {
  phase: FrozenLoadPhase;
  objectName?: string;
  /**
   * `stopped` ends an object a cancel stopped while it was written: some of
   * its rows may be in the target, the others were never sent, and its line
   * says how many. It ended `done` before, and read as written whole beside
   * the objects that were. One the target refused a row of ends `error`. It
   * ends a reload's purge, the placeholders, or a pass after the inserts,
   * that the cancel cut short too, their line saying what the cancel kept
   * back of them. `error` ends a purge the target refused records of, and an
   * object, a purge, the placeholders or a pass a write of its own threw at,
   * its line saying what the failure kept back of it, and why; and a check
   * before the first write — the entry guards, the mapping, the root folder,
   * what a reload reuses, the catalog, the alignment, the required fields —
   * that refused the load or threw, saying why.
   */
  status: 'started' | 'done' | 'error' | 'stopped';
  /** Progress percentage (0-100). */
  progress: number;
  message: string;
}

/** One post-load verification check outcome. */
export interface FrozenPostLoadCheck {
  name: 'stability' | 'counts' | 'load' | 'orphans' | 'personcontact' | 'presence';
  passed: boolean;
  /**
   * Set on a check that was not made, `detail` saying why: it neither passed
   * nor failed, and its `passed`, left true for a reader that does not know
   * this, says nothing. Read it first.
   */
  notChecked?: true;
  detail: string;
}

/**
 * Final post-load verdict: `partial` when the load wrote part of the dataset —
 * records of an object refused or held back, none of an object whole, or
 * lookups left empty for a parent it did not load — and nothing else is amiss.
 * It is of the checks made: `passed` with one of them `notChecked`
 * (`checksNotMade`) is said not fully checked, never passed.
 */
export interface FrozenVerifyVerdict {
  status: 'passed' | 'partial' | 'failed' | 'unstable';
  checks: FrozenPostLoadCheck[];
  /** Measurements taken (2 identical snapshots stop the loop early). */
  attempts: number;
  measuredAt: string;
  /** The dataset's manifest, once the verdict is written into it. */
  manifestPath?: string;
  /**
   * Why the verdict could not be written into the dataset's manifest — a
   * folder that is read only, a full disk —, as the disk said it. The verdict
   * holds all the same.
   */
  manifestNotWritten?: string;
  /**
   * Per object of the counting contract, what the verification found of it.
   * Absent from verdicts given before they were kept per object.
   */
  objects?: FrozenObjectVerdict[];
}

/**
 * What a verification found of one object, among the records the load wrote:
 * `passed` when the org holds every record of it the load says it wrote, the
 * load wrote every record of it it had to, and none of them is an orphan on a
 * mandatory lookup or misses its presence key.
 */
export interface FrozenObjectVerdict {
  objectApiName: string;
  status: 'passed' | 'failed';
  /** Records the counting contract says the load wrote. */
  expected: number;
  /** Of those, the records the org holds. */
  found: number;
  /** Records the load had to write and did not: refused, or held back for a parent refused. */
  notLoaded: number;
  /** Orphans found on its mandatory lookups, at most the sample each lookup reads. */
  orphans: number;
  /** Presence keys of its records the org does not hold. */
  missingKeys: number;
  /** Person accounts not holding the contact the load linked: Account only. */
  personContactsUnlinked?: number;
}

/**
 * What a removal of one load would leave of an object's records, by what its
 * question has ticked: each tick takes its own part of them, and none takes a
 * record the user may not delete or see.
 */
export interface FrozenLeftObject {
  objectApiName: string;
  /** With nothing ticked, as the question opens. */
  count: number;
  /** With the sweep, which takes first what the target's automation made under them. */
  withSweep: number;
  /** With what changed since the load, and what was added under them, included. */
  withChanged: number;
  /** With both. */
  withBoth: number;
}

/**
 * What a removal of one load would leave in the org, per object: carried by
 * the refusal of a reload that replaces the load (`REPLACE_LEAVES_RECORDS`).
 */
export interface FrozenLoadLeaves {
  /** The load, by when it ended, as `FrozenLoadRecordsInfo` names it. */
  loadedAt: string;
  objects: FrozenLeftObject[];
}

/**
 * What the sas mapping says of the records of the load that wrote it, for
 * their removal: counts only — the ids stay in the sas.
 */
export interface FrozenLoadRecordsInfo {
  /** The registered org the load wrote to. */
  orgId: string;
  /** When the load wrote its last record, ISO 8601: which load this is. */
  loadedAt: string;
  /**
   * Per object, the records the load created — inserted, or a technical
   * placeholder — that a removal would take, the object it wrote last first:
   * once a removal left some in the org, those. Empty when it created none,
   * when the mapping does not say, and once a removal took them all.
   */
  created: Array<{ objectApiName: string; count: number }>;
  /**
   * Records the load linked to or reused — the standard price book, a selling
   * model the target held, a record a reload found by its identity keys —
   * which a removal leaves where they are.
   */
  linked: number;
  /**
   * Whether the mapping says which records the load created. One written
   * before loads kept it cannot tell them from the records the load linked,
   * and its records cannot be removed from here.
   */
  recorded: boolean;
  /**
   * Set once a removal of the load's records deleted some, or found some
   * gone, cancelled or not. `created` then counts what it left in the org, if
   * any.
   */
  removed?: ForgeUndoMark;
  /**
   * Set when this is a load before the last one, whose records the loads
   * after it left in the org — a load without Reload purges nothing, and the
   * target can refuse part of a purge — once the last load's records all went,
   * or when it created none: its removal comes next.
   */
  earlier?: true;
  /**
   * Per object, records the load created that no removal takes: the platform
   * does not delete them — business hours. Not in `created`; absent when the
   * load created none.
   */
  keptByThePlatform?: Array<{ objectApiName: string; count: number }>;
  /**
   * The call the load was killed during that nothing settled yet: the target
   * may hold up to `rows` records of it that no file names, and no load of
   * the sas into the org writes while it stays open. `datable` while
   * something dates the call's window — records the load still names, the
   * dates kept of those a removal took, or the org's clock read before the
   * call went —: a removal with its sweep then settles it once nothing of
   * it is left there; otherwise only the person's word does
   * (`frozen:remove:accept-call`). Or a call that broke once it was out, or a Bulk API job of the load
   * no answer came for, the load ended or not. Absent when every call of the
   * load answered, or is settled.
   */
  inFlightCall?: FrozenLoadCallInfo;
  /** The load's other calls no answer came for that nothing settled yet, when it left several. */
  otherCalls?: FrozenLoadCallInfo[];
  /**
   * Set for a load listed beside the one a removal takes next, for its calls
   * alone: none of its records is left to remove, and every load of the sas
   * into the org is refused while one of them stays open.
   */
  forItsCall?: true;
}

/** A call of a load no answer came for, as the panel names it: see `FrozenLoadRecordsInfo.inFlightCall`. */
export interface FrozenLoadCallInfo {
  objectApiName: string;
  rows: number;
  /** When it went, by this machine's clock, ISO 8601: what the word that settles it names. */
  at: string;
  /** Whether something dates its window, and it went by REST: a sweep can settle it. */
  datable: boolean;
  /**
   * Set for a call of more rows than a REST call carries, of a load that did
   * not keep the ids of its Bulk API jobs: it may have gone as one, which the
   * org runs on to its end and nothing names by its id, and which no sweep
   * settles.
   */
  job?: true;
  /**
   * The Bulk API job the call is, by its id: read back by it as the load is
   * removed, or as the data is loaded again, what it created then goes with
   * the load.
   */
  jobId?: string;
  /** Set for a call that broke once it was out: the load went on, or ended, after it. */
  broke?: true;
}

/** Such a call that a sweep settles, while the org may still be running it. */
export interface FrozenCallRunning extends FrozenLoadCallInfo {
  /** From when it can no longer be, ISO 8601: the removal's sweep settles it from then on. */
  retryAt: string;
}

/** Why such a call stays named after the removal of its load: a run's reasons, and a load's own. */
export type FrozenCallStaysWhy =
  | CallStaysWhy
  /** The load's records could not be read from the sas (`said`). */
  | { code: 'recordsUnread'; said: string }
  /** It may have gone as a Bulk API job, which nothing names by its id. */
  | { code: 'mayBeJob' }
  /** It went as a Bulk API job, read back by its id. */
  | { code: 'job' }
  /** Read back by its id at the person's word, that job has not ended. */
  | { code: 'jobRunning' }
  /**
   * The org could not be asked about that job (`said`), which is not past the
   * time it is priced to end: the word is taken from `retryAt`, ISO 8601,
   * absent when the org's clock could not be read either.
   */
  | { code: 'jobEarly'; retryAt?: string; said: string }
  /** Settling it failed, and with what (`said`). */
  | { code: 'failed'; said: string };

/** What the sweep of a load's removal made of such a call. */
export interface FrozenLoadCallResult extends FrozenLoadCallInfo {
  settled: boolean;
  /** The line of the log, in English. */
  said: string;
  /** Why it stays named, for the page to word. Absent once settled. */
  why?: FrozenCallStaysWhy;
  /** Set when no sweep settles it, and why: the person's word does. */
  unchecked?: CallUnchecked;
  /**
   * Of a Bulk API job read back as the person gave their word on it, and that
   * had ended: how many records it created, named with the load since.
   */
  joined?: number;
}

/**
 * What removing the records a load created did, object by object — Forge's
 * removal, run on the records the load's mapping names.
 */
export interface FrozenRemovalResult {
  /** How the removal ended. */
  status: ForgeUndoStatus;
  /** Whether records modified since the load, and what was added to them since, went too. */
  includeChanged: boolean;
  /** Per object, in the order they were removed: children before their parents. */
  objects: ForgeUndoObjectResult[];
  /** ISO 8601 timestamp of when the removal ended. */
  finishedAt: string;
  /**
   * Set on a removal of what an earlier removal of the load left in the org:
   * when that one ended, ISO 8601. It set out to take only those records.
   */
  leftBy?: string;
  /**
   * What the sweep asked with the removal did, before the load's records
   * went: what the target's automation created during the load, as its user.
   * Absent when none was asked.
   */
  sweep?: ForgeSweepResult;
  /**
   * What that sweep did for each other load the mapping records whose records
   * all went — a load a reload replaced, kept for what its sweep left — swept
   * with this one, as a reload sweeps every load it replaces: what the
   * reload's sweep left of a load was reached by no removal, and stayed in the
   * org. Absent when none was swept so.
   */
  otherLoadSweeps?: FrozenReloadSweep[];
  /**
   * The names of the users `redatedByAutomation` names, in `objects` and in
   * `sweep`, by Id: a user the org did not name is left out. Absent when none
   * is named.
   */
  userNames?: Record<string, string>;
  /**
   * Per object, records the load created that the removal kept, never sent to
   * be deleted: the platform does not delete them — business hours. Absent
   * when the load created none.
   */
  keptByThePlatform?: Array<{ objectApiName: string; count: number }>;
  /** What the removal muted of the target's automation, when it was asked to. */
  mutedAutomation?: MutedAutomation;
  /**
   * Of a load killed during a call nothing settled, what the removal's sweep
   * made of the call: settled once it looked through the call's window on
   * its object and nothing of it is left there, the org's clock set against
   * the load's records; named still otherwise, `said` saying why and what
   * takes it, and `why` the same for the page to word. Of several, one left
   * named first. Absent for a load every call of which answered, or a removal
   * asked without its sweep.
   */
  inFlightCall?: FrozenLoadCallResult;
  /** What that sweep made of the load's other calls no answer came for, when it left several. */
  otherCalls?: FrozenLoadCallResult[];
}

/**
 * What a removal would do with one object's records, read before its first
 * write: Forge's removal preview (`RunRemovalOptions.previewOnly`). `toDelete`,
 * `alreadyGone`, `keptChanged`, `keptDependents`, `undeletable`, `notVisible`
 * and `unread` add up to `planned`.
 */
export interface FrozenRemovalPreviewObject {
  objectApiName: string;
  /** The load's records of the object a removal sets out to take. */
  planned: number;
  /** In the org, and sent: the org may still refuse some. */
  toDelete: number;
  /** Found deleted: gone, as a removal counts them. */
  alreadyGone: number;
  /** In the org and modified since the load, by anyone. */
  changedSince: number;
  /** Of those, the ones a removal keeps: all of them, unless changed records are included. */
  keptChanged: number;
  /** Of `keptChanged`, as the removal counts them: see `ForgeUndoObjectResult.keptChangedDuring`. Absent when none. */
  keptChangedDuring?: number;
  /** Of `keptChanged` too: see `ForgeUndoObjectResult.keptRedated`. Absent when none. */
  keptRedated?: number;
  /** As the removal counts them: see `ForgeUndoObjectResult.redatedByAutomation`. Absent when none. */
  redatedByAutomation?: ForgeRedatedByAutomation;
  /**
   * Kept for records that stay and hang from them, and what else a removal
   * says of those it sends and keeps: see `ForgeUndoObjectResult`. Each
   * absent when none.
   */
  keptDependents?: number;
  heldBy?: string[];
  heldUnread?: number;
  heldByAutomation?: number;
  heldByRefused?: number;
  refusedHolders?: string[];
  cameAlong?: { count: number; objects: string[] };
  tookAlong?: { count: number; objects: string[] };
  takenUnderKept?: { count: number; objects: string[] };
  /** Who last modified the records changed since, by user Id: how many each. */
  changedBy: Record<string, number>;
  /** Of an object the user the removal runs as may not delete: left, never sent. */
  undeletable: number;
  /** Found neither in the org nor in its recycle bin: never counted as removed. */
  notVisible: number;
  /** Of an object the removal could not read: none of them would be sent. */
  unread: number;
  /** Why records stay, or could not be told, in the org's words where it gave them. */
  reasons: string[];
}

/**
 * What a removal of the load would do, read before its first write and
 * nothing written (`frozen:remove:preview`): counts and names only — no
 * record id but the users' who changed records since.
 */
export interface FrozenRemovalPreview {
  /** When the load wrote its last record: which load. */
  loadedAt: string;
  /** Whether records modified since the load would go too. */
  includeChanged: boolean;
  /** The load's records a removal sets out to take. */
  planned: number;
  /** Per object, in the order a removal takes them: children before their parents. */
  objects: FrozenRemovalPreviewObject[];
  /** The names of the users `changedBy` and `redatedByAutomation` name, by user Id, where the org said them. */
  userNames: Record<string, string>;
  /** Set when an earlier removal left these records: when it ended. */
  leftBy?: string;
  /** Records the load created that no removal takes: the platform deletes none of them. */
  keptByThePlatform?: Array<{ objectApiName: string; count: number }>;
  /**
   * How the sweep asked with it would end, what the removal keeps of the load
   * known: the list of that sweep, read alone, takes it that all goes. Absent
   * without a sweep.
   */
  sweepEnd?: ForgeSweepWouldEnd;
  /**
   * Set when a removal run now would leave open a call of the load no answer
   * came for, and end partial for it: asked without its sweep, which settles
   * one, or with a sweep that would leave something of the call. A Bulk API job
   * counts for none: the removal reads it back by its id first.
   */
  leavesCallOpen?: true;
  /**
   * What the sweep asked with the removal would make of those calls, as
   * `FrozenRemovalResult` says it of a sweep that ran. Absent without a sweep.
   */
  inFlightCall?: FrozenLoadCallResult;
  otherCalls?: FrozenLoadCallResult[];
  /** What a removal run now would be refused for, each in its own words. */
  refusals: string[];
  /**
   * The code a removal is refused with for each of `refusals`, in their
   * order: the words alone, a pipeline could not tell one from another.
   */
  refusalCodes?: string[];
}

/** The verdict of the last verification of a load into a target org. */
export interface FrozenLastVerifyInfo {
  /** The registered org the verified load wrote to. */
  orgId: string;
  status: FrozenVerifyVerdict['status'];
  /** When the verification measured the org, ISO 8601. */
  measuredAt: string;
  /** Set when a check of it was not made: its `passed` is then said not fully checked. */
  notChecked?: true;
  /**
   * When a removal last took records of the load it verified, ISO 8601: the
   * verdict then says nothing of the org any more. Absent while no removal
   * reached that load.
   */
  loadRemovedAt?: string;
  /**
   * When another load into the org began, ISO 8601, which left the verified
   * one without some or all of its records, or found it already without: the
   * verdict says nothing of the org any more either, and no other was given
   * since. Absent while the load verified is as it was.
   */
  loadedSince?: string;
}

/**
 * The newest load into an org that stopped before its end — its window or
 * its process killed, or its journal refused by the disk —, as the sas of this machine still tells it, read
 * without asking the org. Told until a load, or a removal of it, writes the
 * mapping again, and as long as the call it was killed during stays open.
 */
export interface FrozenLoadCutShort {
  /** The registered org the load wrote to. */
  orgId: string;
  /** When the load began, on this machine's clock, ISO 8601. */
  startedAt: string;
  /** The load as `loadRecords` names it, one that stopped before it named a record included. */
  loadedAt?: string;
  /** The call it was killed during, that nothing settled yet. */
  call?: { objectApiName: string; rows: number };
  /**
   * Set for a load its own journal stopped, as the audit trail says it: the
   * disk took no more lines of it, and nobody closed its window.
   */
  stoppedByFile?: true;
}

/**
 * The pseudonymization rules file an extraction reads, as `frozen:status`
 * finds it where the saved configuration points (`rulesFilePath`), else
 * `rules.json` in the sas. An extraction is refused without it, and nothing
 * on the page said where it goes or what it holds.
 */
export interface FrozenRulesFileInfo {
  /** The absolute path the extraction reads. */
  path: string;
  /** Whether a file is there. */
  found: boolean;
  /** Its `rulesVersion`, when it is a valid rules file. */
  rulesVersion?: string;
  /** How many fields it gives a rule, when it is a valid rules file. */
  ruleCount?: number;
  /**
   * How many keeps a draft proposed that no one approved yet: cleared by an
   * extraction until approved. Absent when none is.
   */
  pendingKeep?: number;
  /** Its rules by object, when it is a valid rules file that holds any. */
  review?: FrozenRulesReviewObject[];
  /** Why the file there is no valid rules file: it cannot be read, or is no JSON rules file. */
  invalid?: string;
}

/**
 * Why a rules file drafted from the org gave a field its rule (its `basis`):
 * the org classifies it, the personal data detector names it, it is a part
 * of an address — the three that say a field is personal —, it holds a
 * company's name, it is free text (redacted), a value of the schema's type
 * (keeping it is proposed), or anything else (cleared).
 */
export type FrozenRuleBasis =
  | 'classification'
  | 'detector'
  | 'address'
  | 'company'
  | 'text'
  | 'value'
  | 'other';

/** One rule of the rules file, as its review lists it. */
export interface FrozenRuleReviewRow {
  /** The field's API name. */
  field: string;
  /** Its generator, as the file names it. */
  generator: string;
  /**
   * `approved`: a keep someone approved; `proposed`: a keep a draft proposed,
   * the field cleared until someone approves it; `ruled`: any other rule.
   */
  status: 'approved' | 'proposed' | 'ruled';
  /** Why a draft gave the rule; absent from a rule written by hand. */
  basis?: FrozenRuleBasis;
  /** Who approved a keep, and when (ISO 8601), when it was approved from the panel or the command line. */
  approvedBy?: string;
  approvedAt?: string;
}

/** The rules a rules file gives the fields of one object. */
export interface FrozenRulesReviewObject {
  objectApiName: string;
  /** By field, sorted. */
  rules: FrozenRuleReviewRow[];
}

/** An object a draft could not read all of, and the org's answer. */
export interface FrozenRulesUnreadObject {
  objectApiName: string;
  message: string;
}

/**
 * What a draft of the rules drawn from the org wrote (`frozen:rules:draft`).
 * Names and counts only: nothing of what the records hold is read.
 */
export interface FrozenRulesDraftResult {
  /** The rules file written. */
  rulesPath: string;
  /** The version it carries now. */
  rulesVersion: string;
  /** Whether there was no file: it starts at 1.0.0. */
  created: boolean;
  /** The objects of the selection's graph the draft read. */
  objects: number;
  /** How many rules it added, by why it gave them. */
  addedByBasis: Partial<Record<FrozenRuleBasis, number>>;
  /** The fields it proposed keeping, `Object.Field`, sorted: cleared until approved. */
  proposedKeep: string[];
  /** How many fields the file already ruled, left as declared. */
  alreadyRuled: number;
  /**
   * The fields the file keeps in clear text that the org classifies, the
   * detector names or that are parts of an address, `Object.Field`, sorted:
   * named, not changed.
   */
  keptButPersonal: string[];
  /**
   * The objects an admin added whose records are people by their own fields, a
   * first or last name, a birthdate, a private email or phone, and to whose
   * `Name` the draft gave a rule: a person's whole name. Absent when there is
   * none.
   */
  personObjects?: string[];
  /** The objects the org would not describe or classify: drafted from what was read. */
  unread: FrozenRulesUnreadObject[];
  /** Tooling requests its read of the classification sent. */
  toolingRequests: number;
}

/** What an approval of proposed keeps wrote (`frozen:rules:approve`). */
export interface FrozenRulesApproveResult {
  rulesPath: string;
  /** The version the file carries now. */
  rulesVersion: string;
  /** Who approved, as the file now says, and when (ISO 8601). */
  approvedBy: string;
  approvedAt: string;
  /** The fields now kept, `Object.Field`, sorted. */
  approved: string[];
  /** Left proposed: the org now classifies them, or the detector names them. */
  personal: string[];
  /** Left proposed: the org would not say how it classifies their object, or describe it. */
  unread: string[];
  /** Left proposed: the org's reading no longer proposes keeping them. */
  notProposed: string[];
  /** Named, but holding no keep proposed: left as they are. */
  notPending: string[];
}

/** Module status snapshot returned by `frozen:status`. */
export interface FrozenStatusInfo {
  /** True when a project config is persisted. */
  configured: boolean;
  /** Resolved sas directory (outside the repo). */
  sasDir: string;
  /** Resolved dataset directory. */
  datasetDir: string;
  /**
   * Salt presence + fingerprint (never the salt itself), and where it is kept:
   * VS Code's secret storage, made on the first extraction; the
   * `SANDFORGE_FROZEN_SALT` environment variable, which wins where it is set;
   * a file, on the command line, or the one the command lines given none keep
   * on the machine. Absent before the first extraction.
   */
  salt: {
    present: boolean;
    fingerprint?: string;
    source?: 'environment' | 'secretStorage' | 'file' | 'machine';
  };
  /** True when unmocked-callout detection is configured. */
  mockDetectionConfigured: boolean;
  /** Selection snapshot, when a selection.json exists in the sas. */
  selection: {
    selectedAt: string;
    rootCount: number;
    total: number;
    budgetMax: number;
  } | null;
  /** Frozen manifest, when a dataset has been written. */
  manifest: FrozenManifestInfo | null;
  /** Last load outcome, when a load ran in this workspace. */
  lastLoad: { status: string; orgId: string; at: string } | null;
  /**
   * Per target org, by its registered id, the last load recorded into it:
   * the one a verification of that org checks. An org no load went into is
   * not listed. Told only the last load, whatever its org, the page offered
   * to verify an org no load went into, and the click ended in `NO_LOAD`.
   */
  lastLoads: Array<{ status: string; orgId: string; at: string }>;
  /**
   * Per target org, by its registered id, the verdict of the last
   * verification of a load into it; an org never verified is not listed.
   * Kept as one verdict whichever org was verified, the page showed one
   * org's beside another selected as the target.
   */
  lastVerifies: FrozenLastVerifyInfo[];
  /**
   * Per target org the sas holds a mapping of, the records of the load a
   * removal takes next there — from this window or from the command line —
   * for their removal: the last load into that org, or, once its records
   * went, the newest load before it whose records are still there. Each org's
   * loads are kept apart: a load into one org leaves the loads into another
   * named. Absent when no load wrote a mapping.
   */
  loadRecords?: FrozenLoadRecordsInfo[];
  /** Per org, the newest load into it that stopped before its end; absent when none did. */
  loadsCutShort?: FrozenLoadCutShort[];
  /** The rules file an extraction would read: where it is, and what it holds. */
  rules?: FrozenRulesFileInfo;
}

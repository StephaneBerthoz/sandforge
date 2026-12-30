/**
 * Load-phase types: configuration, org-access abstractions,
 * progress events and reports for the FrozenDatasetLoader / PostLoadVerifier.
 *
 * Nothing here is client-specific: protected environments, identity keys,
 * undeletable objects, picklist rules, placeholders and mock detection are
 * ALL configuration injected by the caller (the bridge wires them from
 * settings). Org access goes through narrow interfaces so tests mock them
 * exactly like the forge/sync dep functions.
 */

import type {
  ForgeLookupsOwed,
  FrozenCallUnanswered,
  FrozenDefaultPerRecord,
  FrozenExcludedObject,
  FrozenKeysLeftEmpty,
  FrozenKeysShared,
  FrozenLeftToThePlatform,
  FrozenLoadPlanInfo,
  FrozenOthersUnderKept,
  FrozenPricesStoodFor,
  FrozenSentAgainForALock,
  FrozenUnresolvedLinkCause,
  FrozenEmailsTiedLate,
  FrozenWrittenWithoutFields,
  LinkedWithoutField,
  NumberRoom,
  RecordTypeGiven,
  SentAgainForALock,
  SyncObjectResult,
} from '@sandforge/shared';
import type { CallLine } from '../../core/engine/callLines.js';
import type { WriterCalls } from '../sync/BulkDataWriter.js';
import type { OperationOutcome } from '../sync/DataSync.js';
import type { UnmatchedWrites } from '../sync/unmatchedWrites.js';
import type { SafetyTier } from '../../core/precheck/ProductionGuard.js';
import type { WriteCondition } from '../../core/common/updateUnlessChanged.js';
import type { PersonContactLink } from './types.js';

export type { SafetyTier };

/**
 * Minimal target-org field describe consumed by the load phase, with the
 * digits a field of numbers takes: what tells a phone held as a number.
 */
export interface TargetFieldDescribe extends NumberRoom {
  name: string;
  type: string;
  /**
   * The most characters the target takes of the field, as its describe says:
   * what a value made up for it is held to. Absent for a field with none.
   */
  length?: number;
  /** Non-createable fields (formulas, system fields) are stripped at insert. */
  createable: boolean;
  nillable: boolean;
  /** Required-at-insert detection: createable && !nillable && !defaultedOnCreate. */
  defaultedOnCreate: boolean;
  /** Lookup targets — first entry is the placeholder object. */
  referenceTo?: string[];
  /** Restricted picklist: values outside the active set are rejected at insert. */
  restrictedPicklist?: boolean;
  picklistValues?: Array<{ value: string; active: boolean }>;
  /**
   * Whether an update can set the field: false for one the target takes at
   * insert or never. Absent, taken as true, and the target says whether it
   * takes the update.
   */
  updateable?: boolean;
  /** Whether the target keeps the field's values unique, as its describe says. */
  unique?: boolean;
  /** Set on an External ID, which a write may find records by. */
  externalId?: boolean;
  /** Whether the field is the object's name, as its describe says. */
  nameField?: boolean;
  /** The compound the field is a part of, `BillingAddress` of `BillingCity`. */
  compoundFieldName?: string;
  /** A checkbox's label, by which a replay that masks tells one that is about a person. */
  label?: string;
  /**
   * The lookup filter of a reference field, as its describe gives it
   * (`filteredLookupInfo`), `optional` when the filter itself is: read as
   * Forge's pre-flight reads it. Absent for a field with none.
   */
  lookupFilter?: { optional: boolean };
}

/** Minimal target-org object describe consumed by the load phase. */
export interface TargetObjectDescribe {
  name: string;
  /**
   * Whether the running user may insert records of the object. False for one
   * the target keeps to itself — an error log of its pricing runs — or keeps
   * from that user; absent, taken as true.
   */
  createable?: boolean;
  fields: TargetFieldDescribe[];
  /**
   * The relationships the target deletes along with a record of the object,
   * as its describe lists them (`childRelationships`, `cascadeDelete`): the
   * object and lookup of each record that goes with it. Its fields do not
   * say it — a contact's account is a lookup there, and goes with the
   * account. Absent when the describe was not asked for them.
   */
  cascadeChildren?: Array<{ childSObject: string; field: string }>;
  /**
   * The relationships over which the target refuses the delete of a record of
   * the object (`restrictedDelete`): an asset a case names. Absent as
   * {@link cascadeChildren} is.
   */
  restrictingChildren?: Array<{ childSObject: string; field: string }>;
  /**
   * Record types as the running user sees them. `available` is false for one
   * that exists and is active but is not assigned to that user — it resolves
   * by DeveloperName and is then refused at insert. The rest of what the
   * describe says of each tells what the target gives a record sent without
   * one (`recordTypeGivenOf`).
   */
  recordTypeInfos?: Array<{
    developerName: string;
    recordTypeId: string;
    available: boolean;
    name?: string;
    active?: boolean;
    master?: boolean;
    defaultRecordTypeMapping?: boolean;
  }>;
}

/**
 * Read access to the target org. Production wiring wraps a jsforce
 * `Connection` (query / describe / `connection.request` for the UI API);
 * tests inject `vi.fn()` mocks like the forge/sync suites do.
 */
export interface TargetOrgAccess {
  /** Run a SOQL query and return its records. */
  query(orgId: string, soql: string): Promise<Array<Record<string, unknown>>>;
  /**
   * The number of rows a `SELECT COUNT() FROM …` statement counts. Its answer
   * is in the result's size, not in a row, and `COUNT(Id)` — which does come
   * back as a row — is refused by some objects: `FeedItem` "does not support
   * aggregate operator COUNT".
   */
  count(orgId: string, soql: string): Promise<number>;
  /** Describe a target object. Rejects when the object is absent. */
  describe(orgId: string, objectApiName: string): Promise<TargetObjectDescribe>;
  /**
   * The objects of the target, as it lists them, with what the ids of each
   * begin with: which one a lookup to several names. Absent, that is not known.
   */
  describeGlobal?(orgId: string): Promise<unknown>;
  /**
   * UI API `picklist-values/{recordTypeId}/{field}`: the active values for
   * that (RT, field) pair — a value active globally may not be assigned to the
   * record's RecordType, which describe does not say. It does not see every
   * gap: a record type never given values of a field takes none of them, and
   * the UI API answers the field's whole value set for it. The target's
   * refusal at insert tells that one, and the loader writes the record again
   * on the declared picklist rule (`FrozenDatasetLoader.insertObject`).
   */
  picklistValues(
    orgId: string,
    objectApiName: string,
    recordTypeId: string,
    fieldApiName: string,
  ): Promise<string[]>;
  /**
   * The id of the user the session writes to the org as: what a reload's
   * purge keeps of what it left on a record is its own only when that user
   * modified the record last. Absent, it keeps none.
   */
  userId?(orgId: string): Promise<string>;
  /**
   * The currency of an org of one: which of a product's prices a load of
   * several currencies keeps. Nothing from an org of several; absent, the
   * load keeps the first live one.
   */
  currency?(orgId: string): Promise<string | undefined>;
}

/**
 * DML sink for the load phase. `BulkDataWriter` (modules/sync) adapts to
 * this interface — see BulkDmlWriterAdapter. Outcomes are input-aligned.
 */
export interface FrozenDmlWriter {
  /**
   * @param onAnswered - Told of each call of the insert as it answers — a
   *   REST batch, a Bulk API job — with the place of its first record among
   *   `records` and an outcome per record it sent, and for rows sent again
   *   out of their order the place of each (`at`): what the load keeps a
   *   batch at a time (`LoadJournal`).
   * @param onSending - Told of each call of the insert before it goes, and
   *   again before it is tried again, with how many rows it sends, and the
   *   rows themselves of a REST call: what the load
   *   writes down first, for a load killed during the call to name it. The
   *   promise it hands back is waited on, and the call goes once it settled.
   * @param onUnanswered - Told of a call whose answer may never come: the id
   *   of the Bulk API job it is, once the org opened it and before the job is
   *   closed, the promise handed back waited on; and of a REST call that broke
   *   once it was out, before its rows are answered refused.
   */
  insert(
    orgId: string,
    objectApiName: string,
    records: Array<Record<string, unknown>>,
    onAnswered?: (
      offset: number,
      outcomes: readonly OperationOutcome[],
      at?: readonly number[],
      unmatched?: UnmatchedWrites,
    ) => void,
    onSending?: (rows: number, sent?: ReadonlyArray<Record<string, unknown>>) => CallLine,
    onUnanswered?: {
      opened(rows: number, jobId: string): CallLine;
      broken(rows: number): void;
    },
  ): Promise<OperationOutcome[]>;
  /**
   * @param condition - What the records were read to hold: the org refuses alone one changed since.
   * @param calls - Told of each call of the update as it goes and as it answers.
   */
  update(
    orgId: string,
    objectApiName: string,
    records: Array<Record<string, unknown>>,
    condition?: WriteCondition,
    calls?: WriterCalls,
  ): Promise<OperationOutcome[]>;
  delete(orgId: string, objectApiName: string, recordIds: string[]): Promise<OperationOutcome[]>;
}

/**
 * Injectable detection of unmocked callouts in the target org.
 * The default implementation is {@link CustomMetadataCalloutMockDetector}
 * (see LoadGuards.ts): a custom metadata record flagging `IsMocked`.
 */
export interface CalloutMockDetector {
  /** True when every callout in the target org is mocked. */
  areCalloutsMocked(orgId: string): Promise<boolean>;
}

/** Declared rule applied when a picklist value is rejected by the target. */
export type PicklistRule = { action: 'clear' } | { action: 'replace'; value: string };

/**
 * Placeholder spec for a required lookup absent from the dataset (a
 * lookup turned required AFTER the source data was created). The loader creates ONE technical record, named and correctly
 * record-typed, and points every record lacking the lookup at it. Records
 * are never silently excluded.
 */
export interface RequiredLookupPlaceholder {
  /** Technical record name — explicit and greppable in the org. */
  name: string;
  /**
   * RecordType DeveloperName of the placeholder record (never a label):
   * `ns__DeveloperName` for a package's record type.
   */
  recordTypeDeveloperName?: string;
  /** Placeholder object override (defaults to the lookup's first referenceTo). */
  targetObjectApiName?: string;
}

/**
 * Frozen-dataset load configuration. Every list is client configuration,
 * never hard-coded.
 */
export interface FrozenLoadConfig {
  /**
   * Protected environment org IDs — the load refuses them outright (the
   * source is never a target). The manifest source org is refused too.
   */
  protectedOrgIds?: string[];
  /**
   * Identity keys per object for reload-without-refresh reuse:
   * `ObjectApiName → [field, ...]` — ExternalId, Name, or composite pairs.
   * A target record matching every key field is reused, not re-inserted.
   * An object the platform never deletes is matched on every load, by the
   * keys given here or by its own ({@link KEPT_BY_THE_PLATFORM}).
   */
  identityKeys?: Record<string, string[]>;
  /**
   * Undeletable objects (e.g. FSL ServiceResource):
   * `ObjectApiName → deactivation field` — residuals are DEACTIVATED
   * instead of deleted.
   */
  undeletableObjects?: Record<string, string>;
  /**
   * Placeholder specs keyed `Object.field` for required lookups missing from the dataset.
   * One declared for a lookup at an object `excludedObjects` names is the
   * configuration offering it: the records that leave the lookup empty are
   * pointed at the placeholder rather than left out.
   */
  requiredLookupPlaceholders?: Record<string, RequiredLookupPlaceholder>;
  /**
   * Objects the dataset leaves out by name (`FrozenProjectConfig.excludedObjects`).
   * A record whose lookup the target will not take empty names one of them
   * cannot be loaded as it is: it is left out of the load, counted and said,
   * with what cannot go in without it, unless a placeholder is declared for
   * that lookup. No placeholder is asked for such a parent.
   */
  excludedObjects?: string[];
  /**
   * Declared default values keyed `Object.field` for required scalar fields
   * missing from the dataset. A text value may carry `{n}` — the record's rank
   * among the records of its object in the dataset — or `{referenceId}`, each
   * replaced per record; one that carries neither, given for a field the
   * target keeps unique or for the object's name, gets the rank appended.
   */
  requiredFieldDefaults?: Record<string, unknown>;
  /** Picklist rules keyed `Object.field` for values rejected by the target. */
  picklistRules?: Record<string, PicklistRule>;
  /** Fallback picklist rule when no field-specific rule is declared (default: clear). */
  defaultPicklistRule?: PicklistRule;
  /**
   * Substrings marking a native duplicate-rejection error (target
   * anti-duplicate rules). Matching records are SKIPPED AND LISTED
   * (explicit degraded mode), never an opaque error.
   */
  duplicateErrorPatterns?: string[];
  /** Root object of a business folder — required for pilot mode. */
  rootObjectApiName?: string;
}

/**
 * Objects the platform never deletes, each with the fields it keeps a record
 * of unique by: the identity key a load matches it by, on every load, unless
 * `identityKeys` gives the object keys of its own.
 *
 * Business hours: the target's describe says they are not deletable, and run
 * on a client sandbox a removal and a reload's purge were refused on them; a
 * reload then sent them again, and the target refused each — "The Business
 * Hours Name is already in use". Inserted once, a record of them is in the
 * target for good: a load links it by its name, a reload's purge and a
 * removal keep it and say so. Operating hours and service territories, which
 * the describe calls deletable, go as any record does.
 */
export const KEPT_BY_THE_PLATFORM: Readonly<Record<string, readonly string[]>> = {
  BusinessHours: ['Name'],
};

/** Default duplicate-error markers (Salesforce native duplicate management). */
export const DEFAULT_DUPLICATE_ERROR_PATTERNS: readonly string[] = [
  'DUPLICATE_VALUE',
  'DUPLICATES_DETECTED',
  'duplicate value found',
];

/** Load-phase progress event — the bridge consumes these callbacks. */
export interface FrozenLoadProgressEvent {
  /**
   * The step the line belongs to. `mapping` reads what earlier loads wrote,
   * from the sas, and `pilot` selects a pilot's root folder, both between the
   * entry guards and what the load reuses. `reload` says what a reload
   * reuses, then its purge, on a line each. `catalog` looks up what the
   * target already holds of the catalog — the standard price book, the
   * selling models and their options — on every load that has some, after
   * what a reload reuses and before the alignment.
   */
  phase:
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
  /** Object concerned, when applicable. */
  objectName?: string;
  /**
   * `stopped` ends an object of the insert pass a cancel stopped while it was
   * written — before its rows went out, between two calls, or between the
   * email object's two writes: its line says how many rows the cancel kept
   * from the target. One the target refused a row of ends `error`, as it
   * would have. A reload's purge, the placeholders, and a pass after the
   * inserts, that the cancel cut short end the same way, their line saying
   * what the cancel kept back of them; a purge the target refused records of
   * ends `error`. `error` also ends an object, a purge, the placeholders or a
   * pass a write of its own threw at, its line saying what the failure kept
   * back of it, and why; and a check before the first write — the entry
   * guards, the mapping, the root folder, what a reload reuses, the catalog,
   * the alignment, the required fields — that refused the load or threw,
   * saying why.
   */
  status: 'started' | 'done' | 'error' | 'stopped';
  /** Progress percentage (0-100) within the load. */
  progress: number;
  /** Human-readable status message. */
  message: string;
}

/** A field removed during schema alignment — always listed, never silent. */
export interface FieldRemoval {
  objectApiName: string;
  field: string;
  /** `may-hold-masks`: see `SchemaAlignObjectInput.leaveOutEncrypted`. */
  reason: 'not-in-target' | 'not-createable' | 'may-hold-masks';
  /** Number of records that carried the field. */
  affectedRecords: number;
}

/** A picklist value adjusted during schema alignment — always listed. */
export interface PicklistAdjustment {
  objectApiName: string;
  field: string;
  referenceId: string;
  /** The rejected value (dataset side); empty with the scope 'empty'. */
  value: string;
  /**
   * Rule applied, as declared in the configuration; of a field the target
   * requires, which is never cleared, the replacement written instead.
   */
  rule: PicklistRule;
  /**
   * 'global': inactive in describe; 'record-type': active globally but not
   * assigned to the RT (UI API); 'empty': none held, in a field the target
   * requires.
   */
  scope: 'global' | 'record-type' | 'empty';
}

/** A required field absent from every record of the dataset. */
export interface MissingRequiredField {
  objectApiName: string;
  field: string;
  isLookup: boolean;
  referenceTo: string[];
  /**
   * Why a default must give each record a value of its own: the target keeps
   * the field unique, or it is the object's name. Absent otherwise.
   */
  distinct?: 'unique' | 'name';
  /**
   * The kind of account the field is required of — a business account's name,
   * a person account's last name (`accountKindRequiring`), or a field only a
   * person account holds: only the records of that kind are given its default. Absent for a field every record of
   * the object is required to hold.
   */
  accountKind?: 'business' | 'person';
  /**
   * The field's type as the target's describe gives it (`date`, `currency`,
   * `picklist`…), and of a picklist its active values: what a default
   * declared for it must hold. Absent where the describe names none.
   */
  fieldType?: string;
  activeValues?: string[];
}

/** Per-object alignment outcome. */
export interface SchemaAlignObjectResult {
  objectApiName: string;
  alignedRecords: Array<Record<string, unknown>>;
  removals: FieldRemoval[];
  adjustments: PicklistAdjustment[];
  missingRequired: MissingRequiredField[];
  /** Non-fatal UI API read problems (RT-gap check skipped for the field). */
  uiApiWarnings: string[];
}

/** A RecordType reference that could not be resolved in the target org. */
export interface RecordTypeIssue {
  objectApiName: string;
  referenceId: string;
  /** RecordType Name carried by the dataset. */
  recordTypeName: string;
  detail: string;
}

/** Whole-dataset alignment report. */
export interface SchemaAlignmentReport {
  objectResults: SchemaAlignObjectResult[];
  /** Objects the target lacks or takes no insert of — excluded, listed, and said by cause. */
  excludedObjects: FrozenExcludedObject[];
  removals: FieldRemoval[];
  adjustments: PicklistAdjustment[];
  /** RecordTypes dropped because they are unresolvable in the target. */
  recordTypeIssues: RecordTypeIssue[];
}

/** A placeholder record created for a required lookup. */
export interface PlaceholderCreation {
  objectApiName: string;
  field: string;
  placeholderObjectApiName: string;
  placeholderName: string;
  placeholderId: string;
  /** Number of records pointed at the placeholder. */
  affectedRecords: number;
}

/** A record skipped by the native anti-duplicate rules of the target. */
export interface SkippedDuplicate {
  objectApiName: string;
  referenceId: string;
  errors: string[];
}

/** A record whose insert/update failed for a non-duplicate reason. */
export interface FailedRecord {
  objectApiName: string;
  referenceId: string;
  errors: string[];
}

/**
 * What a load a cancel or a failure stopped once it had written still had to
 * do: the records of each object it never sent, in the order it writes them,
 * the lookups its records went in without, by field, and the statuses it had
 * still to set, by object: an order or a contract goes in as a draft, and
 * takes its own status once every object is in.
 */
export interface LoadLeft {
  records: Array<{ objectApiName: string; records: number }>;
  lookups: Array<{ objectApiName: string; field: string; records: number }>;
  statuses: Array<{ objectApiName: string; records: number }>;
}

/** Per-object load accounting (feeds the counting contract). */
export interface PerObjectLoadResult {
  objectApiName: string;
  /** Records considered for load (dataset files, pilot scope applied). */
  fromFiles: number;
  inserted: number;
  reused: number;
  skippedDuplicates: SkippedDuplicate[];
  failed: FailedRecord[];
  /**
   * Of the records inserted, those the target refused on fields it named — a
   * validation rule, or a restricted picklist refusing their value — and took
   * once written again without them, or with the value the declared picklist
   * rule gives: per field, what refused it and how many went so. Absent when
   * there were none.
   */
  writtenWithoutFields?: FrozenWrittenWithoutFields;
  /**
   * Records the load had to insert and no answer came for: its cancel came
   * while the object was written, and kept them from the target — or the
   * load failed there, at a write of the object's own that threw, or at
   * another before theirs. Absent when there was none — always, in a load
   * that ran to its end.
   */
  notInserted?: number;
  /**
   * Of the records reused, those the platform wrote itself with a record the
   * load inserted — a contact's role, written with the opportunity it went in
   * with, its relation with its own account, an email's task — and the load
   * linked to rather than sent beside them. Absent when there was none.
   */
  writtenByThePlatform?: number;
  /**
   * Of the records reused, the relations of contacts with their own accounts:
   * those the target made with a contact the load wrote are given the fields
   * they lack, and those of a contact it reused are left as they are. A field
   * the target kept out ends the load with errors. Absent when there was none.
   */
  directRelations?: SyncObjectResult['directRelations'];
  /**
   * Of the tasks the platform wrote with the load's emails, given by an update
   * what the dataset's hold: the fields some went without, how many tasks, and
   * why. One ends the load with errors. Absent when there was none.
   */
  linkedWithout?: LinkedWithoutField[];
  /** What became of the tasks of the emails the target held that the relations tie. */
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
   * lock a record their write needed, which the writer sent again on their
   * own (`OperationOutcome.lockResends`), and what became of each by its last
   * answer. Absent when none met the lock.
   */
  sentAgainForALock?: SentAgainForALock;
}

/** Purge accounting for reload mode (children before parents). */
export interface PurgeReport {
  /**
   * Deleted record count per object: a record a parent deleted a step earlier
   * took along is one of them.
   */
  deleted: Record<string, number>;
  /**
   * Per object, records earlier loads created that the target held no more
   * before the purge deleted anything. Absent when none was.
   */
  alreadyGone?: Record<string, number>;
  /** Deactivated record count per undeletable object. */
  deactivated: Record<string, number>;
  failures: Array<{ objectApiName: string; recordId: string; errors: string[] }>;
  /**
   * Per object, records a mapping written before loads kept what they created
   * names — the last load's, or one it kept — that the reload neither reused
   * nor purged: that load may have linked them rather than written them.
   * Absent when none was left.
   */
  leftUnrecorded?: Record<string, number>;
  /**
   * Per object, records earlier loads created that the reload did not find
   * again and left in place: the platform does not delete them
   * ({@link KEPT_BY_THE_PLATFORM}). Absent when none was.
   */
  keptByThePlatform?: Record<string, number>;
  /**
   * Per object, records earlier loads created that the reload left in place
   * beside the ones it inserted: records of an object it deactivates
   * (`undeletableObjects`) hang from them, which their delete would take
   * along, or be refused over. Absent when none was.
   */
  keptUnderDeactivated?: Record<string, number>;
  /**
   * Of the records that hang from those of `keptUnderDeactivated`, the ones no
   * load of the sas wrote: someone's, or told as neither. Absent when none.
   */
  othersUnderKept?: FrozenOthersUnderKept;
}

/** What a plan of a load says beside what was read, or counts by. */
export interface LoadPlanContext extends Pick<FrozenLoadPlanInfo, 'orgId' | 'mode' | 'plannedAt'> {
  undeletableObjects: Readonly<Record<string, string>>;
  requiredFieldDefaults: Readonly<Record<string, unknown>>;
  excludedObjects?: readonly string[];
  /** The currency the platform makes a contact's relation in, when one is loaded. */
  relationCurrency?: string;
  /** The records as the load would send them (`recordsAsSent`), where they are known: read of the load otherwise. */
  sent?: ReadonlyMap<
    string,
    ReadonlyArray<{ referenceId: string; fields: Record<string, unknown> }>
  >;
  /** How many of its prices would go in at the amount of the target's standard one. */
  pricesAtStandard?: number;
}

/** Final load report — every exclusion/adjustment is listed here. */
export interface FrozenLoadReport {
  status: 'completed' | 'completed-with-errors';
  orgId: string;
  mode: { pilot: boolean; reload: boolean };
  startedAt: string;
  durationMs: number;
  alignment: SchemaAlignmentReport;
  placeholders: PlaceholderCreation[];
  /** Declared scalar defaults applied to required fields missing from the dataset. */
  requiredDefaults: Array<{
    objectApiName: string;
    field: string;
    /** The value declared: each record's own, when `perRecord` says so, is built from it. */
    value: unknown;
    affectedRecords: number;
    /** How each record got a value of its own. Absent when each got the value declared. */
    perRecord?: FrozenDefaultPerRecord;
  }>;
  perObject: PerObjectLoadResult[];
  /**
   * Per object, the updates — of pass 2, of the statuses, of what the
   * platform wrote, of a reload's purge — and the purge's deletes the target
   * refused because it could not lock a record their write needed, which the
   * writer sent again on their own (`OperationOutcome.lockResends`), and what
   * became of them, in the order the load met them: see `LockResentWrites`.
   * Those of the inserts are on `perObject`. Absent when none met the lock.
   */
  sentAgainForALock?: FrozenSentAgainForALock[];
  /**
   * The fields the load sets once its records are in — a link, a status, the
   * role of a contact — that someone set to another value meanwhile: left as
   * they are, the first records of each named. Absent when there are none.
   */
  valuesSetSince?: ForgeLookupsOwed[];
  /**
   * The calls that create records no answer came for, whose rows are counted
   * refused: the target may hold them. Absent when each was answered.
   */
  mayHaveBeenWritten?: FrozenCallUnanswered[];
  /** Cycle-FK pass 2: resolved vs unresolved targeted updates. `referenceId`
   *  carries the child referenceId, or the real ID when the update failed. */
  pass2: {
    resolved: number;
    unresolved: Array<{
      objectApiName: string;
      referenceId: string;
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
   * neither way — its account not loaded, or its own insert refused.
   */
  personContact: {
    restored: number;
    sent: Array<PersonContactLink & { detail: string }>;
    unresolved: Array<PersonContactLink & { cause: FrozenUnresolvedLinkCause; detail: string }>;
  };
  /**
   * Statuses the platform would not take at insert — an activated order is
   * created as a draft — applied once the record's children were in.
   */
  statuses: {
    restored: number;
    refused: Array<{ objectApiName: string; referenceId: string; status: string; detail: string }>;
  };
  purge: PurgeReport;
  /**
   * Records the dataset carries and the load left out, by object: the
   * platform writes them itself and refuses one from a copy — a tracked
   * change — or they cannot go in without one it does. Absent when none was.
   */
  leftToThePlatform?: FrozenLeftToThePlatform[];
  /**
   * Records the dataset carries and the load left out, by object, because the
   * dataset does not carry a feed item's type — a dataset extracted before
   * 1.38.2, whose rules cleared it — or they cannot go in without such a feed
   * item. Extracted again, the dataset loads them. Absent when none was.
   */
  untypedFeedItems?: FrozenLeftToThePlatform[];
  /**
   * Records the dataset carries and the load left out, by object, because a
   * lookup the target will not take empty names an object `excludedObjects`
   * leaves out, and no placeholder is declared for it — or they cannot go in
   * without such a record. Absent when none was.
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
   * with a record the target holds, which held fewer records of that key.
   * Absent when none was.
   */
  keysShared?: FrozenKeysShared[];
  /**
   * The prices the load left out because the target, which has one currency,
   * takes one per product in a price book: what names one is written with the
   * price kept. Absent when it sent every price.
   */
  pricesStoodFor?: FrozenPricesStoodFor[];
  /**
   * Per object, the record type the target gave the records the load created
   * without one, as read back. Absent when there was nothing to say.
   */
  recordTypesGiven?: RecordTypeGiven[];
  /** The user the load wrote as, by Salesforce id. Absent when the target did not say. */
  runUserId?: string;
  /** Sas path of the persisted referenceId→Id mapping. */
  mappingPath: string;
  /** Sas path of the counting contract consumed by the PostLoadVerifier. */
  contractPath: string;
}

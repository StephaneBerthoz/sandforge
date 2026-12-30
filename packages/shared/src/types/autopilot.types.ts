/**
 * Autopilot types for zero-config sandbox seeding.
 * Covers dependency graph, execution plan, PII detection, and anonymization.
 */

import type {
  ISODateString,
  ApiName,
  ComplianceFrameworkType,
  AnonymizationMethod,
  BaseAnonymizationRule,
  CurrencyReplaced,
  PriceCurrencySettled,
  RecordTypeGiven,
  SentAgainForALock,
  StorageFitBudget,
} from './common.types.js';
import type { ForgePicklistValuesChanged } from './forge.types.js';
import type { SyncWrittenWithoutFields } from './sync.types.js';

/** Status of an autopilot node during execution */
export type AutopilotNodeStatus =
  | 'pending'
  | 'queued'
  | 'extracting'
  | 'anonymizing'
  | 'loading'
  | 'completed'
  | 'failed'
  | 'skipped';

/**
 * How a run ended: a failure when it died or wrote and linked none of what it
 * was sent; partial when it wrote some of it and not all it set out to do, or
 * was stopped, however much it wrote.
 */
export type AutopilotRunStatus = 'success' | 'partial' | 'failure';

/** Relationship type between Salesforce objects */
export type RelationshipType = 'lookup' | 'master_detail' | 'hierarchical' | 'polymorphic';

/** A node in the autopilot dependency graph representing a Salesforce object */
export interface AutopilotNode {
  /** Salesforce object API name */
  readonly objectApiName: ApiName;
  /** Number of records to transfer */
  recordCount: number;
  /** Estimated API calls for this object */
  estimatedApiCalls: number;
  /** PII fields detected by AI scan */
  piiFields: PIIFieldDetection[];
  /** Anonymization rules to apply */
  anonymizationRules: AutopilotAnonymizationRule[];
  /** Current execution status */
  status: AutopilotNodeStatus;
  /** Execution progress (0-100) */
  progress: number;
  /** Topological insertion order */
  insertOrder: number;
  /** Depth level in the dependency graph (for layout) */
  level: number;
  /** Number of successfully inserted records */
  successCount: number;
  /** Number of failed records */
  failureCount: number;
  /** Errors encountered during execution */
  errors: string[];
  /** Elapsed time in milliseconds */
  elapsedMs: number;
  /** API calls consumed */
  apiCallsUsed: number;
  /** Records the target already held, linked to instead of written. */
  linkedCount?: number;
  /** Set when an insert call lost its answer: the target may hold records no count here holds. */
  mayHaveWritten?: true;
  /** Why the target refused records, by status code and fields. */
  refusals?: AutopilotRefusal[];
  /**
   * Records born a draft that were given back their status once their
   * children were in — an order is inserted as a draft and activated after
   * its products.
   */
  statusesApplied?: number;
  /** Why a status could not be given back: those records stay drafts. */
  statusRefusals?: AutopilotRefusal[];
  /** Records given, once what they point at was in, the lookups they went in without. */
  lookupsFilled?: number;
  /**
   * Why the others were not: those records stand in the target without their
   * link. Each entry's `fields` are the lookups they keep empty.
   */
  lookupRefusals?: AutopilotRefusal[];
  /**
   * Records read and never sent: the platform writes them itself and refuses
   * one from a copy — a tracked change — or they cannot go in without one it
   * does. Neither written nor failed.
   */
  leftToThePlatform?: number;
  /**
   * Of `leftToThePlatform`, the relations of emails tied to nobody: no match
   * was found in the target for the contact, the lead or the user each names.
   */
  emailRelationsUntied?: number;
  /**
   * The relations of emails not written for want of an address: the email in
   * the target does not hold theirs, and Salesforce takes no new one on an
   * email already saved. Beside `leftToThePlatform`, which does not count
   * them: the platform writes none of them.
   */
  emailRelationsWithoutAddress?: number;
  /**
   * Records not written, each naming a user in a lookup it may not leave
   * empty, as an event's relation to a user it invites does: Autopilot copies
   * no user. Beside `leftToThePlatform`, which does not count them.
   */
  namingUsers?: number;
  /**
   * The records written in another currency than they were read in — the
   * target does not hold theirs active, or their parent went in another —
   * and what became of their amounts.
   */
  currenciesReplaced?: CurrencyReplaced[];
  /**
   * Of the prices, those read in a currency the target does not hold active,
   * and how each went: linked to the source's own price of the same product
   * and book in the currency written, or written in it.
   */
  pricesSettled?: PriceCurrencySettled[];
  /**
   * Of the order products written, those that went without the list price
   * read, and take the amount of the price they point to.
   */
  listPricesLeftOut?: number;
  /**
   * Of the prices written, those that use the standard price and went in at the
   * amount the target holds it at, not the one read.
   */
  pricesAtStandard?: number;
  /**
   * The picklist values the target does not take, which the records written
   * went in without, or with their record type's default instead.
   */
  picklistValuesChanged?: ForgePicklistValuesChanged[];
  /**
   * Of a plan fitted to the target's storage, the records read that had come
   * to name a record the fit cut, since it chose them: held back with that
   * record, neither written nor refused.
   */
  cutSinceFit?: number;
  /**
   * The record type the target gives the records of the object the run
   * creates without one: predicted in the plan, read back once written.
   * Absent when there is nothing to say.
   */
  recordTypeGiven?: RecordTypeGiven;
  /**
   * The records the target refused for a lock and the run sent again, and
   * what became of them. Absent when none was sent again.
   */
  sentAgainForALock?: SentAgainForALock;
  /**
   * The records written without an email address the target does not take for
   * one, as read, which it refused them for; one made unreachable is said with
   * the contact points. Absent when there are none.
   */
  writtenWithoutFields?: SyncWrittenWithoutFields;
}

/**
 * Why the target refused records of one object: one entry per status code and
 * set of fields, with how many records it covers.
 *
 * The code is what a decision reads. The message comes in the running user's
 * language — a French org answers "valeur en double trouvée" where an English
 * one says "duplicate value found" — so it is kept to be shown, never matched.
 */
export interface AutopilotRefusal {
  /** Salesforce's status code, e.g. `REQUIRED_FIELD_MISSING`. */
  readonly statusCode: string;
  /** The fields the refusal named; empty when it named none. */
  readonly fields: string[];
  /** Records refused with this code on these fields. */
  readonly count: number;
  /** The first of their messages, as the target wrote it. */
  readonly message: string;
}

/** An edge in the dependency graph representing a lookup relationship */
export interface AutopilotEdge {
  /** Parent object API name */
  readonly from: ApiName;
  /** Child object API name */
  readonly to: ApiName;
  /** The lookup field API name on the child object */
  readonly fieldApiName: string;
  /** Type of relationship */
  readonly relationshipType: RelationshipType;
  /** Whether the relationship is required (master-detail) */
  readonly required: boolean;
}

/** Strategy to resolve a dependency cycle */
export type CycleResolutionStrategy = 'two_pass' | 'upsert_external_id' | 'nullable_lookup';

/** Resolution plan for a detected dependency cycle */
export interface CycleResolution {
  /** Objects involved in the cycle */
  readonly objects: ApiName[];
  /** Strategy chosen to break the cycle */
  readonly strategy: CycleResolutionStrategy;
  /** Human-readable description of the resolution */
  readonly description: string;
}

/** Statistics about the dependency graph */
export interface GraphStats {
  /** Total number of objects */
  readonly totalObjects: number;
  /** Total number of relationships */
  readonly totalRelationships: number;
  /** Number of dependency cycles detected */
  readonly cycleCount: number;
  /** Maximum depth of the graph */
  readonly maxDepth: number;
  /** Total records across all objects */
  readonly totalRecords: number;
  /** Total estimated API calls */
  readonly totalEstimatedApiCalls: number;
}

/** The complete autopilot dependency graph */
export interface AutopilotGraph {
  /** Object nodes */
  readonly nodes: AutopilotNode[];
  /** Relationship edges */
  readonly edges: AutopilotEdge[];
  /** Detected and resolved cycles */
  readonly cycles: CycleResolution[];
  /** Graph statistics */
  readonly stats: GraphStats;
}

/** A wave of objects that can be processed in parallel */
export interface ExecutionWave {
  /** Wave order (0-based) */
  readonly order: number;
  /** Objects that can be processed in parallel in this wave */
  readonly objects: ApiName[];
  /** Wave indices this wave depends on */
  readonly dependsOn: number[];
}

/** Complete execution plan generated by the autopilot */
export interface ExecutionPlan {
  /** Ordered waves of parallel-executable objects */
  readonly waves: ExecutionWave[];
  /** Total records to transfer */
  readonly totalRecords: number;
  /** Estimated duration in seconds */
  readonly estimatedDurationSec: number;
  /** Estimated total API calls */
  readonly estimatedApiCalls: number;
  /** Compliance profile applied */
  readonly complianceFramework: ComplianceFrameworkType;
  /** Summary of anonymization actions */
  readonly anonymizationSummary: AnonymizationSummary;
  /** Cycle resolutions */
  readonly cycleResolutions: CycleResolution[];
  /**
   * What the plan copies of the objects it reached and what it leaves out:
   * see {@link AutopilotPlanScope}. Absent from a plan built without a scan
   * that says.
   */
  readonly scope?: AutopilotPlanScope;
}

/**
 * Why a lookup the plan reached is left empty: the object it points at is
 * further than the walk goes (`depth`), past the most objects a plan holds
 * (`objects`), or a standard object the run was not asked to take
 * (`standard`).
 */
export type AutopilotLeftOutReason = 'depth' | 'objects' | 'standard';

/** A lookup of a planned object whose parents the plan does not copy. */
export interface AutopilotLookupLeftEmpty {
  /** The object holding the lookup. */
  readonly objectApiName: ApiName;
  /** The lookup. */
  readonly fieldApiName: string;
  /** The object it points at, which the plan leaves out. */
  readonly target: ApiName;
  readonly reason: AutopilotLeftOutReason;
  /**
   * Set when a record cannot be written without it: the platform refuses
   * those records, where an optional lookup is only left empty.
   */
  readonly required?: true;
}

/**
 * What a run under the framework `every_personal_field` is to read its texts
 * of one line for, as its plan says it before it starts. Counts, objects and
 * field names, never a value.
 */
export interface AutopilotOneLineTexts {
  /** Per object, the text fields of one line it reads, by their API names. */
  readonly shortTexts: ReadonlyArray<{ objectApiName: string; fields: string[] }>;
  /**
   * The objects whose names it reads before its first write, of the people and
   * the companies it copies, with how many records that is: none past the
   * names a run keeps.
   */
  readonly namesFrom: ReadonlyArray<{ objectApiName: string; records: number }>;
  /**
   * The requests to the source that takes, besides those of the records, at
   * most: those that read the people its records point at and it does not copy
   * are counted by the people the source holds, and by the rows that tie some
   * to those records.
   */
  readonly requests: number;
  /**
   * Set when the source did not count those rows: the requests that read the
   * people tied to a record past the first page of them are not in `requests`,
   * which is no maximum then.
   */
  readonly tiedNotCounted?: true;
  /**
   * Set when it copies more people, or more companies, over all its objects,
   * than it keeps the names of (`most`): a text may still name one of the
   * others.
   */
  readonly past?: { readonly most: number; readonly people?: true; readonly companies?: true };
  /**
   * The objects whose names it may not read, with why, as a code: a text may
   * then still name one of them, and the run ends partial. Absent when it may
   * read them all.
   */
  readonly unread?: ReadonlyArray<{ objectApiName: string; code: string }>;
}

/**
 * What a selection means: the selected objects' records, and of every other
 * object only the records they reference, read by id, as far as the bounds
 * go.
 *
 * Run for real, a plan for two objects walked every lookup of every object it
 * reached and counted their whole tables: six hundred objects, 2.6 million
 * records, a postcode table of sixty thousand rows among them — through a
 * lead's converted account, into the whole org.
 */
export interface AutopilotPlanScope {
  /** Lookups followed from a selected object, at most. */
  readonly maxDepth: number;
  /** Objects a plan holds, the selected ones included; a required parent raises it, to twice. */
  readonly maxObjects: number;
  /** The objects asked for: their records are copied whole. */
  readonly selected: ApiName[];
  /** The other objects: only the records the selection references, read by id. */
  readonly parents: Array<{ readonly objectApiName: ApiName; readonly records: number }>;
  /** Lookups left empty, and why. */
  readonly leftEmpty: AutopilotLookupLeftEmpty[];
  /**
   * Standard objects taken although standard objects were not asked for: a
   * record cannot be written without them. Each with the lookup that needs it.
   */
  readonly standardNeeded: Array<{ readonly objectApiName: ApiName; readonly neededBy: string }>;
  /**
   * Standard objects followed although standard objects were not asked for,
   * as they are by default: the account, which the selection's records
   * reference. Each with the lookups that reference it. Absent when the run
   * took standard objects, or followed none this way.
   */
  readonly followedByDefault?: Array<{
    readonly objectApiName: ApiName;
    readonly referencedBy: string[];
  }>;
  /**
   * The currencies the source holds that the target does not hold active: a
   * record in one goes in the target's corporate currency, its amounts
   * converted at the source's rates. Absent when the target holds every one,
   * or either org holds a single currency.
   */
  readonly currencies?: AutopilotCurrencyPlan;
  /**
   * The selected objects holding more records than a run copies of one — the
   * bound a read of their lookups takes, or their count where no lookup leads
   * out of the selection: the run copies the first `copied` of their records
   * by Id, those whose parents the plan holds, of `total` the source counts —
   * absent when it would not count. Absent when no object was cut so.
   */
  readonly cutShort?: Array<{
    readonly objectApiName: ApiName;
    readonly copied: number;
    readonly total?: number;
  }>;
  /**
   * Set on a plan fitted to the target's storage: what was kept of each
   * object and why the rest was cut ({@link AutopilotFitReport}). The plan
   * then reads its selected objects by the ids kept.
   */
  readonly fitted?: AutopilotFitReport;
}

/**
 * How a plan is to be fitted to the target's storage, asked by a person —
 * never done unasked: `share`, the largest share of every object that fits,
 * spread over each table's ids, children following the parents kept; `caps`,
 * at most so many records of an object, by API name, or `all` of every one;
 * both, the caps first and then the share. `withinMB`, the most MB the run
 * may write, beside what the org has left.
 */
export interface AutopilotFitMode {
  readonly share?: true;
  readonly caps?: Readonly<Record<ApiName, number>>;
  readonly all?: number;
  readonly withinMB?: number;
}

/**
 * Why records of a fitted object were cut with their parent: the lookup
 * that holds them to an object written before them, and how many it cut.
 */
export interface AutopilotFitCutWithParent {
  readonly field: string;
  readonly parent: ApiName;
  readonly count: number;
}

/** What a fit kept of one object the plan selects, of what its source holds. */
export interface AutopilotFitObject {
  readonly objectApiName: ApiName;
  readonly inSource: number;
  readonly kept: number;
  /** Records cut spread over the table: roots, or the followers a cap thinned. */
  readonly cutSpread: number;
  /** Records cut with the parent they are held to, lookup by lookup. */
  readonly cutWithParent: readonly AutopilotFitCutWithParent[];
}

/**
 * A lookup a fit leaves empty on records it keeps, and why: `selfReference`,
 * the record it names in its own object was cut (`ParentId`); `owed`, the
 * lookup of a cycle filled in after its wave, whose record was cut;
 * `onParent`, a lookup of a record read by id, which the kept records name,
 * at a record of a selected object that was cut.
 */
export interface AutopilotFitEmptied {
  readonly objectApiName: ApiName;
  readonly field: string;
  readonly count: number;
  readonly why: 'selfReference' | 'owed' | 'onParent';
}

/**
 * What held a fit: what the target has left of its storage, the bound asked
 * of the fit (`withinMB`), the day's API requests, the most records the run
 * may write (`--max-total`), the caps asked; `whole` when nothing was cut.
 */
export type AutopilotFitHeldBy =
  | 'storage'
  | 'within'
  | 'apiRequests'
  | 'maxTotal'
  | 'caps'
  | 'whole';

/** The bound the least a plan can be cut to, or its caps, stay past: what it takes, and what fits. */
export type AutopilotFitOver =
  | { readonly bound: 'storage'; readonly takesMB: number; readonly fitsMB: number }
  | { readonly bound: 'apiRequests'; readonly requests: number; readonly allowed: number }
  | { readonly bound: 'maxTotal'; readonly records: number; readonly allowed: number };

/**
 * Why a fit proposes nothing, in the figures it measured, for a page to word:
 * `sourceChanged`, the source holds what the plan did not; `capNotSelected`,
 * a cap names an object the plan does not select; `caps`, the plan stays past
 * a bound with the caps asked; `least`, past it however far it is cut;
 * `rounds`, the parents its records name came back over it at every walk.
 */
export type AutopilotCannotFit =
  | { readonly why: 'sourceChanged' | 'rounds' }
  | { readonly why: 'capNotSelected'; readonly object: ApiName }
  | { readonly why: 'caps' | 'least'; readonly over: AutopilotFitOver };

/**
 * What fitting a plan to the target's storage came to: the budget and what
 * it is drawn from, the share chosen, what each selected object kept, the
 * lookups left empty, the parents read by id for the records kept, and the
 * requests the fit read to choose them.
 */
export interface AutopilotFitReport {
  readonly mode: AutopilotFitMode;
  /** What held the fit. */
  readonly heldBy: AutopilotFitHeldBy;
  readonly budget: StorageFitBudget;
  /** The share kept, 0 < share ≤ 1; absent when caps alone fitted it. */
  readonly share?: number;
  readonly objects: readonly AutopilotFitObject[];
  readonly emptied: readonly AutopilotFitEmptied[];
  /** The other objects, read by id: the records the kept ones name. */
  readonly parents: ReadonlyArray<{ readonly objectApiName: ApiName; readonly records: number }>;
  /** Records the fitted plan writes, in all, and the MB they take. */
  readonly records: number;
  readonly estimateMB: number;
  /** Requests the fit sent the source to choose the records. */
  readonly requestsRead: number;
  /** Why no room was kept for the target's automation: it could not be read. */
  readonly automationUnread?: string;
  /** Set when the fit counted the run's mute: no room is kept for what it keeps quiet. */
  readonly countedMuted?: true;
  /** The most records the run may write that the fit was held to (`--max-total`); absent when none was. */
  readonly maxTotal?: number;
  /** Why nothing is proposed; absent when the plan was fitted, or fits as it stands. */
  readonly cannotFit?: AutopilotCannotFit;
}

/**
 * What a plan comes to against the target's data storage, read once with
 * `/limits` as the plan is made: shown before Run, with "Fit to storage…"
 * when it would be refused. `unread` when the target did not say.
 */
export interface AutopilotPlanWriteGate {
  readonly records: number;
  readonly estimateMB: number;
  readonly remainingMB?: number;
  readonly maxMB?: number;
  readonly verdict: 'fits' | 'near' | 'exceeds' | 'unread';
  /** Why the target did not say what it has left. */
  readonly unread?: string;
  /**
   * The plan's API requests against what the target has left of the day's,
   * read with its storage: refused past them, asked about near them. Absent
   * when the target did not say.
   */
  readonly apiRequests?: {
    readonly estimate: number;
    readonly remaining: number;
    readonly max: number;
    readonly verdict: 'fits' | 'near' | 'exceeds';
  };
  /**
   * The plan's reads of its source, a request for every 200 records it
   * writes, against what the source has left of the day's API requests, read
   * as the plan is made: refused past them, asked about near them, not
   * weighed when the source did not say (`unread`). And beside them, what
   * the scan and the fit read of the source to make the plan, spent before
   * any gate (`readBefore`). Absent when the plan writes no record.
   */
  readonly source?: AutopilotPlanSourceRequests;
}

/** See {@link AutopilotPlanWriteGate.source}. */
export interface AutopilotPlanSourceRequests {
  /** The source, as the run's question names it. */
  readonly org: string;
  readonly estimate: number;
  readonly verdict: 'fits' | 'near' | 'exceeds' | 'unread';
  /** What it has left of the day's requests, and their most; absent when it did not say. */
  readonly remaining?: number;
  readonly max?: number;
  /** Why it did not say; absent when it did. */
  readonly unread?: string;
  /** The requests the scan and the fit of the plan read of it; absent when none was counted. */
  readonly readBefore?: { readonly scan?: number; readonly fit?: number };
}

/**
 * An active validation rule of the target on an object a plan writes, as the
 * plan names it beside what it counts: read from the target's metadata and
 * never evaluated. The org judges each record as it goes in.
 */
export interface AutopilotValidationRule {
  readonly objectApiName: ApiName;
  /** Its name, after its package's namespace for a packaged one. */
  readonly name: string;
  /** What it says when it refuses a record, in the language of the target's user. */
  readonly message: string;
  /** The field it shows its error on; absent for the top of the page. */
  readonly field?: string;
  /**
   * The custom permissions whose holder its formula keeps out of it
   * (`NOT($Permission.X)`): empty when it names none; absent when its formula
   * was not read, so what lifts it is not known.
   */
  readonly liftedBy?: readonly string[];
  /**
   * Of `liftedBy`, those the user the run writes as holds: the rule refuses
   * none of the run's records. Absent when the user holds none of them, or
   * what they hold could not be read (`AutopilotPlanValidationRules.heldUnread`).
   */
  readonly held?: readonly string[];
  /**
   * The permission of `liftedBy` the run's mute gives the user for the run
   * alone, and the permission set it assigns that holds it. Absent when the
   * mute lifts nothing of it, or the run does not mute.
   */
  readonly liftedByMute?: { readonly permission: string; readonly permissionSet: string };
  /**
   * The same for a plan made before the choice to mute, as the panel's is:
   * what a mute of its run would give the user, and the set it would assign.
   * Absent when it would lift nothing of it, or be refused.
   */
  readonly liftedIfMuted?: { readonly permission: string; readonly permissionSet: string };
  /**
   * The email and phone fields its formula reads, by their names in the
   * target, which a run writes unreachable unless it keeps them as read: read
   * off the formula, never evaluated. Refused on one, a record goes again with
   * an address under `.test` or the number in another layout of the same
   * fictional one, then without the field unless the target requires it,
   * whatever field the rule shows its error on. Absent when it reads none.
   */
  readonly readsUnreachable?: readonly string[];
}

/**
 * What a plan says of the target's active validation rules on the objects it
 * writes: those that may refuse its inserts, each with whether the user the
 * run writes as holds what lifts it, and those left out of them.
 */
export interface AutopilotPlanValidationRules {
  /** The rules that may refuse its inserts, in the order of the plan's objects, then by name. */
  readonly rules: readonly AutopilotValidationRule[];
  /**
   * Per object, the rules whose formula holds only on a change of a record,
   * which an insert never is: left out of `rules`. The second pass updates
   * records it inserted, to fill lookups and give statuses back, and they may
   * refuse it. Absent when there are none.
   */
  readonly onChangeOnly?: ReadonlyArray<{
    readonly objectApiName: ApiName;
    readonly names: readonly string[];
  }>;
  /** Why the target would not list them: any rule it holds may refuse a record. */
  readonly unread?: string;
  /** Why what the user the run writes as holds could not be read: whether a rule is lifted for them is not known. */
  readonly heldUnread?: string;
}

/**
 * The target's active duplicate rules on the objects a plan writes, or a run
 * wrote. A rule that reports gathers the records it finds alike in a duplicate
 * record set, which stays, empty, once those records are deleted by hand.
 */
export interface AutopilotPlanDuplicateRules {
  /**
   * Each object a rule watches, with the names of its rules as Setup shows
   * them. Whether one alerts, reports or blocks is in its metadata alone,
   * which is not read. Empty when no rule watches them.
   */
  readonly objects: ReadonlyArray<{
    readonly objectApiName: string;
    readonly rules: readonly string[];
  }>;
  /** Why the target would not list them: a rule may watch any of the objects. */
  readonly unread?: string;
}

/** A field the target takes no record without, and the run does not write, or not on every record. */
export interface AutopilotRequiredField {
  readonly objectApiName: ApiName;
  readonly field: string;
  /** Its type, as the target describes it. */
  readonly type: string;
  /**
   * Why the run does not write it: the source describes no field of that name
   * to the user the run reads as (`notInSource`), the plan's framework
   * empties it (`emptied`), the records hold a value the target's list does
   * not take (`valueNotInTarget`), which goes in on none of `records`, it
   * names records that cannot be written before these, the target requiring a
   * lookup the other way too (`requiredCycle`), or the source has it too, and
   * `records` leave it empty there (`emptyInSource`), or it could not be read
   * how many do, `records` at most and maybe none (`emptyNotRead`).
   */
  readonly reason:
    | 'notInSource'
    | 'emptied'
    | 'valueNotInTarget'
    | 'requiredCycle'
    | 'emptyInSource'
    | 'emptyNotRead';
  /** The records the target refuses for want of it, at most. */
  readonly records: number;
  /** Set on a field the target asks of person accounts alone, which `records` counts. */
  readonly personAccountsOnly?: true;
}

/** Records of one object a run leaves out for a field only its target requires. */
export interface AutopilotHeldBack {
  readonly objectApiName: ApiName;
  /** How many of the plan's, at most: the run links a record the target already holds. */
  readonly records: number;
  /**
   * How many of these stay out whatever the records not read hold
   * ({@link AutopilotPlanRequiredFields.notCounted}): absent when all do.
   */
  readonly atLeast?: number;
  /**
   * The objects whose records left out they name in a lookup, which holds them
   * back; absent of the records the target refuses for a field of their own.
   */
  readonly under?: readonly ApiName[];
}

/**
 * The fields the target requires that a plan's run does not write, and the
 * records that stay out of it for them, those under a refused one included.
 */
export interface AutopilotPlanRequiredFields {
  /** The fields, in the order of the plan's objects: empty when the target asks no more. */
  readonly fields: readonly AutopilotRequiredField[];
  /** The records left out, object by object, in the order the run writes them. */
  readonly heldBack: readonly AutopilotHeldBack[];
  /** The objects the target would not describe, and why: what it requires of them is not known. */
  readonly notRead?: ReadonlyArray<{ readonly objectApiName: ApiName; readonly why: string }>;
  /**
   * The objects whose records were not read, and why: `heldBack` counts of them,
   * and of those that name one, the most that may stay out.
   */
  readonly notCounted?: ReadonlyArray<{ readonly objectApiName: ApiName; readonly why: string }>;
}

/**
 * The picklist values of a plan's records that its run does not write as read:
 * the target's lists do not take them, or the record type a record goes in
 * with does not.
 */
export interface AutopilotPlanPicklists {
  /** Per object and field, with how many records: at most, as a run links some. */
  readonly changes: readonly ForgePicklistValuesChanged[];
  /** The objects of which that is not told, and why: their records were not read. */
  readonly notRead?: ReadonlyArray<{ readonly objectApiName: ApiName; readonly why: string }>;
}

/** What a plan says of the currencies the target does not hold active. */
export interface AutopilotCurrencyPlan {
  /** The currencies, sorted. */
  readonly notInTarget: string[];
  /** The target's corporate currency, which a record in one of them is written in. */
  readonly writtenIn: string;
  /** The objects of the plan that carry a currency, sorted. */
  readonly objects: ApiName[];
}

/** What a compliance framework expects anonymized on a person's record. */
export type ExpectedPersonalData = 'name' | 'email' | 'phone';

/** Summary of anonymization to be performed */
export interface AnonymizationSummary {
  /** Total PII fields detected */
  readonly totalPiiFields: number;
  /** Total fields to anonymize */
  readonly totalFieldsToAnonymize: number;
  /** Breakdown by anonymization method */
  readonly methodBreakdown: Record<AnonymizationMethod, number>;
  /** Objects with PII */
  readonly objectsWithPii: ApiName[];
  /**
   * The person objects of the plan — contacts, leads — on which a framework
   * that anonymizes found no rule for what it expects there: their names,
   * emails or phones would be copied as they are. Absent when none is.
   */
  readonly notCovered?: Array<{
    readonly objectApiName: ApiName;
    readonly missing: ExpectedPersonalData[];
  }>;
  /**
   * The checkboxes that say something of a person, a disability declared for
   * one, which the run copies as the source holds them: only one that
   * anonymizes everything unticks them, but for what the person chose
   * (`optOut`: an opt-out, a refusal or a consent), which
   * every framework copies. Absent when none.
   */
  readonly copiedCheckboxes?: ReadonlyArray<{
    readonly objectApiName: ApiName;
    readonly fieldApiName: string;
    readonly optOut?: true;
  }>;
  /**
   * The objects an admin added whose records are people by their own fields, a
   * first or last name, a birthdate, a private email or phone: their `Name` is
   * replaced as a person's whole name.
   * Absent when there is none.
   */
  readonly personObjects?: readonly ApiName[];
  /**
   * What the source org's own classification of its fields (Setup's
   * Compliance Categorization, Data Sensitivity Level) added: the fields only
   * it names, anonymized with the rest, and the objects whose classification
   * the org refused to read. Absent when it added nothing and refused nothing.
   */
  readonly orgClassification?: {
    readonly fields: number;
    readonly refused: ReadonlyArray<{ readonly objectApiName: ApiName; readonly message: string }>;
    /**
     * The fields it classifies as personal that the user the source is read
     * as cannot see: not read, so not copied. Absent when none.
     */
    readonly hidden?: ReadonlyArray<{
      readonly objectApiName: ApiName;
      readonly fieldApiName: string;
    }>;
  };
}

/**
 * An object a run may copy, as the source's global describe lists it: what
 * the object picker offers before anything is chosen. Nothing in it costs a
 * call per object — no describe, no count — so an org of hundreds of objects
 * is listed in two calls.
 */
export interface AutopilotObjectListing {
  readonly apiName: ApiName;
  readonly label: string;
  readonly custom: boolean;
  /**
   * Set when the target's global describe does not list the object: no run
   * can write it there, so the picker shows it and does not let it be
   * picked. Absent when the target has it.
   */
  readonly missingInTarget?: true;
  /**
   * Set when the target has the object and the user SandForge writes as may
   * not create its records there: shown, with why, and not to be picked. It
   * was left out of the list like the platform's own objects, with no word.
   */
  readonly notCreateableInTarget?: true;
}

/** Autopilot configuration provided by the user */
export interface AutopilotConfig {
  /** Source org ID */
  readonly sourceOrgId: string;
  /** Target org ID */
  readonly targetOrgId: string;
  /** Root objects selected: a scan starts from them, and refuses to start from none. */
  readonly selectedObjects: ApiName[];
  /** Compliance framework */
  readonly complianceFramework: ComplianceFrameworkType;
  /** Maximum records per object (0 = unlimited) */
  readonly maxRecordsPerObject: number;
  /** WHERE clause filters per object */
  readonly objectFilters: Record<ApiName, string>;
  /** Whether to include standard objects */
  readonly includeStandardObjects: boolean;
  /** Grappe parallel threshold */
  readonly grappeThreshold: number;
  /** Lookups followed from a selected object, at most: see {@link AutopilotPlanScope}. */
  readonly maxDepth?: number;
  /** Objects a plan holds, at most: see {@link AutopilotPlanScope}. */
  readonly maxObjects?: number;
}

/** Events emitted during autopilot execution */
export type AutopilotEventType =
  | 'scan-started'
  | 'scan-completed'
  | 'plan-generated'
  | 'execution-started'
  | 'node-progress'
  | 'node-completed'
  | 'node-failed'
  | 'wave-completed'
  | 'execution-completed'
  | 'execution-failed'
  | 'paused'
  | 'resumed';

/** Base event for autopilot */
export interface AutopilotEvent {
  /** Event type */
  readonly type: AutopilotEventType;
  /** ISO timestamp of the event */
  readonly timestamp: ISODateString;
}

/** Progress event for a specific node */
export interface AutopilotNodeProgressEvent extends AutopilotEvent {
  /** Event type discriminator */
  readonly type: 'node-progress';
  /** Object API name being processed */
  readonly objectApiName: ApiName;
  /** Completion percentage (0-100) */
  readonly progress: number;
  /** Records processed so far */
  readonly recordsProcessed: number;
  /** Total records to process */
  readonly recordsTotal: number;
  /** API calls consumed */
  readonly apiCallsUsed: number;
}

/** Completion event for a specific node */
export interface AutopilotNodeCompletedEvent extends AutopilotEvent {
  /** Event type discriminator */
  readonly type: 'node-completed';
  /** Object API name completed */
  readonly objectApiName: ApiName;
  /** Number of successfully inserted records */
  readonly successCount: number;
  /** Number of failed records */
  readonly failureCount: number;
  /** Records the target already held and named: linked to, never written */
  readonly linkedCount: number;
  /** Why the failed records were refused */
  readonly refusals: AutopilotRefusal[];
  /** Elapsed time in milliseconds */
  readonly elapsedMs: number;
  /** API calls consumed */
  readonly apiCallsUsed: number;
}

/** Failure event for a specific node */
export interface AutopilotNodeFailedEvent extends AutopilotEvent {
  /** Event type discriminator */
  readonly type: 'node-failed';
  /** Object API name that failed */
  readonly objectApiName: ApiName;
  /** One line per refusal, `STATUS_CODE: message` whenever the target gave a code */
  readonly errors: string[];
  /** Records inserted before failure */
  readonly partialSuccessCount: number;
  /** Records refused */
  readonly failureCount: number;
  /** Records the target already held and named: linked to, never written */
  readonly linkedCount: number;
  /** Why the records were refused */
  readonly refusals: AutopilotRefusal[];
  /** Records it was to write and kept from the target, its read or a call of it having thrown; absent when none */
  readonly notSent?: number;
  /** Elapsed time in milliseconds; absent when the object failed before it was timed */
  readonly elapsedMs?: number;
}

// ─── Compliance & Anonymization Types ────────────────────────────────────────

/** A rule for anonymizing a specific field during autopilot execution */
export interface AutopilotAnonymizationRule extends BaseAnonymizationRule {
  /** PII category of the field */
  readonly piiCategory: PIICategory;
  /** AI confidence score (0-1) */
  readonly aiConfidence: number;
  /** Whether the user manually overrode the AI suggestion */
  readonly userOverridden: boolean;
  /**
   * The field's Salesforce type, as the scan described it: what a value
   * invented for it has to be — an address for an email field, a number for a
   * phone. Absent, the value is a token.
   */
  readonly fieldType?: string;
  /**
   * The part of the person's made-up address `fake` writes: set on a field of
   * a custom address of theirs, in a run that anonymizes everything. Absent,
   * the field's name alone says what it takes.
   */
  readonly addressPart?: 'address' | 'city' | 'postalCode';
  /**
   * The part of the person's made-up name `fake` writes: set on the names of
   * an object an admin added whose records are people, its `Name` among them,
   * in a run that anonymizes everything. Absent, the field's name alone says
   * what it takes, and a `Name` is a company's.
   */
  readonly namePart?: 'firstName' | 'lastName' | 'wholeName';
  /**
   * The field of the address whoever wrote in gave beside the name this one
   * holds, `FromAddress` of `FromName`: set in a run that anonymizes
   * everything. `fake` then writes one name for each address, the same on
   * every record that holds it, where each record had a name of its own.
   */
  readonly nameOfAddress?: string;
  /** The most characters the field takes, when the describe says: a written value is held to it. */
  readonly fieldLength?: number;
  /** Set when the org requires the field: it takes a made-up value where the method empties it. */
  readonly required?: true;
  /** Set when the org holds the field unique: a made-up name, drawn from a list, would be given twice. */
  readonly unique?: true;
  /**
   * Set on a field of numbers that holds a person's, a mobile or a social
   * security number, in a run that anonymizes everything: it takes a made-up
   * number, where any other number is emptied.
   */
  readonly personalNumber?: PersonalNumberRoom;
  /** Set when only the source org's classification of the field named it, not the detector. */
  readonly orgClassified?: true;
}

/** User override for an anonymization rule */
export interface AnonymizationOverride {
  /** Object containing the field */
  readonly objectApiName: ApiName;
  /** Field to override */
  readonly fieldApiName: string;
  /** New method or skip */
  readonly method: AnonymizationMethod | 'skip';
}

/** PII category classification */
export type PIICategory = 'PII' | 'PHI' | 'PCI' | 'SENSITIVE' | 'NONE';

/** What a field that holds a person's number takes. */
export interface PersonalNumberRoom {
  /** The most digits of it before its decimals; absent when the describe does not say. */
  readonly digits?: number;
}

/** Detection result for a single field */
export interface PIIFieldDetection {
  /** Object containing the field */
  readonly objectApiName: ApiName;
  /** Field API name */
  readonly fieldApiName: string;
  /** Field label in the UI */
  readonly fieldLabel: string;
  /** Salesforce field type */
  readonly fieldType: string;
  /** The most characters the field takes, when the describe says. */
  readonly fieldLength?: number;
  /** Set when the org requires the field, by the describe. */
  readonly required?: true;
  /** Set when the org holds the field unique, by the describe. */
  readonly unique?: true;
  /** Set on a field of numbers that holds a person's, in a run that anonymizes everything. */
  readonly personalNumber?: PersonalNumberRoom;
  /** PII category detected */
  readonly piiCategory: PIICategory;
  /**
   * How the PII was detected: `org_classification` when the detector named
   * nothing and the org's own classification of the field did (Setup's
   * Compliance Categorization, Data Sensitivity Level).
   */
  readonly detectionMethod:
    | 'field_name'
    | 'regex'
    | 'content_sampling'
    | 'ai'
    | 'org_classification';
  /** Confidence score (0-1) */
  readonly confidence: number;
  /** Suggested anonymization method */
  readonly suggestedMethod: AnonymizationMethod;
}

/** Coherent fictional persona for cross-object anonymization */
export interface AnonymizedPersona {
  /** Original Salesforce record ID */
  readonly sourceRecordId: string;
  /** Fake first name */
  readonly firstName: string;
  /** Fake last name */
  readonly lastName: string;
  /** Fake email */
  readonly email: string;
  /** Fake phone */
  readonly phone: string;
  /** Fake address */
  readonly address: string;
  /** Fake city */
  readonly city: string;
  /** Fake postal code */
  readonly postalCode: string;
  /** Fake company name */
  readonly company: string;
}

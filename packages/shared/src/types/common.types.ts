/** Unique identifier string (UUID v4) */
export type UUID = string;

/** ISO 8601 date string */
export type ISODateString = string;

/**
 * Why SandForge itself, not the org, left a read without its answer, by a
 * code the page says in its language; the English reason stays beside it for
 * the command line and the logs. A refusal of the org has none, and is said
 * in its own words.
 * - `STOPPED`: the read was stopped;
 * - `PAST_THE_MOST`: past the most requests it may send, `limit`;
 * - `NOT_READ_WITHIN`: not read within the seconds it may take, `limit`;
 * - `NO_ANSWER_WITHIN`: no answer within the seconds it waits, `limit`;
 * - `MORE_PAGES`: the answer had more than one page, which the read does not
 *   take for the whole;
 * - `UNNAMED_ROWS`: the answer's rows name no field;
 * - `UNANSWERED`: the reader the statements were handed to answered it
 *   neither way, its rows or a refusal.
 */
export type UnreadCode =
  | 'STOPPED'
  | 'PAST_THE_MOST'
  | 'NOT_READ_WITHIN'
  | 'NO_ANSWER_WITHIN'
  | 'MORE_PAGES'
  | 'UNNAMED_ROWS'
  | 'UNANSWERED';

/** An {@link UnreadCode}, and the number its reason names. */
export interface UnreadWhy {
  code: UnreadCode;
  limit?: number;
}

/**
 * Whether the user a run reads an org as holds View All Data, as
 * `UserPermissionAccess` answers for the user the connection acts as. Without
 * it, the records the org's sharing hides from that user are neither counted
 * nor copied, and the run says so beside what it read: never a refusal, as a
 * read bounded to what one user sees is often the one wanted. `unread` says
 * why the org did not answer; the run goes on all the same. `code` and
 * `limit` when that reason is SandForge's own ({@link UnreadCode}).
 */
export type ReadAs =
  | { viewAllData: boolean }
  | { unread: string; code?: UnreadCode; limit?: number };

/** Salesforce 15 or 18 character ID */
export type SalesforceId = string;

/** Salesforce API name (e.g., 'Account', 'Custom__c') */
export type ApiName = string;

/** Result of any operation */
export interface OperationResult<T = unknown> {
  success: boolean;
  data?: T;
  error?: OperationError;
  warnings: string[];
  duration: number;
  timestamp: ISODateString;
}

/** Structured error */
export interface OperationError {
  code: string;
  message: string;
  details?: Record<string, unknown>;
  retryable: boolean;
  category: ErrorCategory;
}

/** Error categories for classification */
export type ErrorCategory =
  | 'auth'
  | 'permission'
  | 'schema'
  | 'data'
  | 'validation'
  | 'limit'
  | 'network'
  | 'trigger'
  | 'reference'
  | 'unknown';

/** Pagination */
export interface PaginatedResult<T> {
  items: T[];
  totalCount: number;
  hasMore: boolean;
  nextCursor?: string;
}

/** Key-value pair */
export interface KeyValue<V = string> {
  key: string;
  value: V;
}

/** Date range */
export interface DateRange {
  start: ISODateString;
  end: ISODateString;
}

/** Supported compliance frameworks */
/**
 * The framework an Autopilot run anonymizes by. `every_personal_field` is the
 * mode `everything` of `sandforge.anonymization.mode`: the fields the detector
 * names and those the org classifies, and account and company names, an
 * assistant's name, the rest of most addresses, a birthdate under a name such
 * as `Born_On__c` and the long texts too.
 */
export type ComplianceFrameworkType =
  | 'gdpr'
  | 'ccpa'
  | 'hipaa'
  | 'pci_dss'
  | 'every_personal_field'
  | 'custom'
  | 'none';

/** Anonymization methods available across all modules */
export type AnonymizationMethod =
  | 'fake'
  | 'mask'
  | 'hash'
  | 'nullify'
  | 'redact'
  | 'shuffle'
  | 'truncate'
  | 'preserve_format'
  | 'age_band'
  | 'generalize'
  | 'constant';

/** Base anonymization rule shared by all modules */
export interface BaseAnonymizationRule {
  /** Object containing the field */
  readonly objectApiName: ApiName;
  /** Field to anonymize */
  readonly fieldApiName: string;
  /** Anonymization method to apply */
  readonly method: AnonymizationMethod;
}

/** Base execution status shared across all module execution flows */
export type BaseExecutionStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';

/** Base interface for graph nodes representing Salesforce objects */
export interface BaseGraphNode {
  /** Salesforce object API name */
  readonly objectApiName: ApiName;
  /** Number of records */
  recordCount: number;
  /** Topological level in the dependency graph */
  level: number;
}

/** Base interface for graph edges representing relationships between objects */
export interface BaseGraphEdge {
  /** Source object API name */
  readonly sourceObject: ApiName;
  /** Target object API name */
  readonly targetObject: ApiName;
  /** Relationship type */
  readonly type: string;
}

/**
 * How the currency rows were written in was chosen, their own being one the
 * target does not hold active: `record-type-default`, the default the record
 * type they go in with gives the currency field; `corporate`, the target's
 * corporate currency; `decision`, the value the user mapped theirs to;
 * `parent`, the currency of the record they belong to — an opportunity's
 * products take their opportunity's — which went in another currency;
 * `lines`, for prices, the currency of the records their lines belong to,
 * which the platform refuses a line's price to differ from.
 */
export type CurrencyChosenBy =
  | 'record-type-default'
  | 'corporate'
  | 'decision'
  | 'parent'
  | 'lines';

/**
 * Rows of one object written in another currency than the one they were read
 * in, and what became of their amounts: converted at the source's rates, or
 * written as read when no rate converts one currency into the other.
 */
export interface CurrencyReplaced {
  /** API name of the object. */
  objectApiName: ApiName;
  /** The currency the rows were read in. */
  from: string;
  /** The currency they were written in. */
  to: string;
  /** How `to` was chosen. */
  chosenBy: CurrencyChosenBy;
  /** How many rows. */
  rows: number;
  /** The currency fields whose amounts were converted, sorted; empty when no row held one. */
  fields: string[];
  /**
   * Set when the amounts were written as read: the source holds no rate for
   * `from`, or neither org a rate between their corporate currencies.
   */
  notConverted?: true;
  /**
   * Set when `to` is not the target's corporate currency: the amounts went
   * into it at the target's rate, after the source's rate of `from` gave
   * their worth in the corporate currency.
   */
  atTargetRate?: true;
  /**
   * The field whose date chose the rates, when an org converts the object at
   * dated rates (advanced currency management) and they converted the
   * amounts: `CloseDate`. Absent, the rates of `CurrencyType` did.
   */
  datedBy?: string;
  /**
   * The field whose date an org converts the object on at dated rates, when
   * either org could not say whether it has advanced currency management on —
   * its currency settings could not be read, and the user may not create
   * dated rates — or its dated rates could not be read: the rates of
   * `CurrencyType` converted the amounts, which may not be the ones it
   * applies.
   */
  datedUnconfirmed?: string;
}

/**
 * How prices read in one currency went, where they were wanted in another: a
 * book prices a product once per currency, and the platform refuses a line
 * whose price is in another currency than its record.
 *
 * - `replaced`: by the source's own price of the same product, price book and
 *   selling model in `to`, which is written; they are linked to its copy.
 * - `converted`: the source holds no such price, and they are written in `to`
 *   themselves, at their amount converted.
 * - `none`: neither — they go in another currency for other lines, and the
 *   target refuses the lines of a record in `to`.
 */
export interface PriceCurrencySettled {
  /** The currency the prices were read in. */
  from: string;
  /** The currency they were wanted in. */
  to: string;
  how: 'replaced' | 'converted' | 'none';
  /**
   * Whether `to` is the currency of the records their lines belong to, rather
   * than the one they would go in alone: the target does not hold `from`
   * active, and `to` is its corporate currency or the one `from` is mapped to.
   */
  forLines: boolean;
  /** How many prices. */
  prices: number;
}

/**
 * Why a record a run created went to the target without a record type, and
 * so with the one the target gives the user the run writes as:
 *
 * - `masterInSource`: the source holds it on Master, the type its object
 *   carries when no other is set;
 * - `notRead`: the run did not write the field — the source object has no
 *   record type, or the field was not read or not written;
 * - `decidedDefault`: a decision of the run's mapped its type to the
 *   target's default (Forge's `map_record_type` to none);
 * - `dropped`: the source's type is one the target lacks or keeps from that
 *   user, and the field was left off.
 */
export type WithoutRecordTypeWhy = 'masterInSource' | 'notRead' | 'decidedDefault' | 'dropped';

/** A record type as a line names it: its DeveloperName, `ns__Name` for a package's, and its label. */
export interface RecordTypeNamed {
  developerName: string;
  label: string;
}

/**
 * Why the target gives a record created without a record type the one it
 * does, as the describe of the user the run writes as tells it: `userDefault`,
 * the default it names is not Master; `onlyOneOpen`, it names Master, and the
 * user can use exactly one other type of the object, which the platform
 * gives. With Master named and none, or two or more, open, the record stays
 * on Master, and there is nothing to say: what the probes of a scratch org's
 * Opportunity and Account found, by REST, Apex and Bulk alike.
 */
export type RecordTypeGivenBasis = 'userDefault' | 'onlyOneOpen';

/**
 * The record type the target gave, or is to give, the records of one object
 * a run creates without one: said only of an object of the target that has a
 * type besides Master, and absent when there is nothing to say. Before the
 * run, what the describe predicts; after it, what a read of the records
 * created found, which the result says rather than the prediction.
 */
export interface RecordTypeGiven {
  objectApiName: ApiName;
  /** The records created without a record type. */
  rows: number;
  /** Of `rows`, how many for each reason ({@link WithoutRecordTypeWhy}). */
  why: Partial<Record<WithoutRecordTypeWhy, number>>;
  /** The type the describe says the target gives them, and why; absent when it gives Master. */
  predicted?: RecordTypeNamed & { basis: RecordTypeGivenBasis };
  /**
   * What the records created were read back holding, by type, Master among
   * them: the first 200 created, one request an object. `read` is how many
   * were read; `unread`, the org's words when the read failed, which never
   * fails the run.
   */
  readBack?: {
    read: number;
    types: Array<RecordTypeNamed & { rows: number }>;
    unread?: string;
  };
}

/**
 * The records of one object the target refused because it could not lock a
 * record their write needed (`UNABLE_TO_LOCK_ROW`, or a trigger whose update
 * met the lock), sent again — up to three times, after a wait that doubles
 * each time — and what became of them. Those still refused for the lock are
 * among the object's refusals too, their message saying how many times they
 * went. Said in the results: the run's log alone said a send again had
 * written them.
 */
export interface SentAgainForALock {
  /** Records sent again, once or more. */
  rows: number;
  /** Of them, the records the target took. */
  written: number;
  /** Of them, the records the lock still held after their last send. */
  stillLocked: number;
}

/**
 * What the target's automation creates that a storage budget does not count,
 * named rather than taken for nothing: an Apex trigger, whose code is not
 * read; a flow, process or rule whose definition was not read; and the
 * sharing rows (`*Share`), which may or may not take data storage.
 */
export interface StorageRoomNotCounted {
  objectApiName: ApiName;
  kind: 'trigger' | 'notRead' | 'share';
  /** The trigger's name, the flow's, process's or rule's label, or the sharing object's API name. */
  name: string;
  /** Of one `notRead`, the package, by its namespace, that hides its definition. Absent for any other. */
  hiddenByPackage?: string;
}

/**
 * Of what an org's `/limits` say it has left, what runs from this machine
 * wrote to it that they have not counted yet: Salesforce counts a load
 * minutes after it, and a storage gate takes it off what the org says. A run
 * its gate let through that is still writing is among them, by what it was
 * let through to write less what the org has counted since it began.
 */
export interface UncountedWrites {
  /** What those runs wrote, in MB, that the org still says is left. */
  mb: number;
  /** The runs that wrote it. */
  runs: number;
  /** Minutes since the first of them ended, or began for one still writing, rounded up. */
  minutes: number;
  /** Of `runs`, those still writing; absent when none is. */
  writing?: number;
}

/**
 * The data storage a run fitted to the target may take, and what it is drawn
 * from, as the fit's line says it: "fits 16.4 MB: 80 % of the 21 MB the org
 * says it has left, 0.5 MB kept for its rounding, 0 MB for its flows (muted)".
 * Shared by the fit of a Seed template and of an Autopilot plan.
 */
export interface StorageFitBudget {
  /** The MB the fitted run may write, the room its automation needs taken off. */
  budgetMB: number;
  /**
   * What the org's `/limits` say it has left, and its whole, in MB: absent
   * when it would not say, and the fit held to `withinMB` alone.
   */
  remainingMB?: number;
  maxMB?: number;
  /** The share of what is left, past the rounding, the run may take: a fitted run passes the gate without the question "near". */
  share: number;
  /** MB kept for the rounding of `/limits`, which answers in whole MB. */
  roundingMB: number;
  /**
   * MB kept for what runs from this machine wrote to the org that `/limits`
   * has not counted yet (`UncountedWrites`); absent when nothing is.
   */
  uncountedMB?: number;
  /** The most MB asked of the fit (`--fit-within`); absent when not asked. */
  withinMB?: number;
  /**
   * Which bound held it: what is left past the share and rounding, `withinMB`,
   * or the target's daily API requests, when the writes of what the storage
   * alone would let through leave it less than a tenth of the day.
   */
  limitedBy: 'storage' | 'within' | 'apiRequests';
  /** MB kept for the records the target's automation that still runs creates under the run's. */
  automationMB: number;
  /** What that automation creates that is not counted; absent when nothing. */
  notCounted?: StorageRoomNotCounted[];
}

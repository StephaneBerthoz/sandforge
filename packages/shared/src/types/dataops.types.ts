import type {
  UUID,
  ISODateString,
  AnonymizationMethod,
  ApiName,
  ComplianceFrameworkType,
  BaseAnonymizationRule,
  ReadAs,
} from './common.types.js';
import type { SuggestedMaskingRule } from './maskingTemplates.types.js';
import type { RewindErasedSince } from './checkpoint.types.js';
import type { MaskingWaiting } from './maskingWaiting.types.js';
import type { RunNotice } from './restoreEnded.types.js';

/** Backup status */
export type BackupStatus = 'pending' | 'running' | 'completed' | 'failed' | 'expired';

/** Backup configuration */
export interface BackupConfig {
  id: UUID;
  name: string;
  orgId: UUID;
  objects: ApiName[];
  includeAttachments: boolean;
  includeFiles: boolean;
  compression: boolean;
  encryption: boolean;
  schedule?: BackupSchedule;
  retentionDays: number;
  createdAt: ISODateString;
}

/** Backup schedule */
export interface BackupSchedule {
  enabled: boolean;
  cron: string;
  timezone: string;
  maxRetries: number;
}

/** Backup execution result */
export interface BackupResult {
  configId: UUID;
  operationId: UUID;
  status: BackupStatus;
  objectResults: BackupObjectResult[];
  totalRecords: number;
  totalSize: number;
  filePath: string;
  checksum: string;
  startTime: ISODateString;
  endTime: ISODateString;
  duration: number;
}

/** Per-object backup result */
export interface BackupObjectResult {
  objectApiName: ApiName;
  recordCount: number;
  size: number;
  status: 'success' | 'failure';
  error?: string;
}

/** Anonymization template */
export interface AnonymizationTemplate {
  id: UUID;
  name: string;
  description: string;
  rules: DataOpsAnonymizationRule[];
  complianceFramework?: ComplianceFrameworkType;
  tags: string[];
  createdAt: ISODateString;
}

/** Anonymization rule for DataOps templates */
export interface DataOpsAnonymizationRule extends BaseAnonymizationRule {
  /** Additional configuration for the anonymization */
  config: AnonymizationRuleConfig;
}

/**
 * Why a field of a masked record holds another value than its rule writes:
 * - `repeats`: the rule writes one value for several records, and no two may
 *   hold the same;
 * - `too-long`: the rule writes more characters than the field takes;
 * - `duplicate`: another record held what the rule writes;
 * - `rule`: a validation rule of the org, or a trigger, refused it;
 * - `picklist`: it is on no list of the field;
 * - `required`: the field may not be empty;
 * - `format`: the org refused it for anything else.
 */
export type MaskedValueRefusal =
  | 'repeats'
  | 'too-long'
  | 'duplicate'
  | 'rule'
  | 'picklist'
  | 'required'
  | 'format';

/** Of the records a masking wrote, a field that does not hold what its rule writes. */
export interface MaskedValueInstead {
  field: ApiName;
  /** The method of the rule. */
  method: AnonymizationMethod;
  by: MaskedValueRefusal;
  /** Records that hold a made-up value there instead. */
  madeUp: number;
  /** Records that hold nothing there. */
  emptied: number;
  /** Records that keep there what they held before the masking, the rest of them masked. */
  kept: number;
  /**
   * Of those, the records not tried with every other value: the run stops
   * trying one that none of the last 200 records like them was taken with.
   * Absent when there are none.
   */
  untried?: number;
  /** The words of the validation rule that refused it, those of its first refusal. */
  said?: string;
  /** The methods to give the field in a template: the org takes what they write. None when no method does. */
  methods: AnonymizationMethod[];
}

/**
 * Of an object of a masking, the records masked in part: the org took no other
 * value in some of their fields, which keep what they held.
 */
export interface MaskedInPart {
  objectApiName: ApiName;
  records: number;
  /**
   * Those fields, each with how many of the records keep it as it was: the
   * fields of the most records first, then by their name.
   */
  fields: Array<{ field: ApiName; records: number }>;
}

/**
 * The records of an object the org refused any change of as a masking wrote
 * them, whatever their values: how many, under which codes, and the first
 * 2,000 of them by Id.
 */
export interface ChangeNotAllowed {
  records: number;
  codes: string[];
  ids: string[];
}

/** A field whose rule the org does not take on every record, known before a run writes anything. */
export interface MaskedValueAhead {
  field: ApiName;
  /** The method of the rule. */
  method: AnonymizationMethod;
  by: Extract<MaskedValueRefusal, 'repeats' | 'too-long' | 'required'>;
  /** The methods to give the field in a template, as {@link MaskedValueInstead} names them. */
  methods: AnonymizationMethod[];
}

/** Anonymization rule configuration */
export interface AnonymizationRuleConfig {
  maskChar?: string;
  maskStart?: number;
  maskEnd?: number;
  /**
   * How many characters at the end of the value a `mask` rule leaves, where
   * no `maskEnd` says where the mask stops: a phone number's last four. A
   * value no longer than that is masked whole.
   */
  maskKeepLast?: number;
  hashAlgorithm?: 'sha256' | 'md5';
  hashSalt?: string;
  fakerMethod?: string;
  fakerLocale?: string;
  constantValue?: string;
  /** How many characters a `truncate` rule keeps. Unset, it keeps none. */
  truncateLength?: number;
  /**
   * Which end of the value those characters are kept from: the last ones
   * unless the rule says `first`, as a postal code cut to its region does.
   */
  truncateKeep?: 'first' | 'last';
  preserveLength?: boolean;
}

/**
 * The settings a masking template itself gives a rule: the value a constant
 * writes, how much a truncation keeps. Never a salt — a salt written into a
 * template is readable by anyone who can read the template, and is then no
 * key at all; the run that applies the template supplies one.
 */
export type AnonymizationTemplateRuleConfig = Omit<AnonymizationRuleConfig, 'hashSalt'>;

/** One object a cleanup scan is asked to read. */
export interface DataQualityScanTarget {
  objectApiName: ApiName;
  /** Field to look for duplicates by; without one the scan takes `Email`, else the record's name. */
  duplicateKey?: string;
}

/**
 * Why a field has no fill count in a data-quality scan.
 *
 * - `not-countable`: the org will neither aggregate nor filter it — a long or
 *   rich text area, an encrypted field — so only reading the records would
 *   tell, and the scan reads none.
 * - `query-budget`: the org filters it but will not aggregate it — a
 *   multi-select picklist — so it takes a query of its own, and the object had
 *   already spent the scan's allowance of those.
 * - `refused`: the org answered the query that counts it with an error, which
 *   the object's `errors` carry.
 */
export type DataQualityUnmeasuredReason = 'not-countable' | 'query-budget' | 'refused';

/** How many records hold a value in one field, as the org counted them. */
export interface DataQualityFieldFill {
  fieldApiName: string;
  label: string;
  /** Records where the field is not empty. */
  filled: number;
  /**
   * A new record is refused without it: the describe requires it at insert
   * (createable, not nillable, no default), or the platform does whatever the
   * describe says.
   */
  required: boolean;
  /**
   * How many records can hold the field, when not every one can: of an
   * account, the person accounts, which alone hold its name parts, its
   * `Person…` and its `__pc` fields. Absent when every record can.
   */
  outOf?: number;
}

/** A field the scan could not count, and why. */
export interface DataQualityUnmeasuredField {
  fieldApiName: string;
  label: string;
  reason: DataQualityUnmeasuredReason;
}

/** Values of one field that more than one record carries. */
export interface DataQualityDuplicates {
  /** The field the records were grouped by. */
  keyField: string;
  keyLabel: string;
  /** The most repeated values first, at most `bounds.duplicateSample` of them. */
  groups: Array<{ value: string; count: number }>;
  /** Values carried by two records or more. A floor when `truncated`. */
  groupCount: number;
  /** Records carrying one of those values. A floor when `truncated`. */
  recordCount: number;
  /** The search stopped at `bounds.duplicateGroupLimit` values: there may be more. */
  truncated: boolean;
}

/** Records nobody has modified for a while. */
export interface DataQualityStaleness {
  /** The threshold, in days. */
  days: number;
  /** Records whose `LastModifiedDate` is older than the threshold. */
  records: number;
}

/** A check the org answered with an error. The object's other checks stand. */
export interface DataQualityCheckError {
  check: 'fill' | 'duplicates' | 'stale';
  message: string;
}

/** An object the scan could not read at all: not described, or not counted. */
export interface DataQualityObjectFailure {
  status: 'failed';
  objectApiName: ApiName;
  message: string;
}

/** The bounds a scan worked within, so a result that met one can say which. */
export interface DataQualityScanBounds {
  /** Repeated values one duplicate search reads at most. */
  duplicateGroupLimit: number;
  /** Repeated values handed back per object. */
  duplicateSample: number;
  /** Fields counted with a query of their own, per object. */
  singleFieldQueries: number;
}

/** How the PII detector classes a field it names. */
export type PiiClassification = 'PII' | 'PHI' | 'PCI' | 'Confidential';

/**
 * How the detector came to name a field: its API name or label, its type
 * (`email`, `phone`), or the values the inventory's sample holds in it — or
 * how the org itself classified it in Setup, which the detector did not name.
 */
export type PiiDetectionMethod = 'name' | 'type' | 'content' | 'classification';

/**
 * How an admin classified a field in Setup, and the class it gives the field
 * in the detector's words.
 */
export interface OrgFieldClassification {
  /** Compliance Categorization, as the org writes it: `GDPR`, `PII`… Empty when none. */
  complianceGroups: string[];
  /** Data Sensitivity Level (`Confidential`, `Restricted`…), when one is set. */
  sensitivityLevel?: string;
  /** The class the classification gives the field. */
  classification: PiiClassification;
}

/**
 * A field the org classifies as personal that its describe does not show the
 * connected user — field-level security hides it, or the describe leaves it
 * out: never read, so never listed nor overwritten, and said apart.
 */
export interface HiddenClassifiedField {
  fieldApiName: string;
  orgClassification: OrgFieldClassification;
}

/** The identifier a subject search looks for in a field. */
export type SubjectIdentifierKind = 'email' | 'phone' | 'name';

/** One field of an object that holds personal data, as an inventory found it. */
export interface PiiInventoryField {
  fieldApiName: string;
  label: string;
  classification: PiiClassification;
  detectedBy: PiiDetectionMethod;
  /** The detector's pattern: `email`, `phone_type`, `email_content`… */
  pattern: string;
  /** Sampled records holding a value in the field. Zero: the detector named it, the sample left it empty. */
  filled: number;
  /** Found from its values: how many sampled values match the detector's pattern. */
  matched?: number;
  /** A subject search looks here for an address or a number; absent when it does not. */
  searchedFor?: Exclude<SubjectIdentifierKind, 'name'>;
  /** How the org classifies the field in Setup, when it does. */
  orgClassification?: OrgFieldClassification;
  /**
   * The rule a masking template would mask the field by; absent where no
   * method a run writes fits it: the org computes it, the connected user may
   * not edit it, or it takes no empty value and no method writes one of its type.
   */
  suggestedRule?: SuggestedMaskingRule;
}

/** One object an inventory read. */
export interface PiiInventoryObjectScan {
  status: 'scanned';
  objectApiName: ApiName;
  label: string;
  /** Records the sample read: at most the inventory's `sampleSize`. */
  sampled: number;
  /** The fields that hold personal data, the ones the sample confirms first. */
  fields: PiiInventoryField[];
  /** The record's name, which a subject search looks in for a person's name. */
  nameField: { fieldApiName: string; label: string } | null;
  /** The org refused the sample: the fields named from their names and types stand unconfirmed. */
  sampleError?: string;
  /**
   * The org refused the read of how it classifies the object's fields: the
   * fields listed are those the detector names, and nothing is said of the rest.
   */
  classificationError?: string;
  /**
   * The fields the org classifies as personal that the connected user cannot
   * see: not read, so neither listed with the others nor overwritten by an
   * erasure. Absent when there is none.
   */
  hiddenClassified?: HiddenClassifiedField[];
  /**
   * Of the first and the last name of the people the object holds, those the
   * connected user cannot see: not listed, not masked, and looked for in no
   * text. Absent when there is none.
   */
  hiddenNames?: string[];
  /**
   * Read for a masking in the mode `everything`: the checkboxes that say what
   * the person chose, an opt-out, a refusal or a consent, which it leaves as
   * they are while it unticks the others. Absent when there is none.
   */
  optOuts?: string[];
  /**
   * Set on an object an admin added whose own fields say its records are
   * people, a first or last name, a birthdate, a private email or phone, when
   * its `Name` is listed: a masking in the mode `everything` replaces it as a
   * person's whole name.
   */
  recordsArePeople?: true;
  /**
   * Read for a masking in the mode `everything`: the texts of one line a write
   * finds records by, an External ID or a field the org holds unique, which it
   * leaves as they are. Absent when there is none.
   */
  keysLeft?: string[];
  /**
   * Read for a masking in the mode `everything`: the encrypted texts of one
   * line the org shows the user masked, which it leaves as they are. Absent
   * when there is none.
   */
  encryptedLeft?: string[];
  /**
   * Salesforce lets no one change the records of the object but its drafts,
   * whatever it says of its fields: the emails sent or received. A rule on
   * them masks the drafts alone.
   */
  neverChanged?: true;
}

/** An object an inventory could not read at all. */
export interface PiiInventoryObjectFailure {
  status: 'failed';
  objectApiName: ApiName;
  message: string;
}

/** One object of an inventory, read or not. */
export type PiiInventoryObjectResult = PiiInventoryObjectScan | PiiInventoryObjectFailure;

/**
 * What `dataops:pii-inventory` answers: for each object asked for, the fields
 * the pre-flight PII detector names, confirmed on a sample of at most
 * `sampleSize` records. Counts only: no value read leaves the extension.
 */
export interface PiiInventoryResult {
  orgId: string;
  scannedAt: ISODateString;
  /** Records read per object, at most. */
  sampleSize: number;
  objects: PiiInventoryObjectResult[];
  /** The Tooling requests sent to read how the org classifies the fields: one per object. */
  classificationRequests?: number;
}

/** What a subject search looks for: one person's address, name or number. At least one. */
export interface SubjectIdentifiers {
  email?: string;
  name?: string;
  phone?: string;
}

/** One record a subject search found. */
export interface SubjectRecord {
  /** The record's Id. */
  id: string;
  /** Its name as the org shows it, when the object has a name field. */
  name: string | null;
  /** The fields whose value matched. */
  matchedBy: string[];
}

/** A field a subject search looked in. */
export interface SubjectSearchedField {
  fieldApiName: string;
  label: string;
  kind: SubjectIdentifierKind;
}

/** One object a subject search read. */
export interface SubjectSearchObjectResult {
  status: 'searched';
  objectApiName: ApiName;
  label: string;
  /**
   * What the org counted (`SELECT COUNT()`), before a phone number is
   * compared digit by digit: at least as many as `records`.
   */
  counted: number;
  /** The records found, at most the search's `limit`. */
  records: SubjectRecord[];
  /** More records matched than are listed; only the listed ones can be exported or erased. */
  truncated: boolean;
  searched: SubjectSearchedField[];
}

/** An object that has no field to look in for any identifier the search was given. */
export interface SubjectSearchObjectSkipped {
  status: 'skipped';
  objectApiName: ApiName;
  label: string;
}

/** An object the org would not describe or search. */
export interface SubjectSearchObjectFailure {
  status: 'failed';
  objectApiName: ApiName;
  message: string;
}

export type SubjectSearchObject =
  | SubjectSearchObjectResult
  | SubjectSearchObjectSkipped
  | SubjectSearchObjectFailure;

/**
 * What `dataops:dsr:search` answers. The identifiers searched are not echoed:
 * the page has them, and nothing downstream of it keeps them.
 */
export interface SubjectSearchResult {
  /** The request the search belongs to, in the local log. */
  requestId: string;
  orgId: string;
  searchedAt: ISODateString;
  /** Records listed per object, at most. */
  limit: number;
  objects: SubjectSearchObject[];
}

/** How a subject's records are erased: overwritten in place, or deleted. */
export type SubjectEraseMode = 'anonymize' | 'delete';

/** How an erasure overwrites one field: with a made-up value, or with nothing. */
export type ErasureMethod = 'fake' | 'nullify';

/** Records of another object the org deletes along with the ones deleted. */
export interface RelatedRecordCount {
  objectApiName: ApiName;
  label: string;
  /** Records that point at one of the records deleted, as the org counted them. */
  records: number;
}

/**
 * Records of another object that stand in the way of a delete, counted before
 * it is asked for.
 */
export interface RemovalBlocker extends RelatedRecordCount {
  /**
   * What the org does while one of them is there. `refused`: it refuses the
   * delete. `activated`: it refuses it, and theirs, until they are back in
   * Draft. `portalUser`: it refuses it for a user who signs in as the
   * contact, whom Salesforce never deletes. `maybe`: its describe says that it
   * may refuse the delete, and that it may take them along.
   */
  how: 'refused' | 'activated' | 'portalUser' | 'maybe';
  /** The records of the delete they name. */
  holds: number;
  /**
   * How many of them the same delete names, and the org refuses too: what
   * keeps those is said of their own object. Absent when there is none.
   */
  refusedToo?: number;
  /** Their Ids, when each can be deleted first, by the same request: absent when they are more than one takes. */
  ids?: string[];
}

/** What an erasure or a delete will do to one object, before it does it. */
export interface RemovalPlanObject {
  objectApiName: ApiName;
  label: string;
  /** Records it acts on. */
  records: number;
  /** Anonymize: each field overwritten, and how — and how the org classifies it, when it does. */
  fields?: Array<{
    fieldApiName: string;
    label: string;
    method: ErasureMethod;
    orgClassification?: OrgFieldClassification;
  }>;
  /** Anonymize: fields holding personal data the connected user may not write, left as they are. */
  kept?: Array<{ fieldApiName: string; label: string }>;
  /**
   * Anonymize: the checkboxes that say what the person chose, an opt-out, a
   * refusal or a consent, left as they are. Absent when there is none.
   */
  optOuts?: Array<{ fieldApiName: string; label: string }>;
  /**
   * Anonymize: the emails sent or received among those found, which Salesforce
   * lets no one change: not in {@link records}, and not erased unless they are
   * deleted. Absent when there is none.
   */
  neverChanged?: number;
  /** Delete: what the org deletes along with these records. */
  related?: RelatedRecordCount[];
  /** Delete: related objects the org would not count. */
  uncounted?: string[];
  /** Delete: the records that keep, or may keep, some of these from being deleted. Absent when none. */
  blocking?: RemovalBlocker[];
  /** Delete: how many of these records the org refuses while {@link blocking} stand. Absent when none is sure to be. */
  heldBack?: number;
  /**
   * Delete: how many of these records the org refuses for what they are,
   * activated orders or the products of one, until the order is back to Draft.
   * Absent when there is none.
   */
  activated?: number;
  /** Delete: objects that may keep some from being deleted, which the org would not count. */
  blockingUncounted?: string[];
  /** Why nothing can be done to this object: the connected user may not update or delete it. */
  refused?: string;
  /**
   * Anonymize: the org refused the read of how it classifies the object's
   * fields, so those overwritten are the ones the detector names.
   */
  classificationError?: string;
  /**
   * Anonymize: the fields the org classifies as personal that the connected
   * user cannot see, left as they are: not read, not overwritten.
   */
  hiddenClassified?: HiddenClassifiedField[];
}

/** What one erasure or delete wrote, or was refused, per object. */
export interface RemovalOutcome {
  status: 'success' | 'partial' | 'failure';
  /** Records overwritten or deleted. */
  done: number;
  /** Records the org refused, or lets no one change. */
  failed: number;
  objects: Array<{ objectApiName: ApiName; done: number; failed: number }>;
  /** A bounded sample of what the org said about a refused record, and which one it is. */
  errors: Array<{ objectApiName: ApiName; message: string; recordId?: string }>;
}

/** A text of an object that names the person of an erasure, and how many of its records say it. */
export interface SubjectTextField {
  objectApiName: ApiName;
  objectLabel: string;
  fieldApiName: string;
  fieldLabel: string;
  records: number;
}

/**
 * Why an erasure leaves a text that names the person. `readOnly`: the user may
 * not write it. `sentEmail`: Salesforce lets no one change an email sent or
 * received. `key`: records are found by it, an External ID or a field the org
 * holds unique. `anotherPerson`: the field says who another record is, the
 * name, address, email or phone of someone or of a company that points at the
 * person, and holds the same as theirs. `unsure`: written over, or with nothing to write over, it
 * still holds a word that is also one of their names. `mayBeTheirs`: it still
 * holds an address or a number that none of their records holds: one of their
 * own records, or one that names them. `refused`: the org
 * refused what was written. `notReached`: the erasure stopped before it.
 */
export type SubjectTextLeft =
  | 'readOnly'
  | 'sentEmail'
  | 'key'
  | 'anotherPerson'
  | 'unsure'
  | 'mayBeTheirs'
  | 'refused'
  | 'notReached';

/**
 * What the texts of an org say of the person of an erasure: those of the
 * records it writes over, and those of the records that hang from them, their
 * cases, comments, tasks, events, emails and posts. Counts and names of
 * objects and fields, never a value or an Id.
 */
export interface SubjectTexts {
  /** Whether they are replaced: always in place; of a delete, where it was asked. */
  asked: boolean;
  /** Those the person is taken out of, or would be were it asked; of a run, those it wrote. */
  replaced: SubjectTextField[];
  /** Those that still say something of them, and why. */
  left: Array<SubjectTextField & { why: SubjectTextLeft }>;
  /**
   * Of a run, among those it wrote, the texts cut to the length their field
   * takes, their end left out: what is written can be longer than what it
   * replaces. Absent when none was, and before a run, which has not made up yet
   * what it writes.
   */
  cut?: SubjectTextField[];
  /**
   * The objects whose texts were not all read. `many`: more records hang from
   * the person's than are read. `refused`: the org's own reason beside it.
   */
  unread: Array<{
    objectApiName: ApiName;
    objectLabel: string;
    why: 'many' | 'refused';
    reason?: string;
  }>;
  /** The records that hang from the person's written over for their texts, per object. */
  writes: Array<{ objectApiName: ApiName; records: number }>;
  /** Of a run asked to replace them, those records: written, and refused. */
  wrote?: { done: number; failed: number };
}

/** One step of a subject request, as the local log keeps it: counts, never a value or an Id. */
export type SubjectRequestEvent =
  | {
      kind: 'searched';
      at: ISODateString;
      /** The kinds of identifier searched for, not the identifiers. */
      searchedBy: SubjectIdentifierKind[];
      objects: Array<{ objectApiName: ApiName; found: number; truncated: boolean }>;
    }
  | { kind: 'exported'; at: ISODateString; records: number }
  | {
      kind: 'erased';
      at: ISODateString;
      mode: SubjectEraseMode;
      outcome: 'success' | 'partial' | 'failure' | 'stopped';
      /** Whether its user stopped it before its end: `objects` says what it had done by then. */
      cancelled?: true;
      /** Of one `stopped` before its first write, by what other than Production Guard: its refusal. */
      code?: string;
      /** The run's id in the audit trail. */
      operationId: string;
      objects: Array<{ objectApiName: ApiName; done: number; failed: number }>;
      /**
       * In place: the fields the org classifies as personal that the erasure
       * left because the user it ran as could not see them. Absent when none.
       */
      classifiedHidden?: number;
      /**
       * The texts that named the person, a text of a record counted once:
       * those they were taken out of, and those that still say something of
       * them, whatever the reason. Absent when none did.
       */
      texts?: { replaced: number; left: number };
    };

/**
 * One subject request in the local log: when it was opened, on which org, and
 * what was found, exported and erased. No identifier, record Id, name or
 * value: the log is evidence the request was handled, not a copy of it.
 */
export interface SubjectRequestLogEntry {
  requestId: string;
  orgId: string;
  openedAt: ISODateString;
  events: SubjectRequestEvent[];
}

/** A cleanup recommendation: which records of an object it names. */
export type CleanupRecommendation =
  | { kind: 'stale'; days: number }
  | { kind: 'orphans'; fieldApiName: string }
  | { kind: 'duplicates'; keyField: string };

/** A lookup nearly every record fills, and the records that leave it empty. */
export interface CleanupOrphans {
  fieldApiName: string;
  label: string;
  /** The object the lookup points at. */
  referenceTo: ApiName;
  /** Records that fill it. */
  filled: number;
  /** Records that leave it empty: the orphans. */
  empty: number;
  /** The records that can hold it, when not every one can: see {@link DataQualityFieldFill.outOf}. */
  outOf?: number;
}

/** One object a cleanup scan read. */
export interface CleanupObjectScan {
  status: 'scanned';
  objectApiName: ApiName;
  label: string;
  totalRecords: number;
  /**
   * The fields a person or an integration fills in, emptiest first, as a
   * data-quality scan counts them. Absent from a scan that did not count them.
   */
  fields?: DataQualityFieldFill[];
  /** Such fields the scan could not count, named so their absence is not read as full. */
  unmeasured?: DataQualityUnmeasuredField[];
  /** Null when the object has no `LastModifiedDate` to filter on. */
  stale: DataQualityStaleness | null;
  /** Lookups the business relies on that some records leave empty. */
  orphans: CleanupOrphans[];
  /** Null when there was no key the org can group records by. */
  duplicates: DataQualityDuplicates | null;
  keyFields: Array<{ fieldApiName: string; label: string }>;
  errors: DataQualityCheckError[];
  /**
   * Whether the connected user may delete its records, as the describe says:
   * false, the page offers the export and holds Delete back, with the reason.
   * Absent from a scan that did not say, which offers Delete as before.
   */
  deletable?: boolean;
}

/** One object of a cleanup scan, read or not. */
export type CleanupObjectResult = CleanupObjectScan | DataQualityObjectFailure;

/**
 * What `dataops:cleanup:scan` answers: per object, how filled each field a
 * person fills in is, the records nobody has modified for `staleDays`, the
 * orphans of each lookup the business relies on, and the values of a key more
 * than one record carries. Counts only.
 */
export interface CleanupScanResult {
  orgId: string;
  staleDays: number;
  scannedAt: ISODateString;
  /** Share of records that must fill a lookup for its empty ones to count as orphans. */
  orphanThreshold: number;
  bounds: DataQualityScanBounds;
  objects: CleanupObjectResult[];
}

/** Mass delete configuration */
export interface MassDeleteConfig {
  objectApiName: ApiName;
  query: string;
  hardDelete: boolean;
  batchSize: number;
  dryRun: boolean;
}

/** Storage optimization recommendation */
export interface StorageRecommendation {
  objectApiName: ApiName;
  currentRecords: number;
  currentSize: number;
  recommendation: 'archive' | 'delete' | 'compress' | 'optimize';
  estimatedSaving: number;
  reason: string;
}

// ─── Masking and backing up in slices ────────────────────────────────────────

/**
 * Where a set of slices stands: `open` while slices are left to take or to
 * mask, a run stopped part way included; `done` once every row it was for is
 * in a slice, masked or backed up; `abandoned` when the person gave it up,
 * its slices kept until they expire. `partial` is how a listing gives a
 * backup in slices that is not done: no run takes a backup up, so one
 * stopped part way is never open to resume — its slices restore as they are,
 * and a new backup takes every record again.
 */
export type SliceSetState = 'open' | 'done' | 'abandoned' | 'partial';

/**
 * Where one slice stands: `pending` before its snapshot, `masking` once its
 * snapshot holds it and its rows are written over, `masked` once each of its
 * rows was, `snapshotted` for a slice of a backup, which masks nothing, and
 * `restored` once a restore wrote its values back.
 */
export type SliceState = 'pending' | 'snapshotted' | 'masking' | 'masked' | 'restored';

/**
 * The codes a masking run, a backup or a restore in slices is refused or
 * stopped with: a set of the template left open on the org, which a new run
 * would write over; a slice deleted alone, whose set holds the way back;
 * more slices than a set holds; the disk short of what the slices take; the
 * run's key no longer the one its slices were masked with; an object the org
 * would not read a slice of, even halved; nothing open to give up; a host with
 * no backup files, which slices are written to; and a bound of requests that
 * does not reach the end of the first slice.
 */
export const SLICE_REFUSAL = {
  runOpen: 'SLICE_RUN_OPEN',
  deleteAlone: 'SLICE_DELETE_ALONE',
  tooMany: 'SLICES_EXCEEDED',
  diskShort: 'SLICE_DISK_SHORT',
  keyLost: 'SLICE_KEY_LOST',
  readTooHeavy: 'SLICE_READ_TOO_HEAVY',
  nothingToAbandon: 'NOTHING_TO_ABANDON',
  needsStore: 'SLICES_NEED_STORE',
  requestsTooLow: 'MAX_REQUESTS_TOO_LOW',
} as const;

/** How a plan's requests sit against what the org has left today, as Forge's Review says it. */
export type SliceBudgetVerdict = 'fits' | 'near' | 'exceeds' | 'unread';

/** One object of a run in slices, as its plan cuts it. */
export interface SlicePlanObject {
  objectApiName: string;
  /** Rows a slice holds at most: the rows a snapshot holds of one object. */
  size: number;
  /** Slices the object's rows make, from its count. */
  slices: number;
  /** Set when the count is the org's approximate one (`/limits/recordCount`): the org gave up counting. */
  approximate?: true;
}

/**
 * What a run in slices would cost, said before it is asked: the requests it
 * sends against what the org has left today, the Bulk API batches it uses —
 * none, it writes over REST —, the disk its snapshots take, and how long it
 * takes.
 */
export interface SlicePlan {
  /**
   * Requests the run sends, about, from the connection on: on a command line,
   * what the command reads before it writes among them.
   */
  requests: number;
  /**
   * Those of them it has sent once its first slice is masked, about: the least
   * a bound of requests may be. Absent when nothing is left to plan.
   */
  firstSlice?: number;
  /** What of them reads the snapshots, writes the rows over, and reads anything else. */
  parts: { snapshots: number; updates: number; reads: number };
  /** Bulk API batches: always none. */
  bulkBatches: 0;
  /** Bytes the snapshots take on this machine, about. */
  diskBytes: number;
  /** Bytes free where the snapshots go; absent when the disk did not say. */
  diskFree?: number;
  /** Seconds the run takes, about. */
  seconds: number;
  /**
   * Of a masking, the requests a verification of it once it ended sends more,
   * about: on a command line given `--verify`, held to the same bound.
   */
  verify?: number;
  /** The requests against what the org has left today. */
  apiBudget: {
    verdict: SliceBudgetVerdict;
    remaining?: number;
    max?: number;
    unread?: string;
  };
}

/** What a masking sends its org, about, from the connection on, and what its verification sends more. */
export type RunAndVerification = Pick<SlicePlan, 'requests' | 'verify'>;

/** A set of slices left open on an org, as a coverage names it: what a resume carries on. */
export interface SliceSetOpen {
  setId: string;
  /** When it last moved. */
  savedAt: string;
  /** Slices gone through of those it holds so far: every record sent, whatever the org answered. */
  done: number;
  total: number;
  /** The records those slices masked, had nothing to mask of, and the org refused. */
  recordsMasked?: number;
  /** Of those masked, the ones that keep a value in a field the org takes no other in. Absent when none. */
  recordsKeepingAValue?: number;
  recordsWithNothingToMask?: number;
  recordsRefused?: number;
  state: SliceSetState;
  /** Rows per slice. */
  size: number;
  /**
   * Rows its slices had masked that a restore or a rewind put back since,
   * which a resume masks again. Absent when none.
   */
  putBack?: number;
}

/** One slice as a run's result, a listing and a restore say it. */
export interface SliceSummary {
  index: number;
  objectApiName: string;
  snapshotId: string;
  /** Rows its snapshot holds. */
  rows: number;
  masked: number;
  /** Of those, the rows that keep a value in a field the org takes no other in. Absent when none. */
  keepAValue?: number;
  refused: number;
  /**
   * Rows it had masked that a restore or a rewind put back since, which the
   * resume of its set masks again. Absent when none.
   */
  putBack?: number;
  /** Rows of its snapshot deleted from the org since, which nothing masks or puts back. */
  deletedSince: number;
  nothingToMask: number;
  state: SliceState;
  /** Set on a slice of rows created during the run in a range already masked. */
  late?: true;
  /** Rows the slice was read with, when the org made it smaller than asked. */
  sizeUsed?: number;
  restoredAt?: string;
  /**
   * Set once put back but for some values: when, and the fields that held them.
   * The org refused them, or the user may not write the field, and its records
   * hold another value or were not compared with the backup.
   */
  restoredBut?: { at: string; fields: string[] };
}

/**
 * What a backup, or a set of slices, says of the rows it holds of an object,
 * beside their count.
 */
export interface BackupObjectNotes {
  objectApiName: string;
  /**
   * The fields of the object the backup did not keep, as the org answers
   * something else than their value: the classic encrypted fields the user it
   * read as reads masked, lacking View Encrypted Data, and the content of
   * files (`fileContents`). A restore leaves them as the org holds them. Kept,
   * the mask or the address was the value from before, and a restore wrote it
   * back over the real one. Absent when none.
   */
  notKept?: string[];
  /**
   * Why the org would not say whether that user has View Encrypted Data, in
   * its words, when it would not: the fields are left out all the same.
   */
  encryptedUnread?: string;
  /**
   * Of `notKept`, the fields that hold a file's content, such as an
   * attachment's `Body`, which a query answers as the address to download it
   * from. Absent when none.
   */
  fileContents?: string[];
  /**
   * The fields the backup keeps and a restore sends nothing back of: the user
   * it read as may not write them, whether Salesforce sets them itself, as it
   * does a case's `ClosedDate`, or that user has no edit access to them. A
   * restore leaves them as the org holds them, and names the records that
   * then hold another value. Absent when none.
   */
  notWritable?: string[];
  /**
   * Of tasks or events, how many of its rows the org has archived, which a
   * plain query leaves out. Absent when none.
   */
  archived?: number;
}

/** A set of slices of an org, as the backup listing gives it: one row whatever its slices. */
export interface BackupSetSummary {
  setId: string;
  orgId: string;
  kind: 'masking' | 'backup';
  state: SliceSetState;
  startedAt: string;
  lastActivityAt: string;
  /** Rows per slice. */
  size: number;
  totalRecords: number;
  /** The template a masking set was masked with. */
  templateId?: string;
  slices: SliceSummary[];
  /** Per object, the filter its rows were held to. */
  wheres?: Record<string, string>;
  /** The objects a backup in slices has something to say of, beside their rows. */
  notes?: BackupObjectNotes[];
  /** The slices whose records are not on this host, by number, as a backup's listing says its objects. */
  slicesNotHere?: number[];
  /** Set when no slice has its records on this host: nothing can be restored from it. */
  nothingHere?: true;
  /** What DataOps erased of a person since the set began, as a backup's listing says it. */
  erasedSince?: RewindErasedSince;
  /**
   * Of a backup in slices, whether the user it read the org as held View All
   * Data: without it, the set holds what that user saw.
   */
  readAs?: ReadAs;
  /** Of a masking, how many records someone changed as it wrote, as a backup's listing says it. */
  changedAsItWrote?: number;
  /** Of a masking that did not end, what a resume carries on from it, as a backup's listing says it. */
  awaitedBy?: MaskingWaiting;
}

/** What a masking run, or a backup, in slices says of its set once it ends. */
export interface SliceSetResult {
  setId: string;
  size: number;
  state: SliceSetState;
  objects: Array<{ objectApiName: string; slices: SliceSummary[] }>;
  /** Rows created during the run in a range already masked, which no slice holds yet. */
  lateRecords: number;
  /**
   * Requests the run sent, as the org counts them: on a command line, every one
   * of the command's, from the connection on.
   */
  requestsSpent: number;
  /** Set when the run stopped between two slices on its `maxRequests`, or on the org's day. */
  stoppedOnBudget?: true;
  /**
   * Set when it stopped so with every record it counted gone through: what is
   * left is the check of those created while it went, which a resume makes,
   * in about that many requests, what it reads first and the records the org
   * refused, which it sends again before the check, among them.
   */
  lastCheckLeft?: { requests: number };
  /**
   * Set when something else stopped a masking between two slices: a disk with
   * no room for the next, an object grown past the slices a set holds, a slice
   * the org would not read in time or whose backup was not taken.
   */
  stoppedFor?: RunNotice;
  /** Whether rows are left that no slice holds yet: the run stopped before its last slice. */
  slicesLeft: boolean;
  /**
   * The objects gone through whose records created during the run, in a
   * range a slice had masked or past the last, were not counted: the org
   * refused the count, or a stop came first. The set stays open, and a resume
   * counts them and masks those it finds.
   */
  lateNotCounted?: string[];
}

/** What a file read as a masking template holds wrong. */
export type TemplateFileProblemCode =
  /** Of the file: longer than a template's, no JSON, or not a name and rules. */
  | 'tooLong'
  | 'notJson'
  | 'shape'
  /** Keys a template does not take, the salt of a digest apart: the run draws its own. */
  | 'keys'
  | 'salt'
  | 'nameMissing'
  | 'nameLong'
  | 'noRule'
  | 'tooManyRules'
  /** Of a rule: its field, its method, or a setting of it. */
  | 'fieldInvalid'
  | 'twice'
  | 'method'
  /** A key beside its field and its method, a setting written out of its `config` most of all. */
  | 'ruleKeys'
  | 'settingKeys'
  | 'settingNotTaken'
  | 'constantValueMissing'
  | 'maskKeepLastInvalid'
  | 'truncateLengthMissing'
  /** Anything else that is not of the kind it should be. */
  | 'value';

/**
 * One thing a file holds wrong: of a rule, by its number from 1 and its field,
 * or of the file. Its code and what its words hold are for the page, its
 * message for the log.
 */
export interface TemplateFileProblem {
  rule?: number;
  field?: string;
  code: TemplateFileProblemCode;
  params?: Record<string, string | number>;
  message: string;
}

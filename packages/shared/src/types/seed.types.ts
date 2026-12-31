import type { MutedAutomation, MutePlan } from '../utils/automation-mute.js';
import type { RequiredFieldUnmapped } from '../utils/required-fields.js';
import type { SeedObjectRecords } from '../utils/seed-objects.js';
import type { UUID, ISODateString, ApiName, StorageFitBudget } from './common.types.js';
import type {
  ForgeCalledFlowUnread,
  ForgeContactPointKind,
  ForgeContactPointRefusal,
  ForgeEmailLimit,
  ForgeSweepResult,
  ForgeTargetAutomationUnread,
  ForgeUndoMark,
  ForgeUndoObjectResult,
  ForgeUndoStatus,
  RunDeliverability,
} from './forge.types.js';
import type { RunCheckpointInfo, RunCheckpointRequest } from './checkpoint.types.js';
import type { ProductionEndpoints } from './env.types.js';
import type { RunRemovalCall } from './sync.types.js';
import type { RunNotice } from './restoreEnded.types.js';

/** Seed generation strategy */
export type SeedStrategy = 'ai' | 'faker' | 'template' | 'csv_import' | 'clone';

/** Field generation rule type */
export type FieldRuleType =
  | 'static'
  | 'random'
  | 'sequence'
  | 'formula'
  | 'reference'
  | 'picklist_random'
  | 'ai_generate'
  | 'faker'
  | 'regex'
  | 'from_csv';

/** Seed template — full configuration for a seed operation */
export interface SeedTemplate {
  id: UUID;
  name: string;
  description: string;
  version: number;
  strategy: SeedStrategy;
  objects: SeedObjectConfig[];
  /**
   * Lookups filled from a parent object's records, at most one per child
   * object. Without one, a lookup to an object of the run takes a random
   * record of it through its `reference` rule.
   */
  relations?: SeedRelation[];
  aiPersona?: string;
  /**
   * Whether the email addresses and phone numbers the template sets itself —
   * a fixed value, a sequence, a pattern, a pick, a row — are written as it
   * holds them. Absent, one someone may be reached at is replaced by one that
   * reaches nobody, and the object's result names its field.
   */
  keepContactPoints?: boolean;
  tags: string[];
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

/**
 * A lookup of a generated object, filled from a parent object's records.
 *
 * The relation also decides how many records the child object gets: each
 * parent receives what `distribution` gives it. The child's `recordCount` is
 * the most the run writes for it — the figure the plan and the production
 * guard counted — so a relation never writes more than was confirmed.
 */
export interface SeedRelation {
  /** The generated object whose lookup is filled. */
  childObject: ApiName;
  /** The lookup field of the child, e.g. `AccountId`. */
  lookupField: string;
  /** The object the lookup points at. */
  parentObject: ApiName;
  /** Where the parent records come from. */
  parents: SeedRelationParents;
  /** How many children each parent receives. */
  distribution: SeedRelationDistribution;
}

/**
 * Where a relation's parents come from: the records this run writes for the
 * parent object, records the org already holds, picked by a SOQL filter, or
 * records named by their ids.
 */
export type SeedRelationParents =
  | { kind: 'generated' }
  | {
      kind: 'existing';
      /** A SOQL WHERE condition, without the keyword. Absent, any record will do. */
      where?: string;
      /** The most parent records read from the org. */
      limit: number;
    }
  | {
      kind: 'records';
      /**
       * The parents' ids, 15 or 18 characters, in the order the children are
       * placed under them, each once: records another run created, which an
       * environment hands over. At most as many as a relation reads of the
       * org's own (`SEED_RELATION_LIMITS.maxExistingParents`). A filter of
       * `Id IN (…)` would hold some ninety of them in the 2,000 characters a
       * `where` takes; a list holds the bound, and needs no query text.
       */
      ids: string[];
    };

/**
 * How many children each parent receives: exactly `count`; a whole number
 * drawn between `min` and `max`; or `ratio` on average, spread evenly — 0.5
 * gives a child to every other parent, 1.5 alternates one and two.
 */
export type SeedRelationCountedDistribution =
  | { mode: 'perParent'; count: number }
  | { mode: 'range'; min: number; max: number }
  | { mode: 'ratio'; ratio: number };

/**
 * How a relation places its children: by count over the parents in the order
 * they were written ({@link SeedRelationCountedDistribution}), or `byKey`,
 * each row of the child under the row of the parent its `parentKey` names.
 *
 * Placed by rank, a parent the org refused moved every child after it one
 * parent on: the child meant for the fourth contact landed under the fifth.
 * By key, the children of a refused row are not written, and named.
 */
export type SeedRelationDistribution = SeedRelationCountedDistribution | { mode: 'byKey' };

/**
 * One record of an object written with these values as they are, rather
 * than generated from rules: what a scenario compiles to, where a case, its
 * comments and its contact have to agree with one another.
 */
export interface SeedRow {
  /** Names the row among its object's, each once: what a child row's `parentKey` gives. */
  key: string;
  /**
   * The record's fields. Each still goes through what every generated value
   * goes through: an address or a phone number made to reach nobody, a text
   * cut to the field's length.
   */
  values: Record<string, string | number | boolean | null>;
  /** The row of the parent object this row is placed under, by a `byKey` relation. */
  parentKey?: string;
}

/** Per-object seed configuration */
export interface SeedObjectConfig {
  objectApiName: ApiName;
  recordCount: number;
  recordTypeId?: string;
  fieldRules: FieldRule[];
  excludedFields: string[];
  insertOrder: number;
  batchSize: number;
  /**
   * Written when the org has the object and the user may create its records;
   * skipped otherwise, saying why, without making the run partial: an object
   * a feature brings, which a template meant for any org cannot count on
   * (Knowledge articles, where Knowledge is off).
   */
  optional?: boolean;
  /**
   * The records written, one per row, in order: `recordCount` is their
   * number. A rule still fills a field no row gives a value; a row's value
   * wins over the rule's.
   */
  rows?: SeedRow[];
  /**
   * Of an Account entry a run writes beside one of person accounts: that its
   * own are business accounts. Set by the run from their record types, never
   * read from a template.
   */
  accountKind?: 'business';
}

/**
 * A record type a seed can give an object's records, as the target offers it
 * to the running user: active, open to them, never the master.
 */
export interface SeedRecordTypeOption {
  recordTypeId: string;
  developerName: string;
  /** Its label, in the org's language. */
  label: string;
  /** A person account's record type: accounts of it are written as person accounts. */
  person: boolean;
  /** The running user's default: the records' type when none is chosen. */
  isDefault: boolean;
}

/** Field generation rule */
export interface FieldRule {
  fieldApiName: string;
  /** Describe type of the field (e.g. 'string', 'currency'), when the author knew it. */
  fieldType?: string;
  ruleType: FieldRuleType;
  config: FieldRuleConfig;
}

/** Field rule configuration — varies by rule type */
export interface FieldRuleConfig {
  staticValue?: string | number | boolean;
  fakerMethod?: string;
  fakerLocale?: string;
  sequenceStart?: number;
  sequenceStep?: number;
  sequencePrefix?: string;
  formula?: string;
  referenceObject?: string;
  picklistValues?: string[];
  regexPattern?: string;
  csvColumn?: string;
  minValue?: number;
  maxValue?: number;
  minLength?: number;
  maxLength?: number;
  aiPrompt?: string;
}

/** Seed execution result */
export interface SeedExecutionResult {
  templateId: UUID;
  /**
   * What the run muted of the target's automation, when it was asked to
   * (`muteAutomation`): the permission sets assigned to the user it wrote as
   * for its duration, what they silenced, what still ran, and whether they
   * were taken back. Absent when it was not asked.
   */
  mutedAutomation?: MutedAutomation;
  /**
   * The checkpoint of what the run writes, when it was asked to take one
   * before its first write (`checkpointFirst`): taken, or deleted as the run
   * wrote nothing. The run's file keeps it on a line of its own. Absent when
   * it was not asked.
   */
  checkpoint?: RunCheckpointInfo;
  /**
   * The user the run wrote as, by Salesforce id, as its run file keeps it:
   * what a removal's sweep holds the records the target's automation made
   * to. Absent from a run recorded before it was kept.
   */
  runUserId?: string;
  operationId: UUID;
  status: 'success' | 'partial' | 'failure';
  objectResults: SeedObjectResult[];
  totalRecordsCreated: number;
  totalRecordsFailed: number;
  /**
   * Set when a call of the run was sent and never answered: its records are
   * counted as failed, and the org may hold them. Absent otherwise.
   */
  mayHaveWritten?: true;
  duration: number;
  timestamp: ISODateString;
  /**
   * Set when a cancel stopped the run before it had written every object. The
   * objects listed are the ones it reached, and the records they created stay
   * in the org; its status is never `success`.
   */
  cancelled?: boolean;
  /**
   * Set beside `cancelled`: the records the run was to create and never sent,
   * by object, of the one the stop cut and of each it never reached, or had
   * skipped. Counted out of what it reached alone, a seed stopped at 26 of
   * its 35 records read as one that wrote its 26. Absent when the stop kept
   * none from it.
   */
  notSent?: SeedObjectRecords[];
  /**
   * Set beside `cancelled` when nobody asked for the stop: the run's own file
   * could not take the line of a call, so the call was not sent, nor any
   * after it. Why, in the run's words, with what the disk said: the object it
   * stopped at has it among its `errors` too.
   */
  stoppedByFile?: string;
  /** Set for a seed of a scenario pack: what its agent's test file is written from. */
  scenario?: SeedScenarioRunInfo;
  /**
   * What the run did with the Knowledge articles it wrote once every object
   * was in the org: each published, each closed case linked to the article of
   * its topic. Absent from a run that was asked to do neither. A refusal of
   * either leaves a run that wrote everything partial: an article left in
   * draft is one an agent may never be given to read.
   */
  knowledge?: SeedKnowledgeOutcome;
}

/**
 * What a scenario's seed kept for its agent's test file: the pack, how many
 * tests it makes and how many of their open cases the run wrote, and whether
 * the companion file that keeps their ids beside the run's could be written.
 */
export interface SeedScenarioRunInfo {
  packId: string;
  packName: string;
  tests: number;
  /** The open cases the run wrote, which the tests are said about. */
  openCasesWritten: number;
  /** The open cases the pack compiled to. */
  openCases: number;
  /**
   * `kept`: the companion file was written. `none`: no open case was written,
   * so there is nothing for a test to be about. `failed`: it could not be
   * written, with why: the test file cannot be written from this run.
   */
  companion: { kind: 'kept' } | { kind: 'none' } | { kind: 'failed'; message: string };
}

/**
 * What a seed did with the Knowledge articles it wrote, once every object was
 * written (`seedKnowledge`): published them, and linked each closed case to
 * the article that answers it (`CaseArticle`). Every call is one of the run's,
 * kept with it, so that its removal reads what they changed as the run's own.
 */
export interface SeedKnowledgeOutcome {
  /**
   * Why none of it was done, when none was: the org has no Knowledge, or the
   * run wrote no article.
   */
  skipped?: string;
  /** The articles it was asked to publish, and what became of them. Absent when it was not asked to. */
  publish?: SeedKnowledgeStep;
  /** The closed cases it was asked to link to their articles, and what became of them. */
  links?: SeedKnowledgeStep;
}

/** One step of {@link SeedKnowledgeOutcome}: how many were asked, done, and why the others were not. */
export interface SeedKnowledgeStep {
  asked: number;
  done: number;
  /**
   * Each one not done, by the key of its row (the article's, the case's), and
   * why: in the org's words when it refused, in the run's when it was not sent.
   */
  notDone: Array<{ key: string; reason: string }>;
}

/** Records of an object a seed never sent, and why. */
export interface SeedObjectSkipped {
  /** The line of the object's `errors` that says why. */
  reason: string;
  /** How many records the template asks for that it stands for. */
  records: number;
}

/** Per-object seed result */
export interface SeedObjectResult {
  objectApiName: ApiName;
  recordsCreated: number;
  recordsFailed: number;
  createdIds: string[];
  errors: string[];
  /**
   * What the run says of how it wrote the object, which is no error: where a
   * relation stopped, the fields it was written without, how it cut its calls
   * once a limit of the target's automation refused one, and what that cost.
   * Absent when it says nothing. Kept among `errors`, the note of a seed that
   * wrote every record was counted as an error by whoever counted them.
   */
  notes?: string[];
  /**
   * Set on the result posted to the webview when createdIds or errors hold
   * only their first entries. recordsCreated and recordsFailed stay whole.
   */
  truncated?: boolean;
  /**
   * AI fields of this object that received a generated sentence instead of
   * an AI value for at least one record. Absent when every AI field got one.
   */
  aiFallback?: SeedAiFallback;
  /**
   * Set when the object was optional in the template and the org did not take
   * it: skipped, its errors saying why, and the run's status left as the
   * other objects make it.
   */
  optional?: boolean;
  /**
   * What was skipped of the object before anything was sent for it: each
   * reason, a line of `errors`, with the records of the template it stands
   * for. They count neither as created nor as failed. Absent when nothing was.
   */
  skipped?: SeedObjectSkipped[];
  /**
   * The contact roles linked to the one the platform wrote itself as it took
   * an opportunity the run created, for the contact the opportunity went in
   * with, or the relations of contacts with accounts linked to the one the
   * org holds of the two — the platform makes that of a contact with its own
   * account —, rather than written beside it: not among `recordsCreated`; how many
   * an update gave the fields the run generated for them, and what the target
   * answered one it refused. Absent when none.
   *
   * `toAnotherOfTheRun`: of the records, the relations generated for a contact
   * and an account another relation of the run joins already, linked to that
   * one, which the platform did not write; absent when none.
   */
  writtenByThePlatform?: {
    records: number;
    given: number;
    refusal?: string;
    toAnotherOfTheRun?: number;
  };
  /**
   * Per field, the rows a validation rule of the target refused on an address
   * or a phone number the seed drew, which reaches no one, that went in under
   * another form of it — an address under `.test`, a number in another layout
   * of the same fictional one — or without the field once every form was
   * refused. Absent when the target refused none.
   */
  contactPointForms?: Array<Omit<ForgeContactPointRefusal, 'objectApiName'>>;
  /**
   * The fields whose email address or phone number, set by the template,
   * someone may be reached at: the records got one that reaches nobody in its
   * place (`SeedTemplate.keepContactPoints`). Absent when none was replaced.
   */
  contactPointsReplaced?: Array<{ field: string; kind: ForgeContactPointKind }>;
  /**
   * What a limit of the target's automation cost the object, in figures: its
   * `notes` say it in English. Absent when no limit refused a call of it.
   */
  limitCost?: SeedLimitCost;
}

/**
 * Why AI fields received generated sentences: the AI call answered nothing
 * (AI is off or the call was refused), or its answer left values out.
 */
export interface SeedAiFallback {
  fields: string[];
  reason: 'no-answer' | 'short-answer';
}

/** Seed data plan — preview of what will be created */
export interface SeedDataPlan {
  objects: SeedDataPlanObject[];
  totalRecords: number;
  estimatedApiCalls: number;
  estimatedDuration: number;
  grappeRecommended: boolean;
}

/** Per-object preview in the seed data plan */
export interface SeedDataPlanObject {
  objectApiName: ApiName;
  recordCount: number;
  sampleRecords: Record<string, unknown>[];
  dependsOn: string[];
}

// ── Schema Analysis (ERD) ────────────────────────────────

/** Salesforce field metadata from describe */
export interface SeedFieldInfo {
  apiName: string;
  label: string;
  type: string;
  required: boolean;
  defaultValue: unknown;
  picklistValues?: string[];
  referenceTo?: string;
  unique: boolean;
  externalId: boolean;
  maxLength?: number;
}

/** Relationship between two objects */
export interface SeedRelationship {
  fieldName: string;
  targetObject: string;
  type: 'Lookup' | 'MasterDetail';
  required: boolean;
}

/** Object node in the ERD graph */
export interface ObjectNode {
  apiName: string;
  label: string;
  recordCount: number;
  fields: SeedFieldInfo[];
  relationships: SeedRelationship[];
}

/** ERD data: the objects of a seed, their links and the order to insert them in */
export interface ERDData {
  nodes: ObjectNode[];
  edges: ERDEdge[];
  insertionOrder: string[];
  circularDeps: string[][];
  warnings: string[];
}

/** Edge in the ERD graph */
export interface ERDEdge {
  source: string;
  target: string;
  field: string;
  type: 'Lookup' | 'MasterDetail';
}

// ── Smart Field Generation ───────────────────────────────

/** Field generation mode carried by a {@link FieldGenerationConfig}. */
export type FieldGenerationMode =
  | 'auto'
  | 'faker'
  | 'fixed'
  | 'sequence'
  | 'null'
  | 'picklist_random';

/** Configuration for generating a single field */
export interface FieldGenerationConfig {
  fieldName: string;
  fieldType: string;
  generationMode: FieldGenerationMode;
  fakerMethod?: string;
  fixedValue?: unknown;
  sequencePattern?: string;
  constraints: FieldGenerationConstraints;
}

/** Constraints on generated field values */
export interface FieldGenerationConstraints {
  required: boolean;
  unique: boolean;
  maxLength?: number;
  minLength?: number;
  picklistValues?: string[];
  min?: number;
  max?: number;
  /** Whether this field is a multipicklist (values separated by semicolons) */
  multipicklist?: boolean;
}

// ── Validation Rule Pre-Check ────────────────────────────

/** Constraint extracted from a validation rule formula */
export interface VRFieldConstraint {
  /** Field API name referenced in the formula */
  fieldName: string;
  /** Type of constraint detected */
  constraintType: 'required' | 'picklist_value' | 'length' | 'regex' | 'cross_field';
  /** Expected picklist value (for picklist_value constraints) */
  expectedValue?: string;
  /** Minimum length (for length constraints) */
  minLength?: number;
  /** Maximum length (for length constraints) */
  maxLength?: number;
  /** Regex pattern (for regex constraints) */
  regexPattern?: string;
  /** Related field name (for cross_field constraints) */
  relatedField?: string;
}

// ── CSV Import ──────────────────────────────────────────────

/** Mapping between a CSV column header and a Salesforce field. */
export interface CsvColumnMapping {
  csvHeader: string;
  sfFieldApiName: string;
  sfFieldType: string;
  sfFieldLength: number | null;
}

/** Full payload for a CSV import execution request. */
export interface CsvImportConfig {
  orgId: string;
  objectApiName: string;
  records: Record<string, string>[];
  columnMappings: CsvColumnMapping[];
  externalIdField?: string;
  /**
   * Take a checkpoint of the object the import writes before its first write
   * (`RunCheckpointRequest`), as a seed does. Absent, no checkpoint is taken.
   */
  checkpointFirst?: RunCheckpointRequest;
  /**
   * Write the email addresses and phone numbers as the file holds them (Keep
   * emails and phone numbers as they are). Absent or false, every address
   * goes in under `.invalid` and every phone number as a fictional one, as a
   * clone from an org writes them.
   */
  keepContactPoints?: boolean;
}

/**
 * The form a field takes its cells in: a dot for a decimal, an ISO date, `true`
 * or `false`; and, of the lookups of an email, which the org takes unchecked,
 * the Id of a record it holds.
 */
export type CsvCellForm = 'number' | 'date' | 'datetime' | 'checkbox' | 'heldRecord';

/** A row an import did not send, for a cell its field could not read. */
export interface CsvRowNotSent {
  /** What the result's errors say of it, in English. */
  said: string;
  row: number;
  column: string;
  /** How to write the cell. */
  expected: CsvCellForm;
}

/** Single validation error found in CSV data. */
export interface CsvValidationError {
  row: number;
  column: string;
  field: string;
  errorType:
    | 'type_mismatch'
    | 'missing_required'
    | 'length_exceeded'
    | 'duplicate_external_id'
    | 'invalid_picklist';
  /** What is wrong, in the extension's English: the page has words of its own for each type. */
  message: string;
  /** Of a type mismatch, the form the field takes, which the page says in its language. */
  expected?: CsvCellForm;
  /** Of a length exceeded, the characters the field takes at most, and those of the value. */
  maxLength?: number;
  length?: number;
  /** Of a value given twice to a unique field, the first row that gives it. */
  firstRow?: number;
  /** Of an account's row that gives no name, the field that names each kind of account. */
  names?: { business: string; person: string };
  value: string;
}

/** Result of validating CSV data against Salesforce metadata: every row is read. */
export interface CsvValidationResult {
  valid: boolean;
  /** The first errors, as the page lists them. */
  errors: CsvValidationError[];
  /** Every error found, listed or not. */
  errorCount: number;
  /** The rows holding at least one error. */
  errorRowCount: number;
  /**
   * Of these, the rows the import does not send: a number, a date or a
   * checkbox of theirs cannot be read. Absent when there is none.
   */
  unsentRowCount?: number;
  /**
   * The fields every new record needs that no column goes to and the org gives
   * no value itself: it refuses every row for one, unless its own automation
   * fills it. Absent when there is none.
   */
  requiredUnmapped?: RequiredFieldUnmapped[];
  /**
   * The values outside the list of a picklist the org calls unrestricted, by
   * field, a standard status such as a case's among them: the import writes
   * them, so they are counted and refuse nothing. Absent when there is none.
   */
  unlistedValues?: { field: string; count: number }[];
  /** The values {@link unlistedValues} counts. */
  warningCount: number;
}

/**
 * What a Salesforce limit an automation of the target hit cost the records of
 * an object a CSV import, a copy from another org or a seed wrote, in
 * figures: the page words them in its language.
 */
export interface SeedLimitCost {
  /** The trigger the refusal named; absent for a Flow's, or when it named none. */
  automation?: string;
  /** The limit, in Salesforce's words: "Too many SOQL queries". */
  limit: string;
  /** The records of the first call refused. */
  from: number;
  /** The records a call the run went down to; absent when it cut none. */
  size?: number;
  /** The API requests the smaller calls took. */
  extraCalls: number;
  /** The records left refused as the limit is passed by one sent on its own. */
  refusedAlone: number;
  /** The records left refused with no smaller call to try them in. */
  notTried: number;
  /** The smaller calls the run could make: 0 when the day's API requests allowed none. */
  allowed: number;
  /**
   * What became of the records a Bulk API job was refused for the limit and
   * that went again through REST: written; in a call that broke once sent,
   * which the org may hold; left refused by a stop. Absent when none did.
   */
  jobRowsAgain?: { written: number; mayHaveWritten: number; left: number };
}

/** Validation rule analysis result */
export interface VRCheckResult {
  ruleName: string;
  objectName: string;
  formula: string;
  errorMessage: string;
  potentialConflicts: string[];
  risk: 'low' | 'medium' | 'high';
  /** Structured constraints extracted from the formula */
  fieldConstraints: VRFieldConstraint[];
}

/** Why no removal of a Seed run can run now. */
export type SeedRemovalRefusalCode = 'GUARD_BLOCKED' | 'NO_GUARD' | 'ORG_GONE' | 'RUNNING';

/**
 * What a Seed run created, as the extension keeps it, and what a removal of
 * it takes: read from what the run kept, nothing asked of the org but the
 * Bulk API job a run whose window closed left under way.
 */
export interface SeedRunRemovalInfo {
  /** The run, by its result's `operationId`, or the id a CSV import or a clone answered with. */
  runId: string;
  /** The org it wrote to. */
  targetOrgId: string;
  /**
   * Which of the Seed page's ways wrote it, when not the generator: a CSV
   * import, or a clone from another org. Absent for a seed.
   */
  origin?: 'csv' | 'clone';
  /**
   * The pipeline whose Seed step ran the seed, by its name: absent for a seed
   * from the Seed page. A pipeline's seed is kept, listed and taken back as
   * the page's are, and nobody watched it write.
   */
  pipeline?: { name: string };
  /** The org a clone read from. */
  sourceOrgId?: string;
  /** When the run started, by this machine's clock. */
  startedAt: ISODateString;
  /**
   * When it ended, by this machine's clock; for a run that did not end, when
   * it last wrote.
   */
  endedAt: ISODateString;
  /**
   * Set for a run kept with no end: it stopped part way — its window closed,
   * the extension stopped under it, or its file took no more lines — and what
   * is kept is what it had written until then, removable as any run's.
   */
  unfinished?: true;
  /**
   * Set for a run its own file stopped, as the audit trail says it: the disk
   * took no more lines of it, so the file cannot say why it has no end.
   */
  stoppedByFile?: true;
  /**
   * Of a run that stopped part way, the call it had under way, which no line
   * of its file answers: the rows of it the target took are in the org and
   * not in `created`, until a line of the call says them. Or, `broke`, a
   * call that broke once it was out, its answer never back, which a run
   * that went on, or ended, names until a sweep settles it. `job` for a
   * call that went as a Bulk API job, read back by its id (`jobs`), which no
   * sweep settles. `at` is when a call that is no job went, by this machine's
   * clock, as `--accept-unread-call` names it.
   */
  inFlight?: { objectApiName: string; rows: number; at?: string; broke?: true; job?: true };
  /**
   * Set, with `inFlight`, for a run that kept no user it wrote as, created
   * nothing and wrote over nothing, and has no Bulk API job unanswered: no
   * sweep or list can look for what that user created in the call's window,
   * and the call is settled at the person's word alone
   * (`--accept-unread-call`), which a command line takes in a production org
   * too, as a Sync run's.
   */
  userUntold?: true;
  /**
   * The Bulk API jobs of the run no line of its file answers, read back by
   * their ids as the run is listed: `running` while the org still runs one,
   * `unread` for one the org can no longer be asked about, which the command
   * line's removal accepts at the person's word. Absent when none.
   */
  jobs?: Array<{
    objectApiName: string;
    rows: number;
    job: string;
    state?: 'running' | 'unread';
  }>;
  /**
   * The run's file, for the command line the card names: given with `jobs` or
   * a call; and with a refusal of Production Guard, for the Ids its lines give.
   */
  runFile?: string;
  /**
   * Set for a run still writing in this window: it has no end yet because it
   * has not ended, not because its window closed. Its removal is refused
   * until it ends, as a Sync run's is.
   */
  running?: true;
  /**
   * Set for a run another window is writing now — the process its file names
   * is alive — read as one that stopped, it was listed as partial, and its
   * open Bulk API job aborted. Its removal is refused until it ends.
   */
  runningElsewhere?: true;
  /** Records it created, in all. */
  created: number;
  /**
   * The objects it wrote, in the order it first wrote each: those it created
   * records of, then those it wrote over records of. What the history's mark
   * of a rewind names as outside the checkpoint. Absent from a line listed
   * before it was told.
   */
  objects?: string[];
  /**
   * What a removal takes now, per object, the last object written first.
   * Empty once removals took them all.
   */
  left: Array<{ objectApiName: string; count: number }>;
  /** What the removals of it did, once one took some. */
  removed?: ForgeUndoMark;
  /**
   * Once a removal marked it: what it created, per object, in the order a
   * removal takes them — what a removal asked to take every record again
   * (`again`) sets out to take, once an undo of a checkpoint's rewind
   * brought back records that removal had found gone.
   */
  createdByObject?: Array<{ objectApiName: string; count: number }>;
  /**
   * Why no removal can run now; absent when one can. Once removals took all
   * it created, why none taking every record again could.
   */
  refusal?: { code: SeedRemovalRefusalCode; message: string };
  /**
   * Set for a scenario's seed that kept its companion file: the pack it was
   * seeded from, and the agent its test file was last written for, once one was.
   */
  scenario?: { packId: string; agent?: string };
  /**
   * The checkpoint the run took of what it writes before its first write, as
   * its file's `checkpoint` line keeps it: the history offers to rewind to
   * it. Absent when the run took none.
   */
  checkpoint?: RunCheckpointInfo;
}

/**
 * A Seed run the runs kept on this machine dropped to stay within the bound
 * on the bytes their files take, its records still in its org: what is kept
 * of it once its file is gone, ids none, so that the run asked for again is
 * said with what it left and where, and not as one that created nothing.
 */
export interface SeedRunDropped {
  /** The run, by the id its file was kept under. */
  runId: string;
  /** The org it wrote to, as its file named it. */
  targetOrgId: string;
  /** Which of the Seed page's ways wrote it, when not the generator. */
  origin?: 'csv' | 'clone';
  /** When the run started, by this machine's clock. */
  startedAt: ISODateString;
  /** When its file was dropped. */
  droppedAt: ISODateString;
  /** What a removal of it would still have taken, per object, the last object written first. */
  left: Array<{ objectApiName: string; count: number }>;
}

/** What removing what a Seed run created did, object by object, the last written first. */
export interface SeedRemovalResult {
  runId: string;
  /**
   * What the run muted of the target's automation, when it was asked to
   * (`muteAutomation`): the permission sets assigned to the user it wrote as
   * for its duration, what they silenced, what still ran, and whether they
   * were taken back. Absent when it was not asked.
   */
  mutedAutomation?: MutedAutomation;
  status: ForgeUndoStatus;
  /** Whether records modified since the run, and what was added to them since, went too. */
  includeChanged: boolean;
  objects: ForgeUndoObjectResult[];
  /** When the removal ended, ISO 8601. */
  finishedAt: ISODateString;
  /** Set on a removal of what an earlier one left: when that one ended, ISO 8601. */
  leftBy?: ISODateString;
  /**
   * What the sweep asked with the removal took, before the run's records went:
   * what the target's automation created during the run, as its user.
   */
  sweep?: ForgeSweepResult;
  /**
   * The names of the users `redatedByAutomation` names, in `objects` and in
   * `sweep`, by Id: a user the org did not name is left out. Absent when none
   * is named.
   */
  userNames?: Record<string, string>;
  /**
   * Of a run that stopped during a REST call, what the removal made of it:
   * settled by its sweep, or still named, and why. Absent when the run
   * stopped during none.
   */
  inFlightCall?: RunRemovalCall;
  /**
   * What it says beside its counts, for a page to word it: what it could not
   * read, keep or give back, and what is left to do. Set on the answer a page
   * is sent alone; the command line prints the same, and its `--json` has none.
   */
  notices?: RunNotice[];
}

/**
 * One flow, Apex trigger, Process Builder process or workflow rule of an org
 * that runs as a seed creates the records of an object, as the confirmation
 * says it before anything is written.
 */
export interface SeedAutomationEntry {
  kind: 'flow' | 'trigger' | 'process' | 'workflowRule';
  /** The flow's, process's or rule's label, or the trigger's name. */
  name: string;
  /** Before the record is saved, after it, or both. */
  when: 'before' | 'after' | 'beforeAndAfter';
  /** Its email actions: each sends one email a record created, whatever path it is on. */
  emails: number;
  /** What else it sends out of the org. */
  messages: Array<'notification' | 'outbound' | 'sms'>;
  /** The objects its record-create elements create. */
  creates: string[];
  /** Whether part of it runs once the save is committed, out of reach of any rollback. */
  afterCommit: boolean;
  /**
   * The custom permissions that keep it from doing anything for the user who
   * holds them, and whether the user the seed writes as does; `held` is
   * absent when that could not be read.
   */
  bypasses: Array<{ name: string; held?: boolean }>;
  /** True when the user the seed writes as holds one of them: it does nothing for this seed. */
  keptQuiet: boolean;
  /** Its start condition, or its definition, could not be read: what it does is not known. */
  unread: boolean;
  /** Of one unread, the package, by its namespace, that hides its definition. Absent for any other. */
  hiddenByPackage?: string;
  /** The flows it calls whose definition could not be read, each with the package that hides it; absent for none. */
  callsUnread?: ForgeCalledFlowUnread[];
}

/** What runs as a seed creates the records of one object. */
export interface SeedAutomationObject {
  objectApiName: string;
  entries: SeedAutomationEntry[];
}

/** The emails one record of an object makes an org send against one daily limit. */
export interface SeedEmailsPerRecord {
  objectApiName: string;
  limit: ForgeEmailLimit;
  perRecord: number;
  /** The flows, processes and rules that send them, by label. */
  sentBy: string[];
  /**
   * Set on the single emails of an object whose records fire email alerts,
   * where the org counts its alerts against its single emails too: the
   * alerts are among `perRecord`.
   */
  alertsAmong?: true;
}

/**
 * A custom permission that keeps quiet what fires as the records are
 * created, which the user the seed writes as does not hold, and the smallest
 * permission set of the org that includes it; absent when none does or the
 * permission sets could not be read.
 */
export interface SeedBypassWay {
  permission: string;
  permissionSet?: string;
}

/**
 * What an org runs as a seed creates its records, read before the first is
 * written: what the confirmation shows, and what the seed's email gate holds
 * the record counts to.
 */
export interface SeedAutomationPreview {
  /** The org, as the panel names it. */
  org: string;
  /** The objects the read looked at. */
  objectsRead: string[];
  /** The objects on which something runs as their records are created, in the order asked. */
  objects: SeedAutomationObject[];
  /** The emails one record of each object makes the org send, per daily limit. */
  emailsPerRecord: SeedEmailsPerRecord[];
  /**
   * What the org has left today of its daily email limits; absent when no
   * record sends any, or when they could not be read (`limitsUnread`).
   */
  limits?: Partial<Record<ForgeEmailLimit, { max: number; remaining: number }>>;
  /** Why the org's email limits could not be read. */
  limitsUnread?: string;
  /**
   * Whether the email alerts of the org count against its single emails too,
   * as they do on an org held to the fifteen a day of a Developer Edition.
   */
  alertsAsSingle: boolean;
  /** The bypasses the user the seed writes as does not hold, and how each is had. */
  bypasses: SeedBypassWay[];
  /** The bypasses the user the seed writes as holds: what they keep quiet stays quiet. */
  bypassesHeld: string[];
  /**
   * What a seed asked to mute the org's automation would do, planned by the
   * extension from its read as the run plans it — the sets, what they
   * silence, what still runs and what they lift beside; absent when nothing
   * can be muted.
   */
  mute?: MutePlan;
  /**
   * The emails one record of each object makes the org send while that mute
   * holds: those of what still runs. A ticked box holds Start back past the
   * day's limit by these, where it counted the senders the mute silences.
   */
  emailsPerRecordMuted?: SeedEmailsPerRecord[];
  /** The parts of the read the org refused, and why. */
  unread: Array<{ part: ForgeTargetAutomationUnread['part']; reason: string }>;
  /** Whether a part read whole was refused: "nothing runs" cannot then be said. */
  blinded: boolean;
  /** Start conditions left unread past the most the read takes. */
  conditionsNotRead: number;
  /**
   * What still runs as the records are created that may send an email, and
   * whether the org delivers them: read only when a sender is left. Absent
   * when nothing sends.
   */
  deliverability?: RunDeliverability;
  /**
   * The target's integrations that still name production, when something
   * runs as the run writes to call them: read with its automation, of a
   * sandbox alone (`productionEndpointsToSay`). Absent otherwise.
   */
  endpoints?: ProductionEndpoints;
  /**
   * The org's validation rules that may refuse an email or a phone number in
   * the form a seed writes it, read for the confirmation alone. Absent from
   * the read a run makes before it writes.
   */
  contactPointRules?: SeedContactPointRules;
  /**
   * The email and phone fields of each object described for the confirmation,
   * which a template read alone tells by their names and no type: a phone field
   * named `Direct_Line__c` was not announced. An object whose describe failed
   * is left out. Absent from the read a run makes before it writes.
   */
  contactPointFields?: SeedContactPointFields[];
}

/**
 * The fields of an object that hold an email or a phone number, or are named
 * for one, with the type the org gives each: `contactPointOf` tells which.
 */
export interface SeedContactPointFields {
  objectApiName: string;
  fields: Array<{ name: string; type: string }>;
}

/**
 * An active validation rule of the org whose formula reads an email or a
 * phone field of an object a seed creates, which a seed writes unreachable:
 * read off the formula, never evaluated.
 */
export interface SeedContactPointRule {
  objectApiName: string;
  /** The rule's API name. */
  name: string;
  /** What it says of a record it refuses; empty when it says nothing. */
  message: string;
  /** The field it shows its message on; absent for one shown at the top of the page. */
  field?: string;
  /** The email and phone fields its formula reads, by the org's names. */
  reads: string[];
  /** Those of them the org requires of a record, which a seed fills with no rule of its template. */
  required?: string[];
}

/** The {@link SeedContactPointRule}s of the objects a seed creates, or why they could not be listed. */
export interface SeedContactPointRules {
  rules: SeedContactPointRule[];
  unread?: string;
}

/** The emails a seed's records make an org send against one daily limit, and what is left of it. */
export interface SeedEmailEstimate {
  limit: ForgeEmailLimit;
  emails: number;
  /** The objects that send them: the records created, and the emails each sends. */
  objects: Array<{ objectApiName: string; records: number; perRecord: number; sentBy: string[] }>;
  /**
   * `exceeds` past what the org has left today: the seed is refused before it
   * writes. `unread` when the org did not say what it has left.
   */
  verdict: 'fits' | 'exceeds' | 'unread';
  remaining?: number;
  max?: number;
}

/**
 * The counts a seed's template would take to fit the target's storage, by
 * share: each root object about the share of its count, at least one; each
 * child no more than the parents kept can hold; rows a scenario or a CSV
 * gives, and keyed relations, kept whole. Proposed with the refusal of a
 * template that does not fit, computed from what was read before it, and
 * applied only by a person, after which the gate is met again.
 */
export interface SeedFitProposal {
  /** The share kept, 0 < share ≤ 1: the largest that fits, to a root record. */
  share: number;
  budget: StorageFitBudget;
  /** Per object of the template, in its order, its count and the one proposed. */
  objects: Array<{
    objectApiName: ApiName;
    before: number;
    after: number;
    /** Why a count was kept as it was: rows the template gives, or a keyed relation. */
    keptWhole?: 'rows' | 'byKey';
  }>;
  /** What the counts proposed take, MB, the room of the org's automation included. */
  estimateMB: number;
  /**
   * Set when what is kept whole alone takes more than the budget, in words:
   * "the 40 rows the scenario gives take 0.2 MB". Nothing is proposed then.
   */
  cannotFit?: string;
  /**
   * Why no room is kept for what the target's automation creates under the
   * records: it could not be read. Absent when it was read, the room then
   * what `budget.automationMB` says, none when nothing that still runs
   * creates records under them.
   */
  automationUnread?: string;
}

/**
 * What a seed run says of the fit its counts came from, for the audit trail:
 * the share applied, the bound asked, and the records of the template the
 * fit was taken of. Absent from a seed whose counts were not fitted.
 */
export interface SeedFitApplied {
  share: number;
  withinMB?: number;
  /**
   * The records the template held before the fit, every object's count
   * added: what the audit trail sets beside those the fitted run set out to
   * write (`AuditFit.inSource`).
   */
  before: number;
}

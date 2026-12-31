import type { MutedAutomation } from '../utils/automation-mute.js';
import type {
  UUID,
  ISODateString,
  ApiName,
  CurrencyReplaced,
  PriceCurrencySettled,
  ReadAs,
  RecordTypeGiven,
  SentAgainForALock,
  UncountedWrites,
} from './common.types.js';
import type {
  ForgeCallUnderway,
  ForgeContactPointsReport,
  ForgeJobUnderway,
  ForgeLookupsOwed,
  ForgeRedatedByAutomation,
  ForgeRefusedField,
  ForgeSweepResult,
  ForgeSweepWindow,
  ForgeUndoMark,
  ForgeUndoObjectResult,
  ForgeUndoStatus,
  HeldInKeys,
  TextsCut,
  NamesInTexts,
  RunDeliverability,
  ForgePicklistValuesChanged,
} from './forge.types.js';
import type { RunCheckpointEstimate, RunCheckpointInfo } from './checkpoint.types.js';
import type { LinkedWithoutField } from './clone.types.js';
import type { EmailRelationMissing } from './frozen.types.js';
import type { WrittenOverHistoryLeft } from './maskingVerification.types.js';
import type { ProductionEndpoints } from './env.types.js';
import type { RunNotice } from './restoreEnded.types.js';

/** Sync direction */
export type SyncDirection = 'source_to_target' | 'target_to_source' | 'bidirectional';

/** Sync mode */
export type SyncMode = 'full' | 'incremental' | 'delta' | 'cdc';

/**
 * Conflict resolution strategy. `manual` holds a change for a person to
 * decide, which only real-time replication does: see {@link SyncConflictStrategy}.
 */
export type ConflictStrategy = 'source_wins' | 'target_wins' | 'newest_wins' | 'manual' | 'merge';

/**
 * How a bidirectional sync run settles a record both orgs hold with different
 * values. `manual` is not one of them: a run has no screen on which a person
 * decides before it writes, and the resolver answered it with the source
 * values — the write of source wins, under a name that promised a decision.
 */
export type SyncConflictStrategy = Exclude<ConflictStrategy, 'manual'>;

/** Field mapping type */
export type MappingType =
  | 'direct'
  | 'rename'
  | 'transform'
  | 'constant'
  | 'formula'
  | 'exclude'
  | 'add_on';

/** Transform rule type */
export type TransformRuleType =
  | 'uppercase'
  | 'lowercase'
  | 'trim'
  | 'truncate'
  | 'prefix'
  | 'suffix'
  | 'replace'
  | 'regex_replace'
  | 'map_value'
  | 'default_value'
  | 'format_date'
  | 'format_number'
  | 'custom_formula';

/** Sync configuration */
export interface SyncConfig {
  id: UUID;
  name: string;
  description: string;
  sourceOrgId: UUID;
  targetOrgId: UUID;
  direction: SyncDirection;
  mode: SyncMode;
  objects: SyncObjectConfig[];
  conflictStrategy: SyncConflictStrategy;
  enableRollback: boolean;
  createdAt: ISODateString;
  updatedAt: ISODateString;
  /**
   * With `mode: 'delta'` only: delete in the target the records the source
   * deleted since the object's last good run, found by the key the write
   * matches on. Off unless set.
   */
  propagateDeletes?: boolean;
  /**
   * Copy the files of the records each object writes: the latest version of
   * every Salesforce File linked to one of them, and their legacy
   * attachments. Off unless set; absent, no file is read.
   */
  files?: SyncFileCopyOption;
  /**
   * Write the email addresses and phone numbers of the rows as the source
   * holds them. Absent or false — the default — every row a run writes has
   * them neutralized first, as a Forge run's are: each address under
   * `.invalid`, each phone number a fictional one. Copied as read into a
   * sandbox whose record-triggered flows email and text the contacts they are
   * written for, the copies were real people, reachable from the sandbox.
   */
  keepContactPoints?: boolean;
  /**
   * Anonymize recognized personal fields of the rows before they are written, with
   * pseudonyms keyed by a salt: the same value gets the same one from run to
   * run and from object to object. `true`, wherever the configuration runs;
   * `false`, never, the personal data going as the source holds it. Absent,
   * as the run's mode says (`sandforge.anonymization.mode`,
   * `--anonymize-everything`): every personal field in `everything`, none
   * otherwise.
   */
  anonymize?: boolean;
  /**
   * Of a run that anonymizes, the objects it writes although the source org
   * does not say how it classifies their fields in Setup, by API name: a
   * field that classification alone names as personal goes as read there.
   * Such a run is refused before its first write for an object not named here.
   */
  acceptUnreadClassification?: ApiName[];
  /**
   * Objects the run reads and never writes: each record the others' lookups
   * name is found in the target by its key, and the lookups name that one.
   */
  matched?: SyncMatchedObject[];
}

/** An object of a configuration that is matched in the target, and never written. */
export interface SyncMatchedObject {
  objectApiName: ApiName;
  /** The target's fields its records are found by: one to five, as `SyncObjectConfig.matchKey`. */
  matchKey: string[];
  /** Which records of the source it matches: every one the others name when absent. */
  where?: string;
  /** Its records bring in none of an object read for its related records (`SyncObjectConfig`). */
  relatedOnly?: boolean;
  /** The renames its key is read through, where the source names a field otherwise. */
  fieldMappings?: FieldMapping[];
  /** The rules its key is read through, as the written objects' values go through theirs. */
  transformRules?: TransformRule[];
}

/** What a run, or a simulation of one, found of the objects it matches and never writes. */
export interface SyncMatchedOutcome {
  objectApiName: ApiName;
  matchKey: string[];
  /** The records of the source the others' lookups name, of those its filter selects. */
  named: number;
  /** Those the target holds once: the lookups name its record. */
  found: number;
  /** Those the target holds none of: the lookups go as the source holds them. */
  notFound: number;
  /** Those whose key the target holds twice or more, or another of them holds too. */
  ambiguous: number;
  /** Those with an empty field in their key. */
  empty: number;
}

/**
 * What a run, or a simulation of one, read of an object it reads for the
 * records related to the others' alone (`SyncObjectConfig.relatedOnly`).
 */
export interface SyncRelatedOutcome {
  objectApiName: ApiName;
  /** The related records found, up to the bound of a read. */
  records: number;
  /** Set when that bound stopped the search: some related records were not read. */
  cut?: true;
  /** Set when no lookup ties it to another object of the run: it was read whole, as SFDMU reads it. */
  unrelated?: true;
}

/**
 * Where the salt of a Sync run's pseudonyms came from: the one Frozen keeps
 * (`SANDFORGE_FROZEN_SALT`, VS Code's secret storage, `--salt-file`), the one
 * the command lines given none keep on the machine (`machine`), or one drawn
 * for the run alone (`run`), when none is kept where it runs.
 */
export type SyncSaltSource = 'environment' | 'secretStorage' | 'file' | 'machine' | 'run';

/**
 * What a Sync run anonymized before it wrote, or what a simulation finds it
 * would. Names and counts alone: no value read.
 */
export interface SyncAnonymizationReport {
  /** Per object, the target fields anonymized, by API name: none listed for an object that holds none. */
  fields: Record<ApiName, string[]>;
  /**
   * Per object, the field the write matches on when it is one of its
   * personal fields, or a text that holds personal data (`heldInKeys`):
   * written as the source holds it, since an upsert finds
   * the target's record by it. A list for an object matched on several
   * fields (`SyncObjectConfig.matchKey`); one name, as every entry kept
   * before, for one field.
   */
  matchedAsRead?: Record<ApiName, string | string[]>;
  /**
   * Per object, the other personal fields the target holds unique: written
   * as the source holds them, as keys a write may match on, which the
   * detector does not name by the words of their API name, a name in another
   * language than English or a French social security number. And the texts
   * that hold personal data (`heldInKeys`) among those the target holds
   * unique, its External IDs, and those earlier runs of the configuration
   * matched on (`matchedBefore`).
   */
  keysAsRead?: Record<ApiName, string[]>;
  /**
   * Per object, of the texts among `matchedAsRead` and `keysAsRead` no rule
   * names personal, how many of the records hold in them something the run
   * replaces in every other text: a name, an email, a phone number.
   */
  heldInKeys?: HeldInKeys;
  /**
   * The texts cut to the length their field takes in the target, their end
   * left out, with how many records of each. Absent when none was.
   */
  textsCut?: TextsCut;
  /**
   * Per object, the texts among `keysAsRead` left as read since earlier runs
   * of the configuration matched on them: it may go back to it and find
   * their copies.
   */
  matchedBefore?: Record<ApiName, string[]>;
  /**
   * Per object, the External IDs among `fields`: anonymized as any other
   * when the write does not match on them and the target does not hold them
   * unique, so that a later write that matches on one finds no record by the
   * source's value.
   */
  externalIds?: Record<ApiName, string[]>;
  /**
   * Per object, the checkboxes that say what a person chose, an opt-out, a
   * refusal or a consent: written as the source holds them, where the run
   * unticks the others, as the copy would say they chose otherwise.
   */
  optOuts?: Record<ApiName, string[]>;
  /**
   * The objects an admin added whose records are people by their own fields, a
   * first or last name, a birthdate, a private email or phone: their `Name` is
   * replaced as a person's whole name,
   * the one of the first and last names beside it. Absent when there is none.
   */
  personObjects?: ApiName[];
  /**
   * The picklists the target requires that the run emptied, a gender or a
   * country, with the value of the list its rows were given there, whatever
   * they held, and how many. Its `reason` is `anonymized`. A row whose field
   * the configuration writes itself is not among them.
   */
  picklistValuesChanged?: ForgePicklistValuesChanged[];
  /** The values replaced, in a run. Absent from a simulation, which writes none. */
  values?: number;
  /** The fingerprint of the salt the pseudonyms are drawn with (12 hex characters). */
  saltFingerprint: string;
  /** Where the salt came from. */
  saltSource: SyncSaltSource;
  /**
   * The objects whose classification the source org did not give: their
   * fields are those the detector and the rule of the mode everything name,
   * and a field that classification alone names as personal goes as read.
   */
  classificationUnread?: ApiName[];
  /** Of these, what the org answered when it was asked, by object. */
  classificationAnswers?: Record<ApiName, string>;
  /** The names of its other records it read every text for: counts and API names. */
  namesInTexts?: NamesInTexts;
  /**
   * The objects of the run no row of which reached the anonymization: a delta
   * read that found nothing changed, an insert whose rows earlier runs all
   * copied, an object left out or not reached. Their fields were not looked
   * at: an empty `fields` says nothing of whether they hold personal data.
   */
  noRows?: ApiName[];
  /**
   * What the field history and the feed of the records the run wrote over
   * hold of `fields` once it ended: the values from before among them. Only
   * those that hold one, or were not read; absent from a simulation, and for
   * a run that wrote over none.
   */
  historyLeft?: WrittenOverHistoryLeft[];
}

/**
 * A configuration's choice to copy the files of the records it writes, with
 * the two caps a run keeps to.
 */
export interface SyncFileCopyOption {
  /** Largest file copied, in MB: a larger one is skipped and counted, never cut short. */
  maxFileSizeMB: number;
  /**
   * Most a run copies, in MB: the files past it are skipped and counted, and
   * the next run copies them.
   */
  maxRunMB: number;
  /**
   * The files accepted as they are: a run that anonymizes its records copies
   * their files as the source holds them, content and name, since a file
   * cannot be anonymized. Without it, such a run is refused before it reads
   * anything (`fileCopyRefusal`). Absent, not accepted.
   */
  acceptedAsIs?: boolean;
}

/**
 * What a run did with the files of one object's records, or what a
 * simulation found it would do.
 */
export interface SyncFilesOutcome {
  /** Files created in the target: a Salesforce File's first copy, or an attachment. */
  copied: number;
  /**
   * New versions added to a Salesforce File an earlier run copied, because the
   * source holds a newer version of it: never a second document.
   */
  versions: number;
  /**
   * Legacy attachments an earlier run copied whose source changed since: each
   * copy replaced, the new one written under the target record and the old
   * one deleted. An attachment has no versions. Absent when there are none.
   */
  replaced?: number;
  /** The bytes those files, versions and replaced attachments took. */
  bytes: number;
  /** Links written from a copied file to the other target records it hangs on. */
  links: number;
  /** Files an earlier run copied whose source has not changed since: not copied again. */
  unchanged: number;
  /** Skipped: larger than the configuration's largest file. */
  tooLarge: number;
  /** Skipped: past the most a run copies. The next run copies them. */
  pastRunCap: number;
  /** Skipped: kept outside Salesforce, so there is no content to copy. */
  external: number;
  /** Not copied: no record they hang on was written. */
  recordNotWritten: number;
  /** Not copied: their content could not be read, or the target refused it. */
  failed: number;
}

/**
 * What a run's files came to against the target's file storage, read before
 * anything was written.
 */
export interface SyncFilesStorage {
  /** The target's file storage left, in bytes, as its `/limits` said. */
  remainingBytes: number;
  /** What the files the run set out to copy take, in bytes, within its caps. */
  plannedBytes: number;
  /** Why the files do not fit, with the numbers: a run is refused on it. Absent when they fit. */
  shortfall?: string;
}

/**
 * Why an object of a delta configuration was read whole rather than from its
 * watermark:
 * - `first_run`: no run of the object has succeeded yet;
 * - `reset`: "Run full next time" cleared its watermark;
 * - `scope_changed`: its filter, fields, mapping, key or operation changed
 *   since the watermark was recorded, so the records it holds in the target
 *   were written under another scope;
 * - `unreadable`: the stored watermarks did not read as watermarks;
 * - `no_modstamp`: the source would not say the object's latest
 *   `SystemModstamp`, so no watermark can be taken from it;
 * - `not_saved`: the configuration run is not a saved one, and a watermark is
 *   kept for a saved configuration only;
 * - `removed`: a removal took back records or files a run of it had created
 *   for the object, so the copies its watermark counted on are gone;
 * - `target_refreshed`: a sandbox refresh replaced the target since its
 *   watermark was recorded, so nothing the runs wrote is there;
 * - `target_emptied`: the target held no record of the object, emptied
 *   since or never written: a delta read would leave out every record the
 *   source has not changed since. Kept until a run of it ends clean;
 * - `related_only`: the object is read for the records related to the others'
 *   (`SyncObjectConfig.relatedOnly`), and one becomes related without being
 *   edited: every run reads them all;
 * - `source_refreshed`: a sandbox refresh replaced the source since its
 *   watermark was recorded, so its records are another org's, those saved
 *   before the watermark among them;
 * - `anonymization_changed`: the run anonymizes and its watermark was recorded
 *   by one that did not, or the reverse, or under another salt: the records a
 *   delta read would pass over hold in the target what the earlier run wrote;
 * - `anonymization_rule_changed`: the run anonymizes as its watermark was
 *   recorded — under the same kept salt, or under a salt drawn for each run
 *   both times, which nothing keeps — by rules an update of SandForge
 *   changed: the short texts, which a run of 1.88.0 copied as read. Neither
 *   turned on or off nor keyed by another kept salt, the object is read whole
 *   once so that the records the earlier run wrote take the rules of this
 *   one.
 */
export type SyncFullReadReason =
  | 'first_run'
  | 'reset'
  | 'scope_changed'
  | 'unreadable'
  | 'no_modstamp'
  | 'not_saved'
  | 'removed'
  | 'related_only'
  | 'target_refreshed'
  | 'target_emptied'
  | 'source_refreshed'
  | 'anonymization_changed'
  | 'anonymization_rule_changed';

/**
 * Texts of an object a delta configuration that anonymizes left out of what
 * it wrote, as the source did not give a name they may say, and that it has
 * not written since: its next runs read only what changed.
 */
export interface SyncTextsOwed {
  /** When the first run that left some out moved the object's watermark past them. */
  since: ISODateString;
  /** The objects whose names could not be read. */
  names: string[];
}

/**
 * Fields a delta run writes that its object was not last read whole with: one
 * deployed to the target since, or given to the user to read or to edit.
 */
export interface SyncFieldsSince {
  /** The fields of the target, some of whose values it lacks. */
  fields: string[];
  /**
   * The source records a delta read passes over that hold a value in one of
   * them. Absent when the source could not count them: some may.
   */
  records?: number;
}

/** Records of an object the target deletes along with some a run deletes. */
export interface SyncGoneAlong {
  objectApiName: string;
  records: number;
}

/**
 * How an object of a delta configuration was read and what came of it.
 * Absent on an object of a full configuration.
 */
export interface SyncDeltaOutcome {
  /** `delta`: the records changed since `since`; `full`: every record its filter allows. */
  read: 'delta' | 'full';
  /** On a delta read: the watermark of the last good run the read started from. */
  since?: ISODateString;
  /**
   * On a delta read: the point the read started from, to the second — the
   * earlier of `since` and five minutes before the org's time when that
   * watermark was read, for saves that landed during the read. Absent on a
   * full read, and in a result kept before 1.88.0.
   */
  readFrom?: string;
  /** On a full read: why, the first reason that holds. */
  reason?: SyncFullReadReason;
  /**
   * On a full read: the other reasons that hold besides `reason`, where the
   * object had a watermark. A refresh of the target alone was said when the
   * anonymization had changed too. Absent when `reason` is the only one.
   */
  otherReasons?: SyncFullReadReason[];
  /**
   * On a delta read: what the object's filter reads that can change while the
   * record does not — a parent's field, a relative date, a formula over them
   * —, as written. A record that comes under the filter that way was not read.
   * Absent when there is none.
   */
  filterNotFollowed?: string[];
  /**
   * On a delta read: the fields that came since the object was last read
   * whole, and the records it passed over that hold a value there. Absent when
   * none does.
   */
  fieldsSince?: SyncFieldsSince;
  /** Rows the source read returned: on a delta read, the records changed since `since`. */
  changed: number;
  /**
   * Whether deletions were looked for, on a configuration that propagates
   * them: from the point a delta read starts at, or, for an object read whole
   * that had a watermark, from that watermark.
   */
  deletionsChecked: boolean;
  /**
   * On a configuration that propagates deletions, why they were not looked
   * for: no earlier run of the object says since when (`noPoint`), or the run
   * ended before it did (`notReached`). Absent when they were.
   */
  deletionsNotLooked?: 'noPoint' | 'notReached';
  /**
   * Target records deleted because the source deleted the record they were
   * matched to; in a simulation, the records a run would delete.
   */
  deleted: number;
  /** Target deletes the org refused. */
  deleteFailed: number;
  /**
   * Of `deleted`, the records Salesforce brings back no more, a record they
   * hang from or name being deleted after them: the removal of the run cannot
   * bring them back. Of `AccountContactRelation`, with those a person made in
   * the target that went too, which `deleted` does not count, and which the
   * removal makes again under a new Id. In a simulation, those a run may lose
   * so, at most. Absent when none.
   */
  notComingBack?: number;
  /**
   * Of the accounts, where the run writes no `AccountContactRelation`: the
   * relations of contacts to other accounts gone for good with what it
   * deleted, as `notComingBack` counts them. In a simulation, at most. Absent
   * when none.
   */
  relationsNotComingBack?: number;
  /**
   * What the target deletes along with `deleted`, whoever made it: the records
   * that hang from them there by a lookup that cascades, per object, those the
   * run deletes itself left out. In a simulation, what it would delete so.
   * Absent when nothing goes with them.
   */
  goneAlong?: SyncGoneAlong[];
  /**
   * Why what goes along with them could not all be read: more may go than
   * `goneAlong` counts. Absent when it was.
   */
  goneAlongUnread?: string;
  /** Why the deletions could not be carried, when they could not. */
  deletionError?: string;
  /**
   * The watermark recorded for the next run, read from the source before
   * this one read it. Absent when the object did not finish cleanly — it then
   * keeps the watermark it had — and in a simulation.
   */
  recorded?: ISODateString;
  /**
   * The records the run wrote that it left without a lookup it was to set
   * once the record named had its copy — one of the same object, or of one
   * written after it in a cycle — the update refused, or never sent: the
   * watermark is not moved past them, and the next run reads them again to
   * set it. Recorded past them, it read only what the source changed since,
   * and the lookup stayed unset for good. Absent when none.
   */
  lookupsOwed?: number;
  /**
   * On a delta read: the texts earlier runs left out and this one read past,
   * until a run reads the object whole with the names it lacked. Absent when
   * none, and of those this run itself left out, which its `anonymization`
   * says.
   */
  textsOwed?: SyncTextsOwed;
}

/** Per-object sync configuration */
export interface SyncObjectConfig {
  objectApiName: ApiName;
  externalIdField?: string;
  /**
   * The target fields an upsert or an update finds each record by, when the
   * two orgs share no ids and the target has no External ID to match on: one
   * to five, read in the target before the write, as the run writes them.
   * A record found once is updated; one found by none is created by an
   * upsert and refused by an update; one found twice or more is refused.
   * Never together with `externalIdField`. Absent: the write finds its
   * records as before.
   */
  matchKey?: string[];
  operation: SyncOperation;
  query?: string;
  fieldMappings: FieldMapping[];
  transformRules: TransformRule[];
  excludedFields: string[];
  addOnFields: AddOnField[];
  batchSize: number;
  orderBy?: string;
  where?: string;
  /**
   * Read only the records of this object, of those its filter selects, that
   * are related to records of the configuration's other objects: those whose
   * lookups name one of them, and those they name. SFDMU's `master: false`.
   */
  relatedOnly?: boolean;
  insertOrder: number;
}

/** Sync operation type */
export type SyncOperation = 'insert' | 'update' | 'upsert' | 'delete';

/** Field mapping definition */
export interface FieldMapping {
  sourceField: string;
  targetField: string;
  type: MappingType;
  transformRules?: TransformRule[];
}

/** Transform rule */
export interface TransformRule {
  type: TransformRuleType;
  /**
   * The target field the rule changes, by its API name: that field alone, in
   * every record of the object the run writes. A rule of a field mapping
   * changes that mapping's field and names none. An object-level rule saved
   * before rules named a field names none either: a run of it is refused
   * before it reads anything (`fieldlessTransformRules`). It ran on every
   * field of every record, record types and lookups among them.
   */
  field?: string;
  config: TransformRuleConfig;
}

/** Transform rule configuration */
export interface TransformRuleConfig {
  length?: number;
  prefix?: string;
  suffix?: string;
  search?: string;
  replace?: string;
  regex?: string;
  valueMap?: Record<string, string>;
  defaultValue?: string;
  dateFormat?: string;
  numberFormat?: string;
  formula?: string;
}

/** Add-on field — constant or computed field added during sync */
export interface AddOnField {
  fieldApiName: string;
  value: string | number | boolean;
  overwriteExisting: boolean;
}

/** Sync execution result */
export interface SyncExecutionResult {
  configId: UUID;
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
   * wrote nothing. Absent when it was not asked.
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
  objectResults: SyncObjectResult[];
  totalProcessed: number;
  totalSuccess: number;
  totalFailed: number;
  /**
   * Set when a call of the run was sent and never answered: its records are
   * counted as failed, and the org may hold them. Absent otherwise.
   */
  mayHaveWritten?: true;
  totalSkipped: number;
  /**
   * The fields the run sets once its records are in — a lookup at a record
   * written after, the role of a contact, a task of an email — that someone
   * set to another value meanwhile: left as they are, the first records of
   * each named. Absent when there are none.
   */
  valuesSetSince?: ForgeLookupsOwed[];
  duration: number;
  timestamp: ISODateString;
  /**
   * Why the run ended early: the error it ended on, or the cancel that stopped
   * it. Absent on a clean run.
   *
   * A run that threw was stored as "failure, 0 ms, 0 objects" and nothing
   * else: the message went to the output channel and to a toast, and the
   * history row — the one place the user comes back to — had nothing to show
   * but the word "failure". The only error text the detail panel could render
   * lived on a per-object result, and a run that threw before reading an
   * object has none.
   */
  error?: string;
  /**
   * The code a run was refused under before its first write, as a schedule or
   * a pipeline's step is answered: absent on a run that began.
   */
  refusedCode?: string;
  /**
   * Set when a cancel stopped the run before it had synced every object. The
   * objects listed are the ones it reached; its status is never `success`,
   * since the objects after the cancel were not synced.
   */
  cancelled?: boolean;
  /**
   * Set when the run stopped because its own file could not take a line,
   * which nobody cancelled: `error` says why, and the objects it never
   * reached. A run that reached its end with a line missing has its `error`
   * without this.
   */
  stoppedByFile?: true;
  /**
   * On a configuration that copies files: the target's file storage as read
   * before the run wrote anything, and what its files were to take of it.
   */
  files?: SyncFilesStorage;
  /**
   * What the run created in its target, counted, when it created anything:
   * the ids are kept apart, where its removal reads them. Absent from a run
   * recorded before runs kept what they created.
   */
  created?: SyncRunCreated;
  /**
   * What the run did with the email addresses and phone numbers it wrote, as
   * a Forge run reports it: neutralized, field by field — absent when it
   * neutralized none — or kept as the source holds them, as its
   * configuration asked (`keepContactPoints`).
   */
  contactPoints?: ForgeContactPointsReport;
  /** What the run anonymized before it wrote, when it anonymized (`SyncConfig.anonymize`). */
  anonymization?: SyncAnonymizationReport;
  /**
   * The most records of one object the run read, of either org
   * (`sandforge.sync.maxRecordsPerObject`), when it cut a read of the source.
   * Absent when every read held every record.
   */
  readCap?: number;
  /**
   * The objects whose read of the source the bound cut: the run copied part
   * of each, and is partial unless it failed. Absent when none.
   */
  cutAtReadCap?: ApiName[];
  /** What it found of the objects it matches and never writes (`SyncConfig.matched`). */
  matched?: SyncMatchedOutcome[];
  /** What it read of the objects it reads for their related records alone. */
  related?: SyncRelatedOutcome[];
}

/**
 * What a run created in its target, counted: the records it inserted, or
 * upserted where the target held none — never one it updated, which was the
 * target's before — and the files it created, a Salesforce File's first copy
 * or a legacy attachment, never a version added to an earlier copy. The ids
 * are kept outside the history, as the run writes them, under `runId`.
 */
export interface SyncRunCreated {
  /** The id they are kept under: what a removal of the run names. */
  runId: string;
  /** Records created, per object, in the order the run wrote them. */
  objects: Array<{ objectApiName: ApiName; count: number }>;
  /** Files created: Salesforce Files and legacy attachments. */
  files: number;
  /**
   * Records the target held that the run wrote over — an update, an upsert
   * that matched — whose values from before, of the fields it wrote, were
   * read and kept first: what removing the run puts back. Absent when none.
   */
  overwritten?: number;
  /**
   * Records of the target the run deleted, as the source had deleted them
   * (`SyncConfig.propagateDeletes`): what removing the run brings back from
   * the target's recycle bin while they are there. Absent when none.
   */
  deleted?: number;
}

/**
 * Why a removal of a run's creations cannot run now:
 * - `GUARD_BLOCKED`: Production Guard allows no delete in the target — a
 *   production org; a Developer Edition is not taken for one, as for a Forge
 *   run's removal;
 * - `NO_GUARD`: no Production Guard was given, and nothing deletes without it;
 * - `ORG_GONE`: the target is no longer a registered org;
 * - `RUNNING`: the run is still writing.
 */
export type SyncRemovalRefusalCode = 'GUARD_BLOCKED' | 'NO_GUARD' | 'ORG_GONE' | 'RUNNING';

/** A run whose creations are kept, as its removal reads it before anything is asked of the org. */
export interface SyncRunRemovalInfo {
  runId: string;
  configId: string;
  /** The configuration's name when the run started. */
  configName: string;
  sourceOrgId: string;
  targetOrgId: string;
  /** When the run started, by this machine's clock. */
  startedAt: ISODateString;
  /** When it ended; absent from a run that stopped part way. */
  endedAt?: ISODateString;
  /**
   * Set for a run its own file stopped, as the audit trail says it: the disk
   * took no more lines of it, so the file cannot say why it has no end.
   */
  stoppedByFile?: true;
  /**
   * Of a run a closed window stopped part way, the REST call it had under
   * way: the rows of it that the target took are in the org and not in
   * `created`. Or, `broke`, a call that broke once it was out, its answer
   * never back, of a run that went on, or ended: said as one the run stopped
   * during, it read false of a run that had ended. The removal's sweep
   * settles it once it finds nothing of it left in its window. A Bulk API
   * job is never here (`jobs`).
   */
  inFlight?: {
    objectApiName: string;
    rows: number;
    broke?: true;
    /** When it went, by this machine's clock, as `--accept-unread-call` names it. */
    at?: string;
    /**
     * Of an upsert whose every row went to a record the run's file names, how
     * many of those the org no longer holds: it may have made each anew, under
     * an Id the file does not name.
     */
    gone?: number;
  };
  /**
   * Set, with `inFlight`, for a run that kept no user it wrote as, created
   * nothing and wrote over nothing, and has no Bulk API job unanswered: no
   * sweep or list can look for what that user created in the call's window,
   * and the call is settled at the person's word alone
   * (`--accept-unread-call`), which a command line takes in a production org
   * too (`wordGoesAlone`).
   */
  userUntold?: true;
  /**
   * Set, with `inFlight`, for a run whose removal goes while the sweep that
   * settles its call would be refused: a production org takes back what the
   * run wrote over, and no delete. The command line lists the call's window
   * there (`runFile`).
   */
  sweepRefused?: true;
  /**
   * The Bulk API jobs the run's file names that no line of it answers, and
   * no read back answered yet: what the org created by them is read back by
   * their id as the run is listed, and a job the org can no longer be asked
   * about is accepted from the command line alone (`runFile`). Absent when none.
   * `state` is what the org said of the job as it was read back for this
   * listing: `running` while it is still processing it, or open within its
   * hour of grace, which the command line would not settle either; `unread`
   * when the org could not be asked about it, or no longer holds it. Absent
   * when it could not be read back now: the org not connected, or no answer.
   */
  jobs?: Array<{
    objectApiName: string;
    rows: number;
    job: string;
    state?: 'running' | 'unread';
  }>;
  /**
   * The run's file, given with `jobs` or `inFlight`: what the command line's
   * removal is handed. With a refusal of Production Guard too: nothing deletes
   * there but the person, whom its lines give the Ids.
   */
  runFile?: string;
  /**
   * Set for a run with no end that another window is writing now — the
   * process its file names is alive: not one a closed window left. Its
   * removal is refused until it ends, as one still writing in this window.
   */
  runningElsewhere?: true;
  /**
   * Set for a session of the Real-Time tab, kept as a run is from its first
   * write to its stop, under no saved configuration: `configName` is empty,
   * and its tab lists it rather than the runs that never ended.
   */
  realtime?: true;
  /** Records and files it created, in all. */
  created: number;
  /**
   * What a removal takes now, per object, in the order it hands them to the
   * removal: files first, then each object the reverse of the order the run
   * wrote them. Empty once removals took them all.
   */
  left: Array<{ objectApiName: string; count: number }>;
  /**
   * Records the target held that the run wrote over, whose values from before
   * it kept: see {@link SyncRunCreated.overwritten}. Absent when none.
   */
  overwritten?: number;
  /**
   * What a removal puts back now, per object: the records the run wrote over
   * that no removal has given their values back. Absent when none.
   */
  putBack?: Array<{ objectApiName: string; count: number }>;
  /**
   * Records the run wrote over whose values from before are no longer kept —
   * their backup was deleted from the Restore tab, or reached
   * `sandforge.backup.maxAgeDays` — and that no removal puts back: left out
   * of {@link putBack}. Absent when none.
   */
  putBackNotKept?: number;
  /**
   * When the values {@link putBack} gives back reach `sandforge.backup.maxAgeDays`
   * and go with their backup, ISO 8601: the first of them. Absent when the
   * retention keeps them all, or nothing is put back.
   */
  putBackKeptUntil?: ISODateString;
  /** Records of the target it deleted: see {@link SyncRunCreated.deleted}. Absent when none. */
  deleted?: number;
  /**
   * Of {@link deleted}, those no removal brings back, deleted before a record
   * they hang from or name that the run deleted too. Absent when none.
   */
  deletedNotComingBack?: number;
  /**
   * Of {@link deleted}, the relations of contacts to other accounts Salesforce
   * brings back no more and a removal makes again, under new ids, with what
   * the run kept of them: none of {@link deletedNotComingBack}. Absent when none.
   */
  deletedMadeAgain?: number;
  /**
   * The classic encrypted fields, `Object.Field`, it wrote to records the
   * target held whose values from before were not kept: the run's user read
   * them masked. A removal leaves them as the run wrote them. Absent when none.
   */
  notKeptEncrypted?: string[];
  /**
   * Why the org would not say whether the run’s user has View Encrypted Data, in
   * its words, when it would not: they were not kept all the same.
   */
  encryptedUnread?: string;
  /**
   * What a removal brings back from the recycle bin now, per object: the
   * records it deleted that no removal has brought back, `count` those that
   * may come back, `madeAgain` those it makes again under new ids and
   * `notComingBack` those that are gone for good, each absent when none.
   * Absent when none was left deleted.
   */
  bringBack?: Array<{
    objectApiName: string;
    count: number;
    notComingBack?: number;
    madeAgain?: number;
    /** What the org had deleted along with them, whoever made it, and gives back with them. */
    along?: SyncGoneAlong[];
  }>;
  /** What the removals of it did, once one took some. */
  removed?: ForgeUndoMark;
  /**
   * Once a removal marked it: what it created, per object, in the order a
   * removal hands them over — what a removal asked to take every record
   * again (`again`) sets out to take, once an undo of a checkpoint's rewind
   * brought back records that removal had found gone.
   */
  createdByObject?: Array<{ objectApiName: string; count: number }>;
  /**
   * The later runs of the same target, not removed, that wrote records this
   * run still has to take back or give back, newest first: until each is
   * removed, this run's removal reads those records as changed since it, and
   * a removal of the later one after it gives them back this run's values.
   * Absent when none.
   */
  writtenAgain?: Array<{
    runId: string;
    configName: string;
    startedAt: ISODateString;
    records: number;
    /** Set when the later one is a Real-Time session, which no configuration names. */
    realtime?: true;
  }>;
  /**
   * Why no removal can run now; absent when one can. Once removals took all
   * it created, why none taking every record again could.
   */
  refusal?: { code: SyncRemovalRefusalCode; message: string };
}

/** What of the call's object a sweep, or its listing, left in the call's window, by what takes it. */
export interface CallStaysLeft {
  /** Tied to the run: what the sweep takes. */
  tied: number;
  /** Tied to the run, made late: what the sweep takes with its box for it. */
  late: number;
  /** Tied to nothing of the run: what the sweep takes with its box for it, unless refused. */
  untied: number;
  /** Tied to nothing, on an object people fill by hand: the call's, or someone's, which no sweep takes. */
  handWork: number;
  /**
   * Of `handWork`, how many the call can have written at most: its rows, less
   * the records told to be its own (`ForgeSweepClasses.ofCall`). Absent, as
   * many as its rows.
   */
  ofCall?: number;
  /** Kept by the sweep, or refused by the org. */
  kept: number;
}

/**
 * Why a call no answer came for stays named after a sweep, or its listing:
 * for a page to say it in its language, where the line of the run's log is
 * in English.
 */
export type CallStaysWhy =
  /** The sweep read nothing. */
  | { code: 'notRead' }
  /** The sweep was refused. */
  | { code: 'refused' }
  /** The sweep was stopped, or failed, before its end. */
  | { code: 'notThrough' }
  /** The call's object was not looked at, and no other sweep of the run looks at it. */
  | { code: 'notLooked' }
  /** The org's clock could not be read, and the call is dated by this machine's. */
  | { code: 'clockUnread' }
  /** The org may still be running it, ten minutes at most: from `retryAt` on, a removal can settle it. */
  | { code: 'stillRunning'; retryAt: string }
  /** The window looked through does not hold the call and a minute past it. */
  | { code: 'windowShort' }
  /** That many records or more of its object, past what a sweep takes of one. */
  | { code: 'overBound'; count: number }
  /**
   * The sweep could not read the call's object, or, of its records, what ties
   * them to the run (`tie`): the lookup, or the object whose lookups. `said`
   * is why: another read may say it.
   */
  | { code: 'unread'; said: string; tie?: string }
  /** Records of its object are still there, created in that window. */
  | { code: 'left'; left: CallStaysLeft; window: ForgeSweepWindow }
  /** The run's records could not be dated, to check the org's clock by. */
  | { code: 'undated' }
  /** The org's clock stands that many seconds from where it stood as the run wrote. */
  | { code: 'clockApart'; seconds: number }
  /** Nothing of it was found, by a user who may not see every record. */
  | { code: 'unseen' }
  /** Nothing of it was found, and the run's file could not take the mark. */
  | { code: 'fileRefused' }
  /** Nothing the run created is left to date the call's window by. */
  | { code: 'runGone' }
  /** The run created nothing that tells the user it wrote as. */
  | { code: 'userUnknown' };

/**
 * Why a call is settled by no sweep, but at a person's word: nothing the run
 * created is left in the org to date the call's window (`runGone`), or the
 * run created nothing that tells the user it wrote as (`userUnknown`); that
 * window holds records the call or a person made, which nothing tells apart
 * (`handWork`); or the call has no place in it by the org's clock, or its
 * object is one no sweep of the run looks at (`unplaced`). Never for a read
 * that failed, which the next one may make.
 */
export type CallUnchecked = 'runGone' | 'userUnknown' | 'handWork' | 'unplaced';

/**
 * Of a Seed or a Sync run that stopped during a REST call, what its removal
 * from the page made of the call: settled once its sweep found nothing of the
 * call left in its window, or still named, with why, in the host's words
 * (`said`). A removal that ran no sweep leaves it named, `unswept`, and is
 * `partial`, as the command line's.
 */
export interface RunRemovalCall {
  objectApiName: string;
  rows: number;
  settled: boolean;
  said: string;
  /** Why it stays named, for the page to word: `said` is the line of the log. Absent once settled. */
  why?: CallStaysWhy;
  unswept?: true;
  /** Set for a call that broke once it was out, which the run did not stop during. */
  broke?: true;
  /** Of an upsert's records, each named in the run's file, how many are gone: see {@link SyncRunRemovalInfo.inFlight}. */
  gone?: number;
  /**
   * Set when no sweep settles the call, and why ({@link CallUnchecked}):
   * `--accept-unread-call <Object>@<at>` of the removal of `runFile` does,
   * at the person's word.
   */
  unchecked?: { at: string; runFile: string; why?: CallUnchecked };
}

/** A Bulk API job of a run, as the refusal of its removal names it. */
export type RunRemovalJob = Pick<
  ForgeJobUnderway,
  'objectApiName' | 'rows' | 'openUntil' | 'retryAt' | 'settled'
> & {
  /** The job, by the id the org gave it; absent of one it gave none. */
  jobId?: string;
  /** `Open` for a job its run never closed, which a removal aborts once its hour is past. */
  state?: string;
};

/**
 * What a removal refused before it began names beside its code, for a page to
 * say it in its language: what a Sync run, a seed or a clone created.
 */
export interface RunRemovalRefusalFacts {
  /** When the removal that took it all was, with `ALREADY_REMOVED`. */
  removedAt?: ISODateString;
  /**
   * The REST call the run stopped during, or that broke once it was out,
   * still named: a removal with its sweep settles it. `gone` is how many of
   * the records it wrote over are no longer in the org, which may have made
   * them anew.
   */
  call?: { objectApiName: string; rows: number; broke?: true; gone?: number };
  /** The jobs of the run that have not ended in the org, with `JOB_UNDERWAY`. */
  jobsRunning?: RunRemovalJob[];
  /**
   * The jobs of the run the org did not answer for: what they wrote is in no
   * file. A clone's removal waits for them (`JOB_UNDERWAY`), each until its
   * `retryAt`, and does not take what they wrote then either.
   */
  jobsUnread?: RunRemovalJob[];
  /** The calls of a clone its target may still be running, with `CALL_UNDERWAY`. */
  callsRunning?: ForgeCallUnderway[];
  /**
   * The calls the person settled at a word, with `NOTHING_TO_REMOVE`: what
   * they may have written is in the org and in no file.
   */
  accepted?: Array<{ objectApiName: string; at: ISODateString; settledAt: ISODateString }>;
  /**
   * Set, with `ALREADY_REMOVED`, when a clone's removal kept as changed since
   * the run the duplicate record sets the target's rules made of its records.
   */
  setsKept?: true;
  /**
   * How many records the other parts of a clone that went in parts still hold,
   * with `ALREADY_REMOVED` or `NOTHING_TO_REMOVE`: each is deleted on its own
   * line in the history.
   */
  otherPartsHold?: number;
  /** What the target or this machine's disk answered, as it said it. */
  reason?: string;
  /** The file of the run's journal that could not be written. */
  path?: string;
}

/** What removing what a Sync run created did, object by object. */
export interface SyncRemovalResult {
  runId: string;
  /**
   * Of a run that stopped during a REST call, what the removal made of it:
   * settled once its sweep found nothing of the call left in its window, or
   * still named, with why, in the host's words (`said`). A removal that ran
   * no sweep leaves it named, `unswept`: the next run of the configuration is
   * refused for it, and the removal is `partial`, as the command line's.
   * Absent when the run stopped during none.
   */
  inFlightCall?: RunRemovalCall;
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
  /** Per object, in the order they were removed: files first, children before their parents. */
  objects: ForgeUndoObjectResult[];
  /**
   * The names of the users `redatedByAutomation` names, by Id: a user the org
   * did not name is left out. Absent when none is named.
   */
  userNames?: Record<string, string>;
  /** When the removal ended, ISO 8601. */
  finishedAt: ISODateString;
  /** Set on a removal of what an earlier one left: when that one ended, ISO 8601. */
  leftBy?: ISODateString;
  /**
   * The objects the next run of the configuration reads whole, since the
   * copies its watermark counted on are gone. Absent when there are none.
   */
  readWhole?: string[];
  /** Files dropped from the configuration's record of the files it copied. Absent when none. */
  filesForgotten?: number;
  /**
   * What the sweep asked with the removal took, before the run's records
   * went: what the target's automation created during the run, as its user,
   * that the run did not write (Forge's sweep). Absent when none was asked.
   */
  sweep?: ForgeSweepResult;
  /**
   * What the removal put back, per object, before anything was deleted: the
   * records the run wrote over, given back the values they held before it.
   * Absent when the run wrote over none, or a removal before this one put
   * them all back.
   */
  restored?: SyncRestoreObjectResult[];
  /**
   * What the removal brought back from the recycle bin, per object, before
   * anything else: the records the run deleted as the source had deleted
   * them. Absent when the run deleted none, or a removal before this one
   * brought them all back.
   */
  undeleted?: SyncUndeleteObjectResult[];
  /**
   * What it says beside its counts, for a page to word it: what it could not
   * read, keep or give back, and what is left to do. Set on the answer a page
   * is sent alone; the command line prints the same, and its `--json` has none.
   */
  notices?: RunNotice[];
}

/** Of what the org deleted along with records a run deleted, what came back with them. */
export interface SyncCameAlong {
  objectApiName: string;
  /** The records that had gone with them. */
  planned: number;
  /** Of those, the ones the org holds again. */
  back: number;
  /** Why that could not be read; `back` then says nothing. Absent when it was. */
  unread?: string;
}

/** What a removal of a Sync run brought back of one object whose records the run deleted. */
export interface SyncUndeleteObjectResult {
  objectApiName: string;
  /** Records the removal set out to bring back. */
  planned: number;
  /** Records brought back from the recycle bin, those that came back with one it brought back included. */
  undeleted: number;
  /** Records in the org already: brought back since by someone else, or by a removal before this one. */
  alreadyBack: number;
  /**
   * Relations of contacts to other accounts the recycle bin gives back no
   * more, made again under new ids with what the run kept of them: none of
   * {@link undeleted}, nor of {@link goneForGood}. Absent when none.
   */
  madeAgain?: number;
  /**
   * What had gone along with these records, whoever made it, and came back
   * with them, per object: counted in none of the others. Absent when nothing
   * went with them.
   */
  cameAlong?: SyncCameAlong[];
  /**
   * Records no longer in the recycle bin either: emptied, or purged since,
   * those Salesforce still lists as deleted and answers are not in it
   * included. Gone for good.
   */
  goneForGood: number;
  /** Records whose undelete the org refused. */
  refused: number;
  /**
   * Records the run was deleting as it stopped, or as its connection broke,
   * and that the org may still be deleting: neither back nor lost, and left for
   * the next removal to bring back. {@link reasons} says the call or the Bulk
   * API job. Absent when none.
   */
  underway?: number;
  /**
   * Of {@link underway}, when the org has ended the last of those calls at
   * the latest, ISO 8601. Absent when that cannot be told, as of a job still
   * running.
   */
  retryAt?: ISODateString;
  /**
   * Of the calls of {@link underway}, the Bulk API jobs the org cannot be
   * asked about, by their ids: a person who reads in its Setup that they have
   * ended says so, and the next removal waits for them no more. Absent when
   * none.
   */
  unreadJobs?: string[];
  /** Records a stop kept the removal from reaching. Absent when none. */
  notReached?: number;
  /**
   * Why records were refused, in the org's words, a few of each, why some of
   * those gone for good still read as deleted, and which call the org may
   * still be running.
   */
  reasons: string[];
}

/**
 * Why a restore sent no record a field its backup holds:
 *
 * - `notWritable`: the user it writes as may not write it. Salesforce sets it
 *   itself, as it does a case's `ClosedDate`, or that user has no edit access
 *   to it: the describe says the same of the two.
 * - `notInOrg`: the org has no such field any more, or hides it from that user.
 * - `notCompared`: the user may not write it, and the org could not be read to
 *   tell whether it holds the backup's value.
 * - `standardPrice`: the amount of a price that uses the standard price, which
 *   the org holds at another amount than the backup's: it takes no other.
 */
export type ValueLeftOut = 'notWritable' | 'notInOrg' | 'notCompared' | 'standardPrice';

/**
 * A value from before an org no longer takes, and the records given back what
 * they held but for it: they keep what they hold now in that field.
 */
export interface ValueRefused {
  objectApiName: string;
  field: string;
  /**
   * Why, in the org's words, `CODE: message`; the value they quote reads
   * `<value>`. In plain words when `leftOut` says why.
   */
  reason: string;
  /** Set when the org was not asked to take it, and why. */
  leftOut?: ValueLeftOut;
  /** How many records. */
  count: number;
  /** Their Ids, the first 200. */
  ids: string[];
}

/** What a removal of a Sync run put back of one object it wrote over. */
export interface SyncRestoreObjectResult {
  objectApiName: string;
  /** Records the removal set out to give back their values from before the run. */
  planned: number;
  /** Records that hold their values from before the run again: written back, or holding them already. */
  restored: number;
  /**
   * Records changed since the run, or by someone else while it was still
   * writing, left as they are: the change stays unless included.
   */
  keptChanged: number;
  /**
   * Of `keptChanged`, those someone else than the run's user changed while
   * the run was still writing. Absent when there were none.
   */
  keptChangedDuring?: number;
  /**
   * Records given back though someone else than the run's user was the last
   * to modify them as it wrote, that user read as the target's automation.
   * Absent when there were none.
   */
  redatedByAutomation?: ForgeRedatedByAutomation;
  /** Records no longer in the target. */
  alreadyGone: number;
  /** Records whose write back the target refused. */
  refused: number;
  /**
   * Records given back their values from before but for the fields the
   * target no longer takes them in — a picklist value deactivated since, an
   * owner no longer active, a lookup to a record deleted since — which keep
   * the run's values, named in {@link reasons}. Not counted in
   * {@link restored}; absent when none.
   */
  restoredWithout?: number;
  /**
   * The values from before the target refused, by field and reason, with the
   * Ids of the records left without them: those of {@link restoredWithout},
   * and those of {@link refused} that had nothing else to give back. Absent
   * when it refused none on a field.
   */
  valuesRefused?: ValueRefused[];
  /**
   * Records whose values from before are no longer kept on this machine —
   * their backup was deleted from the Restore tab of DataOps, or reached
   * `sandforge.backup.maxAgeDays` — and that no removal can put back.
   */
  notKept: number;
  /**
   * Records the run was writing over as it stopped, or as its connection
   * broke, and that the org may still be writing: left as they are for the
   * next removal to give back. {@link reasons} says the call or the Bulk API
   * job. Absent when none.
   */
  underway?: number;
  /**
   * Of {@link underway}, when the org has ended the last of those calls at
   * the latest, ISO 8601. Absent when that cannot be told, as of a job still
   * running.
   */
  retryAt?: ISODateString;
  /**
   * Of the calls of {@link underway}, the Bulk API jobs the org cannot be
   * asked about, by their ids: a person who reads in its Setup that they have
   * ended says so, and the next removal waits for them no more. Absent when
   * none.
   */
  unreadJobs?: string[];
  /** Records a stop kept the removal from reaching. Absent when none. */
  notReached?: number;
  /**
   * Why records were refused, in the target's words, a few of each, and which
   * call the org may still be running.
   */
  reasons: string[];
}

/** A snapshot of a sync execution for history tracking and re-run support. */
export interface SyncHistoryEntry {
  /** Unique identifier for this history entry. */
  id: UUID;
  /** Full copy of the SyncConfig used at execution time (for re-run support). */
  configSnapshot: SyncConfig;
  /** The execution result returned by the orchestrator. */
  result: SyncExecutionResult;
  /** When the sync execution started (computed from result.timestamp - result.duration). */
  startTime: ISODateString;
  /** When the sync execution ended. */
  endTime: ISODateString;
  /**
   * How this execution was triggered: from the Sync page, by a re-run from
   * the history, by a schedule, or by a pipeline's Sync step.
   */
  triggeredBy: 'manual' | 'schedule' | 'rerun' | 'pipeline';
  /** If triggered by a schedule, the schedule entry ID. */
  scheduleId?: UUID;
}

/** A scheduled sync entry with cron, toggle, and audit metadata. */
export interface SyncScheduleEntry {
  /** Unique schedule identifier. */
  id: UUID;
  /** Human-readable name for the schedule. */
  name: string;
  /** Reference to the SyncConfig to execute. */
  configId: UUID;
  /** Cron expression (5-field). */
  cron: string;
  /** IANA timezone string. */
  timezone: string;
  /** Whether this schedule is currently active. */
  enabled: boolean;
  /** Maximum retry attempts on failure. */
  maxRetries: number;
  /** Notify on successful completion. */
  notifyOnComplete: boolean;
  /** Notify on failure. */
  notifyOnFailure: boolean;
  /** Next planned execution time. */
  nextRunAt?: ISODateString;
  /** Last execution time. */
  lastRunAt?: ISODateString;
  /**
   * Result of the last execution; `cancelled` when a cancel stopped it before
   * its last object, `skipped` when its start found another run of the same
   * configuration under way, and made none.
   */
  lastResult?: 'success' | 'partial' | 'failure' | 'cancelled' | 'skipped';
  /** When this schedule was created. */
  createdAt: ISODateString;
  /** When this schedule was last updated. */
  updatedAt: ISODateString;
  /** Schema version for future migration support. */
  version: number;
}

/**
 * The contacts of person accounts a run read. The platform writes such a
 * contact itself as it takes the account, and refuses one sent beside it
 * ("Cannot select a person account"): the run sends none of them, and ties
 * each to the contact the target holds with its account, which what names it
 * follows. Counted among `skipped`, neither written nor refused.
 */
export interface SyncPersonContacts {
  /** The contacts tied so; of a delete, those left to go with their account. */
  records: number;
  /**
   * Of their accounts, those an update gave the fields of their contact their
   * own write did not carry, under the account's names (`Level__pc`).
   */
  given: number;
  /**
   * Of their accounts, those the target held before an insert, which writes
   * over no record: the target keeps the fields it holds. Absent when none.
   */
  kept?: number;
  /**
   * Of their accounts, those the run was stopped before it gave the fields of
   * their contact: the next run gives them. Absent when none.
   */
  notReached?: number;
  /** What the target answered an update of them it refused: the run is `partial`. */
  refusal?: string;
  /** Of those given, how many went without a field, and which: a lookup at a record the target has not. */
  without?: { records: number; fields: ApiName[] };
}

/** Per-object sync result */
export interface SyncObjectResult {
  objectApiName: ApiName;
  operation: SyncOperation;
  processed: number;
  success: number;
  failed: number;
  skipped: number;
  /**
   * Of an object a stop cut part way, the records read to be written that were
   * never sent, which `processed` leaves out: without them the object read as
   * written whole. Absent otherwise.
   */
  notSent?: number;
  /** Of the records written, those the target held with other values: see `conflictsSettled`. */
  conflictCount: number;
  errors: string[];
  /**
   * Refused records whose refusals `errors` leaves out: a run keeps those of
   * the first records it counts, and its history fewer. Absent when it left
   * none out. A validation rule refusing every record of a large object
   * posted one line per record, uncapped, into the page and into each of
   * the five hundred history entries kept.
   */
  refusalsDropped?: number;
  /**
   * Of the records failed, those the target refused as they were first sent
   * and that a stop of the run left before they went again without what was
   * refused — an owner it does not have, a field a rule named —: counted among
   * `failed`, their refusals left out of `errors`, as no record is to change
   * for them. Absent when none.
   */
  notSentAgain?: SyncNotSentAgain;
  /**
   * Of the records an upsert wrote, those it created and those it updated,
   * as the org said for each. A record the org said neither of is in
   * neither. Absent for the other operations.
   */
  upsertSplit?: { created: number; updated: number };
  /**
   * Set on an object the run left out before its first write, as the person
   * confirmed: the target would take none of its records. They count among
   * `skipped`, and `errors` says why. Absent otherwise.
   */
  leftOutWhole?: true;
  /** Of an object matched on fields: what the read of its key found in the target. */
  matchKey?: SyncMatchKeyOutcome;
  /**
   * On a run that settles conflicts: the records written that the target held
   * with other values, and what the strategy decided. Absent when none did.
   */
  conflictsSettled?: SyncConflictsSettled;
  /** On a delta configuration: how the object was read, and the deletions it carried. */
  delta?: SyncDeltaOutcome;
  /** On a configuration that copies files: what became of the files of the records it wrote. */
  files?: SyncFilesOutcome;
  /**
   * The records written in another currency than they were read in — the
   * target does not hold theirs active, or their parent went in another —
   * and what became of their amounts.
   */
  currenciesReplaced?: CurrencyReplaced[];
  /**
   * Of the prices, those read in a currency the target does not hold active,
   * and how each went: replaced by the source's own price in the currency
   * written, linked to its copy, or written in it at its amount converted.
   * Said apart from `errors`: none of it is a refusal. Absent when none.
   */
  pricesSettled?: PriceCurrencySettled[];
  /**
   * Set on the price books when the source's standard one was matched to the
   * target's and never written: every org has one, which no copy can create.
   * Said apart from `errors`, as `pricesSettled` is: the sentence saying so
   * was listed among the price books' refusals, in red in the Sync results
   * and history. Absent when the run wrote no price book of its own.
   */
  standardPricebookMatched?: true;
  /**
   * Of the records an insert of a saved configuration read, those an earlier
   * run of it copied whose copy is still in the target: left as they are,
   * not inserted a second time, and counted among `skipped`. Absent when none.
   */
  alreadyCopied?: number;
  /**
   * Of the records an insert of a saved configuration read, those an earlier
   * run of it linked to a record the target held, which no run created: left
   * as they are, counted among `skipped`, apart from `alreadyCopied`. Absent
   * when none.
   */
  alreadyLinked?: number;
  /**
   * Of `alreadyLinked`, those linked to a copy an earlier run created, by
   * that run: the target held it because SandForge wrote it. Absent when
   * none is known to be.
   */
  alreadyLinkedToCopies?: SyncLinkedToCopies[];
  /**
   * The records the target refused as a duplicate of one it holds, naming
   * it, and that the run linked to that record rather than writing: counted
   * among `skipped`, neither written nor failed. Said apart from `errors`,
   * as `pricesSettled` is: the sentence saying so was listed among the
   * refusals, in red under a run that had succeeded. Absent when none. The
   * records linked to one this run created are {@link linkedToCreated}.
   */
  linkedToExisting?: SyncLinkedToExisting;
  /**
   * Of the records linked so, those the target refused as a duplicate of one
   * this run created: two of the source's hold the same value. Counted among
   * `skipped` too, and apart from {@link linkedToExisting}: removing the run
   * deletes the record they are linked to, where one the target held stays.
   * Absent when none.
   */
  linkedToCreated?: SyncLinkedToExisting;
  /**
   * The contact roles linked to the one the platform wrote itself as it took
   * an opportunity the run created, for the contact the opportunity went in
   * with, rather than written beside it: counted among `skipped`, how many
   * an update gave the source's fields they lacked, and what the target
   * answered an update it refused. Of `Task`, the tasks linked to the ones the
   * platform wrote for the run's emails, which the run counts among those it
   * created and its removal takes: what one was left without is in
   * `linkedWithout`. Absent when none.
   */
  writtenByThePlatform?: { records: number; given: number; refusal?: string };
  /**
   * The fields the tasks linked to the platform's went without, how many of
   * them, and why. A run is `partial` with one. Absent when none.
   */
  linkedWithout?: LinkedWithoutField[];
  /**
   * Of the relations that tied emails an earlier run copied to their
   * contacts, the tasks of those emails left for the user to look at: deleted
   * by the platform and not made again, or standing twice. Named in `errors`.
   * A run is `partial` with one. Absent when none.
   */
  emailTasksLeft?: number;
  /**
   * The relations between contacts and accounts (`AccountContactRelation`)
   * linked to the direct one the platform makes of a contact with its own
   * account, rather than written beside it, which the target refuses: counted
   * among `skipped`, how many an update gave the source's fields they lacked,
   * what the target answered an update it refused, how many of those given
   * went without a field it refused, with those fields and its words
   * (`without`), and how many, of contacts the target held before the run,
   * keep a value of their own the source holds another of, with those fields.
   * A run is `partial` with a `refusal` or a `without`. Absent when none.
   */
  directRelations?: {
    records: number;
    given: number;
    refusal?: string;
    without?: { records: number; fields: ApiName[]; refusal: string };
    kept?: { records: number; fields: ApiName[] };
  };
  /**
   * The contacts of person accounts, which the platform writes with their
   * account and takes from nobody: see {@link SyncPersonContacts}. Absent
   * when none.
   */
  personContacts?: SyncPersonContacts;
  /**
   * The records written without lookups they held from the source, and why.
   * Written, so said apart from `errors` too. Absent when none.
   */
  lookupsLeftOut?: SyncLookupsLeftOut[];
  /**
   * The records the target refused on fields it named — a validation rule,
   * a restricted picklist refusing their value, a lookup filter — and that
   * went in once written again without those fields, as Forge's
   * `writtenWithoutFields` says it. Written, so said apart from `errors`:
   * the sentence saying so was listed among the refusals, in red under a run
   * that had succeeded. Absent when none.
   */
  writtenWithoutFields?: SyncWrittenWithoutFields;
  /**
   * The records updated that keep the target's own value in a field it takes
   * only as a record is created, where the source holds another: a detail
   * left under another parent. Written, so said apart from `errors`. Absent
   * when none.
   */
  createOnlyKept?: SyncCreateOnlyKept;
  /**
   * The order products created without the source's list price, which
   * Salesforce refuses on a price of another amount and gives them from the
   * price they point to. Written, so said apart from `errors`. Absent when
   * none.
   */
  listPricesLeftOut?: number;
  /**
   * The prices written that use the standard price and went in at the amount the
   * target holds it at, not the one read: Salesforce refuses any other. Absent
   * when none.
   */
  pricesAtStandard?: number;
  /**
   * The records written first without the lookups at an object written after
   * them — a cycle of lookups no order breaks — and given them by an update
   * once that object's records had their copies. Absent when none.
   */
  lookupsSetAfter?: SyncLookupsSetAfter;
  /**
   * The lookups of a cycle the records earlier runs of the configuration
   * created were left without — an earlier run stopped, or failed, before it
   * set them, or the target refused them — and what this run did with them:
   * set where they were still empty, left where they held a value, kept owed
   * otherwise, and why. Absent when none was owed.
   */
  lookupsFromEarlierRuns?: SyncLookupsFromEarlierRuns;
  /**
   * The classic encrypted fields (`encryptedstring`) of the object that the
   * user SandForge reads the source as reads masked, lacking View Encrypted
   * Data: left out of the read and of every record written, on a
   * bidirectional run out of the comparison too. The run copied the mask
   * (`***-**-1234`) into the target, over a record's real value on an update.
   * Absent when none.
   */
  encryptedLeftOut?: ApiName[];
  /**
   * Why the org would not say whether that user has View Encrypted Data, in
   * its words, when it would not: the fields are left out all the same.
   */
  encryptedUnread?: string;
  /**
   * The record type the target gave the records the run created of the
   * object without one, read back from them. Absent when there is nothing to
   * say: none was created so, or the target has no type of the object but
   * Master.
   */
  recordTypeGiven?: RecordTypeGiven;
  /**
   * The records the target refused for a lock and the run sent again, and
   * what became of them; those it still refused are among `errors` too.
   * Absent when none was sent again.
   */
  sentAgainForALock?: SentAgainForALock;
}

/** See {@link SyncObjectResult.notSentAgain}. */
export interface SyncNotSentAgain {
  records: number;
  /** The target's refusal of the first of them, in its words. */
  refusal: string;
  /**
   * What the same run, made again, does: writes them and copies nothing twice
   * — `sets`, once the insert no answer came for is settled for
   * `setsOnceSettled`, that run being refused until then —, or copies a second
   * time what this one created, `copiesAgain`: the run keeps no record of
   * which became which. Absent of an object read before its run ended.
   */
  runAgain?: SyncLookupsLeftOut['runAgain'];
}

/** See {@link SyncObjectResult.conflictsSettled}. */
export interface SyncConflictsSettled {
  /** The records written that held another value in the target, on a field the write sends. */
  records: number;
  /** Of them, those left with a value of the target's. */
  kept: number;
  /** The fields they differ on, the most frequent first, ten at most. */
  fields: string[];
  /** What decided which value stays. */
  strategy: SyncConflictStrategy;
}

/** See {@link SyncObjectResult.writtenWithoutFields}. */
export interface SyncWrittenWithoutFields {
  /** The records written so. */
  rows: number;
  /** Each field left out of them, what refused it, in its words, and of how many. */
  fields: ForgeRefusedField[];
}

/** See {@link SyncObjectResult.createOnlyKept}. */
export interface SyncCreateOnlyKept {
  /** The records that keep a value of the target's. */
  records: number;
  /** The fields they keep it in, by API name, sorted. */
  fields: ApiName[];
  /**
   * Why the target could not be read for what it holds: `records` and
   * `fields` then say those updated without a value of the source's, whatever
   * the target holds there. Absent when it was read.
   */
  unread?: string;
}

/** See {@link SyncObjectResult.lookupsSetAfter}. */
export interface SyncLookupsSetAfter {
  /** The records given their lookups. */
  records: number;
  /** The lookups set, by API name, sorted. */
  fields: string[];
  /** The objects of the cycle written after it, whose records the lookups waited for. */
  after: ApiName[];
}

/** See {@link SyncObjectResult.linkedToExisting} and {@link SyncObjectResult.linkedToCreated}. */
export interface SyncLinkedToExisting {
  /** The records linked. */
  records: number;
  /** The target's refusal of the first of them, in its words: which value or rule matched. */
  refusal?: string;
  /**
   * Of `records`, those linked to a copy an earlier run created, by that run.
   * Absent when none is known to be, and from {@link SyncObjectResult.linkedToCreated}.
   */
  copies?: SyncLinkedToCopies[];
}

/** Records linked to the copies one earlier run created in the target. */
export interface SyncLinkedToCopies {
  records: number;
  /** When that run began, as its file says it. */
  runAt: string;
}

/**
 * Records of one object written without some of the lookups they held, for
 * one reason:
 * - `notInTarget`: the target does not have an id one of them holds — the
 *   owner, a record no object of the run wrote —: it refused the records for
 *   it and took them sent again without those lookups, or, asked before a
 *   Bulk API job of them, said so, and they went without from the start;
 * - `ownerRefusedEarlier`: the target refused the same owner earlier in the
 *   run, so they were sent without it from the start;
 * - `parentRefused`: the lookup names a record written after them — of the
 *   same object, or of one their lookups and its own tie in a cycle — that
 *   the run set out to create and could not: they stay without it;
 * - `notSet`: written first without that lookup, the target refused the
 *   update that set it once the record it names was written (`refusal`);
 * - `whoseNotKnown`: of a record the target held before, the lookup names
 *   another record, and the target did not say what it named as the run wrote
 *   it: its value of old, or one someone gave it since. It stays as it is;
 * - `notReached`: written first without that lookup, the run was cancelled,
 *   or stopped, before it was set.
 */
export interface SyncLookupsLeftOut {
  /** The records written so. */
  records: number;
  /** The lookups they went without, by API name, sorted. */
  fields: string[];
  reason:
    | 'notInTarget'
    | 'ownerRefusedEarlier'
    | 'parentRefused'
    | 'notSet'
    | 'whoseNotKnown'
    | 'notReached';
  /**
   * For `notReached`, what the same run made again does of these records:
   * `sets` the lookups, which a saved configuration's insert keeps owed with
   * its pairs and an update or an upsert writes with the record;
   * `setsOnceSettled`, the same of a saved configuration one of whose inserts
   * broke with no answer, its next run refused until that call is settled; or
   * `copiesAgain`, the insert of a run no configuration keeps the pairs of,
   * which knows nothing of what this one copied. Absent of a run kept before
   * it was said.
   */
  runAgain?: 'sets' | 'setsOnceSettled' | 'copiesAgain';
  /** For `notSet`: the target's words on the first update it refused, or why the update failed. */
  refusal?: string;
}

/** See {@link SyncObjectResult.lookupsFromEarlierRuns}. */
export interface SyncLookupsFromEarlierRuns {
  /** The records given the lookups they were owed. */
  set: number;
  /** The records whose owed lookup held a value when read: left as they were, owed no longer. */
  held: number;
  /**
   * The records a read of the target that answered did not return: gone from
   * it since, or hidden from the user the run writes as. Owed no longer: no
   * later read returns them either. Absent when none.
   */
  gone?: number;
  /** The records still owed, by why. */
  kept: SyncLookupsFromEarlierRunsKept[];
  /** The lookups owed, by API name, sorted. */
  fields: string[];
}

/**
 * Records still owed a lookup once a run tried to set it, for one reason:
 * - `parentNotCopied`: the record it names has no copy in the target yet;
 * - `unread`: the read of the target failed, or returned the record without
 *   the field, so nothing was set;
 * - `notInTarget`: the target refused it for naming a record it does not hold:
 *   the copy of the record named is gone from it since;
 * - `limit`: the target's automation refused the update for one of its
 *   limits, at the size the object's records are sent at;
 * - `notSet`: the target refused the update that set it, or the call failed;
 * - `notReached`: the run was stopped, or failed, before it got to it.
 */
export interface SyncLookupsFromEarlierRunsKept {
  records: number;
  reason: 'parentNotCopied' | 'unread' | 'notInTarget' | 'limit' | 'notSet' | 'notReached';
  /** For `unread`, `notInTarget`, `limit` and `notSet`: the target's words, or why the call failed. */
  refusal?: string;
}

/**
 * An object a run writes later than its configuration lists it: after the
 * parent one of its lookups names, which the run writes first so that the
 * lookup names the parent's copy rather than an id the target does not hold.
 */
export interface SyncWriteOrderMove {
  objectApiName: ApiName;
  /** The object written before it, which `field` names. */
  after: ApiName;
  /** The lookup of `objectApiName` at `after`. */
  field: string;
  /**
   * `emailTasks`: moved for the tasks of the run's emails, which the platform
   * writes itself as it ties an email to its contacts, and not for a lookup of
   * its own; `field` is then the email's at its task. `feedPosts`: the posts of
   * a feed, moved after what the platform posts there itself, an email or a
   * comment; `field` is then the post's at its record. Absent otherwise.
   */
  why?: 'emailTasks' | 'feedPosts';
}

/**
 * The order a run writes its objects in, computed from the target's describe
 * of each before the first write: every parent a lookup names before the
 * object holding the lookup, the configuration's order kept otherwise.
 */
export interface SyncWriteOrder {
  /** Every object of the run, in the order it writes them. */
  objects: ApiName[];
  /** The objects written later than the configuration lists them, and the lookup why. */
  moved: SyncWriteOrderMove[];
  /**
   * Objects whose lookups name each other, which no order puts each after
   * the other: written in the configuration's order, the lookups at the ones
   * written later are left out of the write and set by an update once their
   * records are written. Empty when there are none.
   */
  cycles: ApiName[][];
}

/**
 * An object's classic encrypted fields that the user the source is read as
 * reads masked, lacking View Encrypted Data, which a run leaves out
 * (`SyncObjectResult.encryptedLeftOut`): what the Review step warns of.
 */
export interface SyncEncryptedFieldsMasked {
  objectApiName: ApiName;
  fields: ApiName[];
  /** See {@link SyncObjectResult.encryptedUnread}. */
  encryptedUnread?: string;
}

/**
 * What an object's filter reads that a delta run does not follow
 * (`SyncDeltaOutcome.filterNotFollowed`): what the Review step warns of.
 */
export interface SyncFilterNotFollowed {
  objectApiName: ApiName;
  reads: string[];
}

/**
 * Why a target takes no record of an object as a run writes it: it has not
 * the object, or the user the run writes as cannot see it (its describe
 * answers NOT_FOUND alike); that user may not create its records, for an
 * insert or an upsert, or edit them, for an update or an upsert; its
 * describe failed, or names no field that user may set on a record it creates,
 * so nothing says which fields it takes nor which of them hold an email, a
 * phone number or a personal value; or the field an upsert matches on is neither
 * an External ID nor one its describe marks `idLookup`, which every record is
 * refused for;
 * or a field of the key it matches on (`SyncObjectConfig.matchKey`) is not one
 * the target can find a record by as the run writes it.
 */
export type SyncUnwritableReason =
  | 'notInTarget'
  | 'notCreateable'
  | 'notUpdateable'
  | 'unread'
  | 'noFieldToSet'
  | 'notAKey'
  | 'notAMatchKey';

/**
 * What a write that matches on fields (`SyncObjectConfig.matchKey`) found in
 * the target, of one object: counts and field names alone, never a value.
 */
export interface SyncMatchKeyOutcome {
  /** The key's fields, as the target names them. */
  fields: ApiName[];
  /** Rows whose key one target record holds: updated. */
  found: number;
  /** Rows whose key no target record holds: created by an upsert, refused by an update. */
  notFound: number;
  /** Rows whose key two or more target records hold: refused, `MATCH_KEY_AMBIGUOUS`. */
  ambiguous: number;
  /** Rows whose key another row of the write holds too: refused, `MATCH_KEY_REPEATED`. */
  repeated: number;
  /** Rows a key field of which is empty as written: refused, `MATCH_KEY_EMPTY`. */
  empty: number;
  /**
   * Of an upsert, rows a lookup of whose key names a record the target does
   * not hold: refused, `MATCH_KEY_PARENT_NOT_FOUND`, and not counted among
   * `notFound`. Absent when none.
   */
  parentNotFound?: number;
  /**
   * The key's fields that hold personal data or a way to reach someone,
   * written as the source holds them: anonymized or neutralized, they would
   * match nothing. Empty when none.
   */
  keptAsRead: ApiName[];
}

/** Rows of an object a run reads and does not send, for one reason. */
export interface SyncLeftToThePlatform {
  objectApiName: ApiName;
  rows: number;
  /**
   * Set of an event's copies in the calendars of the users it invites, and of
   * a series, or what hangs from one, whose occurrences the run writes. None
   * of what the platform writes itself, and of a relation tied to nobody.
   */
  kind?: 'eventCopies' | 'series';
  /** Of the relations of emails, what is missing to tie them. */
  untied?: EmailRelationMissing;
  /** The reason, as the line of the object says it once the run read them. */
  note: string;
}

/**
 * What a run is held to before its first write, as the run and a simulation
 * of it measure it: the records it writes, counted object by object under
 * each filter, the data storage they take against what the target has left,
 * and the daily emails the target's automation sends as they go in, as
 * Forge, Seed and Autopilot hold their runs.
 */
export interface SyncWriteCheck {
  /** Records the run writes, per object, the most first. */
  objects: Array<{ objectApiName: ApiName; rows: number }>;
  /**
   * The records of `objects`, which a run is measured by. Of a simulation
   * that finds the run would write none of them, 0: nothing to write,
   * `notWritten` saying how many it counted.
   */
  total: number;
  /** Of the records read, those an earlier run of the configuration copied, left as they are. */
  alreadyCopied: number;
  /**
   * Of the records read, those an earlier run of the configuration linked to
   * a record the target held, left as they are. Absent when none.
   */
  alreadyLinked?: number;
  /** Of `alreadyLinked`, those linked to a copy an earlier run created, by that run. */
  alreadyLinkedToCopies?: SyncLinkedToCopies[];
  /**
   * Of `total`, the records an update or an upsert writes, which may each
   * write over a record the target holds — every one an update writes, at
   * most every one an upsert writes. Their values from before are read and
   * kept first, and removing the run puts them back. Absent when none.
   */
  overwrites?: number;
  /**
   * Of `total`, and of `overwrites`, the records earlier runs of the
   * configuration created without a lookup, which the run updates to set it
   * once its own writes are through (`SyncObjectResult.lookupsFromEarlierRuns`):
   * at most, as counted before a record is written. Absent when none.
   */
  owedLookups?: number;
  /**
   * Of `total`, the contact roles the platform may write itself as it takes
   * the opportunities the run creates, for the contact each goes in with,
   * which the run links to and does not send: at most, as a count of the
   * source says them, where the gate could not tell them from the rows
   * (`rolesLinked`). Counted in all the same. Absent when none.
   */
  rolesByThePlatform?: number;
  /**
   * The contact roles the run links to the one the platform writes itself as
   * it takes an opportunity the run creates, for the contact it goes in
   * with, and does not send: told from the rows the run writes — of a
   * simulation, as its reading found them. Not in `objects` nor `total`.
   * Counted in, the gate of one opportunity's sync said 4 records to write
   * of a run that wrote 3 and linked its role. Absent when none.
   */
  rolesLinked?: number;
  /**
   * Of `total`, the relations between contacts and accounts the platform may
   * make itself as it takes the contacts the run writes, for the account each
   * goes in with, which the run links to and does not send: at most, where
   * the gate could not tell them from the rows (`relationsLinked`). Counted
   * in all the same. Absent when none.
   */
  relationsByThePlatform?: number;
  /**
   * The relations the run links to the one the platform makes itself with a
   * contact, for its account, and does not send: told from the rows the run
   * writes — of a simulation, as its reading found them. Not in `objects` nor
   * `total`. Absent when none.
   */
  relationsLinked?: number;
  /**
   * Of `total`, the tasks the platform may write itself for the emails the run
   * creates, as it takes one or ties it to its contacts, which the run links
   * to and does not send: at most, as a count of the source says them. Counted
   * in all the same. Absent when none.
   */
  tasksByThePlatform?: number;
  /**
   * The tasks a simulation found the run would link to the ones the platform
   * writes for its emails, and not send. Not in `objects` nor `total`. Absent
   * when none.
   */
  tasksLinked?: number;
  /**
   * The emails an earlier run copied that this one ties to their contacts, at
   * most, or as a simulation found them: the platform writes their tasks
   * again, which the run then puts right. Not in `total`. Absent when none.
   */
  emailsTiedLate?: number;
  /**
   * The prices the run links to the one the target holds of the same product
   * and price book, which takes no second one: told from the rows the run
   * writes — of a simulation, as its reading found them. Not in `objects` nor
   * `total`. Absent when none, or where the gate could not tell them.
   */
  pricesLinked?: number;
  /**
   * The contacts of person accounts the run ties to the one the platform
   * writes with their account, and does not send: of a simulation, as its
   * reading found them. Not in `objects` nor `total`. Absent when none.
   */
  personContactsLinked?: number;
  /**
   * The rows the run reads and does not send — the platform writes them
   * itself, or they are the relation of an email it can tie to nobody — by
   * object and reason: told before a record is written, or as a simulation
   * found them. Not in `objects` nor `total`. Absent when none.
   */
  leftToThePlatform?: SyncLeftToThePlatform[];
  /**
   * Of `total`, the relations of emails that name a contact, a lead or a user
   * the target may not hold, at most: one with no match there is not sent.
   * Counted in all the same, where the gate could not tell them. Absent when
   * none, and of a simulation, which tells them.
   */
  relationsMayBeUntied?: number;
  /**
   * Of `total`, the person accounts the run updates with the fields of their
   * contact their own write does not carry: at most, as counted before a
   * record is read. Absent when none.
   */
  personAccountsUpdated?: number;
  /** The `sandforge.safety.confirmAboveRecords` value `total` is past; absent when it is not. */
  aboveRecords?: number;
  /**
   * Of a simulation, of the records of `objects`: what the run counts from
   * the source that the simulation found it would not write, held back or
   * refused, as each object's line says. A run is measured by what it
   * counts, so a simulation is too: what it writes is `total` less these, and
   * none when `total` is 0, every record it counted being among these.
   * Absent when none, and of a run.
   */
  notWritten?: number;
  /** The data storage the records it creates take, against what the target has left. */
  storage: {
    verdict: 'fits' | 'near' | 'exceeds' | 'unread';
    estimateMB: number;
    maxMB?: number;
    remainingMB?: number;
    /** Why the target did not say what it has left. */
    unread?: string;
    /**
     * Of `remainingMB`, what runs from this machine wrote to the target, or
     * are still writing, that it has not counted yet: taken off as the
     * verdict was given. Absent when nothing is.
     */
    uncountedWrites?: UncountedWrites;
    /**
     * The half MB the rounding of `/limits` may hide, kept off what is left,
     * when it alone refused the records or made them near what is left.
     */
    roundingMB?: number;
  };
  /** Per daily email limit the target's automation sends against as the records go in. */
  emails: Array<{
    limit: 'SingleEmail' | 'DailyWorkflowEmails';
    emails: number;
    verdict: 'fits' | 'exceeds' | 'unread';
    remaining?: number;
    max?: number;
    /** Set where the target counts its email alerts against its single emails, as a Developer Edition does. */
    alertsCounted?: true;
    objects: Array<{ objectApiName: ApiName; perRecord: number }>;
    /** Why the limit could not be read. */
    unread?: string;
  }>;
  /** Why the target's automation could not be read, so no email was counted; absent when it was. */
  emailsUnread?: string;
  /**
   * What still runs of the target's automation that may send an email as the
   * records go in, and whether the target delivers them: read only when a
   * sender is left. A run is asked, or refused unattended, unless the emails
   * are accepted or withheld. Absent when nothing sends.
   */
  deliverability?: RunDeliverability;
  /**
   * The target's integrations that still name production, when something
   * runs as the run writes to call them: read with its automation, of a
   * sandbox alone (`productionEndpointsToSay`). Absent otherwise.
   */
  endpoints?: ProductionEndpoints;
  /**
   * The objects the target would take none of, as the run writes them, with
   * the records the run would write of each: it has not the object, or the
   * user the run writes as may not see, create or edit it, or it would not
   * describe it. Not counted in `objects`. A run asks whether to leave them
   * out; one nobody watches, and the command line, are refused. Absent when none.
   */
  unwritable?: Array<{
    objectApiName: ApiName;
    rows: number;
    why: SyncUnwritableReason;
    /** Of `notAKey`: the field the upsert matches on. */
    key?: ApiName;
  }>;
  /**
   * The rows of the objects written after one of `unwritable` the run holds
   * back, not written: a lookup of theirs names a record of an object left
   * out — `parent`, by `field` —, or a row held back in turn. Not counted in
   * `objects`. Counted under each filter alone, they were said to be written:
   * "4 records to write" of a run that would write none. Absent when none.
   */
  heldBack?: Array<{
    objectApiName: ApiName;
    rows: number;
    /** The object and the lookup that hold back the first of them. */
    parent: ApiName;
    field: ApiName;
    /**
     * Each object and lookup that holds rows back, with how many, in the
     * order first met: `rows` in all. A price left out for one held back is
     * counted under that one's. `parent` alone said 13 prices held back by
     * `Pricebook2Id` where the dry run held 9 back by `Product2Id`. Absent
     * from a check made before it was counted.
     */
    parents?: Array<{ parent: ApiName; field: ApiName; rows: number }>;
  }>;
  /**
   * The API requests the run takes of the target, roughly, against the daily
   * requests it has left: `near` when the run would leave it under a tenth of
   * them, `exceeds` past them — refused, as a run would stop part way through.
   * Absent for a run that writes nothing.
   */
  apiRequests?: {
    verdict: 'fits' | 'near' | 'exceeds' | 'unread';
    estimate: number;
    remaining?: number;
    max?: number;
    /** Why the target did not say what it has left. */
    unread?: string;
    /**
     * Of a run both ways read from the panel, how many more times at most a
     * whole read of the target that fails for a passing reason is sent again,
     * its describe and its pages: not counted in `estimate`, as no failure
     * is known before the run. Absent where the read is sent once.
     */
    readsAgain?: number;
    /**
     * Set of a run that deletes in the target what was deleted in its source
     * (`propagateDeletes`): the requests that take -- the reads of the
     * records, of what goes with them and of the relations of their contacts,
     * and their deletes -- are not in `estimate`, how much there is to delete
     * being told once the rest is written. Absent from any other run.
     */
    deletionsNotCounted?: true;
    /**
     * Set when the command line's read of what the target's automation did
     * after the run would alone have taken it past what the target has
     * left: the run goes without it, and `estimate` leaves it out.
     */
    observeSkipped?: true;
    /**
     * `estimate` said apart, as seed's and clone's `--json` give it: the
     * run's own requests, then the checkpoint taken first, the mute's lease,
     * the read-backs, the deliverability read, `observe`, the command line's
     * read of what the target's automation did after the run, and
     * `duplicates`, the records a duplicate rule of the target may refuse,
     * each sent again on its own to learn the record it matched, at most.
     * Absent when the run's own are all there is.
     */
    parts?: {
      run: number;
      checkpoint?: number;
      mute?: number;
      readBack?: number;
      deliverability?: number;
      fit?: number;
      observe?: number;
      duplicates?: number;
    };
  };
  /**
   * What the run comes to before it writes, asked from the page: it writes,
   * it asks first — past the setting's volume, near the storage, when the
   * storage could not be read, past a daily email limit, or when what is
   * left of one, or the target's automation, could not be read — or it is
   * refused, past the storage. A run nobody watches is refused past a daily
   * email limit too, and the command line past either. Of a simulation that
   * finds the run would write none of the records it counts, and would not
   * be asked or refused first, `nothing`: it said `writes` beside them.
   */
  verdict: 'writes' | 'asks' | 'refused' | 'nothing';
  /**
   * Why what the checkpoint asked first would hold could not be read, which
   * refuses the run: its verdict alone said refused, with no reason.
   */
  checkpointUnread?: string;
  /**
   * Whether the user the run reads the source as holds View All Data, read
   * once for the run: said beside what it counted, no part of its verdict.
   * Absent where nothing read it.
   */
  readAs?: ReadAs;
}

/**
 * An active validation rule of the target on an object a run writes: what a
 * simulation cannot evaluate, listed beside what it predicts.
 */
export interface SyncValidationRule {
  /** The rule's name, after its package's namespace for a packaged one. */
  name: string;
  /** What the rule says when it refuses a record. */
  message: string;
  /** The field it shows its error on; absent for the top of the page. */
  field?: string;
  /**
   * The email and phone fields its formula reads that the run makes
   * unreachable before it writes them, by their names in the target: read off
   * the formula, never evaluated. Refused on one, a record goes again with an
   * address under `.test` or the number in another layout of the same
   * fictional one, then without the field unless the target requires it,
   * whatever field the rule shows its error on. Absent when it reads none, or
   * the configuration keeps them as read.
   */
  readsUnreachable?: string[];
}

/** Records a simulation counts refused for one reason the target names by its status code. */
export interface SyncSimulatedRefusal {
  /** The status code: `DUPLICATE_VALUE`, `REQUIRED_FIELD_MISSING`… */
  code: string;
  /** How many records. */
  rows: number;
  /** Why, in the words of the object's notes, the code among them. */
  note: string;
}

/**
 * What a sync run would do with one object, as a simulation found it: both
 * orgs read and compared, nothing written. The target's validation rules,
 * duplicate rules and automations are not run, so a record they would refuse
 * is counted as the run would send it; the validation rules are listed.
 */
export interface SyncObjectSimulation {
  objectApiName: ApiName;
  operation: SyncOperation;
  /** Rows the source read returned. */
  read: number;
  /** Records the target would create. */
  insert: number;
  /** Records the target holds already, which the write would update. */
  update: number;
  /** Records the target holds, which the write would delete. */
  delete: number;
  /** Rows the run leaves out before it writes; `notes` says why. */
  skipped: number;
  /** Records the run would send that the target cannot take as asked; `notes` says why. */
  refused: number;
  /**
   * Of the records counted `refused`, those the simulation knows the status
   * code the target refuses them with, by code and reason — a record refused
   * for two counted under each —, as a run names what the org refused: what
   * a pipeline's dry run says beside its counts. Absent when none.
   */
  refusedFor?: SyncSimulatedRefusal[];
  /**
   * On a bidirectional run, records both orgs hold whose values differ on a
   * field the run writes: the strategy decides which value is written. Zero
   * on a run that writes source to target, which does not compare.
   */
  conflicts: number;
  /** The fields those records differ on, the most frequent first, ten at most. */
  conflictFields: string[];
  /** What the counts leave unsaid, in words. */
  notes: string[];
  /**
   * On a delta configuration: how a run would read the object, and the target
   * records it would delete for the source's deletions — counted in `delete`
   * as well.
   */
  delta?: SyncDeltaOutcome;
  /** On a configuration that copies files: the files a run would copy, and those it would skip. */
  files?: SyncFilesOutcome;
  /**
   * The target's active validation rules on the object, which the simulation
   * cannot evaluate: a record one of them refuses is counted as written.
   * Absent when the object has none, when the run only deletes, or when they
   * could not be read (`SyncSimulationResult.validationRulesUnread`).
   */
  validationRules?: SyncValidationRule[];
  /**
   * Of the records an insert of a saved configuration would read, those an
   * earlier run of it copied whose copy is still in the target, which a run
   * leaves as they are: counted among `skipped`. Absent when none.
   */
  alreadyCopied?: number;
  /**
   * Of the records an insert of a saved configuration would read, those an
   * earlier run of it linked to a record the target held, which a run leaves
   * as they are: counted among `skipped`, apart from `alreadyCopied`. Absent
   * when none.
   */
  alreadyLinked?: number;
  /** Of `alreadyLinked`, those linked to a copy an earlier run created, by that run. */
  alreadyLinkedToCopies?: SyncLinkedToCopies[];
  /**
   * The contact roles a run would link to the one the platform writes itself
   * as it takes an opportunity the run creates, for the contact it goes in
   * with, rather than insert: counted among `skipped`, as a run counts them
   * ({@link SyncObjectResult.writtenByThePlatform}). Of `Task`, the tasks it
   * would link to the ones the platform writes for the run's emails. Absent
   * when none.
   */
  writtenByThePlatform?: number;
  /**
   * The relations between contacts and accounts a run would link to the
   * direct one the platform makes of a contact with its account, rather than
   * insert: counted among `skipped`, as a run counts them
   * ({@link SyncObjectResult.directRelations}). Absent when none.
   */
  directRelations?: number;
  /**
   * Of the relations of emails, the emails an earlier run copied that a run
   * would tie to their contacts: the platform writes their tasks again, which
   * the run puts right. Absent when none.
   */
  emailsTiedLate?: number;
  /**
   * The prices a run would link to the one the target holds of the same
   * product and price book, which takes no second one: counted among
   * `skipped`, as a run counts them ({@link SyncObjectResult.linkedToExisting}).
   * Absent when none.
   */
  pricesLinked?: number;
  /**
   * The contacts of person accounts a run would tie to the one the platform
   * writes with their account, rather than send: counted among `skipped`, as
   * a run counts them ({@link SyncObjectResult.personContacts}). Absent when
   * none.
   */
  personContacts?: Pick<SyncPersonContacts, 'records' | 'given' | 'kept'>;
  /**
   * The records a run would update that would keep the target's own value in a
   * field it takes only as a record is created ({@link SyncObjectResult.createOnlyKept}):
   * counted in `update`. Absent when none.
   */
  createOnlyKept?: SyncCreateOnlyKept;
  /** See {@link SyncObjectResult.listPricesLeftOut}: what a run would create so. Absent when none. */
  listPricesLeftOut?: number;
  /** See {@link SyncObjectResult.pricesAtStandard}: what a run would write so. Absent when none. */
  pricesAtStandard?: number;
  /** See {@link SyncObjectResult.encryptedLeftOut}: what a run would leave out. */
  encryptedLeftOut?: ApiName[];
  /** See {@link SyncObjectResult.encryptedUnread}. */
  encryptedUnread?: string;
  /** Of an object matched on fields: what the read of its key found, as a run reads it. */
  matchKey?: SyncMatchKeyOutcome;
  /**
   * See {@link SyncObjectResult.lookupsFromEarlierRuns}: what a run would do with the
   * lookups owed, read in the target as it reads them, `set` those it would
   * set. Absent when none is owed.
   */
  lookupsFromEarlierRuns?: SyncLookupsFromEarlierRuns;
  /**
   * The record type the target's describe says it gives the records a run
   * would create of the object without one. Absent when there is nothing to
   * say, as {@link SyncObjectResult.recordTypeGiven}.
   */
  recordTypeGiven?: RecordTypeGiven;
}

/** What a sync run would do, object by object, as a simulation found it. */
export interface SyncSimulationResult {
  configId: UUID;
  operationId: UUID;
  direction: SyncDirection;
  conflictStrategy: SyncConflictStrategy;
  /** The objects simulated, in the order the run would write them. */
  objects: SyncObjectSimulation[];
  duration: number;
  timestamp: ISODateString;
  /** Set when a cancel stopped the simulation before its last object. */
  cancelled?: boolean;
  /** The error a read met. A run would stop on it too, at the same object. */
  error?: string;
  /**
   * When `error` is a refusal a run meets before its first write — its files
   * refused, what earlier runs copied unread —, the code the run is refused
   * with: what a dry run names under `wouldBeRefusedCodes`. Absent for an
   * error a read met.
   */
  errorCode?: string;
  /** The object whose read failed, when one did. */
  failedObject?: ApiName;
  /** On a configuration that copies files: what they would take of the target's file storage. */
  files?: SyncFilesStorage;
  /** What a run would anonymize before it writes, when it anonymizes (`SyncConfig.anonymize`). */
  anonymization?: SyncAnonymizationReport;
  /**
   * Why the target's validation rules could not be listed, when the org
   * refused to say: any of them may still refuse a record counted as written.
   */
  validationRulesUnread?: string;
  /**
   * Another run of the configuration into the same org going on as the
   * simulation started: its counts are the target's before that run ends, and
   * a run started meanwhile is refused (`SYNC_ALREADY_RUNNING`). Absent when
   * none is known to.
   */
  runningNow?: SyncRunGoingOn;
  /** The order a run writes the objects in, as `objects` lists them; absent when it could not be computed. */
  writeOrder?: SyncWriteOrder;
  /** What a run would be held to before its first write; absent when it could not be measured. */
  writeCheck?: SyncWriteCheck;
  /**
   * What the checkpoint a run asked to take one first would hold and cost,
   * and the refusal it would meet. Absent when the simulation was not asked
   * with `checkpointFirst`.
   */
  checkpoint?: RunCheckpointEstimate;
  /** Why the records could not be counted before the first write, when they could not: a run stops there. */
  writeCheckUnread?: string;
  /**
   * What a run asked to mute the target's automation would assign, keep
   * quiet, leave running and lift beside, planned with nothing assigned.
   * Absent when the simulation was not asked with `muteAutomation`.
   */
  mutedAutomation?: MutedAutomation;
  /** Why a run asked to mute would be refused, nothing written: the simulation is then of a run without it. */
  muteRefused?: string;
  /**
   * The most records of one object a run reads, of either org
   * (`sandforge.sync.maxRecordsPerObject`), as the simulation read them.
   */
  readCap?: number;
  /**
   * The objects whose read of the source the bound cut: a run copies part
   * of each. Said on a toast alone, and not in the results. Absent when none.
   */
  cutAtReadCap?: ApiName[];
  /** What it found of the objects a run matches and never writes (`SyncConfig.matched`). */
  matched?: SyncMatchedOutcome[];
  /** What a run would read of the objects it reads for their related records alone. */
  related?: SyncRelatedOutcome[];
}

/** See {@link SyncSimulationResult.runningNow}. */
export interface SyncRunGoingOn {
  startedAt: ISODateString;
  /** Where it runs: the editor, or the command line. */
  from: 'editor' | 'commandLine';
}

/** What one earlier run between two orgs left in the target of the objects asked about. */
export interface SyncRunCopies {
  /** `realtime` when it is a session of the Real-Time tab, which that tab removes, not the history. */
  run: { runId: string; configName: string; startedAt: ISODateString; realtime?: true };
  /** Of what that run created, per object asked about, the records still in the target. */
  objects: Array<{ objectApiName: ApiName; count: number }>;
  /** Of those objects, the records that run sent no answer came for: see `EarlierRunCopies.mayHold`. */
  mayHold?: Array<{ objectApiName: ApiName; count: number }>;
  /**
   * Why the target could not be asked which are still there: the counts are
   * then what the run created less what its removals took.
   */
  unread?: string;
}

/**
 * What earlier runs between two orgs left in the target, as a re-run or a
 * Quick Sync of the same objects would meet it: a run of a saved
 * configuration leaves what earlier runs of it copied as it is; any other
 * insert writes every record again. What the last of those runs left stands on
 * it, what the others left in `olderRuns`.
 */
export interface SyncEarlierCopies extends Partial<
  Pick<SyncRunCopies, 'run' | 'mayHold' | 'unread'>
> {
  /** Whether the configuration is saved, so its runs leave what earlier runs of it copied as it is. */
  leftAsIs: boolean;
  /** What the last run left (`run`); empty when none did, or when it only sent records it got no answer for. */
  objects: SyncRunCopies['objects'];
  /** The runs before it told besides, the newest first: see `EarlierCopies.olderRuns`. */
  olderRuns?: SyncRunCopies[];
}

/** Conflict record needing resolution */
export interface ConflictRecord {
  objectApiName: ApiName;
  recordId: string;
  sourceValues: Record<string, unknown>;
  targetValues: Record<string, unknown>;
  /** Base (common ancestor) values for 3-way merge, if available */
  baseValues?: Record<string, unknown>;
  conflictFields: string[];
  resolution?: SyncConflictStrategy;
}

/** Type of conflict detected between source and target */
export type ConflictType = 'edit/edit' | 'delete/edit' | 'edit/delete' | 'create/edit';

/** Per-field resolution choice for manual conflict resolution */
export interface FieldResolution {
  /** The resolved value for this field */
  value: unknown;
  /** Where the value came from */
  source: 'source' | 'target' | 'manual';
}

/**
 * Unified conflict representation for the UI.
 * Normalizes both CDCConflict (real-time) and ConflictRecord (batch sync)
 * into a single shape for display and resolution in the WebView.
 */
export interface UIConflict {
  /** Unique ID for this conflict (e.g., `${objectApiName}:${recordId}:${timestamp}`) */
  id: string;
  /** API name of the Salesforce object */
  objectApiName: ApiName;
  /** Salesforce record ID */
  recordId: string;
  /** What the target calls the record; absent when it did not say. */
  recordName?: string;
  /** Type of conflict */
  conflictType: ConflictType;
  /** Values from the source org */
  sourceValues: Record<string, unknown>;
  /** Values from the target org */
  targetValues: Record<string, unknown>;
  /** Base (common ancestor) values for 3-way merge */
  baseValues?: Record<string, unknown>;
  /** List of field API names that are in conflict */
  conflictFields: string[];
  /** When the conflict was detected */
  timestamp: ISODateString;
  /** Whether the conflict has been resolved */
  resolved: boolean;
  /** Bulk resolution strategy applied, if any */
  resolution?: ConflictStrategy;
  /** Per-field resolution choices when strategy is 'manual' */
  fieldResolutions?: Record<string, FieldResolution>;
  /** Whether the decision was settled without a write: the target keeps what it holds. */
  nothingWritten?: true;
  /** For a deletion, what the target would delete along with the record, as counted when it was held. */
  goesAlong?: SyncGoneAlong[];
  /** Why it could not all be counted: more may go. */
  goesAlongUnread?: string;
}

// ─── CDC (Change Data Capture) Real-Time Sync Types ──────────────────────────

/** CDC change type from Salesforce Streaming API */
export type CDCChangeType = 'CREATE' | 'UPDATE' | 'DELETE' | 'UNDELETE';

/** Parsed CDC event from the Salesforce Streaming API */
export interface CDCEvent {
  /** Unique replay ID for event ordering and replay */
  replayId: number;
  /** API name of the changed object */
  objectApiName: ApiName;
  /** Type of change */
  changeType: CDCChangeType;
  /** Salesforce record IDs affected */
  recordIds: string[];
  /** Changed field values (for CREATE/UPDATE) */
  changedFields: Record<string, unknown>;
  /** Header info: commit timestamp, transaction key, etc. */
  commitTimestamp: ISODateString;
  /** User ID who made the change */
  commitUser: string;
  /** Transaction key for grouping related changes */
  transactionKey: string;
}

/** Status of a real-time sync session */
export type RealTimeSyncStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'syncing'
  | 'paused'
  | 'error';

/** Metrics for a real-time sync session */
export interface RealTimeSyncMetrics {
  /** Total events received since session start */
  eventsReceived: number;
  /**
   * Records written to the target, once for each change that names them: one
   * change names every record its transaction gave the same values.
   */
  eventsApplied: number;
  /** Records that were not written and should have been, counted as those written are. */
  eventsFailed: number;
  /** Records left as the target holds them, by the conflict strategy or by a decision. */
  recordsKept: number;
  /** Records held for a decision and not decided, those dropped as the session stopped included. */
  recordsHeld: number;
  /** Events received in the current minute */
  eventsPerMinute: number;
  /** Average replication lag in milliseconds */
  averageLagMs: number;
  /** Current replication lag in milliseconds */
  currentLagMs: number;
  /** Error rate as a percentage (0-100) */
  errorRate: number;
  /** Session start time */
  startedAt: ISODateString;
  /** Last event received timestamp */
  lastEventAt?: ISODateString;
}

/** Configuration for a real-time CDC sync session */
export interface RealTimeSyncConfig {
  /** Unique session identifier */
  sessionId: UUID;
  /** Source org ID (where CDC events originate) */
  sourceOrgId: UUID;
  /** Target org ID (where changes are replicated) */
  targetOrgId: UUID;
  /** Object API names to subscribe to */
  watchedObjects: ApiName[];
  /** Conflict resolution strategy for incoming changes */
  conflictStrategy: ConflictStrategy;
  /** Flush interval in milliseconds for batching changes */
  flushIntervalMs: number;
  /** Maximum batch size for flushing buffered changes */
  maxBatchSize: number;
}

/** A single replication conflict detected during CDC sync */
export interface CDCConflict {
  /** CDC event that triggered the conflict */
  event: CDCEvent;
  /** Current values in the target org */
  targetValues: Record<string, unknown>;
  /** When the target record was last modified */
  targetLastModified: ISODateString;
  /** Whether the conflict has been resolved */
  resolved: boolean;
  /** Resolution chosen, if resolved */
  resolution?: ConflictStrategy;
}

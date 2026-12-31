/**
 * Core data structures of the Frozen Reference Dataset engine.
 *
 * Two dataset shapes exist:
 *
 *  - {@link ExtractedDataset}: raw records pulled from the source org.
 *    Field values still hold source data and source IDs; records are
 *    already keyed by a stable `referenceId`. This shape NEVER leaves the
 *    sas (quarantine zone outside the repo).
 *  - {@link FrozenDataset}: the pseudonymized, versionable artifact.
 *    Records carry `referenceId`s, in-scope lookups hold `referenceId`s
 *    (not source IDs), RecordTypeId fields hold the RecordType *Name*.
 *
 * The load-phase contract is expressed here as interfaces the engine calls
 * but does not implement itself: `TargetRecordTypeIdResolver` resolves
 * RecordTypes against the target org, `SasReferenceIdMappingStore` persists
 * the referenceId mapping in the sas. FrozenDatasetHandler wires both.
 */

import type {
  ForgeLastModified,
  ForgeUpdateSent,
  ForgeWrittenBetween,
  FrozenArchivedActivities,
  FrozenExclusionCost,
  FrozenRowsOfDrafts,
  FrozenPeopleNotRead,
  FrozenValuesNotKept,
} from '@sandforge/shared';
import type { GivenRecordType } from '../../core/metadata/recordTypeGiven.js';
import type { RecordTypeNameParts } from '../../core/metadata/recordTypeNames.js';
import type { RowsLeftOut } from '../../core/common/platformRecords.js';
import type { UpdateCallKept } from '../sync/updateCalls.js';
import type { JournalCall } from './loadOpenCalls.js';
import type { OpenCalls } from './SasReferenceIdMappingStore.js';

/** A raw record as extracted from the source org, keyed by referenceId. */
export interface ExtractedRecord {
  /**
   * Stable synthetic identifier (`<ObjectApiName>-NNNNNN`, assigned in
   * source-ID-sorted order so identical exports produce identical ids).
   * This is the ONLY join key allowed in the sas and in the frozen
   * dataset.
   */
  referenceId: string;
  /** Source-org record ID. Working data: sas-only, never frozen. */
  sourceId: string;
  /** Field values exactly as queried (source values, source lookup IDs). */
  fields: Record<string, unknown>;
}

/** Raw extraction result for one object. */
export interface ExtractedObjectData {
  objectApiName: string;
  records: ExtractedRecord[];
}

/** One entry of `rt-map.json` produced at extraction. */
export interface RecordTypeMapEntry {
  /** Source-org RecordType ID (sas-only). */
  id: string;
  sobjectType: string;
  developerName: string;
  /**
   * The namespace of the package that installed it, `null` for the org's own.
   * Absent from an rt-map written before the namespace was read.
   */
  namespacePrefix?: string | null;
  /** UI label — what anonymized RecordTypeId fields carry. */
  name: string;
}

/**
 * The people and the companies the records of a dataset point at and it does
 * not hold, as the source names them (`peopleOfADataset`): working data, in
 * memory alone.
 */
export interface PeopleOfADataset {
  /** Their names, by the object they are records of. */
  named: ReadonlyArray<{
    objectApiName: string;
    rows: ReadonlyArray<Readonly<Record<string, unknown>>>;
  }>;
  /**
   * The records the dataset's lead to a company through and that it does not
   * hold, the case of an email: each by its `Id` and its lookups at accounts.
   */
  between?: ReadonlyArray<Readonly<Record<string, unknown>>>;
  /** Those the source did not give the name of, by object. */
  notRead: FrozenPeopleNotRead[];
}

/** Raw extraction result — sas-only working data. */
export interface ExtractedDataset {
  objects: ExtractedObjectData[];
  /**
   * Frozen date bound applied to every extraction query
   * (`CreatedDate <= asOf` — see FrozenDatasetExtractor docs for why a
   * CreatedDate bound is the SOQL-feasible "AS OF").
   */
  asOf: string;
  /** RecordType map captured at extraction time. */
  recordTypeMap: RecordTypeMapEntry[];
  /**
   * Objects read without the `asOf` bound, because they carry no
   * `CreatedDate` to bound on.
   *
   * The bound is what makes this dataset frozen. An object that cannot take
   * it is read as it stands, and named here rather than left to look like the
   * rest — a caller that has to state what its dataset is frozen to needs to
   * know which part of it is not.
   */
  unboundedObjects: string[];
  /**
   * Per object, the fields holding a file's bytes (`base64`). A query gives
   * the address of the bytes and no bytes: an object that holds a file is
   * left out of the frozen dataset.
   */
  fileFields: Record<string, string[]>;
  /** The source org's standard price book, when the dataset carries prices. */
  standardPricebookSourceId?: string;
  /**
   * The records read and left out, by object and reason: the platform writes
   * them itself and refuses one from a copy — a tracked change — or they
   * cannot go in without one it does.
   */
  leftToThePlatform?: RowsLeftOut[];
  /**
   * The records held that cannot be loaded as they are, for an object
   * `excludedObjects` leaves out, by object and object excluded. Absent when
   * none is.
   */
  exclusionCosts?: FrozenExclusionCost[];
  /**
   * The rows of an object added for a status, read and left out: those of the
   * records in Draft, which need none. Absent when there are none.
   */
  rowsOfDrafts?: FrozenRowsOfDrafts[];
  /**
   * The fields, as `Object.Field`, left out of every record: classic
   * encrypted fields the user the source was read as reads masked, lacking
   * View Encrypted Data. Absent when none is.
   */
  encryptedNotKept?: string[];
  /** Why the source would not say whether its user views encrypted data, when it would not. */
  encryptedUnread?: string;
  /**
   * The first and last names of the people it holds, as `Object.Field`, the
   * user the source was read as does not see (`hiddenNamesOf`). Absent when
   * none is.
   */
  hiddenNames?: string[];
  /** Whom its texts are read for besides the people and the companies it holds. Absent, no one. */
  people?: PeopleOfADataset;
  /**
   * The tasks and events the source archived, per object the extraction read:
   * how many it holds, or left out. Absent when it read neither object, or
   * could not read them so.
   */
  archivedActivities?: FrozenArchivedActivities[];
}

/** A pseudonymized record of the frozen dataset. */
export interface FrozenRecord {
  /** Stable synthetic identifier — the join key the load phase persists. */
  referenceId: string;
  /**
   * Pseudonymized field values. In-scope lookups carry the target
   * record's `referenceId`; `RecordTypeId` carries the RecordType Name.
   */
  fields: Record<string, unknown>;
  /**
   * The record type the record had in the source, as metadata names it:
   * `ns__Retail` for package `ns`'s, `Retail` for the org's own. What the load
   * resolves it by: the label `RecordTypeId` carries is one two record types
   * of an object can share — a package's and the org's own — and then says
   * nothing of which the record had. Absent from a record on Master, of an
   * object with no record type, and from a dataset extracted before it was
   * kept, whose label is then all there is.
   */
  recordTypeDeveloperName?: string;
  /**
   * Of a post Salesforce wrote to a feed, which email, comment, activity or
   * article of the dataset it tells of, by its `referenceId`: what the load
   * links it by to the one Salesforce writes for the copy. `null` when the org
   * did not let it be told, or for one left out. Absent from any other record,
   * and from a dataset extracted before it was kept.
   */
  tellsOf?: string | null;
}

/** Pseudonymized records for one object. */
export interface FrozenObjectData {
  objectApiName: string;
  records: FrozenRecord[];
}

/**
 * RecordType reference carried by the frozen dataset so the load phase
 * can resolve target-org IDs *by DeveloperName*, never by label.
 */
export interface FrozenRecordTypeRef {
  name: string;
  /** The DeveloperName, without the namespace. */
  developerName: string;
  /**
   * The namespace of the package that installed it, `null` for the org's
   * own: a package's record type loads as the same package's in the target,
   * never as the org's own of that DeveloperName. Absent from a dataset
   * extracted before the namespace was read, whose names are then resolved by
   * DeveloperName alone, and refused where the target holds two.
   */
  namespacePrefix?: string | null;
}

/**
 * Sidecar link between a person Account and its PersonContact, as
 * referenceId→referenceId pairs emitted by the anonymization phase. The
 * platform writes a person account's contact itself as it takes the account,
 * and `Account.PersonContactId` is set by no insert and no update: the load
 * maps the contact onto the one the platform wrote with its account, or, where
 * the target wrote none, sends it as a contact of that account (see
 * `FrozenDatasetLoader.linkPersonContacts`).
 */
export interface PersonContactLink {
  accountReferenceId: string;
  contactReferenceId: string;
}

/** The versionable frozen dataset — contains no source-org values. */
export interface FrozenDataset {
  /** Semver of the dataset content (mirrors manifest `version`). */
  datasetVersion: string;
  objects: FrozenObjectData[];
  /** RecordTypes referenced by the dataset, per object (names only). */
  recordTypes: Record<string, FrozenRecordTypeRef[]>;
  /** PersonContact sidecar consumed by the load phase. */
  personContactSidecar: PersonContactLink[];
  /**
   * The referenceId of the standard price book. Every org has exactly one and
   * none can be created, so the load matches it to the target's own.
   */
  standardPricebook?: string;
  /**
   * Objects left out because they carry files, whose bytes the extraction
   * does not read: a record emptied of its file cannot be loaded — run for
   * real, a quote document came back as an Apex exception.
   * Set by the anonymizer, for the manifest; not written with the data.
   */
  filesLeftOut?: string[];
  /**
   * The texts cut to the length of their field once redacted, by
   * `Object.Field`, with how many of each. Absent when none was; set and said
   * as `filesLeftOut` is.
   */
  textsCut?: FrozenValuesNotKept[];
}

/**
 * Load-phase contract, implemented by {@link TargetRecordTypeIdResolver}.
 * Resolves a RecordType reference to a target-org RecordType ID by
 * (SobjectType, NamespacePrefix, DeveloperName); labels are never used
 * because they differ between orgs (mojibake included).
 */
export interface RecordTypeIdResolver {
  /**
   * The target id for a DeveloperName: one the running user can create
   * records with, `null` when the target has no such record type, the record
   * type marked unavailable when it exists but is not the user's, or the
   * record types it could be when the name does not say which.
   *
   * @param developerName - `ns__Retail` names package `ns`'s; a bare name,
   *   unless `namespacePrefix` says, the one record type that carries it.
   * @param namespacePrefix - The namespace the record type is known to have,
   *   `null` for the org's own; `undefined` when the name is all there is.
   */
  resolveByDeveloperName(
    orgId: string,
    sobjectType: string,
    developerName: string,
    namespacePrefix?: string | null,
  ): Promise<string | null | UnavailableRecordType | AmbiguousRecordType>;
  /**
   * What the target gives a record of the object sent without a record type,
   * for the user the load writes as, from the describe the resolver holds;
   * undefined when it holds none. What a record whose type was dropped gets.
   */
  givenRecordType?(orgId: string, sobjectType: string): Promise<GivenRecordType | undefined>;
}

/**
 * A bare DeveloperName two record types of the object carry in the target —
 * a package's and the org's own — named by what tells them apart: the
 * name alone does not say which one a record had.
 */
export interface AmbiguousRecordType {
  ambiguous: true;
  /** The namespace and DeveloperName of each. */
  carriers: RecordTypeNameParts[];
}

/**
 * A record type the target has and the running user cannot create records
 * with: it exists, it is active, it resolves by DeveloperName — and it is not
 * assigned to that user, so Salesforce refuses every insert that names it
 * ("this ID value isn't valid for the user").
 */
export interface UnavailableRecordType {
  unavailable: true;
  id: string;
}

/**
 * The records of one object a load created — inserted, or a technical
 * placeholder — by their keys in the mapping, in the order it wrote them. A
 * reload lists there too, first, the records an earlier load created that it
 * found again: still a load's to remove, and to purge.
 */
export interface LoadCreatedRecords {
  objectApiName: string;
  referenceIds: string[];
}

/**
 * What a load says of the mapping it persists, besides the mapping: which of
 * its records it created — every other one it linked or reused — and when it
 * began. What removing the load takes, and how it dates the load.
 */
export interface PersistedLoad {
  /** Per object, the keys whose records the load created, in the order it wrote them. */
  created: readonly LoadCreatedRecords[];
  /** When the load began, on this machine's clock. */
  startedAt: Date;
  /**
   * When the target dated the records the load wrote, read back from it as the
   * load ended: what removing them tells a change made since the load by.
   * Absent when the load wrote nothing, or not every date could be read.
   */
  writtenBetween?: ForgeWrittenBetween;
  /**
   * Keep the loads the mapping recorded before this one, to the same org, with
   * the records they created that are still theirs: a load that did not purge
   * them leaves them in the org, and their removal, or the next reload, still
   * has to find them. `settled` names, by record id, what this load took from
   * them — purged, reused as its own, or, of a load that does not say what it
   * created, judged by the purge. Absent, the mapping holds this load alone.
   * `stillToSweep` names, by when each wrote its last record, the loads whose
   * sweep asked with this reload left what it was to take: kept, none of
   * their records left, for the next sweep of them. `deactivated` names, of
   * `settled`, the records the purge deactivated in place: see
   * {@link DeactivatedByReloads}.
   */
  earlier?: {
    settled: readonly string[];
    stillToSweep?: readonly string[];
    deactivated?: readonly string[];
  };
  /**
   * The person accounts' contacts the load linked to the one the platform
   * wrote with each account, by their key, each with the key of its account.
   * Linked, not created, and never deleted on their own: the platform deletes
   * each with its account. Absent when the load linked none.
   */
  personContacts?: Readonly<Record<string, string>>;
  /**
   * The other records the load linked to one the platform wrote with a record
   * of its own, by their key, each with the key of that record — and deleted
   * with it: a contact's direct relation to its account, with the contact ("To
   * remove a direct relationship between a contact and an account, change the
   * contact's primary account or delete the contact": Salesforce Help,
   * "Considerations for Relating a Contact to Multiple Accounts"). Linked,
   * not created, and never deleted on their own. The tasks the platform wrote
   * for an email's contacts are here with the email, and in `created` too:
   * Salesforce says of the one the email names alone that it goes with it.
   * Absent when the load linked none.
   */
  withTheirRecord?: Readonly<Record<string, string>>;
  /**
   * The user the load wrote as, by Salesforce id: what a removal and its
   * sweep hold the records the target's automation made to. Absent when the
   * target did not say.
   */
  runUserId?: string;
}

/**
 * The records the reloads of a sas deactivated in the target instead of
 * deleting them (`undeletableObjects`), and that no load of it names any more.
 */
export interface DeactivatedByReloads {
  /** The first fifteen characters of each one's Id. */
  keys: ReadonlySet<string>;
  /**
   * Whether every reload of the sas into this org since its first load is
   * among them: false while the sas keeps something of loads written before
   * reloads recorded what they deactivate.
   */
  whole: boolean;
}

/**
 * A load the mapping recorded before the one about to run, as the reload
 * reads it: newest first, the last load then the ones it kept.
 */
export interface PreviousLoad {
  /** referenceId → real target ID. */
  mapping: ReadonlyMap<string, string>;
  /**
   * Per object, the keys whose records the load created. Undefined for a
   * mapping written before loads kept it: its created records cannot be told
   * from the ones it linked.
   */
  created?: readonly LoadCreatedRecords[];
  /**
   * When the target dated the records the load created: a record last
   * modified no later than `last` is as the load left it. Undefined when the
   * file does not say.
   */
  writtenBetween?: ForgeWrittenBetween;
  /**
   * When the load wrote its last record, on this machine's clock — or, for a
   * file that does not say, when its mapping was written: what its removal
   * dates a load the target did not date by.
   */
  endedAt?: string;
  /** The updates the load had no answer of: what one of them left is as the load left it. */
  updatesSent?: ForgeUpdateSent[];
  /** The user the load wrote as; undefined when the file does not say. */
  runUserId?: string;
  /**
   * What earlier removals of the load, or reloads that did not delete them,
   * left on its records, by record id: the `LastModifiedDate` the org left on
   * each, which was their doing and not a change.
   */
  removalStamps?: Readonly<Record<string, string>>;
  /** The keys of the contacts the platform wrote with a person account, each with the key of its account. */
  personContacts?: Readonly<Record<string, string>>;
  /** As {@link personContacts}, any other record the platform wrote with one of the load's. */
  withTheirRecord?: Readonly<Record<string, string>>;
}

/**
 * What a load keeps of what it creates as it writes it, a batch at a time, in
 * the sas beside the mapping (`SasReferenceIdMappingStore.journal`): the
 * mapping itself is written once the load ends, is cancelled or fails
 * (`persist`), and a load whose process was killed — a window closed, a host
 * that stopped — left its records in the target with nothing naming them,
 * which no removal and no reload could find. Read back, a journal no process
 * writes any more is a load that stopped part way, removed and purged as one;
 * it goes once the mapping of a load holds it.
 *
 * A line per batch the target answered: the records it created, by their key,
 * with their id in the target — ids and keys, as the mapping holds.
 * Appended as each batch answers and never held: what the load keeps in
 * memory is what it keeps anyway.
 *
 * And a line before each call goes, its object and how many rows it sends: a
 * load killed while a call was under way left, in the target, up to that many
 * records whose ids never came back. Written at the answer alone, the journal
 * of a load killed during its contacts named its account and its cases, and
 * nothing said that 150 contacts went in with them.
 */
export interface LoadJournal {
  /**
   * A call of `rows` rows of `objectApiName` is about to go: put in the
   * journal's queue at once, and the promise of its line handed back, for the
   * writer to wait on before the call goes. It resolves once the line is in
   * the journal's file, and rejects when the sas could not take it: the call
   * then has no line that names it, and is not to go. Said again before a
   * call is tried again, the last one stands. Said again with `jobId` once the
   * org opened the Bulk API job the call is, before that job is closed: read
   * back by it, the job names what it created whatever became of the load.
   * Never throws; a promise nobody waits on raises nothing.
   *
   * @param sent - The rows of a REST call, as it sends them: a keyed print of
   *   each is kept beside the journal, never a value (`callPrints`), to know
   *   their records by if no answer comes.
   */
  sending(
    objectApiName: string,
    rows: number,
    jobId?: string,
    sent?: ReadonlyArray<Record<string, unknown>>,
  ): Promise<void>;
  /**
   * The REST call of `rows` rows of `objectApiName` said last broke once it
   * was out, its answer never back: the target may hold its rows, and the call
   * stays named with the load, whatever the load does next, until something
   * settles it. Told before the call is answered, its rows refused. Never
   * throws, as {@link created}.
   */
  broken(objectApiName: string, rows: number): void;
  /**
   * The records a batch of the load created, each by its key with its id in
   * the target: appended at once. A call that answered and created nothing
   * still writes its line, with none: the call said before it is answered.
   * Never throws: a write that fails is said by {@link flush}.
   */
  created(objectApiName: string, records: ReadonlyArray<readonly [key: string, id: string]>): void;
  /**
   * The user the load writes as, told before its first batch: a load killed
   * part way is read back with it, as one that ended keeps it with its mapping.
   */
  writtenAs(userId: string): void;
  /**
   * Records of the load someone else had changed as it is about to write to
   * them again: the target then says the load changed them last, and its
   * removal, which keeps what someone changed, knows it from here alone.
   * Never throws, as {@link created}.
   */
  changedBefore?(found: ForgeLastModified): void;
  /**
   * An update of `records` is about to go: kept until its answer, with a
   * digest of the values it sends and none of them, so that what it left, on
   * a load killed during it, is told from what someone changed since. Nothing
   * before the load's first insert: what a reload's purge writes to is of the
   * loads before it. A line the sas refuses holds back no update.
   */
  updating?(
    objectApiName: string,
    records: ReadonlyArray<Readonly<Record<string, unknown>>>,
  ): UpdateCallKept | undefined;
  /** The calls of the load no answer has come for so far, a Bulk API job among them: each may have written. */
  unanswered(): JournalCall[];
  /** Waits for what was appended to be written; says why some could not be, once. */
  flush(): Promise<string | undefined>;
  /**
   * The load is over: its journal goes once its mapping was written, or when
   * it created nothing. One that names records, or a call no answer came for,
   * that no mapping holds stays, with a line that says the load is over: it
   * is read as a load that stopped, by any process, this one still running.
   */
  close(): Promise<void>;
}

/**
 * Load-phase contract, implemented by {@link SasReferenceIdMappingStore}.
 * Persists the only reliable address of a loaded record: the mapping
 * `referenceId → real target Id` captured at insert (target-org
 * automations may rewrite business identifiers).
 */
export interface ReferenceIdMappingStore {
  persist(mapping: ReadonlyMap<string, string>, load?: PersistedLoad): Promise<void>;
  /**
   * The calls the loads it keeps stopped during that nothing settled, and the
   * loads of it another process writes now: read by a load before its first
   * write, which none of them lets write (`refuseOnEarlierLoadOpen`).
   */
  openCalls(): Promise<OpenCalls>;
}

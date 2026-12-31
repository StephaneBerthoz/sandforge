/**
 * Record cleaning stage of the Forge execution pipeline.
 *
 * Turns raw source-org records into insert-ready payloads: remaps lookup
 * IDs through the {@link IdRemapper}, nullifies orphaned FKs (tracked for
 * the pass-2 cycle UPDATE), applies per-object owner remaps, field
 * exclusions and source→target renames, strips non-createable fields,
 * replaces or drops the picklist values the target org would refuse — for
 * the row's record type, when it is known there (`RecordTypePicklists.ts`) —
 * and removes Person Account `__pc` fields from business accounts.
 *
 * `null` values produced by orphan nullification are omitted from the
 * payload entirely — Salesforce treats explicit `null` on required fields
 * as "set to null" (rejected) rather than "use default", so omitting lets
 * the platform auto-fill OwnerId etc.
 */

import type { FieldInfo, ForgeExecutorDeps } from '../ForgeExecutor.js';
import type { IdRemapper } from '../IdRemapper.js';
import { exclusiveFieldsToDrop } from '@sandforge/shared';
import { atOnce, forEachRecord, type RecordByRecord } from '../../../core/common/recordByRecord.js';
import { targetDescribesNoField } from '../../../core/metadata/describesNoField.js';
import { lookupsAtObjectsLeftOut } from '../excludedObjects.js';
import {
  accountKindOf,
  leftOutForAccountKind,
  lookupsThePlatformFills,
  type AccountKind,
} from '../../../core/common/platformRecords.js';
import {
  checkRowPicklists,
  picklistFieldsOf,
  recordTypeValuesOf,
  type PicklistChange,
  type PicklistField,
  type RecordTypeValues,
} from './RecordTypePicklists.js';
import type { DefaultGiven } from './RunDecisions.js';
import type { ContactPointNeutralizer } from './ContactPointNeutralizer.js';
import { contactPointsDrawn } from '../uniquePersonalFields.js';
import { ownValueReplaced } from './mappedNames.js';
import {
  CURRENCY_FIELD,
  datedRateOf,
  followParentCurrency,
  parentCurrencyChange,
  replaceRowCurrency,
  type CurrencyChange,
  type RunCurrencies,
} from '../../../core/common/recordCurrencies.js';

/** Sample of a field that was nullified during clean (used by 2-pass cycle UPDATE). */
export interface NullifiedFk {
  /**
   * Field API name on the cloned record (e.g. `AccountId`), as the target has
   * it: the name a field map writes it under, where the user renamed it.
   */
  field: string;
  /** Source-org ID that the FK pointed to before nullification. */
  sourceRefId: string;
  /** Target objects this FK can reference (for polymorphic awareness). */
  targetObjects: string[];
  /**
   * Set when only an insert sets the field in the target: the second pass
   * cannot fill it in, and says it is left empty instead of sending an update
   * the platform refuses. See `isInsertOnlyField` in shared.
   */
  insertOnly?: true;
}

/** A source record paired with its cleaned, insert-ready payload. */
export interface CleanedRecord {
  /** The original source-org record (pre-remap) — used for source-ID lookup. */
  source: Record<string, unknown>;
  /** The cleaned payload sent to the target org. */
  cleaned: Record<string, unknown>;
  /** FKs that were nullified — used by 2-pass cycle UPDATE. */
  nullifiedFks: NullifiedFk[];
  /**
   * Picklist values the payload does not carry as read, the target being bound
   * to refuse them. Always set by {@link cleanNodeRecords}; absent, there were none.
   */
  picklistChanges?: PicklistChange[];
  /** The defaults the user set that the payload took in fields it left empty. Absent, there were none. */
  defaultsGiven?: readonly DefaultGiven[];
  /**
   * The fields the payload goes without, as the record an upsert finds in the
   * target holds a value there (`heldValues.ts`). Absent, there were none.
   */
  keptInTarget?: readonly string[];
  /**
   * The currency the payload goes in with, when it is not the one the row was
   * read in, and what became of its amounts (`core/common/recordCurrencies.ts`).
   */
  currencyChange?: CurrencyChange;
  /**
   * The lookups at an object no clone creates — a user, a queue — the payload
   * goes without because the target holds no record of the id it names
   * (`CleanNodeRecordsInput.targetLacks`): the platform fills them, the owner
   * with the user the run writes as. Absent, there were none.
   */
  lookupsNotCarried?: string[];
  /**
   * The lookups at an object a clone can create the payload goes without
   * because the target holds no record of the id it names, outside the run
   * (`CleanNodeRecordsInput.targetLacks`): written empty, and filled in by no
   * second pass, the run writing no record of it. Absent, there were none.
   */
  lookupsOutsideTheRun?: string[];
  /**
   * Of a sample of the whole org, the lookups the payload goes without
   * because they name a record of a drawn object the plan does not hold
   * (`CleanNodeRecordsInput.outsideTheSample`): written empty, and owed to no
   * second pass, the run writing no such record. Absent, there were none.
   */
  lookupsOutsideTheSample?: string[];
  /**
   * Of a clone of the whole org, the lookups the payload goes without because
   * they name a record the run holds back or leaves aside
   * (`CleanNodeRecordsInput.heldByTheRun`): written empty, and owed to no
   * second pass, the run writing no such record. Absent, there were none.
   */
  lookupsHeldBack?: string[];
  /**
   * The owner the payload goes without because the target holds that user
   * inactive and the user the run writes as may not give a record an inactive
   * owner (`CleanNodeRecordsInput.inactiveOwners`), as the row named it: the
   * platform fills it with the user the run writes as. Absent, the row went
   * with its owner, or without it for another reason.
   */
  ownerInactive?: string;
  /**
   * What became of the row's owner, when the write sends its object's owner:
   * kept — as read, mapped, or found the same in the target, `byUsername`
   * when found under its username — or left to the target, which gives it the
   * user the run writes as, with why when that was not the run's choice
   * (`CleanNodeRecordsInput.owners`). Absent when the row names no owner, or
   * the write sends none: excluded, renamed, or not createable.
   */
  owner?: ForgeOwnerOutcome;
  /**
   * The other lookups at a user, by what the payload does with them. Under
   * `owners: 'same'`, those it carries for the same user of the target — of a
   * run that carries ids as read, under its Id too —, and those it goes
   * without for want of one. Under `me`, those a run that does not carry ids
   * as read goes without, whatever the target holds. Absent from a row that
   * names no such user, or that says it otherwise (`lookupsNotCarried`).
   */
  userLookups?: { kept: number; leftEmpty: number };
  /**
   * The fields whose value the contact point stage drew itself — a fictional
   * number, a short address, a value removed (`contactPointsDrawn`) —, which
   * `cleaned` holds as if read. A refusal as a duplicate on one of them names,
   * by chance, the record a run before gave the same draw: the writer never
   * links the row to it. Absent, the stage drew none.
   */
  contactPointsDrawn?: string[];
}

/** What became of a row's owner: see {@link CleanedRecord.owner}. */
export type ForgeOwnerOutcome =
  | 'kept'
  | 'byUsername'
  | 'toRunningUser'
  | 'notInTarget'
  | 'inactive'
  | 'queueMissing';

/**
 * Whose the records go in as, past the owner mappings
 * (`CleanNodeRecordsInput.owners`).
 */
export interface CleanerOwners {
  /**
   * The run's choice (`ForgeConfig.owners`): under `me`, a run that carries
   * ids as read sends no owner either, and the target gives every record the
   * user the run writes as.
   */
  readonly choice: 'same' | 'me';
  /**
   * Of a run under `same`, the target's owner that stands for the source's,
   * or why none (`OwnersInTarget.owner`): sent in its place. Absent, a run
   * that does not carry ids as read sends no owner, as it always did. A run
   * that does asks it only of an owner the target holds no record of under
   * its Id (`CleanNodeRecordsInput.targetLacks`): any other goes as read.
   */
  readonly sameOwner?: (
    sourceId: string,
  ) =>
    | { id: string; byUsername: boolean }
    | { why: 'notInTarget' | 'inactive' | 'queueMissing' }
    | undefined;
  /**
   * Of the same run, the target's user that stands for a user another lookup
   * names (`OwnersInTarget.user`): sent in its place, asked as `sameOwner`
   * is. Absent, such a lookup goes empty, or as read of a run that carries
   * ids as read, as it always did.
   */
  readonly sameUser?: (sourceId: string) => string | undefined;
}

/** The key prefixes of a user's id and of a queue's. */
const USER_KEY_PREFIX = '005';
const QUEUE_KEY_PREFIX = '00G';

/** Who made a record and who changed it last: the target gives both, no row goes with either empty. */
const STAMPED_BY_THE_PLATFORM: ReadonlySet<string> = new Set(['CreatedById', 'LastModifiedById']);

/** Field sets derived from the *target* org describe (schema-drift defense). */
export interface TargetFieldSets {
  /** Fields createable on the target org. */
  creatable: Set<string>;
  /**
   * Fields an update can set on the target org, as the user the run writes as
   * sees them: what the second pass may fill in. A field the describe does
   * not say of reads as one it can, as `FieldInfo.updateable` does.
   */
  updateable: Set<string>;
  /**
   * Active picklist value whitelists per field, or `null` when the target
   * describe surfaced no restricted picklists (no validation applied).
   */
  picklistValuesByField: Map<string, Set<string>> | null;
  /**
   * The target's picklist fields, by name: which are restricted, multi-select,
   * required, and dependent on which field. Empty when the object has none.
   */
  picklistFields: Map<string, PicklistField>;
  /**
   * The target's describe of the object, every field with what it says of the
   * values each takes: what a simulation checks the rows against, and what a
   * text is cut to when the user chose to cut it.
   */
  fields: readonly FieldInfo[];
}

/**
 * The createable and updateable field sets of a target describe, and the
 * picklist value whitelists used for cross-org strip: what the run's rows and
 * a parent copied from outside the graph are both checked against.
 *
 * @param objectApiName - The object described, which says of some picklists
 *   how their values are checked (`picklistFieldsOf`).
 * @throws When the describe names no field: it says no more of what a row may
 *   set than one that failed, and is told as one.
 */
export function targetFieldSetsOf(
  targetFields: readonly FieldInfo[],
  objectApiName: string,
): TargetFieldSets {
  if (targetFields.length === 0) throw new Error(targetDescribesNoField(objectApiName));
  const creatable = new Set(targetFields.filter((f) => f.createable).map((f) => f.name));
  const updateable = new Set(targetFields.filter((f) => f.updateable !== false).map((f) => f.name));
  // Collect picklist value whitelists for cross-org strip. A restricted
  // picklist the target lists no value of takes none: an email's
  // `ValidatedFromAddress`, in an org with no address of its own to send from,
  // refused every email sent with one.
  const pmap = new Map<string, Set<string>>();
  for (const f of targetFields) {
    if (f.picklistValues && (f.picklistValues.length > 0 || f.restrictedPicklist === true)) {
      pmap.set(f.name, new Set(f.picklistValues));
    }
  }
  return {
    creatable,
    updateable,
    picklistValuesByField: pmap.size > 0 ? pmap : null,
    picklistFields: picklistFieldsOf(targetFields, objectApiName),
    fields: targetFields,
  };
}

/**
 * Describe the target org and derive the createable-field set plus the
 * picklist value whitelists used for cross-org strip. Throws when the
 * describe fails — the caller surfaces the error and falls back to the
 * source schema.
 */
export async function describeTargetFieldSets(
  describeFields: ForgeExecutorDeps['describeFields'],
  targetOrgId: string,
  objectApiName: string,
): Promise<TargetFieldSets> {
  return targetFieldSetsOf(await describeFields(targetOrgId, objectApiName), objectApiName);
}

/** What {@link describeTargetFieldSets} came to: the sets, or what it threw. */
export type SettledTargetFieldSets =
  | { ok: true; sets: TargetFieldSets }
  | { ok: false; error: unknown };

/**
 * {@link describeTargetFieldSets} settled into a value, for a describe started
 * before what waits for it: one that fails meanwhile is no unhandled rejection.
 */
export function settledTargetFieldSets(
  ...of: Parameters<typeof describeTargetFieldSets>
): Promise<SettledTargetFieldSets> {
  return describeTargetFieldSets(...of).then(
    (sets) => ({ ok: true as const, sets }),
    (error: unknown) => ({ ok: false as const, error }),
  );
}

/**
 * Whether an update in the target can set a field: what the second pass may
 * fill in. Read from the target's describe where the run has it — the update
 * goes as the user the run writes as — and from the source's otherwise, a
 * flag the describe does not give reading as one it can.
 *
 * Read from the source alone, a lookup the user the run reads as may not
 * edit and the one it writes as may was never filled in; one the target's
 * user may not edit was sent in an update the target refused, which took the
 * row's other lookups of that update down with it.
 *
 * @param targetUpdatable - `TargetFieldSets.updateable`, when the target was described.
 * @param writtenAs - The name a field map writes the field under, when it renames it.
 */
export function updatableInTarget(
  field: Pick<FieldInfo, 'name' | 'updateable'>,
  targetUpdatable: ReadonlySet<string> | undefined,
  writtenAs?: string,
): boolean {
  return targetUpdatable
    ? targetUpdatable.has(writtenAs ?? field.name)
    : field.updateable !== false;
}

/**
 * Intersection of two sets — used to take the safe subset of fields that
 * exist as createable on BOTH the source and target orgs (defends against
 * schema drift between sandboxes).
 */
export function intersect(a: Set<string>, b: Set<string>): Set<string> {
  const result = new Set<string>();
  for (const v of a) {
    if (b.has(v)) result.add(v);
  }
  return result;
}

/** Inputs for {@link cleanNodeRecords}. */
export interface CleanNodeRecordsInput {
  /** SObject these records belong to — used for per-object platform rules. */
  objectApiName: string;
  /** Raw records queried from the source org. */
  records: Record<string, unknown>[];
  /** Source-org field metadata for the node. */
  fieldInfos: FieldInfo[];
  /** Source→target ID mappings accumulated so far. */
  remapper: IdRemapper;
  /** The emails that go in without the task they name, Salesforce writing it again: see `EmailTasks`. */
  tiedEmails?: ReadonlySet<string>;
  /** Orphan-FK handling for this execution. */
  referenceFallback: 'nullify' | 'keep';
  /**
   * Objects that failed in this run. A lookup that can point at one of them
   * and names no record the run wrote is emptied and listed, whatever
   * `referenceFallback` says — see {@link cleanNodeRecords}.
   */
  failedObjects?: ReadonlySet<string>;
  /**
   * Objects this run writes, or links to records the target holds. A lookup
   * that can point at one of them only and names no record the run has
   * written yet is emptied, and filled in by the second pass, whatever
   * `referenceFallback` says — see {@link cleanNodeRecords}.
   */
  writtenObjects?: ReadonlySet<string>;
  /**
   * Whether no clone of the run creates records of an object: by default
   * `isNeverCopied`. A clone of the whole org writes the objects of a
   * managed package that list leaves out by their namespace, and says so
   * here. See {@link cleanNodeRecords}.
   */
  neverCopied?: (objectApiName: string) => boolean;
  /** Per-object owner remap (source `OwnerId` → target `OwnerId`). */
  ownerMappings: Record<string, string>;
  /**
   * Per row, as it was read, lookups the run found the target's record of
   * itself, by field: the user of an opportunity's team member or split, and a
   * split's type (`opportunityTeamOf`). Each goes with the row as given,
   * whatever `referenceFallback` says: a lookup at a user is otherwise left
   * out for the platform to fill, which it does not for these, and the id of a
   * split type no write of the run maps is otherwise emptied.
   */
  resolvedLookups?: ReadonlyMap<Record<string, unknown>, Readonly<Record<string, string>>>;
  /**
   * Ids a lookup at an object no clone creates names — a user, a queue — or
   * at an object outside the run, that the target was asked for and holds no
   * record of. A run that carries such ids as read (`referenceFallback:
   * 'keep'`) sends a row without the lookup naming one, as a run that
   * nullifies sends every such lookup: carried, the target refused the whole
   * row. See {@link cleanNodeRecords}.
   */
  targetLacks?: ReadonlySet<string>;
  /**
   * The owners the rows name that the target holds inactive, when the user
   * the run writes as may not give a record an inactive owner (Update
   * Records with Inactive Owners): a run that carries ids as read
   * (`referenceFallback: 'keep'`) sends a row without an `OwnerId` naming
   * one, the platform filling it with that user. Absent, every owner the
   * target holds goes as read. An owner mapped to a user of the target goes
   * mapped, whatever this says. See {@link cleanNodeRecords}.
   */
  inactiveOwners?: ReadonlySet<string>;
  /**
   * Whose the records go in as past `ownerMappings` (`ForgeConfig.owners`),
   * and what became of each row's owner, said on the row
   * (`CleanedRecord.owner`). Absent, the run goes as it always did, by
   * `referenceFallback`, and no row says what became of its owner.
   */
  owners?: CleanerOwners;
  /** Field exclusions resolved for this node. */
  excludedFields: ReadonlySet<string>;
  /** Source→target field rename map resolved for this node. */
  fieldRename: Record<string, string>;
  /**
   * Whether the run upserts: a name it may match the target's records by goes
   * empty where the field mapped there is (`ownValueReplaced`).
   */
  upserts?: boolean;
  /**
   * The object's lookups in the target, from its describe: a source lookup
   * renamed to one of them is one there too, and is decided as a lookup kept
   * under its name. Renamed to any other field, a text that keeps the
   * source's id for one, it goes as read — as each does when this is absent.
   */
  targetLookups?: ReadonlySet<string>;
  /**
   * Effective createable set — source describe intersected with the target
   * describe when available (schema-drift defense).
   */
  creatableFields: ReadonlySet<string>;
  /**
   * Fields an update can set in the target, from its describe: what the
   * second pass may fill in (`TargetFieldSets.updateable`). Absent — the
   * target's describe failed — the source's describe says it of each field.
   */
  updatableFields?: ReadonlySet<string>;
  /** Target-org picklist whitelists (null = no validation). */
  picklistValuesByField: Map<string, Set<string>> | null;
  /** The target's picklist fields; absent, none is known restricted, multi-select or dependent. */
  picklistFields?: ReadonlyMap<string, PicklistField>;
  /**
   * What the record type each row goes in with allows of the object's
   * picklists, by `RecordTypeId` as the row was read: a row whose record type
   * is not here has its values checked against the values of each field.
   */
  recordTypeValues?: ReadonlyMap<string, RecordTypeValues>;
  /**
   * The rows of person accounts the target takes as business accounts: it has
   * no person accounts, or the record type a row gets there is a business
   * account's (`takenAsBusinessAccounts` in the executor). Taken so, a row
   * keeps its name — the platform computes none for it, and refused it
   * without one — and goes without the fields only a person account holds
   * (`leftOutForAccountKind`). Absent, every person account goes in as one,
   * its computed name left out.
   */
  businessAccounts?: ReadonlySet<Record<string, unknown>>;
  /**
   * What makes the email addresses and phone numbers of the rows unreachable
   * before they are written (`ContactPointNeutralizer`). Absent, they go as
   * the source holds them: the run was told to keep them.
   */
  contactPoints?: ContactPointNeutralizer;
  /** The target's fields, which say those it holds unique; absent, read from the source's. */
  targetFields?: readonly FieldInfo[];
  /**
   * The user's decisions on the row once it is whole and before its picklist
   * values are checked: a value mapped to another or left out, a default
   * given to a field it leaves empty (`RunDecisions.applyToRow`). Changes the
   * row in place.
   *
   * @param recordTypeId - The row's `RecordTypeId` as it was read.
   * @param kind - The kind an account goes in as.
   * @returns The defaults given.
   */
  decide?: (
    row: Record<string, unknown>,
    recordTypeId: string | undefined,
    kind: AccountKind,
  ) => readonly DefaultGiven[];
  /**
   * The value the user gives a field a row leaves empty: what a required
   * picklist takes in place of a value refused, when its list holds it.
   */
  chosenFor?: (field: string) => string | undefined;
  /**
   * Both orgs' currencies, read once a run: a row in a currency the target
   * does not hold active goes in another, its amounts converted
   * (`replaceRowCurrency`). Absent, the currency is checked as any picklist
   * value is: left out, or replaced by the record type's default, its amounts
   * as read.
   */
  currencies?: RunCurrencies;
  /** The target's currency fields, by the name a row is written with, and their decimals. */
  currencyFields?: ReadonlyMap<string, number | undefined>;
  /**
   * For an object whose currency is its parent's — the target will not take
   * one of its own — the currency change each record the run wrote went
   * through, by its source id: a row whose parent went in another currency
   * has its amounts converted as the parent's were (`followParentCurrency`).
   * `currencies` gives the decimals of the currency written.
   */
  parentCurrencies?: {
    changeOf: (sourceId: string) => CurrencyChange | undefined;
    currencies?: RunCurrencies;
  };
  /**
   * For a price, the currency the records its lines belong to go in, when
   * the run chose it over the one the price would go in alone: the row goes
   * in it, its amount converted (`replaceRowCurrency`'s `pricedIn`).
   */
  pricedIn?: (row: Readonly<Record<string, unknown>>) => string | undefined;
  /**
   * Of a sample of the whole org, whether a lookup's value names a record of
   * an object the sample draws that its plan does not hold: an optional
   * lookup at a record left outside it (`--fit-parents required`), or at one
   * the plan left out. The row goes without it, whatever `referenceFallback`
   * says, and no second pass owes it: carried, the target named nothing by
   * it, or a record of its own of that id; owed, the second pass said the
   * lookup could not be resolved, and the run failed for a record it never
   * set out to write. Absent, every lookup goes as the run's rules say.
   */
  outsideTheSample?: (field: FieldInfo, value: string) => boolean;
  /**
   * Of a clone of the whole org, whether a lookup's value names a record the
   * run holds back — a record type closed to its user, or one the target
   * lacks; a record it cannot be written without, held back itself — or
   * leaves aside: one it never writes. The row goes without it, whatever
   * `referenceFallback` says, and no second pass owes it. Carried as read
   * (`'keep'`), run for real, 162 tasks naming an opportunity of a closed
   * record type went with the source's id and were refused, where the dry
   * run had counted them written. Absent, every lookup goes as the run's
   * rules say.
   */
  heldByTheRun?: (value: string) => boolean;
  /**
   * Whether an id is that of a record the run read and has nothing in the
   * target for: refused, held back, or not written yet; or that of a record it
   * may still read, of the objects `named` by the lookup. A lookup that can
   * point at several objects and names one goes empty like a lookup at one
   * object, and the second pass fills it in once the record is written.
   * Carried as read (`'keep'`), a task went under the record that a target
   * sharing its ids with the source holds by the refused account's.
   */
  readNotWritten?: (id: string, named?: readonly string[]) => boolean;
}

/** No currency field known. */
const NO_CURRENCY_FIELDS: ReadonlyMap<string, number | undefined> = new Map();

/**
 * Build cleaned records for insert. Strip non-createable fields, omit
 * nullified orphan FKs, and remove Person Account `__pc` fields when the
 * record itself isn't a Person Account.
 *
 * RecordTypeId is *not* rewritten here — it is owned by RecordTypeMapper
 * (target-org name lookup), applied by the caller right after this stage.
 */
export function cleanNodeRecords(input: CleanNodeRecordsInput): CleanedRecord[] {
  return atOnce(cleaningNodeRecords(input));
}

/** {@link cleanNodeRecords}, one record after the other: see `recordByRecord.ts`. */
export function* cleaningNodeRecords(
  input: CleanNodeRecordsInput,
): RecordByRecord<CleanedRecord[]> {
  const {
    objectApiName,
    records,
    fieldInfos,
    remapper,
    tiedEmails,
    referenceFallback,
    failedObjects,
    writtenObjects,
    neverCopied,
    ownerMappings,
    resolvedLookups,
    targetLacks,
    inactiveOwners,
    owners,
    excludedFields,
    fieldRename,
    upserts = false,
    targetLookups,
    creatableFields,
    updatableFields,
    picklistValuesByField,
    picklistFields,
    recordTypeValues,
    businessAccounts,
    contactPoints,
    targetFields,
    decide,
    chosenFor,
    currencies,
    currencyFields = NO_CURRENCY_FIELDS,
    parentCurrencies,
    pricedIn,
    outsideTheSample,
    heldByTheRun,
    readNotWritten,
  } = input;
  /**
   * Whether a row's own value goes nowhere, another being mapped under its
   * name: written too, the one of the two that came last in the row's columns
   * stayed, and an upsert matched the target's records by a value the map had
   * replaced.
   */
  const replaced = ownValueReplaced(fieldInfos, {
    excluded: excludedFields,
    renamed: fieldRename,
    upserts,
  });
  const lookupFields = fieldInfos.filter((f) => f.isReference).map((f) => f.name);
  /** The lookups by name: a text field that holds an id is never taken for one. */
  const lookupNames = new Set(lookupFields);
  const neutralize = contactPoints?.forObject(objectApiName, fieldInfos, fieldRename, targetFields);
  /** Whether the insert carries a lookup: createable in both orgs, or written under a rename. */
  const carriedAtInsert = (field: FieldInfo): boolean =>
    creatableFields.has(field.name) || fieldRename[field.name] !== undefined;
  /**
   * Lookups that can point at an object that failed in this run: emptied, when
   * they name no record the run wrote, whatever `referenceFallback` says.
   *
   * `'keep'` carries an id the run has no counterpart for as it is, because
   * two sandboxes refreshed from the same production can share it. An object
   * that failed in this run is not such a case: the run set out to write its
   * records and could not, so an id of one names in the target either nothing
   * — and the whole row is refused with it — or a record other than the one
   * the run meant to write. Emptied, the row goes in, and the second pass
   * reports the lookup it could not fill in, as it does in a record-scoped run.
   */
  const lookupsAtFailed = new Set(
    fieldInfos
      .filter((f) => f.isReference && (f.referenceTo ?? []).some((o) => failedObjects?.has(o)))
      .map((f) => f.name),
  );
  /**
   * Lookups at one object, which this run writes: emptied when they name no
   * record the run has written yet, and filled in by the second pass once it
   * has, whatever `referenceFallback` says.
   *
   * `'keep'` carries the id of a record the run does not write, which a
   * sandbox refreshed from the same production can share with the source. A
   * record the run writes is not such a case. A cycle's lookup at a record
   * written after it, sent as it was read, named in such a sandbox the
   * target's own record and not the copy the run wrote — which every other
   * lookup of the copies points at — and in any other target nothing, which
   * cost the whole row. A lookup that can point at several objects is left
   * to `referenceFallback`, its id naming a record of any of them, unless it
   * names one the run read and did not write (`readNotWritten`).
   */
  const lookupsAtWritten = new Set(
    fieldInfos
      .filter((f) => {
        const targets = f.referenceTo ?? [];
        return f.isReference && targets.length === 1 && writtenObjects?.has(targets[0]) === true;
      })
      .map((f) => f.name),
  );
  /**
   * Lookups whose every target is an object no clone creates — one the
   * platform will not take as data, or one every copy leaves out. Computed
   * once per node rather than per record. The second list was missing: run
   * for real, an Opportunity's `LastAmountChangedHistoryId` waited for an
   * `OpportunityHistory` no wave would ever write, and pass 2 reported it
   * unresolved on every clone.
   *
   * Not an object the run writes: a clone of the whole org holds as nodes the
   * objects of a managed package every other copy leaves out by their
   * namespace (`neverCopied`), and a lookup at one of them is one at a record
   * it writes — remapped, or filled in by the second pass. Taken for one no
   * clone creates, a party naming a party of a later page went to the target
   * with the source's id.
   */
  const uncopyableLookups = lookupsAtObjectsLeftOut(
    fieldInfos.filter((f) => f.isReference),
    neverCopied,
  );
  /**
   * Under `same`, the lookups that can name a user or a record the run copies:
   * a case's team member, an event's invitee, whom an email is tied to. One
   * that names a user waited, as one at a record does, for a copy no run
   * makes, and went empty where a lookup at a user alone goes for the same user.
   */
  const lookupsAtUsersToo = owners?.sameUser
    ? fieldInfos.filter(
        (field) =>
          field.isReference &&
          field.referenceTo?.includes('User') === true &&
          !uncopyableLookups.has(field.name) &&
          !excludedFields.has(field.name) &&
          carriedAtInsert(field) &&
          (fieldRename[field.name] === undefined ||
            targetLookups?.has(fieldRename[field.name]) === true),
      )
    : [];
  /** Of those of a row, the ones that name a user, with the target's user each goes for. */
  const sameUsersAmong = (row: Record<string, unknown>): Record<string, string> => {
    const users: Record<string, string> = {};
    for (const { name } of lookupsAtUsersToo) {
      const named = row[name];
      if (typeof named !== 'string' || !named.startsWith(USER_KEY_PREFIX)) continue;
      // Carried as read, but one the target holds nobody under the id of.
      const asRead = referenceFallback === 'keep' && targetLacks?.has(named) !== true;
      const user = asRead ? named : owners?.sameUser?.(named);
      if (user !== undefined && !replaced(name, row)) users[name] = user;
    }
    return users;
  };
  const targetPicklists = picklistFields ?? new Map<string, PicklistField>();

  const cleanedOf = (r: Record<string, unknown>): CleanedRecord => {
    // Identify orphan FKs from the ORIGINAL record (pre-remap) so we
    // don't confuse already-remapped target IDs with unmapped sources.
    const nullifiedFks: NullifiedFk[] = [];
    /** The fields of `nullifiedFks` by the name the row was read with. */
    const nullifiedAsRead: string[] = [];
    /** The lookups at a record outside the sample, by the name the target has. */
    const lookupsOutsideTheSample: string[] = [];
    /** The lookups at a record the run holds back or leaves aside, by the name the target has. */
    const lookupsHeldBack: string[] = [];
    const sameUsers = sameUsersAmong(r);
    const resolved: Readonly<Record<string, string>> = { ...sameUsers, ...resolvedLookups?.get(r) };
    for (const field of fieldInfos) {
      if (!field.isReference) continue;
      // Excluded by the user, a field is never written: neither at insert nor
      // by the second pass, which filled it in once its record came after.
      if (excludedFields.has(field.name) || replaced(field.name, r)) continue;
      // Found in the target already: no second pass owes it.
      if (resolved[field.name] !== undefined) continue;
      // A lookup no write of the run can set is the platform's to fill — a
      // person account's contact, a quote's account read from its
      // opportunity — or one the user the run writes as may not set. It goes
      // neither at insert nor in the second pass: owed there, it was sent in
      // an update the platform refuses, or reported as a lookup left empty
      // when the record the platform filled it with was in place.
      const carried = carriedAtInsert(field);
      const updatable = updatableInTarget(field, updatableFields, fieldRename[field.name]);
      if (!carried && !updatable) continue;
      // A record of a drawn object the plan does not hold: written by no part
      // of the run, the lookup goes empty and nothing is owed it.
      const named = r[field.name];
      if (
        outsideTheSample &&
        field.name !== 'RecordTypeId' &&
        typeof named === 'string' &&
        named !== '' &&
        !remapper.get(named) &&
        outsideTheSample(field, named)
      ) {
        nullifiedAsRead.push(field.name);
        lookupsOutsideTheSample.push(fieldRename[field.name] ?? field.name);
        continue;
      }
      // A record the run holds back or leaves aside, never written: the
      // lookup goes empty, said, and nothing is owed it. A lookup the row may
      // not leave empty held the row back before it came here.
      if (
        heldByTheRun &&
        field.name !== 'RecordTypeId' &&
        typeof named === 'string' &&
        named !== '' &&
        !remapper.get(named) &&
        heldByTheRun(named)
      ) {
        nullifiedAsRead.push(field.name);
        lookupsHeldBack.push(fieldRename[field.name] ?? field.name);
        continue;
      }
      if (
        referenceFallback !== 'nullify' &&
        !lookupsAtFailed.has(field.name) &&
        !lookupsAtWritten.has(field.name) &&
        !(
          (field.referenceTo ?? []).length > 1 &&
          !uncopyableLookups.has(field.name) &&
          typeof named === 'string' &&
          readNotWritten?.(named, field.referenceTo) === true
        )
      ) {
        continue;
      }
      if (field.name === 'RecordTypeId') continue;
      // A lookup at something no clone creates is not an orphan waiting
      // for its parent: no wave will ever produce that parent, so pass 2
      // can only report it as unresolved for ever. Run for real, a single
      // Opportunity produced three such reports — OwnerId, CreatedById and
      // LastModifiedById, all pointing at a User — for a record that was
      // written correctly. Left out of the list, the field is dropped
      // below and the platform fills it in.
      if (uncopyableLookups.has(field.name)) continue;
      const value = r[field.name];
      if (typeof value !== 'string' || !value) continue;
      // Named by a record the run has written, the lookup goes with the row —
      // unless the insert cannot carry it, the user the run reads as not
      // allowed to set it: the update the target allows is then owed it.
      if (carried && remapper.get(value)) continue;
      nullifiedAsRead.push(field.name);
      nullifiedFks.push({
        // Owed under the name the target has: a field map writes the lookup
        // under its own, and the second pass sent the source's name, which
        // the target may not have, or may give to another field.
        field: fieldRename[field.name] ?? field.name,
        sourceRefId: value,
        targetObjects: field.referenceTo ?? [],
        // Written with the row or never: the second pass, which cannot fill
        // it in, says it is left empty rather than send what is refused.
        ...(updatable ? {} : { insertOnly: true as const }),
      });
    }
    // RecordTypeId is owned by RecordTypeMapper (target-org name lookup).
    // Filter from generic remap so source-org RT IDs are not rewritten
    // to *some other* unrelated target ID accidentally cached in the
    // remapper from prior inserts.
    const remapLookupFields = lookupFields.filter((n) => n !== 'RecordTypeId');
    const remapped = remapper.remapRecord(r, remapLookupFields);
    for (const field of nullifiedAsRead) {
      remapped[field] = null;
    }
    for (const [field, id] of Object.entries(resolved)) {
      remapped[field] = id;
    }
    // Apply per-object owner remap (BA need: clone records authored by
    // ex-employees onto a sandbox where their User no longer exists).
    // Only applies to OwnerId — the generic remapper doesn't see User
    // FKs because Users aren't in the cloned graph.
    const sourceOwner = remapped['OwnerId'];
    // Whether an explicit owner mapping resolved this record's owner. The
    // lookup below has to ask this rather than re-read the source value: the
    // mapping is keyed on what the remapper produced, not on what was read.
    let ownerResolved = false;
    /** Found the same in the target under its username, a sandbox's name taken off. */
    let ownerByUsername = false;
    /** Why the target holds no owner that stands for the source's, under `same`. */
    let ownerWhy: ForgeOwnerOutcome | undefined;
    if (typeof sourceOwner === 'string' && ownerMappings[sourceOwner]) {
      remapped['OwnerId'] = ownerMappings[sourceOwner];
      ownerResolved = true;
    } else if (
      typeof sourceOwner === 'string' &&
      sourceOwner !== '' &&
      owners?.sameOwner &&
      (referenceFallback !== 'keep' || targetLacks?.has(sourceOwner) === true)
    ) {
      // Under `same`, the target's user or queue that stands for the
      // source's goes in its place, as a mapping would; none, the row goes
      // without, as such a run always sent it. A run that carries ids as read
      // asks only of an owner the target holds no record of under its Id: a
      // queue of another Id, a user made apart in each sandbox went to the
      // user the run writes as, where the target holds the same.
      const same = owners.sameOwner(sourceOwner);
      if (same !== undefined && 'id' in same) {
        remapped['OwnerId'] = same.id;
        ownerResolved = true;
        ownerByUsername = same.byUsername;
      } else {
        ownerWhy = same?.why ?? (referenceFallback === 'keep' ? undefined : 'notInTarget');
      }
    }
    /** Of the other lookups at a user under `same`, those carried and those left empty. */
    const userLookups = { kept: 0, leftEmpty: 0 };
    // Read as every stage reads it (`isPersonAccountRow`): jsforce sometimes
    // returns the flag as a boolean, sometimes as the SOAP-normalized string
    // 'true', and a strict `=== true` stripped the `__pc` fields of real person
    // accounts. A person account the target takes as a business account goes
    // in as one.
    const kind = accountKindOf(remapped, businessAccounts?.has(r) === true);
    const cleaned: Record<string, unknown> = {};
    // Written under a rename: the field map answers for what the target takes.
    const renamed = new Set<string>();
    /** The lookups the row goes without, the target holding no record of their id. */
    const lookupsNotCarried: string[] = [];
    /** Of those, the lookups at an object a clone can create, outside the run. */
    const lookupsOutsideTheRun: string[] = [];
    /** The owner the row goes without, the target holding that user inactive. */
    let ownerInactive: string | undefined;
    for (const key of Object.keys(remapped)) {
      if (excludedFields.has(key) || replaced(key, r)) continue;
      // Field-mapping path: if the source field is renamed on target,
      // bypass the createable check on the source name and write under
      // the mapped name (which also has to be a real createable target
      // field — the executor doesn't validate the target side; that's
      // the user's responsibility per the field-map contract). No value is
      // no value under either name: a lookup emptied for the second pass
      // went as an explicit `null`. A lookup the target has as one too is
      // decided below, as one kept under its name: written as read, one at a
      // user carried the id of a user of the source, and the target refused
      // every row of the object for it.
      const renamedTo = fieldRename[key];
      if (renamedTo) {
        // Empty, it leaves the name its own value, which is checked as any other.
        if (remapped[key] !== null) renamed.add(renamedTo);
        if (
          key === 'RecordTypeId' ||
          !lookupNames.has(key) ||
          targetLookups?.has(renamedTo) !== true
        ) {
          if (remapped[key] !== null) cleaned[renamedTo] = remapped[key];
          continue;
        }
      } else if (!creatableFields.has(key)) continue;
      /** The name the target has the field under. */
      const name = renamedTo || key;
      // A target id the run found itself, which no rule below second-guesses.
      if (resolved[key] !== undefined) {
        cleaned[name] = resolved[key];
        if (sameUsers[key] !== undefined) userLookups.kept++;
        continue;
      }
      /*
       * A lookup that can only ever point at something a clone never creates
       * — `OwnerId` at a `User`, and the other provisioning and metadata
       * objects — is dropped rather than carried. It cannot be remapped by
       * construction, and carrying it sends the target org an id from the
       * source: on a real run, `OwnerId` is what made the second pass report
       * "cycle FK could not be resolved" and lose the record. Dropped, the
       * platform fills it in — `OwnerId` becomes the running user, which is
       * what seeding a sandbox wants. An explicit owner mapping is applied
       * above and survives, because by then the value is a target id.
       *
       * `referenceFallback: 'keep'` is left alone: it is a caller saying to
       * carry ids across as they are, which is meaningful when the two orgs
       * are the same one. This rule answers a different question — a lookup
       * whose target can never be in the graph, rather than one whose target
       * was in it and was not cloned — and conflating the two is what broke
       * three of that option's tests when it did not make the distinction.
       * Except for an id the target was found to hold no record of
       * (`targetLacks`): two sandboxes of one production share their users'
       * ids, any other two orgs do not, and carried between two scratch orgs,
       * the owner had the target refuse every row of a run of whole tables
       * with INVALID_CROSS_REFERENCE_KEY. Such a row goes without the lookup,
       * the platform filling it.
       */
      if (
        // `RecordTypeId` names an object no clone creates, and has its own
        // resolution all the same: RecordTypeMapper looks the type up by name
        // in the target org. The nullify loop above exempts it for the same
        // reason, and this rule forgot to until three of its tests said so.
        key !== 'RecordTypeId' &&
        uncopyableLookups.has(key) &&
        !(key === 'OwnerId' && ownerResolved)
      ) {
        // Under `same`, a lookup at a user the target holds the same of goes
        // for that user: an approver, a reviewer. None, it goes empty, as
        // such a run always sent it. A run that carries ids as read asks only
        // of a user the target holds no record of under its Id, as of an
        // owner above.
        const named = remapped[key];
        const sameUser = name !== 'OwnerId' ? owners?.sameUser : undefined;
        const userNamed =
          sameUser && typeof named === 'string' && named.startsWith(USER_KEY_PREFIX)
            ? named
            : undefined;
        if (
          sameUser &&
          userNamed !== undefined &&
          (referenceFallback !== 'keep' || targetLacks?.has(userNamed) === true)
        ) {
          const user = sameUser(userNamed);
          if (user !== undefined) {
            cleaned[name] = user;
            userLookups.kept++;
            continue;
          }
          if (!STAMPED_BY_THE_PLATFORM.has(name)) userLookups.leftEmpty++;
        }
        if (referenceFallback !== 'keep') {
          // Under `me`, a clone of records sends no user of the source at all:
          // an approver, a reviewer went empty and nothing said it.
          if (
            owners?.choice === 'me' &&
            name !== 'OwnerId' &&
            !STAMPED_BY_THE_PLATFORM.has(name) &&
            typeof named === 'string' &&
            named.startsWith(USER_KEY_PREFIX) &&
            !leftOutForAccountKind(objectApiName, key, kind)
          ) {
            userLookups.leftEmpty++;
          }
          continue;
        }
        // Under `me`, the owner goes to the user the run writes as, whatever
        // the target holds of the one read.
        if (name === 'OwnerId' && owners?.choice === 'me') continue;
        const value = remapped[key];
        if (typeof value === 'string' && targetLacks?.has(value)) {
          lookupsNotCarried.push(name);
          continue;
        }
        // An owner the target holds inactive, which the user the run writes
        // as may not give a record: carried, the target refused the row
        // (INACTIVE_OWNER_OR_USER), and every record under it failed after
        // it for want of its parent. The row goes without the key, as one
        // whose owner the target lacks — never with a null or an empty owner,
        // which the target refuses for a field it requires. The platform
        // fills it with the user the run writes as, and the run names the
        // owners among its notes. A lookup at a user other than the owner — an
        // approver — goes as read: only the owner is refused so. An owner
        // mapped is not here (`ownerResolved` above).
        if (name === 'OwnerId' && typeof value === 'string' && inactiveOwners?.has(value)) {
          ownerInactive = value;
          continue;
        }
        // Under `same`, a lookup at a user the target holds under its Id goes
        // as read, for that user: counted with those found the same, so that
        // the run's count is of every such lookup, as one that does not carry
        // ids as read counts them.
        if (userNamed !== undefined && !leftOutForAccountKind(objectApiName, key, kind)) {
          userLookups.kept++;
        }
      } else if (referenceFallback === 'keep' && key !== 'RecordTypeId' && lookupNames.has(key)) {
        // A lookup at an object a clone can create, outside the run, goes
        // as read for an id the target holds — two sandboxes of one
        // production share them — and empty for one it was found to hold no
        // record of: carried, the source's account had the target refuse
        // every contact of a table copied alone. No second pass fills it in,
        // the run writing no record of its object.
        const value = remapped[key];
        if (typeof value === 'string' && targetLacks?.has(value)) {
          lookupsOutsideTheRun.push(key);
          continue;
        }
      }
      // A field only a person account holds goes with none else, and a
      // person account's computed `Name` with no write: see
      // `leftOutForAccountKind`.
      if (!renamedTo && leftOutForAccountKind(objectApiName, key, kind)) continue;
      const value = remapped[key];
      if (value === null) continue;
      cleaned[name] = value;
    }
    // Picklist values the target would refuse at insert, with
    // INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: checked once the row is whole,
    // a dependent value against its controlling value as written.
    // `RecordTypeId` is still the source's here, which is what
    // `recordTypeValues` is keyed by.
    const recordTypeId = cleaned['RecordTypeId'];
    // What the user decided of the row's values comes first: a value mapped
    // to one the target still refuses is checked as any other.
    const defaultsGiven =
      decide?.(cleaned, typeof recordTypeId === 'string' ? recordTypeId : undefined, kind) ?? [];
    // Two fields the describe calls createable that the platform accepts
    // one of. Nothing in the metadata says so, so this is the only place
    // that can know it. Left out before the amounts are converted: the
    // currency line of an opportunity's products listed TotalPrice among the
    // fields converted, a field the write never sent.
    for (const field of exclusiveFieldsToDrop(objectApiName, cleaned)) {
      delete cleaned[field];
    }
    // A currency the target does not hold active goes as another, which the
    // picklist check then finds the target holds, and the row's amounts are
    // converted into it: left to the check, the row went in another currency
    // with its amounts as read. An opportunity's, at the rates of its close
    // date where an org holds dated rates. A row whose currency is its
    // parent's goes in the parent's new one, its amounts converted with them.
    let currencyChange: CurrencyChange | undefined;
    if (currencies && !renamed.has(CURRENCY_FIELD)) {
      currencyChange = replaceRowCurrency(
        cleaned,
        {
          read: r[CURRENCY_FIELD],
          currencyFields,
          recordTypeDefault: recordTypeValuesOf(recordTypeValues, recordTypeId)?.picklists.get(
            CURRENCY_FIELD,
          )?.defaultValue,
          ratesOn: datedRateOf(objectApiName, r),
          pricedIn: pricedIn?.(r),
        },
        currencies,
      );
    } else if (parentCurrencies) {
      currencyChange = followParentCurrency(
        cleaned,
        {
          read: r[CURRENCY_FIELD],
          parent: parentCurrencyChange(objectApiName, r, lookupFields, parentCurrencies.changeOf),
          currencyFields,
        },
        parentCurrencies.currencies,
      );
    }
    const picklistChanges = checkRowPicklists(
      cleaned,
      picklistValuesByField,
      targetPicklists,
      recordTypeValuesOf(recordTypeValues, recordTypeId),
      renamed,
      chosenFor,
    );
    // A lookup the platform fills in itself goes neither now nor in the
    // second pass: an email's task, which it refuses from a copy and creates
    // with the email. See `lookupsThePlatformFills`.
    const filled = lookupsThePlatformFills(
      objectApiName,
      cleaned,
      tiedEmails?.has(String(r['Id'])),
    );
    for (const field of filled) delete cleaned[field];
    const beforeTheDraw = neutralize ? { ...cleaned } : undefined;
    neutralize?.(cleaned);
    const drawn = beforeTheDraw ? [...contactPointsDrawn(beforeTheDraw, cleaned)] : [];
    // What became of the owner, of a row whose write sends one.
    let owner: ForgeOwnerOutcome | undefined;
    if (
      owners !== undefined &&
      typeof sourceOwner === 'string' &&
      sourceOwner !== '' &&
      !excludedFields.has('OwnerId') &&
      fieldRename['OwnerId'] === undefined &&
      creatableFields.has('OwnerId') &&
      resolved['OwnerId'] === undefined
    ) {
      if (cleaned['OwnerId'] !== undefined) owner = ownerByUsername ? 'byUsername' : 'kept';
      else if (ownerWhy !== undefined) owner = ownerWhy;
      else if (lookupsNotCarried.includes('OwnerId')) {
        owner = sourceOwner.startsWith(QUEUE_KEY_PREFIX) ? 'queueMissing' : 'notInTarget';
      } else if (ownerInactive !== undefined) owner = 'inactive';
      else owner = 'toRunningUser';
    }
    return {
      source: r,
      cleaned,
      nullifiedFks: nullifiedFks.filter((nf) => !filled.includes(nf.field)),
      picklistChanges,
      ...(defaultsGiven.length > 0 ? { defaultsGiven } : {}),
      ...(currencyChange ? { currencyChange } : {}),
      ...(lookupsNotCarried.length > 0 ? { lookupsNotCarried } : {}),
      ...(lookupsOutsideTheRun.length > 0 ? { lookupsOutsideTheRun } : {}),
      ...(lookupsOutsideTheSample.length > 0 ? { lookupsOutsideTheSample } : {}),
      ...(lookupsHeldBack.length > 0 ? { lookupsHeldBack } : {}),
      ...(ownerInactive !== undefined ? { ownerInactive } : {}),
      ...(owner !== undefined ? { owner } : {}),
      ...(userLookups.kept + userLookups.leftEmpty > 0 ? { userLookups } : {}),
      ...(drawn.length > 0 ? { contactPointsDrawn: drawn } : {}),
    };
  };
  const cleanedRecords: CleanedRecord[] = [];
  yield* forEachRecord(records, (record) => cleanedRecords.push(cleanedOf(record)));
  return cleanedRecords;
}

/**
 * What a Sync write sends of each row, and the rows it holds back before the
 * write: one preparation, read by the write (`DataSync`) and by the simulation
 * that says what the write would do (`SyncOrchestrator.simulate`), so the two
 * cannot tell different stories.
 *
 * Run into a large client sandbox with person accounts and record types per
 * profile, a Sync of accounts and contacts was simulated as 654 accounts and
 * 1 274 contacts inserted, none refused, and wrote no account and 12 contacts:
 *
 * - every business account went with the fields only a person account holds,
 *   empty, and was refused for them (`leftOutForAccountKind`, Forge's rule);
 * - every row went with the source's `RecordTypeId`, an id the target does not
 *   hold: it is now the target's type of the same object and API name, as
 *   Forge maps it, and a row whose type has no counterpart there, or one the
 *   running user may not use, is held back with the reason, as Forge holds it;
 * - the contacts went with their `AccountId` pointing at accounts the target
 *   had just refused, and twelve were written without it to get them in. A
 *   lookup at a record the run wrote now names its copy in the target; a row
 *   whose lookup names a record the run set out to create and could not is
 *   held back ("parent refused", as Forge's rehearsal says it), never written
 *   without its parent.
 */

import type {
  AddOnField,
  CurrencyReplaced,
  FieldMapping,
  RecordTypeGiven,
  SyncObjectConfig,
  WithoutRecordTypeWhy,
} from '@sandforge/shared';
import { exclusiveFieldsToDrop, syncMatchKeyOf } from '@sandforge/shared';
import type { MatchKeyCreates } from './matchKeyParents.js';
import type { MatchKeyResolution } from './syncMatchKeys.js';
import type { OwnRecords } from '../../core/common/ownRecords.js';
import type { OperationOutcome } from './DataSync.js';
import type { LeavesToTarget } from './lateEdits.js';
import type { AsksLookupsNotHeld } from './lookupsNotHeld.js';
import type { CreateOnlyReads } from './createOnlyKept.js';
import {
  CONTACT,
  accountKindOf,
  isPersonAccountRow,
  leftOutForAccountKind,
} from '../../core/common/platformRecords.js';
import {
  recordTypeBlockedMessage,
  withRecordTypeNames,
  type RecordTypeAvailability,
} from '../../core/metadata/recordTypeAvailability.js';
import {
  givenRecordTypeId,
  predictedRecordTypeOf,
  recordTypeGivenOf,
} from '../../core/metadata/recordTypeGiven.js';
import { recordTypeNameOf } from '../../core/metadata/recordTypeNames.js';
import { PricesOfTheRun } from '../../core/common/orderLineListPrices.js';
import { namesMasterRecordType } from './RecordTypeMapper.js';
import { mapFields } from './FieldMapping.js';
import type { SyncRecordTypes } from './syncRecordTypes.js';
import {
  createOnlyFieldsOf,
  type MatchKeyField,
  type TargetWriteFields,
} from './targetWriteFields.js';
import { isPricedByCurrency, linesPricedApart } from './syncLineCurrencies.js';
import type { ContactPointNeutralizer } from '../forge/stages/ContactPointNeutralizer.js';
import {
  CURRENCY_FIELD,
  CurrencyReplacementTally,
  currencyFieldsOf,
  datedRateOf,
  followParentCurrency,
  parentCurrencyChange,
  replaceRowCurrency,
  type CurrencyChange,
  type RunCurrencies,
} from '../../core/common/recordCurrencies.js';

/** A Salesforce id, as a lookup holds one. */
const RECORD_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** An id by its first fifteen characters: the case-sensitive id both forms share. */
function idKey(id: string): string {
  return id.slice(0, 15);
}

/** A contact a run wrote: the account it went in with, and whether the run created it. */
export interface WrittenContact {
  account?: string;
  created: boolean;
}

/** An account a run wrote in a target with person accounts (`personContacts`). */
export interface WrittenAccount {
  /** Whether the run created it, rather than wrote over one the target held. */
  created: boolean;
  /** Whether it went in as a person account. */
  person: boolean;
  /** The fields its write carried, by the target's names. */
  fields: ReadonlySet<string>;
}

/** Why a run holds back the contact of a person account (`personContacts`). */
export interface HeldPersonContact {
  /** What its line is counted under. */
  group: string;
  /** Why, as the row's own outcome says it. */
  reason: string;
  /** The line of those held back so. */
  say: (count: number) => string;
  /**
   * What is said of a record held back for naming it, when the run did not
   * read the contact itself (`namedPersonContacts`). Absent where such a
   * record goes without it.
   */
  named?: {
    reason: (field: string) => string;
    say: (count: number, objectApiName: string, field: string) => string;
  };
}

/**
 * What a run has written and refused so far, by the source id of each row:
 * what the rows of the objects written after read their lookups against.
 *
 * A record is refused when the run set out to create it — an insert, or an
 * upsert — and the target did not take it, or the run held it back. A record
 * an update or a delete did not reach is the target's already: its children's
 * lookups name it as they did.
 *
 * Begun with what earlier runs of a saved configuration wrote (`SyncIdMap`),
 * a lookup at a record one of them wrote names that copy, unless this run
 * writes the record again; and a record this run refuses is not taken for
 * refused when an earlier run's copy of it is in the target.
 */
export class SyncRunLinks {
  private readonly written = new Map<string, string>();
  private readonly refused = new Map<string, string>();
  /** Copies in the target the run deleted, by the first fifteen characters of their id. */
  private readonly deleted = new Set<string>();
  /** Owners of the source the target refused in this run, by the first fifteen characters of their id. */
  private readonly ownersRefused = new Set<string>();
  /**
   * The contact each opportunity the run created went in with, by the
   * opportunity's id in the target, both the target's, by their first fifteen
   * characters: the platform wrote a role of that contact with it.
   */
  private readonly contactsSentWith = new Map<string, string>();
  /**
   * The currency each opportunity and each price of the run goes in, by the
   * first fifteen characters of its source id: what a line's are held against
   * (`linesPricedApart`). An earlier run's are not known, and stand for nothing.
   */
  private readonly currencies = new Map<string, string>();
  /** The prices the run wrote, by their id in the target: what an order's lines take their list price by. */
  readonly prices = new PricesOfTheRun();

  /** The currency a source record goes in with in this run, when it carries one. */
  noteCurrency(sourceId: string, code: unknown): void {
    if (typeof code === 'string' && code !== '') this.currencies.set(idKey(sourceId), code);
  }

  /** The currency a source record went in with in this run, if the run wrote it with one. */
  currencyOf(sourceId: unknown): string | undefined {
    return typeof sourceId === 'string' ? this.currencies.get(idKey(sourceId)) : undefined;
  }

  /**
   * An opportunity the run created, and the contact it went in with: the
   * platform writes a role of that contact as it takes it, which the run
   * links the source's role to (`SyncOrchestrator`'s roles of their
   * opportunity).
   */
  noteSentWithContact(opportunityId: string, contactId: string): void {
    this.contactsSentWith.set(idKey(opportunityId), contactId);
  }

  /** The contact an opportunity the run created went in with, until a role is linked to the platform's. */
  contactSentWith(opportunityId: string): string | undefined {
    return this.contactsSentWith.get(idKey(opportunityId));
  }

  /** One role an opportunity: the platform's, once linked, is no other's. */
  roleLinkedFor(opportunityId: string): void {
    this.contactsSentWith.delete(idKey(opportunityId));
  }

  /** Whether an opportunity the run created went in with a contact, its role still to link. */
  get sentWithAContact(): boolean {
    return this.contactsSentWith.size > 0;
  }

  /**
   * The contacts the run wrote, by their id in the target, each with the
   * account it went in with and whether the run created it: the platform
   * makes the direct relation of the two as it takes it (`directRelations`).
   */
  private readonly contactsWritten = new Map<string, WrittenContact>();

  /** A contact the run wrote, and the account it went in with, the target's id of each. */
  noteContactWritten(contactId: string, contact: WrittenContact): void {
    this.contactsWritten.set(idKey(contactId), contact);
  }

  /** What the run wrote of a contact, by its id in the target, if it wrote it. */
  contactWritten(contactId: string): WrittenContact | undefined {
    return this.contactsWritten.get(idKey(contactId));
  }

  /** The accounts the run wrote in a target with person accounts, by their id there. */
  private readonly accountsWritten = new Map<string, WrittenAccount>();
  /** The contacts of person accounts the run holds back, by their source id. */
  private readonly personContactsHeld = new Map<string, HeldPersonContact>();

  /** An account the run wrote, and what its write carried: its contact is told by it. */
  noteAccountWritten(accountId: string, account: WrittenAccount): void {
    this.accountsWritten.set(idKey(accountId), account);
  }

  /** What the run wrote of an account, by its id in the target, if it wrote it. */
  accountWritten(accountId: string): WrittenAccount | undefined {
    return this.accountsWritten.get(idKey(accountId));
  }

  /** Hold back the contact of a person account, by its source id, and why. */
  holdPersonContact(sourceId: string, why: HeldPersonContact): void {
    this.personContactsHeld.set(idKey(sourceId), why);
  }

  /** Why the run holds back this contact of the source, if it does. */
  personContactHeld(sourceId: unknown): HeldPersonContact | undefined {
    return typeof sourceId === 'string' ? this.personContactsHeld.get(idKey(sourceId)) : undefined;
  }

  /**
   * An owner of the source the target refused in this run, on `OwnerId`, for
   * an id it does not have: the objects written after send their rows
   * without it from the start (`DataSync.write`).
   */
  noteOwnerRefused(ownerId: string): void {
    this.ownersRefused.add(idKey(ownerId));
  }

  /** Whether the target refused this owner of the source earlier in the run. */
  isOwnerRefused(ownerId: string): boolean {
    return this.ownersRefused.has(idKey(ownerId));
  }

  /**
   * @param earlier - What earlier runs of the configuration wrote, by the
   *   first fifteen characters of each source id; none for a run on its own.
   */
  constructor(private readonly earlier: ReadonlyMap<string, string> = new Map()) {}

  /**
   * Records of the target the run deleted, as the source had deleted theirs:
   * a lookup no longer names one of them, which the target would refuse.
   */
  noteDeleted(targetIds: readonly string[]): void {
    for (const id of targetIds) this.deleted.add(idKey(id));
  }

  /** The copy of a source record, unless the run deleted it. */
  private standing(copy: string | undefined): string | undefined {
    return copy !== undefined && this.deleted.has(idKey(copy)) ? undefined : copy;
  }

  /**
   * A source record the target holds the counterpart of, which the run never
   * writes — the standard price book, or a price left out for the source's
   * own in the currency written — and that counterpart's id: a lookup at it
   * names that one.
   */
  noteMatched(sourceId: string, targetId: string): void {
    this.noteWritten(sourceId, targetId);
  }

  /** A source record the run wrote, and the id of its copy in the target. */
  noteWritten(sourceId: string, targetId: string): void {
    this.written.set(idKey(sourceId), targetId);
    this.refused.delete(idKey(sourceId));
    this.copies?.add(idKey(targetId));
  }

  /** The records of the target {@link isACopy} knows; none before it is first asked. */
  private copies: Set<string> | undefined;

  /** Whether a record of the target is one this run, or an earlier one of its configuration, wrote or linked. */
  isACopy(targetId: string): boolean {
    this.copies ??= new Set([...this.earlier.values(), ...this.written.values()].map(idKey));
    return this.copies.has(idKey(targetId));
  }

  /** A source record of `objectApiName` the run set out to create and did not. */
  noteRefused(sourceId: string, objectApiName: string): void {
    if (this.written.has(idKey(sourceId))) return;
    this.refused.set(idKey(sourceId), objectApiName);
  }

  /**
   * The copy in the target of a source record the run wrote, or else one an
   * earlier run of the configuration wrote, if either did.
   */
  targetOf(sourceId: string): string | undefined {
    return this.standing(this.written.get(idKey(sourceId))) ?? this.earlierCopyOf(sourceId);
  }

  /** The copy an earlier run of the configuration made of a source record, if the target keeps it. */
  earlierCopyOf(sourceId: string): string | undefined {
    return this.standing(this.earlier.get(idKey(sourceId)));
  }

  /**
   * The object of a source record the run refused, if it refused it and no
   * earlier run's copy of it stands in for it.
   */
  refusedObjectOf(sourceId: string): string | undefined {
    if (this.earlierCopyOf(sourceId) !== undefined) return undefined;
    return this.refused.get(idKey(sourceId));
  }
}

/** What a write is handed beside the records, from the run it is part of. */
export interface SyncWriteRun {
  /** What the run wrote and refused before this object. */
  links: SyncRunLinks;
  /**
   * What the run gives the records it wrote once they are in, each value only
   * where its record still holds what the write left there. Absent, the
   * lookups of a second pass go unseen: a write that cannot read the target.
   */
  own?: OwnRecords;
  /**
   * Each record as the source read it, in the order of the records: its id,
   * which the run's links are kept by, and whether it is a person account's.
   */
  sources: ReadonlyArray<Record<string, unknown> | undefined>;
  /**
   * The mappings the records went through before they were handed over, under
   * the target's names: what says which field of its source a value was read
   * from (`ruledRowLink`). Absent, those of the configuration the write is given.
   */
  mappings?: readonly FieldMapping[];
  /**
   * The fields of the object, under the target's names, whose value the run
   * makes itself on every row: those it anonymizes, and those an add-on of the
   * configuration writes over. A row the target refuses as a duplicate on one
   * is never linked to the record named (`uniqueRowLink`).
   */
  ownFields?: ReadonlySet<string>;
  /** The record types of both orgs; absent, `RecordTypeId` goes as it was read. */
  recordTypes?: SyncRecordTypes;
  /**
   * Both orgs' currencies: a row in a currency the target does not hold
   * active goes in its corporate currency, its amounts converted at the
   * source's rates (`core/common/recordCurrencies.ts`). Absent, the row's
   * currency goes as read.
   */
  currencies?: RunCurrencies;
  /**
   * The currency change each row the run sent in another currency went
   * through, by its source id: a row whose currency is its parent's — an
   * opportunity's products — has its amounts converted as its parent's were
   * (`followParentCurrency`). Filled in as the run prepares its rows.
   */
  currencyChangesById?: Map<string, CurrencyChange>;
  /**
   * What neutralizes the emails and phone numbers of the rows before they
   * are written (`neutralizeSyncRows`); absent for a run that keeps them as
   * read (`SyncConfig.keepContactPoints`), and for a write on its own.
   */
  contactPoints?: ContactPointNeutralizer;
  /**
   * How many records, from the first, are standard prices, sent in calls of
   * their own before the others: the platform refuses a custom price sent in
   * the same call as the standard one it needs (`settleSyncPrices`).
   */
  standardFirst?: number;
  /**
   * The objects the run writes after this one that a cycle of lookups ties
   * to it (`SyncWriteOrder.cycles`): a lookup of a row it creates at one of
   * them waits for that record's copy (`deferredAcross`), which the run sets
   * once they are written.
   */
  later?: ReadonlySet<string>;
  /**
   * The object's record types in the target as a describe read again once
   * the mute's lease assigned a permission set gives them: a set may open a
   * record type to the user the run writes as, and what a record created
   * without one gets changes with it. Only what the run says of the type
   * given reads them; a row of a type the describe the run began with closed
   * to that user is held back as it said. Absent when the lease assigned
   * none, or the run took none.
   */
  recordTypesUnderTheLease?: readonly RecordTypeAvailability[];
  /**
   * Where the write keeps, by object, the records it created without a record
   * type into a target object with one besides Master: what the run reads
   * back once its writes are through (`CreatedWithoutRecordType`). Absent,
   * it keeps none, and says nothing of them.
   */
  createdWithoutRecordType?: Map<string, CreatedWithoutRecordType>;
  /**
   * What reads the target for the key of an object matched on fields
   * (`resolveMatchKeys`), under the run's cancel, its reads counted with the
   * run's. Absent, such an object is refused whole, nothing sent: a write
   * on its own, Real-time's, never matches on fields.
   */
  matchKeys?: (input: {
    objectApiName: string;
    fields: readonly MatchKeyField[];
    rows: readonly Record<string, unknown>[];
    /** Of an upsert, which creates the rows found by none: see `refuseParentsNotHeld`. */
    creates?: MatchKeyCreates;
  }) => Promise<MatchKeyResolution>;
  /**
   * Asks the target, before the write's first call, which ids of the lookups
   * the run did not settle it does not hold (`lookupsNotHeld`): the rows go
   * without those lookups from the start, rather than once refused for them,
   * or taken with them (`leftOutUnlessHeld`). Absent, the write asks by
   * `DataSyncDeps.lookupsNotHeld`.
   */
  lookupsNotHeld?: AsksLookupsNotHeld;
  /**
   * What reads the target for the values the records an update went to hold
   * in the fields it takes only as a record is created (`createOnlyKept`),
   * once they are written. Absent, nothing is read or said of them.
   */
  targetReads?: CreateOnlyReads;
  /**
   * Of an object matched on fields, by source id, the texts left out of a
   * record that it must hold to be created (`textsLeftOut`): given to a row
   * the key finds no record for, and to no other.
   */
  textsIfCreated?: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
  /**
   * Told each call of the write that can create a record — an insert, an
   * upsert, a key's creates — as it answers, before the write goes on: the
   * places of its rows among the records handed over, and their outcomes, an
   * outcome a place, a key's creates said created. A row sent again is told
   * again at its place; a row that waits for a lookup set once the calls are
   * through (`deferred`, `deferredAcross`) is not, the write's answer, or the
   * run once its cycle's pass has run, saying it. What the run keeps of each record it wrote is kept then: kept once
   * the write returned, a run killed during its fourth call lost the three
   * calls answered before it. Absent, nothing is told.
   */
  answered?: (places: readonly number[], outcomes: readonly OperationOutcome[]) => void;
  /**
   * Of a run that settles its conflicts, the fields a row leaves to the
   * target as its call goes, someone having changed them there since the run
   * compared the two (`LateEdits.leaves`). Absent, the rows go as handed over.
   */
  leaves?: LeavesToTarget;
}

/**
 * The records of one object a write created without a record type, into a
 * target whose object has one besides Master: what the run says of them
 * before they are read back, the object's record types that what a read
 * back finds is named by, and the first of their ids, which it asks about.
 */
export interface CreatedWithoutRecordType {
  given: RecordTypeGiven;
  /** The object's record types in the target, named (`namedTargetRecordTypes`). */
  types: readonly RecordTypeAvailability[];
  /** The first ids created, `RECORD_TYPE_READ_BACK_IDS` at most. */
  ids: string[];
}

/**
 * What a run says of the records of one object it created — or a simulation
 * would create — without a record type (`PreparedSyncRows.withoutRecordType`):
 * how many, why each went without one, and the type the target's describe
 * says it gives them (`recordTypeGivenOf`), absent when it keeps them on
 * Master. Undefined when there were none, or the target has no type of the
 * object besides Master: there is nothing to say.
 *
 * @param whys - Why each record went without one, an entry a record.
 * @param types - The object's record types in the target, named.
 */
export function recordTypeGivenOfRows(
  objectApiName: string,
  whys: readonly WithoutRecordTypeWhy[],
  types: readonly RecordTypeAvailability[],
): RecordTypeGiven | undefined {
  if (whys.length === 0 || !types.some((type) => !type.master)) return undefined;
  const why: Partial<Record<WithoutRecordTypeWhy, number>> = {};
  for (const one of whys) why[one] = (why[one] ?? 0) + 1;
  const predicted = predictedRecordTypeOf(recordTypeGivenOf(types));
  return { objectApiName, rows: whys.length, why, ...(predicted ? { predicted } : {}) };
}

/**
 * The target's record types of an object as a line names them: by the
 * `RecordType` rows of the target the run read when a record carried a type
 * of its own — `ns__Retail` for a package's —, by the describe's names
 * otherwise. Naming them asks nothing more of the target.
 */
export function namedTargetRecordTypes(
  infos: readonly RecordTypeAvailability[],
  recordTypes: SyncRecordTypes | undefined,
): RecordTypeAvailability[] {
  return withRecordTypeNames(infos, recordTypes?.target ?? []);
}

/** A row held back before the write. */
export interface HeldRow {
  /** Its place among the records handed over. */
  index: number;
  /** Why, as the row's own outcome says it. */
  reason: string;
}

/**
 * A lookup of a row left out of the write that creates the row and set by an
 * update once the record it names has its copy: one at another row of the
 * same write — an account's parent account — set by a second write, or one
 * at a record of an object the run writes after it, set by the run once that
 * object is written. See `DataSync.write`.
 */
export interface DeferredLookup {
  /** The row's place among the records handed over. */
  index: number;
  /** The lookup. */
  field: string;
  /** The source id of the record it names. */
  parent: string;
}

/** What a write of one object sends, and what it holds back. */
export interface PreparedSyncRows {
  /** The payloads to send, in the order of the records they come from. */
  payloads: Record<string, unknown>[];
  /** For each payload, the place of its record among those handed over. */
  sentAt: number[];
  /**
   * For each payload, the lookups the run settled — at a record it wrote, or
   * a record type it mapped: a retry never sends the row without them.
   */
  settled: ReadonlySet<string>[];
  /** The rows held back, each with its reason. */
  held: HeldRow[];
  /** The lookups at rows of the same write, set by a second write. */
  deferred: DeferredLookup[];
  /**
   * The lookups at records of an object written after this one, which a
   * cycle ties to it (`SyncWriteRun.later`): left out of the write, and set
   * by the run once that object is written.
   */
  deferredAcross: DeferredLookup[];
  /** What was held back, one line per reason, counted. */
  notes: string[];
  /**
   * The rows sent in another currency than they were read in, by object,
   * currency and why, and what became of their amounts: said apart from the
   * notes, in the user's language where the panel shows them.
   */
  currencies: CurrencyReplaced[];
  /**
   * The rows a write that creates records — an insert, an upsert — sends
   * without a record type into a target whose object has one besides
   * Master, by their place among the records handed over, and why: on
   * Master in the source (`masterInSource`), or with no `RecordTypeId` to
   * write, the source object having none or the run not writing it
   * (`notRead`). The target gives each the type it gives the user the run
   * writes as, which the run says. Empty for any other write.
   */
  withoutRecordType: Map<number, WithoutRecordTypeWhy>;
  /** The payloads of an order's lines sent without the source's list price, by their place in {@link payloads}. */
  listPricesLeftOut: number[];
}

/** What {@link prepareSyncRows} reads. */
export interface PrepareSyncRowsInput {
  readonly config: SyncObjectConfig;
  readonly records: readonly Record<string, unknown>[];
  /** The target's describe of the object; `null` when it could not be read. */
  readonly target: TargetWriteFields | null;
  /** The run the write is part of; absent for a write on its own (Real-time). */
  readonly run?: SyncWriteRun;
}

/**
 * The field a write finds its record by, which has to reach the org whatever
 * the target lets anyone create: `Id` is never creatable, so a filter on the
 * creatable fields alone sent an update without the id it updates, and handed
 * a delete no id at all. An insert is addressed by nothing.
 */
export function addressedBy(config: SyncObjectConfig): string | null {
  // Matched on fields, a row goes without the source's id: the id of the
  // target record its key finds is set on it once read (`resolveMatchKeys`).
  if (syncMatchKeyOf(config) !== undefined) return null;
  switch (config.operation) {
    case 'insert':
      return null;
    case 'upsert':
      return config.externalIdField ?? 'Id';
    case 'update':
    case 'delete':
      return 'Id';
  }
}

/**
 * Apply field mappings and add-on fields to a single source record, and keep
 * the fields the target lets a write carry. A mapping renames or transforms
 * its field, and every other field goes as read (`mapFields`): the write
 * carried the mapped fields alone.
 */
export function applyMappingsAndAddOns(
  record: Record<string, unknown>,
  mappings: FieldMapping[],
  addOns: AddOnField[],
  creatable: ReadonlySet<string> | null,
  key: string | null,
): Record<string, unknown> {
  const result = mapFields(record, mappings);

  // Add-ons are set by the person running the sync, so they are applied
  // before the filter rather than after: an add-on naming a field the target
  // will not take is a mistake worth surfacing, not one to hide.
  for (const addOn of addOns) {
    const fieldExists = addOn.fieldApiName in result;
    if (!fieldExists || addOn.overwriteExisting) {
      result[addOn.fieldApiName] = addOn.value;
    }
  }

  if (!creatable) return result;

  // `attributes` is jsforce's own envelope and is never a field.
  const filtered: Record<string, unknown> = {};
  for (const field of Object.keys(result)) {
    if (field === 'attributes') continue;
    if (creatable.has(field) || field === key) filtered[field] = result[field];
  }
  return filtered;
}

/** What one reason held back, counted, to be said once. */
interface HeldGroup {
  count: number;
  say: (count: number) => string;
}

/** `1 Contact record`, `12 Contact records`. */
function recordsOf(count: number, objectApiName: string): string {
  return `${count} ${objectApiName} record${count === 1 ? '' : 's'}`;
}

/**
 * Whether a row carries a value in the field its upsert matches on, whatever
 * the case the configuration writes that field in.
 */
function holdsAKey(payload: Readonly<Record<string, unknown>>, key: string): boolean {
  const name =
    key in payload
      ? key
      : Object.keys(payload).find((field) => field.toLowerCase() === key.toLowerCase());
  const value = name === undefined ? undefined : payload[name];
  return value !== null && value !== undefined && String(value).trim() !== '';
}

/**
 * The record type a row goes in with in the target, or why it cannot go.
 *
 * Mapped from the source's by object and API name when the run read both
 * orgs' record types; a value the target's describe knows already — two orgs
 * that share their ids — goes as it is. A type the target has no counterpart
 * of, or one the running user may not use there, holds the row back, as Forge
 * holds back the rows of a record type it cannot write: written without it,
 * the row would take the running user's default — a business account's type
 * for a person account, an unrelated one for any other — and nothing would
 * say so but the record itself.
 */
function recordTypeOf(
  value: string,
  infos: readonly RecordTypeAvailability[],
  recordTypes: SyncRecordTypes | undefined,
):
  | { sent: string; info?: RecordTypeAvailability }
  | { unmapped: string; namesakes: string[] }
  | { unavailable: RecordTypeAvailability } {
  const known = (id: string): RecordTypeAvailability | undefined =>
    infos.find((info) => idKey(info.recordTypeId) === idKey(id));
  let sent = value;
  if (!known(value) && recordTypes) {
    const mapped = recordTypes.mappings.find((m) => idKey(m.sourceId) === idKey(value));
    if (!mapped) {
      const named = recordTypes.source.find((t) => idKey(t.id) === idKey(value));
      // Unmapped, a namesake the target holds is of another namespace.
      const namesakes = named
        ? (recordTypes.target ?? []).filter(
            (t) => t.sobjectType === named.sobjectType && t.developerName === named.developerName,
          )
        : [];
      return {
        unmapped: named ? recordTypeNameOf(named) : '',
        namesakes: namesakes.map(recordTypeNameOf),
      };
    }
    sent = mapped.targetId;
  }
  // Named by its row, by id: `ns__Retail` for a package's, whatever the
  // describe calls it.
  const info = withRecordTypeNames(
    infos.filter((entry) => idKey(entry.recordTypeId) === idKey(sent)),
    recordTypes?.target ?? [],
  )[0];
  if (info && !info.available && !info.master) return { unavailable: info };
  return info ? { sent, info } : { sent };
}

/**
 * Whether the target takes a person account's row as a business account, as
 * Forge tells it (`takenAsBusinessAccounts`): it has no person accounts, or
 * the record type the row goes in with — the one it carries, or, when it
 * carries none, the one the target gives the user the run writes as
 * (`givenRecordTypeId`), Master among them — is no person account's. Read
 * from the default the describe names, a row sent without its type into a
 * target whose describe named Master, with the person type the only one open
 * to the user, was taken for a business account, and sent with its name.
 */
function takenAsBusiness(
  target: TargetWriteFields | null,
  recordTypeId: string | undefined,
  personTypes: ReadonlySet<string> | undefined,
): boolean {
  if (target?.personAccounts === false) return true;
  if (!personTypes) return false;
  const type = recordTypeId ?? givenRecordTypeId(target?.recordTypes);
  return type !== undefined && !personTypes.has(idKey(type));
}

/** `PARENT_REFUSED`, said of the rows under a record of `parent` the run refused. */
function parentRefused(
  objectApiName: string,
  field: string,
  parent: string,
): { group: string; reason: string; say: HeldGroup['say'] } {
  return {
    group: `parent:${field}:${parent}`,
    reason: `PARENT_REFUSED: the ${parent} record its ${field} names was refused in this run.`,
    say: (count) =>
      `PARENT_REFUSED: ${recordsOf(count, objectApiName)} held back, not sent: the ` +
      `${parent} record their ${field} names was refused in this run, and written ` +
      `without it they would stand without their ${parent}.`,
  };
}

/**
 * The payloads a write of one object sends, and the rows it holds back, with
 * why: see the module's comment. A delete sends ids alone, and is left as it
 * was mapped.
 *
 * A lookup at another row of the same write — an account's parent account,
 * any lookup of an object at itself — is left out of the payload and set by a
 * second write once that row is in (`deferred`), as Forge's second pass sets
 * it: the write that creates both cannot name a copy neither has yet. Sent
 * with the source's id, the row was refused, or written without it on the
 * retry; two rows that name each other, a loop no order of the rows breaks,
 * are written alike, each then given the other's copy. A row whose record
 * there is held back is held back with it, and so are the rows under it in
 * turn: written, it would stand without its parent.
 *
 * So does a lookup at a record of an object the run writes after this one,
 * which a cycle of lookups ties to it (`run.later`): an account's primary
 * contact, when the contacts name their accounts. The order that writes the
 * accounts first cannot name a contact's copy; the lookup went with the
 * source's id, was refused, and the account was written again without it,
 * which nothing set afterwards (`deferredAcross`). A lookup the target
 * requires goes as before: left out, the row would be refused for it.
 */
export function prepareSyncRows(input: PrepareSyncRowsInput): PreparedSyncRows {
  const { config, records, target, run } = input;
  const objectApiName = config.objectApiName;
  const key = addressedBy(config);
  const infos = target?.recordTypes ?? [];
  const references = target?.references ?? new Set<string>();
  // An update goes to a record the target holds, by its id: a field it takes
  // only as a record is created had every row refused. One matched on fields
  // keeps them until its key, which they may be part of, is read.
  const createOnly =
    target && config.operation === 'update' && syncMatchKeyOf(config) === undefined
      ? createOnlyFieldsOf(target)
      : new Set<string>();
  const carried =
    target && createOnly.size > 0
      ? new Set([...target.creatable].filter((field) => !createOnly.has(field)))
      : (target?.creatable ?? null);
  const prepared: PreparedSyncRows = {
    payloads: [],
    sentAt: [],
    settled: [],
    held: [],
    deferred: [],
    deferredAcross: [],
    notes: [],
    currencies: [],
    withoutRecordType: new Map(),
    listPricesLeftOut: [],
  };
  /** Each row to send, by its place among the records handed over. */
  const staged = new Map<number, { payload: Record<string, unknown>; settled: Set<string> }>();
  const groups = new Map<string, HeldGroup>();
  const hold = (index: number, group: string, reason: string, say: HeldGroup['say']): void => {
    prepared.held.push({ index, reason });
    staged.delete(index);
    const known = groups.get(group);
    if (known) known.count++;
    else groups.set(group, { count: 1, say });
  };
  // The rows of this write that create their record, by source id: a lookup
  // at one of them waits for its copy.
  const creates = config.operation === 'insert' || config.operation === 'upsert';
  // A row it creates without a record type gets the one the target gives the
  // user the run writes as, which the run says: of an object with no type
  // besides Master, there is nothing to say; an update keeps the record's.
  const saysTypeGiven = creates && infos.some((info) => !info.master);
  const inThisWrite = new Map<string, number>();
  if (run && creates) {
    run.sources.forEach((source, index) => {
      const id = source?.['Id'];
      if (typeof id === 'string' && RECORD_ID.test(id)) inThisWrite.set(idKey(id), index);
    });
  }
  // The lookups at an object the run writes after this one, in a cycle: a
  // row it creates leaves them out, unless the target requires one.
  const later = new Set(
    [...(run && creates ? (run.later ?? []) : [])].map((name) => name.toLowerCase()),
  );
  const waitsForLater = new Set(
    later.size === 0
      ? []
      : (target?.fields ?? []).flatMap((field) =>
          field.isReference &&
          (field.referenceTo ?? []).some((object) => later.has(object.toLowerCase())) &&
          !(field.nillable === false && field.defaultedOnCreate !== true)
            ? [field.name]
            : [],
        ),
  );

  records.forEach((record, index) => {
    const payload = applyMappingsAndAddOns(
      record,
      config.fieldMappings,
      config.addOnFields,
      carried,
      key,
    );
    if (config.operation === 'delete') {
      staged.set(index, { payload, settled: new Set() });
      return;
    }
    const settled = new Set<string>();

    // The contact of a person account the target holds no contact for: sent,
    // it is refused, "Cannot select a person account" (`personContacts`).
    const person = run?.links.personContactHeld(run.sources[index]?.['Id']);
    if (person && objectApiName.toLowerCase() === CONTACT.toLowerCase()) {
      hold(index, person.group, person.reason, person.say);
      return;
    }

    // An upsert's row without a value to match on is refused whatever else it
    // holds, and jsforce refuses the whole call it goes in: one account
    // without its External ID took the 199 beside it down with it.
    if (config.operation === 'upsert' && key !== null && !holdsAKey(payload, key)) {
      hold(
        index,
        'emptyKey',
        `MATCH_KEY_EMPTY: it carries no value in ${key}, which the upsert matches on.`,
        (count) =>
          `MATCH_KEY_EMPTY: ${recordsOf(count, objectApiName)} held back, not sent: ` +
          `${count === 1 ? 'it carries' : 'they carry'} no value in ${key}, which the upsert ` +
          `matches on. Fill ${key} in the source, or match ${objectApiName} on other fields.`,
      );
      return;
    }

    // A lookup at a record the run wrote names its copy; one at a record the
    // run set out to create and could not holds the row back; one at a row
    // of this write waits for that row's copy.
    if (run) {
      for (const field of Object.keys(payload)) {
        const value = payload[field];
        if (field === 'RecordTypeId' || !references.has(field)) continue;
        if (typeof value !== 'string' || !RECORD_ID.test(value)) continue;
        if (inThisWrite.has(idKey(value))) {
          delete payload[field];
          prepared.deferred.push({ index, field, parent: value });
          continue;
        }
        const copy = run.links.targetOf(value);
        if (copy) {
          payload[field] = copy;
          settled.add(field);
          continue;
        }
        const parent = run.links.refusedObjectOf(value);
        const person = parent === undefined ? run.links.personContactHeld(value) : undefined;
        if (person?.named) {
          const { reason, say } = person.named;
          hold(index, `${person.group}:${field}`, reason(field), (count) =>
            say(count, objectApiName, field),
          );
          return;
        }
        if (parent === undefined) {
          if (waitsForLater.has(field)) {
            delete payload[field];
            prepared.deferredAcross.push({ index, field, parent: value });
          }
          continue;
        }
        const refused = parentRefused(objectApiName, field, parent);
        hold(index, refused.group, refused.reason, refused.say);
        return;
      }
    }

    // The record type the row goes in with, mapped to the target's. A row on
    // the master record type goes without one, as Forge sends it: read as
    // `RecordTypeId: null` and sent so, an opportunity the simulation counted
    // written was refused "Record Type ID: this ID value isn't valid for the
    // user" by a target whose user had a record type of Opportunity
    // (`withoutMasterRecordType`). Left out of the payload, never set empty:
    // a Bulk API job leaves a cell empty for it, which leaves the field unset
    // and the target gives the record its type, where a null went as `#N/A`
    // and was refused as the master's id is (INVALID_CROSS_REFERENCE_KEY).
    const value = payload['RecordTypeId'];
    let recordTypeSent: string | undefined;
    const masterInSource = namesMasterRecordType(value);
    if (masterInSource) {
      delete payload['RecordTypeId'];
    } else if (typeof value === 'string' && RECORD_ID.test(value)) {
      const type = recordTypeOf(value, infos, run?.recordTypes);
      if ('unmapped' in type) {
        const name = type.unmapped;
        // A namesake under another namespace is not its counterpart: a
        // package's record type is mapped to the same package's only.
        const namesakes =
          type.namesakes.length > 0
            ? ` The target org's ${type.namesakes.join(' and ')} carries its DeveloperName ` +
              `under another namespace, and a record type is mapped to one of the same ` +
              `namespace only.`
            : '';
        hold(
          index,
          `unmapped:${name}`,
          `RECORD_TYPE_UNMAPPED: its record type has no counterpart in the target org.`,
          (count) =>
            `RECORD_TYPE_UNMAPPED: ${recordsOf(count, objectApiName)} held back, not sent: ` +
            (name
              ? `their record type ${name} has no active ${objectApiName} record type of that ` +
                `API name in the target org.${namesakes} Create or activate record type ` +
                `${name} on ${objectApiName} in the target org.`
              : `their record type is inactive in the source org, and has no counterpart in ` +
                `the target org.`),
        );
        return;
      }
      if ('unavailable' in type) {
        const info = type.unavailable;
        hold(
          index,
          `unavailable:${info.recordTypeId}`,
          `RECORD_TYPE_UNAVAILABLE: record type ${info.developerName} is closed to the running user in the target org.`,
          (count) =>
            `${recordTypeBlockedMessage({
              objectApiName,
              recordTypeId: info.recordTypeId,
              developerName: info.developerName,
              name: info.name,
              inactive: !info.active,
              recordCount: count,
            })} Held back, not sent.`,
        );
        return;
      }
      payload['RecordTypeId'] = type.sent;
      recordTypeSent = type.sent;
      if (type.info) settled.add('RecordTypeId');
    }

    // What the kind of account the row goes in as leaves out.
    const source = run?.sources[index] ?? record;
    if (isPersonAccountRow(source)) {
      const kind = accountKindOf(
        source,
        takenAsBusiness(target, recordTypeSent, run?.recordTypes?.personTypes),
      );
      for (const field of Object.keys(payload)) {
        if (leftOutForAccountKind(objectApiName, field, kind)) delete payload[field];
      }
    } else {
      for (const field of Object.keys(payload)) {
        if (leftOutForAccountKind(objectApiName, field, 'business')) delete payload[field];
      }
    }

    if (saysTypeGiven && !('RecordTypeId' in payload)) {
      prepared.withoutRecordType.set(index, masterInSource ? 'masterInSource' : 'notRead');
    }
    staged.set(index, { payload, settled });
  });

  // A row whose record in this write is held back is held back with it, and
  // the rows under it in turn, until none is left to hold — unless a copy of
  // that record stands in for it, which the second write names.
  let holding = true;
  while (holding) {
    holding = false;
    for (const { index, field, parent } of prepared.deferred) {
      const at = inThisWrite.get(idKey(parent));
      if (!staged.has(index) || at === undefined || staged.has(at)) continue;
      if (run?.links.targetOf(parent) !== undefined) continue;
      const refused = parentRefused(objectApiName, field, objectApiName);
      hold(index, refused.group, refused.reason, refused.say);
      holding = true;
    }
  }
  prepared.deferred = prepared.deferred.filter(({ index }) => staged.has(index));
  prepared.deferredAcross = prepared.deferredAcross.filter(({ index }) => staged.has(index));
  for (const index of [...prepared.withoutRecordType.keys()]) {
    if (!staged.has(index)) prepared.withoutRecordType.delete(index);
  }
  prepared.held.sort((a, b) => a.index - b.index);

  // A row in a currency the target does not hold active was refused for it,
  // and written again without it, in the running user's currency with its
  // amounts as read: it goes in the target's corporate currency, its amounts
  // converted — an opportunity's at the rates of its close date where an org
  // holds dated rates — and the simulation, which prepares the same rows,
  // says so. A row whose currency is its parent's, which the target will not
  // take one of its own for, has its amounts converted as its parent's were.
  const currencies = config.operation === 'delete' ? undefined : run?.currencies;
  const ownCurrency = target?.creatable.has(CURRENCY_FIELD) === true;
  const parentCurrency =
    !ownCurrency &&
    (run?.currencyChangesById?.size ?? 0) > 0 &&
    target?.fields?.some((field) => field.name === CURRENCY_FIELD) === true;
  const currencyFields =
    currencies && (ownCurrency || parentCurrency)
      ? currencyFieldsOf(target?.fields ?? [])
      : undefined;
  const lookups = [...(target?.references ?? [])];
  const replaced = new CurrencyReplacementTally();
  const prices = run?.links.prices ?? new PricesOfTheRun();
  for (const [index, { payload, settled }] of [...staged].sort(([a], [b]) => a - b)) {
    // Two fields the describe calls createable that the platform takes one
    // of: an opportunity's line sent with its unit and total price is
    // refused, "only one of unit price or total price may be specified". Left
    // out before the amounts are converted: the currency line named TotalPrice
    // among the fields converted, a field the write never sent.
    for (const field of exclusiveFieldsToDrop(objectApiName, payload)) delete payload[field];
    if (currencies && currencyFields) {
      const source = run?.sources[index] ?? records[index];
      const read = source?.[CURRENCY_FIELD];
      const change: CurrencyChange | undefined = ownCurrency
        ? replaceRowCurrency(
            payload,
            { read, currencyFields, ratesOn: datedRateOf(objectApiName, source) },
            currencies,
          )
        : followParentCurrency(
            payload,
            {
              read,
              parent: source
                ? parentCurrencyChange(objectApiName, source, lookups, (id) =>
                    run?.currencyChangesById?.get(id),
                  )
                : undefined,
              currencyFields,
            },
            currencies,
          );
      replaced.add(objectApiName, change);
      const sourceId = source?.['Id'];
      if (change && typeof sourceId === 'string') run?.currencyChangesById?.set(sourceId, change);
    }
    const sourceId = run?.sources[index]?.['Id'];
    if (typeof sourceId === 'string' && isPricedByCurrency(objectApiName)) {
      run?.links.noteCurrency(sourceId, payload[CURRENCY_FIELD]);
    }
    // Once the amounts are converted, as the price's own was.
    if (creates && prices.leaveListPrice(objectApiName, payload)) {
      prepared.listPricesLeftOut.push(prepared.payloads.length);
    }
    prepared.payloads.push(payload);
    prepared.sentAt.push(index);
    prepared.settled.push(settled);
  }
  prepared.notes = [...groups.values()].map(({ count, say }) => say(count));
  if (run && creates) {
    prepared.notes.push(
      ...linesPricedApart(
        objectApiName,
        prepared.sentAt.map((at) => run.sources[at]),
        (id) => run.links.currencyOf(id),
      ),
    );
  }
  prepared.currencies = replaced.list();
  return prepared;
}

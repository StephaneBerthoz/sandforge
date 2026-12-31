/**
 * Clone types for the Clone backend pipeline.
 * Used to clone records from a source org to a target org with
 * relationship-ordered insertion and ID remapping.
 */

import type { StatusesGivenShort } from '../constants/status-children.js';
import type { CurrencyReplaced, PriceCurrencySettled } from './common.types.js';
import type {
  ForgeContactPointsReport,
  ForgeLookupsOwed,
  ForgePicklistValuesChanged,
} from './forge.types.js';
import type { RunCheckpointInfo, RunCheckpointRequest } from './checkpoint.types.js';
import type { SeedLimitCost } from './seed.types.js';
import type { SyncObjectResult } from './sync.types.js';

/**
 * Configuration for a single object to clone.
 * Specifies the object API name and an optional SOQL WHERE filter.
 */
export interface CloneObjectConfig {
  /** Salesforce object API name (e.g. "Account", "Contact") */
  objectApiName: string;
  /** Optional SOQL WHERE clause to filter source records */
  whereClause?: string;
}

/**
 * Full clone configuration specifying source org, target org,
 * and the list of objects to clone.
 */
export interface CloneConfig {
  /** Source org ID to clone records from */
  sourceOrgId: string;
  /** Target org ID to clone records into */
  targetOrgId: string;
  /** Objects to clone with optional filters */
  objects: CloneObjectConfig[];
  /**
   * Write the email addresses and phone numbers as the source holds them.
   * Absent or false, every address goes in under `.invalid` and every phone
   * number as a fictional one, as Forge, Sync and Autopilot write them: what
   * the target's flows and email alerts send to them then reaches no one.
   */
  keepContactPoints?: boolean;
  /**
   * Take a checkpoint of the objects the clone writes before its first write
   * (`RunCheckpointRequest`), as a seed does. Absent, no checkpoint is taken.
   */
  checkpointFirst?: RunCheckpointRequest;
}

/**
 * A field records went without, linked to the ones the platform wrote in
 * place of the source's: the invitation of an event's own contact, its answer.
 */
export interface LinkedWithoutField {
  field: string;
  /** How many records went without it for this reason. */
  records: number;
  /**
   * `fixed`: the target does not let the field be updated. `stopped`: the run
   * was stopped before the update. `refused`: the target refused the update.
   */
  why: 'fixed' | 'stopped' | 'refused';
  /** Of a refusal, the target's words, when it gave any. */
  refusal?: string;
}

/**
 * The entries of a feed that Salesforce may have written itself in the target —
 * the post of a record created, that of an email — sent as read, as the target
 * did not say which it holds.
 */
export interface FeedPostsNotLookedUp {
  records: number;
  /** Why it did not say, in its words. */
  why: string;
}

/**
 * Result for a single cloned object, including counts and ID mappings.
 */
export interface CloneObjectResult {
  /** Salesforce object API name */
  objectApiName: string;
  /** Number of records found in source org */
  sourceCount: number;
  /** Number of records successfully inserted in target org */
  insertedCount: number;
  /** Number of records that failed to insert */
  failedCount: number;
  /**
   * Records the target refused because it already holds them, and named: the
   * clone links the children to that record and never writes to it. Neither
   * inserted nor failed. Optional for results produced before it existed.
   */
  linkedCount?: number;
  /**
   * Of `linkedCount`, the contact roles linked to the one the platform wrote
   * itself as it took an opportunity the clone created, for the contact the
   * opportunity went in with, and given the source's fields; the contacts
   * linked to the one it wrote with their person account; the tasks linked
   * to the one it wrote with their email; or the posts of a feed linked to the
   * one it added for a record created or an email. Absent when there were none.
   */
  writtenByThePlatform?: number;
  /**
   * The posts of a feed sent as read, the ones the platform added not having
   * been looked up: an entry may stand there twice. Absent otherwise.
   */
  postsNotLookedUp?: FeedPostsNotLookedUp;
  /**
   * The posts of a feed sent as read, their comments with them, beside ones the
   * platform added, as which email, comment, activity or article each tells of
   * could not be told. Absent when there were none.
   */
  postsNotTied?: number;
  /**
   * Of those contact roles, the ones the target refused the source's fields
   * of, linked all the same and left as the platform wrote them, and its
   * words for the first. Absent when it refused none.
   */
  rolesRefused?: { records: number; refusal: string };
  /**
   * Of `linkedCount`, the relations of events linked to the ones the platform
   * wrote with them, and left without a field the source's carry. The clone is
   * partial with any. Absent when each was given all of it.
   */
  linkedWithout?: LinkedWithoutField[];
  /**
   * Of `linkedCount`, the relations of contacts with their own accounts
   * linked to the ones the target made with the contacts, and what the clone
   * gave those of the contacts it created: `refusal` and `without` leave it
   * partial. Absent when there were none.
   */
  directRelations?: SyncObjectResult['directRelations'];
  /**
   * Records found and never sent: the platform writes them itself and refuses
   * one from a copy — a tracked change — or they cannot go in without one it
   * does. Neither inserted nor failed. Optional for results produced before it
   * existed.
   */
  leftToThePlatform?: number;
  /**
   * Of `leftToThePlatform`, the relations of emails tied to nobody: no match
   * was found in the target for the contact, the lead or the user each names,
   * and the platform writes them from the email's addresses. Absent when there
   * were none.
   */
  emailRelationsUntied?: number;
  /**
   * The relations of emails not written for want of an address: the email in
   * the target does not hold theirs, and Salesforce takes no new one on an
   * email already saved. Beside `leftToThePlatform`, which does not count
   * them: the platform writes none of them. Absent when there were none.
   */
  emailRelationsWithoutAddress?: number;
  /**
   * Fields the clone read and left out of every record because the target's
   * describe of the object does not have them: sent, the org refuses the whole
   * record. Absent when there are none.
   */
  fieldsNotInTarget?: string[];
  /**
   * Per lookup at a user or a queue, the records written without it: the
   * target holds no record of the one they named, and the platform filled it,
   * the owner with the user the clone writes as. Sent, the target refused the
   * record. Absent when there are none.
   */
  lookupsNotCarried?: Array<{ field: string; records: number }>;
  /**
   * The picklist values the clone did not write as it read them, the target's
   * list of the field not holding them, per field with their rows: left out,
   * or, in a field the target requires, replaced by the first its list holds.
   * Sent, the target refused the record. Absent when there are none.
   */
  picklistValuesChanged?: ForgePicklistValuesChanged[];
  /**
   * The records a restricted picklist of the target refused on a value
   * nothing read before said it does not take, or the target refused for an
   * email address it does not take for one, as read, written again without it:
   * the fields left out, and of how many. An address made unreachable is said
   * with the contact points. Written, so counted as inserted. Absent when
   * there are none.
   */
  writtenWithoutFields?: SyncObjectResult['writtenWithoutFields'];
  /**
   * Per lookup, the records written without it: the record it named is one of
   * the copy's that did not go in, or one outside the copy the target holds
   * none of. Absent when there are none.
   */
  lookupsLeftEmpty?: CloneLookupEmpty[];
  /**
   * Per lookup, the records written under a record the copy did not write,
   * which the target holds under the id it has in the source, as a sandbox
   * made from it does. Absent when there are none.
   */
  lookupsUnderSameId?: Array<{ field: string; records: number }>;
  /**
   * The records written in another currency than they were read in, the
   * target not holding theirs active: in its corporate currency, or in that of
   * the record they belong to, their amounts converted. Absent when none was.
   */
  currenciesReplaced?: CurrencyReplaced[];
  /**
   * The prices read in a currency the target does not hold active, and how
   * each went: replaced by the source's own price of the same product and
   * price book in the currency written, and linked to its copy, or converted
   * into it. Absent when there were none.
   */
  pricesSettled?: PriceCurrencySettled[];
  /**
   * Of the order products written, those that went without the list price
   * read, and take the amount of the price they point to. Absent when none.
   */
  listPricesLeftOut?: number;
  /**
   * Of the prices written, those that use the standard price and went in at the
   * amount the target holds it at, not the one read: it takes no other. Absent
   * when none.
   */
  pricesAtStandard?: number;
  /**
   * Classic encrypted fields the user the source is read as reads masked,
   * lacking View Encrypted Data: left out of every record written rather than
   * copied as their masks. Absent when there are none.
   */
  encryptedLeftOut?: string[];
  /**
   * Why the org would not say whether that user has View Encrypted Data, in
   * its words, when it would not: the fields are left out all the same.
   */
  encryptedUnread?: string;
  /**
   * Orders or contracts written as drafts, the only status Salesforce takes of
   * a new one, that did not get the status they had in the source: the target
   * refused it, for the `reasons` listed, or a cancel came first. They count
   * as inserted. Absent when there are none.
   */
  statusesLeftDraft?: { records: number; reasons: string[]; cancelled?: true };
  /**
   * Orders given back the status they had in the source without all of the
   * products they hold there, which did not go in: Salesforce asks for one.
   * They count as inserted. Absent when there are none.
   */
  statusesGivenShort?: StatusesGivenShort;
  /**
   * What a Salesforce limit an automation of the target hit cost the
   * object's records, sent again in smaller calls. Absent when none did.
   */
  limitCost?: SeedLimitCost;
  /**
   * What such a limit cost the updates of the object's records: the lookups a
   * second pass fills in, the status an order or a contract gets back, the
   * fields of a record the platform wrote. Absent when none did.
   */
  limitCostOfUpdates?: SeedLimitCost;
  /** Mapping of source record IDs to target record IDs, linked records included */
  idMappings: Array<{ sourceId: string; targetId: string }>;
  /**
   * Errors encountered during insertion. One with a `parent` was not sent: the
   * record it belongs to did not go in.
   */
  errors: Array<{ sourceId: string; message: string; parent?: CloneUnwrittenParent }>;
}

/** A lookup that records went in without: see `CloneObjectResult.lookupsLeftEmpty`. */
export interface CloneLookupEmpty {
  field: string;
  records: number;
  /** The record it named did not go in with the copy, or is not in the target. */
  why: 'notWritten' | 'notInTarget';
}

/**
 * The record one that was not sent belongs to — a contact's account, a role's
 * opportunity — and why it is not in the target: `refused` or held back in its
 * turn; `leftToThePlatform`, which writes it itself; `waiting`, an email that
 * goes in after the tasks; `unread`, its object's read having failed; or
 * `outside` the copy, the target holding no record under its id.
 */
export interface CloneUnwrittenParent {
  objectApiName: string;
  /** The lookup that names it. */
  field: string;
  /** Its id in the source. */
  sourceId: string;
  why: 'refused' | 'leftToThePlatform' | 'waiting' | 'unread' | 'outside';
}

/**
 * A lookup of the clone's objects: the field of `objectApiName` that points at
 * a record of `referenceTo`.
 */
export interface CloneLookup {
  /** The object whose records carry the lookup. */
  objectApiName: string;
  /** The lookup field's API name. */
  field: string;
  /** The object the lookup points at. */
  referenceTo: string;
}

/**
 * What a clone's second pass did: the lookups it wrote empty at insert —
 * one of a cycle, whose record went in before the one it names, or one at a
 * record of the same object — and filled once the record they name was in.
 */
export interface CloneSecondPass {
  /**
   * Lookups the insert left empty for the second pass to fill, but those
   * someone set meanwhile, which it left (`CloneExecutionResult.valuesSetSince`).
   */
  owed: number;
  /** Of those, the ones it filled. */
  filled: number;
  /**
   * Up to three of the others, each with why: the record it names was never
   * cloned, the target refused the update, or a cancel kept it from being sent.
   */
  samples: Array<{ record: string; messages: string[] }>;
  /**
   * Set when a cancel stopped the clone before the pass began: it sent no
   * update, and every lookup it owed stays empty. A pass a cancel stops
   * partway says what it left in its samples.
   */
  cancelledBefore?: boolean;
  /**
   * The lookups a stop kept the pass from filling, by object and field, with
   * how many records lack each. Absent when none did.
   */
  leftEmpty?: CloneLookupLeftEmpty[];
}

/** A lookup a stopped clone left empty on records it created. */
export interface CloneLookupLeftEmpty {
  objectApiName: string;
  field: string;
  records: number;
}

/**
 * Overall result of a clone execution across all objects.
 */
export interface CloneExecutionResult {
  /** Overall status: success if all inserted, partial if some failed, failure if none inserted */
  status: 'success' | 'partial' | 'failure';
  /** Per-object results */
  objectResults: CloneObjectResult[];
  /** Total records found in source org */
  totalSourceRecords: number;
  /** Total records successfully inserted in target org */
  totalInserted: number;
  /** Total records linked to one the target already held. Optional for older results. */
  totalLinked?: number;
  /** Total records left to the platform, never sent. Optional for older results. */
  totalLeftToThePlatform?: number;
  /** Total records that failed to insert */
  totalFailed: number;
  /**
   * Set when a call of the run was sent and never answered: its records are
   * counted as failed, and the org may hold them. Absent otherwise.
   */
  mayHaveWritten?: true;
  /**
   * The lookups written empty and filled after the insert. Absent when the
   * clone left none for a second pass.
   */
  secondPass?: CloneSecondPass;
  /**
   * The fields the clone sets once its records are in — a lookup, the status
   * of an order, the role of a contact — that someone set to another value
   * meanwhile: left as they are, the first records of each named. Absent when
   * there are none.
   */
  valuesSetSince?: ForgeLookupsOwed[];
  /** Total duration in milliseconds */
  durationMs: number;
  /**
   * Set when a cancel stopped the clone before it had written every object.
   * The objects listed are the ones it reached; its status is never `success`.
   */
  cancelled?: boolean;
  /**
   * Set beside `cancelled`: the objects the stop came before, none of whose
   * records was read, in the order the clone would have written them. Absent
   * when it had come to them all.
   */
  notReached?: string[];
  /**
   * Set beside `cancelled` when nobody asked for the stop: the clone's own
   * file could not take the line of a call, so neither that call nor any after
   * it was sent. Why, in the run's words, with what the disk said.
   */
  stoppedByFile?: string;
  /**
   * What the clone did with the email addresses and phone numbers of the
   * records it wrote: neutralized them, field by field, or kept them as the
   * source holds them, as it was asked. Absent for older results.
   */
  contactPoints?: ForgeContactPointsReport;
  /**
   * The id what the clone created in the target is kept under, as a seed's
   * is, for its removal from the results or Earlier seeds (`seed:remove`).
   * Set when it created a record; a record it linked to was the target's.
   * Absent when its file lacks some of it: Earlier seeds lists it all the same.
   */
  runId?: string;
  /**
   * The checkpoint of what the clone writes, when it was asked to take one
   * before its first write (`checkpointFirst`): taken, or deleted as it wrote
   * nothing.
   */
  checkpoint?: RunCheckpointInfo;
}

/**
 * Preview result before executing a clone.
 * Shows record counts, sample data, relationships, and planned insert order.
 */
export interface ClonePreviewResult {
  /** Per-object preview information */
  objects: Array<{
    /** Salesforce object API name */
    objectApiName: string;
    /** Number of records matching the filter that the clone will send */
    recordCount: number;
    /**
     * Records matching the filter the clone will leave to the platform, never
     * sending them: the platform writes them itself — a tracked change — or
     * they cannot go in without one it does. Counted in neither `recordCount`
     * nor the samples. Absent when there are none.
     */
    leftToThePlatform?: number;
    /**
     * Of `leftToThePlatform`, the relations of emails tied to nobody: neither
     * the clone nor the target holds the contact, the lead or the user each
     * names. Absent when there are none.
     */
    emailRelationsUntied?: number;
    /**
     * The relations of emails matching the filter the clone will not write for
     * want of an address: the emails go in without the list theirs is of, hidden
     * from the user of the source or closed to that of the target. Counted in
     * neither `recordCount` nor `leftToThePlatform`. Absent when there are none.
     */
    emailRelationsWithoutAddress?: number;
    /**
     * Records matching the filter the clone will not write for the record
     * types they carry: ones the target has none of, or, `wholeObject`, one
     * closed to the user there, which holds back the object whole. Counted
     * not in `recordCount`; `why` says each type and what to change. Absent
     * when there are none.
     */
    heldBack?: { records: number; wholeObject?: true; why: string[] };
    /** Why the source could not count the records per record type, when it had to and could not. */
    recordTypesUnread?: string;
    /**
     * The records the clone will write in another currency than they are read
     * in, the target not holding theirs active: `fields`, the currency fields
     * the clone writes of the object, whichever of its records hold an amount
     * there. Absent when there are none.
     */
    currenciesReplaced?: CurrencyReplaced[];
    /** How the prices read in such a currency will go, as `CloneObjectResult.pricesSettled`. */
    pricesSettled?: PriceCurrencySettled[];
    /** Why the source could not count the records per currency, when it had to and could not. */
    currenciesUnread?: string;
    /**
     * The picklist values the clone will not write as the source holds them,
     * as `CloneObjectResult.picklistValuesChanged`. Absent when there are none.
     */
    picklistValuesChanged?: ForgePicklistValuesChanged[];
    /** Why the source could not say which picklist values its records hold, when it could not. */
    picklistsUnread?: string;
    /**
     * Per lookup, the records the clone will write without it, the target
     * holding no record of the one they name or the clone holding it back: as
     * its results say of the run, in `lookupsLeftEmpty` and
     * `lookupsNotCarried`. Absent when there are none.
     */
    lookupsNotCarried?: Array<{ field: string; records: number }>;
    /**
     * The records the clone will not send for the one they belong to, which
     * `field` names, of the object `of`: `outside` the clone, the target
     * holding none under its id; or `notWritten`, held back itself. Not
     * counted in `recordCount`. Absent when there are none.
     */
    heldForLookups?: Array<{
      field: string;
      of: string;
      why: 'outside' | 'notWritten';
      records: number;
    }>;
    /** Why the source could not say what its records name, when it could not. */
    lookupsUnread?: string;
    /** Sample records from the source org, of those `recordCount` and `heldBack` count */
    sampleRecords: Record<string, unknown>[];
    /**
     * The lookups to objects of the clone the insert order goes by: one per
     * object of the clone a polymorphic lookup can name, and none the
     * platform fills, such as an email's task.
     */
    relationships: Array<{ field: string; referenceTo: string }>;
  }>;
  /** Topologically sorted insert order */
  insertOrder: string[];
  /**
   * The lookups the clone writes empty and fills in a second pass once the
   * record they point at is in the target: one of a cycle, whose record goes
   * in before the one it names, and one at a record of its own object, which
   * the insert writing both cannot fill. Absent when there are none.
   */
  filledAfterInsert?: CloneLookup[];
  /**
   * The objects whose records past Draft go in as drafts and get their status
   * back once every object is in: orders and contracts, which Salesforce takes
   * no other way. Absent when the clone writes none.
   */
  draftsFirst?: string[];
  /**
   * The objects of the clone with a lookup at one it does not hold, users and
   * queues aside: what a record names there is asked of the target as the
   * clone writes it, and kept, left empty, or a reason not to send the record.
   * Absent when there are none.
   */
  namesOthers?: string[];
  /**
   * The lookups between the clone's objects that the source org has and the
   * target does not: the clone leaves them out of every record, so their
   * values are not written, and its order goes by the target's lookups, as
   * the rest of the preview does. Absent when there are none.
   */
  sourceOnlyLookups?: CloneLookup[];
  /**
   * The lookups the target org requires that the source org does not have,
   * wherever they point: the clone reads no value for them, and the target
   * refuses every record of their object without one. Absent when there are
   * none.
   */
  targetOnlyRequiredLookups?: CloneLookup[];
  /**
   * The objects the target shows and does not let its user create: it refuses
   * every record of them. In the order they are written; absent when there
   * are none.
   */
  notCreateableInTarget?: string[];
}

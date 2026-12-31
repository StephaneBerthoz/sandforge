/**
 * What a clone asks its target as it writes, besides sending its rows, for
 * its gate to count: the target's clock, the dates it gave the records, the
 * picklist values its record types take, the users the rows name, what the
 * platform wrote with them, and the missing parents it copies past the gate.
 *
 * None of it was in the price: a clone of six objects said about 141 requests
 * and sent 150, nothing having gone wrong.
 */

import { SELLING_MODEL_OPTION_OBJECT } from '@sandforge/shared';
import {
  ACCOUNT,
  ACCOUNT_CONTACT_RELATION,
  ACTIVITY_OF_RELATION,
  CONTACT,
  EMAIL_MESSAGE,
  FEED_ITEM,
  OPPORTUNITY_CONTACT_ROLE,
  OPPORTUNITY_SPLIT,
  OPPORTUNITY_TEAM_MEMBER,
  STATUS_LIFECYCLES,
  isPersonAccountRow,
} from '../../core/common/platformRecords.js';
import {
  EMAIL_RELATION,
  RELATION_ADDRESS,
  emailRelationReads,
  readsOfRelations,
} from '../../core/common/emailRelations.js';
import { feedPostReads } from '../../core/common/feedPostsOfTheRun.js';
import type { RecordTypeAvailability } from '../../core/metadata/recordTypeAvailability.js';
import { RECORDS_PER_CALL } from '../dataops/RecordRemoval.js';
import type { RecordTypeMapping } from '../sync/RecordTypeMapper.js';
import { emailTaskRequestsOf, lateTieRequestsOf } from './emailTasksAtTheGate.js';
import type { FieldInfo, ForgeWriteBoundary } from './ForgeExecutor.js';
import { ownersNamed } from './ownersInTarget.js';
import { readsToTellOf } from './stages/contactsLeftOut.js';
import { heldValueReadsOf } from './stages/heldValues.js';
import { rowsAskedAbout } from './stages/platformRowsAtTheGate.js';
import { targetFieldSetsOf } from './stages/RecordCleaner.js';
import type { RecordTypePicklistReads } from './stages/RecordTypePicklists.js';
import type { RunDecisions } from './stages/RunDecisions.js';
import {
  OPPORTUNITY_OBJECT,
  PAIRED_PRODUCT_FIELD,
  QUOTE_FIELD,
  QUOTE_LINE_OBJECT,
  SYNCED_QUOTE_FIELD,
} from './stages/SyncedQuoteLines.js';
import { idsTheTargetLacks } from './stages/TargetHolds.js';

/** The objects of the run, as its gate is told them. */
type ObjectsAtTheGate = ForgeWriteBoundary['objects'];
type ObjectAtTheGate = ObjectsAtTheGate[number];

/** What the run knows as its gate is asked. */
export interface WriteAtTheGate {
  sourceOrgId: string;
  targetOrgId: string;
  config: {
    fieldExclusions: Readonly<Record<string, readonly string[]>>;
    fieldMappings: Readonly<Record<string, Readonly<Record<string, string>>>>;
    ownerMappings: Readonly<Record<string, string>>;
    recordTypeMappings?: readonly RecordTypeMapping[];
    /** `keep` asks the target for the users the rows name before it carries their ids. */
    referenceFallback?: 'nullify' | 'keep';
    /** The missing parents it copies at most. */
    maxOrphanParentExpansions: number;
    /** `auto` writes over the records the target holds, which are asked what they hold. */
    upsertMode?: 'auto' | 'off';
    /** The defaults the user set, which a row whose field is empty is given. */
    decisions?: Pick<RunDecisions, 'defaultOf'>;
  };
  /** The picklist values of the target's record types, those read so far. */
  recordTypePicklists: Pick<RecordTypePicklistReads, 'toRead'>;
  /** The target's owners, those learnt so far; absent where the run looks for none. */
  sameOwners?: { user: (sourceId: string) => unknown };
  /** What the target said it holds so far, by id. */
  targetHolds: ReadonlyMap<string, boolean>;
}

/** What the run reads, and how it asks. */
export interface AskedBeside {
  /** The describe the run holds of an object of an org. */
  describe: (orgId: string, objectApiName: string) => Promise<readonly FieldInfo[]>;
  /** The record types of an object of the target. */
  recordTypesOf: (objectApiName: string) => Promise<readonly RecordTypeAvailability[]>;
  /** Whether the names of the target's record types are still to be read, which nothing else counts. */
  namesUnread: boolean;
  /** Whether the run keeps the target's clock (`journalClock`). */
  clock: boolean;
  /** As `idsTheTargetLacks` is asked by the write. */
  outsideTheRun: (objectApiName: string) => boolean;
  readOf?: (objectApiName: string) => Pick<ReadonlySet<string>, 'has'> | undefined;
  neverCopied: (objectApiName: string) => boolean;
  objectOf?: (id: string, candidates: readonly string[]) => Promise<string | undefined>;
}

/** Beside its insert, the first parent copied of an object: its describe, its dates and its record type's picklists. */
const READS_OF_A_PARENTS_OBJECT = 3;

/** The clock is read as the run first writes and as it ends. */
export const CLOCK_READS = 2;

/**
 * Per object the platform writes records of by itself, the reads that find
 * them for a list of the rows: a team's asks for the owners of its
 * opportunities, for its users, and for the members the platform wrote.
 */
const READS_OF_THE_PLATFORMS_OWN: Readonly<Record<string, number>> = {
  [OPPORTUNITY_CONTACT_ROLE]: 1,
  [OPPORTUNITY_TEAM_MEMBER]: 3,
  [OPPORTUNITY_SPLIT]: 3,
  [QUOTE_LINE_OBJECT]: 1,
  [ACCOUNT_CONTACT_RELATION]: 1,
  [SELLING_MODEL_OPTION_OBJECT]: 1,
  ...Object.fromEntries(Object.keys(ACTIVITY_OF_RELATION).map((name) => [name, 1])),
};

/**
 * What updates so many records the platform wrote: a call per list of them,
 * what they hold read right before it, and the target's clock.
 */
function requestsToGive(records: number): number {
  return records > 0 ? 2 * listsOf(records) + 1 : 0;
}

/**
 * The quote lines the platform may have copied from the products of their
 * opportunity, which are then given the fields it left out: those paired with
 * one, under the quote an opportunity of the run syncs with. None of a run
 * whose rows are counted: it sets the quote an opportunity syncs with last.
 */
function copiedLinesOf({ rows }: ObjectAtTheGate, objects: ObjectsAtTheGate): number {
  const synced = new Set(
    objects.flatMap((object) =>
      object.objectApiName === OPPORTUNITY_OBJECT
        ? object.rows.map((row) => row[SYNCED_QUOTE_FIELD]).filter(Boolean)
        : [],
    ),
  );
  return rows.filter((row) => row[PAIRED_PRODUCT_FIELD] && synced.has(row[QUOTE_FIELD])).length;
}

/** The statements that ask for so many ids. */
function listsOf(ids: number): number {
  return Math.ceil(ids / RECORDS_PER_CALL);
}

/** The rows the run writes of an object: in hand, or counted. */
function rowsOf({ rows, counted, mayAdd = 0 }: ObjectAtTheGate): number {
  return (counted?.rows ?? rows.length) + mayAdd;
}

/**
 * The reads that tie the relations of emails, and those of their dates the
 * target refuses first: it keeps none of a relation's last change, which two
 * of the three sets of columns ask for (`WRITTEN_DATE_COLUMNS`).
 */
function emailRelationReadsOf(
  object: ObjectAtTheGate,
  objects: ObjectsAtTheGate,
  { fieldExclusions }: Pick<WriteAtTheGate['config'], 'fieldExclusions'>,
): number {
  const written = rowsOf(object);
  // Those it leaves out are asked about as those it writes.
  const asked = rowsAskedAbout(object);
  const left = (object.leftOut?.leftToThePlatform ?? []).filter(({ untied }) => untied);
  const about = written + left.reduce((sum, { rows }) => sum + rows, 0);
  const addressLeftOut = fieldExclusions[EMAIL_RELATION]?.includes(RELATION_ADDRESS) === true;
  const copied = new Set(objects.flatMap(({ rows }) => rows.map((row) => row['Id'])));
  const tying = object.counted
    ? emailRelationReads(about, addressLeftOut ? about : 0)
    : readsOfRelations(asked, copied);
  return tying + 2 * listsOf(written) + lateTieRequestsOf(objects);
}

/** The reads that find what the platform wrote with the rows of an object, and the calls that complete it. */
function platformReadsOf(
  object: ObjectAtTheGate,
  objects: ObjectsAtTheGate,
  config: Pick<WriteAtTheGate['config'], 'fieldExclusions'>,
): number {
  const { objectApiName, rows, counted, leftOut } = object;
  const written = rowsOf(object);
  if (objectApiName === ACCOUNT) {
    const persons = counted?.personAccounts ?? rows.filter(isPersonAccountRow).length;
    // Which record types of the target are of persons, then their contacts.
    return persons > 0 ? 1 + listsOf(persons) : 0;
  }
  if (objectApiName === EMAIL_MESSAGE) return emailTaskRequestsOf(objects);
  if (objectApiName === EMAIL_RELATION) return emailRelationReadsOf(object, objects, config);
  // Counted, a feed is taken for one of emails: their posts, then the emails.
  if (objectApiName === FEED_ITEM) return counted ? 2 * listsOf(written) : feedPostReads(rows);
  // Which statuses of the target are drafts.
  if (STATUS_LIFECYCLES[objectApiName] !== undefined) return written > 0 ? 1 : 0;
  const byThePlatform = leftOut?.byThePlatform ?? 0;
  const lists = listsOf(written + byThePlatform);
  if (lists === 0) return 0;
  return (
    (READS_OF_THE_PLATFORMS_OWN[objectApiName] ?? 0) * lists +
    // The split types of the target.
    (objectApiName === OPPORTUNITY_SPLIT ? 1 : 0) +
    // A role or a relation the platform wrote is given the fields it left out,
    // the relation dated by the read that found it.
    (objectApiName === ACCOUNT_CONTACT_RELATION ? listsOf(byThePlatform) : 0) +
    (objectApiName === OPPORTUNITY_CONTACT_ROLE ? requestsToGive(byThePlatform) : 0) +
    (objectApiName === QUOTE_LINE_OBJECT ? requestsToGive(copiedLinesOf(object, objects)) : 0)
  );
}

/** What the missing parents the write copies send, each inserted on its own. */
function parentRequestsOf(objects: ObjectsAtTheGate, most: number): number {
  const parents = Math.min(
    objects.reduce((sum, { parents = 0 }) => sum + parents, 0),
    most,
  );
  const names = new Set(objects.flatMap(({ mayFetch = [] }) => mayFetch));
  return parents + READS_OF_A_PARENTS_OBJECT * Math.min(names.size, parents);
}

/**
 * The last names asked of the target to tell the contacts a relation is not to
 * bring along (`ContactsLeftOut`): those copied for one, and those read by id
 * whose account the run does not write.
 */
function lastNameReadsOf(objects: ObjectsAtTheGate): number {
  const relations = objects.filter((object) => object.objectApiName === ACCOUNT_CONTACT_RELATION);
  if (relations.length === 0) return 0;
  const toCopy = relations.reduce(
    (sum, { parents = 0, mayFetch = [] }) => sum + (mayFetch.includes(CONTACT) ? parents : 0),
    0,
  );
  const rowsOfObject = (name: string): ObjectAtTheGate['rows'] =>
    objects.flatMap(({ objectApiName, rows }) => (objectApiName === name ? rows : []));
  const accounts = new Set(rowsOfObject(ACCOUNT).map((row) => row['Id']));
  const without = rowsOfObject(CONTACT).filter(({ AccountId: account }) => {
    return typeof account === 'string' && account !== '' && !accounts.has(account);
  });
  return readsToTellOf(toCopy) + listsOf(without.length);
}

/**
 * The record types of the target whose picklist values the write of an object
 * reads, and, of an upsert, what the records it finds hold where one is given.
 */
async function picklistReadsOf(
  { objectApiName, rows, counted }: ObjectAtTheGate,
  { sourceOrgId, targetOrgId, config, recordTypePicklists }: WriteAtTheGate,
  recordTypes: readonly RecordTypeAvailability[],
  describe: AskedBeside['describe'],
): Promise<number> {
  const [source, target] = await Promise.all([
    describe(sourceOrgId, objectApiName),
    describe(targetOrgId, objectApiName),
  ]);
  const { creatable, picklistFields } = targetFieldSetsOf(target, objectApiName);
  const read = new Set(source.filter((field) => field.createable).map((field) => field.name));
  const excluded = config.fieldExclusions[objectApiName] ?? [];
  const renamed = config.fieldMappings[objectApiName] ?? {};
  const held =
    config.upsertMode === 'auto'
      ? heldValueReadsOf({
          objectApiName,
          rows,
          counted: counted?.rows,
          source,
          target,
          defaultOf: (field) => config.decisions?.defaultOf(objectApiName, field),
        })
      : 0;
  const types = recordTypePicklists.toRead(
    {
      objectApiName,
      rows,
      fields: picklistFields,
      written: (field) =>
        read.has(field) &&
        creatable.has(field) &&
        !excluded.includes(field) &&
        renamed[field] === undefined,
      recordTypeMappings: config.recordTypeMappings,
      withoutRecordTypes: !target.some((field) => field.name === 'RecordTypeId'),
    },
    counted && recordTypes.map((type) => type.recordTypeId),
  );
  return types + held;
}

/** The reads that find in the target the users and the queues the rows name. */
async function ownerReadsOf(
  objects: ObjectsAtTheGate,
  { sourceOrgId, config, sameOwners, targetHolds }: WriteAtTheGate,
  { describe, outsideTheRun, readOf, neverCopied, objectOf }: AskedBeside,
): Promise<number> {
  const keep = config.referenceFallback === 'keep';
  if (!sameOwners && !keep) return 0;
  let reads = 0;
  let queues = false;
  let users = false;
  const learnt = new Set<string>();
  const known = new Map(targetHolds);
  for (const { objectApiName, rows, counted } of objects) {
    const lookups = await describe(sourceOrgId, objectApiName).catch(() => []);
    // Counted, no row says who it names: its lookups at a user do.
    const named = counted
      ? lookups.filter((field) => field.referenceTo?.includes('User')).map((field) => field.name)
      : [...ownersNamed(rows, lookups, config.ownerMappings)];
    const unknown = named.filter(
      (id) => !learnt.has(id) && (counted || sameOwners?.user(id) === undefined),
    );
    for (const id of unknown) learnt.add(id);
    const queued = unknown.filter((id) => id.startsWith('00G')).length;
    if (keep) {
      // Asked as the write asks, of a target that answers nothing.
      await idsTheTargetLacks({
        lookups: lookups.filter((field) => field.isReference),
        rows,
        ownerMappings: config.ownerMappings,
        outsideTheRun,
        readOf,
        neverCopied,
        objectOf,
        known,
        query: async () => {
          reads++;
          return [];
        },
      });
      if (counted && counted.rows > 0) reads += unknown.length > 0 ? 1 : 0;
    } else {
      reads += listsOf(unknown.length - queued);
    }
    if (!sameOwners || unknown.length === 0) continue;
    queues ||= queued > 0;
    // Those the target holds under no such id are looked for by username.
    if (unknown.length > queued) {
      reads++;
      users = true;
    }
  }
  // The ending a sandbox gives its usernames is read once, as are its queues, in two.
  return reads + (users ? 1 : 0) + (queues ? 2 : 0);
}

/**
 * The requests the write of `objects` sends the target besides their rows,
 * their lookups, their statuses and their files -- its reads, and the missing
 * parents it copies: at most, as far as the gate
 * can tell. An object whose describe cannot be read counts nothing of its
 * picklists; its write says so itself.
 */
export async function readsOfTheWrite(
  objects: ObjectsAtTheGate,
  run: WriteAtTheGate,
  asked: AskedBeside,
): Promise<number> {
  let reads = 0;
  let writes = false;
  let names = false;
  for (const object of objects) {
    reads += platformReadsOf(object, objects, run.config);
    const written = rowsOf(object);
    if (written === 0) continue;
    writes = true;
    // When the target dated them, for a removal of the run.
    reads += listsOf(written);
    const recordTypes = await asked.recordTypesOf(object.objectApiName).catch(() => []);
    // Read once a run, as the first object with one besides Master is written.
    names ||= asked.namesUnread && recordTypes.some((type) => !type.master);
    reads += await picklistReadsOf(object, run, recordTypes, asked.describe).catch(() => 0);
  }
  if (!writes) return reads;
  return (
    reads +
    parentRequestsOf(objects, run.config.maxOrphanParentExpansions) +
    lastNameReadsOf(objects) +
    (names ? 1 : 0) +
    (asked.clock ? CLOCK_READS : 0) +
    (await ownerReadsOf(objects, run, asked))
  );
}

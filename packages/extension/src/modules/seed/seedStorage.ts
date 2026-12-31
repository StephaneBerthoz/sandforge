/**
 * The data storage a seed takes, held against what the target has left before
 * the first record is written — what Forge and Autopilot hold their runs to.
 *
 * A Developer Edition has 5 MB of data storage. The first template of the
 * gallery wrote 7,601 records, about 15 MB at the 2 KB most records take: it
 * filled the org part way through, and left it with records whose children
 * were refused and a STORAGE_LIMIT_EXCEEDED on the first try. Seed read no
 * storage at all; its planned records went to Production Guard alone.
 */

import type {
  CheckpointRefusal,
  GrappeConfig,
  RunCheckpointEstimate,
  SeedTemplate,
} from '@sandforge/shared';
import {
  BYTES_PER_MB,
  PRICEBOOK_ENTRY_OBJECT,
  seedsStandardPricebook,
  seedObjectRecords,
} from '@sandforge/shared';
import {
  apiBudgetCheckOf,
  apiBudgetRefusal,
  checkpointPartOf,
  checkpointScopeStop,
  countedStorageBytes,
  formatMB,
  readApiBudget,
  readDataStorage,
  runRequestsEstimate,
  storageCheckOf,
  storageCountedOf,
  storageCountedWords,
  storageRefusal,
  type ApiBudgetCheck,
  type LimitsTransport,
  type RunRequestParts,
  type StorageCheck,
} from '../forge/ForgeRunGate.js';
import { RELATION_READS_PER_STATEMENT } from '../../core/common/directRelations.js';
import { ACCOUNT_CONTACT_RELATION, EMAIL_MESSAGE } from '../../core/common/platformRecords.js';
import { LOCK_RESENDS_NOT_COUNTED } from '../../core/engine/lockedRows.js';
import { RECORDS_PER_CALL } from '../dataops/RecordRemoval.js';
import { IDENTITY_REQUESTS } from '../../core/precheck/orgKindLive.js';
import {
  fitBudgetOf,
  roomBytesOf,
  type AutomationRoom,
  type FitBudget,
  type RoomPerRecord,
} from '../forge/fitBudget.js';
import { SEED_SLICE_LEAST, seedRunSliceOf, seedSliceOf } from './SeedOrchestrator.js';
import { PARENT_IDS_PER_QUERY } from './existingParents.js';
import { STANDARD_DUPLICATE_RULE_OBJECTS } from './seedDuplicateRules.js';
import { writtenAsPersons } from './seedRecordTypes.js';

/** Records past which a seed sends an object as a Bulk API job (`seedInsert`'s default). */
const SEED_BULK_THRESHOLD = 200;

/**
 * The query of the org's active duplicate rules a seed's insert sends once,
 * before the first insert past the Bulk API threshold
 * (`objectsUnderDuplicateRules`).
 */
const DUPLICATE_RULES_READ = 1;

/** The read of the org's object list a seed's run sends once (`seedObjectAccess`). */
const OBJECT_LIST_READ = 1;

/**
 * What the command line sends to type its target before a real run writes
 * (`typeTarget`): `Organization` read once, and once more for an org that is
 * no sandbox — a scratch org, a Developer Edition.
 */
const ORG_TYPE_READS = 2;

/**
 * The target's `/limits` as a run reads them from its gate on, at most: the
 * gate's read, its read of the daily requests alone when the storage is not
 * told, and the read of the day's emails when something may send one.
 */
const LIMITS_READS = 3;

/** The read of the org's standard price book, once a run, for a seed that points at it. */
const STANDARD_PRICEBOOK_READ = 1;

/**
 * The opportunities whose contact roles one query reads (`contactRolesOf`):
 * those the platform wrote as it took them, found before the roles go.
 */
const PLATFORM_ROLES_PER_READ = 200;

/** Accounts asked per query of the contacts the platform writes with them (`personContactsOfAccounts`). */
const PERSON_CONTACTS_PER_READ = 200;

/** The object whose records a run writes only for a Marketing User, which it reads first. */
const CAMPAIGN = 'Campaign';

/** How a seed's records reach its target, as far as what they cost it goes. */
export interface SeedWritePath {
  /**
   * Whether an active duplicate rule watches each object, as the read of the
   * target's automation said it (`duplicateRulesOf`): the insert sends such
   * an object through REST, however many its records, and any other past
   * the threshold as Bulk API jobs. An object it does not name, or every
   * object when absent, may go either way: it is priced the dearer. So is
   * an object the standard rules watch, which the insert sends through REST
   * when its own read of the rules fails (`STANDARD_DUPLICATE_RULE_OBJECTS`).
   */
  duplicateRules?: ReadonlyMap<string, boolean>;
  /**
   * The records of each insert when the run partitions the seed
   * (`seedPartitionOf`); absent, an object goes a slice at a time
   * (`seedSliceOf`).
   */
  partition?: number;
  /**
   * The records each slice of an object holds as the run cuts it, by
   * object, read from the target's describe before the gate
   * ({@link seedRunSlicesOf}): fewer than the template's rules give when the
   * org requires fields the template names no rule for, more when it drops
   * rules. An object it does not name is priced from its template's rules.
   */
  slices?: ReadonlyMap<string, number>;
  /**
   * The describes the panel's gate read to cut those slices, where nothing
   * counts what a run sends as it goes: the run reads its own again once its
   * lease is taken. The command line's are among what it sent
   * ({@link sentBefore}).
   */
  slicesRead?: number;
  /**
   * The records of an insert past which it goes as a Bulk API job, as the
   * run's insert is given it (`RobustnessConfig.bulk.threshold`): 200 when
   * absent. A panel set to 500 sends 300 records by REST; set to 100, it sends
   * 150 as a job, thirteen calls where REST takes one.
   */
  bulkThreshold?: number;
  /**
   * Whether the reads that type the target are priced again on top of what
   * was sent before the gate (`refuseProductionTarget`). The command line's
   * dry run types its org too, those reads counted among what it sent, and
   * prices them again: its estimate stands two requests above the run's.
   */
  typedFirst?: boolean;
  /**
   * The requests the command line had sent its target when its gate priced
   * the run, counted as they went (`countRequests`): what typed the org,
   * described the objects the line names, read the target's automation and
   * scoped a checkpoint. Priced as sent, whatever the records; absent, none.
   */
  sentBefore?: number;
  /**
   * The requests the panel's read of the target's automation sent just
   * before its gate (`automationReadRequests`), where nothing counts what a
   * run sends as it goes: the connections are the window's, shared by every
   * page. The command line's is among what it sent ({@link sentBefore}).
   */
  automationRead?: number;
  /**
   * The reads of how the target dates the records of other runs the seed
   * writes under (`MovedDates.readsAtMost`). Absent, none.
   */
  datesRead?: (objects: ReadonlyArray<{ rows: number }>) => number;
}

/** Whether `rules` say a duplicate rule watches `objectApiName`, whatever its case; nothing when they do not say. */
export function watchedBy(
  rules: ReadonlyMap<string, boolean> | undefined,
  objectApiName: string,
): boolean | undefined {
  if (!rules) return undefined;
  const name = objectApiName.toLowerCase();
  for (const [object, watched] of rules) if (object.toLowerCase() === name) return watched;
  return undefined;
}

/** The records of each insert of `count` records, `size` at a time: at least one, as the run sends. */
function insertsOf(count: number, size: number): number[] {
  const step = Math.max(1, Math.floor(size));
  const inserts: number[] = [];
  let from = 0;
  do {
    const n = Math.max(0, Math.min(step, count - from));
    inserts.push(n);
    from += n;
  } while (from < count);
  return inserts;
}

/**
 * The API requests a seed's writes make of its target, as its insert sends
 * them (`seedInsert`): each object a slice of up to 10,000 records at a time
 * — fewer for a wide one, as the run cuts it once the target's describe has
 * told its rules ({@link SeedWritePath.slices}), a partition each when the
 * run partitions the seed —, each slice by REST calls of its batch size up to
 * the Bulk API threshold ({@link SeedWritePath.bulkThreshold}), and past it as
 * one Bulk API job over its whole time, unless a duplicate rule watches the
 * object, which then goes by REST however many its records. Where the read of
 * the rules did not say, the dearer of the two; and for Account, Contact and
 * Lead whatever it said, which the insert sends through REST when its own read
 * of the rules fails. With a job, the query of the rules; and the calls of the
 * roles the platform writes with the opportunities.
 *
 * A job was counted five calls whatever its time, and an object a rule
 * watches as jobs: 25,000 contacts, which the insert sends in 125 REST calls,
 * were counted 15 requests. What the insert cannot know before — the rows a
 * validation rule refused, sent again without its fields; a call tried again
 * — is left out.
 */
export function seedWritesEstimate(
  template: Pick<SeedTemplate, 'objects'>,
  path: SeedWritePath = {},
): number {
  const threshold = path.bulkThreshold ?? SEED_BULK_THRESHOLD;
  let jobs = false;
  const writes = template.objects.flatMap((object) => {
    const watched = watchedBy(path.duplicateRules, object.objectApiName);
    // The read of the automation found no rule on it, but the insert reads
    // the rules again, and a read that fails sends what the standard rules
    // watch through REST: 25,000 contacts went in 125 calls, priced as the
    // 121 of three jobs.
    const goesAsJobs =
      watched === false && !STANDARD_DUPLICATE_RULE_OBJECTS.has(object.objectApiName);
    const slice = path.partition ?? path.slices?.get(object.objectApiName) ?? seedSliceOf(object);
    return insertsOf(object.recordCount, slice).map((records) => {
      const rest = runRequestsEstimate([{ rows: records, perCall: object.batchSize }]);
      if (records <= threshold) return rest;
      jobs = true;
      if (watched === true) return rest;
      const job = runRequestsEstimate([{ rows: records, bulk: true }]);
      return goesAsJobs ? job : Math.max(job, rest);
    });
  });
  return (
    writes.reduce((sum, calls) => sum + calls, 0) +
    (jobs ? DUPLICATE_RULES_READ : 0) +
    platformRoleRequests(template)
  );
}

/**
 * The API requests a seed's run makes of its target: its writes
 * ({@link seedWritesEstimate}), what it reads of the target as it writes
 * them ({@link seedRunReads}), and of the records of other runs it writes
 * under ({@link SeedWritePath.datesRead}). What the gate holds the run to, and
 * a fit.
 */
export function seedRequestsEstimate(
  template: Pick<SeedTemplate, 'objects' | 'relations'>,
  path: SeedWritePath = {},
): number {
  const rows = template.objects.map(({ recordCount }) => ({ rows: recordCount }));
  return (
    seedWritesEstimate(template, path) +
    seedRunReads(template, path) +
    (path.datesRead?.(rows) ?? 0)
  );
}

/**
 * What a seed's run reads of its target as it writes, at most, each read one
 * of its daily requests: the org's object list, once (`seedObjectAccess`);
 * each object's describe, once (`describedFieldsOf`), for the fields it
 * takes; who the run writes as, for the sweep of its removal (`keepRunUser`);
 * with a campaign, who again, and the Marketing User box of that user; the
 * parents of each relation, a page of 2,000 of those the org holds already,
 * a query of 200 of those named by id; the standard price book, for a seed
 * that points at it; from the command line, what the target is
 * ({@link SeedWritePath.typedFirst}); the target's limits, from the gate on;
 * what the command line sent before its gate ({@link SeedWritePath.sentBefore});
 * the panel's read of the target's automation ({@link SeedWritePath.automationRead});
 * and the describes its gate cut the slices by ({@link SeedWritePath.slicesRead}).
 *
 * Asked live, a seed of 600 contacts under the standard duplicate rule took
 * six requests more than its dry run, and was counted four, the three calls
 * of its records and the query of the rules: the reads that typed the org
 * before it wrote, and who it writes as, were counted nowhere, nor were the
 * object list and the describes each run reads as it writes. Counted call
 * by call, the same seed then sent sixteen and was priced ten: seven reads
 * before its gate — what the org is, the contact's describe for its fields,
 * five of the target's automation — and the gate's own read of its limits
 * were priced nowhere.
 */
export function seedRunReads(
  template: Pick<SeedTemplate, 'objects' | 'relations'>,
  path: Pick<SeedWritePath, 'typedFirst' | 'sentBefore' | 'automationRead' | 'slicesRead'> = {},
): number {
  const names = new Set(template.objects.map((object) => object.objectApiName));
  const pricebook = template.objects.some((object) =>
    object.fieldRules.some((rule) => seedsStandardPricebook(rule, names)),
  );
  const parents = (template.relations ?? []).reduce((sum, { parents: from }) => {
    if (from.kind === 'existing')
      return sum + runRequestsEstimate([{ rows: 0, readRows: from.limit }]);
    if (from.kind === 'records') return sum + Math.ceil(from.ids.length / PARENT_IDS_PER_QUERY);
    return sum;
  }, 0);
  return (
    OBJECT_LIST_READ +
    names.size +
    IDENTITY_REQUESTS +
    (names.has(CAMPAIGN) ? IDENTITY_REQUESTS + 1 : 0) +
    parents +
    (pricebook ? STANDARD_PRICEBOOK_READ : 0) +
    (path.typedFirst ? ORG_TYPE_READS : 0) +
    LIMITS_READS +
    Math.max(0, path.sentBefore ?? 0) +
    Math.max(0, path.automationRead ?? 0) +
    Math.max(0, path.slicesRead ?? 0)
  );
}

/**
 * The records each slice of a seed's objects holds as its run cuts them
 * (`seedRunSliceOf`), from the target's describe of each, read before the
 * gate: what {@link SeedWritePath.slices} prices the inserts by. Only an
 * object of more records than the least slice is described, the rest going
 * in one insert whatever their rules; none when the run partitions the seed,
 * each partition then its own insert. Of an object given twice, the least of
 * its entries' slices: priced by it, its inserts are never fewer than sent.
 *
 * @param describe - The fields the org lets a seed set and those it requires,
 *   as the run's orchestrator is given them, from describes of the gate's own.
 */
export async function seedRunSlicesOf(
  template: Pick<SeedTemplate, 'objects' | 'relations'>,
  describe: Parameters<typeof seedRunSliceOf>[2],
  partition?: number,
): Promise<ReadonlyMap<string, number>> {
  const slices = new Map<string, number>();
  if (partition !== undefined) return slices;
  for (const object of template.objects) {
    if (object.recordCount <= SEED_SLICE_LEAST) continue;
    const slice = await seedRunSliceOf(object, template.relations, describe);
    const known = slices.get(object.objectApiName) ?? slice;
    slices.set(object.objectApiName, Math.min(known, slice));
  }
  return slices;
}

/**
 * The records each insert of a seed holds when the run partitions it, as the
 * orchestrator decides (`shouldActivateGrappe`): the setting on, and the
 * seed's records at its threshold or more. Nothing otherwise.
 */
export function seedPartitionOf(
  grappe: Pick<GrappeConfig, 'enabled' | 'autoActivateThreshold' | 'grappeSize'> | undefined,
  template: Pick<SeedTemplate, 'objects'>,
): number | undefined {
  if (!grappe?.enabled) return undefined;
  const total = template.objects.reduce((sum, object) => sum + object.recordCount, 0);
  return total >= grappe.autoActivateThreshold ? grappe.grappeSize : undefined;
}

/**
 * The API requests an import's writes make of its target, as the writer of
 * the CSV import and of the clone sends them (`BulkDataWriter`): an object of
 * no more than `threshold` records by REST calls of `perCall`; past it, one
 * Bulk API job over its whole time, however many its records — more than
 * 10,000 are read into the one job a chunk at a time —, and the rows a
 * duplicate rule refused in it sent again by REST, 200 a call. Every row of
 * an object a rule watches may be refused so, and is counted again; so is
 * every row of one the read of the rules did not say of.
 *
 * The clone priced its records as REST calls: 600 rows, one job of thirteen
 * calls, were counted three. The CSV import priced its rows as jobs of 10,000
 * at five calls each: 25,000 rows, one job of sixty-two, were counted fifteen.
 *
 * An object may say its own `perCall`, as each of a sync's says its batch
 * size; and that it `deletes`: the writer sends nothing of a delete again,
 * a duplicate rule refusing no delete.
 *
 * Emails that name their task go by REST whatever their number
 * (`nameTheirTasks`), which only their rows say: counted by the dearer way.
 */
export function importRequestsEstimate(
  objects: ReadonlyArray<{
    objectApiName: string;
    rows: number;
    perCall?: number;
    deletes?: boolean;
  }>,
  path: { threshold: number; perCall?: number; duplicateRules?: ReadonlyMap<string, boolean> },
): number {
  return objects.reduce((sum, { objectApiName, rows, perCall, deletes }) => {
    if (rows <= path.threshold) {
      return sum + runRequestsEstimate([{ rows, perCall: perCall ?? path.perCall }]);
    }
    const refusedAgain =
      deletes === true || watchedBy(path.duplicateRules, objectApiName) === false ? 0 : rows;
    const asAJob = runRequestsEstimate([{ rows, bulk: true }, { rows: refusedAgain }]);
    const byRest =
      objectApiName === EMAIL_MESSAGE && deletes !== true ? runRequestsEstimate([{ rows }]) : 0;
    return sum + Math.max(asAJob, byRest);
  }, 0);
}

/**
 * What the CSV import and the clone from an org send their target besides
 * their records, from their gate on, at most: its limits, which the gate
 * reads ({@link LIMITS_READS}); who the run writes as, for its removal's
 * sweep (`keepRunUser`, {@link IDENTITY_REQUESTS}); for the
 * clone, each object's describe, read again as it writes (`describes`); and
 * the read of the target's automation each sends just before its gate
 * (`automation`, `automationReadRequests`).
 *
 * A seed's price counted who it writes as and the describes it reads as it
 * writes; the two that write through the import's writer priced their
 * records alone, and neither the gate's read nor who the run writes as was
 * counted anywhere. Sync writes through the same writer, and reads the
 * same of its target from its gate on.
 */
export function importRunReads(describes = 0, automation = 0): number {
  return LIMITS_READS + IDENTITY_REQUESTS + Math.max(0, describes) + Math.max(0, automation);
}

/** The records of an object among `objects`, 0 where it is not one of them. */
function rowsOf(
  objects: ReadonlyArray<{ objectApiName: string; rows: number }>,
  name: string,
): number {
  return objects.find((object) => object.objectApiName === name)?.rows ?? 0;
}

/**
 * What a run asks its target and sends it for the records it writes to again
 * once they are in: of orders and contracts, the statuses of the target and an
 * update each; of the roles the platform writes with opportunities, and of the
 * relations it makes with contacts, their read and an update, any of those
 * the run holds being one at most; and what each update is held to, a read of
 * its records and the target's clock once (`readsBeforeUpdates`).
 *
 * @param path - What {@link importRequestsEstimate} takes.
 * @param others - The other updates of its records it makes, whose reads count here: a second pass.
 */
export function givenOnceInEstimate(
  objects: ReadonlyArray<{ objectApiName: string; rows: number }>,
  path: Parameters<typeof importRequestsEstimate>[1],
  others: ReadonlyArray<{ rows: number }> = [],
): number {
  const roles = {
    objectApiName: 'OpportunityContactRole',
    rows: Math.min(rowsOf(objects, 'Opportunity'), rowsOf(objects, 'OpportunityContactRole')),
  };
  const relations = {
    objectApiName: ACCOUNT_CONTACT_RELATION,
    rows: rowsOf(objects, ACCOUNT_CONTACT_RELATION),
  };
  const drafts = objects.filter((object) => object.rows > 0 && startsAsDraft(object.objectApiName));
  const heldFirst = readsBeforeUpdates([roles, ...drafts, ...others]);
  return (
    heldFirst +
    (relations.rows > 0 && heldFirst === 0 ? 1 : 0) +
    drafts.length +
    Math.ceil(roles.rows / PLATFORM_ROLES_PER_READ) +
    Math.ceil(relations.rows / RELATION_READS_PER_STATEMENT) +
    importRequestsEstimate(
      [...drafts, roles, relations].filter(({ rows }) => rows > 0),
      path,
    )
  );
}

/**
 * The API requests a clone from an org makes of its target, as it sends
 * them: its records as an import's ({@link importRequestsEstimate}); the
 * roles the platform writes with the opportunities it creates, read 200
 * opportunities a query and given the source's fields by the same writer,
 * as many as there are opportunities and roles to link; the contacts the
 * platform writes with person accounts, read 200 accounts a query where both
 * orgs hold them (`personAccounts`); the relations the target makes with
 * the contacts, read 200 contacts a query and given the source's fields, any
 * relation being one of them at most; the orders and contracts written as
 * drafts and given their status at the end (`startsAsDraft`), a read of the
 * target's statuses and an update of each record; its second pass,
 * an update of each record of an object written without a lookup the order
 * writes after it (`secondPass`), 200 a call (`fillOwedLookups`); what those
 * the update of a role, a relation, a status or a lookup goes to hold right
 * before it, a read each 200, and once the target's clock (`OwnRecords`); the
 * target's currencies, read where both orgs hold several (`currencies`), and
 * its standard price book (`pricebooks`), the standard prices going in calls
 * of their own before the others; the records outside the clone its own name,
 * asked 200 ids a query, counted as one a record (`namesOthers`); and what it
 * reads of the target as it writes them ({@link importRunReads}).
 *
 * Its records alone were counted: a clone of 600 accounts whose parent
 * account goes in on the second pass sends three updates more than them.
 */
export function cloneRequestsEstimate(
  objects: ReadonlyArray<{ objectApiName: string; rows: number }>,
  path: Parameters<typeof importRequestsEstimate>[1] & {
    secondPass?: ReadonlySet<string>;
    /** Whether both orgs hold person accounts. */
    personAccounts?: boolean;
    /** Whether both orgs give an object of the clone a currency. */
    currencies?: boolean;
    /** Whether an object of the clone is, or names, a price book. */
    pricebooks?: boolean;
    /** The objects whose records may name one outside the clone, which the target is asked for. */
    namesOthers?: ReadonlySet<string>;
    /** What the read of the target's automation sent just before the gate (`automationReadRequests`). */
    automationRead?: number;
  },
): number {
  const rows = (name: string): number => rowsOf(objects, name);
  const secondPass = objects
    .filter(({ objectApiName }) => path.secondPass?.has(objectApiName) === true)
    .map(({ rows: owing }) => ({ rows: owing }));
  const prices = rows(PRICEBOOK_ENTRY_OBJECT);
  return (
    importRequestsEstimate(objects, path) +
    givenOnceInEstimate(objects, path, secondPass) +
    (path.personAccounts === true ? Math.ceil(rows('Contact') / PERSON_CONTACTS_PER_READ) : 0) +
    // The tasks the target writes of its emails, read and given the source's fields.
    emailTaskRequestsOfThePlan(objects) +
    runRequestsEstimate(secondPass) +
    (path.currencies === true ? CURRENCY_REQUESTS_MOST : 0) +
    (path.pricebooks === true ? STANDARD_PRICEBOOK_READ : 0) +
    objects
      .filter(({ objectApiName }) => path.namesOthers?.has(objectApiName) === true)
      .reduce((sum, { rows: naming }) => sum + Math.ceil(naming / RECORDS_PER_CALL), 0) +
    // In two writes, each a job past the threshold, one call more under it.
    (prices > path.threshold
      ? importRequestsEstimate([{ objectApiName: PRICEBOOK_ENTRY_OBJECT, rows: prices }], path)
      : Math.min(prices, 1)) +
    importRunReads(objects.length, path.automationRead)
  );
}

/**
 * The requests a clone may send past its records' own at most, each a record
 * a duplicate rule refused, sent again on its own to learn the one it matched
 * (`rowsSentAlone.ts`): two hundred records of each object a rule watches, or
 * that the read of the rules did not say of. That read does not say which
 * rules block: one that only alerts refuses nothing, and is counted.
 */
export function cloneRuledRequests(
  objects: ReadonlyArray<{ objectApiName: string; rows: number }>,
  duplicateRules: ReadonlyMap<string, boolean> | undefined,
): number {
  const watched = objects.filter(
    ({ objectApiName }) => watchedBy(duplicateRules, objectApiName) !== false,
  );
  return requestsForRuledRows(watched, new Set(watched.map((object) => object.objectApiName)));
}

/**
 * The calls a seed of opportunities and contact roles makes besides their
 * inserts, for the role the platform writes with each opportunity it inserts
 * with a contact (`SeedPlatformRoles`): a read of the roles of two hundred
 * opportunities, and an update of two hundred of the roles linked to the
 * platform's, after a read of what those hold by then. A read and an update
 * as well for its relations of contacts with accounts
 * (`SeedDirectRelations`); and once the target's clock, which both are held
 * to. Counted as though every one were linked, and inserted all the same:
 * too high by what is linked, never too low.
 */
function platformRoleRequests(template: Pick<SeedTemplate, 'objects'>): number {
  const counts = seedObjectRecords(template.objects);
  const count = (name: string): number =>
    counts.find((object) => object.objectApiName === name)?.recordCount ?? 0;
  const roles = { rows: Math.min(count('OpportunityContactRole'), count('Opportunity')) };
  const relations = { rows: count(ACCOUNT_CONTACT_RELATION) };
  const beforeRoles = readsBeforeUpdates([roles]);
  const clock = relations.rows > 0 && beforeRoles === 0 ? 1 : 0;
  return (
    runRequestsEstimate([roles, roles, relations, relations].filter(({ rows }) => rows > 0)) +
    beforeRoles +
    clock
  );
}
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { readsBeforeUpdates } from '../../core/common/fillWhereLeft.js';
import { CURRENCY_REQUESTS_MOST } from '../../core/common/recordCurrencies.js';
import { requestsForRuledRows } from '../../core/common/rowsSentAlone.js';
import { startsAsDraft } from './cloneDraftStatuses.js';
import { emailTaskRequestsOfThePlan } from '../forge/emailTasksAtTheGate.js';

/**
 * The storage a seed's records take once written, by the sizes Salesforce
 * documents: each object's record count — the most a relation writes, as the
 * guard counts it — at 2 KB a record, 4 KB a person account, 8 KB a campaign,
 * 1 KB a campaign member, 4 KB an article.
 *
 * @param personObjects - The objects written as person accounts.
 */
export function seedStorageBytes(
  template: Pick<SeedTemplate, 'objects'>,
  personObjects: readonly string[],
): number {
  return template.objects.reduce((sum, object) => sum + entryBytes(object, personObjects), 0);
}

/** The storage the records of one entry of a seed take. */
function entryBytes(
  object: SeedTemplate['objects'][number],
  personObjects: readonly string[],
): number {
  const { objectApiName, recordCount: rows } = object;
  const persons = writtenAsPersons(personObjects, objectApiName, object);
  return countedStorageBytes(objectApiName, { rows, personAccounts: persons ? rows : 0 });
}

/**
 * What a seed's gate weighs a record of each object at, in bytes, as
 * {@link seedStorageBytes} weighs them: a person account at 4 KB, and an
 * account of a seed that writes both kinds at what they come to together.
 * What its end is weighed by for the storage gates after it (`noteStorageBegun`).
 *
 * @param personObjects - The objects written as person accounts.
 */
export function seedRowBytes(
  template: Pick<SeedTemplate, 'objects'>,
  personObjects: readonly string[],
): Record<string, number> {
  return Object.fromEntries(
    seedObjectRecords(template.objects)
      .filter((object) => object.recordCount > 0)
      .map(({ objectApiName, recordCount }) => {
        const objects = template.objects.filter((o) => o.objectApiName === objectApiName);
        return [objectApiName, seedStorageBytes({ objects }, personObjects) / recordCount];
      }),
  );
}

/**
 * A flow of the target that creates records under a seed's, whose start
 * condition requires fields of them filled: the fields the seed leaves empty,
 * and so what of it is counted — nothing when the seed leaves them empty on
 * every record and nothing else that runs may fill them (`leftEmpty`); at
 * most what it creates when something else may fill them first
 * (`automationMayFill`), or the seed may leave them empty on some records
 * only, or the org give them a default (`mayBeLeftEmpty`).
 */
export interface SeedFlowStart {
  objectApiName: string;
  /** The flow's label. */
  name: string;
  fields: string[];
  why: 'leftEmpty' | 'automationMayFill' | 'mayBeLeftEmpty';
}

/**
 * What a seed's records take against what its target has left: with, of what
 * the target's automation creates under them, the part a flow creates whose
 * start condition the records may not meet (`automationAtMostMB`), which the
 * gate never refuses for, and the flows whose start condition the seed's
 * records do not, or may not, meet.
 */
export type SeedStorageCheck = StorageCheck & {
  automationAtMostMB?: number;
  automationStarts?: SeedFlowStart[];
};

/** What the seed takes against what the target has left, and why it cannot run when it cannot. */
export interface SeedStorageGate {
  check: SeedStorageCheck;
  /**
   * What the gate weighed a record of each object at, in bytes
   * ({@link seedRowBytes}): what the seed's end is weighed by.
   */
  rowBytes?: Record<string, number>;
  /**
   * Its calls against the daily API requests the target has left, read from
   * the same `/limits`, or on their own when the storage could not be read:
   * those of the checkpoint it takes first among them.
   */
  api: ApiBudgetCheck;
  /**
   * Why nothing is written: the checkpoint it takes first was refused, or
   * the records take more than the target has left of its storage, or of
   * today's API requests (`refusedFor`).
   */
  refusal?: string;
  refusedFor?: 'checkpoint' | 'storage' | 'apiRequests';
  /**
   * The refusal the checkpoint's scope met, by its code — `DISK` where this
   * machine has no room for it, `NOTHING_HELD`, another run writing… — for
   * the run's record to keep beside its own. Set with `refusedFor: 'checkpoint'`.
   */
  checkpointRefusal?: CheckpointRefusal;
}

/**
 * The data storage a seed's records take against what its target has left,
 * as `sandforge seed` and a pipeline's dry run say it before the first write:
 * and of it, what the target's automation that still runs creates under them,
 * which the gate counts with them.
 */
export function seedStorageWords(check: SeedStorageCheck, target: string): string {
  const starts = check.automationStarts ?? [];
  const mayNotStart = starts.filter((start) => start.why !== 'leftEmpty');
  const atMost =
    check.automationAtMostMB !== undefined && check.automationAtMostMB > 0 && mayNotStart.length > 0
      ? ` (${formatMB(check.automationAtMostMB)} MB of it at most: ` +
        `${mayNotStart.map((start) => `${flowOf(start)} ${startWords(start)}`).join('; ')})`
      : '';
  const taken =
    `data storage: about ${formatMB(check.estimateMB)} MB to write` +
    (check.automationMB !== undefined && check.automationMB > 0
      ? `, about ${formatMB(check.automationMB)} MB of it for what the target's automation ` +
        `creates under them${atMost}`
      : '');
  const startsForNone = starts
    .filter((start) => start.why === 'leftEmpty')
    .map((start) => `; nothing counted for ${flowOf(start)}: it ${startWords(start)}`)
    .join('');
  if (check.verdict === 'unread') {
    return `${taken}; what ${target} has left could not be read (${check.unread})${startsForNone}`;
  }
  return (
    `${taken}, ${target} has ${check.remainingMB} MB left of ${check.maxMB} MB` +
    storageCountedWords(storageCountedOf(check), target) +
    (check.verdict === 'near' ? ': close to what it has left' : '') +
    startsForNone
  );
}

/** A flow of the target, as the line names it: "Follow Up on Contact". */
function flowOf(start: SeedFlowStart): string {
  return `${start.name} on ${start.objectApiName}`;
}

/**
 * Why a flow's start condition a seed's records may not meet, in a clause:
 * "starts only on a record whose AccountId is filled, which the seed leaves
 * empty".
 */
function startWords(start: SeedFlowStart): string {
  const why =
    start.why === 'leftEmpty'
      ? 'which the seed leaves empty'
      : start.why === 'automationMayFill'
        ? "which the seed leaves empty and the target's automation may fill first"
        : 'which the seed may leave empty';
  return (
    `starts only on a record whose ${start.fields.join(' and ')} ` +
    `${start.fields.length === 1 ? 'is' : 'are'} filled, ${why}`
  );
}

/**
 * The code a seed refused for the data storage it takes is answered with: in
 * the panel, and in the command's line and summary.
 */
export const SEED_STORAGE_EXCEEDED = 'SEED_STORAGE_EXCEEDED';

/**
 * Hold a seed to the data storage its target has left: refused past it, let
 * through otherwise. A target that does not say what it has left — the user
 * may not read its limits — lets the seed through, its check `unread`, for
 * the caller to say so.
 *
 * Asked to take a checkpoint first, the seed is refused for the refusal its
 * scope met at the gate before anything else — the disk of this machine
 * among them, which the port of the checkpoints reads before anything of the
 * org is: a take that fills it fails and keeps nothing, after minutes of
 * reads — and the checkpoint's requests are counted with the seed's.
 *
 * @param target - The org, as the refusal names it.
 * @param checkpoint - What the checkpoint the seed takes first would hold and
 *   cost, as the port of the checkpoints scoped it; absent when not asked.
 * @param beside - The requests its read of whether the target delivers its
 *   emails sent (`deliverabilityPartOf`), those the lease of its mute sends
 *   (`mutePartOf`), and the read of what the target's automation did as the
 *   run ends (`observePartOf`), counted with the seed's.
 * @param path - How its records reach the target, as its requests are
 *   priced: the duplicate rules read with the target's automation, the
 *   partitions of the run, its Bulk API threshold, whether it types the org
 *   first (`seedRequestsEstimate`).
 * @param room - What the target's automation that still runs creates under
 *   one record of each object, the mute's plan holding (`seedRoomOf`):
 *   counted with the records, as the seed's fit and a clone's gate count
 *   it. Weighed alone, 1,500 accounts went through into an org with 5 MB
 *   left whose flow opens a task under each: 5.86 MB in all. What a flow
 *   creates whose start condition the records may not meet (`atMost`) is
 *   counted and said, and refuses nothing: past what the target has left
 *   with it alone, the seed is let through, close to what it has left. A
 *   flow none of them starts was left out of the room before.
 */
export async function seedStorageGate(
  transport: LimitsTransport,
  template: Pick<SeedTemplate, 'objects' | 'relations'>,
  personObjects: readonly string[],
  target: string,
  checkpoint?: RunCheckpointEstimate,
  beside: Pick<RunRequestParts, 'deliverability' | 'mute' | 'observe'> = {},
  path: SeedWritePath = {},
  room: Pick<AutomationRoom, 'perRecord'> & {
    atMost?: RoomPerRecord[];
    starts?: SeedFlowStart[];
  } = { perRecord: [] },
): Promise<SeedStorageGate> {
  const plan = { storageBytes: seedStorageBytes(template, personObjects) };
  let storage: Awaited<ReturnType<typeof readDataStorage>> | { unread: string };
  try {
    storage = await readDataStorage(transport);
  } catch (err: unknown) {
    storage = { unread: extractErrorMessage(err) };
  }
  // Under each record as many times as the run writes it so, as a fit counts it.
  const counts = new Map(
    seedObjectRecords(template.objects).map((o) => [o.objectApiName, o.recordCount]),
  );
  const kept = (objectApiName: string): number => counts.get(objectApiName) ?? 0;
  const roomBytes = roomBytesOf(room, kept);
  const atMostBytes = room.atMost ? roomBytesOf({ perRecord: room.atMost }, kept) : 0;
  const counted = storageCheckOf(plan, storage, roomBytes);
  // Refused only for what the records and the flows that start for them
  // take: past what is left with the rest alone, the seed is close to it.
  const held: StorageCheck =
    counted.verdict === 'exceeds' &&
    atMostBytes > 0 &&
    storageCheckOf(plan, storage, roomBytes - atMostBytes).verdict !== 'exceeds'
      ? { ...counted, verdict: 'near' }
      : counted;
  const check: SeedStorageCheck = {
    ...held,
    ...(atMostBytes > 0 ? { automationAtMostMB: atMostBytes / BYTES_PER_MB } : {}),
    ...(room.starts && room.starts.length > 0 ? { automationStarts: room.starts } : {}),
  };
  const rowBytes = seedRowBytes(template, personObjects);
  // The daily requests on their own when the storage could not be read, as
  // Sync reads them: a Standard User's `/limits` list them and not the
  // storage, and the seed took both for unread, refused past neither.
  const budget =
    'unread' in storage
      ? await readApiBudget(transport).catch((err: unknown) => ({
          unread: extractErrorMessage(err),
        }))
      : storage.dailyApiRequests;
  const api = apiBudgetCheckOf(
    {
      run: seedRequestsEstimate(template, path),
      ...checkpointPartOf(checkpoint),
      ...beside,
    },
    budget,
  );
  const refused = checkpointScopeStop(checkpoint);
  if (refused) {
    return {
      check,
      api,
      rowBytes,
      refusal: refused.message,
      refusedFor: 'checkpoint',
      checkpointRefusal: refused.refusal,
    };
  }
  const refusal = storageRefusal(check, target);
  if (refusal) {
    return {
      check,
      api,
      rowBytes,
      refusal: `${refusal} Nothing was written.`,
      refusedFor: 'storage',
    };
  }
  // The insert sends again the rows the target refuses for a lock, which no
  // estimate made before the write counts: said, as Sync's gate says it.
  const overBudget = apiBudgetRefusal(api, target, LOCK_RESENDS_NOT_COUNTED);
  return overBudget
    ? { check, api, rowBytes, refusal: overBudget, refusedFor: 'apiRequests' }
    : { check, api, rowBytes };
}

/**
 * The budget a fit of the seed is held to, from what its gate read of the
 * target — the data storage and the daily API requests of one `/limits` —
 * so the counts a refusal proposes cost no read more. The requests of the
 * checkpoint taken first are counted beside the seed's own, which the fit
 * leaves room for: it scales the seed's records, not the checkpoint.
 *
 * @param withinMB - The most MB asked of the fit (`--fit-within`), beside what the target has left.
 * @returns Nothing to fit to when the target would not say its storage.
 */
export function seedFitBudgetOf(
  gate: Pick<SeedStorageGate, 'check' | 'api'>,
  withinMB?: number,
): FitBudget | { unread: string } {
  const { check, api } = gate;
  const parts: Partial<RunRequestParts> = api.parts ?? {};
  const others = {
    checkpoint: parts.checkpoint ?? 0,
    mute: parts.mute ?? 0,
    readBack: parts.readBack ?? 0,
    deliverability: parts.deliverability ?? 0,
    fit: parts.fit ?? 0,
  };
  return fitBudgetOf({
    storage:
      check.verdict === 'unread'
        ? { unread: check.unread }
        : {
            maxMB: check.maxMB,
            remainingMB: check.remainingMB,
            ...(check.uncountedWrites ? { uncountedWrites: check.uncountedWrites } : {}),
          },
    ...(withinMB !== undefined ? { withinMB } : {}),
    api:
      api.verdict === 'unread'
        ? { unread: api.unread }
        : { max: api.max, remaining: api.remaining },
    otherRequests: others,
  });
}

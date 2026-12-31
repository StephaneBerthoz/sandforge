/**
 * What a Sync run is held to before it writes: the records it writes, counted
 * object by object under each filter before anything is read, against
 * `sandforge.safety.confirmAboveRecords`, the data storage the target has
 * left, the daily emails the target's automation sends as they go in, and
 * whether the target delivers them — Forge's write gate (`ForgeRunGate`), as
 * Seed and Autopilot hold their runs.
 *
 * Sync was the one path between two orgs that checked nothing before it
 * wrote: Production Guard was judged on an unknown count, and a Developer
 * Edition — a development org, which the guard never asks about — is not
 * one it refuses. A Quick Sync of 3 000 contacts into one, with 5 MB of data
 * storage and fifteen single emails a day, met both limits part way through,
 * its records refused one by one after a partial write; Forge, Seed and
 * Autopilot would have refused it before writing anything.
 *
 * Kept apart from the orchestrator, so the bridge and the command line read
 * it without loading the sync engine.
 */

import type {
  CheckpointRefusal,
  ForgeAutomationWrite,
  ForgeEmailLimit,
  ForgeTargetAutomation,
  MutedAutomation,
  MutePlan,
  ReadAs,
  RunCheckpointEstimate,
  RunCheckpointTaken,
  StillRunning,
  SyncLeftToThePlatform,
  SyncLinkedToCopies,
  SyncOperation,
  SyncGoneAlong,
  SyncUnwritableReason,
  SyncSimulationResult,
  SyncWriteCheck,
} from '@sandforge/shared';
import { FILLED_PER_CALL } from '../../core/common/fillWhereLeft.js';
import { HELD_AT_MOST } from '../../core/common/ownRecords.js';
import {
  emailSendersOf,
  productionEndpointsToSay,
  SF_LIMITS,
  stillRunningOf,
} from '@sandforge/shared';
import type { BeforeRunTake } from '../checkpoint/beforeRunCheckpoint.js';
import { beforeRunFailedWords } from '../checkpoint/beforeRunCheckpoint.js';
import type { ForgeWriteGateAnswer } from '../forge/ForgeExecutor.js';
import type { StagingStopCode } from '../checkpoint/stagingQuestion.js';
import {
  isMuteRefusedError,
  mutePartOf,
  type HeldMute,
  type MuteRefusalCode,
  type RunMute,
} from '../forge/AutomationMuteLease.js';
import type {
  RunConfirmationAnswer,
  SafetyTier,
  WriteConfirmation,
} from '../../core/precheck/ProductionGuard.js';
import { largeVolumeThreshold } from '../../core/precheck/ProductionGuard.js';
import { requestsForRuledRows } from '../../core/common/rowsSentAlone.js';
import { CURRENCY_REQUESTS_MOST } from '../../core/common/recordCurrencies.js';
import {
  API_BUDGET_EXCEEDED,
  CHECKPOINT_REFUSED,
  apiBudgetCheckOf,
  apiBudgetRefusal,
  automationReadRequests,
  checkpointPartOf,
  checkpointScopeStop,
  confirmationApiOf,
  confirmationStorageOf,
  countedTargetEmails,
  deliverabilityAfterLeaseStop,
  deliverabilityPartOf,
  emailRefusal,
  formatMB,
  overEmailOf,
  rowBytesOf,
  storageCheckOf,
  storageCountedOf,
  storageCountedWords,
  takeCheckpointFirst,
  unreadEmailOf,
  writePlanOf,
  type ApiBudget,
  type ApiBudgetCheck,
  type DataStorage,
  type EmailCheck,
  type EMAILS_NOT_ACCEPTED,
  type EmailLimit,
  type StorageCheck,
  type WritePlan,
} from '../forge/ForgeRunGate.js';
import { emailsRefusalWords, runEmailsSaidOf, type RunEmailsSaid } from '../forge/runEmailsSaid.js';
import { duplicateRulesOf } from '../seed/seedDuplicateRules.js';
import { importRequestsEstimate, importRunReads, watchedBy } from '../seed/seedStorage.js';
import {
  ID_KEY_CHARACTERS,
  overwriteReadsOf,
  textKeyCharacters,
  type OverwriteKeyShape,
} from './syncOverwrites.js';
import { LOCK_RESENDS_NOT_COUNTED } from '../../core/engine/lockedRows.js';
import { readAsSaid } from '../../core/metadata/readAs.js';
import { targetByKeyRequests } from './targetByKey.js';
import { lookupStatementsAllowed } from './lookupsNotHeld.js';
import { createOnlyReadsFor } from './createOnlyKept.js';
import {
  ACCOUNT,
  ACCOUNT_CONTACT_RELATION,
  EMAIL_MESSAGE,
  TASK,
} from '../../core/common/platformRecords.js';
import { PRODUCTS_PER_QUERY } from '../../core/common/recordsHeldByKey.js';
import { RELATION_READS_PER_STATEMENT } from './directRelations.js';
import { PERSON_CONTACT_READS_PER_STATEMENT } from './personContacts.js';
import { EMAIL_RELATION, emailRelationReads } from '../../core/common/emailRelations.js';
import { leftOutOfTheQuestion } from './rowsNotSentAtTheGate.js';
import { emailTaskCallsOf, emailTaskRequestsOf } from './syncEmailTasks.js';
import { lateTieRequests } from '../forge/emailTasksAtTheGate.js';
import type { SyncHeldBackObject } from './syncHeldBack.js';
import {
  heldPlanOf,
  runEmailsOf,
  type DeliverabilityRead,
  type RunEmails,
  type RunEmailsInput,
} from '../forge/targetDeliverability.js';

/** One object of a run, as counted before its first write. */
export interface SyncCountedObject {
  objectApiName: string;
  operation: SyncOperation;
  /** The records the run writes of it: those its filter reads, less those it leaves as they are. */
  rows: number;
  /** Of an account's or a contact's rows, those of person accounts: sized as Salesforce counts them. */
  personAccounts?: number;
  /**
   * The records of each REST call its write sends (`SyncObjectConfig.batchSize`):
   * what its requests are priced by under the Bulk API threshold. 200 when absent.
   */
  batchSize?: number;
  /**
   * What the keeper of what the run writes over names its records by, as
   * the target's describe says the key and the fields it may write
   * (`syncOverwriteKeeper`): what its reads before each call are priced by.
   * Absent, an id, or for an upsert a key of 255 characters, in statements
   * of a quarter of the records.
   */
  overwriteKey?: OverwriteKeyShape;
  /**
   * The rows the run may write again once they are in, by an update, to set
   * the lookups it left out of their first write (`DataSync.setLookups`), at
   * most every row it creates: `within`, of an object whose write carries a
   * lookup at its own object — an account's parent account —, set once the
   * object's write is through; `cycle`, of an object a cycle of lookups ties
   * to objects the run writes after it, set once the cycle's last object is
   * written (`settleCycle`). Absent when its write carries no such lookup.
   */
  lookupPasses?: { within?: number; cycle?: number };
  /**
   * Set on an object matched on fields (`SyncObjectConfig.matchKey`): the run
   * reads the target for the key of its rows before it writes them, a
   * statement for two hundred values of its first field at most.
   */
  matchKeyed?: true;
  /**
   * Of an upsert whose key holds a lookup, the statements that ask which of
   * the parents it names the target does not hold (`refuseParentsNotHeld`),
   * were no row's lookup settled by the run.
   */
  keyParentReads?: number;
  /**
   * The lookups the write of an object carries, by how many objects each may
   * name (`lookupsCounted`), when the run can ask the target which records
   * they name it does not hold, before it sends the first row
   * (`lookupsNotHeld`).
   */
  lookupsAsked?: readonly number[];
  /**
   * Set when one of them may name several custom objects: the run lists the
   * objects of the target, once, to tell which its ids are of.
   */
  keyPrefixesAsked?: true;
  /**
   * Set on an object with fields the target takes only as a record is
   * created: the run reads what the target holds in them of `each` record it
   * updates, or of those `refused` for one (`createOnlyReadOf`).
   */
  createOnlyRead?: 'each' | 'refused';
  /**
   * Set on the relations of emails when the run leaves out the address of
   * each: it asks the target for that of whom they name (`settlingReads`).
   */
  addressLeftOut?: true;
  /**
   * Of the relations of emails, those the run asks the target of and does not
   * send: in no `rows`, and in what its reads of the target cost.
   */
  askedAndNotSent?: number;
}

/** Most values of a key's first field one read of the target names (`keyBatches`). */
const MATCH_KEY_VALUES_PER_READ = 200;

/** An object of a run the target will take no record of as the run writes it, and why. */
export interface SyncUnwritableObject extends SyncCountedObject {
  why: SyncUnwritableReason;
  /** Of `notAKey`: the field the upsert matches on. */
  key?: string;
}

/**
 * What a run deletes as the source did, when some of it would never come back,
 * or may not, or when the target deletes other records along with it.
 */
export interface SyncDeletionsForeseen {
  /** The records of the target it would delete, at most. */
  records: number;
  /** Of them, those its removal would not bring back, at most, per object. */
  notComingBack: Array<{ objectApiName: string; rows: number }>;
  /**
   * The relations of contacts to other accounts that go for good with them,
   * at most, those a person made in the target too: its removal would make
   * each again. Absent when none.
   */
  relationsMadeAgain?: number;
  /**
   * Why those relations could not all be read: how many go for good is not
   * known then, and what one unread held is not kept to make it again from.
   */
  relationsUnread?: string;
  /**
   * What the target would delete along with them, whoever made it, per object:
   * see `GoneAlong`. Absent when nothing.
   */
  goneAlong?: SyncGoneAlong[];
  /** Why that could not all be read: more may go than `goneAlong` counts. */
  goneAlongUnread?: string;
}

/** What a run writes, as counted before its first write. */
export interface SyncCountedWrite {
  objects: SyncCountedObject[];
  /** Records an earlier run of the configuration copied, left as they are and not counted. */
  alreadyCopied: number;
  /**
   * Records an earlier run of the configuration linked to a record the
   * target held, left as they are and not counted. Absent when none.
   */
  alreadyLinked?: number;
  /** Of `alreadyLinked`, those linked to a copy an earlier run created, by that run. */
  alreadyLinkedToCopies?: SyncLinkedToCopies[];
  /**
   * The objects the target will take none of — it has not the object, or the
   * user the run writes as may not see, create or edit it — counted apart
   * from `objects`. Absent when none.
   */
  unwritable?: SyncUnwritableObject[];
  /**
   * The rows of the objects written after one of `unwritable` that the run
   * holds back, a lookup of theirs naming a record left out, or a row held
   * back in turn (`heldBackOf`): counted apart from `objects`, whose rows
   * leave them out. Absent when none.
   */
  heldBack?: SyncHeldBackObject[];
  /**
   * Of the contact roles counted in `objects`, those the platform may write
   * itself with the opportunities the run creates, at most — one an
   * opportunity, of the contact it goes in with — which the run links to
   * and does not send: counted in all the same, and said
   * ({@link SyncWriteCheck.rolesByThePlatform}). Set only when the gate
   * could not tell them (`rolesLinked`). Absent when none.
   */
  rolesByThePlatform?: number;
  /**
   * The contact roles the run links to the one the platform writes as it
   * takes an opportunity the run creates, for the contact it goes in with,
   * told from the rows the run then writes: not in `objects`, and said
   * apart ({@link SyncWriteCheck.rolesLinked}). Absent when none.
   */
  rolesLinked?: number;
  /**
   * Of the relations between contacts and accounts counted in `objects`,
   * those the platform may make itself with the contacts the run writes, at
   * most, counted in all the same ({@link SyncWriteCheck.relationsByThePlatform}):
   * set only when the gate could not tell them (`relationsLinked`). Absent
   * when none.
   */
  relationsByThePlatform?: number;
  /**
   * The relations the run links to the one the platform makes with a contact
   * and its account, told from the rows the run then writes: not in
   * `objects`, and said apart ({@link SyncWriteCheck.relationsLinked}).
   * Absent when none.
   */
  relationsLinked?: number;
  /**
   * Of the tasks counted in `objects`, those the platform may write itself for
   * the emails the run creates, at most, counted in all the same
   * ({@link SyncWriteCheck.tasksByThePlatform}). Absent when none.
   */
  tasksByThePlatform?: number;
  /**
   * The emails an earlier run of the configuration copied, whose tasks this
   * one may still write: what it reads of them (`emailTaskRequestsOf`).
   * Absent when none.
   */
  emailsCopied?: number;
  /**
   * The emails an earlier run copied that the relations this one writes may
   * tie to their contacts, at most ({@link SyncWriteCheck.emailsTiedLate}):
   * what putting their tasks right sends (`syncLateTies`). Absent when none.
   */
  emailsTiedLate?: number;
  /**
   * The prices the run links to one the target holds, told from the rows the
   * run then writes: not in `objects`, and said apart
   * ({@link SyncWriteCheck.pricesLinked}). Absent when none.
   */
  pricesLinked?: number;
  /**
   * The contacts of person accounts the run ties to the one the platform
   * writes with their account: not in `objects`, and said apart
   * ({@link SyncWriteCheck.personContactsLinked}). Absent when none.
   */
  personContactsLinked?: number;
  /**
   * The rows the run reads and does not send, by object and reason: not in
   * `objects`, and said apart ({@link SyncWriteCheck.leftToThePlatform}).
   * Absent when none.
   */
  leftToThePlatform?: SyncLeftToThePlatform[];
  /**
   * Of the relations of emails counted in `objects`, those that may be tied to
   * nobody the target holds, at most ({@link SyncWriteCheck.relationsMayBeUntied}).
   * Absent when none.
   */
  relationsMayBeUntied?: number;
  /**
   * The contacts the run's records may name without the run reading them, at
   * most: those of person accounts are asked of the target before the records
   * go (`namedPersonContacts`). Absent when none.
   */
  personContactsNamed?: number;
  /**
   * The person accounts the run updates with what their contacts hold and
   * their own write does not carry, at most: not in `objects`, and measured
   * with them (`withPersonAccountsUpdated`). Absent when none.
   */
  personAccountsUpdated?: { rows: number; batchSize: number };
  /**
   * What the run would delete, told of a run someone answers for
   * ({@link SyncWriteGate.asks}) when its removal would not bring some of it
   * back, or when that could not be read: asked about, whatever the run
   * writes. Absent otherwise.
   */
  deletions?: SyncDeletionsForeseen;
  /**
   * Set of a run that deletes in the target what was deleted in its source,
   * how much of it told only once the rest is written: the requests that take
   * are in no estimate, which says so (`apiRequests.deletionsNotCounted`).
   */
  carriesDeletions?: true;
  /**
   * The requests the run sends once its writes are through to read back the
   * record type the target gave the records it created without one: the
   * `readBack` part of its API requests, at most. Absent when there is none
   * to read.
   */
  readBack?: number;
  /**
   * The objects whose record types the run reads again from the target once
   * the mute's lease assigned a permission set (`describeTargetFieldsAgain`),
   * one describe each: those it creates records of whose target has a record
   * type besides Master. Absent when none.
   */
  describedAgain?: number;
  /**
   * The records earlier runs of the configuration created without a lookup
   * they are owed, which the run updates to set it once its own writes are
   * through, by object and at most (`owedAtTheGate`): not in `objects`, and
   * measured with them. Absent when none.
   */
  owedLookups?: Array<{ objectApiName: string; rows: number; batchSize?: number }>;
  /** What copying the run's files sends the target, at most (`plannedFileRequests`). Absent when it copies none. */
  fileRequests?: number;
  /**
   * Whether the run reads the target's currencies past its gate: its records
   * carry one, and the gate did not read them for its prices. Absent when not.
   */
  currenciesRead?: true;
}

/**
 * What a run writes with the person accounts it updates among its objects:
 * an update of Account of its own, beside the one it may write them by. Left
 * out, an upsert of contacts that writes accounts alone counted none.
 */
function withPersonAccountsUpdated(counted: SyncCountedWrite): SyncCountedWrite {
  const updated = counted.personAccountsUpdated;
  if (!updated || updated.rows <= 0) return counted;
  return {
    ...counted,
    objects: [...counted.objects, { objectApiName: ACCOUNT, operation: 'update', ...updated }],
  };
}

/** Whether an object's write creates records: an insert, or an upsert that may. */
function creates(operation: SyncOperation): boolean {
  return operation === 'insert' || operation === 'upsert';
}

/**
 * Whether an object's write may write over records the target holds: an
 * update, every record it writes; an upsert, every one whose key it holds.
 */
function writesOver(operation: SyncOperation): boolean {
  return operation === 'update' || operation === 'upsert';
}

/**
 * The records a run creates, per object, and the data storage they take, as
 * Forge sizes them (`writePlanOf`): a person account at 4 KB, being an
 * account and a contact, its contact at nothing of its own. Every upsert is
 * counted as creating its records, which says too much rather than too
 * little; an update or a delete takes no storage.
 */
export function syncWritePlan(counted: SyncCountedWrite): WritePlan {
  return writePlanOf(
    counted.objects
      .filter((object) => creates(object.operation))
      .map(({ objectApiName, rows, personAccounts }) => ({
        objectApiName,
        rows: [],
        counted: { rows, ...(personAccounts !== undefined ? { personAccounts } : {}) },
      })),
  );
}

/** Records past which the run's writer sends an object as a Bulk API job, unless told. */
const SYNC_BULK_THRESHOLD = SF_LIMITS.REST_API_BATCH_SIZE;

/**
 * The API requests a run's writes make of its target, as its writer sends
 * them (`BulkDataWriter`), which the CSV import and the clone from an org
 * write through too (`importRequestsEstimate`): an object of no more than
 * the Bulk API threshold by REST calls of its batch size; past it, one Bulk
 * API job over its whole time, and the rows a duplicate rule refused in it
 * sent again by REST — every row of an object a rule watches, or that the
 * read of the rules did not say of, none of a delete.
 *
 * Every object was counted a REST call per 200 rows, as though the writer
 * never opened a job: 201 contacts, one job of thirteen calls and two more
 * for what a rule refused in it, were counted two.
 *
 * @param path.duplicateRules - Whether a rule watches each object, as the
 *   read of the target's automation said it (`duplicateRulesOf`).
 */
export function syncRequestsEstimate(
  objects: ReadonlyArray<
    Pick<SyncCountedObject, 'objectApiName' | 'operation' | 'rows' | 'batchSize'>
  >,
  path: { bulkThreshold?: number; duplicateRules?: ReadonlyMap<string, boolean> },
): number {
  return importRequestsEstimate(
    objects
      .filter((object) => object.rows > 0)
      .map(({ objectApiName, operation, rows, batchSize }) => ({
        objectApiName,
        rows,
        ...(batchSize !== undefined ? { perCall: batchSize } : {}),
        ...(operation === 'delete' ? { deletes: true } : {}),
      })),
    {
      threshold: path.bulkThreshold ?? SYNC_BULK_THRESHOLD,
      ...(path.duplicateRules ? { duplicateRules: path.duplicateRules } : {}),
    },
  );
}

/**
 * The requests a run may take to send again, each on its own, the records it
 * inserts that a duplicate rule of the target refuses, at most: those of an
 * object a rule watches, or that the read of the rules did not say of. What
 * the target answers of its rules does not say which of them block: one that
 * only alerts refuses nothing, and is counted. An update names its record, and
 * an upsert the one its key found: neither is sent so.
 */
function ruledInsertRequests(
  objects: ReadonlyArray<Pick<SyncCountedObject, 'objectApiName' | 'operation' | 'rows'>>,
  duplicateRules: ReadonlyMap<string, boolean> | undefined,
): number {
  const inserts = objects.filter((object) => object.operation === 'insert' && object.rows > 0);
  return requestsForRuledRows(
    inserts,
    new Set(
      inserts
        .map((object) => object.objectApiName)
        .filter((objectApiName) => watchedBy(duplicateRules, objectApiName) !== false),
    ),
  );
}

/** The object whose records, created with a contact, have the platform write a contact role. */
const OPPORTUNITY = 'Opportunity';
const CONTACT_ROLE = 'OpportunityContactRole';

/** The opportunities one read of the roles the platform wrote with them names (`contactRolesOf`). */
const ROLE_READS_PER_STATEMENT = 200;

/** What an update or an upsert of an object whose key is unknown names its records by, at most. */
const UNKNOWN_KEY: Record<'update' | 'upsert', OverwriteKeyShape> = {
  update: { characters: ID_KEY_CHARACTERS, wide: true },
  upsert: { characters: textKeyCharacters(), wide: true },
};

/**
 * The passes a write makes of the rows the target refused for a lookup or
 * for fields a rule named, each sent again without them, once for each kind
 * of refusal, at most twice (`DataSync.retryRefused`).
 */
const SENT_AGAIN_PASSES = 2;

/**
 * The records of each call of the passes that send refused rows again, as
 * the gate counts them: one call a pass of one row, the least a pass sends
 * once a row is refused. How many the target will refuse is not known
 * before the write: a run whose refusals fill more than a call a pass sends
 * more, and one the target refuses nothing of sends none.
 */
const SENT_AGAIN_FLOOR: readonly number[] = Array.from({ length: SENT_AGAIN_PASSES }, () => 1);

/**
 * What the keeper of what the run writes over names the records of a call
 * setting lookups by: their id, in a statement of few columns, the lookups
 * alone being written.
 */
const LOOKUPS_KEY: OverwriteKeyShape = { characters: ID_KEY_CHARACTERS, wide: false };

/** The records of each call of `rows`, `size` at a time. */
function callsOf(rows: number, size: number): number[] {
  const step = Math.max(1, Math.floor(size));
  return Array.from({ length: Math.ceil(Math.max(0, rows) / step) }, (_, at) =>
    Math.min(step, rows - at * step),
  );
}

/**
 * The records each call of an object's write carries, as its writer sends
 * them (`BulkDataWriter`): calls of its batch size up to the Bulk API
 * threshold; past it, one job of them all, then the rows a duplicate rule
 * may have refused in it, sent again by REST, 200 a call. Emails, which go
 * so when they name their task (`nameTheirTasks`), are counted both ways.
 */
function writeCallsOf(
  object: Pick<SyncCountedObject, 'objectApiName' | 'rows' | 'batchSize'>,
  path: { bulkThreshold?: number; duplicateRules?: ReadonlyMap<string, boolean> },
): number[] {
  if (object.rows <= (path.bulkThreshold ?? SYNC_BULK_THRESHOLD)) {
    return callsOf(object.rows, object.batchSize ?? SF_LIMITS.REST_API_BATCH_SIZE);
  }
  const watched = path.duplicateRules
    ? [...path.duplicateRules].find(
        ([name]) => name.toLowerCase() === object.objectApiName.toLowerCase(),
      )?.[1]
    : undefined;
  return [
    object.rows,
    ...(watched === false && object.objectApiName !== EMAIL_MESSAGE
      ? []
      : callsOf(object.rows, SF_LIMITS.REST_API_BATCH_SIZE)),
  ];
}

/** The reads of the rows the run updates again, right before each two hundred (`OwnRecords`). */
const heldReadsOf = (rows: number): number => Math.ceil(rows / FILLED_PER_CALL);

/**
 * The records each call of an update of the run's own rows carries: at most
 * the two hundred read right before it, or, past what is held to its reads,
 * those of one write ({@link writeCallsOf}).
 */
function ownCallsOf(
  object: Parameters<typeof writeCallsOf>[0],
  path: Parameters<typeof writeCallsOf>[1],
): number[] {
  if (object.rows > HELD_AT_MOST) return writeCallsOf(object, path);
  return callsOf(object.rows, FILLED_PER_CALL).flatMap((held) =>
    callsOf(held, object.batchSize ?? FILLED_PER_CALL),
  );
}

/**
 * The API requests a run sends its target from its gate on beside its writes
 * and the read-backs of the record types given, at most but where said:
 * - of a bidirectional run, the read of the target's records its rows find,
 *   of each object it updates or upserts, by their keys (`targetByKeyRequests`),
 *   in the column groups the object's fields are read in (`compares`): of the
 *   rows it writes and of those it holds back, which it reads all the same;
 * - before each call of an update or an upsert, the keeper's reads of what it
 *   writes over (`overwriteReadsOf`), each key at its length escaped
 *   (`textKeyCharacters`), and once a run whether its user reads encrypted
 *   fields in clear;
 * - of a run that holds an update to what it read of its records
 *   (`WriterCalls.read`, `OwnRecords`) — one compared with the target's, the
 *   lookups it sets once its rows are in or owes, the roles, the tasks and the
 *   relations it gives their fields —, the target's clock, once: a record
 *   changed between the two is read and sent again besides, counted nowhere;
 * - of each object it inserts, updates or upserts, the rows the target
 *   refused for a lookup or for fields a rule named, sent again, each call
 *   of an update or an upsert read first: counted at their floor, a call a
 *   pass ({@link SENT_AGAIN_FLOOR}), which more refusals exceed;
 * - of each object whose rows wait for lookups their first write left out
 *   (`lookupPasses`), the updates that set them, each call read first as
 *   any update, and each two hundred once more, for what someone set since;
 *   those of a cycle at records the run has no copy of go as read, in a send
 *   of their own, counted at a call, which more exceed;
 * - of the records an update or an upsert writes over whose lookups are set
 *   later, what those held as each call was answered (`HeldThen`), at most;
 * - of the contact roles it creates with opportunities it creates with a
 *   contact, the roles the platform wrote with them, read 200 opportunities a
 *   statement, and updated with the fields the run's rows hold, calls of the
 *   object's batch size, each read first as any update, and as those lookups;
 * - of the relations between contacts and accounts it creates, the direct
 *   ones the target holds of their contacts, read 200 a statement, and
 *   updated with the fields the run's rows hold, as the roles are;
 * - of the contacts its records name and the run does not read, those the
 *   target holds with their person accounts (`personContactsNamed`), a
 *   statement for two hundred of them;
 * - of each object whose records earlier runs left without a lookup
 *   (`owedLookups`), a read of them before each call of the update that sets
 *   it, the call itself, and what the keeper reads before it;
 * - of the tasks that go with emails (`syncEmailTasks`), the reads that find
 *   those the platform wrote for them, and the updates that give them the
 *   source's fields, read first as those lookups, at most;
 * - once the mute's lease assigned a permission set, a describe of each
 *   object whose record types the run reads again (`describedAgain`);
 * - of a run whose records carry a currency, the target's, with its rates
 *   (`currenciesRead`, {@link CURRENCY_REQUESTS_MOST}), at most;
 * - of each object matched on fields, the reads of its key before its write
 *   (`resolveMatchKeys`), a statement for two hundred rows at most, which
 *   keys long enough to be cut at four thousand characters exceed; and of an
 *   upsert whose key holds a lookup, those that ask which parents the target
 *   does not hold (`keyParentReads`);
 * - of each object with lookups (`lookupsAsked`), the reads that ask which
 *   records they name the target does not hold (`lookupsNotHeld`), as many at
 *   most as the run allows itself (`lookupStatementsAllowed`), and once, for
 *   them all, the list of the target's objects (`keyPrefixesAsked`);
 * - of each object with fields the target takes only as a record is created
 *   (`createOnlyRead`), what it holds in them of the records updated, two
 *   hundred a statement, or of those an upsert was refused for one, counted
 *   at a statement, which more refusals exceed.
 *
 * Counted nowhere, they were sent past the price the run was held to: a
 * run updating 600 accounts priced at its three calls sent four reads more;
 * and the rows a run sent again once refused were priced at nothing, as were
 * the updates that give accounts their parent account once in.
 *
 * @param path.leaseAssigns - Whether the run's mute assigns a permission set.
 * @param path.compares - Of a bidirectional run, the objects it compares with
 *   the target's records ({@link comparedObjectsOf}).
 */
export function syncRequestsPastTheGate(
  counted: Pick<
    SyncCountedWrite,
    | 'objects'
    | 'describedAgain'
    | 'rolesLinked'
    | 'relationsLinked'
    | 'pricesLinked'
    | 'personContactsLinked'
    | 'personContactsNamed'
    | 'owedLookups'
    | 'currenciesRead'
    | 'emailsCopied'
    | 'emailsTiedLate'
  >,
  path: {
    bulkThreshold?: number;
    duplicateRules?: ReadonlyMap<string, boolean>;
    leaseAssigns?: boolean;
    compares?: readonly ComparedObject[];
  },
): number {
  const listsObjects = counted.objects.some(
    ({ keyPrefixesAsked, rows, operation }) =>
      keyPrefixesAsked && rows > 0 && operation !== 'delete',
  );
  let requests = listsObjects ? 1 : 0;
  let overwritten = false;
  let held = false;
  for (const { objectApiName, rows, key, fields } of path.compares ?? []) {
    requests += targetByKeyRequests(objectApiName, rows, key, fields);
  }
  for (const object of counted.objects) {
    if (object.rows <= 0 || object.operation === 'delete') continue;
    // The rows refused sent again, a call a pass at the least.
    requests += SENT_AGAIN_FLOOR.length;
    // The reads of the key of an object matched on fields, before its write.
    if (object.matchKeyed) requests += Math.ceil(object.rows / MATCH_KEY_VALUES_PER_READ);
    // Which parents the lookups of its key name the target does not hold.
    requests += object.keyParentReads ?? 0;
    // Which records its lookups name the target does not hold.
    requests += lookupStatementsAllowed(
      object.rows,
      object.lookupsAsked ?? [],
      object.objectApiName,
    );
    // What the target holds in the fields an update leaves out.
    if (object.createOnlyRead) {
      requests += object.createOnlyRead === 'each' ? createOnlyReadsFor(object.rows) : 1;
    }
    // The lookups set once the rows are in, by updates of the rows that
    // hold them through the same writer: those within the write, then those
    // of the cycle, whose lookups at records as read go apart.
    const { within = 0, cycle = 0 } = object.lookupPasses ?? {};
    for (const [rows, asRead] of [
      [within, []],
      [cycle, [1]],
    ] as const) {
      if (rows <= 0) continue;
      const calls = [...ownCallsOf({ ...object, rows }, path), ...asRead];
      overwritten = held = true;
      // Which of the lookups are still empty, right before each two hundred.
      requests += heldReadsOf(rows) + asRead.length;
      requests += calls.length + overwriteReadsOf(calls, LOOKUPS_KEY);
    }
    if (object.operation !== 'update' && object.operation !== 'upsert') continue;
    overwritten = true;
    // What those lookups held in the records it writes over, as each call answers.
    requests += Math.min(
      within + cycle,
      writeCallsOf(object, path).reduce((sum, rows) => sum + heldReadsOf(rows), 0),
    );
    held ||= (path.compares ?? []).length > 0;
    requests += overwriteReadsOf(
      [...writeCallsOf(object, path), ...SENT_AGAIN_FLOOR],
      object.overwriteKey ?? UNKNOWN_KEY[object.operation],
    );
  }
  for (const { rows, batchSize } of counted.owedLookups ?? []) {
    // Two hundred records at most a call, each sent once: see `payOwedLookups`.
    const most = SF_LIMITS.REST_API_BATCH_SIZE;
    const calls = callsOf(rows, Math.min(batchSize || most, most));
    if (calls.length === 0) continue;
    overwritten = true;
    held = true;
    requests += 2 * calls.length + overwriteReadsOf(calls, LOOKUPS_KEY);
  }
  const creating = (name: string): SyncCountedObject | undefined =>
    counted.objects.find(
      (object) =>
        object.objectApiName === name &&
        (object.operation === 'insert' || object.operation === 'upsert'),
    );
  const opportunities = creating(OPPORTUNITY);
  const roles = creating(CONTACT_ROLE);
  const looked =
    opportunities && roles
      ? Math.min(opportunities.rows, roles.rows + (counted.rolesLinked ?? 0))
      : 0;
  const relations = creating(ACCOUNT_CONTACT_RELATION);
  for (const [object, rows, perStatement] of [
    [roles, looked, ROLE_READS_PER_STATEMENT],
    // A relation of any contact may be the one the target holds.
    [
      relations,
      (relations?.rows ?? 0) + (relations ? (counted.relationsLinked ?? 0) : 0),
      RELATION_READS_PER_STATEMENT,
    ],
  ] as const) {
    if (!object || rows <= 0) continue;
    const updates = callsOf(rows, object.batchSize ?? SF_LIMITS.REST_API_BATCH_SIZE);
    overwritten = held = true;
    requests +=
      Math.ceil(rows / perStatement) +
      // A role is read again right before it is given its fields; a relation is held to the first read.
      (object === roles ? heldReadsOf(rows) : 0) +
      updates.length +
      // Updated by their id, whatever key the object's own write goes by.
      overwriteReadsOf(updates, {
        characters: ID_KEY_CHARACTERS,
        wide: object.overwriteKey?.wide ?? true,
      });
  }
  // The prices linked are sent, refused, and each found by its product.
  const linkedPrices = counted.pricesLinked ?? 0;
  requests +=
    callsOf(linkedPrices, SF_LIMITS.REST_API_BATCH_SIZE).length +
    Math.ceil(linkedPrices / PRODUCTS_PER_QUERY);
  // Which contact the target holds with each person account.
  requests += Math.ceil((counted.personContactsLinked ?? 0) / PERSON_CONTACT_READS_PER_STATEMENT);
  requests += Math.ceil((counted.personContactsNamed ?? 0) / PERSON_CONTACT_READS_PER_STATEMENT);
  // Whom the relations of emails name, and those the target holds of them.
  const { rows: ties = 0, addressLeftOut, askedAndNotSent = 0 } = creating(EMAIL_RELATION) ?? {};
  const askedAbout = ties + askedAndNotSent;
  requests += emailRelationReads(askedAbout, addressLeftOut ? askedAbout : 0);
  // The tasks the platform writes for the run's emails, found and given their fields.
  requests += emailTaskRequestsOf(counted.objects, counted.emailsCopied);
  // Those of the emails an earlier run copied that this one ties, put right.
  requests += lateTieRequests(counted.emailsTiedLate ?? 0, ties);
  const given = emailTaskCallsOf(counted.objects, counted.emailsCopied);
  if (given.length > 0) {
    overwritten = held = true;
    requests +=
      given.length +
      heldReadsOf(given.reduce((sum, rows) => sum + rows, 0)) +
      // Updated by their id, whatever key the object's own write goes by.
      overwriteReadsOf(given, {
        characters: ID_KEY_CHARACTERS,
        wide: creating(TASK)?.overwriteKey?.wide ?? true,
      });
  }
  if (overwritten) requests += 1;
  if (held || (counted.personContactsLinked ?? 0) > 0) requests += 1;
  if (counted.currenciesRead) requests += CURRENCY_REQUESTS_MOST;
  if (path.leaseAssigns === true) requests += Math.max(0, counted.describedAgain ?? 0);
  return requests;
}

/** What a run's checks read of the target. */
export interface SyncWriteMeasures {
  /** The data storage the target has, as its `/limits` say, and its daily API requests with it. */
  readStorage: () => Promise<DataStorage>;
  /** The daily API requests the target has, as its `/limits` say: read when the storage could not be. */
  readApiBudget: () => Promise<ApiBudget>;
  /** What the target runs on the given objects, as Forge reads it. */
  readAutomation: (objects: readonly string[]) => Promise<ForgeTargetAutomation>;
  /** The target's daily email limits, as its `/limits` say them. */
  readLimits: () => Promise<Partial<Record<ForgeEmailLimit, EmailLimit>>>;
  /**
   * Whether the target delivers the emails its automation sends
   * (`readEmailDeliverability`): read only when something that still runs may
   * send one, as the user the run writes as.
   */
  readDeliverability: () => Promise<DeliverabilityRead>;
  /**
   * Who the gate on its emails names, and what answers for them: `accepted`
   * is the accord of a run nobody is asked about, `--accept-emails` or the
   * Approval before a pipeline's step, for which nothing else stands.
   */
  emails: Pick<RunEmailsInput, 'target' | 'accepted' | 'keepsAddresses' | 'mayMute'>;
  /** `sandforge.safety.confirmAboveRecords`: the volume past which a run asks; 0 never asks. */
  confirmAboveRecords: number;
  /**
   * The records of an object's write past which the run's writer sends it as
   * a Bulk API job (`RobustnessConfig.bulk.threshold`, `BulkApiExecutor`'s):
   * what its requests are priced by. 200 when absent, the writer's own.
   */
  bulkThreshold?: number;
  /** The checkpoint the run takes of what it writes before its first write; absent when not asked. */
  checkpointFirst?: SyncCheckpointFirst;
  /**
   * Whether the run compares the rows it updates or upserts with the target's
   * records before it writes them, as a bidirectional one does: their read is
   * priced by the rows. False for a run in one direction.
   */
  comparesTarget?: boolean;
  /**
   * How many more times at most the run sends again a read of the target it
   * compares with that fails for a passing reason: the panel's read goes
   * through its retry (`RetryableOperation`). Said beside
   * the requests and in a refusal for them, never counted: no failure is
   * known before the run, and counted for every read, a run both ways would
   * be priced at four times its reads. Absent where the read goes once, as
   * on the command line.
   */
  readRetries?: number;
  /**
   * Of a bidirectional run, the fields the read of an object's records in
   * the target names (`comparedFieldsOf`), from the target's describe the run
   * holds: an object too wide for one statement is read in column groups, and
   * its requests are priced by them. Absent, or unread, the read is priced as
   * one statement.
   */
  targetFields?: (objectApiName: string) => Promise<readonly string[]>;
  /**
   * The mute the run holds the lease of while it writes, as planned once
   * the gate read the target's automation (`mutingSyncWriteGate`): the
   * `mute` part of its requests (`mutePartOf`). Absent for a run that does
   * not mute.
   */
  mutePlan?: () => Pick<MutePlan, 'assign'> | undefined;
  /**
   * The requests the command line has sent its target so far, through each
   * connection to it, counted as they went (`countRequests`): read as the
   * gate prices the run, once it has read the automation, scoped the
   * checkpoint and read the limits, they stand for those reads, for what
   * typed, described and counted the target before, and for who the run
   * writes as, in place of the reads the gate counts where nothing counts
   * them (`importRunReads`). The read of the deliverability is its own part.
   */
  sentBefore?: () => number;
  /**
   * The reads of how the target dates the records of other runs the run
   * writes under (`MovedDates.readsAtMost`), priced with the run's own
   * requests. Absent, none.
   */
  datesRead?: (objects: ReadonlyArray<{ rows: number; operation?: string }>) => number;
  /**
   * What the command line's read after the run sends at most, priced as its
   * `observe` part (`RunRequestParts`): never what refuses the run, which
   * goes without it when only it would take the run past what the target
   * has left (`apiRequests.observeSkipped`). Absent from the panel's runs.
   */
  observe?: number;
  /**
   * Whether the user the run reads the source as holds View All Data, read
   * once for the run (`readAsOnce`): carried on the check, said beside what
   * the run counted, never a reason to ask or refuse — a read bounded to what
   * one user sees is often the one wanted. A read that fails is said as
   * permissions not read. It is a request to the source, whose own budget it
   * takes, as the run's reads do: no part of the target's. Absent, nothing
   * is read or said.
   */
  readAs?: () => Promise<ReadAs>;
}

/**
 * The checkpoint a run is asked to take of what it writes before its first
 * write (`Checkpoint first`), as its gate holds it: the port of the
 * checkpoints (`BeforeRunCheckpoints`) bound to the run, whose own mark does
 * not refuse the take.
 */
export interface SyncCheckpointFirst {
  /**
   * What it would hold and cost, at the gate, reading no record: the objects
   * the run writes, every operation together — a rewind deletes what was
   * created since, gives back what was changed and brings back what was
   * deleted — and what still runs as it writes them once the mute's plan
   * holds, whose creations it holds too.
   */
  scope(
    written: readonly string[],
    running: Pick<StillRunning<unknown>, 'firing'> & { automation?: ForgeTargetAutomation },
  ): Promise<RunCheckpointEstimate>;
  /** The take, once the question is answered and before the mute's lease, held to what the gate said it takes. */
  take(planned: RunCheckpointEstimate): Promise<BeforeRunTake>;
}

/** A run's write, measured against the target before its first write. */
export interface MeasuredSyncWrite {
  /** What the page shows of it, and what the run comes to when asked from the page. */
  check: SyncWriteCheck;
  /** The records it creates and their storage. */
  plan: WritePlan;
  storage: StorageCheck;
  emails: EmailCheck[];
  /** Its calls against the daily API requests the target has left, the checkpoint's among them. */
  api: ApiBudgetCheck;
  /**
   * What the checkpoint it takes first would hold and cost, and the refusal a
   * real run would meet. Absent when not asked, or for a run that writes nothing.
   */
  checkpoint?: RunCheckpointEstimate;
  /** Why the checkpoint's scope could not be read, in the run's words: the run is refused. */
  checkpointFailed?: string;
  /** What its emails came to at the gate: absent for a run that writes nothing. */
  runEmails?: RunEmails;
  /** Whether it came with the accord for them ({@link SyncWriteMeasures.emails}). */
  emailsAccepted: boolean;
  /** See {@link SyncCountedWrite.deletions}. */
  deletions?: SyncDeletionsForeseen;
}

/**
 * What a run's writes fire, object by object, as its operations make them:
 * an insert, an update, both for an upsert, a delete as a mirror deletes.
 * An object it only updates fires nothing that runs on an insert of it, and
 * what that would create is no part of what a rewind takes back. A lookup
 * earlier runs left owed is set by an update.
 */
export function syncWritesOf(
  counted: Pick<SyncCountedWrite, 'objects' | 'owedLookups'>,
): (objectApiName: string, write: ForgeAutomationWrite) => boolean {
  const writes = new Map<string, Set<ForgeAutomationWrite>>();
  const owed = (counted.owedLookups ?? []).map(({ objectApiName }) => ({
    objectApiName,
    operation: 'update' as const,
  }));
  for (const { objectApiName, operation } of [...counted.objects, ...owed]) {
    const of = writes.get(objectApiName) ?? new Set<ForgeAutomationWrite>();
    if (operation === 'insert' || operation === 'upsert') of.add('insert');
    if (operation === 'update' || operation === 'upsert') of.add('update');
    if (operation === 'delete') of.add('delete');
    writes.set(objectApiName, of);
  }
  return (objectApiName, write) => writes.get(objectApiName)?.has(write) === true;
}

/** What the target runs on `objects`, of a read that holds them and maybe more. */
function automationOn(
  read: ForgeTargetAutomation,
  objects: readonly string[],
): ForgeTargetAutomation {
  const wanted = new Set(objects);
  return {
    ...read,
    objectsRead: read.objectsRead.filter((name) => wanted.has(name)),
    objects: read.objects.filter((object) => wanted.has(object.objectApiName)),
  };
}

/**
 * The target's automation read once for a run's gate: what still runs is read
 * on every object the run writes, and the emails it counts on those it
 * creates, which that read holds already.
 */
function readOnce(read: SyncWriteMeasures['readAutomation']): SyncWriteMeasures['readAutomation'] {
  let first: { objects: readonly string[]; answer: Promise<ForgeTargetAutomation> } | undefined;
  return (objects) => {
    if (first && objects.every((name) => first?.objects.includes(name))) {
      return first.answer.then((answer) => automationOn(answer, objects));
    }
    const answer = read(objects);
    first ??= { objects: [...objects], answer };
    return answer;
  };
}

/**
 * What a refusal for the API requests says of the reads of the target a run
 * sends again past a passing failure ({@link SyncWriteMeasures.readRetries}),
 * which its estimate does not count.
 */
export function targetReadsAgainNotCounted(readsAgain: number): string {
  return (
    'A read of the target that fails for a passing reason is sent again whole, up to ' +
    `${readsAgain} more times: its requests are not counted either.`
  );
}

/**
 * What a refusal for the API requests says of a run that carries deletions
 * ({@link SyncCountedWrite.carriesDeletions}): the reads of the records to
 * delete, of what goes with them and of the relations of their contacts, and
 * their deletes, none of which its estimate counts.
 */
const DELETIONS_NOT_COUNTED =
  'The requests that delete what was deleted in the source are not counted either.';

/** The same, as a line under the requests a dry run or a gate counted. */
export const DELETIONS_NOT_COUNTED_LINE =
  'the requests that delete what was deleted in the source are not counted above either';

/** An object a bidirectional run compares with the target's records, as its read is priced. */
export interface ComparedObject {
  objectApiName: string;
  /** The rows whose keys the read asks for. */
  rows: number;
  key: OverwriteKeyShape;
  fields: readonly string[];
}

/**
 * The objects a bidirectional run updates or upserts, each with the rows it
 * compares: those it writes and those it holds back, read all the same. The
 * fields of an object whose describe is refused are left empty.
 */
async function comparedObjectsOf(
  counted: Pick<SyncCountedWrite, 'objects' | 'heldBack'>,
  fields?: (objectApiName: string) => Promise<readonly string[]>,
): Promise<ComparedObject[]> {
  const compared: ComparedObject[] = [];
  for (const { objectApiName, operation, rows, overwriteKey } of counted.objects) {
    if (operation !== 'update' && operation !== 'upsert') continue;
    const heldBack = (counted.heldBack ?? [])
      .filter((held) => held.objectApiName === objectApiName)
      .reduce((sum, held) => sum + Math.max(0, held.rows), 0);
    if (Math.max(0, rows) + heldBack === 0) continue;
    compared.push({
      objectApiName,
      rows: Math.max(0, rows) + heldBack,
      key: overwriteKey ?? UNKNOWN_KEY[operation],
      fields: (await fields?.(objectApiName).catch(() => undefined)) ?? [],
    });
  }
  return compared;
}

/**
 * The records a run writes, measured: the records it creates against the
 * storage the target has left, and the emails its automation sends for them
 * against what it has left today. Nothing is read of the target for a run
 * that writes nothing.
 */
export async function measureSyncWrite(
  toWrite: SyncCountedWrite,
  measures: SyncWriteMeasures,
): Promise<MeasuredSyncWrite> {
  const counted = withPersonAccountsUpdated(toWrite);
  const plan = syncWritePlan(counted);
  // Read for a run that writes nothing too: a user who sees none of the
  // source's records counts none to write.
  const readAs = measures.readAs ? await readAsSaid(measures.readAs) : undefined;
  // The lookups earlier runs left owed are set by updates of the run: left out
  // of its count, it asked about 0 records and updated accounts all the same.
  const owedLookups = (counted.owedLookups ?? []).reduce((sum, { rows }) => sum + rows, 0);
  const rowsOf = new Map<string, number>();
  for (const { objectApiName, rows } of [...counted.objects, ...(counted.owedLookups ?? [])]) {
    if (rows > 0) rowsOf.set(objectApiName, (rowsOf.get(objectApiName) ?? 0) + rows);
  }
  const objects = [...rowsOf]
    .map(([objectApiName, rows]) => ({ objectApiName, rows }))
    .sort((a, b) => b.rows - a.rows || a.objectApiName.localeCompare(b.objectApiName));
  const total = objects.reduce((sum, object) => sum + object.rows, 0);
  // Of them, what may write over a record the target holds: counted with the
  // rest against the setting's volume, and said apart, its values kept first.
  const overwrites = counted.objects
    .filter((object) => writesOver(object.operation))
    .reduce((sum, object) => sum + object.rows, owedLookups);
  let storage: StorageCheck = storageCheckOf(plan, { maxMB: 0, remainingMB: 0 });
  let emails: EmailCheck[] = [];
  let emailsUnread: string | undefined;
  // What still runs as the run writes — what the mute keeps quiet held quiet,
  // when the run mutes — read once: the checkpoint it takes first is scoped
  // from it, and what may send an email is found in it, before its requests
  // are counted: both are among them. An object it only updates or deletes
  // sends all the same.
  const readAutomation = total > 0 ? readOnce(measures.readAutomation) : measures.readAutomation;
  let checkpoint: RunCheckpointEstimate | undefined;
  let checkpointFailed: string | undefined;
  let runEmails: RunEmails | undefined;
  const writes = syncWritesOf(counted);
  let read: RunEmailsInput['read'] | undefined;
  if (total > 0) {
    const written = [...rowsOf.keys()];
    read = await readAutomation(written).catch((err: unknown) => ({
      unread: err instanceof Error ? err.message : String(err),
    }));
    if (measures.checkpointFirst) {
      // What could not be read creates nothing the scope can name: the
      // checkpoint then holds the objects the run writes, and the question
      // says what it cannot know.
      const running = 'objects' in read ? stillRunningOf(read, undefined, writes) : { firing: [] };
      try {
        checkpoint = await measures.checkpointFirst.scope(written, running);
      } catch (err: unknown) {
        checkpointFailed = beforeRunFailedWords(err);
      }
    }
  }
  // The calls of its writes to the target, against its daily requests, read
  // with the storage: its reads are of the source, whose own budget they take.
  let budget: ApiBudget | { unread: string } | undefined = { unread: 'not read' };
  if (total > 0) {
    const limits = await measures.readStorage().catch((err: unknown) => ({
      unread: err instanceof Error ? err.message : String(err),
    }));
    // Read on their own when the storage could not be, as Forge reads them: a
    // Standard User's `/limits` list the daily requests and not the storage,
    // and the run said neither could be read.
    budget =
      'unread' in limits
        ? await measures.readApiBudget().catch((err: unknown) => ({
            unread: err instanceof Error ? err.message : String(err),
          }))
        : limits.dailyApiRequests;
    if (plan.totalRows > 0) storage = storageCheckOf(plan, limits);
  }
  if (plan.totalRows > 0) {
    const said = await countedTargetEmails({
      plan,
      objects: plan.objects.map((object) => object.objectApiName),
      readAutomation,
      readLimits: measures.readLimits,
    });
    emails = said.checks;
    emailsUnread = said.unread;
  }
  // Whether the target delivers the emails of what still runs, read last
  // before the question, and only when something may send one: a run with
  // nothing left to send sends no request for it.
  if (read !== undefined) {
    runEmails = await runEmailsOf({
      ...measures.emails,
      read,
      writes,
      readDeliverability: measures.readDeliverability,
      run: 'sync',
    });
  }
  // Of a bidirectional run, the objects it compares with the target's records,
  // read by the keys of its rows.
  const compares =
    total > 0 && measures.comparesTarget === true
      ? await comparedObjectsOf(toWrite, measures.targetFields)
      : [];
  // The reads of the target sent again past a passing failure, said and not
  // counted: see `SyncWriteMeasures.readRetries`.
  const readsAgain =
    compares.length > 0 && (measures.readRetries ?? 0) > 0 ? measures.readRetries : undefined;
  // The checkpoint's reads, the lease of the mute, the read-backs of the
  // record types given and the read of the deliverability are the target's,
  // and are counted beside the run's own. Its own are its writes and what it
  // reads of the target besides: the limits from the gate on, who it writes
  // as and the read of the automation just made — or, on the command line,
  // every request sent so far, as counted. Its
  // writes alone were counted: a run's gate priced none of the five reads of
  // who it writes as and of the limits, nor the read of the automation.
  const deliverability = deliverabilityPartOf(runEmails?.ofRun);
  const sentBefore = measures.sentBefore?.();
  const reads =
    total === 0
      ? 0
      : sentBefore !== undefined
        ? Math.max(0, sentBefore - (deliverability.deliverability ?? 0))
        : importRunReads(0, read !== undefined ? automationReadRequests(read) : 0);
  // And what it sends from its gate on beside its writes: the records of the
  // target it compares with, the reads of what it writes over, the rows refused sent
  // again, the lookups set once their records are in, the roles the platform
  // wrote, and the describes read again under the mute's lease. The command
  // line's count stops at the gate.
  const duplicateRules = read !== undefined ? duplicateRulesOf(read) : undefined;
  const pastTheGate =
    total === 0
      ? 0
      : syncRequestsPastTheGate(counted, {
          bulkThreshold: measures.bulkThreshold,
          duplicateRules,
          leaseAssigns: (measures.mutePlan?.()?.assign.length ?? 0) > 0,
          compares,
        });
  const duplicates = total === 0 ? 0 : ruledInsertRequests(counted.objects, duplicateRules);
  const api: ApiBudgetCheck = apiBudgetCheckOf(
    {
      run:
        syncRequestsEstimate(counted.objects, {
          bulkThreshold: measures.bulkThreshold,
          duplicateRules,
        }) +
        reads +
        pastTheGate +
        (total === 0 ? 0 : (measures.datesRead?.(counted.objects) ?? 0)) +
        (counted.fileRequests ?? 0),
      ...checkpointPartOf(checkpoint),
      ...mutePartOf(measures.mutePlan?.()),
      ...(counted.readBack !== undefined && counted.readBack > 0
        ? { readBack: counted.readBack }
        : {}),
      ...deliverability,
      ...(total > 0 && (measures.observe ?? 0) > 0 ? { observe: measures.observe } : {}),
      ...(duplicates > 0 ? { duplicates } : {}),
    },
    budget,
  );
  const threshold = measures.confirmAboveRecords;
  const aboveRecords = threshold > 0 && total > threshold ? threshold : undefined;
  const unwritable = (counted.unwritable ?? []).map(({ objectApiName, rows, why, key }) => ({
    ...(key !== undefined ? { key } : {}),
    objectApiName,
    rows,
    why,
  }));
  const heldBack = (counted.heldBack ?? []).map(
    ({ objectApiName, rows, parent, field, parents }) => ({
      objectApiName,
      rows,
      parent,
      field,
      ...(parents !== undefined ? { parents: parents.map((one) => ({ ...one })) } : {}),
    }),
  );
  // Emails the target would not say it has room for are asked about, as
  // storage it would not say is, and so is an automation that could not be
  // read, whose emails were not counted at all: the page said both and the
  // run went on without a word to the user who started it.
  // A checkpoint asked first is asked about: it reads whole tables of the
  // target, not the run's rows, and the question says its cost before
  // anything is taken. Refused at its scope, it refuses the run.
  // Emails the target delivers, or would not say it withholds, are asked
  // about whoever answers: what stands for the answer is the gate's to take.
  const emailsGate = runEmails?.gate;
  const endpoints =
    read !== undefined && 'objects' in read ? productionEndpointsToSay(read) : undefined;
  const verdict: SyncWriteCheck['verdict'] =
    total === 0
      ? unwritable.length > 0
        ? 'refused'
        : 'writes'
      : storage.verdict === 'exceeds' ||
          api.verdict === 'exceeds' ||
          checkpointFailed !== undefined ||
          checkpoint?.refusal !== undefined
        ? 'refused'
        : aboveRecords !== undefined ||
            unwritable.length > 0 ||
            (plan.totalRows > 0 && storage.verdict !== 'fits') ||
            emails.some((check) => check.verdict !== 'fits') ||
            emailsUnread !== undefined ||
            checkpoint !== undefined ||
            emailsGate?.verdict === 'asks'
          ? 'asks'
          : 'writes';
  const check: SyncWriteCheck = {
    objects,
    total,
    alreadyCopied: counted.alreadyCopied,
    ...((counted.alreadyLinked ?? 0) > 0 ? { alreadyLinked: counted.alreadyLinked } : {}),
    ...(counted.alreadyLinkedToCopies
      ? { alreadyLinkedToCopies: counted.alreadyLinkedToCopies }
      : {}),
    ...(overwrites > 0 ? { overwrites } : {}),
    ...(owedLookups > 0 ? { owedLookups } : {}),
    ...((counted.rolesByThePlatform ?? 0) > 0
      ? { rolesByThePlatform: counted.rolesByThePlatform }
      : {}),
    ...((counted.rolesLinked ?? 0) > 0 ? { rolesLinked: counted.rolesLinked } : {}),
    ...((counted.relationsByThePlatform ?? 0) > 0
      ? { relationsByThePlatform: counted.relationsByThePlatform }
      : {}),
    ...((counted.relationsLinked ?? 0) > 0 ? { relationsLinked: counted.relationsLinked } : {}),
    ...((counted.tasksByThePlatform ?? 0) > 0
      ? { tasksByThePlatform: counted.tasksByThePlatform }
      : {}),
    ...((counted.emailsTiedLate ?? 0) > 0 ? { emailsTiedLate: counted.emailsTiedLate } : {}),
    ...((counted.pricesLinked ?? 0) > 0 ? { pricesLinked: counted.pricesLinked } : {}),
    ...((counted.personContactsLinked ?? 0) > 0
      ? { personContactsLinked: counted.personContactsLinked }
      : {}),
    ...((counted.personAccountsUpdated?.rows ?? 0) > 0
      ? { personAccountsUpdated: counted.personAccountsUpdated?.rows }
      : {}),
    ...(counted.leftToThePlatform ? { leftToThePlatform: counted.leftToThePlatform } : {}),
    ...((counted.relationsMayBeUntied ?? 0) > 0
      ? { relationsMayBeUntied: counted.relationsMayBeUntied }
      : {}),
    ...(aboveRecords !== undefined ? { aboveRecords } : {}),
    storage:
      storage.verdict === 'unread'
        ? { verdict: 'unread', estimateMB: storage.estimateMB, unread: storage.unread }
        : plan.totalRows === 0
          ? { verdict: 'fits', estimateMB: 0 }
          : {
              verdict: storage.verdict,
              estimateMB: storage.estimateMB,
              maxMB: storage.maxMB,
              remainingMB: storage.remainingMB,
              // What the gate took off what the target says before it judged
              // the records, for the page and the command line to say beside it.
              ...storageCountedOf(storage),
            },
    emails: emails.map((email) => ({
      limit: email.limit,
      emails: email.emails,
      verdict: email.verdict,
      ...(email.remaining !== undefined ? { remaining: email.remaining } : {}),
      ...(email.max !== undefined ? { max: email.max } : {}),
      ...(email.alertsCounted ? { alertsCounted: true as const } : {}),
      objects: email.objects.map(({ objectApiName, perRecord }) => ({ objectApiName, perRecord })),
      ...(email.unread !== undefined ? { unread: email.unread } : {}),
    })),
    ...(emailsUnread !== undefined ? { emailsUnread } : {}),
    ...(emailsGate?.deliverability ? { deliverability: emailsGate.deliverability } : {}),
    // What of a sandbox still names production, which what runs may call: said, never asked.
    ...(endpoints !== undefined ? { endpoints } : {}),
    ...(unwritable.length > 0 ? { unwritable } : {}),
    ...(heldBack.length > 0 ? { heldBack } : {}),
    ...(total > 0
      ? {
          apiRequests: {
            ...(api.verdict === 'unread'
              ? { verdict: 'unread' as const, estimate: api.estimate, unread: api.unread }
              : {
                  verdict: api.verdict,
                  estimate: api.estimate,
                  remaining: api.remaining,
                  max: api.max,
                }),
            ...(readsAgain !== undefined ? { readsAgain } : {}),
            ...(counted.carriesDeletions ? { deletionsNotCounted: true as const } : {}),
            ...('observeSkipped' in api && api.observeSkipped
              ? { observeSkipped: true as const }
              : {}),
            // Said apart as seed and clone say it: the read after the run
            // was in the price, and nothing showed what of it was that read.
            ...(api.parts ? { parts: { ...api.parts } } : {}),
          },
        }
      : {}),
    verdict,
    ...(checkpointFailed !== undefined ? { checkpointUnread: checkpointFailed } : {}),
    ...(readAs !== undefined ? { readAs } : {}),
  };
  return {
    check,
    plan,
    storage,
    emails,
    api,
    ...(checkpoint !== undefined ? { checkpoint } : {}),
    ...(checkpointFailed !== undefined ? { checkpointFailed } : {}),
    ...(runEmails !== undefined ? { runEmails } : {}),
    emailsAccepted: measures.emails.accepted,
    ...(counted.deletions !== undefined ? { deletions: counted.deletions } : {}),
  };
}

/**
 * Why a run's gate stopped it before its first write: the code it is stopped
 * with on the error channel, each worded by the page in the interface
 * language (`error-hints.ts`) — Forge's gate codes, under Sync's name.
 */
export type SyncGateCode =
  | 'SYNC_STORAGE_EXCEEDED'
  | typeof API_BUDGET_EXCEEDED
  | 'SYNC_TARGET_UNWRITABLE'
  | 'SYNC_EMAILS_EXCEEDED'
  | typeof EMAILS_NOT_ACCEPTED
  | 'SYNC_WRITE_DECLINED'
  | 'SYNC_CONFIRMATION_UNAVAILABLE'
  | typeof CHECKPOINT_REFUSED
  | StagingStopCode
  | MuteRefusalCode;

/**
 * Who answers for a run before it writes:
 * - `ask`: a run from the page, a re-run or a Quick Sync, whose user is
 *   asked past the setting's volume, near the storage, when the storage could
 *   not be read, past a daily email limit, when what is left of one, or the
 *   target's automation, could not be read, or when the target would deliver
 *   the emails of what still runs: the answer then sends them;
 * - `unattended`: a schedule's or a pipeline's run, which nobody watches: it
 *   is refused past a daily email limit, where every record past it would be
 *   refused by the flow that sends, and where the target would deliver the
 *   emails of what still runs unless an Approval answered for them; it goes
 *   on otherwise, as it was set up;
 * - `refuse`: the command line, refused past either limit, as a clone is, and
 *   for those emails without `--accept-emails`.
 *
 * Past the storage the target has left, every one of them is refused.
 */
export type SyncGatePolicy = 'ask' | 'unattended' | 'refuse';

/**
 * What the gate came to: the run goes on, or it stops before its first
 * write, and why. `checkpoint` is the checkpoint it took first: the run's to
 * point at once it has written, and to delete when it stops before writing
 * — its lease refused after the take — as it then wrote nothing.
 * `refusal` is the take's own refusal of one stopped for its checkpoint.
 * `emails` is what became of its emails: what the check after the lease and
 * the audit entry read. Absent when there is nothing to say of them.
 */
export type SyncGateAnswer =
  | { go: true; asked: boolean; checkpoint?: RunCheckpointTaken; emails?: RunEmailsSaid }
  | {
      go: false;
      code: SyncGateCode;
      message: string;
      refusal?: CheckpointRefusal;
      checkpoint?: RunCheckpointTaken;
      emails?: RunEmailsSaid;
    };

/** A reason the gate stops a run before its first write, as its answer carries it. */
export type SyncGateStop = Omit<Extract<SyncGateAnswer, { go: false }>, 'go'>;

/**
 * A simulation a pipeline's dry run asked for, and what its run, which nobody
 * watches, would be stopped for at its gate: the simulation alone says what
 * the Sync page would ask about.
 */
export type PipelineSyncSimulation = SyncSimulationResult & {
  gateStops?: readonly SyncGateStop[];
};

/**
 * Every reason the gate stops a measured run for before any question is put,
 * in the order it meets them: an object the target takes none of, the
 * checkpoint asked first, the data storage, the API requests, and, for a run
 * nobody answers for, the emails past a daily limit and those the target
 * delivers. {@link gateSyncWrite} stops the run with the first; the command
 * line names each other one beside it. Stopped for the first alone, a run of
 * the command line said one code, and a CI job that answered it was refused
 * again for the next.
 */
export function syncGateStops(
  measured: MeasuredSyncWrite,
  input: { policy: SyncGatePolicy; org: string; emailsLiftedBy?: string },
): SyncGateStop[] {
  const { check, storage, emails, plan, api } = measured;
  const stops: SyncGateStop[] = [];
  // An object the target takes none of stops the run unless the user, asked,
  // leaves it out: nobody watches a scheduled run or the command line, and a
  // run with nothing else to write has nothing to go on with.
  const unwritable = check.unwritable ?? [];
  if (unwritable.length > 0 && (input.policy !== 'ask' || check.total === 0)) {
    stops.push({
      code: 'SYNC_TARGET_UNWRITABLE',
      message: unwritableRefusal(unwritable, input.org, check.heldBack),
    });
  }
  if (check.total === 0) return stops;
  // The checkpoint asked first, refused at its scope or unread: the run is
  // refused before its question, whoever answers for it, as the option
  // promised a rewind the run could not then have.
  if (measured.checkpointFailed !== undefined) {
    stops.push({ code: CHECKPOINT_REFUSED, message: measured.checkpointFailed });
  } else {
    const refused = checkpointScopeStop(measured.checkpoint);
    if (refused) stops.push(refused);
  }
  if (plan.totalRows > 0 && storage.verdict === 'exceeds') {
    stops.push({
      code: 'SYNC_STORAGE_EXCEEDED',
      message:
        `The records to write take about ${formatMB(storage.estimateMB)} MB of data storage, ` +
        `and ${input.org} has ${storage.remainingMB} MB left of ${storage.maxMB} MB` +
        `${storageCountedWords(storageCountedOf(storage), input.org)}: leave ` +
        `objects out, narrow their filters, or free data storage in ${input.org}. To copy a ` +
        `sample of the source that fits ${input.org} instead, use Forge with Depth ALL and a ` +
        'sample that fits the target (sandforge clone --depth all --fit share). Nothing was ' +
        'written.',
    });
  }
  // Past the requests the target has left today, whoever answers for it: it
  // would stop part way through, its records refused with REQUEST_LIMIT_EXCEEDED.
  // The rows a lock refuses go again past what was counted: said, with their
  // bound; so do the whole reads of the target the panel sends again, and
  // the deletions the run carries, told once the rest is written.
  const { readsAgain, deletionsNotCounted } = check.apiRequests ?? {};
  const overBudget = apiBudgetRefusal(
    api,
    input.org,
    [
      LOCK_RESENDS_NOT_COUNTED,
      ...(readsAgain !== undefined ? [targetReadsAgainNotCounted(readsAgain)] : []),
      ...(deletionsNotCounted ? [DELETIONS_NOT_COUNTED] : []),
    ].join(' '),
  );
  if (overBudget) stops.push({ code: API_BUDGET_EXCEEDED, message: overBudget });
  if (input.policy !== 'ask') {
    const over = emailRefusal(emails, input.org);
    if (over) {
      stops.push({ code: 'SYNC_EMAILS_EXCEEDED', message: `${over} Nothing was written.` });
    }
    // Past the limits no accord helps: said first, as what no flag lifts.
    const emailsGate = measured.runEmails?.gate;
    const stop = emailsGate?.stop;
    if (stop) {
      stops.push({
        code: stop.code,
        message: emailsRefusalWords(stop.message, 'sync', input.emailsLiftedBy),
        ...runEmailsSaidOf(emailsGate, false),
      });
    }
  }
  return stops;
}

/**
 * Hold a measured run to its policy: see {@link SyncGatePolicy}.
 *
 * @param input.org - The target, as the user knows it.
 * @param input.confirm - Puts the question (`ProductionGuard.confirmRun`); only the `ask` policy puts one.
 * @param input.emailsLiftedBy - What lifts the refusal for the emails where
 *   the run runs, where it is no flag (`emailsRefusalWords`).
 */
export async function gateSyncWrite(
  measured: MeasuredSyncWrite,
  input: {
    policy: SyncGatePolicy;
    org: string;
    orgTier: SafetyTier;
    confirm?: (question: WriteConfirmation) => Promise<RunConfirmationAnswer>;
    emailsLiftedBy?: string;
  },
): Promise<SyncGateAnswer> {
  const { check, storage, emails, api } = measured;
  const [stop] = syncGateStops(measured, input);
  if (stop) return { go: false, ...stop };
  const deletions = input.policy === 'ask' ? measured.deletions : undefined;
  if (check.total === 0 && !deletions) return { go: true, asked: false };
  const emailsGate = measured.runEmails?.gate;
  if (input.policy !== 'ask') {
    return { go: true, asked: false, ...runEmailsSaidOf(emailsGate, measured.emailsAccepted) };
  }
  const unwritable = check.unwritable ?? [];
  if (check.verdict === 'writes' && !deletions) {
    return { go: true, asked: false, ...runEmailsSaidOf(emailsGate, false) };
  }
  const line = largeVolumeThreshold(input.orgTier);
  const overEmails = emails.filter((email) => email.verdict === 'exceeds').map(overEmailOf);
  const unreadEmails = emails.filter((email) => email.verdict === 'unread').map(unreadEmailOf);
  const answer = input.confirm
    ? await input.confirm({
        stage: 'write',
        module: 'sync',
        org: input.org,
        orgTier: input.orgTier,
        objects: check.objects,
        total: check.total,
        ...(check.aboveRecords !== undefined ? { aboveRecords: check.aboveRecords } : {}),
        ...(line !== undefined && check.total > line ? { largeVolume: line } : {}),
        storage: confirmationStorageOf(storage),
        counted: true,
        ...(check.overwrites !== undefined ? { overwrites: check.overwrites } : {}),
        ...(check.owedLookups !== undefined ? { owedLookups: check.owedLookups } : {}),
        ...(deletions ? { deletions } : {}),
        ...(overEmails.length > 0 ? { emails: overEmails } : {}),
        ...(unreadEmails.length > 0 ? { emailsUnread: unreadEmails } : {}),
        ...(check.emailsUnread !== undefined ? { emailsUncounted: check.emailsUnread } : {}),
        ...(check.alreadyCopied > 0 ? { alreadyCopied: check.alreadyCopied } : {}),
        ...((check.alreadyLinked ?? 0) > 0 ? { alreadyLinked: check.alreadyLinked } : {}),
        ...(check.alreadyLinkedToCopies
          ? { alreadyLinkedToCopies: check.alreadyLinkedToCopies }
          : {}),
        ...((check.rolesLinked ?? 0) > 0 ? { rolesLinked: check.rolesLinked } : {}),
        ...((check.relationsLinked ?? 0) > 0 ? { relationsLinked: check.relationsLinked } : {}),
        ...((check.pricesLinked ?? 0) > 0 ? { pricesLinked: check.pricesLinked } : {}),
        ...((check.personContactsLinked ?? 0) > 0
          ? { personContactsLinked: check.personContactsLinked }
          : {}),
        ...leftOutOfTheQuestion(check.leftToThePlatform),
        ...(check.relationsMayBeUntied !== undefined
          ? { relationsMayBeUntied: check.relationsMayBeUntied }
          : {}),
        ...(unwritable.length > 0 ? { unwritable } : {}),
        // Left out of `objects`, and written none of: the question that
        // leaves their parent out says them, as its refusal does.
        ...(check.heldBack !== undefined && check.heldBack.length > 0
          ? { heldBack: check.heldBack }
          : {}),
        ...confirmationApiOf(api),
        ...(measured.checkpoint !== undefined ? { checkpoint: measured.checkpoint } : {}),
        ...emailsGate?.confirmation,
      })
    : 'unavailable';
  if (answer === 'confirmed') {
    // The question said them: its answer is the accord, and only then.
    return {
      go: true,
      asked: true,
      ...runEmailsSaidOf(emailsGate, emailsGate?.verdict === 'asks'),
    };
  }
  const unsent = runEmailsSaidOf(emailsGate, false);
  return answer === 'declined'
    ? {
        go: false,
        code: 'SYNC_WRITE_DECLINED',
        message: 'The sync was cancelled before it wrote anything. Nothing was written.',
        ...unsent,
      }
    : {
        go: false,
        code: 'SYNC_CONFIRMATION_UNAVAILABLE',
        message:
          'The sync needed a confirmation before it wrote, and there was no one to ask. ' +
          'Nothing was written.',
        ...unsent,
      };
}

/** Why the target takes none of an object's records, in a sentence of the refusal. */
const UNWRITABLE_WHY: Record<SyncUnwritableReason, (org: string, key?: string) => string> = {
  notInTarget: (org) => `${org} has no such object, or the user the run writes as cannot see it`,
  notCreateable: (org) => `the user the run writes as may not create its records in ${org}`,
  notUpdateable: (org) => `the user the run writes as may not edit its records in ${org}`,
  unread: (org) => `${org} did not describe it, so what it takes could not be told`,
  noFieldToSet: (org) =>
    `the describe ${org} gives of it names no field the user the run writes as may set, so ` +
    'which of its fields hold an email address, a phone number or a personal value could not be told',
  notAKey: (org, key) =>
    `its upsert matches on ${key ?? 'a field'}, neither an External ID nor an idLookup field in ${org}`,
  notAMatchKey: (org, key) =>
    `it is matched on ${key ?? 'a field'}, which ${org} cannot find a record by as the run writes it`,
};

/**
 * The refusal of a run some of whose objects the target takes none of: each
 * named, with why and its records, the rows of the objects after them it
 * would hold back, and what to do. A run went on to write the objects before
 * them, then had every record of theirs refused.
 *
 * @param heldBack - The rows the objects left out would hold back: refused
 *   with no word of them, a run named the account it could not write and not
 *   the contacts it would write none of.
 */
export function unwritableRefusal(
  unwritable: ReadonlyArray<{
    objectApiName: string;
    rows: number;
    why: SyncUnwritableReason;
    key?: string;
  }>,
  org: string,
  heldBack: ReadonlyArray<{
    objectApiName: string;
    rows: number;
    parent: string;
    field: string;
    parents?: ReadonlyArray<{ parent: string; field: string; rows: number }>;
  }> = [],
): string {
  const named = unwritable
    .map(
      ({ objectApiName, rows, why, key }) =>
        `${objectApiName} (${rows} record${rows === 1 ? '' : 's'}): ${UNWRITABLE_WHY[why](org, key)}`,
    )
    .join('; ');
  const pronoun = unwritable.length === 1 ? 'it' : 'them';
  // No access lifts a key the target does not match on. Where both kinds
  // stand, each way names the objects it lifts: one sentence of access for
  // all of them sent the user to give access that left the key refused.
  const isKey = (why: SyncUnwritableReason): boolean => why === 'notAKey' || why === 'notAMatchKey';
  const keyed = unwritable.filter(({ why }) => isKey(why));
  const closed = unwritable.filter(({ why }) => !isKey(why));
  const mixed = keyed.length > 0 && closed.length > 0;
  const namesOf = (objects: typeof unwritable): string =>
    objects.map(({ objectApiName }) => objectApiName).join(' and ');
  const access = `give the user SandForge writes as access to ${mixed ? namesOf(closed) : pronoun} in ${org}`;
  // Fields to match on are refused to a run that writes both ways, whatever
  // the target (`syncMatchKeyRefusal`).
  const key =
    `match ${mixed ? `${namesOf(keyed)} ` : ''}on an External ID field of ${org} ` +
    'or, in a run that writes one way only, on other fields';
  const way = mixed ? `${access}, or ${key}` : keyed.length > 0 ? `or ${key}` : `or ${access}`;
  const leftOut = new Set(unwritable.map(({ objectApiName }) => objectApiName));
  const whose = ({ parent, field }: { parent: string; field: string }): string =>
    `whose ${field} names ${/^[aeiou]/i.test(parent) ? 'an' : 'a'} ${parent} record ` +
    (leftOut.has(parent) ? 'left out' : 'held back');
  // Each object and lookup with its rows: named by the first alone, the
  // refusal said 13 prices held back by Pricebook2Id where 9 were by Product2Id.
  const held = heldBack
    .flatMap(({ objectApiName, rows, parent, field, parents }) =>
      (parents ?? [{ parent, field, rows }]).map(
        (one) => `${one.rows} ${objectApiName} record${one.rows === 1 ? '' : 's'}, ${whose(one)}`,
      ),
    )
    .join('; ');
  // An object the target has not is deployed from the source, which no
  // access gives it: the refusal named only the access and leaving it out.
  // Nor does a deployment make an object of Salesforce's own, which a feature
  // of the org gives: none is named for it.
  const absent = unwritable.filter(
    ({ objectApiName, why }) => why === 'notInTarget' && /__\w+$/.test(objectApiName),
  );
  const flags = absent.map(({ objectApiName }) => ` --deploy CustomObject:${objectApiName}`);
  const deploy =
    absent.length > 0
      ? ` Where ${org} has not ${namesOf(absent)}, Compare deploys ${absent.length === 1 ? 'it' : 'them'} ` +
        'from the source: on its page, tick Data Model, compare, then Deploy from Diff; on a ' +
        `command line, sandforge compare --source <alias> --target <alias>${flags.join('')}`
      : '';
  return (
    `${org} would take no record of ${unwritable.length === 1 ? 'one object' : `${unwritable.length} objects`} ` +
    `the sync writes — ${named}.` +
    (held !== '' ? ` Left out, ${pronoun === 'it' ? 'it holds' : 'they hold'} back ${held}.` : '') +
    ` Leave ${pronoun} out of the run, ${way}.${deploy}${deploy && '.'} Nothing was written.`
  );
}

/**
 * What a run's checks are, as the orchestrator holds a run to them before
 * its first write (`SyncOrchestratorDeps.writeGate`), and measures a
 * simulation by them.
 */
export interface SyncWriteGate {
  /** Whether someone answers for the run: what only a question says is then read for it. */
  readonly asks?: boolean;
  /** Measure the records a simulation counted, asking nobody. */
  measure(counted: SyncCountedWrite): Promise<SyncWriteCheck>;
  /**
   * Measure the records a run counted, and say whether it writes: with what
   * the gate weighed a record of each object at, in bytes (`rowBytesOf`),
   * which the run's end is weighed by for the storage gates after it.
   */
  hold(counted: SyncCountedWrite): Promise<{
    check: SyncWriteCheck;
    answer: SyncGateAnswer;
    rowBytes?: Readonly<Record<string, number>>;
  }>;
}

/**
 * A run's checks against one target, under one policy.
 *
 * @param measures - What is read of the target ({@link SyncWriteMeasures}).
 * @param decide - Who answers for the run ({@link gateSyncWrite}).
 * @param wouldStop - Told, of a simulation measured, every reason its run
 *   would be stopped for under that policy, none of them stopping it.
 */
export function syncWriteGate(
  measures: SyncWriteMeasures,
  decide: Parameters<typeof gateSyncWrite>[1],
  wouldStop?: (stops: readonly SyncGateStop[]) => void,
): SyncWriteGate {
  return {
    asks: decide.policy === 'ask',
    measure: async (counted) => {
      const measured = await measureSyncWrite(counted, measures);
      wouldStop?.(syncGateStops(measured, decide));
      return measured.check;
    },
    hold: async (counted) => {
      const measured = await measureSyncWrite(counted, measures);
      const answer = await gateSyncWrite(measured, decide);
      return {
        check: measured.check,
        answer: await takeSyncCheckpoint(measured, answer, measures.checkpointFirst),
        rowBytes: rowBytesOf(measured.plan),
      };
    },
  };
}

/**
 * The take of the checkpoint a run asked for first, once its gate let it
 * write: after its question, so that nothing others change while a person
 * reads it is held as the run's T0, and before the mute's lease, which a run
 * that takes it after its gate (`mutingSyncWriteGate`) takes last. Refused,
 * failed, or stopped by the run's Stop, it stops the run with nothing
 * written and nothing assigned; a run that writes nothing takes none.
 */
export async function takeSyncCheckpoint(
  measured: Pick<MeasuredSyncWrite, 'checkpoint'>,
  answer: SyncGateAnswer,
  checkpointFirst: Pick<SyncCheckpointFirst, 'take'> | undefined,
): Promise<SyncGateAnswer> {
  const planned = measured.checkpoint;
  if (!answer.go || planned === undefined || checkpointFirst === undefined) return answer;
  const took = await takeCheckpointFirst(() => checkpointFirst.take(planned));
  return 'stop' in took ? { go: false, ...took.stop } : { ...answer, checkpoint: took.checkpoint };
}

/** What a run writes of each object it writes: it inserts, upserts, updates — and deletes, mirroring. */
export function syncRunWrites(_objectApiName: string, write: ForgeAutomationWrite): boolean {
  return write === 'insert' || write === 'update' || write === 'delete';
}

/** A Sync run's gate that mutes the target's automation, and how its lease is given back. */
export interface MutingSyncWriteGate {
  gate: SyncWriteGate;
  /**
   * Give the lease back once the run ends, whatever it ended on: what the
   * run muted, or undefined when it never reached its gate.
   */
  release(): Promise<MutedAutomation | undefined>;
  /**
   * The lease the gate took as it let the run write, as Forge's write gate
   * answers it: how many permission sets it assigned the user the run writes
   * as, and how to give it back — right after the last write, before the run
   * reads back the record types the target gave, so that the bypass is held
   * no longer than the writes. Undefined until the gate took one, and for a
   * run with nothing to mute. Given back so, the lease is not given back
   * twice: `release` then answers what it gave back.
   */
  lease(): ForgeWriteGateAnswer['lease'];
}

/** The mute of a run a simulation measures ({@link simulatedMute}). */
export interface SimulatedMute {
  /** What the target runs, as the run's gate reads it: what the mute keeps quiet held quiet. */
  readAutomation: SyncWriteMeasures['readAutomation'];
  /** The mute's plan once made, which the requests count the lease of. */
  mutePlan: NonNullable<SyncWriteMeasures['mutePlan']>;
  /** The mute, planned once, and why the run would be refused for it. */
  planned: () => Promise<{ mute?: RunMute; refused?: string }>;
}

/**
 * The mute a run would take, for a simulation of it: planned once, from what
 * the target runs on `objects`, nothing assigned. One the run would be
 * refused for leaves the target as it is, and says why.
 *
 * @param plan - The mute of a run writing the objects read; throws `MuteRefusedError` when refused.
 */
export function simulatedMute(
  readAutomation: SyncWriteMeasures['readAutomation'],
  objects: readonly string[],
  plan: (read: RunEmailsInput['read']) => Promise<RunMute>,
): SimulatedMute {
  let planning: ReturnType<SimulatedMute['planned']> | undefined;
  let made: RunMute | undefined;
  const planned: SimulatedMute['planned'] = () =>
    (planning ??= (async () => {
      const read = await readAutomation(objects).catch((err: unknown) => ({
        unread: err instanceof Error ? err.message : String(err),
      }));
      try {
        made = await plan(read);
        return { mute: made };
      } catch (err: unknown) {
        if (!isMuteRefusedError(err)) throw err;
        return { refused: err.message };
      }
    })());
  return {
    readAutomation: async (asked) => {
      const view = (await planned()).mute?.automation;
      return view && asked.every((name) => view.objectsRead.includes(name))
        ? automationOn(view, asked)
        : readAutomation(asked);
    },
    mutePlan: () => made?.plan,
    planned,
  };
}

/**
 * The gate of a run asked to mute the target's automation. As the gate holds
 * the run, before its first write, the mute is planned from what the target
 * runs on the objects it writes (`plan`), and the gate measures the run on
 * that read with what the mute keeps quiet held quiet: what still runs is
 * what it counts the emails of, and what the checkpoint it takes first holds
 * the creations of. Once the gate lets the run write and the checkpoint is
 * taken, the lease is: the shortest window the bypass is held, and none at
 * all for a run whose checkpoint is refused. Refused — a production org, a
 * user who cannot assign, a set that cannot be assigned — the run stops at
 * its gate, nothing written, and its answer names the checkpoint taken
 * before the lease was refused, for the run to delete. Read back, a lease
 * that does not hold a set it was to assign may leave running a sender no
 * one was asked about: the run stops the same way.
 *
 * @param build - The run's gate, over the reader of the target's automation it is given,
 *   and the mute's plan once planned, which its requests count the lease of.
 * @param plan - The mute of a run writing the objects read; throws `MuteRefusedError` when refused.
 * @param emails.target - The org, as the refusal for the emails names it.
 * @param emails.liftedBy - What lifts that refusal where the run runs, where it is no flag.
 */
export function mutingSyncWriteGate(
  build: (
    readAutomation: SyncWriteMeasures['readAutomation'],
    mutePlan: NonNullable<SyncWriteMeasures['mutePlan']>,
  ) => SyncWriteGate,
  readAutomation: SyncWriteMeasures['readAutomation'],
  plan: (read: RunEmailsInput['read']) => Promise<RunMute>,
  runId: string,
  emails: { target: string; liftedBy?: string },
): MutingSyncWriteGate {
  let mute: RunMute | undefined;
  let held: HeldMute | undefined;
  let muted: MutedAutomation | undefined;
  /** What the target runs on the objects the run writes, before the mute holds it. */
  let automation: RunEmailsInput['read'] | undefined;
  const gate = build(
    async (objects) => {
      const view = mute?.automation;
      if (view && objects.every((name) => view.objectsRead.includes(name))) {
        return automationOn(view, objects);
      }
      return readAutomation(objects);
    },
    () => mute?.plan,
  );
  const refusedBy = (err: unknown): SyncGateAnswer => {
    if (!isMuteRefusedError(err)) throw err;
    return { go: false, code: err.code, message: err.message };
  };
  return {
    gate: {
      ...(gate.asks !== undefined ? { asks: gate.asks } : {}),
      measure: (counted) => gate.measure(counted),
      hold: async (toWrite) => {
        const counted = withPersonAccountsUpdated(toWrite);
        const objects = counted.objects
          .filter((object) => object.rows > 0)
          .map((object) => object.objectApiName);
        if (!mute && objects.length > 0) {
          automation = await readAutomation(objects).catch((err: unknown) => ({
            unread: err instanceof Error ? err.message : String(err),
          }));
          try {
            mute = await plan(automation);
            muted = mute.muted;
          } catch (err: unknown) {
            return { check: await gate.measure(toWrite), answer: refusedBy(err) };
          }
        }
        const answer = await gate.hold(toWrite);
        if (answer.answer.go && mute?.prepared && !held) {
          try {
            held = await mute.prepared.acquire(runId);
            muted = held.outcome;
          } catch (err: unknown) {
            const { checkpoint } = answer.answer;
            return {
              check: answer.check,
              answer: { ...refusedBy(err), ...(checkpoint ? { checkpoint } : {}) },
            };
          }
          // The lease read back against its plan, before the first write.
          const { checkpoint, emails: said } = answer.answer;
          const { deliverability } = answer.check;
          const writes = syncWritesOf(counted);
          const relit =
            mute.plan && automation && 'objects' in automation
              ? deliverabilityAfterLeaseStop({
                  planned: deliverability?.senders ?? [],
                  held: emailSendersOf(
                    stillRunningOf(automation, heldPlanOf(mute.plan, held.outcome), writes),
                    { writes },
                  ),
                  ...(deliverability ? { reading: deliverability.reading } : {}),
                  accepted: said?.accepted === true,
                  target: emails.target,
                  run: 'sync',
                })
              : undefined;
          if (relit) {
            return {
              check: answer.check,
              answer: {
                go: false,
                code: relit.code,
                message: emailsRefusalWords(relit.message, 'sync', emails.liftedBy),
                ...(checkpoint ? { checkpoint } : {}),
                ...(said ? { emails: said } : {}),
              },
            };
          }
        }
        return answer;
      },
    },
    release: async () => {
      if (held) muted = await held.release();
      return muted;
    },
    lease: () => {
      const taken = held;
      if (!taken) return undefined;
      return {
        assigned: taken.outcome.assigned.length,
        giveBack: async () => {
          muted = await taken.release();
          return muted;
        },
      };
    },
  };
}

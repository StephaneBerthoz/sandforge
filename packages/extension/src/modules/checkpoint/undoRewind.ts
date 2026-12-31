/**
 * Undo a rewind: take back what it did to the org, from its journal
 * (`rewindJournal.ts`) — bring back from the recycle bin what it deleted,
 * give what it wrote over the values those records held before it, send back
 * to the bin what it brought back — and leave what anyone changed since it as
 * they made it.
 *
 * It composes the bricks a Sync run's removal goes through, in that removal's
 * order (`removeSyncRun`): the removal of what the rewind brought back reads
 * its records first; in its sweep, before its first delete, what the rewind
 * deleted comes back, parents first — a record it wrote over may name one of
 * them — then what it wrote over gets its values back, a chunk of 2,000 a
 * call, as the rewind gave them; then the removal deletes, children first.
 * What the rewind gave back once records hanging from it that it deleted were
 * gone — values they held in place — gets its values back before those
 * records come back (`heldInPlaceOrder`): the org takes a value a child needs
 * before the child, and refuses one a child forbids while it is there.
 * Each brick holds the records to the rewind's span, from its first pass's
 * start to its last write, and leaves one changed after it as it is
 * (`includeChanged: false`): a colleague's change made since the rewind stays
 * theirs, and is counted. What the undo's own undeletes restamp of what it
 * gives back — a lookup the rewind's delete cleared on a field the checkpoint
 * does not compare, which an undelete puts back — is read before each
 * give-back, and taken for the undo's doing.
 *
 * What the rewind brought back for a moment and deleted again — a carrier,
 * a record the checkpoint does not hold that had taken records of it along —
 * stays in the bin, and so does what went back there with it. What the
 * rewind gave back of what it took along it moved off it: that goes back to
 * the bin on its own (`carriedAlone`), its lookup to the carrier not given
 * back — the org refuses a lookup to a record in the bin. A value from before
 * that names any record the undo leaves in the bin is left as it is.
 *
 * A custom setting's rows go the other way round: what the rewind brought
 * back of them goes back to the bin first, then what it deleted comes back
 * and what it wrote over gets its values back. A row holds a key — a
 * hierarchy's owner, a list's name — that a live row of the same key keeps
 * from it: Salesforce refuses the undelete of a hierarchy's row over a live
 * row of its owner, `DUPLICATE_VALUE`, and takes a list's row back beside
 * a row of its name (P-C2). Brought back first, on the memory org held to
 * those answers, the org default and the profile rows a rewind had deleted
 * were refused, and once the rows it brought back went to the bin the org
 * default and that profile had no row at all. A row holds no
 * lookup and nothing hangs from it, so no other record waits on the order.
 * The other objects keep theirs: deleted before what it deleted came back,
 * a parent the rewind brought back would keep for good in the bin a child
 * the rewind had deleted on its own (F41), and a record it wrote over would
 * name a record still in the bin.
 *
 * The links between files and records the rewind wrote on its own are taken
 * back last but one: the links it inserted again removed before anything
 * goes back to the bin, the links it removed inserted again — each under a
 * new Id, as Salesforce brings no link back from the recycle bin (P-A3) —
 * and the sharing it gave back given the sharing from before, once the files
 * and records they tie are back. A file the rewind deleted comes back with
 * its links, a file it brought back goes back to the bin with them, as any
 * record (P-A1).
 *
 * Once through, it reads again by their ids the records it gave back, and
 * compares the values the org holds with those from before the rewind: a
 * field the org's automation set again on save, or one someone changed
 * meanwhile, is named, by who last changed it. What it brought back and
 * sent back the bricks read just before and after their writes.
 *
 * What it did, and what it left, goes into the journal, as a Sync run's
 * removal keeps its own: an undo stopped part way is taken up by the next one,
 * which reads what the first wrote as no change since the rewind.
 *
 * The org's lock is taken for it (`OrgCheckpointStore.lock`), and the guards
 * of a rewind are passed before it (`checkpointGuard.ts`): it checks only
 * that the lock it is handed is the checkpoint's org's.
 */

import {
  encryptedViewWords,
  type CheckpointObject,
  type ForgeRemovalSpan,
  type ForgeUndoObjectResult,
  type ForgeUndoStatus,
  type RewindFilesResult,
  type SyncRestoreObjectResult,
  type SyncUndeleteObjectResult,
  type UndoKeptRecords,
} from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { valuesRefusedOf } from '../../core/common/fieldsRefused.js';
import { OrgClock } from '../../core/common/orgClock.js';
import { mayPassByTheNextRun } from '../../core/common/passingFailure.js';
import {
  ACCOUNT_CONTACT_RELATION,
  EMAIL_MESSAGE,
  TASK,
} from '../../core/common/platformRecords.js';
import { EMAIL_TASK_FIELD } from '../../core/common/emailTasks.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { readColumnsApart } from '../../core/common/wideRead.js';
import { ChangesAhead } from '../../core/removal/changesAhead.js';
import { neverByItsOwnUndelete } from '../../core/removal/recycleBin.js';
import { describedOnce } from '../dataops/erasureHistory.js';
import { idLists, RECORDS_PER_CALL } from '../dataops/RecordRemoval.js';
import {
  CLOCK_LEEWAY_MS,
  removeRunRecords,
  type RemovalOrg,
  type RunRemovalOptions,
  type RunRemovalOutcome,
} from '../forge/ForgeRunRemoval.js';
import { changesOneByOne, OthersMeanwhile, type ReadsChanges } from '../forge/changedMeanwhile.js';
import { automationNames, redatedMerged } from '../forge/changedWhileWriting.js';
import { removalStatus } from '../forge/removalOutcome.js';
import type { SyncRunRemovalState } from '../sync/SyncRunCreations.js';
import { withRestore, withUndelete } from '../sync/SyncRunRemoval.js';
import {
  maskedEncryptedFields,
  mayBeMaskOf,
  viewsEncryptedDataOnce,
} from '../sync/encryptedFields.js';
import {
  orgAheadOf,
  restoreOverwrites,
  runEndOnOrgClock,
  sameValue,
  stampsWritten,
  writerOnce,
  type BackupReader,
  type SyncRestoreOutcome,
} from '../sync/SyncRunRestore.js';
import {
  undeleteRunDeletions,
  type SyncUndeleteOutcome,
  type UndeleteCall,
} from '../sync/SyncRunUndelete.js';
import { byAPerson, WHO_CHANGED_COLUMNS, WrittenOverChanges } from '../sync/writtenOverChanges.js';
import {
  addWritten,
  insertFileLinks,
  nothingWritten,
  removeFileLinks,
  shareFileLinks,
  type FileLinksOrg,
  type FileLinksWritten,
} from './fileLinksWrite.js';
import type { CheckpointFolder, OrgLock } from './OrgCheckpointStore.js';
import { relationsNotBack } from './relationsBack.js';
import {
  reopenRewindJournal,
  spoolUndoPlans,
  type RewindJournal,
  type RewindJournalFacts,
  type SpooledUndoPlans,
} from './rewindJournal.js';
import { SNAPSHOT_CHUNK_IDS } from './snapshotIndex.js';
import { allKeepLastChange, readingByStamp } from '../../core/common/readByStamp.js';
import { DUPLICATE_SET_OBJECT, itemsNotBack, setsLeftOf } from './rewindDuplicateSets.js';
import { RecordKeySet, type IdSpool } from './spooledRunRecords.js';
import { typedGivenBack, typedNotes, type TypedSinceStop } from './typedSinceStop.js';
import { emailsBeforeTheirTasks } from './broughtBackAlong.js';
import { TasksBackWithEmails } from './tasksBackWithEmails.js';
import { landedLate } from './undoUnderway.js';
import { heldOnUndo, type HeldOnUndo } from './undoHeld.js';
import { KeptByAnUndo } from './undoKept.js';

/** How far apart the org's dates are kept, in milliseconds: it dates to the second. */
const ORG_DATE_GRAIN_MS = 1_000;

/** What an undo is given. */
export interface UndoRewindInput {
  /** The checkpoint the rewind was to. */
  folder: CheckpointFolder;
  rewindId: string;
  /** The lock of the checkpoint's org, held for the undo. */
  lock: OrgLock;
  /**
   * The checkpoint's objects, children first (`OrgCheckpoint.objects`): what
   * comes back from the recycle bin comes parents first, and a custom
   * setting's rows once what goes back to the bin is gone.
   */
  objects: ReadonlyArray<
    Pick<CheckpointObject, 'objectApiName' | 'readOrder' | 'customSetting'> &
      Partial<Pick<CheckpointObject, 'fields'>>
  >;
  /**
   * The org; its inserts are what the links the rewind removed are inserted
   * again through: an org that takes none has them refused, named.
   */
  org: RemovalOrg & Partial<Pick<FileLinksOrg, 'create'>>;
  /** Takes records out of the recycle bin by their ids (`conn.soap.undelete`). */
  undelete: UndeleteCall;
  /** Told, before the first undelete, of the records that come back with one it brings back. */
  alongside?: (ids: readonly string[]) => Promise<void>;
  /** Stops the undo before its next call to the org. */
  signal?: AbortSignal;
  /** Told how many of what goes back to the bin are settled, after each step. */
  onProgress?: RunRemovalOptions['onProgress'];
  /** Asked before the first write when the user may not delete some objects' records. */
  onUndeletable?: RunRemovalOptions['onUndeletable'];
  /**
   * The smaller calls its removal may send when the org's automation refuses
   * a call for a Salesforce limit: from the requests the undo read of the
   * org (`splitAllowanceOf`). Absent, the removal's own 2 000.
   */
  splitting?: RunRemovalOptions['splitting'];
  /**
   * The users whose writes are the undo's own (`rewindWriters`): given, what
   * anyone else changes between its read of a record and its write of it is
   * left as they made it (`SyncRestoreInput.readAgainBut`).
   */
  own?: readonly string[];
  /** Reads what others change as the undo goes, five objects a call; one by one through {@link org} when absent. */
  readsChanges?: ReadsChanges;
}

/**
 * Records of one object the undo gave back that still differ from how they
 * were before the rewind, read again once it was through: the org's
 * automation set a field again on save, someone changed it meanwhile, or the
 * org no longer takes a value from before (which the give-back says why).
 */
export interface UndoResidual {
  objectApiName: string;
  /** How many. */
  count: number;
  /** Their ids, the first {@link RESIDUAL_IDS_KEPT} of them. */
  ids: string[];
  /** Who last changed them, by User Id, and how many each. */
  by: Record<string, number>;
  /**
   * Set for records no one changed: duplicate record sets the undo brought
   * back short, without their items, which Salesforce does not bring back
   * (`notBack`), and relations of a contact it brought back that Salesforce
   * keeps in the bin, the account they name deleted too (`relationGone`).
   * Absent, records given back that still differ.
   */
  reason?: 'notBack' | 'relationGone';
  /** How many of what they held is gone, for {@link reason}, when the bin still lists them. */
  message?: string;
}

/** What an undo did. */
export interface UndoRewindOutcome {
  rewindId: string;
  /**
   * How it ended, as a rewind's removal ends (`withUndelete`, `withRestore`):
   * partial when it left a record as someone changed it since the rewind, or
   * one still differs once read again.
   */
  status: ForgeUndoStatus;
  /** What it sent back to the recycle bin, per object, children first. */
  deleted: ForgeUndoObjectResult[];
  /**
   * Of what it was to send to the recycle bin, per object, the records the
   * rewind made again with new Ids that are no longer in the org: deleted by
   * it, or gone with a record it deleted. Absent when there is none.
   */
  remade?: Array<{ objectApiName: string; count: number }>;
  /**
   * Of what it sent back to the recycle bin, per object, the records that had
   * gone there with a carrier the rewind brought back for a moment, which
   * stays there: back in the bin on their own. Absent when there is none.
   */
  carriedAlone?: Array<{ objectApiName: string; count: number }>;
  /**
   * Of what it sent back to the recycle bin, per object, the records that
   * went there with a record it deleted, as they had come back with it:
   * counted in {@link deleted}, never sent on their own. Absent when there is
   * none.
   */
  wentAlong?: Array<{ objectApiName: string; count: number }>;
  /**
   * Of what it brought back from the recycle bin, per object, the records
   * that came back with a record it brought back, as they had gone to the
   * bin with it: counted in {@link undeleted}, never brought back on their
   * own. Absent when there is none, and from a journal that did not name
   * them.
   */
  cameBackAlong?: Array<{ objectApiName: string; count: number }>;
  /** What it gave back its values from before the rewind, per object. */
  restored: SyncRestoreObjectResult[];
  /** What it brought back from the recycle bin, per object, parents first. */
  undeleted: SyncUndeleteObjectResult[];
  /**
   * What it took back of the links between files and records the rewind
   * wrote: the links it inserted again removed (`unlinked`), the links it
   * removed inserted again (`relinked`), the sharing it gave back given back
   * (`linksUpdated`). Absent when the rewind wrote no link.
   */
  files?: RewindFilesResult;
  residual: UndoResidual[];
  /** What it kept in the org for what hangs from it, per object (`undoHeld.ts`). Absent when nothing. */
  held?: HeldOnUndo[];
  /** How many records each part set out to take back. */
  planned: { remove: number; bringBack: number; giveBack: number };
  /**
   * The names of the users its counts name as the org's automation
   * (`redatedByAutomation`), and of those of {@link keptAsChanged}, by user
   * Id. Absent when they name none.
   */
  userNames?: Record<string, string>;
  /** The records it left as someone changed them, and who (`undoKept.ts`). Absent when it left none. */
  keptAsChanged?: UndoKeptRecords[];
  /** Per object, the records that hold what someone typed while the rewind was stopped (`typedSinceStop.ts`). */
  typedSinceStop?: TypedSinceStop;
  /** Why something could not be kept or read, said, never thrown. */
  notes: string[];
  /** Set when it stopped before its first write, as asked of objects the user may not delete. */
  stoppedForUndeletable?: true;
  /**
   * Set when all the rewind did is taken back, by this undo and those before
   * it, and each value they gave back was read again as it was before the
   * rewind: a read that failed, or a stop, leaves it unsaid.
   */
  takenBackWhole?: true;
  finishedAt: string;
}

/** Ids a residual names at most: the count says how many there are. */
export const RESIDUAL_IDS_KEPT = 50;

/** Columns past which a read by id names a quarter as many ids, as the give-back reads them. */
const WIDE_COLUMNS = 100;

/** A record by its first fifteen characters. */
function recordKey(id: string): string {
  return id.slice(0, 15);
}

/** A Salesforce id, of either length. */
const RECORD_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/**
 * `values` without the fields whose value from before names a record of
 * `compensated`: in the recycle bin before the rewind and after it, which
 * the undo leaves there. The org refuses a lookup to a record in the bin
 * (`ENTITY_IS_DELETED`, live): a contact a rewind brought back with an
 * account created since, then gave its own account back, held that account
 * from before, which its undo could not write.
 */
function withoutCompensated(
  values: BackupReader,
  compensated: Pick<RecordKeySet, 'has'>,
): BackupReader {
  return {
    batches: async (operationId, objectApiName, size) => {
      const batches = await values.batches(operationId, objectApiName, size);
      if (!batches) return null;
      return {
        async *[Symbol.asyncIterator]() {
          for await (const batch of batches) {
            yield batch.map((record) =>
              Object.fromEntries(
                Object.entries(record).filter(
                  ([field, value]) =>
                    field === 'Id' ||
                    typeof value !== 'string' ||
                    !RECORD_ID.test(value) ||
                    !compensated.has(value),
                ),
              ),
            );
          }
        },
      };
    },
  };
}

/** A removal that had nothing to delete: what goes back to the bin was nothing. */
function nothingRemoved(cancelled: boolean): RunRemovalOutcome {
  return {
    objects: [],
    cancelled,
    gone: [],
    stamps: {},
    left: async function* () {
      // Nothing was handed over.
    },
  };
}

/** Add one call's tally of an object to the object's. */
function addTally(into: SyncRestoreObjectResult, from: SyncRestoreObjectResult | undefined): void {
  if (!from) return;
  into.restored += from.restored;
  into.keptChanged += from.keptChanged;
  into.alreadyGone += from.alreadyGone;
  into.refused += from.refused;
  into.notKept += from.notKept;
  if (from.notReached) into.notReached = (into.notReached ?? 0) + from.notReached;
  if (from.restoredWithout)
    into.restoredWithout = (into.restoredWithout ?? 0) + from.restoredWithout;
  if (from.keptChangedDuring)
    into.keptChangedDuring = (into.keptChangedDuring ?? 0) + from.keptChangedDuring;
  if (from.redatedByAutomation)
    into.redatedByAutomation = redatedMerged(into.redatedByAutomation, from.redatedByAutomation);
  if (from.valuesRefused)
    into.valuesRefused = valuesRefusedOf([...(into.valuesRefused ?? []), ...from.valuesRefused]);
  for (const reason of from.reasons) {
    if (into.reasons.length < 5 && !into.reasons.includes(reason)) into.reasons.push(reason);
  }
}

/**
 * The ids of `objectApiName` in a plan, `size` at a time, those `keep` takes:
 * pages of the spool read again into chunks of `size`, so a chunk is whole
 * whatever the filter leaves of a page.
 */
async function* chunksOf(
  spool: Pick<IdSpool, 'pages'>,
  objectApiName: string,
  size: number,
  keep: (key: string) => boolean = () => true,
): AsyncGenerator<string[]> {
  let chunk: string[] = [];
  for await (const page of spool.pages(objectApiName, size)) {
    for (const id of page) {
      if (!keep(recordKey(id))) continue;
      chunk.push(id);
      if (chunk.length >= size) {
        yield chunk;
        chunk = [];
      }
    }
  }
  if (chunk.length > 0) yield chunk;
}

/**
 * The order an undo's sweep writes in, from its plans: what the rewind
 * deleted, parents first, then what it wrote over — but the records whose
 * values records it deleted held in place (`SpooledUndoPlans.held`) are given
 * back before those records come back from the bin, once every object
 * brought back before the first of them is back.
 *
 * Seen live, the rewind gave an opportunity its price book and amount back
 * once the product created since under it was gone: an opportunity's price
 * book cannot change while it has products, and its amount is theirs to add
 * up. Its undo brought the product back first, then could not give the
 * opportunity back the values the product needs.
 */
export function heldInPlaceOrder(plans: Pick<SpooledUndoPlans, 'bringBack' | 'held'>): {
  /** Brought back first: the objects before the first whose records held values in place. */
  bringFirst: string[];
  /** Brought back then: the objects of the records that held them, and those after them. */
  bringAfter: string[];
  /** Of what is given back, the records held in place, given back between the two. */
  held: (key: string) => boolean;
} {
  // The emails before the tasks: a task gone with its email comes back with
  // it, and the org refuses one sent before it.
  const objects = emailsBeforeTheirTasks(
    plans.bringBack.objects.filter(({ count: records }) => records > 0),
  ).map(({ objectApiName }) => objectApiName);
  const holders = new Set(plans.held.objects.flatMap(({ by }) => by));
  const first = objects.findIndex((objectApiName) => holders.has(objectApiName));
  const split = first < 0 || plans.held.keys.size === 0 ? objects.length : first;
  return {
    bringFirst: objects.slice(0, split),
    bringAfter: objects.slice(split),
    held: (key) => plans.held.keys.has(key),
  };
}

/** What two bring-backs of an object did, as one. */
function mergedUndeleteObject(
  into: SyncUndeleteObjectResult,
  from: SyncUndeleteObjectResult,
): void {
  into.planned += from.planned;
  into.undeleted += from.undeleted;
  into.alreadyBack += from.alreadyBack;
  into.goneForGood += from.goneForGood;
  into.refused += from.refused;
  if (from.notReached) into.notReached = (into.notReached ?? 0) + from.notReached;
  for (const reason of from.reasons) {
    if (into.reasons.length < 5 && !into.reasons.includes(reason)) into.reasons.push(reason);
  }
}

/** What two bring-backs of an undo did, as one: an object brought back in both counted once. */
function mergedUndelete(
  into: SyncUndeleteOutcome | undefined,
  from: SyncUndeleteOutcome,
): SyncUndeleteOutcome {
  if (!into) return from;
  const objects = into.objects.map((object) => ({ ...object, reasons: [...object.reasons] }));
  for (const object of from.objects) {
    const same = objects.find((held) => held.objectApiName === object.objectApiName);
    if (same) mergedUndeleteObject(same, object);
    else objects.push({ ...object, reasons: [...object.reasons] });
  }
  return {
    objects,
    left: [...into.left, ...from.left],
    wrote: into.wrote || from.wrote,
    cancelled: into.cancelled || from.cancelled,
    stamps: { ...into.stamps, ...from.stamps },
  };
}

/** What two give-backs of an undo did, as one: an object given back in both counted once. */
function mergedRestore(
  into: SyncRestoreOutcome | undefined,
  from: SyncRestoreOutcome,
): SyncRestoreOutcome {
  if (!into) return from;
  const objects = into.objects.map((object) => ({ ...object, reasons: [...object.reasons] }));
  for (const object of from.objects) {
    const same = objects.find((held) => held.objectApiName === object.objectApiName);
    if (!same) {
      objects.push(object);
      continue;
    }
    same.planned += object.planned;
    addTally(same, object);
  }
  return {
    objects,
    left: [...into.left, ...from.left],
    wrote: into.wrote || from.wrote,
    cancelled: into.cancelled || from.cancelled,
    stamps: { ...into.stamps, ...from.stamps },
  };
}

/**
 * `outcome` once what the undelete refused as not in the recycle bin, or as
 * of an object never restored on its own, is settled, the bring back through:
 * of those records — read in the bin just before they were sent — one live now
 * came back with a record it hangs from, brought back after it, and is counted
 * brought back with it, never refused; one still in the bin is named
 * with words that say why ({@link neverByItsOwnUndelete}).
 *
 * Seen live: an undo brought back contacts before the accounts their delete
 * had gone with, as the order of the objects had it. The org answered each
 * contact "Entity is not in the recycle bin", then brought it back with its
 * account; the undo named six contacts refused, and ended partial.
 *
 * A read that fails leaves the outcome as it was, said in `notes`.
 *
 * @param plan - What was sent, per object; only the records the outcome
 *   left are read.
 */
export async function settleNotInBin(
  org: Pick<RemovalOrg, 'query'>,
  outcome: SyncUndeleteOutcome,
  plan: ReadonlyArray<{ objectApiName: string; ids: readonly string[] }>,
  notes: string[],
): Promise<SyncUndeleteOutcome> {
  if (outcome.cancelled) return outcome;
  const left = new Set(outcome.left.map(recordKey));
  const back = new Set<string>();
  const settled: SyncUndeleteObjectResult[] = [];
  for (const object of outcome.objects) {
    if (object.refused === 0 || !object.reasons.some(neverByItsOwnUndelete)) {
      settled.push(object);
      continue;
    }
    const ids = plan
      .filter(({ objectApiName }) => objectApiName === object.objectApiName)
      .flatMap((each) => each.ids.filter((id) => left.has(recordKey(id))));
    let live = 0;
    try {
      const name = assertSoqlIdentifier(object.objectApiName);
      for (const list of idLists(ids, RECORDS_PER_CALL)) {
        const answer = await org.query(`SELECT Id FROM ${name} WHERE Id IN (${list})`);
        for (const row of answer.records as Array<{ Id?: unknown }>) {
          if (typeof row.Id !== 'string' || back.has(recordKey(row.Id))) continue;
          back.add(recordKey(row.Id));
          live++;
        }
      }
    } catch (err: unknown) {
      notes.push(
        `Whether the ${object.objectApiName} records the org would not bring back on their own ` +
          `came back with their parent could not be read (${extractErrorMessage(err)}): they are ` +
          'counted refused.',
      );
      settled.push(object);
      continue;
    }
    const taken = Math.min(live, object.refused);
    const refused = object.refused - taken;
    settled.push({
      ...object,
      undeleted: object.undeleted + taken,
      refused,
      reasons:
        refused === 0
          ? object.reasons.filter((reason) => neverByItsOwnUndelete(reason) === undefined)
          : object.reasons.map((reason) => neverByItsOwnUndelete(reason) ?? reason),
    });
  }
  return {
    ...outcome,
    objects: settled,
    left: outcome.left.filter((id) => !back.has(recordKey(id))),
  };
}

/** The values from before of `ids`, by key: each field once, as first kept. */
async function valuesBefore(
  values: BackupReader,
  backup: string,
  objectApiName: string,
  ids: readonly string[],
): Promise<Map<string, { id: string; values: Record<string, unknown> }>> {
  const wanted = new Map(ids.map((id) => [recordKey(id), id]));
  const before = new Map<string, { id: string; values: Record<string, unknown> }>();
  const batches = await values.batches(backup, objectApiName, RECORDS_PER_CALL);
  for await (const batch of batches ?? []) {
    for (const record of batch) {
      if (typeof record.Id !== 'string') continue;
      const id = wanted.get(recordKey(record.Id));
      if (id === undefined) continue;
      const held = before.get(recordKey(id)) ?? { id, values: {} };
      for (const [field, value] of Object.entries(record)) {
        if (field !== 'Id' && !(field in held.values)) held.values[field] = value;
      }
      before.set(recordKey(id), held);
    }
  }
  return before;
}

/** Told what a read at the end of an undo could not read, in words, and the failure. */
type NotReadAtTheEnd = (note: string, err: unknown) => void;

/**
 * Of the duplicate record sets the undo set out to bring back, those it did
 * that came back without their items, read again: said as records it brought
 * back short, with how many of their items the recycle bin still lists. Probed
 * on a scratch org (G-Z03), Salesforce brings a deleted set back empty, in
 * whatever order it and the records it reported were deleted and brought
 * back, and answers each item's own undelete "Entity is not in the recycle
 * bin": its items are gone for good. Read by its items alone, a set whose
 * items the bin no longer lists would read as back whole. None read when it
 * brought back no set; a read that fails is told `notRead`.
 */
async function setsBackShort(
  org: RemovalOrg,
  bringBack: IdSpool,
  left: ReadonlyMap<string, readonly string[]>,
  notRead: NotReadAtTheEnd,
): Promise<UndoResidual | undefined> {
  const stayed = new RecordKeySet();
  for (const id of left.get(DUPLICATE_SET_OBJECT) ?? []) stayed.add(id);
  const back: string[] = [];
  for await (const page of bringBack.pages(DUPLICATE_SET_OBJECT)) {
    for (const id of page) if (!stayed.has(id)) back.push(id);
  }
  if (back.length === 0) return undefined;
  let empty: string[];
  let lost: number;
  try {
    empty = (await setsLeftOf(org, back)).filter((set) => set.items === 0).map((set) => set.id);
    lost = empty.length > 0 ? (await itemsNotBack(org, empty)).items.length : 0;
  } catch (err: unknown) {
    notRead(
      `Whether the ${DUPLICATE_SET_OBJECT} records the undo brought back came back with their ` +
        `items could not be read (${extractErrorMessage(err)}).`,
      err,
    );
    return undefined;
  }
  if (empty.length === 0) return undefined;
  return {
    objectApiName: DUPLICATE_SET_OBJECT,
    count: empty.length,
    ids: empty.slice(0, RESIDUAL_IDS_KEPT),
    by: {},
    reason: 'notBack',
    ...(lost > 0 ? { message: `${lost} of their items` } : {}),
  };
}

/**
 * Of the relations counted back with the contact or the account they went
 * with, those Salesforce kept in the bin, read again (`relationsNotBack`): not
 * among what came back, and named. A read that fails is said in `notes`.
 */
async function relationsGoneOf(
  org: RemovalOrg,
  plans: Pick<SpooledUndoPlans, 'comesWithParent'>,
  sent: RecordKeySet,
  undeleted: SyncUndeleteOutcome | undefined,
  notRead: NotReadAtTheEnd,
): Promise<UndoResidual | undefined> {
  if (undeleted === undefined || sent.size === 0) return undefined;
  const left = new RecordKeySet();
  for (const id of undeleted.left) left.add(id);
  let lost: string[];
  try {
    lost = await relationsNotBack(
      org,
      plans.comesWithParent,
      (parent) => sent.has(parent) && !left.has(parent),
    );
  } catch (err: unknown) {
    notRead(
      `Whether the ${ACCOUNT_CONTACT_RELATION} records deleted with what the undo brought back ` +
        `came back with it could not be read (${extractErrorMessage(err)}).`,
      err,
    );
    return undefined;
  }
  if (lost.length === 0) return undefined;
  return {
    objectApiName: ACCOUNT_CONTACT_RELATION,
    count: lost.length,
    ids: lost.slice(0, RESIDUAL_IDS_KEPT),
    by: {},
    reason: 'relationGone',
  };
}

/**
 * Read again by their ids the records the undo gave back — all of a plan's
 * but those it left — and name those that still differ from their values
 * from before the rewind, a chunk at a time. An object whose records could not
 * be read again is said in `notes`, and so are the records that differ by an
 * encrypted field its user reads masked and nothing else: its mask differs
 * from the value whatever the org holds, and nobody set it again. Asked, an
 * object's describe and the user's permission, only when a record differs.
 *
 * @param givenWithout - By the record's key, the fields the org refused as the
 *   undo gave it back: said with its words where they were refused, never as
 *   set again by someone, or by the org's automation.
 */
async function stillDiffering(
  org: RemovalOrg,
  plans: Pick<SpooledUndoPlans, 'giveBack' | 'backup'>,
  values: BackupReader,
  left: RecordKeySet,
  givenWithout: ReadonlyMap<string, readonly string[]>,
  notes: string[],
  notRead: NotReadAtTheEnd,
): Promise<UndoResidual[]> {
  const residual: UndoResidual[] = [];
  const backup = plans.backup;
  const readMasked = maskedEncryptedFields(
    viewsEncryptedDataOnce(
      async (soql) => (await org.query(soql)).records as Array<Record<string, unknown>>,
    ),
    async (name) => describedFields(await org.describe(name)),
  );
  for (const { objectApiName } of plans.giveBack.objects) {
    const object = assertSoqlIdentifier(objectApiName);
    const differing: UndoResidual = { objectApiName, count: 0, ids: [], by: {} };
    const behindMask = { records: 0, fields: new Set<string>() };
    try {
      for await (const given of chunksOf(
        plans.giveBack,
        objectApiName,
        SNAPSHOT_CHUNK_IDS,
        (key) => !left.has(key),
      )) {
        const before = await valuesBefore(values, backup, objectApiName, given);
        if (before.size === 0) continue;
        const fields = new Set<string>();
        for (const { values: held } of before.values()) {
          for (const field of Object.keys(held)) fields.add(assertSoqlIdentifier(field));
        }
        const columns = ['Id', 'LastModifiedById', ...fields];
        const perQuery = columns.length > WIDE_COLUMNS ? RECORDS_PER_CALL / 4 : RECORDS_PER_CALL;
        const read = async (statement: string): Promise<Array<Record<string, unknown>>> =>
          (await org.query(statement)).records as Array<Record<string, unknown>>;
        for (const list of idLists(
          [...before.values()].map((held) => held.id),
          perQuery,
        )) {
          const rows = await readColumnsApart(
            `SELECT ${columns.join(', ')} FROM ${object} WHERE Id IN (${list})`,
            read,
          );
          for (const row of rows) {
            if (typeof row.Id !== 'string') continue;
            const held = before.get(recordKey(row.Id));
            if (!held) continue;
            const refused = givenWithout.get(recordKey(row.Id)) ?? [];
            const differs = Object.entries(held.values).filter(
              ([field, value]) => !refused.includes(field) && !sameValue(value, row[field]),
            );
            if (differs.length === 0) continue;
            const masked = await readMasked(objectApiName);
            const unseen = differs.filter(
              ([field, value]) => masked.includes(field) && mayBeMaskOf(value, row[field]),
            );
            if (unseen.length > 0) behindMask.records++;
            for (const [field] of unseen) behindMask.fields.add(field);
            if (unseen.length === differs.length) continue;
            differing.count++;
            if (differing.ids.length < RESIDUAL_IDS_KEPT) differing.ids.push(held.id);
            const by = typeof row.LastModifiedById === 'string' ? row.LastModifiedById : 'unknown';
            differing.by[by] = (differing.by[by] ?? 0) + 1;
          }
        }
      }
    } catch (err: unknown) {
      notRead(
        `The ${objectApiName} records the undo gave back could not be read again ` +
          `(${extractErrorMessage(err)}): whether they all hold their values from before the ` +
          'rewind was not checked.',
        err,
      );
    }
    if (behindMask.records > 0) {
      const unread = readMasked.unread?.();
      const fields = [...behindMask.fields].sort().join(', ');
      const user = 'the user SandForge connects as';
      const written =
        `${behindMask.records} ${objectApiName} record(s) the undo gave back were written, not ` +
        'read back: ';
      const untold = ', so nothing here tells what the org holds there now.';
      notes.push(
        unread === undefined
          ? `${written}${encryptedViewWords(undefined, user)} and reads ${fields} masked${untold}`
          : `${written}${encryptedViewWords(unread, user)}, and may read ${fields} masked${untold}`,
      );
    }
    if (differing.count > 0) residual.push(differing);
  }
  return residual;
}

/** The fields of an object's describe, as {@link maskedEncryptedFields} reads them. */
function describedFields(described: unknown): { fields: Array<{ name: string; type?: string }> } {
  const { fields } = described as { fields?: unknown };
  return { fields: Array.isArray(fields) ? fields : [] };
}

/**
 * Of the records the undo gives back, by key, those the org dates modified no
 * later than the rewind's end on its clock, or than what the rewind's
 * removals and the undos before left on them: unchanged since the rewind. A
 * read that fails leaves its records out, taken for changed.
 *
 * @param meanwhile - Leaves out those a person changed as the rewind still
 *   wrote, read before the undeletes date them as the undo's user.
 * @param kept - Told who had last changed those left out, for the same reason.
 */
async function unchangedSince(
  org: Pick<RemovalOrg, 'query'>,
  giveBack: Pick<IdSpool, 'objects' | 'pages'>,
  rewindEnd: number,
  stampsBefore: Readonly<Record<string, string>>,
  signal: AbortSignal | undefined,
  meanwhile: Pick<WrittenOverChanges, 'judge' | 'whose'> | undefined,
  kept: Pick<KeptByAnUndo, 'changedBy'>,
): Promise<RecordKeySet> {
  const stamped = new Map(
    Object.entries(stampsBefore).map(([id, at]) => [recordKey(id), Date.parse(at)]),
  );
  const unchanged = new RecordKeySet();
  const datedOf = (row: Record<string, unknown>): number =>
    Date.parse(String(row.LastModifiedDate ?? ''));
  const isStamped = (row: Record<string, unknown>): boolean =>
    datedOf(row) <= (stamped.get(recordKey(String(row.Id))) ?? Number.NaN);
  for (const { objectApiName } of giveBack.objects) {
    const object = assertSoqlIdentifier(objectApiName);
    for await (const page of giveBack.pages(objectApiName)) {
      for (const list of idLists(page, RECORDS_PER_CALL)) {
        if (signal?.aborted) return unchanged;
        const read = async (columns: readonly string[]): Promise<Array<Record<string, unknown>>> =>
          (await org.query(`SELECT Id, ${columns.join(', ')} FROM ${object} WHERE Id IN (${list})`))
            .records as Array<Record<string, unknown>>;
        let rows: Array<Record<string, unknown>>;
        try {
          // Of an object that does not say who changed its records, when they were alone.
          rows = meanwhile
            ? await read(WHO_CHANGED_COLUMNS).catch(() => read(['LastModifiedDate']))
            : await read(['LastModifiedDate']);
          await meanwhile?.judge(
            objectApiName,
            rows.filter((row) => !isStamped(row)),
          );
        } catch {
          continue;
        }
        for (const row of rows) {
          if (typeof row.Id !== 'string') continue;
          if (!byAPerson(meanwhile?.whose(row.Id)) && (datedOf(row) <= rewindEnd || isStamped(row)))
            unchanged.add(row.Id);
          else kept.changedBy(row.Id, { by: row.LastModifiedById, at: datedOf(row) });
        }
      }
    }
  }
  return unchanged;
}

/**
 * Undo a rewind from its journal: see the module's comment.
 *
 * Its plans are read from the journal on disk into files of their own, a line
 * at a time (`spoolUndoPlans`), and taken a page at a time: held in memory,
 * the plans of a rewind of a million records took some 700 MB of the
 * extension host. They are removed once it is through.
 *
 * @returns Nothing is thrown for a follow-up that fails; a call to the org
 *   that fails outright is thrown, as the removal throws it.
 * @throws {CheckpointStoreError} When the journal is not kept, cannot be
 *   read, or the lock held is not of the checkpoint's org: nothing is sent.
 */
export async function undoRewind(input: UndoRewindInput): Promise<UndoRewindOutcome> {
  const journal = await reopenRewindJournal(input.folder, input.rewindId, input.lock);
  try {
    const facts = await journal.facts();
    const plans = await spoolUndoPlans(journal.dir, facts, input.objects);
    try {
      return await undoFrom(journal, facts, plans, input);
    } finally {
      await plans.dispose();
    }
  } finally {
    await journal.close();
  }
}

async function undoFrom(
  journal: RewindJournal,
  read: RewindJournalFacts,
  plans: SpooledUndoPlans,
  input: UndoRewindInput,
): Promise<UndoRewindOutcome> {
  const { org, signal } = input;
  // Before its first write: afterwards, what a killed undo's calls were to
  // leave could be its own doing.
  await org.earlierDone?.();
  // When the rewind last wrote, and how far ahead the org's clock was then, as
  // its journal says: a record the org dates later was changed since. Asked as
  // the undo runs, the org's clock is set against a machine's that may have
  // been set right since, and a read that fails says the two agree: the undo
  // then wrote over a later change. The org is asked only for a journal of an
  // earlier version, which does not say it.
  const { lastWriteAt, orgAheadMs } = read;
  const along = plans.goesWithParent;
  /** The values from before, but those that name a record the undo leaves in the bin. */
  const valuesBefore = withoutCompensated(journal.values, plans.compensated);
  const planned = {
    remove: plans.remove.spool.count + along.count,
    bringBack: plans.bringBack.count,
    giveBack: plans.giveBack.count,
  };
  const landed = await landedLate(org, read, (id) => plans.remove.has(id) || along.keys.has(id));
  const notes: string[] = [...landed.notes];
  // What the rewind's removals, and the undos before this one, left on
  // records: a record last modified no later than its stamp was not changed
  // since the rewind, one of them having written it. And when each ran, as
  // whom: what that user created meanwhile goes with what it removed.
  const stampsBefore = {
    ...read.rewind.removalStamps,
    ...landed.stamps,
    ...read.undo.removalStamps,
  };
  const stamps = Object.keys(stampsBefore).length > 0 ? stampsBefore : undefined;
  const spansBefore = [...(read.rewind.removalSpans ?? []), ...(read.undo.removalSpans ?? [])];
  // What this undo's undeletes restamp of the records it gives back next. An
  // undelete puts back the lookups the rewind's delete cleared, and the org
  // dates the record anew, as the undo's user: on a field the checkpoint does
  // not compare, which the rewind never gave back, its delete cleared the
  // lookup, and the record then read as changed since the rewind, kept as
  // someone else had changed it. One unchanged since the rewind when the
  // undeletes began, and last modified by the undo's user since, is the
  // undo's own doing: read before the first undelete, then before each
  // give-back. One someone changed before is theirs still, whoever the
  // undelete names its last modifier.
  const writerOf = writerOnce(org);
  /** The org's clock, asked once for all the undo dates by it and holds its writes to. */
  const clock = new OrgClock(org);
  /** When the undo's undeletes began, by the org's clock, give or take the drift. */
  let undeletesFrom: number | undefined;
  /** Of what it gives back, the records unchanged since the rewind when its undeletes began. */
  let untouched = new RecordKeySet();
  const restamped: Record<string, string> = {};
  /** By the record's key, the fields the org refused of what the undo gave it back. */
  const givenWithout = new Map<string, readonly string[]>();
  /** Those it left as changed since, by id: what it left besides, it left for another reason. */
  const keptChanged = new RecordKeySet();
  /** The records it leaves as someone changed them, for its result to name. */
  const kept = new KeptByAnUndo({
    rewind: writersOf(read),
    ...(input.own ? { own: input.own } : {}),
    before: read.undos,
  });
  /** How far the org's clock is ahead of this machine's as the undo runs, once read. */
  let aheadNow: number | undefined;
  // What someone changed while the rewind was still writing stays theirs,
  // told by all it brought back and all it wrote over, whatever the undos
  // before took back of either.
  const began = Date.now();
  // Nor does it take for its own what someone changes as it goes itself: read
  // before each write of its own, the ones that bring back, give back or
  // delete signing the records above those they go to. Once its values are
  // back, its removal reads so what it has yet to delete itself, but what
  // goes along with that.
  const describe = describedOnce(org);
  const changesAhead = new ChangesAhead();
  const datedOf = (objects: ReadonlyArray<{ readonly objectApiName: string }>): string[] =>
    objects
      .map(({ objectApiName }) => objectApiName)
      .filter((name) =>
        allKeepLastChange(input.objects.filter(({ objectApiName }) => objectApiName === name)),
      );
  const goingAlong = datedOf(along.objects);
  const written = datedOf([...plans.giveBack.objects, ...plans.remove.spool.objects]);
  let valuesBack = false;
  const others = new OthersMeanwhile({
    reads: input.readsChanges ?? changesOneByOne(org),
    describe,
    own: async () => [...(input.own ?? []), ...[(await writerOf()) ?? []].flat()],
    objects: () => (valuesBack ? goingAlong : [...written, ...goingAlong]),
    ahead: changesAhead,
    since: async () => began + (await clock.aheadMs()),
    now: async () => Date.now() + (await clock.aheadMs()),
  });
  const writes = others.over(org, { describe });
  const reads = readingByStamp(writes, input.objects);
  const broughtBack = planned.remove + planned.giveBack > 0 ? await plans.broughtBack() : [];
  const overwritten = plans.wroteOver;
  const wroteOver = overwritten
    ? new WrittenOverChanges(org, {
        part: input.rewindId,
        created: broughtBack,
        over: async function* () {
          const over = await overwritten();
          for (const { objectApiName } of over.objects) {
            for await (const ids of over.pages(objectApiName)) yield { objectApiName, ids };
          }
        },
        wrote: async () => ({
          start: Date.parse(read.head.startedAt),
          end: await runEndOnOrgClock(org, lastWriteAt, orgAheadMs, clock),
        }),
        users: writersOf(read),
        writer: writerOf,
        spans: spansBefore,
        ...(read.changedAsItWrote ? { changedAsItWrote: read.changedAsItWrote } : {}),
      })
    : undefined;

  // A custom setting's rows are brought back and given back once the
  // removal has sent back to the bin the rows the rewind brought back, which
  // hold the keys they need: see the module's comment.
  const settings = new Set(
    input.objects
      .filter((object) => object.customSetting !== undefined)
      .map((object) => object.objectApiName),
  );
  const notSetting = (objectApiName: string): boolean => !settings.has(objectApiName);
  const order = heldInPlaceOrder(plans);
  let undeleted: SyncUndeleteOutcome | undefined;
  let restored: SyncRestoreOutcome | undefined;
  /** What the bring-back left, per object: what the settling of what it refused reads. */
  const undeleteLeft = new Map<string, string[]>();
  // The records of the bring-back that what went with them hangs from, and
  // of them those it sent: brought back unless it left them.
  const carriesAlong = await parentsOf(plans.comesWithParent);
  const carrierSent = new RecordKeySet();
  const emailTasks = await TasksBackWithEmails.of(org, plans);
  /**
   * Bring back the records of `objects`, in their order, a page at a time:
   * whether it went through. Once stopped, what it did not reach is left.
   */
  const bringBack = async (objects: readonly string[]): Promise<boolean> => {
    for (const objectApiName of objects) {
      for await (const page of plans.bringBack.pages(objectApiName)) {
        const stopped = (undeleted?.cancelled ?? false) || signal?.aborted === true;
        if (!stopped && carriesAlong.size > 0) {
          for (const id of page) if (carriesAlong.has(id)) carrierSent.add(id);
        }
        const outcome = stopped
          ? {
              objects: [
                {
                  objectApiName,
                  planned: page.length,
                  undeleted: 0,
                  alreadyBack: 0,
                  goneForGood: 0,
                  refused: 0,
                  notReached: page.length,
                  reasons: [],
                },
              ],
              left: [...page],
              wrote: false,
              cancelled: true,
              stamps: {},
            }
          : await undeleteRunDeletions({
              org,
              plan: [{ objectApiName, ids: page }],
              undelete: emailTasks?.over(objectApiName, input.undelete) ?? input.undelete,
              onAlreadyBack: (id) => emailTasks?.foundBack(id),
              others,
              ...(signal ? { signal } : {}),
            });
        undeleteLeft.set(objectApiName, [
          ...(undeleteLeft.get(objectApiName) ?? []),
          ...outcome.left,
        ]);
        const objects = emailTasks?.counted(outcome.objects) ?? outcome.objects;
        undeleted = mergedUndelete(undeleted, { ...outcome, objects });
      }
    }
    return !(undeleted?.cancelled ?? false) && signal?.aborted !== true;
  };
  /**
   * Give back the records of the plan `keep` takes, a chunk of
   * {@link SNAPSHOT_CHUNK_IDS} a call, as the rewind gave records their
   * checkpoint values: one call never holds more of an object's values from
   * before in memory. What its undeletes restamped of a chunk is read just
   * before it. A stop between two chunks leaves the rest not reached.
   */
  const giveBackOf = async (
    keep: (key: string) => boolean,
    of: (objectApiName: string) => boolean = notSetting,
  ): Promise<boolean> => {
    for (const { objectApiName } of plans.giveBack.objects) {
      if (!of(objectApiName)) continue;
      const object = assertSoqlIdentifier(objectApiName);
      const tally: SyncRestoreObjectResult = {
        objectApiName,
        planned: 0,
        restored: 0,
        keptChanged: 0,
        alreadyGone: 0,
        refused: 0,
        notKept: 0,
        reasons: [],
      };
      const outcome: SyncRestoreOutcome = {
        objects: [tally],
        left: [],
        wrote: false,
        cancelled: false,
        stamps: {},
      };
      for await (const chunk of chunksOf(plans.giveBack, objectApiName, SNAPSHOT_CHUNK_IDS, keep)) {
        tally.planned += chunk.length;
        if ((restored?.cancelled ?? false) || outcome.cancelled || signal?.aborted) {
          outcome.cancelled = true;
          tally.notReached = (tally.notReached ?? 0) + chunk.length;
          outcome.left.push(...chunk);
          continue;
        }
        if (undeletesFrom !== undefined) {
          const from = undeletesFrom;
          const unchanged = chunk.filter(
            (id) => untouched.has(id) && !((others.changeOf(id)?.at ?? Number.NaN) >= from),
          );
          Object.assign(
            restamped,
            await stampsWritten(reads, object, unchanged, undeletesFrom, writerOf),
          );
        }
        const held = { ...stampsBefore, ...restamped };
        const call = await restoreOverwrites({
          org: reads,
          others,
          plan: [{ objectApiName, backup: plans.backup, ids: chunk }],
          backups: valuesBefore,
          clock,
          ...(lastWriteAt !== undefined ? { lastWriteAt } : {}),
          ...(orgAheadMs !== undefined ? { orgAheadMs } : {}),
          includeChanged: false,
          ...(wroteOver ? { meanwhile: wroteOver } : {}),
          ...(Object.keys(held).length > 0 ? { stamps: held } : {}),
          ...(signal ? { signal } : {}),
          ...(input.own ? { readAgainBut: input.own } : {}),
          onKept: (id, last) => kept.kept(objectApiName, id, last, true),
        });
        addTally(tally, call.objects[0]);
        outcome.left.push(...call.left);
        for (const [id, { fields }] of call.without ?? []) givenWithout.set(id, fields);
        outcome.wrote ||= call.wrote;
        outcome.cancelled ||= call.cancelled;
        Object.assign(outcome.stamps, call.stamps);
      }
      if (tally.planned > 0) restored = mergedRestore(restored, outcome);
    }
    return !(restored?.cancelled ?? false) && signal?.aborted !== true;
  };
  const sweep = async (): Promise<boolean> => {
    if (input.alongside && signal?.aborted !== true) {
      for (const { objectApiName } of plans.comesWithParent.objects) {
        for await (const page of plans.comesWithParent.pages(objectApiName)) {
          await input.alongside(page.map(({ id }) => id));
        }
      }
    }
    if (plans.bringBack.count > 0 && plans.giveBack.count > 0) {
      const ahead = await clock.aheadMs();
      aheadNow = ahead;
      undeletesFrom = Date.now() + ahead - CLOCK_LEEWAY_MS;
      const rewindEnd = await runEndOnOrgClock(org, lastWriteAt, orgAheadMs ?? ahead);
      untouched = await unchangedSince(
        reads,
        plans.giveBack,
        rewindEnd,
        stampsBefore,
        signal,
        wroteOver,
        kept,
      );
    }
    // What it deleted first, parents first: a record it wrote over may name
    // one of them. But values the records it deleted held in place go back
    // before those records come back: the org refuses them while they are
    // there, or refuses them under values they never had.
    const through =
      (await bringBack(order.bringFirst.filter(notSetting))) &&
      (await giveBackOf(order.held)) &&
      (await bringBack(order.bringAfter.filter(notSetting)));
    if (through) {
      // Every record brought back: what came back with a record after it is
      // live now, and was answered not in the bin when it was sent first.
      if (undeleted) {
        undeleted = await settleNotInBin(
          org,
          undeleted,
          [...undeleteLeft].map(([objectApiName, ids]) => ({ objectApiName, ids })),
          notes,
        );
      }
      await giveBackOf((key) => !order.held(key));
    }
    valuesBack = true;
    return (undeleted?.wrote ?? false) || (restored?.wrote ?? false);
  };

  // What came back with a record it sends back to the bin goes with that
  // record, unless someone changed it since the rewind, or while it was
  // still writing: older than the rewind, it would hold its parent for the
  // removal; changed since, it does, and both stay. What this undo gave back of it is its own write.
  const changedMeanwhile = new RecordKeySet();
  for (const id of read.changedAsItWrote ?? []) changedMeanwhile.add(id);
  // The task an email names goes with it too, though no journal of a version
  // before this one names it, and one of this version may not: the org gives
  // it back with the email alone, so one older than the rewind that an email
  // the rewind brought back names came back with it, whether the email came
  // back on its own or with its case. Read as someone's, such a task kept its
  // email in the org, live, whatever undo was asked again.
  const emails = plans.remove.objects.some((each) => each.objectApiName === EMAIL_MESSAGE);
  /** By their ids, the tasks no line names that go with the email beside each. */
  const tasksAlong = new Map<string, string>();
  const rewindBegan = Date.parse(read.head.startedAt);
  const cameWithItsEmail = (row: Readonly<Record<string, unknown>>): boolean => {
    const { Id: id, [EMAIL_TASK_FIELD]: email, CreatedDate: made } = row;
    if (typeof id !== 'string' || typeof email !== 'string') return false;
    if (plans.remade.keys.has(email)) return false;
    if (!plans.remove.has(email) && !along.keys.has(email)) return false;
    return Date.parse(String(made)) + ORG_DATE_GRAIN_MS <= rewindBegan;
  };
  /** Read once the sweep is through, as the removal reads what hangs from its records. */
  let swept: { stamps: Map<string, number>; notGiven: RecordKeySet } | undefined;
  const goesWithParent = (
    row: Readonly<Record<string, unknown>>,
    runEnd: number,
    theirs: boolean,
  ): boolean => {
    if (typeof row.Id !== 'string' || theirs) return false;
    if (changedMeanwhile.has(row.Id)) return false;
    const named = along.keys.has(row.Id);
    if (!named && !cameWithItsEmail(row)) return false;
    if (swept === undefined) {
      const notGiven = new RecordKeySet();
      for (const id of restored?.left ?? []) notGiven.add(id);
      swept = {
        stamps: new Map(
          Object.entries({ ...stampsBefore, ...restamped }).map(([id, at]) => [
            recordKey(id),
            Date.parse(at),
          ]),
        ),
        notGiven,
      };
    }
    // Someone's, though the undo signed it since.
    if ((others.changeOf(row.Id)?.at ?? Number.NaN) > runEnd) return false;
    const modified = Date.parse(String(row.LastModifiedDate ?? row.SystemModstamp ?? ''));
    const key = recordKey(row.Id);
    const unchanged = modified <= runEnd || modified <= (swept.stamps.get(key) ?? Number.NaN);
    const givenBack =
      plans.giveBackKeys.has(key) && restored !== undefined && !swept.notGiven.has(key);
    if (!unchanged && !givenBack) return false;
    if (!named) tasksAlong.set(row.Id, String(row[EMAIL_TASK_FIELD]));
    return true;
  };

  // The links the rewind inserted again go first, before what it brought
  // back goes back to the bin: a link to a record in the bin is read by no
  // one, and comes back with it the day it does.
  const links = plans.links;
  const linksDone: Record<'removed' | 'reinserted' | 'shared', FileLinksWritten> = {
    removed: nothingWritten(),
    reinserted: nothingWritten(),
    shared: nothingWritten(),
  };
  if (links && links.remove.count > 0 && !signal?.aborted) {
    for await (const page of links.remove.pages()) {
      addWritten(
        linksDone.removed,
        await removeFileLinks(org, page, {
          after: async ({ done }) => {
            if (done.length > 0) {
              await journal.linksUndone(
                'removed',
                done.map((link) => link.Id),
              );
            }
          },
          stopped: () => signal?.aborted === true,
        }),
      );
    }
  }

  let outcome: RunRemovalOutcome;
  if (plans.remove.spool.count > 0) {
    let rewindEnded: Pick<RunRemovalOptions, 'runEndedAt' | 'runRecordedAt'> = {};
    if (lastWriteAt !== undefined) {
      rewindEnded =
        orgAheadMs === undefined
          ? { runRecordedAt: new Date(lastWriteAt) }
          : { runEndedAt: new Date(await runEndOnOrgClock(org, lastWriteAt, orgAheadMs)) };
    }
    outcome = await removeRunRecords(writes, plans.remove, {
      ahead: changesAhead,
      ...(input.splitting ? { splitting: input.splitting } : {}),
      runStartedAt: new Date(read.head.startedAt),
      ...rewindEnded,
      ...(stamps ? { removalStamps: stamps } : {}),
      ...(spansBefore.length > 0 ? { removalSpans: spansBefore } : {}),
      includeChanged: false,
      readWhoChanged: true,
      wroteAs: writersOf(read),
      ...(read.changedAsItWrote ? { changedAsItWrote: read.changedAsItWrote } : {}),
      ofPart: {
        part: input.rewindId,
        created: broughtBack,
        ...(wroteOver ? { wroteOver } : {}),
      },
      // Read below as the removal reads what came with its records: what
      // someone hung under them since does not go with them.
      ...(along.count > 0 || emails
        ? { goesWithParent, goesWithParentReadBelow: true as const }
        : {}),
      ...(plans.bringBack.count > 0 || plans.giveBack.count > 0 ? { sweep } : {}),
      ...(input.onUndeletable ? { onUndeletable: input.onUndeletable } : {}),
      ...(signal ? { signal } : {}),
      ...(input.onProgress ? { onProgress: input.onProgress } : {}),
      onKept: (objectApiName, id, last) => {
        keptChanged.add(id);
        kept.kept(objectApiName, id, last);
      },
    });
  } else {
    // Nothing goes back to the bin: the sweep's bricks run on their own, and
    // no removal reads the org's clock and user for nothing.
    if (!signal?.aborted) await sweep();
    outcome = nothingRemoved(signal?.aborted === true && !undeleted && !restored);
  }
  // A custom setting's rows, once the rows that held their keys are in the
  // bin: given back, then brought back. Stopped, what is not reached is left
  // for the next undo, as the sweep leaves it.
  if (settings.size > 0 && !outcome.stoppedForUndeletable) {
    await giveBackOf(
      () => true,
      (objectApiName) => settings.has(objectApiName),
    );
    await bringBack(
      [...order.bringFirst, ...order.bringAfter].filter((name) => settings.has(name)),
    );
  }
  // Once the files and records they tie are back: the links the rewind
  // removed, inserted again, and the sharing it gave back given back.
  if (links && !outcome.stoppedForUndeletable && !signal?.aborted) {
    const create = org.create?.bind(org);
    for await (const page of links.reinsert.pages()) {
      if (!create) {
        linksDone.reinserted.refused += page.length;
        linksDone.reinserted.reasons.push(
          'The links the rewind removed could not be inserted again: this connection inserts no record.',
        );
        continue;
      }
      addWritten(
        linksDone.reinserted,
        await insertFileLinks({ create }, page, {
          after: async ({ made }) => {
            if (made.length > 0) {
              await journal.linksUndone(
                'reinserted',
                made.map((pair) => pair.from),
              );
            }
          },
          stopped: () => signal?.aborted === true,
        }),
      );
    }
    for await (const page of links.share.pages()) {
      addWritten(
        linksDone.shared,
        await shareFileLinks(
          org,
          // Every field it holds sent: what the rewind wrote is not kept,
          // and a value sent as the link holds it changes nothing.
          page.map((link) => ({ ...link, now: { ShareType: '', Visibility: '' } })),
          {
            after: async ({ done }) => {
              if (done.length > 0) {
                await journal.linksUndone(
                  'shared',
                  done.map((link) => link.Id),
                );
              }
            },
            stopped: () => signal?.aborted === true,
          },
        ),
      );
    }
  }
  const files: RewindFilesResult | undefined = links
    ? {
        unlinked: linksDone.removed.done,
        relinked: linksDone.reinserted.done,
        linksUpdated: linksDone.shared.done,
        linksRefused:
          linksDone.removed.refused + linksDone.reinserted.refused + linksDone.shared.refused,
      }
    : undefined;
  for (const reason of [
    ...linksDone.removed.reasons,
    ...linksDone.reinserted.reasons,
    ...linksDone.shared.reasons,
  ]) {
    if (!notes.includes(reason)) notes.push(`A link between a file and a record: ${reason}`);
  }

  const finishedAt = new Date().toISOString();
  if (outcome.stoppedForUndeletable) {
    return {
      rewindId: input.rewindId,
      status: 'cancelled',
      deleted: [],
      restored: [],
      undeleted: [],
      residual: [],
      planned,
      notes: [],
      stoppedForUndeletable: true,
      finishedAt,
    };
  }

  // What the removal left of what it was handed, read again a page at a
  // time; what went with its parent is counted deleted with it, and what
  // stayed with a parent the removal kept is the parent's to say, and the
  // next undo's to take with it.
  const removalLeft: string[] = [];
  const left = new RecordKeySet();
  /** Per object, what the removal left that nobody had changed since: held, refused or out of sight. */
  const unchangedLeft = new Map<string, { count: number; ids: string[] }>();
  /** Per object, the records made again the removal left. */
  const remadeLeft = new Map<string, number>();
  /** Per object, the records carried by a carrier the removal left. */
  const carriedLeft = new Map<string, number>();
  for await (const { objectApiName, ids } of outcome.left()) {
    const unchanged = unchangedLeft.get(objectApiName) ?? { count: 0, ids: [] };
    unchangedLeft.set(objectApiName, unchanged);
    for (const id of ids) {
      left.add(id);
      removalLeft.push(id);
      if (!keptChanged.has(id)) {
        unchanged.count++;
        if (unchanged.ids.length < RESIDUAL_IDS_KEPT) unchanged.ids.push(id);
      }
      if (plans.remade.keys.has(id)) {
        remadeLeft.set(objectApiName, (remadeLeft.get(objectApiName) ?? 0) + 1);
      }
      if (plans.carriedAlone.keys.has(id)) {
        carriedLeft.set(objectApiName, (carriedLeft.get(objectApiName) ?? 0) + 1);
      }
    }
  }
  const remade = plans.remade.objects
    .map(({ objectApiName, count }) => ({
      objectApiName,
      count: count - (remadeLeft.get(objectApiName) ?? 0),
    }))
    .filter(({ count }) => count > 0);
  const carriedAlone = plans.carriedAlone.objects
    .map(({ objectApiName, count }) => ({
      objectApiName,
      count: count - (carriedLeft.get(objectApiName) ?? 0),
    }))
    .filter(({ count }) => count > 0);
  const wentAlong: ForgeUndoObjectResult[] = [];
  /** The emails that stayed: left by the removal, or with the record they were to go with. */
  const emailsLeft = new RecordKeySet();
  for await (const page of tasksAlong.size > 0 ? along.pages(EMAIL_MESSAGE) : []) {
    for (const { id, parent } of page) if (left.has(parent)) emailsLeft.add(id);
  }
  /** The tasks no line names whose email went, taken along with it. */
  const tasksGone = [...tasksAlong.values()].filter(
    (email) => !left.has(email) && !emailsLeft.has(email),
  ).length;
  const withTasks = along.objects.some((each) => each.objectApiName === TASK);
  const alongObjects = [
    ...along.objects,
    ...(tasksGone > 0 && !withTasks ? [{ objectApiName: TASK }] : []),
  ];
  for (const { objectApiName } of alongObjects) {
    let went = 0;
    for await (const page of along.pages(objectApiName)) {
      for (const { id, parent } of page) {
        if (left.has(parent)) removalLeft.push(id);
        else went++;
      }
    }
    if (objectApiName === TASK) went += tasksGone;
    if (went === 0) continue;
    wentAlong.push({
      objectApiName,
      planned: went,
      deleted: went,
      alreadyGone: 0,
      keptChanged: 0,
      keptDependents: 0,
      refused: 0,
      heldBy: [],
      unchecked: [],
      reasons: [],
    });
  }
  const removed = [...wentAlong, ...outcome.objects];
  const notGiven = new RecordKeySet();
  for (const id of restored?.left ?? []) notGiven.add(id);
  let typedSinceStop: TypedSinceStop = [];
  if (restored) {
    const gave = (id: string): boolean =>
      plans.giveBackKeys.has(recordKey(id)) && !notGiven.has(id);
    typedSinceStop = await typedGivenBack(journal, plans.giveBack.objects, gave);
    notes.push(...typedNotes('undo', typedSinceStop));
  }
  const held = heldOnUndo(removed, (objectApiName) => unchangedLeft.get(objectApiName));
  const said = notes.length;
  // A read the org did not answer ends the undo partial: what came back is
  // not known, and the same undo reads it again.
  let unanswered = false;
  const notRead: NotReadAtTheEnd = (note, err) => {
    notes.push(note);
    unanswered ||= mayPassByTheNextRun(err);
  };
  const relationsGone = await relationsGoneOf(org, plans, carrierSent, undeleted, notRead);
  const neverSent = await cameBackWith(
    plans.comesWithParent,
    carrierSent,
    undeleted,
    relationsGone,
  );
  const cameBackAlong = emailTasks?.among(neverSent) ?? neverSent;
  let status = withUndelete(
    withRestore(removalStatus(removed, outcome.cancelled), removed, restored),
    removed,
    restored,
    undeleted,
  );
  let residual: UndoResidual[] = [];
  if (restored && status !== 'cancelled') {
    residual = await stillDiffering(
      reads,
      plans,
      valuesBefore,
      notGiven,
      givenWithout,
      notes,
      notRead,
    );
  }
  // The duplicate record sets it brought back, read again with their items:
  // run for real, an undo brought a set back empty, its items still deleted,
  // and said the org was back as it was.
  if (status !== 'cancelled') {
    const short = await setsBackShort(org, plans.bringBack, undeleteLeft, notRead);
    if (short) residual.push(short);
  }
  if (relationsGone) residual.push(relationsGone);
  // What these reads could not read, they say in a note.
  const readAgain = status !== 'cancelled' && residual.length === 0 && notes.length === said;
  if (residual.length > 0 && status === 'success') status = 'partial';
  if (unanswered && status !== 'cancelled') {
    if (status === 'success') status = 'partial';
    notes.push(
      'Check these records in the org once it answers: the undo sent all it had to, and did ' +
        'not read what became of them.',
    );
  }
  if ((files?.linksRefused ?? 0) > 0 && status === 'success') status = 'partial';

  // Kept whatever it ended on, cancelled included, as a Sync run's removal
  // keeps its own: what the next undo sets out to take back, what it wrote
  // to records it did not delete, and when it ran.
  const removalRan = plans.remove.spool.count > 0;
  const gaveBack =
    restored?.objects.some((object) => object.restored + (object.restoredWithout ?? 0) > 0) ===
    true;
  // What this undo's undeletes restamped is its own, for the next undo too.
  const undoStamps = { ...restamped, ...outcome.stamps };
  // One that sent nothing to the bin keeps what it counted with when it ran,
  // as a removal does: what it gave back tells the next undo nothing.
  const wrote = undeleted?.wrote === true || restored?.wrote === true;
  const ran =
    outcome.span ??
    (wrote && wroteOver?.hasCounted === true ? await spanSince(org, began, writerOf) : undefined);
  const span = wroteOver ? wroteOver.keptIn(ran) : ran;
  const change: SyncRunRemovalState = {
    ...(Object.keys(undoStamps).length > 0 ? { removalStamps: undoStamps } : {}),
    ...(span ? { removalSpans: [span] } : {}),
    ...(removalRan ? { removalLeft } : {}),
    ...(restored ? { restoreLeft: restored.left } : {}),
    ...(gaveBack ? { restoredAt: finishedAt } : {}),
    ...(undeleted ? { undeleteLeft: undeleted.left } : {}),
    ...(undeleted && !undeleted.cancelled ? { undeletedAt: finishedAt } : {}),
  };
  if (kept.any && !signal?.aborted) aheadNow ??= await clock.aheadMs();
  const onOrgClock = (at: number, leeway: number): number | undefined =>
    aheadNow === undefined ? undefined : at + aheadNow + leeway;
  kept.settle(onOrgClock(began, -CLOCK_LEEWAY_MS));
  const keptAs = kept.forTheNext(onOrgClock(Date.now(), CLOCK_LEEWAY_MS));
  try {
    await journal.undone(change, status, readAgain, keptAs);
  } catch (err: unknown) {
    notes.push(
      `What this undo did could not be kept in the rewind’s journal (${extractErrorMessage(err)}): ` +
        'an undo after it may set out to reverse what it reversed already.',
    );
  }
  const takenBackWhole =
    status === 'success' && readAgain && read.undos.every((before) => before.readAgain === true);
  const keptAsChanged = kept.said();
  const named = signal?.aborted
    ? {}
    : await automationNames(
        org,
        [...removed, ...(restored?.objects ?? [])],
        await kept.userNames(org),
      );
  return {
    rewindId: input.rewindId,
    status,
    ...(takenBackWhole ? { takenBackWhole } : {}),
    deleted: removed,
    ...(remade.length > 0 ? { remade } : {}),
    ...(carriedAlone.length > 0 ? { carriedAlone } : {}),
    ...(wentAlong.length > 0
      ? {
          wentAlong: wentAlong.map(({ objectApiName, deleted }) => ({
            objectApiName,
            count: deleted,
          })),
        }
      : {}),
    ...(cameBackAlong.length > 0 ? { cameBackAlong } : {}),
    restored: restored?.objects ?? [],
    undeleted: withCameBack(undeleted?.objects ?? [], neverSent),
    ...(files ? { files } : {}),
    residual,
    ...(held.length > 0 ? { held } : {}),
    planned,
    ...named,
    ...(keptAsChanged ? { keptAsChanged } : {}),
    ...(typedSinceStop.length > 0 ? { typedSinceStop } : {}),
    notes,
    finishedAt,
  };
}

/**
 * When an undo that began at `began`, by this machine's clock, ran, on the
 * org's: from its start's second to now, give or take the drift, and as whom.
 * Undefined when the org does not tell its user.
 */
async function spanSince(
  org: Pick<RemovalOrg, 'serverTime'>,
  began: number,
  writerOf: () => Promise<string | undefined>,
): Promise<ForgeRemovalSpan | undefined> {
  const userId = await writerOf();
  if (userId === undefined) return undefined;
  const ahead = await orgAheadOf(org);
  return {
    first: new Date(Math.floor((began + ahead) / 1_000) * 1_000).toISOString(),
    last: new Date(Date.now() + ahead + CLOCK_LEEWAY_MS).toISOString(),
    userId,
  };
}

/** The users the rewind wrote as, by id: the one each pass ran as, and the org's Automated Process. */
function writersOf(read: Pick<RewindJournalFacts, 'head' | 'passes'>): string[] {
  const users = [read.head.userId, ...read.passes.map((pass) => pass.userId)];
  const process = read.head.automatedProcessUserId;
  return [...new Set([...users, ...(process !== undefined ? [process] : [])])];
}

/** The keys of the records what went with them hangs from, as `along` names them. */
async function parentsOf(along: SpooledUndoPlans['comesWithParent']): Promise<RecordKeySet> {
  const parents = new RecordKeySet();
  for (const { objectApiName } of along.objects) {
    for await (const page of along.pages(objectApiName)) {
      for (const { parent } of page) parents.add(parent);
    }
  }
  return parents;
}

/**
 * Of what went with a record of the bring-back (`along`), per object, the
 * records whose record it sent and did not leave: back with it. What went
 * with one it left — refused, gone for good, not reached — stays in the bin
 * with that record, and `gone` names the relations that stayed there all the
 * same.
 */
async function cameBackWith(
  along: SpooledUndoPlans['comesWithParent'],
  sent: RecordKeySet,
  undeleted: SyncUndeleteOutcome | undefined,
  gone: UndoResidual | undefined,
): Promise<Array<{ objectApiName: string; count: number }>> {
  if (undeleted === undefined || sent.size === 0) return [];
  const left = new RecordKeySet();
  for (const id of undeleted.left) left.add(id);
  const came: Array<{ objectApiName: string; count: number }> = [];
  for (const { objectApiName } of along.objects) {
    let count = 0;
    for await (const page of along.pages(objectApiName)) {
      for (const { parent } of page) if (sent.has(parent) && !left.has(parent)) count++;
    }
    if (objectApiName === gone?.objectApiName) count -= gone.count;
    if (count > 0) came.push({ objectApiName, count });
  }
  return came;
}

/**
 * What it brought back, per object, parents first, and after it what came
 * back with a record of it: brought back too, and counted so.
 */
function withCameBack(
  undeleted: readonly SyncUndeleteObjectResult[],
  came: ReadonlyArray<{ objectApiName: string; count: number }>,
): SyncUndeleteObjectResult[] {
  const objects = undeleted.map((object) => ({ ...object, reasons: [...object.reasons] }));
  for (const { objectApiName, count } of came) {
    const brought = {
      objectApiName,
      planned: count,
      undeleted: count,
      alreadyBack: 0,
      goneForGood: 0,
      refused: 0,
      reasons: [],
    };
    const same = objects.find((object) => object.objectApiName === objectApiName);
    if (same) mergedUndeleteObject(same, brought);
    else objects.push(brought);
  }
  return objects;
}

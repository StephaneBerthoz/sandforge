/**
 * What a sweep of a Seed run's removal is told of the run (`SweepInput`):
 * Forge's sweep (`sweepRunRecords`), which a Frozen load's removal makes too,
 * takes what the target's automation created during the run, as the run's
 * user, that the run did not write itself.
 *
 * A seed into an org whose flows open a task on each new contact left those
 * tasks behind once it was removed: the removal takes the records the run
 * inserted, and nothing else. The weekly canary deleted them itself.
 *
 * A Seed run keeps no dates from the org, only its own clock's, which a sweep
 * never compares with the org's. Its window is read back from the run's own
 * records instead: a seed only inserts, so the run wrote from the earliest
 * `CreatedDate` of its records to the latest. The recycle bin is read with
 * them, so the window stands once a removal has taken some.
 *
 * A Sync run writes more than it creates: an update, an upsert that matched,
 * before its first creation or after its last — a delta run's updates, the
 * second write that sets the lookups of a cycle. What the target's automation
 * did on those was outside a window that ran from the first record created
 * to a minute after the last, and stayed once the run was removed. Its window
 * runs from its first write to its last instead, the dates its file gave its
 * calls, read on the org's clock (`writtenSince`).
 *
 * A Sync run that created nothing — it updated, or upserted onto records the
 * target held — had no window at all: none of its records dated one, and its
 * removal swept nothing, whatever the target's update flows had opened. Its
 * window is its first write to its last alone (`writesWindow`), and the user
 * it wrote as is read from the records it wrote over (`writerOf`), before a
 * removal puts their values back.
 *
 * A run whose file keeps the user it wrote as (`runUserId`) is not read for
 * it: once a removal has put the values back, the records a Sync run only
 * wrote over no longer say who wrote them, and its sweep was refused.
 *
 * Asked to tell the records tied to the run from the rest (`SweepTies`), the
 * sweep ties what the target's automation made to the records the run
 * created, and, as `madeOver`, to those it only wrote over: the one tie a
 * Sync run that only updated leaves, what its update flows opened under the
 * records it updated.
 */

import type {
  ForgeTargetAutomation,
  ForgeUndoObjectResult,
  ForgeUndoStatus,
  ForgeWrittenBetween,
} from '@sandforge/shared';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { everyRowOf } from '../../core/removal/everyRowOf.js';
import { idLists, RECORDS_PER_CALL } from '../dataops/RecordRemoval.js';
import {
  deleteBatch,
  objectsRemovedOf,
  type RemovalOrg,
  type RemovalPreviewObject,
} from '../forge/ForgeRunRemoval.js';
import { DUPLICATE_SET_OBJECT, stopUnlessSetsRead } from '../forge/duplicateRecordSets.js';
import { aheadAt, type ClockReading } from '../sync/clockReadings.js';
import {
  SWEEP_LEAD_MS,
  SWEEP_TRAIL_MS,
  USER_SAMPLE,
  sweepAutomationOf,
  type SweepInput,
  type SweepTies,
} from '../forge/ForgeRunSweep.js';
import type { SweepRefusalReason } from '../forge/sweepRefusals.js';

/** What a run created, per object, as it kept it. */
type Created = ReadonlyArray<{ readonly objectApiName: string; readonly ids: readonly string[] }>;

/**
 * When the target dated the run's writes: the earliest and the latest
 * `CreatedDate` of the records it created, read from the org and its recycle
 * bin. Undefined when none of them could be read, and the sweep then sweeps
 * nothing, as for a run the target did not date.
 *
 * @param statements - The most statements read per object, its first ids and
 *   its last: the read made as a run ends holds itself to a budget, and
 *   widens what they tell by the run's own writes (`writtenSince`). Absent,
 *   every record is read.
 */
export async function seedWrittenBetween(
  org: Pick<RemovalOrg, 'queryDeleted'>,
  created: Created,
  signal?: AbortSignal,
  statements?: number,
  part: 'ends' | 'middle' = 'ends',
): Promise<ForgeWrittenBetween | undefined> {
  return (await createdRead(org, created, signal, statements, part)).written;
}

/**
 * What {@link seedWrittenBetween} read: the window, the records it found, by
 * object, and whether it went to its end — a stop cuts it short, and what a
 * cut read did not find tells nothing of what is left.
 */
export interface CreatedRead {
  written?: ForgeWrittenBetween;
  found: Map<string, string[]>;
  complete: boolean;
}

/**
 * {@link seedWrittenBetween}, with the ids of the records it found.
 *
 * @param part - Bounded, which lists of each object: its first and last
 *   (`ends`), or those between (`middle`), which the first read skipped.
 */
export async function createdRead(
  org: Pick<RemovalOrg, 'queryDeleted'>,
  created: Created,
  signal: AbortSignal | undefined,
  statements: number | undefined,
  part: 'ends' | 'middle',
): Promise<CreatedRead> {
  let first = Number.POSITIVE_INFINITY;
  let last = Number.NEGATIVE_INFINITY;
  const found = new Map<string, string[]>();
  for (const { objectApiName, ids } of created) {
    const object = assertSoqlIdentifier(objectApiName);
    const lists = idLists(ids);
    // Bounded, the first lists and the last: the run's first and last
    // records of the object, as the org gave their ids; or those between.
    const head = statements !== undefined ? Math.ceil(statements / 2) : 0;
    const tail = statements !== undefined ? lists.length - Math.floor(statements / 2) : 0;
    const read =
      statements === undefined || lists.length <= statements
        ? part === 'ends'
          ? lists
          : []
        : part === 'ends'
          ? [...lists.slice(0, head), ...lists.slice(tail)]
          : lists.slice(head, tail);
    for (const list of read) {
      if (signal?.aborted) return { found, complete: false };
      const answer = await org.queryDeleted(
        `SELECT Id, CreatedDate FROM ${object} WHERE Id IN (${list})`,
      );
      for (const row of answer.records) {
        const { Id: id, CreatedDate: date } = (row ?? {}) as {
          Id?: unknown;
          CreatedDate?: unknown;
        };
        const at = Date.parse(String(date ?? ''));
        if (!Number.isFinite(at)) continue;
        first = Math.min(first, at);
        last = Math.max(last, at);
        if (typeof id !== 'string') continue;
        const ids = found.get(objectApiName);
        if (ids === undefined) found.set(objectApiName, [id]);
        else ids.push(id);
      }
    }
  }
  // A stop heard during its last statement cut it short too: what that
  // statement gave back is not taken for all of it.
  const complete = signal?.aborted !== true;
  if (!Number.isFinite(first) || !Number.isFinite(last)) return { found, complete };
  return {
    written: { first: new Date(first).toISOString(), last: new Date(last).toISOString() },
    found,
    complete,
  };
}

/** Records read per object, and objects read, to tell who created the run's records. */
const CREATOR_SAMPLE = 50;
const CREATOR_SAMPLE_OBJECTS = 3;

/**
 * Whether the read found one of the first records of an object, which the
 * sweep reads the run's user from (`USER_SAMPLE`): then it tells it.
 */
function firstOnesFound(created: Created, found: ReadonlyMap<string, readonly string[]>): boolean {
  return created.some(({ objectApiName, ids }) => {
    const first = new Set(ids.slice(0, USER_SAMPLE).map((id) => id.slice(0, 15)));
    return (found.get(objectApiName) ?? []).some((id) => first.has(id.slice(0, 15)));
  });
}

/**
 * Who created the records of the run the org still holds, read from those a
 * read found: one user; or why it cannot be told, when two do or the read
 * fails, which the sweep's refusal says (`SweepInput.userRefusal`); or
 * undefined when none tells it. Read of the run's first records alone, a run
 * whose first ones were gone said its user could not be read, with records
 * of it in the org.
 */
async function creatorOf(
  org: Pick<RemovalOrg, 'queryDeleted'>,
  found: ReadonlyMap<string, readonly string[]>,
  signal?: AbortSignal,
): Promise<{ user: string } | { refusal: SweepRefusalReason } | undefined> {
  const creators = new Set<string>();
  let objectsRead = 0;
  for (const [objectApiName, ids] of found) {
    if (objectsRead >= CREATOR_SAMPLE_OBJECTS || creators.size > 1 || signal?.aborted) break;
    const sample = ids.slice(0, CREATOR_SAMPLE);
    if (sample.length === 0) continue;
    try {
      const [list] = idLists(sample, sample.length);
      const answer = await org.queryDeleted(
        `SELECT CreatedById FROM ${assertSoqlIdentifier(objectApiName)} WHERE Id IN (${list})`,
      );
      for (const row of answer.records) {
        const creator = (row as { CreatedById?: unknown } | null)?.CreatedById;
        if (typeof creator === 'string' && SF_ID.test(creator)) creators.add(creator);
      }
      objectsRead++;
    } catch (err: unknown) {
      // Said as it is: a read that failed is no record left to tell it.
      return { refusal: userUnreadRefusal(err) };
    }
  }
  if (creators.size > 1) return { refusal: { code: 'severalUsers', users: creators.size } };
  return creators.size === 1 ? { user: [...creators][0] } : undefined;
}

/** Why the sweep is refused when a read of who the run wrote as failed: as it failed. */
function userUnreadRefusal(err: unknown): SweepRefusalReason {
  return { code: 'userUnread', said: err instanceof Error ? err.message : String(err) };
}

/** What a removal did of the duplicate record sets its deletes left empty. */
export interface EmptyDuplicateSets {
  /** The sets, as a line of the removal's objects; absent when none was left empty. */
  object?: ForgeUndoObjectResult;
  /** Why they could not be read, when they could not: said, never thrown. */
  note?: string;
}

/** The duplicate record sets of a run, as read before its removal, and what takes them. */
export interface DuplicateSetsOfRemoval {
  /**
   * The objects the pass may delete records of: the sets', once it read one;
   * none of a run it read none of, or could not read.
   */
  objects: readonly string[];
  /**
   * Why the sets could not be read, when they could not: none is taken then,
   * and `objects` is empty, but a read of them later — the removal's own,
   * after a confirmation's — may find some.
   */
  unread?: string;
  /** Take the sets the removal's deletes left empty, but those it took itself (`taken`). */
  take: (taken?: readonly string[]) => Promise<EmptyDuplicateSets>;
  /**
   * Of the sets read, as a preview counts them before any delete: those the
   * removal's deletes would leave empty, every item naming a record `goes`
   * says goes (`empty`), and those they may, an item naming a record it may
   * keep (`may`). Read by their items; a set one item of which names a
   * record that stays is neither, nor is one the removal takes itself
   * (`taken`), as {@link take} leaves it. Why their items could not be read,
   * when they could not.
   */
  emptiedBy: (
    goes: (recordId: string) => RecordGoes,
    taken?: readonly string[],
  ) => Promise<{ empty: number; may: number } | { unread: string }>;
}

/** Whether a removal deletes a record, as a preview reads it: it may when it keeps some of its object's. */
export type RecordGoes = 'goes' | 'may' | 'stays';

/**
 * The duplicate record sets of a run, read before its removal, and what takes
 * them once its deletes emptied them.
 *
 * An org whose duplicate rules report writes a set and an item per record as
 * the records go in. The removal's deletes take the items with the records, and
 * the org keeps the set, empty. Run for real, a seed into a Developer Edition
 * org left sixteen of them that no removal and no sweep named. Read by the
 * items that name the run's records, before they go: a set dated in the run's
 * window could be anyone's, and a set that still holds an item names a record
 * that stays. Nothing of a run that reads none is asked of the org again.
 *
 * A removal that knows the run's user reads the run's sets itself and takes
 * them with its records (`RunRemovalOptions.runUserId`, `duplicateSetsOf`):
 * those it names (`taken`) are its own, counted on its line, whatever became
 * of them. Taken again here, a set the removal had deleted was said twice,
 * "1 deleted of 1" then "1 already gone of 1", as a pipeline's Sync step's
 * removal said it for real; and one it kept, changed since the run, would go
 * once its items had.
 *
 * Read so, before the removal's first write, the sets' object is named with
 * the rest of what it deletes (`objects`, {@link objectsRemovedWithSets}),
 * and the caller takes them while the mute the removal asked for holds:
 * taken once the lease was given back, and read on the run's objects alone
 * for a run that kept no user, a trigger on the sets ran on each, unasked
 * and unmuted.
 *
 * @param options.toDelete - Whether the deletes follow, not a preview or a
 *   question: a read the network cut then stops the removal before the first
 *   (`stopUnlessSetsRead`), the items that name the sets going with its records.
 */
export async function duplicateSetsOfRemoval(
  org: RemovalOrg,
  created: Created,
  { toDelete = false }: { toDelete?: boolean } = {},
): Promise<DuplicateSetsOfRemoval> {
  const unread = (err: unknown): EmptyDuplicateSets => ({
    note:
      'What the duplicate rules of the target reported of the run could not be read ' +
      `(${extractErrorMessage(err)}): the empty DuplicateRecordSet records it left, if any, stay.`,
  });
  const sets = new Set<string>();
  try {
    for (const { ids } of created) {
      for (const list of idLists(ids)) {
        const items = await everyRowOf(
          (soql) => org.query(soql),
          `SELECT Id, DuplicateRecordSetId FROM DuplicateRecordItem WHERE RecordId IN (${list})`,
        );
        for (const { DuplicateRecordSetId: set } of items) {
          if (typeof set === 'string') sets.add(set);
        }
      }
    }
  } catch (err: unknown) {
    if (toDelete) stopUnlessSetsRead(err);
    const why = extractErrorMessage(err);
    return {
      objects: [],
      unread: why,
      take: async () => unread(err),
      emptiedBy: async () => ({ unread: why }),
    };
  }
  return {
    objects: sets.size > 0 ? [DUPLICATE_SET_OBJECT] : [],
    emptiedBy: async (goes, taken = []) => {
      const byTheRemoval = new Set(taken.map((id) => id.slice(0, 15)));
      const left = [...sets].filter((set) => !byTheRemoval.has(set.slice(0, 15)));
      const items = new Map<string, RecordGoes[]>();
      try {
        for (const list of idLists(left)) {
          const rows = await everyRowOf(
            (soql) => org.query(soql),
            'SELECT Id, DuplicateRecordSetId, RecordId FROM DuplicateRecordItem ' +
              `WHERE DuplicateRecordSetId IN (${list})`,
          );
          for (const row of rows) {
            const set = String(row.DuplicateRecordSetId);
            const of = items.get(set) ?? [];
            of.push(typeof row.RecordId === 'string' ? goes(row.RecordId) : 'stays');
            items.set(set, of);
          }
        }
      } catch (err: unknown) {
        return { unread: extractErrorMessage(err) };
      }
      let empty = 0;
      let may = 0;
      for (const set of left) {
        // A set none of whose items is left goes too, as the pass takes it.
        const of = items.get(set) ?? [];
        if (of.every((item) => item === 'goes')) empty++;
        else if (of.every((item) => item !== 'stays')) may++;
      }
      return { empty, may };
    },
    take: async (taken = []) => {
      const byTheRemoval = new Set(taken.map((id) => id.slice(0, 15)));
      const left = [...sets].filter((set) => !byTheRemoval.has(set.slice(0, 15)));
      if (left.length === 0) return {};
      const held = new Set<string>();
      try {
        for (const list of idLists(left)) {
          const items = await everyRowOf(
            (soql) => org.query(soql),
            `SELECT Id, DuplicateRecordSetId FROM DuplicateRecordItem WHERE DuplicateRecordSetId IN (${list})`,
          );
          for (const item of items) held.add(String(item.DuplicateRecordSetId));
        }
      } catch (err: unknown) {
        // Which of them the deletes emptied is not known: every one stays,
        // and is said so, with what to do of it.
        return {
          object: {
            objectApiName: DUPLICATE_SET_OBJECT,
            planned: left.length,
            deleted: 0,
            alreadyGone: 0,
            keptChanged: 0,
            keptDependents: left.length,
            refused: 0,
            heldBy: [],
            heldUnread: left.length,
            unchecked: [],
            reasons: [
              'Which of them the deletes left empty could not be read ' +
                `(${extractErrorMessage(err)}): delete the empty ones in the org, from the ` +
                'Duplicate Record Sets tab.',
            ],
          },
        };
      }
      const empty = left.filter((set) => !held.has(set));
      if (empty.length === 0) return {};
      const object: ForgeUndoObjectResult = {
        objectApiName: DUPLICATE_SET_OBJECT,
        planned: empty.length,
        deleted: 0,
        alreadyGone: 0,
        keptChanged: 0,
        keptDependents: 0,
        refused: 0,
        heldBy: [],
        unchecked: [],
        reasons: [],
      };
      for (let at = 0; at < empty.length; at += RECORDS_PER_CALL) {
        const batch = empty.slice(at, at + RECORDS_PER_CALL);
        for (const outcome of await deleteBatch(org, object.objectApiName, batch)) {
          if (outcome.kind === 'deleted') object.deleted += 1;
          else if (outcome.kind === 'gone') object.alreadyGone += 1;
          else {
            object.refused += 1;
            if (!object.reasons.includes(outcome.reason)) object.reasons.push(outcome.reason);
          }
        }
      }
      return { object };
    },
  };
}

/**
 * The objects a removal of a Seed or Sync run deletes records of, as what the
 * target runs as they go is read, asked about and muted: the run's, as a
 * Forge removal takes them (`objectsRemovedOf`), and the duplicate record
 * sets the pass after its deletes takes once they are empty, whoever the run
 * wrote as ({@link duplicateSetsOfRemoval}). Of a run that kept no user, its
 * removal reads none of the sets itself, and the pass deleted them unread.
 *
 * @param run.userKept - Whether the run kept the user it wrote as: its
 *   removal then takes the sets it reads with its records.
 */
export function objectsRemovedWithSets(
  objects: readonly string[],
  sets: Pick<DuplicateSetsOfRemoval, 'objects'>,
  run: { userKept: boolean },
): string[] {
  return [...new Set([...objectsRemovedOf(objects, [], run), ...sets.objects])];
}

/**
 * A removal's status once the pass after its deletes took the sets they left
 * empty: partial when the org refused one, as it is when it refuses a record
 * of the run, and when which of them are empty could not be read. Run for real, a flow before the sets' delete refused it, and
 * the removal said success and exited 0, the refusal in its JSON alone.
 */
export function statusWithSetsTaken(
  status: ForgeUndoStatus,
  emptied: Pick<EmptyDuplicateSets, 'object'>,
): ForgeUndoStatus {
  const left = (emptied.object?.refused ?? 0) + (emptied.object?.heldUnread ?? 0);
  return status === 'success' && left > 0 ? 'partial' : status;
}

/**
 * What the command line says of the sets the org refused to delete once the
 * removal's deletes left them empty, with the org's answer, and of those it
 * left for the network cut the read of their items: nothing of neither.
 */
export function setsRefusedLines(
  emptied: Pick<EmptyDuplicateSets, 'object'>,
  target: string,
): string[] {
  const object = emptied.object;
  if (!object) return [];
  if ((object.heldUnread ?? 0) > 0) {
    return [`duplicate record sets: ${object.heldUnread} left: ${object.reasons.join('; ')}`];
  }
  if (object.refused === 0) return [];
  return [
    `duplicate record sets: ${target} refused to delete ${object.refused} of the ` +
      `${object.planned} the removal's deletes left empty: ${object.reasons.join('; ')}`,
  ];
}

/** Why a preview's line of duplicate record sets counts them: the pass after the deletes takes them. */
export const SETS_TAKEN_AFTER =
  "deleted after the removal's deletes, once these leave them empty: the duplicate rules of " +
  "the target wrote them for the run's records";

/**
 * The duplicate record sets the pass after a removal's deletes would take,
 * as a line of its preview (`--remove --preview`), last, after the run's
 * objects: of a run that kept no user, whose removal reads none of them
 * itself, the preview counted the run's records alone, and the removal that
 * followed deleted the sets too; of a run that kept its user, the sets its
 * removal does not take itself (`taken`) — made once the run was over, out
 * of its window — went uncounted the same way. A set is counted to delete
 * when each of its items names a record of the run the preview sends: told
 * the records it keeps one by one (`kept`), it judges each record; told
 * none, by object — a record whose object it sends whole goes, and one of an
 * object it keeps some of may, the set counted as one that may go, which
 * records it does not say. Nothing when none would go; why, when their items
 * could not be read.
 *
 * @param objects - The preview's lines of the run's objects.
 * @param read.kept - The run's records the preview keeps, by key, though
 *   their object's others go (`RunRemovalOutcome.previewKept`).
 * @param read.taken - The sets the removal takes itself, as its preview read
 *   them (`RunRemovalOutcome.duplicateSets`).
 */
export async function setsTakenAfterPreviewed(
  sets: Pick<DuplicateSetsOfRemoval, 'emptiedBy'>,
  created: Created,
  objects: readonly RemovalPreviewObject[],
  read: { kept?: ReadonlySet<string>; taken?: readonly string[] } = {},
): Promise<{ object?: RemovalPreviewObject; note?: string }> {
  const objectOf = new Map<string, string>();
  for (const { objectApiName, ids } of created) {
    for (const id of ids) objectOf.set(id.slice(0, 15), objectApiName);
  }
  const lines = new Map(objects.map((line) => [line.objectApiName, line]));
  const { kept } = read;
  const emptied = await sets.emptiedBy((recordId) => {
    const line = lines.get(objectOf.get(recordId.slice(0, 15)) ?? '');
    if (!line || line.toDelete === 0) return 'stays';
    if (kept) return kept.has(recordId.slice(0, 15)) ? 'stays' : 'goes';
    return line.toDelete + line.alreadyGone >= line.planned ? 'goes' : 'may';
  }, read.taken);
  if ('unread' in emptied) {
    return {
      note:
        `the duplicate record sets the removal's deletes may leave empty could not be read ` +
        `(${emptied.unread}): those it would delete after them are not counted`,
    };
  }
  const { empty, may } = emptied;
  if (empty + may === 0) return {};
  return {
    object: {
      objectApiName: DUPLICATE_SET_OBJECT,
      planned: empty + may,
      toDelete: empty,
      alreadyGone: 0,
      changedSince: 0,
      keptChanged: 0,
      changedBy: {},
      undeletable: 0,
      notVisible: 0,
      unread: 0,
      reasons: [
        SETS_TAKEN_AFTER,
        ...(may > 0
          ? [
              `${may} of them name a record of the run the removal may keep: deleted only if ` +
                'it goes',
            ]
          : []),
      ],
    },
  };
}

/**
 * When a run first and last wrote to its target, on this machine's clock,
 * and the org's clock to read them on.
 */
export interface RunWrites {
  /** The date the run's file gave its first call to the target. */
  at: string;
  /**
   * The latest date its file gave a write, whatever it wrote: a call as it
   * went or as it answered, an update included (`SyncRunKept.lastWriteAt`).
   */
  lastAt?: string;
  /** The org's clock now. */
  serverTime: () => Promise<string>;
  /**
   * How far the org's clock stood from this machine's as the run wrote, each
   * time its file says it was read (`SyncRunKept.clock`): each date is moved
   * by the reading nearest to it, and the org's clock now is not asked.
   * Absent, by how far the two stand apart now.
   */
  clock?: readonly ClockReading[];
  /** This machine's clock; now unless a test says. */
  now?: () => Date;
}

/**
 * A run's window, `written` from its records, begun at its first write when
 * that came earlier and ended at its last write when that came later: the
 * dates this machine's clock gave the run's calls, moved onto the org's clock
 * by how far the two stood apart as it wrote, or stand apart now
 * ({@link RunWrites.clock}). The first, written before its call went, is never after the org dated what the call wrote; the last, written
 * as a call went or answered, is never before the org dated what the calls
 * before it wrote. As it was, when the run says neither, or the org's clock
 * cannot be read: this machine's clock may stand minutes away from the org's.
 */
export async function writtenSince(
  written: ForgeWrittenBetween | undefined,
  writes: RunWrites | undefined,
): Promise<ForgeWrittenBetween | undefined> {
  if (!written || !writes) return written;
  const at = Date.parse(writes.at);
  const lastAt = Date.parse(writes.lastAt ?? '');
  const first = Date.parse(written.first);
  const last = Date.parse(written.last);
  if (!Number.isFinite(first) || !Number.isFinite(last)) return written;
  if (!Number.isFinite(at) && !Number.isFinite(lastAt)) return written;
  const ahead = await aheadOf(writes);
  if (ahead === undefined) return written;
  const began = Number.isFinite(at) ? Math.min(first, at + ahead(at)) : first;
  const ended = Number.isFinite(lastAt) ? Math.max(last, lastAt + ahead(lastAt)) : last;
  if (began === first && ended === last) return written;
  return {
    first: began === first ? written.first : new Date(began).toISOString(),
    last: ended === last ? written.last : new Date(ended).toISOString(),
    // Who had modified what it created as it ended stays told.
    ...(written.lastModified ? { lastModified: written.lastModified } : {}),
  };
}

/**
 * How far the org's clock runs ahead of this machine's, or undefined when it
 * cannot be read.
 *
 * @param strict - Throw what the read threw, or that it answered no date: a
 *   caller that settles on a user it could not read must not take the failure
 *   for "no user".
 */
export async function orgAheadOf(writes: RunWrites, strict = false): Promise<number | undefined> {
  const now = writes.now ?? (() => new Date());
  try {
    const before = now().getTime();
    const orgNow = Date.parse(await writes.serverTime());
    // Thrown here, the catch below hands it to a strict caller alone.
    if (!Number.isFinite(orgNow)) throw new Error("the org's clock answered without a date");
    return orgNow - (before + now().getTime()) / 2;
  } catch (err: unknown) {
    if (strict) throw err;
    return undefined;
  }
}

/**
 * How far the org's clock stood ahead of this machine's at a date of the
 * run's writes: by the reading of its file nearest to the date, or, of a file
 * that says none, as the two stand apart now. Undefined when that could not
 * be read.
 */
export async function aheadOf(
  writes: RunWrites,
  strict = false,
): Promise<((at: number) => number) | undefined> {
  const { clock } = writes;
  if (aheadAt(clock, 0) !== undefined) return (at) => aheadAt(clock, at) ?? 0;
  const now = await orgAheadOf(writes, strict);
  return now === undefined ? undefined : () => now;
}

/**
 * The window of a run that created nothing, from the dates its file gave its
 * writes alone: its first write to its last, moved onto the org's clock as
 * {@link writtenSince} moves them. Undefined when it names no first write, or
 * the org's clock cannot be read: this machine's may stand minutes away.
 */
export async function writesWindow(
  writes: RunWrites | undefined,
  strict = false,
): Promise<ForgeWrittenBetween | undefined> {
  if (!writes) return undefined;
  const at = Date.parse(writes.at);
  if (!Number.isFinite(at)) return undefined;
  const lastAt = Date.parse(writes.lastAt ?? '');
  const ahead = await aheadOf(writes, strict);
  if (ahead === undefined) return undefined;
  const first = at + ahead(at);
  const last = Number.isFinite(lastAt) && lastAt > at ? lastAt + ahead(lastAt) : first;
  return {
    first: new Date(first).toISOString(),
    // The clock set back between two readings: never a window that ends before it begins.
    last: new Date(Math.max(first, last)).toISOString(),
  };
}

/** Records read per object, and objects read, to tell who wrote over them. */
const WRITER_SAMPLE = 50;
const WRITER_SAMPLE_OBJECTS = 3;

/** A 15- or 18-character Salesforce id. */
const SF_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/**
 * The user a run that created nothing wrote as: who last modified, in its
 * window (`written`, a second before and a minute after, as a sweep looks),
 * the records it wrote over — a few of a few objects, who must agree. A
 * record modified since, by a colleague or a removal that put its values
 * back, is out of the window and tells nothing; read once a removal has put
 * them all back, none does, and the sweep is refused, as for a run whose
 * user cannot be read. Undefined when none tells it, or two users do.
 */
export async function writerOf(
  org: Pick<RemovalOrg, 'query'>,
  writtenOver: Created,
  written: ForgeWrittenBetween,
  signal?: AbortSignal,
  strict = false,
): Promise<string | undefined> {
  const from = Date.parse(written.first) - SWEEP_LEAD_MS;
  const to = Date.parse(written.last) + SWEEP_TRAIL_MS;
  if (!Number.isFinite(from) || !Number.isFinite(to)) return undefined;
  const writers = new Map<string, string>();
  let objectsRead = 0;
  for (const { objectApiName, ids } of writtenOver) {
    if (objectsRead >= WRITER_SAMPLE_OBJECTS || writers.size > 1 || signal?.aborted) break;
    const sample = ids.slice(0, WRITER_SAMPLE);
    if (sample.length === 0) continue;
    let rows: unknown[];
    try {
      const [list] = idLists(sample, sample.length);
      rows = (
        await org.query(
          `SELECT Id, LastModifiedById, LastModifiedDate FROM ${assertSoqlIdentifier(objectApiName)} WHERE Id IN (${list})`,
        )
      ).records;
    } catch (err: unknown) {
      // Strict, a read that failed is no reader told: the caller refuses. An
      // object without the column tells no writer, as the sweep takes it
      // (ForgeRunSweep's `modifiedBy`), and the next object is read.
      if (strict && !lacksWriterColumn(err)) throw err;
      continue;
    }
    let told = false;
    for (const row of rows) {
      const { LastModifiedById: by, LastModifiedDate: date } = (row ?? {}) as Record<
        string,
        unknown
      >;
      const at = typeof date === 'string' ? Date.parse(date) : Number.NaN;
      if (typeof by !== 'string' || !SF_ID.test(by) || !(at >= from && at <= to)) continue;
      if (!writers.has(by.slice(0, 15))) writers.set(by.slice(0, 15), by);
      told = true;
    }
    if (told) objectsRead++;
  }
  return writers.size === 1 ? [...writers.values()][0] : undefined;
}

/**
 * Whether the org refused {@link writerOf}'s statement for an object that has
 * no `LastModifiedById` or `LastModifiedDate`: `INVALID_FIELD`, by its code or
 * by the platform's words, "No such column".
 */
function lacksWriterColumn(err: unknown): boolean {
  const code =
    typeof err === 'object' && err !== null && 'errorCode' in err ? err.errorCode : undefined;
  if (code === 'INVALID_FIELD') return true;
  const message = err instanceof Error ? err.message : String(err);
  return /No such column 'LastModified(?:ById|Date)'/.test(message);
}

/**
 * Whether a read bounded to `statements` per object (`createdRead`, `ends`)
 * leaves lists of one unread: those between its first and its last.
 */
function listsSkipped(created: Created, statements: number | undefined): boolean {
  return statements !== undefined && created.some(({ ids }) => idLists(ids).length > statements);
}

/** What a run's file keeps that a sweep of it is told beside its records. */
export interface SeedSweepKept {
  /**
   * The user the run wrote as, as its file keeps it (`runUserId`): taken
   * first, and nothing is read to tell it.
   */
  runUserId?: string;
  /**
   * Tell the records tied to the run from the rest: what the removal knows
   * of the run beyond its records — the other runs of this machine in its
   * window, its mute, when its removal began, what an earlier sweep found
   * made. The records it created and those it wrote over are added here.
   */
  ties: Omit<SweepTies, 'writtenOver'>;
}

/**
 * What a sweep of a Seed run is told: its window, read back from its records
 * (`seedWrittenBetween`), begun at its first write and ended at its last when
 * it says them (`writtenSince`); what it created, which the user it wrote as
 * is read from and which is never swept, the removal taking it; and what the
 * target's automation creates as the run's objects are written.
 *
 * @param automation - What the target runs on the run's objects, or why it
 *   could not be read: Forge's reader.
 * @param writes - When the run first and last wrote: a Sync run's calls,
 *   which may be updates before anything was created or after the last.
 * @param writtenOver - The records a Sync run wrote over: never swept, and,
 *   of a run that created nothing, what tells the user it wrote as. Read
 *   before a removal puts their values back. What is tied to them alone is
 *   `madeOver`, their writes dated by the run's window.
 * @param kept - What the run's file keeps beside its records: the user it
 *   wrote as, read first, and what ties a record to the run.
 * @param datingStatements - The most statements its window is read from per
 *   object (`seedWrittenBetween`); absent, every record.
 */
export async function seedSweepInput(
  org: Pick<RemovalOrg, 'queryDeleted'> & Partial<Pick<RemovalOrg, 'query'>>,
  created: Created,
  automation: ForgeTargetAutomation | { error: string },
  signal: AbortSignal | undefined,
  writes: RunWrites | undefined,
  writtenOver: NonNullable<SweepTies['writtenOver']>,
  kept: SeedSweepKept,
  datingStatements?: number,
): Promise<SweepInput> {
  const createdAny = created.some(({ ids }) => ids.length > 0);
  // A run that created nothing is dated by its writes alone. One none of
  // whose records the org holds any more is not: dated by this machine's
  // clock alone, its listing settled a call whose records were in the org.
  const read = createdAny
    ? await createdRead(org, created, signal, datingStatements, 'ends')
    : undefined;
  const writtenBetween = createdAny
    ? await writtenSince(read?.written, writes)
    : await writesWindow(writes);
  const runUserId =
    kept.runUserId !== undefined && SF_ID.test(kept.runUserId) ? kept.runUserId : undefined;
  const query = org.query?.bind(org);
  // Its user kept nowhere, told by who created the records of it the read
  // found, when none is among the first ones the sweep reads it from; or by
  // who last modified what it wrote over. Either read failing, or two users,
  // is said as it is, and the sweep refused for it.
  const told = runUserId
    ? undefined
    : createdAny
      ? read && read.found.size > 0 && !firstOnesFound(created, read.found)
        ? await creatorOf(org, read.found, signal)
        : undefined
      : writtenBetween && query
        ? await writerOf({ query }, writtenOver, writtenBetween, signal, true).then(
            (user) => (user !== undefined ? { user } : undefined),
            (err: unknown) => ({ refusal: userUnreadRefusal(err) }),
          )
        : undefined;
  const user = told && 'user' in told ? told.user : undefined;
  const over = writtenOver.filter(({ ids }) => ids.length > 0);
  return {
    writtenBetween,
    created,
    remap: new Set(
      [...created, ...writtenOver].flatMap(({ ids }) => ids.map((id) => id.slice(0, 15))),
    ),
    automation: sweepAutomationOf(automation),
    ...(runUserId ? { runUserId } : {}),
    ...(user ? { user } : {}),
    ...(told && 'refusal' in told ? { userRefusal: told.refusal } : {}),
    // Whether the read of the run's records went to its end: what found
    // nothing then tells that nothing is left, a cut read nothing, nor one
    // bounded to the first lists of an object and its last that skipped
    // those between: told whole, it said the run's records gone while five
    // of them were in the middle.
    ...(read
      ? { createdReadWhole: read.complete && !listsSkipped(created, datingStatements) }
      : {}),
    // What someone else changed as the run still wrote is no more the run's
    // here than in its removal.
    readWhoChanged: true,
    ties: { ...kept.ties, ...(over.length > 0 ? { writtenOver: over } : {}) },
    ...(signal ? { signal } : {}),
  };
}

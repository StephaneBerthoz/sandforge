/**
 * Taking back what a Sync run created: the records it inserted, or upserted
 * where the target held none, and the files it created — as the run kept
 * them (`SyncRunCreations`), never what a request names. And giving back what
 * it wrote over: the records an update, or an upsert that matched, wrote,
 * given the values they held before the run (`SyncRunRestore`), before
 * anything is deleted.
 *
 * The removal is Forge's (`removeRunRecords`), which a Frozen load's removal
 * runs too: every object read before anything is deleted, a record changed
 * since the run kept unless the user includes it, one that records staying in
 * the org depend on kept, children before their parents, and what the org
 * refuses counted with its reasons. A file the run created goes before the
 * record it hangs on: deleted after it, it would stay in the org, its owner's.
 *
 * What the removal took is then dropped from the configuration that ran: the
 * copies of files it deleted leave the record of copied files, and the
 * objects whose copies went are read whole by the next run, since a delta
 * read from their watermark would take the copies for still there; and the
 * records it took leave the configuration's pairs (`SyncIdMap`), which a
 * later run points its lookups by.
 */

import type {
  ForgeRedatedByAutomation,
  ForgeUndoObjectResult,
  ForgeUndoStatus,
  SyncRemovalResult,
  SyncRestoreObjectResult,
} from '@sandforge/shared';
import {
  CLOCK_LEEWAY_MS,
  removeRunRecords,
  whoChangedUnread,
  type RemovalOrg,
  type RunRemovalOptions,
  type RunRemovalOutcome,
} from '../forge/ForgeRunRemoval.js';
import { changesOneByOne, OthersMeanwhile } from '../forge/changedMeanwhile.js';
import {
  automationNames,
  redatedAlso,
  userNamesOf,
  type Wrote,
} from '../forge/changedWhileWriting.js';
import { removalMark, removalStatus } from '../forge/removalOutcome.js';
import type { SyncCopiedFile } from './SyncFiles.js';
import type { SyncLinkForgetter } from './SyncIdMap.js';
import type { RunOrgs } from './runOrganization.js';
import {
  SYNC_FILE_OBJECTS,
  configOrgsOf,
  syncRemovalPlan,
  syncRestorePlan,
  syncUndeletePlan,
  type SyncRunKept,
  type SyncRunRemovalState,
} from './SyncRunCreations.js';
import { withPersonPair, type DataChange } from '../checkpoint/dataChangeMarks.js';
import type { LimitSplitting } from '../../core/common/governorLimit.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { CONTACT } from '../../core/common/platformRecords.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { OrgClock } from '../../core/common/orgClock.js';
import { ChangesAhead } from '../../core/removal/changesAhead.js';
import { datedByStamp } from '../../core/common/readByStamp.js';
import { idLists, RECORDS_PER_CALL } from '../dataops/RecordRemoval.js';
import {
  orgAheadOf,
  restoreOverwrites,
  runEndOnOrgClock,
  stampsWritten,
  writerOnce,
  type BackupReader,
  type SyncRestoreOutcome,
} from './SyncRunRestore.js';
import {
  backupsAsMadeAgain,
  relationsMadeAgain,
  tellMadeAgain,
  type CreateCall,
} from './relationsMadeAgain.js';
import { withWhatCameAlong } from './broughtAlong.js';
import {
  undeleteLeftOver,
  undeleteRunDeletions,
  type SyncUndeleteOutcome,
  type UndeleteCall,
} from './SyncRunUndelete.js';
import { aheadAt } from './clockReadings.js';
import { tellingWhatComesAlong } from '../dataops/comesAlong.js';
import { landedLate } from './landedLate.js';
import { runCallsNow, type CallEnded, type CallLanding } from './unansweredCalls.js';
import { tellingMaskings, type MaskingsTold } from '../dataops/maskingsTold.js';
import type { MaskingNotice } from '../dataops/restoredRuns.js';
import { pausesOnOrgClock, withinAPause } from './writingTimes.js';
import {
  byAPerson,
  changedAsEarlierRunWrote,
  changesOfOverwritten,
  WHO_CHANGED_COLUMNS,
  wroteOnOrgClock,
  type RunWrittenOver,
  type WrittenOverChanges,
} from './writtenOverChanges.js';

/** Where what the removals of a run did is kept: see `SyncRunCreations.updateRemoval`. */
export interface SyncRemovalStateStore {
  updateRemoval(
    runId: string,
    change: (state: SyncRunRemovalState) => SyncRunRemovalState,
  ): Promise<void>;
}

/**
 * The configuration that ran, as a removal of its run leaves it: see
 * `SyncConfigStore.forgetFiles` and `SyncConfigStore.markRemoved`.
 */
export interface SyncRemovalConfigs {
  /** Whether a configuration is still saved under that id. */
  isSaved(configId: string): boolean;
  forgetFiles(configId: string, orgs: RunOrgs, targetIds: readonly string[]): SyncCopiedFile[];
  markRemoved(configId: string, orgs: RunOrgs, objects: readonly string[], at: string): string[];
}

/** What a removal of a run's creations is given. */
export interface SyncRunRemovalInput {
  /** The run, as it kept what it created. */
  run: SyncRunKept;
  /** The org it wrote to. */
  org: RemovalOrg;
  /** Remove the records changed since the run too, and what was added to them since. */
  includeChanged: boolean;
  /**
   * Take every record and file the run created, not what its removals left
   * (`syncRemovalPlan`): an undo of a checkpoint's rewind brought back what a
   * removal had found gone. Each is read before it is deleted, as ever; the
   * undo dated them anew, so they read as changed since the run unless
   * `includeChanged`.
   */
  again?: boolean;
  /** Where what the removals of the run did is kept. */
  store: SyncRemovalStateStore;
  /** The configuration that ran; absent from the command line, which saves none. */
  configs?: SyncRemovalConfigs;
  /**
   * Which record of the target each source record the configuration's runs
   * wrote became (`SyncIdMap`): what the removal deleted leaves it, so no
   * later run points a lookup at a copy that is gone.
   */
  links?: SyncLinkForgetter;
  /**
   * The sweep of what the target's automation created during the run, made
   * once the removal has read the run's records and before its first delete
   * (`RunRemovalOptions.sweep`); it resolves to whether it deleted anything.
   * A Seed run's removal offers it, and a Sync run's. It is handed the
   * removal's sizes and smaller calls, which it spends with the removal.
   */
  sweep?: RunRemovalOptions['sweep'];
  /**
   * The last part of a granted sweep, made once the run's records are
   * deleted: what one of them points at through a lookup the org restricts
   * the delete by (`RunRemovalOptions.afterRemoval`).
   */
  afterRemoval?: RunRemovalOptions['afterRemoval'];
  /**
   * The ids of what a granted sweep found made for the run, which go with
   * the run's records they hang from (`RunRemovalOptions.automationMade`).
   */
  automationMade?: RunRemovalOptions['automationMade'];
  /**
   * The user the run wrote as, by Salesforce id, as its run file keeps it
   * (`RunRemovalOptions.runUserId`). Absent from a run kept before it was.
   */
  runUserId?: string;
  /**
   * The DataOps backup store the run kept the values it wrote over in, by
   * the backup its file names: what the removal gives back reads it. Absent,
   * nothing is given back, and the records stay offered.
   */
  backups?: BackupReader;
  /**
   * The runs of the same target that started before this one and are not
   * settled. A record this removal gives back its values from before, that
   * one of them created or wrote over too, holds that run's values again, and
   * the date the org gives it is stamped on that run
   * (`SyncRunRemovalState.removalStamps`): its own removal then reads it as
   * no change since it. Two runs of a saved upsert configuration wrote the
   * same records; removed newest first, the older one's removal kept every
   * one of them as changed since the run, and its copies with them.
   */
  earlierRuns?: readonly SyncRunKept[];
  /**
   * Takes records out of the target's recycle bin by their ids
   * (`conn.soap.undelete`): what the run deleted as the source had deleted
   * them is brought back with it (`SyncRunUndelete`). Absent, nothing is
   * brought back, and the records stay offered.
   */
  undelete?: UndeleteCall;
  /**
   * Creates records of the target: what makes again the relations of contacts
   * the run deleted for good, with what `backups` kept of them
   * (`relationsMadeAgain`). Absent, they stay to make.
   */
  create?: CreateCall;
  /**
   * The DataOps maskings left stopped on the target, told of each record just
   * before the removal gives it its values back or brings it back: their
   * resume masks it again, where it would have left it in clear.
   */
  maskings?: MaskingsTold;
  /**
   * Told of the records that came back with others and that such a masking
   * could not be told of, as the undeletes end: the sentence of the outcome's
   * notes, and the code the panel words it by.
   */
  onMaskingNotTold?: (notice: MaskingNotice & { message: string }) => void;
  /** Stops the removal before its next call to the org. */
  signal?: AbortSignal;
  /** Told how many of the run's creations are settled, after each step. */
  onProgress?: (settled: number, total: number, objectApiName: string) => void;
  /**
   * Asked before the first write when the user may not delete the records of
   * some objects of the run: see `RunRemovalOptions.onUndeletable`.
   */
  onUndeletable?: RunRemovalOptions['onUndeletable'];
  /**
   * Called once, right before the removal's first write — its undeletes,
   * the values it gives back and its sweep included —, once `onUndeletable`
   * has been answered: see `RunRemovalOptions.beforeFirstWrite`.
   */
  beforeFirstWrite?: RunRemovalOptions['beforeFirstWrite'];
}

/** What a removal of a run's creations did, and what the follow-ups it made noted. */
export interface SyncRunRemovalOutcome {
  result: SyncRemovalResult;
  /** How many records and files it set out to take. */
  planned: number;
  /** How many records it set out to give their values back. */
  plannedBack: number;
  /** How many records the run deleted it set out to bring back from the recycle bin. */
  plannedUndelete: number;
  /** Why a follow-up could not be made, when one could not: said, never thrown. */
  notes: string[];
  /** How many of the configuration's pairs it forgot, the records it took. */
  linksForgotten?: number;
  /** The earlier runs it stamped records of, and how many each. Absent when none. */
  earlierStamped?: Array<{ runId: string; records: number }>;
  /**
   * The duplicate record sets of the run's records it read and set out to
   * take, by id (`RunRemovalOutcome.duplicateSets`): counted in `result`, and
   * not the after-pass's to take again (`duplicateSetsOfRemoval`). Absent when none.
   */
  duplicateSets?: string[];
  /**
   * Set when it stopped before its first write, asked about objects whose
   * records the user may not delete (`onUndeletable`): nothing was removed.
   */
  stoppedForUndeletable?: true;
}

/** A list of the records a removal gives back their values, as the org holds them now. */
interface OverwrittenRead {
  objectApiName: string;
  ids: readonly string[];
  /** Those still in the org. */
  rows: Array<{
    id: string;
    /** Whether nobody changed it since the run, nor someone else while it was still writing. */
    unchanged: boolean;
    /** Who last modified it, by id, where the org says. */
    by?: string;
  }>;
  /** Why none of them could be read, in the org's words. */
  unread?: string;
  /** Why who last modified them could not be, when their dates were. */
  whoUnread?: string;
}

/**
 * Read the records a removal gives back their values, a list at a time: the
 * one the org dates modified no later than the run's end on its clock, or
 * than what an earlier removal left on it, is unchanged since the run.
 *
 * @param meanwhile - Tells those someone else changed as the run still
 *   wrote, for changed.
 */
async function* readOverwritten(
  org: Pick<RemovalOrg, 'query'>,
  back: ReadonlyArray<{ readonly objectApiName: string; readonly ids: readonly string[] }>,
  runEnd: number,
  stampsBefore: Readonly<Record<string, string>>,
  meanwhile: Pick<WrittenOverChanges, 'judge' | 'whose'> | undefined,
): AsyncGenerator<OverwrittenRead> {
  const stamped = new Map(
    Object.entries(stampsBefore).map(([id, at]) => [id.slice(0, 15), Date.parse(at)]),
  );
  const datedOf = (row: Record<string, unknown>): number =>
    Date.parse(String(row.LastModifiedDate ?? ''));
  const isStamped = (row: Record<string, unknown>): boolean =>
    datedOf(row) <= (stamped.get(String(row.Id).slice(0, 15)) ?? Number.NaN);
  for (const { objectApiName, ids: all } of back) {
    const object = assertSoqlIdentifier(objectApiName);
    const dated = datedByStamp(org, objectApiName);
    for (let at = 0; at < all.length; at += RECORDS_PER_CALL) {
      const ids = all.slice(at, at + RECORDS_PER_CALL);
      const [list] = idLists(ids, RECORDS_PER_CALL);
      const read = async (columns: readonly string[]): Promise<Array<Record<string, unknown>>> =>
        (await dated.query(`SELECT Id, ${columns.join(', ')} FROM ${object} WHERE Id IN (${list})`))
          .records as Array<Record<string, unknown>>;
      let rows: Array<Record<string, unknown>>;
      let whoUnread: string | undefined;
      try {
        // Of an object that does not say who changed its records, when they were alone.
        rows = meanwhile
          ? await read(WHO_CHANGED_COLUMNS).catch((err: unknown) => {
              whoUnread = extractErrorMessage(err);
              return read(['LastModifiedDate']);
            })
          : await read(['LastModifiedDate']);
        await meanwhile?.judge(
          objectApiName,
          rows.filter((row) => !isStamped(row)),
        );
      } catch (err: unknown) {
        yield { objectApiName, ids, rows: [], unread: extractErrorMessage(err) };
        continue;
      }
      yield {
        objectApiName,
        ids,
        rows: rows.flatMap((row) => {
          if (typeof row.Id !== 'string') return [];
          const unchanged =
            !byAPerson(meanwhile?.whose(row.Id)) && (datedOf(row) <= runEnd || isStamped(row));
          const by = row.LastModifiedById;
          return [{ id: row.Id, unchanged, ...(typeof by === 'string' ? { by } : {}) }];
        }),
        ...(whoUnread !== undefined ? { whoUnread } : {}),
      };
    }
  }
}

/**
 * Of the records a removal gives back their values, by their first fifteen
 * characters, those unchanged since the run ({@link readOverwritten}). A read
 * that fails leaves its records out, taken for changed.
 */
async function unchangedSinceTheRun(
  ...asked: Parameters<typeof readOverwritten>
): Promise<Set<string>> {
  const unchanged = new Set<string>();
  for await (const { rows } of readOverwritten(...asked)) {
    for (const row of rows) if (row.unchanged) unchanged.add(row.id.slice(0, 15));
  }
  return unchanged;
}

/**
 * When the run wrote, by this machine's clock, as its removal reads the org's
 * dates against them: from its start to its last write — or its end, for a run
 * kept before its writes were dated; with how far the org's clock then stood
 * ahead, for a run that kept it.
 *
 * Its last write of any kind, for one that kept when it was not writing
 * (`SyncRunKept.pauses`): it may have written again what it created, a
 * session all day long, and what it wrote last may have had the target date
 * the others anew. Read against the last creation, 126 of the 130 leads a
 * session had created and written again were kept as changed since. When that
 * creation was is told apart: what someone else changed after it stays theirs,
 * as it did (`Wrote.createdUntil`).
 */
function runTimes(
  run: SyncRunKept,
): Pick<
  RunRemovalOptions,
  'runRecordedAt' | 'runRecordedAheadMs' | 'runDurationMs' | 'writingPauses' | 'createdUntil'
> {
  const { pauses, clock } = run;
  const started = Date.parse(run.startedAt);
  const lastCreated = Date.parse(run.lastWrittenAt ?? run.end?.at ?? '');
  const lastOwn = pauses ? Date.parse(run.lastOwnWriteAt ?? run.lastWriteAt ?? '') : Number.NaN;
  const last = lastOwn > lastCreated || !Number.isFinite(lastCreated) ? lastOwn : lastCreated;
  if (!Number.isFinite(last)) return {};
  const ahead = aheadAt(run.clock, last);
  // The clock may have been set while the run wrote: each end by its own reading.
  const drifted = ahead === undefined ? 0 : ahead - (aheadAt(run.clock, started) ?? ahead);
  return {
    runRecordedAt: new Date(last),
    ...(ahead !== undefined ? { runRecordedAheadMs: ahead } : {}),
    ...(Number.isFinite(started) ? { runDurationMs: Math.max(0, last - started + drifted) } : {}),
    ...(pauses && pauses.length > 0
      ? {
          writingPauses: (now: number) =>
            pausesOnOrgClock(pauses, (at) => aheadAt(clock, at) ?? now, CLOCK_LEEWAY_MS),
        }
      : {}),
    ...(lastCreated < last
      ? {
          createdUntil: (now: number) =>
            lastCreated + (aheadAt(clock, lastCreated) ?? now) + CLOCK_LEEWAY_MS,
        }
      : {}),
  };
}

/**
 * When the run last wrote ({@link writtenUntil}), on the org's clock: by the
 * reading the run kept of it, or the clock now for one that kept none.
 */
async function endOnOrgClock(
  org: Pick<RemovalOrg, 'serverTime'>,
  run: Pick<SyncRunKept, 'clock' | 'lastWriteAt' | 'lastWrittenAt' | 'end'>,
): Promise<number> {
  const lastWriteAt = writtenUntil(run);
  return runEndOnOrgClock(org, lastWriteAt, aheadAt(run.clock, lastWriteAt ?? ''));
}

/**
 * What has a removal of the run, and its preview, keep a record someone else
 * changed while the run was still writing (`changedWhileWriting`), told by all
 * the run created, whatever its removals took since: the first of them keeps
 * what it counted for the next, by the run's id. And what tells it, and a
 * restore of the run's backup, of the records the run wrote over
 * (`WrittenOverChanges`), when it did. What the run was told of while a call
 * of it waited to go again is theirs whoever made it (`changedAsItWrote`), and
 * what it found changed of either before it wrote to it again tells the change
 * its own write hides (`SyncRunKept.changedBefore`).
 */
export function whoChanged(
  run: SyncRunKept,
  org: Pick<RemovalOrg, 'query' | 'serverTime'> & Partial<Pick<RemovalOrg, 'userId'>>,
  runUserId = run.runUserId,
): {
  options: Pick<
    RunRemovalOptions,
    'readWhoChanged' | 'ofPart' | 'lastModified' | 'changedAsItWrote'
  >;
  wroteOver?: WrittenOverChanges;
} {
  const created = syncRemovalPlan(run, true).map(({ objectApiName, ids }) => ({
    objectApiName,
    count: ids.length,
  }));
  const wroteOver = changesOfOverwritten(org, run, {
    created,
    lastWriteAt: writtenUntil(run),
    ...(runUserId ? { runUserId } : {}),
  });
  const ofPart = { part: run.runId, created, ...(wroteOver ? { wroteOver } : {}) };
  const { changedBefore: lastModified, changedAsItWrote } = run;
  const told = {
    ...(lastModified ? { lastModified } : {}),
    ...(changedAsItWrote ? { changedAsItWrote } : {}),
  };
  return {
    options: { readWhoChanged: true, ofPart, ...told },
    ...(wroteOver ? { wroteOver } : {}),
  };
}

/**
 * How far the org's clock was ahead of this machine's as the run started, in
 * milliseconds, the drift allowed for: what the run deleted, the org dates
 * after that.
 */
export async function runStartAheadOf(
  run: Pick<SyncRunKept, 'clock' | 'startedAt'>,
  org: Pick<RemovalOrg, 'serverTime'>,
): Promise<number> {
  return (aheadAt(run.clock, run.startedAt) ?? (await orgAheadOf(org))) - CLOCK_LEEWAY_MS;
}

/** The objects whose records or files the removal took, deleted or found gone. */
function objectsTaken(objects: readonly ForgeUndoObjectResult[]): string[] {
  return objects.filter((o) => o.deleted + o.alreadyGone > 0).map((o) => o.objectApiName);
}

/**
 * Remove from its target what a run created, as the run kept it, and keep
 * what the removal did for the next one: see the module's comment.
 *
 * @returns Nothing is thrown for a follow-up that fails; a call to the org
 *   that fails outright is thrown, as Forge's removal throws it.
 */
export async function removeSyncRun(input: SyncRunRemovalInput): Promise<SyncRunRemovalOutcome> {
  const { includeChanged } = input;
  const began = Date.now();
  // Read first: what a call that has ended by now did is read as done, and
  // what one still running names is left to the next removal.
  const now = await runCallsNow(input.run, input.org);
  const { run, deleting, overwriting, overwrote, landing } = now;
  const again = input.again === true;
  const plan = syncRemovalPlan(run, again);
  const planned = plan.reduce((sum, object) => sum + object.ids.length, 0);
  const back = syncRestorePlan(run);
  const plannedBack = back.reduce((sum, object) => sum + object.ids.length, 0);
  const bringBack = syncUndeletePlan(run);
  const plannedUndelete = bringBack.reduce((sum, object) => sum + object.ids.length, 0);
  const notes: string[] = [];
  const backups = backupsAsMadeAgain(input.backups, run.removal?.madeAgain);
  // The values it gives back were read as the run wrote over them, and what it
  // brings back was deleted by it: both after the run started.
  const org = Object.create(input.org) as RemovalOrg & { create?: CreateCall };
  if (input.create) org.create = input.create;
  const told = tellingMaskings(
    input.maskings,
    org,
    input.undelete ?? (() => Promise.reject(new Error('The recycle bin is not reached here.'))),
    { heldAt: run.startedAt },
  );
  // A contact the run deleted with its account comes back with it, unnamed.
  const along = tellingWhatComesAlong(input.maskings, input.org, told.undelete, {
    heldAt: run.startedAt,
    aheadMs: () => runStartAheadOf(run, input.org),
  });
  const undelete = input.undelete ? along.undelete : undefined;
  if (bringBack.length > 0 && !undelete) {
    notes.push(
      `The ${plannedUndelete} record(s) the run deleted could not be brought back from the ` +
        'recycle bin here: the next removal offers them again.',
    );
  }
  if (back.length > 0 && !backups) {
    notes.push(
      `The values from before the run of ${plannedBack} record(s) it wrote over could not be ` +
        'read here: they were not put back, and the next removal offers them again.',
    );
  }
  // What the run wrote over gets its values back once the removal has read
  // what changed since the run among the records it created, and before the
  // sweep and the first delete: a record put back first no longer names a
  // record the run created, which would stay in the org depending on it,
  // and a roll-up a delete recalculates would date it as changed since.
  let restored: SyncRestoreOutcome | undefined;
  let undeleted: SyncUndeleteOutcome | undefined;
  // With no backup read, none of them is: said by the note above and the
  // status, which was a success over records that keep the run's values.
  const unread = back.length > 0 && !backups ? noneGivenBack(back) : undefined;
  const { options: readingWho, wroteOver } = whoChanged(run, input.org, input.runUserId);
  const late = await landedLate(input.org, run, [...overwrote, ...landing], {
    lastWriteAt: writtenUntil(run),
    runUserId: input.runUserId ?? run.runUserId,
    includeChanged,
  });
  notes.push(...late.notes);
  /** Of its records, those dated since the run by its own late updates, or by its removals. */
  const stampsBefore = { ...run.removal?.removalStamps, ...late.stamps };
  /**
   * What the removal's undeletes dated anew of the records it gives back, by
   * id: its own writes, which neither this give-back nor the next removal
   * reads as a change since the run.
   */
  const restamped: Record<string, string> = {};
  // The records the earlier runs of the target still name, each run's by
  // their first fifteen characters.
  const earlier = (input.earlierRuns ?? []).map((other) => ({
    runId: other.runId,
    keys: new Set(
      [...syncRemovalPlan(other), ...syncRestorePlan(other)].flatMap(({ ids }) =>
        ids.map((id) => id.slice(0, 15)),
      ),
    ),
  }));
  const namedEarlier = (id: string): boolean =>
    earlier.some(({ keys }) => keys.has(id.slice(0, 15)));
  input.org.dates?.besideOthers(
    (input.earlierRuns ?? []).flatMap((other) =>
      [...syncRemovalPlan(other), ...syncRestorePlan(other)].map(
        ({ objectApiName }) => objectApiName,
      ),
    ),
  );
  // Nor does a removal of what made a record this run wrote over, a clone or
  // a load among them, read this one's write as a change (`MovedDates`).
  const heldBefore = input.org.dates?.keeps() ? (run.heldBefore ?? {}) : {};
  const datedAfter =
    earlier.length > 0 || Object.keys(heldBefore).length > 0
      ? { stampsFor: (id: string) => namedEarlier(id) || id.slice(0, 15) in heldBefore }
      : {};
  const sweep = input.sweep;
  // What someone changed once the removal had read it stays theirs, though
  // what it brings back or gives values back to under it signs it after: read
  // before each of those writes, and told to its deletes.
  const ahead = input.automationMade?.ahead ?? new ChangesAhead();
  const clock = new OrgClock(input.org);
  const others = includeChanged
    ? undefined
    : new OthersMeanwhile({
        reads: changesOneByOne(input.org),
        describe: (objectApiName) => input.org.describe(objectApiName),
        own: async () => [(await writerOnce(input.org)()) ?? []].flat(),
        objects: () => [...ahead.toGo().keys(), ...back.map((object) => object.objectApiName)],
        ahead,
        since: async () => began + (await clock.aheadMs()),
        now: async () => Date.now() + (await clock.aheadMs()),
      });
  const beforeDeletes =
    (back.length > 0 && backups) || (bringBack.length > 0 && undelete) || sweep
      ? async (splitting?: LimitSplitting): Promise<boolean> => {
          const writes = others ? others.over(told.org) : told.org;
          // What it deleted first: a record it wrote over may name one of them.
          if (bringBack.length > 0 && undelete) {
            // An undelete puts back the lookups the run's delete cleared, and
            // the org dates the records holding them anew, as the removal's
            // user: a record the run wrote over, whose lookup at one it
            // deleted is on a field the run does not compare, then read as
            // changed since the run, and kept. Read before the first
            // undelete, what had not changed since is the undeletes' doing.
            const unchanged =
              back.length > 0 && backups
                ? await unchangedSinceTheRun(
                    input.org,
                    back,
                    await endOnOrgClock(input.org, run),
                    stampsBefore,
                    includeChanged ? undefined : wroteOver,
                  )
                : undefined;
            const undeletesFrom = unchanged
              ? Date.now() + (await orgAheadOf(input.org)) - CLOCK_LEEWAY_MS
              : 0;
            undeleted = await undeleteRunDeletions({
              org: input.org,
              plan: bringBack,
              undelete,
              settleNotInBin: true,
              ...(deleting.length > 0 ? { stillRunning: deleting } : {}),
              ...datedAfter,
              ...(others ? { others } : {}),
              ...(input.signal ? { signal: input.signal } : {}),
            });
            undeleted = await relationsMadeAgain({
              org: input.org,
              undeleted,
              kept: run.relationsKept,
              ...(backups ? { backups } : {}),
              ...(writes.create ? { create: writes.create } : {}),
              stillRunning: deleting,
              ...(earlier.length > 0 ? { stampsFor: namedEarlier } : {}),
              ...(input.signal ? { signal: input.signal } : {}),
            });
            if (!undeleted.cancelled) {
              const objects = await withWhatCameAlong(input.org, bringBack, undeleted.objects);
              undeleted = { ...undeleted, objects };
            }
            const untold = along.notices();
            for (const [at, message] of along.notes().entries()) {
              notes.push(message);
              if (untold[at]) input.onMaskingNotTold?.({ message, ...untold[at] });
            }
            if (unchanged && undeleted.wrote) {
              const writerOf = writerOnce(input.org);
              for (const { objectApiName, ids } of back) {
                const still = ids.filter(
                  (id) =>
                    unchanged.has(id.slice(0, 15)) &&
                    !((others?.changeOf(id)?.at ?? Number.NaN) >= undeletesFrom),
                );
                Object.assign(
                  restamped,
                  await stampsWritten(input.org, objectApiName, still, undeletesFrom, writerOf),
                );
              }
            }
            if (undeleted.cancelled || input.signal?.aborted) return undeleted.wrote;
          }
          if (back.length > 0 && backups) {
            const stamps = { ...stampsBefore, ...restamped };
            const lastWriteAt = writtenUntil(run);
            const orgAheadMs = aheadAt(run.clock, lastWriteAt ?? '');
            // Whoever else changes a record between its read and its update keeps it.
            const own = await writerOnce(input.org)();
            restored = await restoreOverwrites({
              org: writes,
              ...(others ? { others } : {}),
              plan: back,
              wholePlan: true,
              backups,
              ...(lastWriteAt !== undefined ? { lastWriteAt } : {}),
              ...(orgAheadMs !== undefined ? { orgAheadMs } : {}),
              lastKept: true,
              includeChanged,
              ...(own !== undefined ? { readAgainBut: [own] } : {}),
              ...(wroteOver ? { meanwhile: wroteOver } : {}),
              ...(Object.keys(stamps).length > 0 ? { stamps } : {}),
              ...(run.unkept ? { unkept: run.unkept } : {}),
              ...(run.encryptedUnread !== undefined
                ? { encryptedUnread: run.encryptedUnread }
                : {}),
              ...(overwriting.length > 0 ? { stillRunning: overwriting } : {}),
              ...datedAfter,
              ...(input.signal ? { signal: input.signal } : {}),
            });
          }
          const wroteBefore = (undeleted?.wrote ?? false) || (restored?.wrote ?? false);
          if (restored?.cancelled || input.signal?.aborted) return wroteBefore;
          const swept = sweep ? await sweep(splitting) : false;
          return wroteBefore || swept;
        }
      : undefined;
  const outcome = await removeRunRecords(input.org, plan, {
    ...runTimes(run),
    ...readingWho,
    ...(run.removal?.removalStamps ? { removalStamps: run.removal.removalStamps } : {}),
    ...(run.removal?.removalSpans ? { removalSpans: run.removal.removalSpans } : {}),
    lateStamps: late.stamps,
    includeChanged,
    sayTakenUnderKept: true,
    ...(beforeDeletes ? { sweep: beforeDeletes } : {}),
    ahead,
    ...(input.afterRemoval ? { afterRemoval: input.afterRemoval } : {}),
    ...(input.automationMade ? { automationMade: input.automationMade } : {}),
    ...(input.runUserId ? { runUserId: input.runUserId } : {}),
    ...(input.onUndeletable ? { onUndeletable: input.onUndeletable } : {}),
    ...(input.beforeFirstWrite ? { beforeFirstWrite: input.beforeFirstWrite } : {}),
    signal: input.signal,
    onProgress: input.onProgress,
  });
  const finishedAt = new Date().toISOString();
  // Stopped before its first write, as the user answered: nothing to keep.
  if (outcome.stoppedForUndeletable) {
    return {
      result: { runId: run.runId, status: 'cancelled', includeChanged, objects: [], finishedAt },
      planned,
      plannedBack,
      plannedUndelete,
      notes: [],
      stoppedForUndeletable: true,
    };
  }
  // With who had changed what the run wrote, counted before its first write.
  const span = wroteOver ? wroteOver.keptIn(outcome.span) : outcome.span;
  const named = input.signal?.aborted
    ? {}
    : await automationNames(input.org, [...outcome.objects, ...(restored?.objects ?? [])]);
  // One taking every record again picks up after no removal: it read them all.
  const leftBy = again ? undefined : run.removal?.undo?.removedAt;
  let result: SyncRemovalResult = {
    runId: run.runId,
    status: withUndelete(
      withRestore(
        removalStatus(outcome.objects, outcome.cancelled),
        outcome.objects,
        restored ?? unread,
      ),
      outcome.objects,
      restored ?? unread,
      undeleted,
    ),
    includeChanged,
    objects: outcome.objects,
    ...named,
    finishedAt,
    ...(leftBy ? { leftBy } : {}),
    ...(restored && restored.objects.length > 0 ? { restored: restored.objects } : {}),
    ...(undeleted && undeleted.objects.length > 0 ? { undeleted: undeleted.objects } : {}),
  };

  // Kept whatever the removal ended on, cancelled included: the run's
  // creations it did not take, which the next removal sets out to take, with
  // what it wrote to them and when it ran, which the next one reads as its
  // doing, not as changes since the run.
  const mark = removalMark(result, planned, run.removal?.undo, again);
  const gone = new Set(outcome.gone);
  // Taking every record again, what it left is what is left, though it took
  // none: what an earlier removal left no longer says it.
  const left =
    gone.size > 0 || (again && mark)
      ? plan.flatMap(({ ids }) => ids.filter((id) => !gone.has(id)))
      : undefined;
  // What its undeletes dated anew of the records it gives back is its own
  // doing, as what it wrote is: kept with the stamps of its writes.
  const ownStamps = { ...restamped, ...outcome.stamps };
  const stamped = Object.keys(ownStamps).length > 0;
  // What it gave back is no longer offered, and when it last gave some back.
  const gaveBack =
    restored?.objects.some((object) => object.restored + (object.restoredWithout ?? 0) > 0) ===
    true;
  // What it went through of what the run deleted is no longer offered,
  // brought back or gone for good, once it was not stopped part way.
  const wentThrough = undeleted !== undefined && !undeleted.cancelled;
  if (mark || stamped || span || left || restored || undeleted) {
    try {
      await input.store.updateRemoval(run.runId, (state) => ({
        ...state,
        ...(mark ? { undo: mark } : {}),
        ...(stamped ? { removalStamps: { ...state.removalStamps, ...ownStamps } } : {}),
        ...(span ? { removalSpans: [...(state.removalSpans ?? []), span] } : {}),
        ...(left ? { removalLeft: left } : {}),
        ...(restored ? { restoreLeft: restored.left } : {}),
        ...(gaveBack ? { restoredAt: finishedAt } : {}),
        ...(undeleted ? { undeleteLeft: undeleted.left } : {}),
        ...(undeleted?.gone?.length
          ? { undeleteGone: [...(state.undeleteGone ?? []), ...undeleted.gone] }
          : {}),
        ...(wentThrough ? { undeletedAt: finishedAt } : {}),
      }));
    } catch (err: unknown) {
      notes.push(
        `What this removal did could not be kept (${err instanceof Error ? err.message : String(err)}): ` +
          'the next removal of the run may set out to delete records already deleted.',
      );
    }
  }

  // What it gave back of the records an earlier run names is that run's
  // again: stamped on it, whatever this removal ended on, with when this
  // removal ran and as whom. What the target made of its writes meanwhile —
  // the feed items field tracking posts under each record it gave back — is
  // then a removal's doing for that run too, and holds none of its records:
  // on a Developer Edition, two runs taken back newest first left the older
  // run's copy in the org, held by the feed items the newer run's removal
  // had made it post.
  //
  // But for a record someone else changed between that run and this one, or
  // while that run was still writing: this removal gave it back that change,
  // which the earlier run's removal would otherwise read as no change since
  // it, and write over, or delete. Told apart by when the org dated it
  // modified before this run first wrote or deleted it, and by whom
  // (`SyncRunKept.heldBefore`): a colleague's edit between two runs of one
  // configuration was stamped as the later run's, and lost.
  const remade = await tellMadeAgain(input.store, earlier, undeleted?.madeAgain);
  notes.push(...remade.notes);
  const givenBackStamps = { ...undeleted?.stamps, ...restored?.stamps };
  await input.org.dates?.gaveBack(
    Object.entries(givenBackStamps).flatMap(([id, now]) => {
      const held = heldBefore[id.slice(0, 15)];
      if (!held) return [];
      return [{ id, was: held.at, ...(held.by !== undefined ? { wasBy: held.by } : {}), now }];
    }),
  );
  const changedBetween =
    Object.keys(givenBackStamps).length > 0
      ? await changedBetweenRuns(input.org, run, input.earlierRuns ?? [])
      : new Map<string, ChangedBetween>();
  const earlierStamped: Array<{ runId: string; records: number }> = [];
  // When it ran, without what it counted: that is of this run's records.
  const ranAs = outcome.span && { ...outcome.span };
  delete ranAs?.counted;
  for (const { runId, keys } of earlier) {
    const { theirs, asItWrote } = changedBetween.get(runId) ?? {};
    const picked = Object.fromEntries(
      Object.entries(givenBackStamps).filter(([id]) => {
        const key = id.slice(0, 15);
        return keys.has(key) && !theirs?.has(remade.was.get(key) ?? key);
      }),
    );
    const records = Object.keys(picked).length;
    if (records === 0) continue;
    // With who had changed all that run wrote, once that was counted: its own
    // removal finds this one's dates in the org.
    const span = asItWrote ? asItWrote.keptIn(ranAs) : ranAs;
    try {
      await input.store.updateRemoval(runId, (state) => ({
        ...state,
        removalStamps: { ...state.removalStamps, ...picked },
        ...(span ? { removalSpans: [...(state.removalSpans ?? []), span] } : {}),
      }));
      earlierStamped.push({ runId, records });
      notes.push(...(await automationsOfEarlier(input.org, runId, Object.keys(picked), asItWrote)));
    } catch (err: unknown) {
      notes.push(
        `What this removal gave back of ${records} record(s) the run ${runId} wrote too could ` +
          `not be kept on it (${err instanceof Error ? err.message : String(err)}): its removal ` +
          'reads them as changed since it.',
      );
    }
  }

  // The configuration forgets what is gone: the copies of files deleted, and
  // the watermarks of the objects whose copies went, those of the contacts of
  // person accounts included, which went with their accounts. It keeps them
  // under the name it gives the target, the alias of a command line's run,
  // and under each org's own id.
  const configs = input.configs;
  if (configs && gone.size > 0 && configs.isSaved(run.configId)) {
    try {
      const between = configOrgsOf(run);
      const known = await input.links
        ?.withSources?.(run.configId, between)
        .catch((): undefined => undefined);
      const orgs = known ?? between;
      const filesGone = plan
        .filter((object) => SYNC_FILE_OBJECTS.includes(object.objectApiName))
        .flatMap(({ ids }) => ids.filter((id) => gone.has(id)));
      const forgotten = configs.forgetFiles(run.configId, orgs, filesGone);
      const records = objectsTaken(outcome.objects).filter(
        (name) => !SYNC_FILE_OBJECTS.includes(name),
      );
      const persons = (await input.links?.personsOf?.(run.configId, orgs, [...gone])) ?? [];
      const readWhole = configs.markRemoved(
        run.configId,
        orgs,
        [
          ...new Set([
            ...records,
            ...forgotten.map((entry) => entry.objectApiName),
            ...(persons.length > 0 ? [CONTACT] : []),
          ]),
        ],
        finishedAt,
      );
      result = {
        ...result,
        ...(readWhole.length > 0 ? { readWhole } : {}),
        ...(forgotten.length > 0 ? { filesForgotten: forgotten.length } : {}),
      };
    } catch (err: unknown) {
      notes.push(
        `The configuration could not be told what this removal deleted ` +
          `(${err instanceof Error ? err.message : String(err)}): run it full next time.`,
      );
    }
  }

  // What it brought back that the platform had deleted as the run wrote another
  // in its place is the copy of its source record again: without its pair, the
  // next run copied that record beside it.
  if (input.links?.broughtBack && undeleted) {
    const out = new Set([...undeleted.left, ...(undeleted.gone ?? [])]);
    const back = bringBack.flatMap(({ ids }) => ids.filter((id) => !out.has(id)));
    const orgs = configOrgsOf(run);
    try {
      if (back.length > 0) await input.links.broughtBack(run.configId, orgs, back);
    } catch (err: unknown) {
      notes.push(
        `Which records this removal brought back are copies of the source's could not be kept ` +
          `(${err instanceof Error ? err.message : String(err)}): the next run of the ` +
          'configuration may copy them again.',
      );
    }
  }
  // Nor does a later run point a lookup at a record the removal took: its
  // pair leaves the configuration's, whether the removal deleted it or found
  // it gone.
  let linksForgotten: number | undefined;
  if (input.links && gone.size > 0) {
    try {
      linksForgotten = await input.links.forget(run.configId, configOrgsOf(run), [...gone]);
    } catch (err: unknown) {
      notes.push(
        `Which records of the target this removal deleted could not be forgotten ` +
          `(${err instanceof Error ? err.message : String(err)}): a later run of the ` +
          'configuration may point a lookup at one of them.',
      );
    }
  }
  // A lookup the run set that an earlier run of the configuration had left
  // owed, given back empty, is owed again: the next run sets it. Given back
  // without it, the next run left it empty as already copied, and said
  // nothing.
  const givenBack = restored
    ? (() => {
        const left = new Set(restored.left.map((id) => id.slice(0, 15)));
        return back.flatMap(({ ids }) => ids.filter((id) => !left.has(id.slice(0, 15))));
      })()
    : [];
  if (input.links?.reopenOwed && givenBack.length > 0) {
    try {
      const owedAgain = await input.links.reopenOwed(
        run.configId,
        configOrgsOf(run),
        run.runId,
        givenBack,
      );
      if (owedAgain > 0) {
        notes.push(
          `${owedAgain} lookup(s) the run had set, which an earlier run of the configuration ` +
            'left owed, are given back empty and owed again: the next run sets them.',
        );
      }
    } catch (err: unknown) {
      notes.push(
        `The lookups the run had set that this removal gave back empty could not be owed again ` +
          `(${err instanceof Error ? err.message : String(err)}): the next run of the ` +
          'configuration leaves them empty; set them by hand.',
      );
    }
  }
  // So is what an insert gave an account of an earlier run from its contact:
  // the next insert reads the contact again once its pair is forgotten.
  if (input.links?.personsOf && givenBack.length > 0) {
    const orgs = configOrgsOf(run);
    try {
      const persons = await input.links.personsOf(run.configId, orgs, givenBack);
      if (persons.length > 0) {
        await input.links.forget(
          run.configId,
          orgs,
          persons.map(([, contact]) => contact),
        );
      }
    } catch (err: unknown) {
      notes.push(
        `The contacts of the person accounts this removal gave back could not be forgotten ` +
          `(${err instanceof Error ? err.message : String(err)}): the next insert of the ` +
          'configuration does not give the accounts what those contacts hold.',
      );
    }
  }
  return {
    result,
    planned,
    plannedBack,
    plannedUndelete,
    notes,
    ...(linksForgotten ? { linksForgotten } : {}),
    ...(earlierStamped.length > 0 ? { earlierStamped } : {}),
    ...(outcome.duplicateSets ? { duplicateSets: outcome.duplicateSets } : {}),
  };
}

/**
 * What a removal of a run's creations would do, read as {@link removeSyncRun}
 * reads the run before its first write — the run's span, what its earlier
 * removals stamped and when they ran — and nothing written, to the org or to
 * where what the run's removals did is kept (`RunRemovalOptions.previewOnly`).
 * What it would give back of the records the run wrote over is read by the
 * same rule: which stay as someone changed them, and whose changes it reads
 * as the target's automation's. What it would bring back of those the run
 * deleted is not read here: a Sync run's preview counts them from its plan,
 * as the most a removal would write (`previewRemoval`).
 *
 * What hangs from the records is read too, as the removal reads it at each
 * object's turn (`RunRemovalOptions.previewHeld`): an account someone had
 * added a contact to since was counted to delete, and the removal kept it.
 *
 * @param input - With `automationMade`, the ids of what the sweep asked with
 *   the removal would take, which holds nothing; `givesBack`, the records
 *   the run wrote over whose values from before are still kept: those the
 *   removal gives back before its first delete hold nothing either; and
 *   `overwrote`, the run's updates that got no answer and have ended, which
 *   may have written those after the run, and `landing`, those of the records
 *   it created (`runCallsNow`).
 * @returns The removal's outcome, its `preview` set unless it was stopped,
 *   how many records it sets out to take, what it would do with each
 *   object's records of `givesBack`, and what the removal would note of them.
 */
export async function previewSyncRun(
  input: Pick<
    SyncRunRemovalInput,
    'run' | 'org' | 'includeChanged' | 'signal' | 'runUserId' | 'automationMade'
  > & {
    givesBack?: ReadonlyArray<{ readonly objectApiName: string; readonly ids: readonly string[] }>;
    overwrote?: readonly CallEnded[];
    landing?: readonly CallLanding[];
  },
): Promise<{
  outcome: RunRemovalOutcome;
  planned: number;
  givenBack?: GivenBackPreview[];
  notes?: string[];
}> {
  const { run } = input;
  const givesBack = input.givesBack ?? [];
  const plan = syncRemovalPlan(run);
  const { options: readingWho, wroteOver } = whoChanged(run, input.org, input.runUserId);
  const landed = [
    ...(givesBack.length > 0 ? (input.overwrote ?? []) : []),
    ...(input.landing ?? []),
  ];
  const late = await landedLate(input.org, run, landed, {
    lastWriteAt: writtenUntil(run),
    runUserId: input.runUserId ?? run.runUserId,
    includeChanged: input.includeChanged,
  });
  const stampsBefore = { ...run.removal?.removalStamps, ...late.stamps };
  const outcome = await removeRunRecords(input.org, plan, {
    ...runTimes(run),
    ...readingWho,
    ...(run.removal?.removalStamps ? { removalStamps: run.removal.removalStamps } : {}),
    ...(run.removal?.removalSpans ? { removalSpans: run.removal.removalSpans } : {}),
    lateStamps: late.stamps,
    includeChanged: input.includeChanged,
    ...(input.runUserId ? { runUserId: input.runUserId } : {}),
    previewOnly: true,
    previewHeld: true,
    sayTakenUnderKept: true,
    ...(input.automationMade ? { automationMade: input.automationMade } : {}),
    ...(givesBack.length > 0
      ? { givenBackFirst: givenBackFirst(input, givesBack, wroteOver, stampsBefore) }
      : {}),
    ...(input.signal ? { signal: input.signal } : {}),
  });
  const planned = plan.reduce((sum, object) => sum + object.ids.length, 0);
  const notes = late.notes.length > 0 ? { notes: late.notes } : {};
  if (givesBack.length === 0 || !outcome.preview) return { outcome, planned, ...notes };
  const givenBack = await previewGivenBack(input, givesBack, wroteOver, stampsBefore);
  const { preview, ...stopped } = outcome;
  if (!givenBack) return { outcome: stopped, planned };
  const named = givenBack.flatMap(({ changedBy, redatedByAutomation }) => [
    ...Object.keys(changedBy),
    ...(redatedByAutomation?.users ?? []),
  ]);
  const unnamed = named.filter((user) => preview.userNames[user] === undefined);
  const userNames = { ...preview.userNames, ...(await userNamesOf(input.org, unnamed)) };
  return {
    outcome: { ...outcome, preview: { ...preview, userNames } },
    planned,
    givenBack,
    ...notes,
  };
}

/** What a removal would do with the records of one object the run wrote over, nothing written. */
export interface GivenBackPreview {
  objectApiName: string;
  /** Those whose values from before the run are kept: what the removal sets out to give back. */
  planned: number;
  /** Those it would give their values back; the org may still refuse some. */
  toGiveBack: number;
  /** Those someone changed since the run, or someone else as it still wrote. */
  changedSince: number;
  /** Of those, the ones it leaves as they are: all of them, unless changed records are included. */
  keptChanged: number;
  /** Of `keptChanged`: see `SyncRestoreObjectResult.keptChangedDuring`. */
  keptChangedDuring?: number;
  /** Who last modified the records changed since, by user Id: how many each. */
  changedBy: Record<string, number>;
  /** As the removal counts them: see `SyncRestoreObjectResult.redatedByAutomation`. */
  redatedByAutomation?: ForgeRedatedByAutomation;
  /** Those no longer in the org. */
  alreadyGone: number;
  /** Those that could not be read, which the removal would leave. */
  unread: number;
  /** Why some could not be read, or not whole, in the org's words. */
  reasons: string[];
}

/**
 * What a removal would do with the records of `givesBack`, told as
 * `restoreOverwrites` tells them; nothing once it was stopped.
 */
async function previewGivenBack(
  {
    run,
    org,
    includeChanged,
    signal,
  }: Pick<SyncRunRemovalInput, 'run' | 'org' | 'includeChanged' | 'signal'>,
  givesBack: ReadonlyArray<{ readonly objectApiName: string; readonly ids: readonly string[] }>,
  wroteOver: WrittenOverChanges | undefined,
  stamps: Readonly<Record<string, string>>,
): Promise<GivenBackPreview[] | undefined> {
  const objects = new Map<string, GivenBackPreview>();
  const runEnd = await endOnOrgClock(org, run);
  const reads = readOverwritten(org, givesBack, runEnd, stamps, wroteOver);
  for (;;) {
    if (signal?.aborted) return undefined;
    const next = await reads.next();
    if (next.done) return [...objects.values()];
    const { objectApiName, ids, rows, unread, whoUnread } = next.value;
    const object = objects.get(objectApiName) ?? {
      objectApiName,
      planned: 0,
      toGiveBack: 0,
      changedSince: 0,
      keptChanged: 0,
      changedBy: {},
      alreadyGone: 0,
      unread: 0,
      reasons: [],
    };
    objects.set(objectApiName, object);
    object.planned += ids.length;
    const reason = unread ?? (whoUnread !== undefined ? whoChangedUnread(whoUnread) : undefined);
    if (reason !== undefined && !object.reasons.includes(reason)) object.reasons.push(reason);
    if (unread !== undefined) {
      object.unread += ids.length;
      continue;
    }
    object.alreadyGone += ids.length - rows.length;
    for (const { id, unchanged, by } of rows) {
      const change = wroteOver?.whose(id);
      if (unchanged || includeChanged) object.toGiveBack++;
      if (unchanged) {
        if (change?.by !== 'automation' || includeChanged) continue;
        const { redatedByAutomation: before } = object;
        object.redatedByAutomation = redatedAlso(before, change.userId, false);
        continue;
      }
      object.changedSince++;
      if (by !== undefined) object.changedBy[by] = (object.changedBy[by] ?? 0) + 1;
      if (includeChanged) continue;
      object.keptChanged++;
      if (change?.by === 'someone') object.keptChangedDuring = (object.keptChangedDuring ?? 0) + 1;
    }
  }
}

/**
 * Of `givesBack`, the records a removal run now gives their values back, some
 * at a time, told as {@link previewGivenBack} counts them. Those that could
 * not be read are left out, as the removal leaves them.
 *
 * @param overwrote - The run's updates that got no answer and have ended.
 */
export async function* toGiveBackNow(
  input: Pick<SyncRunRemovalInput, 'run' | 'org' | 'includeChanged' | 'runUserId'>,
  givesBack: ReadonlyArray<{ readonly objectApiName: string; readonly ids: readonly string[] }>,
  overwrote: readonly CallEnded[],
): AsyncGenerator<{ objectApiName: string; ids: string[] }> {
  const { run, org, includeChanged } = input;
  const { wroteOver } = whoChanged(run, org, input.runUserId);
  const { stamps } = await landedLate(org, run, overwrote, {
    lastWriteAt: writtenUntil(run),
    runUserId: input.runUserId ?? run.runUserId,
  });
  const reads = readOverwritten(
    org,
    givesBack,
    await endOnOrgClock(org, run),
    { ...run.removal?.removalStamps, ...stamps },
    includeChanged ? undefined : wroteOver,
  );
  for await (const { objectApiName, rows } of reads) {
    const ids = rows.filter(({ unchanged }) => unchanged || includeChanged).map(({ id }) => id);
    yield { objectApiName, ids };
  }
}

/**
 * Of records found hanging from what the run created, those its removal gives
 * their values from before back first (`RunRemovalOptions.givenBackFirst`),
 * told as the removal tells them: `givesBack`, less those changed since the
 * run, or by someone else as it wrote, unless the request includes them.
 */
function givenBackFirst(
  { run, org, includeChanged }: Pick<SyncRunRemovalInput, 'run' | 'org' | 'includeChanged'>,
  givesBack: ReadonlyArray<{ readonly objectApiName: string; readonly ids: readonly string[] }>,
  wroteOver: WrittenOverChanges | undefined,
  stamps: Readonly<Record<string, string>>,
): NonNullable<RunRemovalOptions['givenBackFirst']> {
  const byObject = new Map(
    givesBack.map(({ objectApiName, ids }) => [
      objectApiName,
      new Set(ids.map((id) => id.slice(0, 15))),
    ]),
  );
  let runEnd: Promise<number> | undefined;
  return async (objectApiName, ids) => {
    const given = byObject.get(objectApiName);
    const mine = ids.filter((id) => given?.has(id.slice(0, 15)));
    if (mine.length === 0 || includeChanged) return new Set(mine.map((id) => id.slice(0, 15)));
    runEnd ??= endOnOrgClock(org, run);
    return unchangedSinceTheRun(
      org,
      [{ objectApiName, ids: mine }],
      await runEnd,
      stamps,
      wroteOver,
    );
  };
}

/** What someone else changed of an earlier run's records before a later one wrote over them. */
export interface ChangedBetween {
  /** The records whose change is theirs, each by its first fifteen characters. */
  theirs: Set<string>;
  /** Whose the changes were that came while the earlier run was still writing, when some were another's. */
  asItWrote?: WrittenOverChanges;
}

/** A run, with what dates its writes on the org's clock (`wroteOnOrgClock`). */
type RunWithTimes = Pick<
  SyncRunKept,
  | 'runId'
  | 'startedAt'
  | 'firstWrittenAt'
  | 'lastWriteAt'
  | 'lastWrittenAt'
  | 'end'
  | 'clock'
  | 'realtime'
  | 'pauses'
>;

/**
 * Of the records a run wrote over or deleted, per earlier run of the same
 * target, those someone changed since that run or as it still wrote, before
 * this one: the org dated each modified after the earlier run's last write —
 * on the org's clock, by the reading that run kept of it, with the leeway a
 * removal reads it with — and before this run first wrote it
 * (`SyncRunKept.heldBefore`); or before that last write, by someone the
 * earlier run's own removal would keep it for (`changedAsEarlierRunWrote`).
 *
 * A change of the user the removal writes as counts like any other, whoever
 * was signed in as them, unless a run made it: dated while one of the runs
 * known here was writing, or by a removal that gave the record back to the
 * earlier run. Taken for the runs' own, what a person had set by hand after a
 * session was lost once the next one was taken back, then the first. By run id.
 */
export async function changedBetweenRuns(
  org: Pick<RemovalOrg, 'query' | 'serverTime'> & Partial<Pick<RemovalOrg, 'userId'>>,
  run: RunWithTimes & Pick<SyncRunKept, 'heldBefore'>,
  earlierRuns: ReadonlyArray<RunWrittenOver & RunWithTimes>,
): Promise<Map<string, ChangedBetween>> {
  const between = new Map<string, ChangedBetween>();
  const found = run.heldBefore ?? {};
  const held = Object.entries(found);
  if (held.length === 0 || earlierRuns.length === 0) return between;
  const writerOf = writerOnce(org);
  const writer = await writerOf();
  let now: Promise<number> | undefined;
  const aheadNow = (): Promise<number> => (now ??= orgAheadOf(org));
  const wroteAt = new Map<string, Wrote>();
  for (const each of [run, ...earlierRuns]) {
    wroteAt.set(each.runId, await wroteOnOrgClock(each, writtenUntil(each), aheadNow));
  }
  for (const other of earlierRuns) {
    // An earlier run whose last write is unknown: every record reads as
    // changed since it, as its own removal reads them.
    const wrote = wroteAt.get(other.runId) ?? (await wroteOnOrgClock(other, undefined, aheadNow));
    const stamped = new Map(
      Object.entries(other.removal?.removalStamps ?? {}).map(([id, at]) => [
        id.slice(0, 15),
        Date.parse(at),
      ]),
    );
    const byARun = (key: string, at: number): boolean =>
      at <= (stamped.get(key) ?? Number.NaN) ||
      [...wroteAt].some(
        ([runId, { start, end, pauses }]) =>
          runId !== other.runId && at >= start && at <= end && !withinAPause(pauses, at),
      );
    const theirs = new Set<string>();
    for (const [key, { at: dated, by }] of held) {
      const at = Date.parse(dated);
      const own = writer !== undefined && by !== undefined && by.slice(0, 15) === writer;
      // Another's, made as it wrote, is told below.
      const since = at > wrote.end || (own && withinAPause(wrote.pauses, at));
      if (since && !(own && byARun(key, at))) theirs.add(key);
    }
    const asItWrote = await changedAsEarlierRunWrote(org, other, found, wrote, writerOf);
    for (const [key] of asItWrote ? held : []) {
      if (asItWrote?.whose(key)?.by === 'someone') theirs.add(key);
    }
    if (theirs.size > 0 || asItWrote) {
      between.set(other.runId, { theirs, ...(asItWrote ? { asItWrote } : {}) });
    }
  }
  return between;
}

/** What a removal says of the records it gave back to a run before the one it removes. */
export function earlierRunHolds({ runId, records }: { runId: string; records: number }): string {
  return (
    `${records} record(s) given back hold the values of the earlier run ${runId} again, ` +
    'stamped on it: its own removal reads them as that run left them.'
  );
}

/**
 * Of the records given back to an earlier run, those someone else than its
 * user was the last to modify as it wrote, read as the target's automation's:
 * said now, with who, as that run's own removal reads this one's dates on them.
 */
async function automationsOfEarlier(
  org: Pick<RemovalOrg, 'query'>,
  runId: string,
  ids: readonly string[],
  asItWrote: WrittenOverChanges | undefined,
): Promise<string[]> {
  const users = ids.flatMap((id) => {
    const change = asItWrote?.whose(id);
    return change?.by === 'automation' ? [change.userId] : [];
  });
  if (users.length === 0) return [];
  const names = await userNamesOf(org, users);
  const who = [...new Set(users)].map((user) => names[user] ?? user).join(', ');
  return [
    `${users.length} record(s) the run ${runId} wrote were last changed as it wrote by ${who}, ` +
      'who changed nearly all it wrote, or nearly all of one object as it wrote it: read as the ' +
      "target's automation, so the removal of that run will not keep them for it. To keep one, " +
      'change any field of it before that removal.',
  ];
}

/**
 * When the run last wrote, by this machine's clock: its last write of any
 * kind, or, for a run kept before its writes were all dated, its last
 * creation or its end. A record it wrote over modified later was changed since.
 */
export function writtenUntil(
  run: Pick<SyncRunKept, 'lastWriteAt' | 'lastWrittenAt' | 'end'>,
): string | undefined {
  return run.lastWriteAt ?? run.lastWrittenAt ?? run.end?.at;
}

/**
 * What a removal of `run` keeps for the checkpoints of its target before its
 * first write (`checkpoint/maskingsLeft.ts`): it gives back what the target
 * held as the run wrote over and deleted, masked values among them when a
 * masking held then, given back since. An account goes with its contact,
 * whichever of the two the run wrote: what it wrote does not say whether the
 * org has person accounts.
 */
export function heldBeforeTheRun(run: SyncRunKept): DataChange {
  const objects = [...syncRestorePlan(run), ...syncUndeletePlan(run)];
  return {
    kind: 'restoring',
    from: run.startedAt,
    to: writtenUntil(run) ?? new Date().toISOString(),
    objects: withPersonPair(objects.map(({ objectApiName }) => objectApiName)),
  };
}

/** What a removal gave back of `back` when the store of its values from before could not be read: nothing. */
function noneGivenBack(
  back: ReadonlyArray<{ objectApiName: string; ids: readonly string[] }>,
): Pick<SyncRestoreOutcome, 'objects' | 'cancelled'> {
  return {
    cancelled: false,
    objects: back.map(({ objectApiName, ids }) => ({
      objectApiName,
      planned: ids.length,
      restored: 0,
      keptChanged: 0,
      alreadyGone: 0,
      refused: ids.length,
      notKept: 0,
      reasons: [],
    })),
  };
}

/**
 * Records a restore left holding the run's values, all or some of them:
 * changed since, refused, no longer kept, not reached, in a call the org may
 * still be running, given back but for fields the target no longer takes.
 */
function leftOver(object: SyncRestoreObjectResult): number {
  return (
    object.keptChanged +
    object.refused +
    object.notKept +
    (object.notReached ?? 0) +
    (object.underway ?? 0) +
    (object.restoredWithout ?? 0)
  );
}

/**
 * How a removal ended once what it brought back from the recycle bin is
 * counted too: a success only when it left none of the run's deletions
 * deleted either; partial when it did anything, and left some, or left some
 * the org may still be deleting, which the next removal brings back. A
 * checkpoint's rewind and its undo end by it as a Sync run's removal does.
 */
export function withUndelete(
  status: ForgeUndoStatus,
  deleted: readonly ForgeUndoObjectResult[],
  restored: Pick<SyncRestoreOutcome, 'objects' | 'cancelled'> | undefined,
  undeleted: Pick<SyncUndeleteOutcome, 'objects' | 'cancelled'> | undefined,
): ForgeUndoStatus {
  if (!undeleted || status === 'cancelled') return status;
  if (undeleted.cancelled) return 'cancelled';
  const leftDeleted = undeleted.objects.some((object) => undeleteLeftOver(object) > 0);
  if (status === 'success' && !leftDeleted) return 'success';
  const did =
    deleted.some((object) => object.deleted > 0) ||
    (restored?.objects ?? []).some((object) => object.restored > 0) ||
    undeleted.objects.some(
      (object) => object.undeleted + (object.madeAgain ?? 0) + (object.underway ?? 0) > 0,
    );
  if (status === 'partial') return 'partial';
  return did ? 'partial' : 'failure';
}

/**
 * How a removal ended once what it gave back is counted with what it
 * deleted: a success only when it left nothing holding the run's values
 * either; partial when it deleted or gave back something, and left the rest,
 * or left some the org may still be writing, which the next removal gives back.
 * A checkpoint's rewind and its undo end by it as a Sync run's removal does.
 */
export function withRestore(
  status: ForgeUndoStatus,
  deleted: readonly ForgeUndoObjectResult[],
  restored: Pick<SyncRestoreOutcome, 'objects' | 'cancelled'> | undefined,
): ForgeUndoStatus {
  if (!restored || status === 'cancelled') return status;
  if (restored.cancelled) return 'cancelled';
  const backLeft = restored.objects.some((object) => leftOver(object) > 0);
  if (status === 'success' && !backLeft) return 'success';
  const did =
    deleted.some((object) => object.deleted > 0) ||
    restored.objects.some(
      (object) => object.restored + (object.restoredWithout ?? 0) + (object.underway ?? 0) > 0,
    );
  return did ? 'partial' : 'failure';
}

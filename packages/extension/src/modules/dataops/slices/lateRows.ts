/**
 * The rows no slice of a masking holds, counted once it read every object to
 * its end: those past an object's last slice, and those that came in a range
 * a slice had masked.
 *
 * In a range, the date alone does not tell them: an org dates a row as it is
 * inserted and shows it once its transaction ends, so one a load inserted
 * before the slice was read may show only after. The rows created since an
 * hour before that read are counted (`createdMeanwhile.ts`), and where there
 * are any, they are told apart by Id from those the slices of the range hold.
 * Those left are the ones that hold a value to mask (`lateRecords.ts`), and
 * how many of them the user the run writes as created is said with them.
 */

import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import { maskedRowsOf } from '../archivedActivities.js';
import { lookedBackFrom } from '../createdMeanwhile.js';
import type { LateRecords } from '../lateRecords.js';
import { rowsOfTheRun, type IdPage } from '../maskingPages.js';
import type { MaskingTally } from '../maskingTally.js';
import type { BackupSet, BackupSetObject, BackupSlice } from './backupSet.js';
import { lateCountStatement, tailCountStatement, type SliceBounds } from './sliceStatement.js';

/** How many Ids a page of them holds. */
export const LATE_IDS_A_PAGE = 2_000;

/** The clock a set's late rows are looked for from, where a slice kept none of its own. */
type SetClock = Pick<BackupSet, 'serverStartedAt' | 'startedAt'>;

/** What is asked of the org, and of the files the slices kept. */
export interface LateRowsReads {
  /** The answer of a count. */
  count(objectApiName: string, soql: string): Promise<number>;
  /** A page of the records of an object under its filter, by Id, within `bounds`. */
  page(entry: BackupSetObject, bounds: SliceBounds, fields: string): Promise<IdPage>;
  /** Which of the records that came are left with values, and who created them. */
  late: LateRecords;
  /** The Ids the slices of a range hold: its own, and those of its late rows. */
  held(entry: BackupSetObject, slice: BackupSlice): Promise<Set<string>>;
  /** Whether the run is to make no call more. */
  halted(): boolean;
  log(line: string): void;
}

/**
 * Where the late rows of a slice's range are read: the range, from an hour
 * before the slice was read, or before the set began where it kept no clock.
 *
 * @param afterId - Past which row; the start of the range, when absent.
 */
export function lateBoundsOf(
  slice: BackupSlice,
  set: SetClock,
  afterId = slice.afterId,
): SliceBounds {
  return {
    ...(afterId !== undefined ? { afterId } : {}),
    ...(slice.lastId !== undefined ? { untilId: slice.lastId } : {}),
    createdSince: lookedBackFrom(slice.readSince ?? set.serverStartedAt ?? set.startedAt),
  };
}

/**
 * Count the rows no slice holds, of each object of a set read to its end:
 * past its last slice, a read of its own; then in the ranges its slices
 * masked, slice by slice, once a count over all of them says some are recent.
 * A read the org refuses is logged, and said with the run's end.
 *
 * @param tallies - Of the objects of the run that ends: those left that its user created go there.
 * @returns The objects whose late rows were not counted, each with why.
 */
export async function countLateRows(
  set: Pick<BackupSet, 'setId' | 'objects'> & SetClock,
  reads: LateRowsReads,
  tallies: readonly MaskingTally[] = [],
): Promise<string[]> {
  const unread: string[] = [];
  for (const entry of set.objects) {
    const { objectApiName } = entry;
    const where = maskedRowsOf(objectApiName, entry.where);
    const tally = tallies.find((t) => t.objectApiName === objectApiName);
    try {
      entry.lateCounted = true;
      const ranges = entry.slices.filter((s) => !s.late && s.lastId !== undefined);
      const lastEnd = ranges.at(-1)?.lastId;
      const tail = await reads.count(
        objectApiName,
        lastEnd !== undefined
          ? tailCountStatement(objectApiName, where, lastEnd)
          : `SELECT COUNT() FROM ${objectApiName}${rowsOfTheRun(where, undefined)}`,
      );
      delete entry.tailLeft;
      if (tail > 0) {
        // Every one of them is taken for left until they are read.
        const { done } = entry;
        entry.tailLeft = tail;
        entry.done = false;
        const past = await lateRowsWithin(
          entry,
          (afterId) => (afterId !== undefined ? { afterId } : {}),
          lastEnd,
          reads,
          tally,
        );
        entry.tailLeft = past;
        if (past === 0) {
          delete entry.tailLeft;
          entry.done = done;
        }
      }
      if (lastEnd === undefined || set.serverStartedAt === undefined) continue;
      const since = lookedBackFrom(set.serverStartedAt);
      const recent = await reads.count(
        objectApiName,
        lateCountStatement(objectApiName, where, since, { untilId: lastEnd }),
      );
      if (recent === 0) continue;
      for (const slice of ranges) {
        const left = await lateRowsIn(slice, entry, where, set, reads, tally);
        if (left > 0) slice.lateLeft = left;
        else delete slice.lateLeft;
      }
    } catch (err: unknown) {
      delete entry.lateCounted;
      const why = extractErrorMessage(err);
      reads.log(
        `[WARN] dataops: the ${objectApiName} records created during set ${set.setId} were not ` +
          `counted: ${why}`,
      );
      unread.push(`${objectApiName} (${why})`);
    }
  }
  return unread;
}

/** How many rows of a slice's range no slice holds. */
async function lateRowsIn(
  slice: BackupSlice,
  entry: BackupSetObject,
  where: string | undefined,
  set: SetClock,
  reads: LateRowsReads,
  tally: MaskingTally | undefined,
): Promise<number> {
  const { createdSince, untilId, ...from } = lateBoundsOf(slice, set);
  if (createdSince === undefined || untilId === undefined) return 0;
  const recent = await reads.count(
    entry.objectApiName,
    lateCountStatement(entry.objectApiName, where, createdSince, { ...from, untilId }),
  );
  if (recent === 0) return 0;
  const held = await reads.held(entry, slice);
  const boundsPast = (afterId: string | undefined): SliceBounds =>
    lateBoundsOf(slice, set, afterId);
  return lateRowsWithin(entry, boundsPast, slice.afterId, reads, tally, held);
}

/**
 * How many rows between two bounds are left with a value to mask, read page
 * after page; those the user of the run created go to `tally`.
 *
 * @param boundsPast - The bounds, past a row or from their start.
 * @param from - The row they start past.
 * @param held - The rows the slices hold, which are not left; absent past the last slice.
 */
async function lateRowsWithin(
  entry: BackupSetObject,
  boundsPast: (afterId: string | undefined) => SliceBounds,
  from: string | undefined,
  reads: LateRowsReads,
  tally: MaskingTally | undefined,
  held?: ReadonlySet<string>,
): Promise<number> {
  const { objectApiName } = entry;
  let left = 0;
  let afterId = from;
  do {
    if (reads.halted()) throw new Error('the run was stopped first');
    const within = boundsPast(afterId);
    const page = (fields: string): Promise<IdPage> => reads.page(entry, within, fields);
    const { rows, next } = held
      ? await reads.late.among(objectApiName, page, async () => (row) => !held.has(String(row.Id)))
      : await reads.late.whole(objectApiName, page);
    if (tally) await reads.late.countOwn(tally, rows);
    left += rows.length;
    afterId = next;
  } while (afterId !== undefined);
  return left;
}

/**
 * Keep how far the late rows of a range were taken into a slice of their own:
 * all of them, or, of one that came back full, up to the last it read.
 *
 * @param range - The slice whose range they came in.
 */
export function tookLateRows(
  range: BackupSlice,
  taken: { lastId?: string; read: number; sizeUsed: number; readSince?: string },
): void {
  if (taken.lastId !== undefined && taken.read >= taken.sizeUsed) {
    range.lateAfterId = taken.lastId;
    return;
  }
  delete range.lateLeft;
  delete range.lateAfterId;
  if (taken.readSince !== undefined) range.readSince = taken.readSince;
}

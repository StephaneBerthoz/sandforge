/**
 * The rows no slice of a masking holds, counted once it read every object to
 * its end: those past an object's last slice, and those that came in a range
 * a slice had masked.
 *
 * In a range, the date alone does not tell them: an org dates a row as it is
 * inserted and shows it once its transaction ends, so one a load inserted
 * before the slice was read may show only after. The rows created since an
 * hour before that read are counted (`createdMeanwhile.ts`), and where there
 * are any, read by Id, page after page over every range of the object at once,
 * and told apart from those the slices of their range hold. Asked range by
 * range, two requests each, they took ten of a set of five slices of 401 rows.
 * Those left are the ones that hold a value to mask (`lateRecords.ts`), and
 * how many of them the user the run writes as created is said with them.
 */

import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import { maskedRowsOf } from '../archivedActivities.js';
import { compareIds } from '../../forge/sample/sampleRank.js';
import { lookedBackFrom } from '../createdMeanwhile.js';
import type { LateRecords } from '../lateRecords.js';
import { rowsOfTheRun, type IdPage } from '../maskingPages.js';
import type { MaskingTally } from '../maskingTally.js';
import type { BackupSet, BackupSetObject, BackupSlice } from './backupSet.js';
import { lateReadsOf } from './slicePlan.js';
import { lateCountStatement, tailCountStatement, type SliceBounds } from './sliceStatement.js';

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

/** The slices of an object that hold a range, those of its late rows apart. */
const rangesOf = ({ slices }: Pick<BackupSetObject, 'slices'>): BackupSlice[] =>
  slices.filter((slice) => !slice.late && slice.lastId !== undefined);

/** The most pages {@link countLateRows} reads of an object once it counted: every row its slices hold created lately. */
export function lateReadsIn({ slices }: Pick<BackupSetObject, 'slices'>): number {
  return lateReadsOf(slices.reduce((sum, { rows }) => sum + rows, 0));
}

/**
 * Count the rows no slice holds, of each object of a set read to its end:
 * past its last slice, a read of its own; then in the ranges its slices
 * masked, once a count over all of them says some are recent. A read the org refuses is logged, and said with the run's end.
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
      const ranges = rangesOf(entry);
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
        const past = await lateRowsPast(entry, lastEnd, reads, tally);
        entry.tailLeft = past;
        if (past === 0) {
          delete entry.tailLeft;
          entry.done = done;
        }
      }
      if (lastEnd === undefined || set.serverStartedAt === undefined) continue;
      const left = await lateRowsIn(ranges, entry, set, reads, tally);
      for (const range of ranges) {
        const late = left.get(range) ?? 0;
        if (late > 0) range.lateLeft = late;
        else delete range.lateLeft;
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

/** The date the rows of a range are told apart by. */
const CREATED_DATE = 'CreatedDate';

/** The fields of a read, that date among them. */
const dated = (fields: string): string =>
  fields.split(', ').includes(CREATED_DATE) ? fields : `${fields}, ${CREATED_DATE}`;

type Row = Record<string, unknown>;

/**
 * How many rows of each range no slice holds, among those with a value to
 * mask; none of a range left out of the answer. Those the user of the run
 * created go to `tally`.
 *
 * @param ranges - The slices of the object that hold one, in the order of their Ids; one at least.
 */
async function lateRowsIn(
  ranges: readonly BackupSlice[],
  entry: BackupSetObject,
  set: SetClock,
  reads: LateRowsReads,
  tally: MaskingTally | undefined,
): Promise<Map<BackupSlice, number>> {
  const { objectApiName } = entry;
  const left = new Map<BackupSlice, number>();
  const since = ranges.map((range) => String(lateBoundsOf(range, set).createdSince));
  const createdSince = since.reduce((first, each) => (each < first ? each : first));
  const untilId = String(ranges.at(-1)?.lastId);
  const recent = await reads.count(
    objectApiName,
    lateCountStatement(objectApiName, maskedRowsOf(objectApiName, entry.where), createdSince, {
      untilId,
    }),
  );
  if (recent === 0) return left;

  /** The rows of a page by the range they came in, those created before it looks from apart. */
  const byRange = (rows: readonly Row[]): Map<BackupSlice, string[]> => {
    const came = new Map<BackupSlice, string[]>();
    let at = 0;
    for (const row of rows) {
      const id = String(row.Id);
      while (at < ranges.length - 1 && compareIds(id, String(ranges[at].lastId)) > 0) at++;
      if (Date.parse(String(row[CREATED_DATE])) < Date.parse(since[at])) continue;
      const ids = came.get(ranges[at]);
      if (ids) ids.push(id);
      else came.set(ranges[at], [id]);
    }
    return came;
  };
  // A range may come back over many pages: the file of its slice is read once.
  let read: { range: BackupSlice; held: Set<string> } | undefined;
  const heldIn = async (range: BackupSlice): Promise<Set<string>> => {
    if (read?.range !== range) read = { range, held: await reads.held(entry, range) };
    return read.held;
  };

  let afterId: string | undefined;
  do {
    if (reads.halted()) throw new Error('the run was stopped first');
    const within = { ...(afterId !== undefined ? { afterId } : {}), untilId, createdSince };
    const late = new Map<string, BackupSlice>();
    const { rows, next } = await reads.late.among(
      objectApiName,
      (fields) => reads.page(entry, within, dated(fields)),
      async (ids) => {
        for (const [range, came] of byRange(ids)) {
          const held = await heldIn(range);
          for (const id of came) if (!held.has(id)) late.set(id, range);
        }
        return ({ Id }) => late.has(String(Id));
      },
    );
    if (tally) await reads.late.countOwn(tally, rows);
    for (const { Id } of rows) {
      const range = late.get(String(Id));
      if (range) left.set(range, (left.get(range) ?? 0) + 1);
    }
    afterId = next;
  } while (afterId !== undefined);
  return left;
}

/**
 * How many rows past the last slice are left with a value to mask, read page
 * after page; those the user of the run created go to `tally`.
 *
 * @param from - The row they start past; the first of all, when absent.
 */
async function lateRowsPast(
  entry: BackupSetObject,
  from: string | undefined,
  reads: LateRowsReads,
  tally: MaskingTally | undefined,
): Promise<number> {
  let left = 0;
  let afterId = from;
  do {
    if (reads.halted()) throw new Error('the run was stopped first');
    const within = afterId !== undefined ? { afterId } : {};
    const { rows, next } = await reads.late.whole(entry.objectApiName, (fields) =>
      reads.page(entry, within, fields),
    );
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

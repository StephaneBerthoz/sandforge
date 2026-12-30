/**
 * What a masking run, or a backup, in slices costs, worked out before it is
 * asked from the rows each object holds: its slices, the requests it sends,
 * the Bulk API batches it uses — none —, the disk its snapshots take, and how
 * long it takes. Pure: the org's counts and limits are read elsewhere.
 */

import { MAX_SLICES_PER_SET } from '@sandforge/shared';
import type { SlicePlan, SlicePlanObject } from '@sandforge/shared';

import { SECONDS_PER_PAGE, SECONDS_PER_WRITE } from '../../checkpoint/rewindEstimate.js';

/** Rows a masking run writes back per update call: the most one REST collection takes. */
export const SLICE_WRITE_BATCH = 200;

/**
 * Bytes a row of a snapshot takes on disk, about: its id and the JSON around
 * it, and as much again for each field it keeps. Recalibrated by the size of
 * the first slice's file once it is written.
 */
const BYTES_PER_ROW = 48;
const BYTES_PER_FIELD = 64;

/** One object as a plan reads it. */
export interface SlicePlanInput {
  objectApiName: string;
  /** Rows the run holds it to, as counted. */
  rows: number;
  /** The fields its snapshots keep, the Id among them. */
  fields: number;
  /** Set when the count is the org's approximate one. */
  approximate?: boolean;
  /** Whether the object has an active duplicate rule: three more reads a slice. */
  duplicateRule?: boolean;
  /** About how many reads each update takes of whom its texts are about (`PeopleOfTheRows.readsPerBatch`). */
  peopleReads?: number;
}

/** What a plan says of one object, and of every object. */
export interface SlicesPlanned {
  objects: SlicePlanObject[];
  requests: number;
  parts: { snapshots: number; updates: number; reads: number };
  diskBytes: number;
  seconds: number;
  /** The objects that would make more slices than a set holds. */
  tooMany: string[];
}

/** Slices `rows` make, `size` a slice: one at least, which finds the object empty. */
export function slicesFor(rows: number, size: number): number {
  return Math.max(1, Math.ceil(rows / size));
}

/**
 * The most requests one slice of `rows` sends: its snapshot's pages, the org's
 * clock, and, masked, before each page of it the read of what changed since,
 * its updates, before each the reads of whom its texts are about, and, of an
 * object with a duplicate rule, the clock its first write is dated by and the
 * two reads of what the rule wrote.
 */
export function sliceRequests(
  rows: number,
  pageSize: number,
  options: { masking: boolean; duplicateRule?: boolean; peopleReads?: number },
): number {
  const pages = Math.max(1, Math.ceil(rows / pageSize));
  const updates = options.masking ? Math.ceil(rows / SLICE_WRITE_BATCH) : 0;
  return (
    pages * (options.masking ? 2 : 1) +
    1 +
    updates * (1 + (options.peopleReads ?? 0)) +
    (options.duplicateRule ? 3 : 0)
  );
}

/** What opening a set of slices asks the org: its clock, and its id. */
const SET_REQUESTS = 2;

/** The read that finds an object ended: the org's clock, and a page that holds no row. */
export const END_OF_OBJECT_REQUESTS = 2;

/** The counts of an object's records created while the run went: past its last slice, and in its ranges. */
export const LAST_CHECK_REQUESTS = 2;

/** How many Ids a page of the records created lately in an object's ranges holds. */
export const LATE_IDS_A_PAGE = 2_000;

/**
 * The most pages the last check reads of an object once it counted
 * ({@link LAST_CHECK_REQUESTS}): every one of its `rows` created since an hour
 * before the set began, as a load just before the masking makes them. How many
 * were is not known before the check, and a resume told the counts alone was
 * cut inside it.
 */
export function lateReadsOf(rows: number): number {
  return rows > 0 ? 1 + Math.floor(rows / LATE_IDS_A_PAGE) : 0;
}

/** An object as a run is about to mask it. */
export interface SliceAhead {
  /** The rows it has still to mask, those its slices hold on their lists apart. */
  rows: number;
  /** What trying again the rows on those lists sends, before any other row (`retries.ts`). */
  retries?: { updates: number; reads: number };
  /** Set when a set's slices hold every row of it: no read is left to find its end. */
  ended?: boolean;
  /** The most pages its last check reads, of the rows its slices hold ({@link lateReadsOf}). */
  lateReads?: number;
  /** Set when a resume makes that check of it first too, before it writes. */
  checkedFirst?: true;
  duplicateRule?: boolean;
  peopleReads?: number;
}

/** What trying again the rows an object's slices hold on their lists sends in all. */
const retried = ({ retries }: SliceAhead): number =>
  retries ? retries.updates + retries.reads : 0;

/**
 * What a masking in slices sends from its first write to the end of the first
 * slice it masks: its set opened, unless it resumes one, the rows the org
 * refused tried again, the objects with nothing left read to their end, and
 * that slice; of a set that has none left, the last check of each object, at
 * the most it takes.
 *
 * @param objects - In the order the run takes them.
 */
export function firstSliceRequests(
  objects: readonly SliceAhead[],
  run: { size: number; pageSize: number; resumes: boolean },
): number {
  let sent = run.resumes ? 0 : SET_REQUESTS;
  for (const object of objects) {
    const { rows, ended, duplicateRule, peopleReads } = object;
    sent += retried(object);
    if (rows > 0) {
      const ahead = Math.min(run.size, rows);
      return (
        sent + sliceRequests(ahead, run.pageSize, { masking: true, duplicateRule, peopleReads })
      );
    }
    if (ended !== true) sent += END_OF_OBJECT_REQUESTS;
  }
  return objects.reduce((sum, o) => sum + LAST_CHECK_REQUESTS + (o.lateReads ?? 0), sent);
}

/**
 * The plan of a run in slices.
 *
 * Per object: the count of its rows, each slice's snapshot pages and the org's
 * clock read before it, the read that finds the object ended, three reads of what
 * its duplicate rules wrote when it has one, the updates of a masking run, the
 * reads of whom their texts are about, and those of what changed since a slice
 * was read, a page of it at a time; then the check of the rows created
 * while it went, at the most it reads. Of the run, the org's clock and its id.
 * A backup in slices writes nothing.
 *
 * @param size - Rows a slice holds.
 * @param pageSize - Rows a page of a snapshot reads: 2,000 in a sandbox, 500 in production.
 * @param kind - A masking run writes its rows back; a backup does not.
 */
export function planSlices(
  objects: readonly SlicePlanInput[],
  size: number,
  pageSize: number,
  kind: 'masking' | 'backup',
): SlicesPlanned {
  let snapshots = 0;
  let updates = 0;
  let reads = 0;
  let diskBytes = 0;
  const planned: SlicePlanObject[] = [];
  const tooMany: string[] = [];
  for (const object of objects) {
    const slices = slicesFor(object.rows, size);
    if (slices > MAX_SLICES_PER_SET) tooMany.push(object.objectApiName);
    const full = Math.floor(object.rows / size);
    const rest = object.rows - full * size;
    const pages = full * Math.ceil(size / pageSize) + Math.ceil(rest / pageSize);
    // Each full slice's pages, the rest's, and the read that finds no row past the last.
    snapshots += pages + 1;
    if (kind === 'masking') {
      // A slice writes its own rows: one of 100 sends an update, however many follow it.
      const batches =
        full * Math.ceil(size / SLICE_WRITE_BATCH) + Math.ceil(rest / SLICE_WRITE_BATCH);
      updates += batches;
      // The count before it, the clock of the read that finds its end, what changed since each
      // page was read, whom the texts of each update are about, and what the duplicate rules wrote.
      reads +=
        2 +
        pages +
        batches * (object.peopleReads ?? 0) +
        (object.duplicateRule === true ? 3 * slices : 0);
      // The last check, had every row been created since an hour before.
      reads += lateReadsOf(object.rows);
    }
    // The org's clock before each slice, and the counts of rows created as the run went.
    reads += slices + 2;
    diskBytes += object.rows * (BYTES_PER_ROW + BYTES_PER_FIELD * object.fields);
    planned.push({
      objectApiName: object.objectApiName,
      size,
      slices,
      ...(object.approximate ? { approximate: true as const } : {}),
    });
  }
  if (kind === 'masking' && planned.length > 0) reads += 2;
  return {
    objects: planned,
    requests: snapshots + updates + reads,
    parts: { snapshots, updates, reads },
    diskBytes,
    seconds: Math.round(snapshots * SECONDS_PER_PAGE + updates * SECONDS_PER_WRITE),
    tooMany,
  };
}

/** The rows a page of a query read whole takes, as a snapshot reads an object. */
const QUERY_PAGE = 2_000;

/**
 * What a masking of whole objects sends from its own counts to its end, about,
 * its values kept first: per object its count, and the look, as the run ends,
 * for the records created meanwhile; of one that holds rows, its snapshot's
 * pages, those it is masked from up to the one that finds its end, and its
 * updates, before each the reads of whom its texts are about; of the run, the
 * org's id and clock, and that clock again with the two reads of what the
 * duplicate rules wrote. Nothing where no object holds a row: it ends there.
 *
 * @param pageSize - Rows a page it masks from reads: 2,000 in a sandbox, 500 in production.
 */
export function wholeRunRequests(
  objects: ReadonlyArray<Pick<SlicePlanInput, 'rows' | 'duplicateRule' | 'peopleReads'>>,
  pageSize: number,
): number {
  const held = objects.filter(({ rows }) => rows > 0);
  if (held.length === 0) return 0;
  return held.reduce(
    (sent, { rows, peopleReads = 0 }) => {
      const full = Math.floor(rows / pageSize);
      const updates =
        full * Math.ceil(pageSize / SLICE_WRITE_BATCH) +
        Math.ceil((rows - full * pageSize) / SLICE_WRITE_BATCH);
      return sent + Math.ceil(rows / QUERY_PAGE) + full + 1 + updates * (1 + peopleReads);
    },
    2 * objects.length + 2 + (held.some(({ duplicateRule }) => duplicateRule === true) ? 3 : 0),
  );
}

/**
 * What the read of what an org runs sends, about: a page of each of its seven
 * lists, three of them asked of the Tooling API, which costs two, and the
 * start conditions of its flows.
 */
export const AUTOMATION_READ_ABOUT = 13;

/**
 * A plan's requests with those sent before it writes, those that try the rows
 * the org refused again, and the most the last check of the slices a set
 * already holds takes: a run counts its objects again, and masks the first
 * slice within `firstSlice` of them.
 *
 * @param cost - The plan of the slices alone ({@link planSlices}).
 * @param run.before - What is sent before the run's own counts, about.
 */
export function withReadsBefore(
  cost: Pick<SlicesPlanned, 'requests' | 'parts'>,
  ahead: readonly SliceAhead[],
  run: { size: number; pageSize: number; resumes: boolean; before: number },
): Pick<SlicePlan, 'requests' | 'parts' | 'firstSlice'> {
  const { before } = run;
  const updates = ahead.reduce((sum, { retries }) => sum + (retries?.updates ?? 0), 0);
  const first = ahead.reduce((sum, o) => sum + (o.checkedFirst ? (o.lateReads ?? 0) : 0), 0);
  const reads = ahead.reduce(
    (sum, { retries, lateReads = 0 }) => sum + (retries?.reads ?? 0) + lateReads,
    before + first,
  );
  // A resume counts in two reads, not one, an object read to its end.
  const counts = ahead.reduce((sum, { ended }) => sum + (run.resumes && ended ? 2 : 1), first);
  return {
    requests: cost.requests + updates + reads,
    parts: {
      ...cost.parts,
      updates: cost.parts.updates + updates,
      reads: cost.parts.reads + reads,
    },
    firstSlice: before + counts + firstSliceRequests(ahead, run),
  };
}

/** The disk a plan wants free before it starts: what its snapshots take, and a tenth more. */
export function diskNeeded(diskBytes: number): number {
  return Math.ceil(diskBytes * 1.1);
}

/** A count of bytes as a person reads it: `1.2 GB`, `412 MB`, `80 KB`. */
export function bytesWords(bytes: number): string {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return unit === 0 ? `${bytes} bytes` : `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

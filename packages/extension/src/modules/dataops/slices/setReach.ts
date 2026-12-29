/**
 * How far a set of slices reached, for whoever says what it masked: a run
 * stopped between two slices masked the records before, and none after. A
 * verification reads what the slices kept, so it found no value left in a set
 * stopped at its first slice, and called the masking clean.
 *
 * Its words are light: the MCP server reads them, and loads no connection.
 */

import type { MaskingVerifiedSlices } from '@sandforge/shared';

import type { BackupSet, BackupSetObject } from './backupSet.js';

/** What a set did not reach, of the objects a run masks. */
export type SetShort = Pick<MaskingVerifiedSlices, 'notReached' | 'lateNotCounted'>;

/** Rows of an object its slices hold, those created late apart: they lie behind its last slice. */
function rowsReached(entry: BackupSetObject): number {
  return entry.slices
    .filter((slice) => !slice.late && slice.state !== 'pending')
    .reduce((sum, slice) => sum + slice.rows, 0);
}

/**
 * Keep how many rows an object of a set was counted to hold, as a run takes
 * it up: those its slices hold, and those counted past the last. What came
 * past it and was said late is among them, and what comes in its ranges from
 * now on is to be counted again.
 *
 * @param past - The rows past its last slice; undefined when the org gave only an approximate figure.
 */
export function countedPast(entry: BackupSetObject, past: number | undefined): void {
  if (past === undefined) delete entry.counted;
  else entry.counted = rowsReached(entry) + past;
  delete entry.tailLeft;
  delete entry.lateCounted;
}

/**
 * Whether slices hold every row an object was counted to hold: read to its
 * end, or stopped once they did, before the read that finds it.
 */
function goneThrough(entry: BackupSetObject): boolean {
  return entry.done || (entry.counted !== undefined && rowsReached(entry) >= entry.counted);
}

/** What a set did not reach: nothing of one that ended, and nothing said of one that reached all. */
export function shortOfSet(set: Pick<BackupSet, 'state' | 'objects'>): SetShort {
  if (set.state === 'done') return {};
  const notReached = set.objects
    // Rows left past the last slice once it was read to its end are counted late.
    .filter((entry) => !goneThrough(entry) && entry.tailLeft === undefined)
    .map((entry) => {
      const records = (entry.counted ?? 0) - rowsReached(entry);
      return { objectApiName: entry.objectApiName, ...(records > 0 ? { records } : {}) };
    });
  const lateNotCounted = set.objects
    .filter((entry) => goneThrough(entry) && entry.lateCounted !== true)
    .map((entry) => entry.objectApiName);
  return {
    ...(notReached.length > 0 ? { notReached } : {}),
    ...(lateNotCounted.length > 0 ? { lateNotCounted } : {}),
  };
}

/**
 * A set, its objects those read to their end whose late rows were not
 * counted: what a resume counts before anything else, to mask them itself.
 */
export function lateToCount(set: BackupSet): BackupSet {
  const names = shortOfSet(set).lateNotCounted ?? [];
  // One stopped before the read that finds its end is read there by the resume itself.
  const toCount = set.objects.filter((o) => o.done && names.includes(o.objectApiName));
  return { ...set, objects: toCount };
}

/**
 * Whether a run in slices ends partial whatever it counted: its set is left
 * open, or what came while it went was not counted, with no slice to resume.
 */
export function heldOpen(set: BackupSet | undefined): boolean {
  return (
    set !== undefined && (set.state === 'open' || shortOfSet(set).lateNotCounted !== undefined)
  );
}

/**
 * What a run's end says of the rows created while it went that were not
 * counted, once it read every object: refused by the org, or stopped first.
 *
 * @param unread - The objects whose count the org refused, each with why.
 */
export function lateUnreadSentence(
  set: Pick<BackupSet, 'state' | 'objects'>,
  unread: readonly string[],
): string[] {
  const short = shortOfSet(set);
  const names =
    unread.length > 0 || short.notReached
      ? unread
      : (short.lateNotCounted ?? []).map((name) => `${name} (the run was stopped first)`);
  if (names.length === 0) return [];
  return [
    'Whether records were created during the run in a range a slice had masked could not be ' +
      `read for ${names.join(', ')}: any such record was not masked.`,
  ];
}

/** Per object, the records no slice of a set reached, in words: none of them was masked. */
export function notReachedWords(short: SetShort | undefined): string[] {
  return (short?.notReached ?? []).map(({ objectApiName, records }) =>
    records !== undefined
      ? `${records} ${objectApiName} record(s) no slice reached`
      : `${objectApiName} records no slice reached, how many is not known`,
  );
}

/** Per object, that what came during the runs of a set was not counted: whether any is left is not known. */
export function lateNotCountedWords(short: SetShort | undefined): string[] {
  return (short?.lateNotCounted ?? []).map(
    (name) => `${name} records created during the run not counted`,
  );
}

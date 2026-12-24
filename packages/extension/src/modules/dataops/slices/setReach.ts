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

/** What a set did not reach: nothing of one that ended, and nothing said of one that reached all. */
export function shortOfSet(set: Pick<BackupSet, 'state' | 'objects'>): SetShort {
  if (set.state === 'done') return {};
  const notReached = set.objects
    // Rows left past the last slice once it was read to its end are counted late.
    .filter((entry) => !entry.done && entry.tailLeft === undefined)
    .map((entry) => {
      const records = (entry.counted ?? 0) - rowsReached(entry);
      return { objectApiName: entry.objectApiName, ...(records > 0 ? { records } : {}) };
    });
  const lateNotCounted = set.objects
    .filter((entry) => entry.done && entry.lateCounted !== true)
    .map((entry) => entry.objectApiName);
  return {
    ...(notReached.length > 0 ? { notReached } : {}),
    ...(lateNotCounted.length > 0 ? { lateNotCounted } : {}),
  };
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

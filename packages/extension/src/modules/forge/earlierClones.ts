/**
 * What the last clone between two orgs created of the records a clone is
 * about to insert, and that the target still holds: told before its first
 * write, on a dry run as on a run, by the command line and the panel alike.
 *
 * Matched by record, not by object: the opportunity cloned today is not the
 * one of yesterday, whose account it may share. That account goes in again
 * with it, which is said and stops nothing; the opportunity itself, cloned
 * again, is what is asked. A run read page by page holds no rows before it
 * writes: every record its object had copied counts, unless the two read the
 * object under filters of their own.
 */

import type { EarlierCopies } from '@sandforge/shared';
import {
  earlierCopiesFound,
  type CountInTarget,
  type CreatedLeft,
  type EarlierRun,
} from '../../core/common/earlierCopies.js';
import type { ForgeWriteBoundary } from './ForgeExecutor.js';

/** The filters a run reads its objects under, by object. */
type RowFilters = Readonly<Record<string, string>>;

/** A clone kept between the two orgs. */
export interface KeptClone extends EarlierRun {
  /** What it created that no removal took, by target id. */
  left: readonly CreatedLeft[];
  /** The target's record of each source record it read. */
  table: Readonly<Record<string, string>>;
  /** What it read its objects under (`objectSoqlFilters`). */
  filters?: RowFilters | undefined;
}

/** The clone about to write. */
export interface CloneAgain {
  /** What its gate is shown: the rows it inserts, or their count. */
  objects: ForgeWriteBoundary['objects'];
  /** Whether an object is one the clone was asked for, and not one that comes with it. */
  asked: (objectApiName: string) => boolean;
  /** What it reads its objects under (`objectSoqlFilters`). */
  filters?: RowFilters | undefined;
  /** Whether it matches the target's records of an object by an external id: it makes none again. */
  matched?: (objectApiName: string) => boolean;
}

/** Of what a clone left, the records this one inserts again, in the order it writes them. */
function insertedAgain(clone: KeptClone, again: CloneAgain): CreatedLeft[] {
  const left = new Map(clone.left.map(({ objectApiName, ids }) => [objectApiName, ids]));
  return again.objects.flatMap(({ objectApiName, rows, counted }): CreatedLeft[] => {
    const ids = left.get(objectApiName);
    if (!ids || again.matched?.(objectApiName) === true) return [];
    if (counted) {
      const [then, now] = [clone.filters?.[objectApiName], again.filters?.[objectApiName]];
      return then !== undefined && now !== undefined && then !== now
        ? []
        : [{ objectApiName, ids }];
    }
    const kept = new Set(ids);
    const copies = new Set<string>();
    for (const row of rows) {
      const copy = clone.table[String(row['Id'])];
      if (copy !== undefined && kept.has(copy)) copies.add(copy);
    }
    return [{ objectApiName, ids: [...copies] }];
  });
}

/**
 * What the last clone of `clones` left of the records `again` inserts:
 * nothing when the target holds none.
 *
 * @param clones - The clones kept between the two orgs, newest first.
 */
export function earlierCloneCopies(
  clones: Iterable<KeptClone> | AsyncIterable<KeptClone>,
  again: CloneAgain,
  countInTarget: CountInTarget,
): Promise<EarlierCopies | undefined> {
  return earlierCopiesFound(
    clones,
    (clone) => insertedAgain(clone, again),
    again.asked,
    countInTarget,
  );
}

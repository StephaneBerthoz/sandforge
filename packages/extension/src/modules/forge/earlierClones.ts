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
import type { UnansweredRows } from './handWorkOfCalls.js';

/** The filters a run reads its objects under, by object. */
type RowFilters = Readonly<Record<string, string>>;

/**
 * A clone kept between the two orgs, whole: the run, the parts that took it
 * up where it stopped and its retries. Read a part at a time, a clone stopped
 * once its account was written, then resumed, was judged by the resume alone,
 * which had written what comes with that account and not the account: the same
 * clone went in again whole, and nothing was asked.
 */
export interface KeptClone extends EarlierRun {
  /** What its parts created that no removal took, by target id: an object once for each part that wrote some. */
  left: readonly CreatedLeft[];
  /**
   * The rows its parts sent no answer came for, by source id: the target may
   * hold them. None of a part a removal has gone through, which said what it
   * left.
   */
  unanswered?: ReadonlyArray<{ objectApiName: string; sourceIds: readonly string[] }> | undefined;
  /** The target's record of each source record it read, as its parts kept it. */
  tables: ReadonlyArray<Readonly<Record<string, string>>>;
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

/** Whether both clones read an object under filters of their own: neither's records tell the other's. */
function filteredApart(clone: KeptClone, again: CloneAgain, objectApiName: string): boolean {
  const [then, now] = [clone.filters?.[objectApiName], again.filters?.[objectApiName]];
  return then !== undefined && now !== undefined && then !== now;
}

/** Of what a clone sent no answer came for, the rows this one inserts again. */
function sentAgain(clone: KeptClone, again: CloneAgain): UnansweredRows[] {
  const { unanswered = [] } = clone;
  if (unanswered.length === 0) return [];
  return again.objects.flatMap(({ objectApiName, rows, counted }): UnansweredRows[] => {
    // A row another of its parts has a record for was settled: that record is counted.
    const lost = new Set(
      unanswered
        .flatMap((one) => (one.objectApiName === objectApiName ? one.sourceIds : []))
        .filter((id) => clone.tables.every((table) => table[id] === undefined)),
    );
    if (lost.size === 0 || again.matched?.(objectApiName) === true) return [];
    if (counted) {
      return filteredApart(clone, again, objectApiName) ? [] : [{ objectApiName, rows: lost.size }];
    }
    return [{ objectApiName, rows: rows.filter((row) => lost.has(String(row['Id']))).length }];
  });
}

/** Of what a clone left, the records this one inserts again, in the order it writes them. */
function insertedAgain(clone: KeptClone, again: CloneAgain): CreatedLeft[] {
  const left = new Map<string, string[]>();
  for (const { objectApiName, ids } of clone.left) {
    left.set(objectApiName, (left.get(objectApiName) ?? []).concat(ids));
  }
  return again.objects.flatMap(({ objectApiName, rows, counted }): CreatedLeft[] => {
    const ids = left.get(objectApiName);
    if (!ids || again.matched?.(objectApiName) === true) return [];
    if (counted) {
      return filteredApart(clone, again, objectApiName) ? [] : [{ objectApiName, ids }];
    }
    const kept = new Set(ids);
    const copies = new Set<string>();
    for (const row of rows) {
      for (const table of clone.tables) {
        const copy = table[String(row['Id'])];
        if (copy !== undefined && kept.has(copy)) copies.add(copy);
      }
    }
    return [{ objectApiName, ids: [...copies] }];
  });
}

/**
 * What the last clone of `clones` left of the records `again` inserts:
 * nothing when the target holds none, nor may hold any.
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
    (clone) => sentAgain(clone, again),
  );
}

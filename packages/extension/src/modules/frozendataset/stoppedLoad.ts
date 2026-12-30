/**
 * What a Frozen load a cancel or a failure stopped says of itself: no report
 * follows such a load, and its error carries what it had written, and what it
 * still had to write. It said the first alone: a load stopped between its
 * inserts and the pass that sets the lookups of a cycle named none of the
 * lookups its records were left without, nor the objects it never got to, nor
 * the orders it left as drafts.
 */

import type { FrozenSentAgainForALock } from '@sandforge/shared';
import { lockResentOfAStoppedLoad } from './lockResentWrites.js';
import type { LoadLeft, PerObjectLoadResult } from './loadTypes.js';
import type { LoadWritten } from './FrozenDatasetLoader.js';

/** A lookup the first write of a record went without, for the pass after the inserts to set. */
interface PendingLookup {
  objectApiName: string;
  /** The record that lacks it, by its id in the dataset. */
  referenceId: string;
  field: string;
  /** The record it names. */
  targetReferenceId: string;
}

/**
 * What a load stopped once it had written still had to do, by object: the
 * records it never sent, and the lookups and the statuses its records wait
 * for. A lookup at a record the target refused is none: no load sets it.
 */
export function leftOfTheLoad(input: {
  /** The objects of the load in the order it writes them, each with its records' ids in the dataset. */
  objects: ReadonlyArray<{ objectApiName: string; referenceIds: readonly string[] }>;
  /** The result of each object it reached. */
  perObject: ReadonlyArray<Pick<PerObjectLoadResult, 'objectApiName' | 'notInserted'>>;
  /** The lookups its records went in without, those it set since left out. */
  pending: readonly PendingLookup[];
  /** The records written as drafts, those given their own status since left out. */
  statuses: ReadonlyArray<{ objectApiName: string; referenceId: string }>;
  /** The records in the target, by their id in the dataset. */
  mapping: ReadonlyMap<string, string>;
}): LoadLeft | undefined {
  const { objects, perObject, pending, statuses, mapping } = input;
  /** The records of each object reached that no answer came for. */
  const cut = new Map(
    perObject.map(({ objectApiName, notInserted }) => [objectApiName, notInserted ?? 0]),
  );
  const records: LoadLeft['records'] = [];
  const toCome = new Set<string>();
  for (const { objectApiName, referenceIds } of objects) {
    const absent = referenceIds.filter((id) => !mapping.has(id));
    const left = cut.get(objectApiName) ?? absent.length;
    if (left === 0) continue;
    records.push({ objectApiName, records: left });
    for (const id of absent) toCome.add(id);
  }
  const lookups = new Map<string, LoadLeft['lookups'][number]>();
  for (const { objectApiName, referenceId, field, targetReferenceId } of pending) {
    if (!mapping.has(referenceId)) continue;
    if (!mapping.has(targetReferenceId) && !toCome.has(targetReferenceId)) continue;
    const known = lookups.get(`${objectApiName}.${field}`);
    if (known) known.records++;
    else lookups.set(`${objectApiName}.${field}`, { objectApiName, field, records: 1 });
  }
  const drafts = new Map<string, number>();
  for (const { objectApiName, referenceId } of statuses) {
    if (mapping.has(referenceId)) drafts.set(objectApiName, (drafts.get(objectApiName) ?? 0) + 1);
  }
  return records.length + lookups.size + drafts.size > 0
    ? {
        records,
        lookups: [...lookups.values()],
        statuses: [...drafts].map(([objectApiName, count]) => ({ objectApiName, records: count })),
      }
    : undefined;
}

/** What is left of a stopped load in a sentence of its error; nothing of a load that left none. */
export function leftWords(left: LoadLeft | undefined): string {
  if (!left) return '';
  const byObject = (of: LoadLeft['records']): string =>
    of.map((o) => `${o.objectApiName}: ${o.records}`).join(', ');
  const written = byObject(left.records);
  const set = left.lookups.map((o) => `${o.objectApiName}.${o.field}: ${o.records}`).join(', ');
  const drafts = byObject(left.statuses);
  return (
    (written === '' ? '' : ` Still to write (${written}).`) +
    (set === '' ? '' : ` Lookups still to set (${set}).`) +
    (drafts === '' ? '' : ` Statuses still to set, the records created still drafts (${drafts}).`)
  );
}

/**
 * What a load a cancel or a failure stopped sent again for a lock, for its
 * error's payload (`sentAgainForALock`): nothing when none met the lock. No
 * report follows such a load, and its sends again were in the writer's log
 * alone.
 */
export function lockResentPart(
  written: LoadWritten,
): { sentAgainForALock: FrozenSentAgainForALock[] } | Record<string, never> {
  const sentAgainForALock = lockResentOfAStoppedLoad(written);
  return sentAgainForALock.length > 0 ? { sentAgainForALock } : {};
}

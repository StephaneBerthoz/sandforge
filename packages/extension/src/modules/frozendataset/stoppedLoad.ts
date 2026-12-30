/**
 * What a Frozen load a cancel or a failure stopped says of itself: no report
 * follows such a load, and its error carries what it had written, and what it
 * still had to write. It said the first alone: a load stopped between its
 * inserts and the pass that sets the lookups of a cycle named none of the
 * lookups its records were left without, nor the objects it never got to.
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
 * records it never sent, and the lookups its records wait for. A lookup at a
 * record the target refused is none: no load sets it.
 */
export function leftOfTheLoad(input: {
  /** The objects of the load in the order it writes them, each with its records' ids in the dataset. */
  objects: ReadonlyArray<{ objectApiName: string; referenceIds: readonly string[] }>;
  /** The result of each object it reached. */
  perObject: ReadonlyArray<Pick<PerObjectLoadResult, 'objectApiName' | 'notInserted'>>;
  /** The lookups its records went in without, those it set since left out. */
  pending: readonly PendingLookup[];
  /** The records in the target, by their id in the dataset. */
  mapping: ReadonlyMap<string, string>;
}): LoadLeft | undefined {
  const { objects, perObject, pending, mapping } = input;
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
  return records.length + lookups.size > 0
    ? { records, lookups: [...lookups.values()] }
    : undefined;
}

/** What is left of a stopped load in a sentence of its error; nothing of a load that left none. */
export function leftWords(left: LoadLeft | undefined): string {
  if (!left) return '';
  const written = left.records.map((o) => `${o.objectApiName}: ${o.records}`).join(', ');
  const set = left.lookups.map((o) => `${o.objectApiName}.${o.field}: ${o.records}`).join(', ');
  return (
    (written === '' ? '' : ` Still to write (${written}).`) +
    (set === '' ? '' : ` Lookups still to set (${set}).`)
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

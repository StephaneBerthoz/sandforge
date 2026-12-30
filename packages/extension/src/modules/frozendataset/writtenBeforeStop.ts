import type { FrozenWrittenBeforeStop } from '@sandforge/shared';
import type { LoadWritten } from './FrozenDatasetLoader.js';

/**
 * What a load a cancel or a failure stopped had written per object before
 * it, as its error carries it (`writtenPerObject`): the records it inserted,
 * the placeholders it created, the records the target refused, and what its
 * reload's purge deleted or deactivated, in the order the load reached them,
 * and the rows the stop kept from the target, of the object it cut and of
 * those it came before, without which what went in read as the whole dataset,
 * and the lookups and the statuses its records were still to be given.
 * No report follows such a load: what it created per object was in its
 * English message alone, and the panel said its count. Nothing when it wrote
 * and was refused nothing.
 */
export function writtenPerObjectPart(
  written: LoadWritten,
): { writtenPerObject: FrozenWrittenBeforeStop[] } | Record<string, never> {
  const byObject = new Map<string, FrozenWrittenBeforeStop>();
  const of = (objectApiName: string): FrozenWrittenBeforeStop => {
    let counts = byObject.get(objectApiName);
    if (!counts) {
      counts = {
        objectApiName,
        inserted: 0,
        placeholders: 0,
        failed: 0,
        deleted: 0,
        deactivated: 0,
      };
      byObject.set(objectApiName, counts);
    }
    return counts;
  };
  for (const object of written.perObject) {
    const counts = of(object.objectApiName);
    counts.inserted += object.inserted;
    counts.failed += object.failed.length;
    if (object.notInserted) counts.notSent = (counts.notSent ?? 0) + object.notInserted;
  }
  for (const placeholder of written.placeholders)
    of(placeholder.placeholderObjectApiName).placeholders++;
  for (const [objectApiName, rows] of Object.entries(written.purge.deleted)) {
    of(objectApiName).deleted += rows;
  }
  for (const [objectApiName, rows] of Object.entries(written.purge.deactivated)) {
    of(objectApiName).deactivated += rows;
  }
  for (const { objectApiName, records } of written.left?.records ?? []) {
    of(objectApiName).notSent = records;
  }
  for (const { objectApiName, field, records } of written.left?.lookups ?? []) {
    const counts = of(objectApiName);
    counts.lookupsLeft = [...(counts.lookupsLeft ?? []), { field, records }];
  }
  for (const { objectApiName, records } of written.left?.statuses ?? []) {
    of(objectApiName).statusesLeft = records;
  }
  const writtenPerObject = [...byObject.values()].filter(
    (counts) =>
      counts.inserted +
        counts.placeholders +
        counts.failed +
        counts.deleted +
        counts.deactivated +
        (counts.notSent ?? 0) +
        (counts.lookupsLeft?.length ?? 0) +
        (counts.statusesLeft ?? 0) >
      0,
  );
  return writtenPerObject.length > 0 ? { writtenPerObject } : {};
}

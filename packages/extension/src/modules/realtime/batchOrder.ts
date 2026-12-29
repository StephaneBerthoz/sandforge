/**
 * The order the changes of a batch are written in: object by object, as their
 * changes came, but for three things.
 *
 * - **The accounts go before the contacts**: the platform writes the contact of
 *   a person account with its account, and a change of the contact goes to that
 *   one.
 * - **The deletions of an object go where they came**, not with the changes that
 *   came before them. Written with its accounts, before the contacts, the
 *   deletion of an account took along in the target the contacts the same batch
 *   had moved to another account first.
 * - **A record deleted goes with the one it hangs from.** Salesforce brings back
 *   from the recycle bin a record deleted with the one it hangs from as that one
 *   comes back. One deleted on its own first, then the record it hangs from,
 *   stays in the bin for good (`deletionsCarried.ts`, which orders a run's
 *   deletions so): written as their changes came, the two deletions left the
 *   detail out of what the session's removal brings back. Written after the
 *   parent's, the detail is gone with it already, and its deletion finds nothing
 *   left to do; under a parent the target keeps, it goes on its own, as it did.
 */

import { ACCOUNT, CONTACT } from '../../core/common/platformRecords.js';
import { isDeletion, isWholeRecord } from './RealtimeApplier.js';

/** Some changes of one object, written together: their places in the batch. */
export interface BatchPart {
  objectApiName: string;
  indexes: number[];
}

/** A change of a batch, as far as its order reads it. */
export interface BatchChange {
  objectApiName: string;
  changeType: string;
}

/**
 * The changes of an object, those from its first deletion on apart. Together
 * all the same when a record is created after it: what hangs from that one is
 * written after it, and one of the same key once the deleted one is gone.
 */
function partsOf(batch: readonly BatchChange[], indexes: readonly number[]): number[][] {
  const first = indexes.findIndex((index) => isDeletion(batch[index].changeType));
  const created = indexes
    .slice(Math.max(first, 0))
    .some((index) => isWholeRecord(batch[index].changeType));
  if (first <= 0 || created) return [[...indexes]];
  return [indexes.slice(0, first), indexes.slice(first)];
}

/**
 * The parts of a batch in the order they are written in: see the module's
 * comment. The describes of the target are asked only of an object whose
 * deletions may take along those of another.
 *
 * @param batch - The changes, oldest first.
 * @param toWrite - The places of those to write; the others are only shown.
 * @param takenAlong - The objects whose records the target deletes with a record of this one.
 */
export async function batchOrder(
  batch: readonly BatchChange[],
  toWrite: readonly number[],
  takenAlong: (objectApiName: string) => Promise<ReadonlySet<string>>,
): Promise<BatchPart[]> {
  const deletes = (index: number): boolean => isDeletion(batch[index].changeType);
  const byObject = new Map<string, number[]>();
  for (const index of toWrite) {
    const { objectApiName } = batch[index];
    const indexes = byObject.get(objectApiName);
    if (indexes) indexes.push(index);
    else byObject.set(objectApiName, [index]);
  }
  const order = [...byObject]
    .flatMap(([objectApiName, indexes]) =>
      partsOf(batch, indexes).map((part) => ({ objectApiName, indexes: part })),
    )
    .sort((a, b) => a.indexes[0] - b.indexes[0]);
  const account = order.findIndex(
    ({ objectApiName, indexes }) => objectApiName === ACCOUNT && !indexes.every(deletes),
  );
  const contact = order.findIndex(({ objectApiName }) => objectApiName === CONTACT);
  if (contact >= 0 && account > contact) order.splice(contact, 0, ...order.splice(account, 1));
  return afterTheirParents(order, deletes, takenAlong);
}

/**
 * The parts that hold deletions alone moved after those whose deletions take
 * their records along, every other part in its place: a record moved to another
 * parent moves before its old one goes. A contact's deletions wait for the
 * account's among other changes too: the contact of a person account is deleted
 * with its account only, and refused on its own.
 */
async function afterTheirParents(
  order: readonly BatchPart[],
  deletes: (index: number) => boolean,
  takenAlong: (objectApiName: string) => Promise<ReadonlySet<string>>,
): Promise<BatchPart[]> {
  const children = order.filter(({ objectApiName, indexes }) =>
    objectApiName === CONTACT ? indexes.some(deletes) : indexes.every(deletes),
  );
  /** Per part that may wait, those that take its records along. */
  const parents = new Map(children.map((part) => [part, new Set<BatchPart>()]));
  for (const parent of order) {
    const others = children.filter((part) => part.objectApiName !== parent.objectApiName);
    if (others.length === 0 || !parent.indexes.some(deletes)) continue;
    const taken = await takenAlong(parent.objectApiName);
    for (const part of others) if (taken.has(part.objectApiName)) parents.get(part)?.add(parent);
  }

  const placed: BatchPart[] = [];
  const waiting = new Set<BatchPart>();
  const free = (part: BatchPart): boolean =>
    [...(parents.get(part) ?? [])].every((parent) => placed.includes(parent));
  const place = (part: BatchPart): void => {
    placed.push(part);
    waiting.delete(part);
    // Those that waited for this one alone, in the order their changes came.
    for (const next of [...waiting]) if (waiting.has(next) && free(next)) place(next);
  };
  for (const part of order) {
    if (free(part)) place(part);
    else waiting.add(part);
  }
  // Objects that take each other's records along keep the order they came in.
  return [...placed, ...waiting];
}

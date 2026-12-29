/**
 * The records outside the checkpoint that went to the recycle bin with a
 * record a rewind deleted, counted once they went.
 *
 * The preview counts them before (`outsideOf` of `rewindDiff.ts`), and the
 * rewind deletes them with what they hang from, never sent, never read again:
 * a rewind of a checkpoint of accounts said two records deleted, an account
 * and a relation, where the contact its preview had announced had gone with
 * the account, live.
 */

import type { OrgRow } from './compositeQueries.js';

/**
 * A record to delete that records outside the checkpoint hang from, as the
 * diff spools it (`outsideParents`): how many, per object. Each is counted
 * under one record, so that one hanging from two is counted once. Absent of
 * the files, whose links are counted apart.
 */
export interface OutsideParent {
  Id: string;
  held?: Record<string, number>;
}

/** What {@link outsideGoing} names of one record a rewind deletes. */
export interface OutsideGoing {
  /** The record the rewind sends to the bin that takes them along, by key. */
  parent: string;
  held: Record<string, number>;
}

/**
 * Of the records to delete that something outside the checkpoint hangs from,
 * what goes with each that a pass deletes or takes along.
 *
 * @param goes - Whether the pass deletes a record, or takes it along.
 * @param root - By a record's id, the record the pass sends that takes it
 *   along: itself, when it is sent.
 */
export async function* outsideGoing(
  parents: AsyncIterable<OrgRow>,
  goes: (id: string) => boolean,
  root: (id: string) => string,
): AsyncGenerator<OutsideGoing> {
  for await (const row of parents) {
    const { Id, held } = row as unknown as OutsideParent;
    if (held === undefined || !goes(Id)) continue;
    yield { parent: root(Id), held };
  }
}

/** Add to `into`, per object, what went with the records `left` does not name. */
export async function addOutsideWent(
  into: Map<string, number>,
  going: AsyncIterable<OrgRow>,
  left: (id: string) => boolean,
): Promise<void> {
  for await (const row of going) {
    const { parent, held } = row as unknown as OutsideGoing;
    if (left(parent)) continue;
    for (const [objectApiName, count] of Object.entries(held)) {
      into.set(objectApiName, (into.get(objectApiName) ?? 0) + count);
    }
  }
}

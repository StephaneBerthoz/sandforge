/**
 * The records of a load the target refused because it holds them already,
 * naming none, linked to the ones it holds: a price is one per product, price
 * book, selling model and currency, and a load that reuses a product meets
 * the prices it is sold at there. Skipped as duplicates, they left each line
 * sold at them without its price.
 *
 * Looked up once refused, not before the write as the selling models are: a
 * reload writes again the prices an earlier load made, at the dataset's
 * amounts, once it purged them. A selling model is not looked up again here:
 * one still refused had no match, or a key the rules had cleared.
 */

import { isPricebookEntry } from '@sandforge/shared';
import { recordsBehindRefusals } from '../../core/common/recordsBehindRefusals.js';
import type { PerObjectLoadResult } from './loadTypes.js';

/** What {@link linkDuplicatesHeld} reads, and what it is told to keep. */
export interface DuplicatesHeld {
  /** The object as counted so far: each duplicate linked is counted reused, and skipped no more. */
  result: PerObjectLoadResult;
  /** A record as the target was sent it. */
  sent: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
  query: (soql: string) => Promise<ReadonlyArray<Record<string, unknown>>>;
  mapping: Map<string, string>;
  reused: Set<string>;
  /**
   * The keys of the object's records this load created. A record one of them
   * names is not linked to another key: read as linked, its removal would
   * leave it.
   */
  created: readonly string[];
}

/** Link the object's duplicates to the records of the target that have their keys. Never throws. */
export async function linkDuplicatesHeld({
  result,
  sent,
  query,
  mapping,
  reused,
  created,
}: DuplicatesHeld): Promise<void> {
  const skipped = result.skippedDuplicates;
  if (skipped.length === 0 || !isPricebookEntry(result.objectApiName)) return;
  const held = await recordsBehindRefusals(
    skipped.map(({ errors }) => ({ success: false, errors: [...errors.slice(0, 1)] })),
    {
      objectApiName: result.objectApiName,
      rowOf: (index) => sent.get(skipped[index].referenceId) ?? {},
      query,
    },
  );
  if (held.size === 0) return;
  const own = new Set(created.flatMap((key) => mapping.get(key)?.slice(0, 15) ?? []));
  result.skippedDuplicates = skipped.filter(({ referenceId }, index) => {
    const id = held.get(index);
    if (id === undefined || own.has(id.slice(0, 15))) return true;
    mapping.set(referenceId, id);
    reused.add(referenceId);
    result.reused++;
    return false;
  });
}

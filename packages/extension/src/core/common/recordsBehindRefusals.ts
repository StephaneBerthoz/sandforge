/**
 * The rows the target refused because it holds the record already, naming
 * none: a price, which it keeps one of per product, price book, selling model
 * and currency — "This price definition already exists in this price book" —,
 * or a selling model. Each is found by its key, for the caller to link its row
 * to, as it links one the refusal names.
 *
 * Left refused, a price another run or a colleague had made kept every line
 * sold at it, and every record under them, out of the target.
 */

import { existingRecordOf, type SaveOutcome } from './existingRecordMatch.js';
import { extractErrorMessage } from './extractErrorMessage.js';
import type { SoqlQuery } from './platformRecords.js';
import { isHeldByAKey, recordsHeldByKey } from './recordsHeldByKey.js';

/** What a refused row is told by. */
type Refused = Pick<SaveOutcome, 'success' | 'errors' | 'errorDetails'> & { existingId?: string };

/** What {@link recordsBehindRefusals} reads beside the outcomes. */
export interface RefusedByKey {
  objectApiName: string;
  /** The row of an outcome, as the target was sent it, by its place among them. */
  rowOf: (index: number) => Readonly<Record<string, unknown>>;
  /** Asks the target. */
  query: SoqlQuery;
  /** The names of the fields the target's object has, when its describe says. */
  targetFields?: ReadonlySet<string>;
  /** Told why the target could not be asked: the rows stay refused. */
  notAsked?: (why: string) => void;
}

/**
 * The record of the target behind each refusal of `outcomes` that names none,
 * by the row's place: a request per 200 products of a price book, none when no
 * row of an object held by a key is refused so. Never throws: a read the
 * target refuses finds none.
 */
export async function recordsBehindRefusals(
  outcomes: readonly Refused[],
  { objectApiName, rowOf, query, targetFields, notAsked }: RefusedByKey,
): Promise<ReadonlyMap<number, string>> {
  const found = new Map<number, string>();
  if (!isHeldByAKey(objectApiName)) return found;
  const places = outcomes.flatMap((outcome, index) =>
    outcome.existingId === undefined && existingRecordOf(outcome).kind === 'unidentified'
      ? [index]
      : [],
  );
  if (places.length === 0) return found;
  try {
    const held = await recordsHeldByKey(query, objectApiName, places.map(rowOf), targetFields);
    places.forEach((place, k) => {
      const id = held[k];
      if (id !== undefined) found.set(place, id);
    });
  } catch (err: unknown) {
    notAsked?.(extractErrorMessage(err));
  }
  return found;
}

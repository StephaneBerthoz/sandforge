/**
 * The prices of a session written in the order their amounts follow each other.
 *
 * A price that uses the standard one (`UseStandardPrice`) goes in at the
 * amount the target holds that one at, asked right before the call
 * (`standardPriceAmounts.ts`). A change of the standard price and one of a
 * price that follows it often come in one batch: sent in one call, the second
 * would go at the amount the first is about to replace, and be refused. So the
 * prices that follow none go in a call of their own, before.
 */

import { isPricebookEntry } from '@sandforge/shared';
import {
  AT_THE_STANDARD_PRICE,
  usesTheStandardPrice,
} from '../../core/common/standardPriceAmounts.js';

type Row = Readonly<Record<string, unknown>>;

/**
 * `writes` in the turns they go in: the prices that use the standard one after
 * the others, and the writes of any other object at once. An update event
 * names the fields that changed alone, the new amount without a word of the
 * standard price: the target's record, as the write found it, says then.
 */
export function priceTurns<T extends { readonly record: Row; readonly before?: Row }>(
  objectApiName: string,
  writes: readonly T[],
): T[][] {
  const follows = ({ record, before = {} }: T): boolean =>
    usesTheStandardPrice(record[AT_THE_STANDARD_PRICE] === undefined ? before : record);
  const followers = isPricebookEntry(objectApiName) ? writes.filter(follows) : [];
  const last = new Set(followers);
  return [writes.filter((write) => !last.has(write)), followers].filter(({ length }) => length > 0);
}

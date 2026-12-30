/**
 * What a rehearsal makes of a price the target holds, as the run does.
 *
 * The target refuses a second price of a product in a price book, and a second
 * selling model of the same terms, without naming the one it holds. The run
 * finds it by its key, links the row to it, and sends the order products under
 * a price it linked without the list price read, which Salesforce holds at
 * that of the price (`recordsHeldByKey`, `orderLineListPrices`). Left out of
 * the rehearsal, every clone of an order whose products the target holds
 * announced its prices refused, and judged none of their lines.
 */

import {
  PRICEBOOK_ENTRY_BOOK_FIELD,
  PRICEBOOK_ENTRY_CURRENCY_FIELD,
  PRICEBOOK_ENTRY_PRODUCT_FIELD,
  PRICEBOOK_ENTRY_SELLING_MODEL_FIELD,
} from '@sandforge/shared';

import { ORDER_LINE_OBJECT, keepsItsListPrice } from '../../../core/common/orderLineListPrices.js';
import { NATURAL_KEYS, type SoqlQuery } from '../../../core/common/platformRecords.js';
import { isHeldByAKey, recordsHeldByKey } from '../../../core/common/recordsHeldByKey.js';
import type { RowVerdict } from './compositeCalls.js';
import type { RehearsedRow } from './RehearsalWriter.js';
import type { LinkedTo } from './rehearsalSample.js';

/** What the platform keeps one price of. */
const PRICE_KEY: readonly string[] = [
  PRICEBOOK_ENTRY_PRODUCT_FIELD,
  PRICEBOOK_ENTRY_BOOK_FIELD,
  PRICEBOOK_ENTRY_SELLING_MODEL_FIELD,
  PRICEBOOK_ENTRY_CURRENCY_FIELD,
];

/** What {@link foundByTheirKey} reads beside the verdicts. */
export interface HeldByAKeyAsk {
  /** A row of the run by its `seq`. */
  rowOfSeq: (seq: number) => RehearsedRow | undefined;
  /** The row a value names by its placeholder; undefined for any other value. */
  rowNamed: (value: unknown) => RehearsedRow | undefined;
  /** What the rows known to be linked stand for, by `seq`. */
  linked: ReadonlyMap<number, LinkedTo>;
  /** Asks the target. */
  query: SoqlQuery;
  /** The fields the target's object has, when its describe says. */
  targetFields?: (objectApiName: string) => Promise<ReadonlyArray<{ name: string }>>;
}

/**
 * The verdicts of a call, each row refused for a record that its refusal does
 * not name linked to the one its key finds: a record of the target, or a row
 * of the run the same call created first — two price books of one name, both
 * matched to the target's, hold two prices of a product, of which the run
 * writes one and links the other to it. A row found so is named by its
 * placeholder. None found, or a target that does not say, leaves the row
 * refused, as a run does.
 */
export async function foundByTheirKey(
  verdicts: ReadonlyMap<number, RowVerdict>,
  { rowOfSeq, rowNamed, linked, query, targetFields }: HeldByAKeyAsk,
): Promise<Map<number, RowVerdict>> {
  const settled = new Map(verdicts);
  const refused = new Map<string, RehearsedRow[]>();
  const created: RehearsedRow[] = [];
  for (const [seq, verdict] of verdicts) {
    const row = rowOfSeq(seq);
    if (!row || !isHeldByAKey(row.objectApiName)) continue;
    if (verdict.passed) created.push(row);
    else if (verdict.heldUnnamed) {
      refused.set(row.objectApiName, [...(refused.get(row.objectApiName) ?? []), row]);
    }
  }
  /** A value as the run sends it: that of the record a linked row stands for, its own otherwise. */
  const sent = (value: unknown): unknown => {
    const row = rowNamed(value);
    const to = row && linked.get(row.seq);
    if (to === undefined) return value;
    return 'id' in to ? to.id : rowOfSeq(to.seq)?.placeholderId;
  };
  const valuesOf = ({ fields }: RehearsedRow): Record<string, unknown> =>
    Object.fromEntries(Object.entries(fields).map(([field, value]) => [field, sent(value)]));

  for (const [objectApiName, rows] of refused) {
    const payloads = rows.map(valuesOf);
    const described = await targetFields?.(objectApiName).catch(() => undefined);
    const held = await recordsHeldByKey(
      query,
      objectApiName,
      // A record the run creates is none the target can be asked of.
      payloads.map((payload) =>
        Object.fromEntries(
          Object.entries(payload).map(([field, value]) => [
            field,
            rowNamed(value) === undefined ? value : undefined,
          ]),
        ),
      ),
      described?.length ? new Set(described.map(({ name }) => name)) : undefined,
    ).catch((): undefined[] => []);
    const key = NATURAL_KEYS[objectApiName] ?? PRICE_KEY;
    const same = created
      .filter((row) => row.objectApiName === objectApiName)
      .map((row) => ({ id: row.placeholderId, values: valuesOf(row) }));
    rows.forEach(({ seq }, at) => {
      const verdict = settled.get(seq);
      const doubles = same.filter(({ values }) =>
        key.every((field) => (values[field] ?? null) === (payloads[at]?.[field] ?? null)),
      );
      const linkedTo = held[at] ?? (doubles.length === 1 ? doubles[0]?.id : undefined);
      if (verdict?.passed === false && linkedTo !== undefined) {
        settled.set(seq, { ...verdict, linkedTo });
      }
    });
  }
  return settled;
}

/**
 * Take out of the order products of `rows` the list price read where the price
 * they name is linked to one the run does not write at that amount.
 *
 * @param linkOf - What a linked price stands for; undefined for one the run writes itself.
 */
export function leaveTheListPriceOfLinkedPrices(
  rows: readonly RehearsedRow[],
  linkOf: (price: unknown) => LinkedTo | undefined,
  rowOfSeq: (seq: number) => RehearsedRow | undefined,
): void {
  for (const { objectApiName, fields } of rows) {
    if (objectApiName !== ORDER_LINE_OBJECT) continue;
    const to = linkOf(fields['PricebookEntryId']);
    if (to === undefined) continue;
    if (!keepsItsListPrice(fields, 'seq' in to ? rowOfSeq(to.seq)?.fields : undefined)) {
      delete fields['ListPrice'];
    }
  }
}

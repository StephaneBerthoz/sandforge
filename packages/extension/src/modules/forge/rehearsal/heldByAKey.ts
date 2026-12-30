/**
 * What a rehearsal makes of a price the target holds, as the run does.
 *
 * The target refuses a second price of a product in a price book, and a second
 * selling model of the same terms, without naming the one it holds. The run
 * finds it by its key, links the row to it, and sends the order products under
 * a price it linked without the list price read, which Salesforce holds at
 * that of the price (`recordsHeldByKey`, `orderLineListPrices`), and a price
 * that uses the standard one it linked at the amount of that one
 * (`standardPriceAmounts`). Left out of the rehearsal, every clone of an order
 * whose products the target holds announced its prices refused, and judged none
 * of their lines.
 */

import {
  PRICEBOOK_ENTRY_BOOK_FIELD,
  PRICEBOOK_ENTRY_CURRENCY_FIELD,
  PRICEBOOK_ENTRY_OBJECT,
  PRICEBOOK_ENTRY_PRODUCT_FIELD,
  PRICEBOOK_ENTRY_SELLING_MODEL_FIELD,
  isPricebookEntry,
} from '@sandforge/shared';

import { ORDER_LINE_OBJECT, keepsItsListPrice } from '../../../core/common/orderLineListPrices.js';
import { NATURAL_KEYS, type SoqlQuery } from '../../../core/common/platformRecords.js';
import { isHeldByAKey, recordsHeldByKey } from '../../../core/common/recordsHeldByKey.js';
import {
  usesTheStandardPrice,
  type StandardAmounts,
} from '../../../core/common/standardPriceAmounts.js';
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

/** What the lookups of a rehearsed row stand for, and what the target's object has. */
interface RowsNamed {
  /** A row of the run by its `seq`. */
  rowOfSeq: (seq: number) => RehearsedRow | undefined;
  /** The row a value names by its placeholder; undefined for any other value. */
  rowNamed: (value: unknown) => RehearsedRow | undefined;
  /** What the rows known to be linked stand for, by `seq`. */
  linked: ReadonlyMap<number, LinkedTo>;
  /** The fields the target's object has, when its describe says. */
  targetFields?: (objectApiName: string) => Promise<ReadonlyArray<{ name: string }>>;
}

/** What {@link foundByTheirKey} reads beside the verdicts. */
export interface HeldByAKeyAsk extends RowsNamed {
  /** Asks the target. */
  query: SoqlQuery;
}

type Values = Record<string, unknown>;

/** The values of a row as the run sends them: a lookup at a linked row names what that one stands for. */
function valuesSent(
  fields: Readonly<Values>,
  { rowOfSeq, rowNamed, linked }: Omit<RowsNamed, 'targetFields'>,
): Values {
  const sent = (value: unknown): unknown => {
    const row = rowNamed(value);
    const to = row && linked.get(row.seq);
    if (to === undefined) return value;
    return 'id' in to ? to.id : rowOfSeq(to.seq)?.placeholderId;
  };
  return Object.fromEntries(Object.entries(fields).map(([field, value]) => [field, sent(value)]));
}

/** The same, without what names a record the run creates, which the target cannot be asked of. */
const valuesThere = (values: Values, rowNamed: RowsNamed['rowNamed']): Values =>
  Object.fromEntries(
    Object.entries(values).map(([field, value]) => [
      field,
      rowNamed(value) === undefined ? value : undefined,
    ]),
  );

/** The names of the fields the target's object has; undefined where its describe does not say. */
async function fieldNamesOf(
  objectApiName: string,
  targetFields: RowsNamed['targetFields'],
): Promise<ReadonlySet<string> | undefined> {
  const described = await targetFields?.(objectApiName).catch(() => undefined);
  return described?.length ? new Set(described.map(({ name }) => name)) : undefined;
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
  { query, ...named }: HeldByAKeyAsk,
): Promise<Map<number, RowVerdict>> {
  const { rowOfSeq, rowNamed } = named;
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
  const valuesOf = ({ fields }: RehearsedRow): Values => valuesSent(fields, named);

  for (const [objectApiName, rows] of refused) {
    const payloads = rows.map(valuesOf);
    const held = await recordsHeldByKey(
      query,
      objectApiName,
      payloads.map((payload) => valuesThere(payload, rowNamed)),
      await fieldNamesOf(objectApiName, named.targetFields),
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

/**
 * Give the prices of `rows` that use the standard one the amount the target
 * holds that one at, for those of a product the rehearsal linked to the
 * target's: prepared under the product of the run, they went at the amount
 * read, which the target refuses and the run does not send. A target that
 * would not say leaves them so, as it does in the run.
 */
export async function takeTheStandardPrices(
  rows: readonly RehearsedRow[],
  amounts: StandardAmounts,
  named: RowsNamed,
): Promise<void> {
  const following = rows.filter(
    ({ objectApiName, fields }) => isPricebookEntry(objectApiName) && usesTheStandardPrice(fields),
  );
  if (following.length === 0) return;
  const fields = await fieldNamesOf(PRICEBOOK_ENTRY_OBJECT, named.targetFields);
  await amounts.take(
    PRICEBOOK_ENTRY_OBJECT,
    following.map((row) => row.fields),
    {
      ...(fields ? { fields } : {}),
      named: async (prices) =>
        prices.map((price) => valuesThere(valuesSent(price, named), named.rowNamed)),
    },
  );
}

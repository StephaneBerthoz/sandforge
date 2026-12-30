/**
 * The prices of a backup put back at the amounts the org takes.
 *
 * Salesforce holds a price that uses the standard one (`UseStandardPrice`) to
 * the amount of its product's standard price, and refuses it whole at any
 * other, "field integrity exception", naming no field. Put back as the backup
 * holds it once that standard price had changed, it was refused with all its
 * other values, though the standard price went back in the same call.
 *
 * So the prices that use none go back first, the standard ones among them,
 * and each of the others at the amount the org holds the standard one at by
 * then: the backup's where that one went back too. Where it did not, the
 * price keeps the org's amount, and the result says so.
 */

import { PRICEBOOK_ENTRY_OBJECT, isPricebookEntry } from '@sandforge/shared';

import type { SoqlQuery } from '../../core/common/platformRecords.js';
import { PRICE_AMOUNT, StandardAmounts } from '../../core/common/standardPriceAmounts.js';
import type { ValuesNotPutBack } from './putBackWithout.js';

type Row = Record<string, unknown>;

/** Why such a price keeps the amount of the org, in the command line's words. */
const AT_THE_ORGS =
  'it uses the standard price (UseStandardPrice), which the org holds at another amount, and ' +
  'Salesforce takes no other';

/** A record by its first fifteen characters, as `restoreDiff` keys it. */
const keyOf = (row: Row): string => String(row.Id).slice(0, 15);

/** What the prices of a restore are given. */
export interface RestorePricesInput {
  /** Asks the org, every page of it. */
  query: SoqlQuery;
  describe(objectApiName: string): Promise<{ fields: ReadonlyArray<{ name: string }> }>;
  /** Told of the prices that keep the amount of the org. */
  values: Pick<ValuesNotPutBack, 'leave'>;
  log: (line: string) => void;
}

/** See the head of the file. */
export class RestorePrices {
  private readonly amounts: StandardAmounts;

  constructor(private readonly input: RestorePricesInput) {
    this.amounts = new StandardAmounts({
      query: input.query,
      fields: async () => {
        const { fields } = await input.describe(PRICEBOOK_ENTRY_OBJECT);
        return new Set(fields.map(({ name }) => name));
      },
    });
  }

  /** The rows of an object in the order they go back; those of any other object as they came. */
  inTurn(objectApiName: string, batches: AsyncIterable<Row[]>): AsyncIterable<Row[]> {
    return isPricebookEntry(objectApiName) ? this.followersLast(batches) : batches;
  }

  private async *followersLast(batches: AsyncIterable<Row[]>): AsyncGenerator<Row[]> {
    const last = new Set<string>();
    for await (const batch of batches) {
      for (const row of await this.amounts.followers(batch)) last.add(keyOf(row));
      const first = batch.filter((row) => !last.has(keyOf(row)));
      if (first.length > 0) yield first;
    }
    if (last.size === 0) return;
    for await (const batch of batches) {
      const then = batch.filter((row) => last.has(keyOf(row)));
      if (then.length > 0) yield then;
    }
  }

  /**
   * Give `rows`, about to be compared and written, the amounts the org takes,
   * changed in place; how many keep another than the backup's.
   */
  async settle(objectApiName: string, rows: readonly Row[]): Promise<number> {
    const { values, log } = this.input;
    const { taken, unread } = await this.amounts.take(objectApiName, rows);
    if (unread !== undefined) {
      log(
        `[WARN] Rollback on ${objectApiName}: the standard prices of the org could not be read, ` +
          'so a price that uses one (UseStandardPrice) goes back at the amount of the backup, ' +
          `which the org refuses where its standard price has another — ${unread}`,
      );
    }
    const kept = rows.filter((row) => taken.has(row));
    for (const row of kept) {
      values.leave(objectApiName, row, [PRICE_AMOUNT], 'standardPrice', AT_THE_ORGS);
    }
    return kept.length;
  }
}

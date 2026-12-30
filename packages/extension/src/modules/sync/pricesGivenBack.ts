/**
 * The prices a run wrote over, given their values from before back at the
 * amounts the org takes.
 *
 * Salesforce holds a price that uses the standard one (`UseStandardPrice`) to
 * the amount of its product's standard price, and refuses it whole at any
 * other, "field integrity exception", naming no field. A run that wrote both
 * over had them given back in one call, where the amount from before was not
 * yet that of the standard one. So the prices that use none go first, and the
 * others in calls of their own.
 *
 * Where the standard price keeps another amount, changed since by someone or
 * never written over, each keeps its own, named as a value the org no longer
 * takes, and its other values are given back.
 */

import { isPricebookEntry, PRICEBOOK_ENTRY_OBJECT } from '@sandforge/shared';

import type { SoqlQuery } from '../../core/common/platformRecords.js';
import {
  AT_THE_STANDARD_PRICE,
  HELD_TO_THE_STANDARD_PRICE,
  PRICE_AMOUNT,
  StandardAmounts,
  amountOf,
} from '../../core/common/standardPriceAmounts.js';
import { describedObjectSchema } from '../dataops/DataQualityScanner.js';
import type { RemovalOrg } from '../forge/ForgeRunRemoval.js';
import type { FieldsLeft } from './SyncRunRestore.js';

type Update = Record<string, unknown> & { Id: string };

/**
 * Prices asked of the org together: a page of its answer holds 2,000 rows,
 * and the standard price of a product is one in each currency.
 */
const ASKED_TOGETHER = 50;

const inGroups = <T>(items: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, at) =>
    items.slice(at * size, (at + 1) * size),
  );

/** What a removal's prices are asked of the org. */
export type PricesOrg = Pick<RemovalOrg, 'query'> & Partial<Pick<RemovalOrg, 'describe'>>;

/** What an update is sent as, and the fields it goes without. */
export interface PriceGivenBack {
  record: Update;
  leftOut: FieldsLeft[];
}

/** See the head of the file. */
export class PricesGivenBack {
  private readonly amounts: StandardAmounts;

  /**
   * @param whole - Whether every record to give back is in the updates told:
   *   where they come a part at a time, the standard price of one may be in a
   *   later part, and the org is left to say what it takes.
   */
  constructor(
    org: PricesOrg,
    private readonly whole: boolean,
  ) {
    const query: SoqlQuery = async (soql) =>
      (await org.query(soql)).records as Array<Record<string, unknown>>;
    this.amounts = new StandardAmounts({
      query,
      ...(org.describe
        ? {
            fields: async () => {
              const { fields } = describedObjectSchema.parse(
                await org.describe?.(PRICEBOOK_ENTRY_OBJECT),
              );
              return new Set(fields.map(({ name }) => name));
            },
          }
        : {}),
    });
  }

  /**
   * The updates of an object by call, `size` at most in each: those held to a
   * standard price in calls of their own, after the others.
   */
  async calls(
    objectApiName: string,
    updates: readonly Update[],
    size: number,
  ): Promise<Update[][]> {
    if (!isPricebookEntry(objectApiName)) return inGroups(updates, size);
    const last = await this.amounts.followers(updates);
    return [
      ...inGroups(
        updates.filter((update) => !last.has(update)),
        size,
      ),
      ...inGroups(
        updates.filter((update) => last.has(update)),
        size,
      ),
    ];
  }

  /** The updates of a call about to go, each without the amount the org would refuse it for. */
  async settled(objectApiName: string, updates: readonly Update[]): Promise<PriceGivenBack[]> {
    if (!this.whole || !isPricebookEntry(objectApiName)) {
      return updates.map((record) => ({ record, leftOut: [] }));
    }
    const priced = updates.filter((update) => amountOf(update[PRICE_AMOUNT]) !== undefined);
    const refused = new Set<Update>();
    for (const group of inGroups(priced, ASKED_TOGETHER)) {
      const rows = group.map((update) => ({ ...update }));
      const { taken } = await this.amounts.take(objectApiName, rows);
      group.forEach((update, at) => {
        if (taken.has(rows[at])) refused.add(update);
      });
    }
    return updates.map((update) => {
      if (!refused.has(update)) return { record: update, leftOut: [] };
      const fields = [PRICE_AMOUNT, AT_THE_STANDARD_PRICE].filter((field) => field in update);
      const record: Update = { Id: update.Id };
      for (const [field, value] of Object.entries(update)) {
        if (!fields.includes(field)) record[field] = value;
      }
      return { record, leftOut: [{ fields, why: HELD_TO_THE_STANDARD_PRICE }] };
    });
  }
}

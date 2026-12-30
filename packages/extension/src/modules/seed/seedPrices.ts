/**
 * The prices of a template that use the standard price (`UseStandardPrice`),
 * each written at the amount the target holds that one at
 * (`core/common/standardPriceAmounts.ts`), and what the seed says of them.
 *
 * A template gives a price an amount of its own, drawn or fixed, and points it
 * at a product of the org or of the run: Salesforce refused every one whose
 * standard price had another.
 */

import type { Connection } from 'jsforce';
import {
  PRICEBOOK_ENTRY_OBJECT,
  PRICEBOOK_ENTRY_PRODUCT_FIELD,
  isPricebookEntry,
} from '@sandforge/shared';
import {
  StandardAmounts,
  pricesAtStandardLines,
  standardAmountsUnreadNotes,
  type StandardAmountsTaken,
} from '../../core/common/standardPriceAmounts.js';
import { queryAll } from '../../core/common/soqlQueryHelper.js';

type Row = Record<string, unknown>;

/** What a seed has written of an object's prices, slice after slice. */
export interface SeedPricesWritten {
  /** Those that went in at the amount of the target's standard price, not the one generated. */
  atStandard: number;
  /** Why the target would not say its standard prices. */
  unread?: string;
}

/** Whether a value may be the id of a record: a dry run gives what it plans none. */
const isAnId = (value: unknown): boolean =>
  typeof value === 'string' && /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/.test(value);

/** The amounts a seed's prices take of the target. */
export class SeedPrices {
  private readonly amounts: StandardAmounts;

  /**
   * @param target - What the target is asked: see {@link StandardAmounts}.
   * @param simulated - Whether nothing is written: the standard prices of the
   *   run are then those it would write.
   */
  constructor(
    target: ConstructorParameters<typeof StandardAmounts>[0],
    private readonly simulated = false,
  ) {
    this.amounts = new StandardAmounts(target);
  }

  /** Give the rows about to go the amounts they take of the target, changed in place. */
  async take(objectApiName: string, rows: readonly Row[]): Promise<StandardAmountsTaken> {
    if (!this.simulated || !isPricebookEntry(objectApiName)) {
      return this.amounts.take(objectApiName, rows);
    }
    this.amounts.plan(rows);
    return this.amounts.take(objectApiName, rows, {
      named: async (prices) =>
        prices.map((price) => (isAnId(price[PRICEBOOK_ENTRY_PRODUCT_FIELD]) ? price : {})),
    });
  }
}

/** The prices of a seed of the org behind `conn`. */
export function seedPricesOf(conn: Connection, simulated = false): SeedPrices {
  return new SeedPrices(
    {
      query: (soql) => queryAll(conn, soql),
      fields: async () => {
        const { fields } = await conn.sobject(PRICEBOOK_ENTRY_OBJECT).describe();
        return new Set(fields.map(({ name }) => name));
      },
      runningUser: async () => (await conn.identity()).user_id,
    },
    simulated,
  );
}

/**
 * `before` with what the write of one more slice did of the prices given an
 * amount of the target's: those it took, one by one where the write answers
 * for each row; where it does not, no more than it created.
 */
export function pricesWritten(
  before: SeedPricesWritten | undefined,
  { taken, unread }: StandardAmountsTaken,
  rows: readonly Row[],
  answer: {
    readonly successIds: readonly string[];
    readonly rows?: ReadonlyArray<{ readonly id?: string; readonly unmatched?: true }>;
  },
): SeedPricesWritten | undefined {
  if (taken.size === 0 && unread === undefined) return before;
  const answers = answer.rows;
  const each = answers !== undefined && !answers.some(({ unmatched }) => unmatched);
  const atStandard = each
    ? rows.filter((row, at) => taken.has(row) && answers[at]?.id !== undefined).length
    : Math.min(taken.size, answer.successIds.length);
  const why = before?.unread ?? unread;
  return {
    atStandard: (before?.atStandard ?? 0) + atStandard,
    ...(why !== undefined ? { unread: why } : {}),
  };
}

/** What the result of an object says of its prices. */
export function seedPricesNotes(written: SeedPricesWritten | undefined): string[] {
  return [
    ...pricesAtStandardLines(written?.atStandard),
    ...standardAmountsUnreadNotes(written?.unread),
  ];
}

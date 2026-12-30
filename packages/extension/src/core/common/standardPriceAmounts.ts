/**
 * The amount of a price that uses the standard one (`UseStandardPrice`),
 * which Salesforce holds equal to that of the product's standard price.
 *
 * Between two orgs that standard price is often not the source's: one the
 * target already held, at its own amount, and that the run linked. Sent with
 * the amount read, the price was refused, "field integrity exception", words
 * that name no field and no way out; the order product sold at it was refused
 * with it, and the dry run had counted both. Sent with no amount it is refused
 * too, `REQUIRED_FIELD_MISSING`. Sent with the amount of the target's standard
 * price it goes in.
 *
 * So the target is asked for that amount as the prices are about to go, once
 * the standard ones of the run are in: those the run created are read with
 * those it linked, whatever an automation made of them. A simulation writes
 * none, and keeps the amounts it would send them at.
 *
 * A price follows the standard price of its product, its currency and its
 * selling model, active or not. Where none is found, or more than one that
 * differ, the price goes at the amount read, and the target answers.
 *
 * An update may set an amount and not say whether its price uses the standard
 * one: a change event carries the fields that changed alone, a configuration
 * may leave that one out. The record it updates says so in the target.
 */

import {
  PRICEBOOK_ENTRY_BOOK_FIELD as BOOK,
  PRICEBOOK_ENTRY_CURRENCY_FIELD as CURRENCY,
  PRICEBOOK_ENTRY_OBJECT,
  PRICEBOOK_ENTRY_PRODUCT_FIELD as PRODUCT,
  PRICEBOOK_ENTRY_SELLING_MODEL_FIELD as SELLING_MODEL,
  STANDARD_PRICEBOOK_SOQL,
  isPricebookEntry,
} from '@sandforge/shared';
import { extractErrorMessage } from './extractErrorMessage.js';
import type { SoqlQuery } from './platformRecords.js';
import { pricesOfTheirKey, tellsItsCurrency } from './recordsHeldByKey.js';
import { currencyOfNewRelations } from './relationCurrency.js';
import { sanitizeSoqlValue } from './soqlValidator.js';

type Row = Record<string, unknown>;

/** The amount of a price. */
export const PRICE_AMOUNT = 'UnitPrice';
/** Whether a price takes the amount of its product's standard one. */
export const AT_THE_STANDARD_PRICE = 'UseStandardPrice';

/** Why such a price keeps the amount the org holds it at, in the command line's words. */
export const HELD_TO_THE_STANDARD_PRICE =
  'it uses the standard price (UseStandardPrice), which the org holds at another amount, and ' +
  'Salesforce takes no other';

/** Prices named in one query by their id. */
const PRICES_PER_QUERY = 200;

/** An amount as a number: a query answers one, a bulk read or a mapping may hold its text. */
export function amountOf(value: unknown): number | undefined {
  if (typeof value !== 'number' && (typeof value !== 'string' || value.trim() === '')) {
    return undefined;
  }
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : undefined;
}

/** Whether a price takes the amount of its product's standard one. */
export function usesTheStandardPrice(price: Readonly<Row>): boolean {
  const uses = price[AT_THE_STANDARD_PRICE];
  return uses === true || uses === 'true';
}

/** Whether a price sets an amount and does not say if it uses the standard one. */
const leavesItUnsaid = (price: Readonly<Row>): boolean =>
  price[AT_THE_STANDARD_PRICE] === undefined && amountOf(price[PRICE_AMOUNT]) !== undefined;

/** An id by the characters both its forms share; a name of another kind, as a dataset's, whole. */
const idKey = (value: unknown): string => {
  if (typeof value !== 'string') return '';
  return /^[A-Za-z0-9]{18}$/.test(value) ? value.slice(0, 15) : value;
};

/** What a price follows a standard one by. */
const followedBy = (price: Readonly<Row>): string =>
  [
    idKey(price[PRODUCT]),
    idKey(price[SELLING_MODEL]),
    typeof price[CURRENCY] === 'string' ? price[CURRENCY] : '',
  ].join('|');

/** A price by its book and what it follows a standard one by. */
const placeOf = (price: Readonly<Row>): string => `${idKey(price[BOOK])}|${followedBy(price)}`;

/** The id each price that names one updates. */
const byTheirId = async (prices: readonly Readonly<Row>[]): Promise<ReadonlyMap<object, string>> =>
  new Map(
    prices.flatMap((price): Array<[object, string]> =>
      typeof price['Id'] === 'string' ? [[price, price['Id']]] : [],
    ),
  );

/** What {@link StandardAmounts} is told with the prices it is given. */
export interface PricesAsked {
  /** The names of the fields the target's prices have. */
  fields?: ReadonlySet<string>;
  /**
   * Of a simulation, prices side by side under the ids the target knows their
   * product, book and selling model by.
   */
  named?: (prices: readonly Row[]) => Promise<readonly Readonly<Row>[]>;
  /** The target's record each price updates, by its `Id` when absent: a key may find it. */
  idsOf?: (prices: readonly Readonly<Row>[]) => Promise<ReadonlyMap<object, string>>;
}

/** A price that takes the amount of its standard one, and what is known of it in the target. */
interface Follower {
  readonly price: Row;
  readonly known: Readonly<Row>;
}

/** What {@link StandardAmounts.take} did of the prices it was given. */
export interface StandardAmountsTaken {
  /** The prices whose amount is now that of the target's standard price, in place of the one read. */
  readonly taken: ReadonlySet<object>;
  /** Why the target would not say its standard prices: every price goes at the amount read. */
  readonly unread?: string;
}

const NONE: StandardAmountsTaken = { taken: new Set() };

/** The amounts of the target's standard prices, for the prices of a run that use them. */
export class StandardAmounts {
  private readonly query: SoqlQuery | undefined;
  private readonly runningUser: (() => Promise<string | undefined>) | undefined;
  private readonly fields: (() => Promise<ReadonlySet<string>>) | undefined;
  private book: string | undefined;
  private userCurrency?: Promise<string | undefined>;
  private fieldsRead?: Promise<ReadonlySet<string>>;
  /** Of a simulation, the amount of each price it counts written, by its place. */
  private readonly planned = new Map<string, number>();
  /** Those of them that name no product, an update's, until the target says what they are of. */
  private unplaced: Readonly<Row>[] = [];

  /**
   * @param target.query - Asks the target; absent, every price goes at the amount read.
   * @param target.runningUser - The id of the user the run writes as, in
   *   whose currency a price that names none goes in.
   * @param target.fields - Reads the names of the fields its prices have, where
   *   {@link take} is not given them: asked once a price names no currency or
   *   no selling model, which its standard prices may differ by.
   * @param target.standardBook - The id of its standard price book, where the
   *   run knows it; read otherwise.
   */
  constructor(target: {
    query: SoqlQuery | undefined;
    runningUser?: () => Promise<string | undefined>;
    fields?: () => Promise<ReadonlySet<string>>;
    standardBook?: string;
  }) {
    this.query = target.query;
    this.runningUser = target.runningUser;
    this.fields = target.fields;
    this.book = target.standardBook;
  }

  /**
   * Of a simulation, prices it counts written: a price that follows a standard
   * one among them goes at the amount that one is sent at, whatever the target
   * holds. Which are standard is asked once a price follows one ({@link take}).
   */
  plan(prices: readonly Readonly<Row>[]): void {
    for (const price of prices) {
      const amount = usesTheStandardPrice(price) ? undefined : amountOf(price[PRICE_AMOUNT]);
      if (amount === undefined) continue;
      if (typeof price[PRODUCT] === 'string') this.planned.set(placeOf(price), amount);
      else this.unplaced.push(price);
    }
  }

  /**
   * Of `prices`, those that take the amount of their standard one, as they say
   * or as the record each updates does: for a write that sends them after the
   * others. One the target would not tell of is not among them.
   */
  async followers(prices: readonly Row[]): Promise<ReadonlySet<Row>> {
    const unsaid = this.query ? prices.filter(leavesItUnsaid) : [];
    const told =
      this.query && unsaid.length > 0
        ? await this.followersAmong(this.query, unsaid, {}).catch(() => [])
        : [];
    return new Set([...prices.filter(usesTheStandardPrice), ...told.map(({ price }) => price)]);
  }

  /**
   * Give each of `prices` that uses the standard price the amount the target
   * holds that one at, changed in place; those of any other object, and those
   * whose amount is that one, are left as they are.
   *
   * @param prices - Rows as the target takes them, their lookups settled. An
   *   update's may name no product, or not say whether it uses the standard
   *   price: the record it updates tells.
   */
  async take(
    objectApiName: string,
    prices: readonly Row[],
    asked: PricesAsked = {},
  ): Promise<StandardAmountsTaken> {
    const { query } = this;
    if (!isPricebookEntry(objectApiName) || !query) return NONE;
    let following: readonly Follower[];
    let held: Array<number | undefined>;
    let book: string | undefined;
    try {
      following = await this.followersAmong(query, prices, asked);
      if (following.length === 0) return NONE;
      book = await this.standardBook(query);
      if (book === undefined) return NONE;
      const known = following.map((follower) => follower.known);
      const fields = await this.fieldsFor(known, asked.fields);
      await this.placeThePlanned(query, asked, fields);
      held = await this.heldAmounts(query, book, known, fields);
    } catch (err: unknown) {
      return { ...NONE, unread: extractErrorMessage(err) };
    }
    const taken = new Set<object>();
    const sentAt = (price: Readonly<Row>): number | undefined =>
      this.planned.get(placeOf({ ...price, [BOOK]: book }));
    following.forEach(({ price, known }, at) => {
      const amount = sentAt(price) ?? sentAt(known) ?? held[at];
      if (amount === undefined || amountOf(price[PRICE_AMOUNT]) === amount) return;
      price[PRICE_AMOUNT] = amount;
      taken.add(price);
    });
    return { taken };
  }

  /**
   * The names of the fields the target's prices have, for `prices` to be told
   * among its own by: not asked when each names its currency and its selling
   * model, which the standard prices of one product may differ by.
   */
  private async fieldsFor(
    prices: readonly Readonly<Row>[],
    given: ReadonlySet<string> | undefined,
  ): Promise<ReadonlySet<string> | undefined> {
    const told = prices.every(
      (price) => tellsItsCurrency(price, undefined) && typeof price[SELLING_MODEL] === 'string',
    );
    return given ?? (told ? undefined : this.fieldsOfItsPrices());
  }

  /** The names of the fields the target's prices have, read once; again when they could not be. */
  private async fieldsOfItsPrices(): Promise<ReadonlySet<string> | undefined> {
    this.fieldsRead ??= this.fields?.();
    try {
      return await this.fieldsRead;
    } catch (err: unknown) {
      this.fieldsRead = undefined;
      throw err;
    }
  }

  /** The target's standard price book; read again when it could not be. */
  private async standardBook(query: SoqlQuery): Promise<string | undefined> {
    if (this.book === undefined) {
      const [row] = await query(STANDARD_PRICEBOOK_SOQL);
      const id = row?.['Id'];
      if (typeof id === 'string') this.book = id;
    }
    return this.book;
  }

  /**
   * Of `prices`, those that take the amount of their standard one, each under
   * the ids the target knows its product and its selling model by: as they
   * say, or, of one that does not, as the record it updates does.
   */
  private async followersAmong(
    query: SoqlQuery,
    prices: readonly Row[],
    { fields: given, named, idsOf = byTheirId }: PricesAsked,
  ): Promise<Follower[]> {
    const saying = prices.filter(usesTheStandardPrice);
    // A user who may not see the field is told nothing by the record either.
    const unsaid = given?.has(AT_THE_STANDARD_PRICE) === false ? [] : prices.filter(leavesItUnsaid);
    const under = named && saying.length > 0 ? await named(saying) : saying;
    const lacking = saying.filter((_, at) => typeof under[at][PRODUCT] !== 'string');
    const told = [...lacking, ...unsaid];
    const ids = told.length > 0 ? await idsOf(told) : new Map<object, string>();
    const fields = given ?? (ids.size > 0 ? await this.fieldsOfItsPrices() : undefined);
    const held = await this.heldUnder(query, [...ids.values()], fields);
    const recordOf = (price: Row): Readonly<Row> | undefined => held.get(idKey(ids.get(price)));
    return [
      ...saying.map((price, at) => ({ price, known: { ...under[at], ...recordOf(price) } })),
      ...unsaid.flatMap((price) => {
        const record = recordOf(price);
        return record && usesTheStandardPrice(record)
          ? [{ price, known: { ...price, ...record } }]
          : [];
      }),
    ];
  }

  /** Put the planned prices that name no product where the record each updates is. */
  private async placeThePlanned(
    query: SoqlQuery,
    { idsOf = byTheirId }: PricesAsked,
    fields: ReadonlySet<string> | undefined,
  ): Promise<void> {
    const prices = this.unplaced;
    if (prices.length === 0) return;
    const ids = await idsOf(prices);
    const held = await this.heldUnder(query, [...ids.values()], fields);
    for (const price of prices) {
      const record = held.get(idKey(ids.get(price)));
      const amount = amountOf(price[PRICE_AMOUNT]);
      if (record && amount !== undefined) this.planned.set(placeOf(record), amount);
    }
    this.unplaced = [];
  }

  /** What the target holds under `ids`, its own, of what a price follows a standard one by. */
  private async heldUnder(
    query: SoqlQuery,
    ids: readonly string[],
    fields: ReadonlySet<string> | undefined,
  ): Promise<Map<string, Readonly<Row>>> {
    const columns = [
      ...['Id', PRODUCT, BOOK],
      ...(fields?.has(AT_THE_STANDARD_PRICE) === false ? [] : [AT_THE_STANDARD_PRICE]),
      ...[SELLING_MODEL, CURRENCY].filter((field) => fields?.has(field)),
    ].join(', ');
    const all = [...new Set(ids)];
    const held = new Map<string, Readonly<Row>>();
    for (let start = 0; start < all.length; start += PRICES_PER_QUERY) {
      const batch = all
        .slice(start, start + PRICES_PER_QUERY)
        .map((id) => `'${sanitizeSoqlValue(id)}'`)
        .join(', ');
      const rows = await query(
        `SELECT ${columns} FROM ${PRICEBOOK_ENTRY_OBJECT} WHERE Id IN (${batch})`,
      );
      for (const row of rows) held.set(idKey(row['Id']), row);
    }
    return held;
  }

  /** The amount the target holds the standard price of each of `prices` at, by index. */
  private async heldAmounts(
    query: SoqlQuery,
    book: string,
    prices: readonly Readonly<Row>[],
    fields: ReadonlySet<string> | undefined,
  ): Promise<Array<number | undefined>> {
    // The standard price itself follows none.
    const asked = prices.map((price): Row =>
      idKey(price[BOOK]) === idKey(book) ? {} : { ...price, [BOOK]: book },
    );
    const held = await pricesOfTheirKey(query, asked, fields, [PRICE_AMOUNT]);
    const alone = (rows: readonly Readonly<Row>[]): number | undefined => {
      const amounts = new Set(rows.map((row) => amountOf(row[PRICE_AMOUNT])));
      return amounts.size === 1 ? [...amounts][0] : undefined;
    };
    const out: Array<number | undefined> = [];
    for (const [at, rows] of held.entries()) {
      const amount = alone(rows);
      const inSeveral = typeof asked[at][CURRENCY] !== 'string' && rows.some((r) => CURRENCY in r);
      if (!inSeveral) {
        out.push(amount);
        continue;
      }
      // Sent without its currency, a price goes in that of the user the run
      // writes as, whose standard price it follows.
      const currency = await this.currencyOfTheRun(query);
      out.push(
        currency === undefined ? amount : alone(rows.filter((row) => row[CURRENCY] === currency)),
      );
    }
    return out;
  }

  private currencyOfTheRun(query: SoqlQuery): Promise<string | undefined> {
    this.userCurrency ??= currencyOfNewRelations({
      fields: [CURRENCY],
      query,
      ...(this.runningUser ? { runningUser: this.runningUser } : {}),
    });
    return this.userCurrency;
  }
}

/** A result with how many of its prices went at the amount of the target's standard one; the result itself when none. */
export function withPricesAtStandard<T extends { pricesAtStandard?: number }>(
  result: T,
  prices: number | undefined,
): T {
  return prices ? { ...result, pricesAtStandard: prices } : result;
}

/**
 * What a run and a dry run say of `prices` prices gone at the amount of the
 * target's standard price, as a clause among an object's others; none for none.
 */
export function pricesAtStandardClauses(prices: number | undefined): string[] {
  if (!prices) return [];
  return [
    `${prices} price(s) that use the standard price (UseStandardPrice) go in at the amount the ` +
      'target org holds it at, not the one read, as Salesforce requires',
  ];
}

/** {@link pricesAtStandardClauses} as sentences of their own. */
export function pricesAtStandardLines(prices: number | undefined): string[] {
  return pricesAtStandardClauses(prices).map((clause) => `${clause}.`);
}

/** What is said where the target would not say its standard prices; nothing otherwise. */
export function standardAmountsUnreadNotes(unread: string | undefined): string[] {
  if (unread === undefined) return [];
  return [
    'The standard prices the target holds could not be read, so a price that uses one ' +
      '(UseStandardPrice) goes at its own amount, which the target refuses where its standard ' +
      `price has another. ${unread}`,
  ];
}

/**
 * A catalog whose prices follow the standard one (`UseStandardPrice`), and an
 * order sold at them, copied into an org that holds part of it at amounts of
 * its own: the case every module that writes prices is held to.
 *
 * The target answers as a real org did, played on one: a price that uses the
 * standard price is refused any other amount than that one's, "field integrity
 * exception", and refused with none, `REQUIRED_FIELD_MISSING`; at that amount
 * it goes in. A price is refused for a product with no standard price in its
 * currency, a second one of a product in a book is refused without naming the
 * first, and an order product is refused a list price other than its price's.
 *
 * Lives under `src/test/` with no `.test.ts` suffix: a helper, not a suite.
 */

import { selectRows, type FakeRow } from './fakeSoql.js';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const STANDARD_BOOK = id('01s', 1);
const PARTNERS = id('01s', 2);
export const ORDER = id('801', 1);

/** The products, each by the code both orgs know it by: what the source has it at, and the target. */
const PRODUCTS = [
  /** The target holds its standard price at another amount. */
  { code: 'HELD', source: 10, target: [{ CurrencyIsoCode: 'USD', UnitPrice: 77 }] },
  /** The target has none of it: the run writes its standard price. */
  { code: 'MADE', source: 20, target: undefined },
  /** Its standard price is retired in the target. */
  {
    code: 'RETIRED',
    source: 30,
    target: [{ CurrencyIsoCode: 'USD', UnitPrice: 33, IsActive: false }],
  },
  /** The target prices it in two currencies. */
  {
    code: 'TWICE',
    source: 40,
    target: [
      { CurrencyIsoCode: 'EUR', UnitPrice: 44 },
      { CurrencyIsoCode: 'USD', UnitPrice: 48 },
    ],
  },
  /** The target prices it as the source does. */
  { code: 'SAME', source: 50, target: [{ CurrencyIsoCode: 'USD', UnitPrice: 50 }] },
] as const;

/** The amount the price of each product that follows the standard one goes in at. */
export const FOLLOWED: Readonly<Record<string, number>> = {
  HELD: 77,
  MADE: 20,
  RETIRED: 33,
  TWICE: 48,
  SAME: 50,
};

/** How many of them go in at another amount than the one read. */
export const AT_THE_TARGETS = 3;

/** What the source holds, by object, in the order a run writes them. */
export function followingPricesSource(): Record<string, FakeRow[]> {
  const price = (book: string, at: number, UnitPrice: number, follows: boolean): FakeRow => ({
    Id: id('01u', book === STANDARD_BOOK ? at : 100 + at),
    Pricebook2Id: book,
    Product2Id: id('01t', at),
    CurrencyIsoCode: 'USD',
    UnitPrice,
    UseStandardPrice: follows,
    IsActive: true,
  });
  return {
    Pricebook2: [
      { Id: STANDARD_BOOK, Name: 'Standard Price Book', IsStandard: true },
      { Id: PARTNERS, Name: 'Partners', IsStandard: false },
    ],
    Product2: PRODUCTS.map(({ code }, k) => ({ Id: id('01t', k + 1), Name: code, Code__c: code })),
    // The prices that follow first: an order the platform would refuse.
    PricebookEntry: [
      ...PRODUCTS.map(({ source }, k) => price(PARTNERS, k + 1, source, true)),
      ...PRODUCTS.map(({ source }, k) => price(STANDARD_BOOK, k + 1, source, false)),
    ],
    Order: [{ Id: ORDER, Name: 'Order', Pricebook2Id: PARTNERS }],
    OrderItem: PRODUCTS.map(({ source }, k) => ({
      Id: id('802', k + 1),
      OrderId: ORDER,
      PricebookEntryId: id('01u', 100 + k + 1),
      Quantity: k + 1,
      UnitPrice: source + 1,
      ListPrice: source,
    })),
  };
}

const PREFIX: Readonly<Record<string, string>> = {
  Pricebook2: '01s',
  Product2: '01t',
  PricebookEntry: '01u',
  Order: '801',
  OrderItem: '802',
};

/**
 * Of `row`, the columns `soql` names, as an org answers it: a price read
 * without `UseStandardPrice` does not say whether it uses the standard one.
 */
function columnsAsked(row: FakeRow, soql: string): FakeRow {
  const columns = /^SELECT (.+?) FROM /.exec(soql)?.[1] ?? '';
  if (columns.includes('FIELDS(')) return row;
  const named = new Set(columns.split(',').map((column) => column.trim()));
  return Object.fromEntries(Object.entries(row).filter(([field]) => named.has(field)));
}

/** What the target answers a record sent to it. */
export type Answer = { id: string } | { refused: string; existingId?: string };

/** The target, which holds the products of {@link PRODUCTS} it prices. */
export class FollowingPricesTarget {
  readonly held: Record<string, FakeRow[]> = {
    Pricebook2: [{ Id: id('01s', 901), Name: 'Standard Price Book', IsStandard: true }],
    Product2: [],
    PricebookEntry: [],
  };
  /** Every statement it was asked. */
  readonly asked: string[] = [];
  private next = 950;

  constructor() {
    PRODUCTS.forEach(({ code, target }, k) => {
      if (!target) return;
      const Product2Id = id('01t', 901 + k);
      this.held.Product2.push({ Id: Product2Id, Name: code, Code__c: code });
      for (const price of target) {
        this.held.PricebookEntry.push({
          IsActive: true,
          UseStandardPrice: false,
          ...price,
          Id: id('01u', ++this.next),
          Pricebook2Id: this.standardBook,
          Product2Id,
        });
      }
    });
  }

  get standardBook(): string {
    return id('01s', 901);
  }

  query(soql: string): FakeRow[] {
    this.asked.push(soql);
    try {
      return selectRows(this.held, soql).map((row) => columnsAsked(row, soql));
    } catch (err) {
      // Of its currencies, its users and its automation it says nothing; of
      // the catalog, a statement it cannot read is never one that found none.
      if (/ FROM (Pricebook2|Product2|PricebookEntry)\b/.test(soql)) throw err;
      return [];
    }
  }

  create(object: string, sent: Readonly<Record<string, unknown>>): Answer {
    const row = {
      ...(object === 'PricebookEntry' ? { CurrencyIsoCode: 'USD' } : {}),
      ...sent,
    } as FakeRow;
    const refused = this.refusalOf(object, row);
    if (refused) return refused;
    if (object === 'OrderItem') {
      row['ListPrice'] ??= this.priceOf(row)?.['UnitPrice'] ?? null;
    }
    const made = id(PREFIX[object] ?? '000', ++this.next);
    (this.held[object] ??= []).push({ ...row, Id: made });
    return { id: made };
  }

  /**
   * Writes over the record `sent` names by its id, held to what it is once
   * written: an amount set alone on a price that uses the standard price is
   * refused as it is on a new one.
   */
  update(object: string, { Id, ...sent }: Readonly<Record<string, unknown>>): Answer {
    const held = this.held[object]?.find((row) => row['Id'] === Id);
    if (!held) return { refused: 'ENTITY_IS_DELETED: entity is deleted' };
    const row = { ...held, ...sent } as FakeRow;
    const refused = object === 'PricebookEntry' ? this.amountRefusedOf(row) : undefined;
    if (refused) return refused;
    Object.assign(held, sent);
    return { id: String(Id) };
  }

  /** The amount the price of each product that follows the standard one is held at. */
  followed(): Record<string, unknown> {
    const code = (product: unknown): string =>
      String(this.held.Product2.find((p) => p['Id'] === product)?.['Name']);
    return Object.fromEntries(
      this.held.PricebookEntry.filter((price) => price['UseStandardPrice'] === true).map(
        (price) => [code(price['Product2Id']), price['UnitPrice']],
      ),
    );
  }

  /** The unit price and the list price of each line of the order. */
  lines(): Array<[unknown, unknown]> {
    return (this.held['OrderItem'] ?? []).map((line) => [line['UnitPrice'], line['ListPrice']]);
  }

  private priceOf(line: FakeRow): FakeRow | undefined {
    return this.held.PricebookEntry.find((price) => price['Id'] === line['PricebookEntryId']);
  }

  private refusalOf(object: string, row: FakeRow): Exclude<Answer, { id: string }> | undefined {
    if (object === 'Product2') {
      const same = this.held.Product2.find((p) => p['Code__c'] === row['Code__c']);
      return same
        ? {
            refused: `DUPLICATE_VALUE: duplicate value found: Code__c duplicates value on record with id: ${String(same['Id'])}`,
            existingId: String(same['Id']),
          }
        : undefined;
    }
    if (object === 'OrderItem') {
      const price = this.priceOf(row);
      if (!price) return { refused: 'INVALID_CROSS_REFERENCE_KEY: invalid cross reference id' };
      return (row['ListPrice'] ?? price['UnitPrice']) !== price['UnitPrice']
        ? {
            refused:
              'FIELD_INTEGRITY_EXCEPTION: An Order Product must have the same List Price as the ' +
              'related Price Book Entry.: List Price [ListPrice]',
          }
        : undefined;
    }
    if (object !== 'PricebookEntry') return undefined;
    return this.priceIn(row['Pricebook2Id'], row)
      ? { refused: 'DUPLICATE_VALUE: This price definition already exists in this price book' }
      : this.amountRefusedOf(row);
  }

  /** The price held in a book of the product and the currency of `row`. */
  private priceIn(book: unknown, row: FakeRow): FakeRow | undefined {
    return this.held.PricebookEntry.find(
      (price) =>
        price['Pricebook2Id'] === book &&
        price['Product2Id'] === row['Product2Id'] &&
        price['CurrencyIsoCode'] === row['CurrencyIsoCode'],
    );
  }

  /** What a price is refused for beside the standard price of its product. */
  private amountRefusedOf(row: FakeRow): Exclude<Answer, { id: string }> | undefined {
    if (row['Pricebook2Id'] === this.standardBook) return undefined;
    const standard = this.priceIn(this.standardBook, row);
    if (!standard) {
      return {
        refused:
          'STANDARD_PRICE_NOT_DEFINED: Before creating a custom price, create a standard price.',
      };
    }
    if (row['UnitPrice'] === undefined || row['UnitPrice'] === null) {
      return {
        refused: 'REQUIRED_FIELD_MISSING: Required fields are missing: [UnitPrice]: [UnitPrice]',
      };
    }
    return row['UseStandardPrice'] === true && row['UnitPrice'] !== standard['UnitPrice']
      ? { refused: 'FIELD_INTEGRITY_EXCEPTION: field integrity exception' }
      : undefined;
  }
}

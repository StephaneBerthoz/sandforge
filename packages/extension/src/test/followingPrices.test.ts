import { describe, expect, it } from 'vitest';
import { FollowingPricesTarget, ORDER, followingPricesSource } from './followingPrices.js';

type Row = Record<string, unknown>;

/** The id the target holds a product under, by its code; none for one it lacks. */
const productOf = (target: FollowingPricesTarget, code: string): unknown =>
  target.held.Product2.find((product) => product['Name'] === code)?.['Id'];

/** A price of a book of the target, a new one, that uses the standard price. */
function followerOf(target: FollowingPricesTarget, code: string, more: Row = {}): Row {
  const book = target.create('Pricebook2', { Name: 'Partners', IsStandard: false });
  return {
    Pricebook2Id: 'id' in book ? book.id : undefined,
    Product2Id: productOf(target, code),
    CurrencyIsoCode: 'USD',
    UseStandardPrice: true,
    ...more,
  };
}

describe('a target whose standard prices are its own', () => {
  it('refuses a price that uses the standard one any other amount, and none, and takes that one', () => {
    const target = new FollowingPricesTarget();
    const price = followerOf(target, 'HELD');

    expect(target.create('PricebookEntry', { ...price, UnitPrice: 10 })).toEqual({
      refused: 'FIELD_INTEGRITY_EXCEPTION: field integrity exception',
    });
    expect(target.create('PricebookEntry', price)).toEqual({
      refused: 'REQUIRED_FIELD_MISSING: Required fields are missing: [UnitPrice]: [UnitPrice]',
    });
    expect(target.create('PricebookEntry', { ...price, UnitPrice: 77 })).toHaveProperty('id');
    expect(target.followed()).toEqual({ HELD: 77 });
    // One that does not use it goes at any amount, once in a book.
    const own = followerOf(target, 'HELD', { UseStandardPrice: false, UnitPrice: 10 });
    expect(target.create('PricebookEntry', own)).toHaveProperty('id');
    expect(target.create('PricebookEntry', own)).toEqual({
      refused: 'DUPLICATE_VALUE: This price definition already exists in this price book',
    });
  });

  it('holds a price to the standard one of its currency, a retired one too', () => {
    const target = new FollowingPricesTarget();
    const at = (code: string, CurrencyIsoCode: string, UnitPrice: number) =>
      target.create('PricebookEntry', followerOf(target, code, { CurrencyIsoCode, UnitPrice }));

    expect(at('TWICE', 'EUR', 48)).toHaveProperty('refused');
    expect(at('TWICE', 'EUR', 44)).toHaveProperty('id');
    expect(at('TWICE', 'USD', 48)).toHaveProperty('id');
    expect(at('RETIRED', 'USD', 33)).toHaveProperty('id');
    expect(at('HELD', 'EUR', 77)).toEqual({
      refused:
        'STANDARD_PRICE_NOT_DEFINED: Before creating a custom price, create a standard price.',
    });
  });

  it('holds an update of such a price to that amount, whatever fields it names', () => {
    const target = new FollowingPricesTarget();
    const [standard] = target.held.PricebookEntry;
    const made = target.create('PricebookEntry', followerOf(target, 'HELD', { UnitPrice: 77 }));
    const Id = 'id' in made ? made.id : undefined;

    expect(target.update('PricebookEntry', { Id, UnitPrice: 90 })).toEqual({
      refused: 'FIELD_INTEGRITY_EXCEPTION: field integrity exception',
    });
    expect(target.followed()).toEqual({ HELD: 77 });
    expect(target.update('PricebookEntry', { Id: standard['Id'], UnitPrice: 90 })).toEqual({
      id: standard['Id'],
    });
    expect(target.update('PricebookEntry', { Id, UnitPrice: 90 })).toEqual({ id: Id });
    expect(target.followed()).toEqual({ HELD: 90 });
    expect(target.update('PricebookEntry', { Id: 'none', UnitPrice: 90 })).toEqual({
      refused: 'ENTITY_IS_DELETED: entity is deleted',
    });
  });

  it('holds an order product to the amount of its price, and gives it where none is sent', () => {
    const target = new FollowingPricesTarget();
    const price = target.create('PricebookEntry', followerOf(target, 'HELD', { UnitPrice: 77 }));
    const line = {
      OrderId: ORDER,
      PricebookEntryId: 'id' in price ? price.id : undefined,
      Quantity: 1,
      UnitPrice: 11,
    };

    expect(target.create('OrderItem', { ...line, ListPrice: 10 })).toHaveProperty(
      'refused',
      expect.stringContaining('must have the same List Price'),
    );
    expect(target.create('OrderItem', line)).toHaveProperty('id');
    expect(target.lines()).toEqual([[11, 77]]);
    expect(target.create('OrderItem', { ...line, PricebookEntryId: 'none' })).toEqual({
      refused: 'INVALID_CROSS_REFERENCE_KEY: invalid cross reference id',
    });
  });

  it('is asked for its prices in the words of a query, and throws at one it cannot read', () => {
    const target = new FollowingPricesTarget();
    const id = String(productOf(target, 'TWICE'));

    // The columns asked alone, as an org answers.
    expect(
      target.query(
        `SELECT UnitPrice, CurrencyIsoCode FROM PricebookEntry WHERE Product2Id IN ('${id}')`,
      ),
    ).toEqual([
      { CurrencyIsoCode: 'EUR', UnitPrice: 44 },
      { CurrencyIsoCode: 'USD', UnitPrice: 48 },
    ]);
    expect(() => target.query('SELECT UnitPrice FROM PricebookEntry WHERE ???')).toThrow();
    expect(target.query('SELECT IsoCode FROM CurrencyType')).toEqual([]);
    expect(target.asked).toHaveLength(3);
  });

  it('is copied an order that refers to every price that uses the standard one', () => {
    const source = followingPricesSource();
    const sold = source.OrderItem.map((line) =>
      source.PricebookEntry.find((price) => price['Id'] === line['PricebookEntryId']),
    );

    expect(sold.every((price) => price?.['UseStandardPrice'] === true)).toBe(true);
    // Read before the standard ones, the order in which the target refuses them.
    expect(source.PricebookEntry.findIndex((price) => price['UseStandardPrice'] === false)).toBe(
      sold.length,
    );
  });
});

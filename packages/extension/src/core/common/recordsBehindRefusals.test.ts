import { describe, expect, it, vi } from 'vitest';
import { recordsBehindRefusals } from './recordsBehindRefusals.js';

const [BOOK, WIDGET, GADGET] = ['01s000000000001AAA', '01t000000000001AAA', '01t000000000002AAA'];
const [WIDGET_PRICE, GADGET_USD, GADGET_EUR] = [1, 2, 3].map((n) => `01u00000000000${n}AAA`);

const HELD = 'DUPLICATE_VALUE: This price definition already exists in this price book';
const refused = (error: string) => ({ success: false, errors: [error] });

/** What the target answers of its prices. */
const prices = async (): Promise<Array<Record<string, unknown>>> => [
  { Id: WIDGET_PRICE, Product2Id: WIDGET },
  { Id: GADGET_USD, Product2Id: GADGET },
  { Id: GADGET_EUR, Product2Id: GADGET },
];

describe('the record behind a refusal that names none', () => {
  it('is the one price of the target with the key of the row, none where several have it', async () => {
    const rows = [WIDGET, WIDGET, GADGET, WIDGET].map((Product2Id) => ({
      Pricebook2Id: BOOK,
      Product2Id,
      UnitPrice: 10,
    }));
    const query = vi.fn(prices);

    const found = await recordsBehindRefusals(
      [
        { success: true, errors: [] },
        refused(HELD),
        refused(HELD),
        refused('FIELD_CUSTOM_VALIDATION_EXCEPTION: No'),
      ],
      { objectApiName: 'PricebookEntry', rowOf: (index) => rows[index], query },
    );

    expect([...found]).toEqual([[1, WIDGET_PRICE]]);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('is asked of the target for no object it holds under no key, nor when nothing was refused so', async () => {
    const query = vi.fn(prices);
    const input = { rowOf: () => ({}), query };

    expect(
      (await recordsBehindRefusals([refused(HELD)], { ...input, objectApiName: 'Account' })).size,
    ).toBe(0);
    expect(
      (
        await recordsBehindRefusals([{ success: true, errors: [] }], {
          ...input,
          objectApiName: 'PricebookEntry',
        })
      ).size,
    ).toBe(0);
    expect(query).not.toHaveBeenCalled();
  });

  it('is none when the target refuses the read, which is said', async () => {
    const notAsked = vi.fn();

    const found = await recordsBehindRefusals([refused(HELD)], {
      objectApiName: 'PricebookEntry',
      rowOf: () => ({ Pricebook2Id: BOOK, Product2Id: WIDGET }),
      query: async () => {
        throw new Error('INVALID_TYPE: PricebookEntry');
      },
      notAsked,
    });

    expect(found.size).toBe(0);
    expect(notAsked).toHaveBeenCalledWith('INVALID_TYPE: PricebookEntry');
  });
});

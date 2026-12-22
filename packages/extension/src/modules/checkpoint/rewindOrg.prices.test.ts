import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  COLLEAGUE,
  FIELDS,
  SINCE,
  T0,
  baseRecords,
  clock,
  line,
  opportunity,
  previewed,
  removeTaken,
  resultOf,
  rewound,
  taken,
  writable,
  RewindTestOrg,
} from '../../test/rewindTestOrg.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * An opportunity product holds a unit price and a total price the org works
 * out from each other, both writable by its describe, and refuses a record
 * sent with both: a rewind sends the one it compares.
 */

const PRODUCT = 'OpportunityLineItem';
const ONE_PRICE = {
  statusCode: 'FIELD_INTEGRITY_EXCEPTION',
  message: 'field integrity exception: only one of unit price or total price may be specified',
};

const holdsBoth = (record: Record<string, unknown>): boolean =>
  (record.UnitPrice ?? null) !== null && (record.TotalPrice ?? null) !== null;

/** An org that refuses a product sent with both prices, and works its total price out on a save. */
class PricesOrg extends RewindTestOrg {
  constructor() {
    super({
      fields: {
        ...FIELDS,
        [PRODUCT]: [
          ...(FIELDS[PRODUCT] ?? []),
          writable('UnitPrice', 'currency'),
          writable('TotalPrice', 'currency'),
        ],
      },
    });
    this.refuseCreate = (objectApiName, record) =>
      objectApiName === PRODUCT && holdsBoth(record) ? ONE_PRICE : undefined;
  }

  private workOut(): void {
    for (const row of this.all(PRODUCT)) {
      row.TotalPrice = Number(row.UnitPrice) * Number(row.Quantity);
    }
  }

  override async create(objectApiName: string, records: Array<Record<string, unknown>>) {
    const answers = await super.create(objectApiName, records);
    this.workOut();
    return answers;
  }

  override async update(objectApiName: string, records: Array<Record<string, unknown>>) {
    if (objectApiName === PRODUCT && records.some(holdsBoth)) {
      return records.map((record) => ({
        id: String(record.Id),
        success: false,
        errors: [{ ...ONE_PRICE, fields: [] }],
      }));
    }
    const answers = await super.update(objectApiName, records);
    this.workOut();
    return answers;
  }
}

const priced = (org: RewindTestOrg): void => {
  baseRecords(org);
  org.add(PRODUCT, {
    Id: line(1),
    Quantity: 2,
    UnitPrice: 10,
    TotalPrice: 20,
    OpportunityId: opportunity(1),
  });
};

beforeEach(() => {
  clock.now = T0;
});

afterEach(() => {
  removeTaken();
});

describe('a rewind of an opportunity product and its two prices', () => {
  it('makes a product removed since again, with its price', async () => {
    const t = await taken(priced, new PricesOrg());
    clock.now = SINCE;
    t.org.trash(PRODUCT, line(1), COLLEAGUE);

    const diff = await previewed(t);
    const result = resultOf(
      await rewound(t, diff.previewId, { request: { acceptRecreate: true, acceptNoUndo: true } }),
    );

    expect(result.status).toBe('success');
    const products = t.org.all(PRODUCT).filter((row) => row.IsDeleted !== true);
    expect(products).toEqual([
      expect.objectContaining({ Quantity: 2, UnitPrice: 10, TotalPrice: 20 }),
    ]);
  });

  it('gives a product its price back', async () => {
    const t = await taken(priced, new PricesOrg());
    clock.now = SINCE;
    t.org.edit(PRODUCT, line(1), { UnitPrice: 15, TotalPrice: 30 }, COLLEAGUE);

    const diff = await previewed(t);
    const result = resultOf(await rewound(t, diff.previewId));

    expect(result.status).toBe('success');
    expect(t.org.all(PRODUCT)).toEqual([
      expect.objectContaining({ Id: line(1), UnitPrice: 10, TotalPrice: 20 }),
    ]);
  });
});

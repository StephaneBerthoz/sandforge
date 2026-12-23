import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  COLLEAGUE,
  FIELDS,
  SINCE,
  T0,
  baseRecords,
  ORG_ID,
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
  type Taken,
} from '../../test/rewindTestOrg.js';
import { markDataChange } from './dataChangeMarks.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * An opportunity product holds a unit price and a total price the org works
 * out from each other, both writable by its describe, and refuses a record
 * sent with both, or a new one sent with neither: a rewind sends the one it
 * compares, and makes a product again with the total one when its owner
 * stopped comparing the unit one.
 */

const PRODUCT = 'OpportunityLineItem';
const ONE_PRICE = {
  statusCode: 'FIELD_INTEGRITY_EXCEPTION',
  message: 'field integrity exception: only one of unit price or total price may be specified',
};

const NO_PRICE = {
  statusCode: 'REQUIRED_FIELD_MISSING',
  message: 'Required fields are missing: [UnitPrice]',
};

const holdsNone = (record: Record<string, unknown>): boolean =>
  (record.UnitPrice ?? null) === null && (record.TotalPrice ?? null) === null;

const holdsBoth = (record: Record<string, unknown>): boolean =>
  (record.UnitPrice ?? null) !== null && (record.TotalPrice ?? null) !== null;

/** An org that refuses a product sent with both prices or none, and works the other out on a save. */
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
    this.refuseCreate = (objectApiName, record) => {
      if (objectApiName !== PRODUCT) return undefined;
      if (holdsBoth(record)) return ONE_PRICE;
      return holdsNone(record) ? NO_PRICE : undefined;
    };
  }

  private workOut(): void {
    for (const row of this.all(PRODUCT)) {
      row.UnitPrice ??= Number(row.TotalPrice) / Number(row.Quantity);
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

  /** The checkpoint once its owner stopped comparing the unit price, which an automation sets. */
  async function unitPriceAside(): Promise<Taken> {
    const t = await taken(priced, new PricesOrg());
    const checkpoint = await t.store.update(t.checkpoint.checkpointId, (held) => ({
      ...held,
      ignoredFields: [`${PRODUCT}.UnitPrice`],
    }));
    return { ...t, checkpoint };
  }

  /** The product deleted for good since, made again by a rewind. */
  async function madeAgain(t: Taken, acceptUnmask = false) {
    clock.now = SINCE + 60_000;
    t.org.trash(PRODUCT, line(1), COLLEAGUE);
    t.org.purge(line(1));
    const diff = await previewed(t);
    return resultOf(
      await rewound(t, diff.previewId, {
        request: { acceptRecreate: true, acceptNoUndo: true, acceptUnmask },
      }),
    );
  }

  it('makes a product again by its total price once its owner stopped comparing its unit price', async () => {
    const t = await unitPriceAside();

    const result = await madeAgain(t);

    expect(result.status).toBe('success');
    expect(result.recreated).toEqual([
      expect.objectContaining({ objectApiName: PRODUCT, created: 1, refused: 0 }),
    ]);
    // Its unit price is there, worked out: nothing says it was made without it.
    expect(result.recreated?.[0]?.without).toBeUndefined();
    expect(t.org.all(PRODUCT).filter((row) => row.IsDeleted !== true)).toEqual([
      expect.objectContaining({ Quantity: 2, UnitPrice: 10, TotalPrice: 20 }),
    ]);
  });

  it('says of a masked price its owner set aside only what a rewind writes of it: a product still in the org keeps its own', async () => {
    const t = await unitPriceAside();
    clock.now = SINCE;
    t.org.edit(PRODUCT, line(1), { UnitPrice: 99, TotalPrice: 198 });
    await markDataChange(
      ORG_ID,
      { kind: 'masked', fields: [`${PRODUCT}.UnitPrice`] },
      { root: t.store.root, now: new Date(SINCE) },
    );
    clock.now = SINCE + 60_000;

    const diff = await previewed(t, { acceptUnmask: true });
    const result = resultOf(
      await rewound(t, diff.previewId, { request: { acceptUnmask: true, acceptNoUndo: true } }),
    );

    expect(result.status).toBe('success');
    expect(t.org.all(PRODUCT)).toEqual([
      expect.objectContaining({ Id: line(1), UnitPrice: 99, TotalPrice: 198 }),
    ]);
    // No field the rewind gives back to the org: it was not unmasked.
    expect(diff.maskedSince).toMatchObject({
      fields: [],
      madeAgain: [`${PRODUCT}.TotalPrice`],
      givenBack: true,
    });
  });

  it.each([
    ['compared', 'UnitPrice', async () => taken(priced, new PricesOrg())],
    ['compared', 'TotalPrice', async () => taken(priced, new PricesOrg())],
    ['set aside by its owner', 'UnitPrice', unitPriceAside],
    ['set aside by its owner', 'TotalPrice', unitPriceAside],
  ])(
    'sends no price from before a masking, the unit price %s and %s masked, unless told to unmask',
    async (_how, field, take) => {
      const maskedSince = async (): Promise<Taken> => {
        const t = await take();
        await markDataChange(
          ORG_ID,
          { kind: 'masked', fields: [`${PRODUCT}.${field}`] },
          { root: t.store.root, now: new Date(SINCE) },
        );
        return t;
      };
      const t = await maskedSince();

      const result = await madeAgain(t);

      expect(result.recreated).toEqual([
        expect.objectContaining({ created: 0, refused: 1, reasons: [expect.any(String)] }),
      ]);
      expect(t.org.all(PRODUCT).filter((row) => row.IsDeleted !== true)).toEqual([]);

      const unmasked = await madeAgain(await maskedSince(), true);
      expect(unmasked.recreated).toEqual([expect.objectContaining({ created: 1, refused: 0 })]);
    },
  );
});

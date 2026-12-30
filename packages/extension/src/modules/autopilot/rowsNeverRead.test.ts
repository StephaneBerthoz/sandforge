import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SoqlQuery } from '../../core/common/platformRecords.js';
import { RowsNeverRead } from './rowsNeverRead.js';

const warn = vi.hoisted(() => vi.fn());
vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn, error: vi.fn(), debug: vi.fn() },
}));

beforeEach(() => warn.mockClear());

const order = (n: number) => ({
  objectApiName: 'Order',
  id: `801TGT${n}`,
  sourceId: `801SRC${n}`,
});

/** A source holding so many products under each order, and what it was asked. */
function sourceWith(products: Record<string, number>) {
  return vi.fn<SoqlQuery>(async (soql) =>
    Object.entries(products).flatMap(([OrderId, held]) =>
      soql.includes(`'${OrderId}'`) ? [{ OrderId, held }] : [],
    ),
  );
}

function counting() {
  const lacks: Record<string, number> = {};
  const notCounted: string[] = [];
  const rows = new RowsNeverRead({
    neverRead: (id, n) => void (lacks[id] = n),
    notCounted: (id) => void notCounted.push(id),
  });
  return { rows, lacks, notCounted };
}

describe('the products of an order a run never read', () => {
  it('are those the source holds past the ones read, of an object read for a part', async () => {
    const { rows, lacks } = counting();
    rows.read('OrderItem', [
      { Id: '1', OrderId: '801SRC1' },
      { Id: '2', OrderId: '801SRC2' },
      { Id: '3', OrderId: null },
    ]);
    rows.read('Contact', [{ Id: '4', OrderId: '801SRC1' }]);
    const source = sourceWith({ '801SRC1': 3, '801SRC2': 1 });

    // A contract past Draft needs no row under it.
    const contract = { objectApiName: 'Contract', id: '800T', sourceId: '800S' };
    await rows.count(
      [order(1), order(2), order(3), contract],
      (object) => object === 'OrderItem',
      source,
    );

    expect(lacks).toEqual({ '801TGT1': 2 });
    expect(source.mock.calls).toEqual([
      [
        'SELECT OrderId, COUNT(Id) held FROM OrderItem ' +
          "WHERE OrderId IN ('801SRC1', '801SRC2', '801SRC3') GROUP BY OrderId",
      ],
    ]);
  });

  it('ask the source nothing where the run read the whole object, or gives no status', async () => {
    const { rows, lacks } = counting();
    const source = sourceWith({ '801SRC1': 3 });

    await rows.count([order(1)], () => false, source);
    await rows.count([], () => true, source);

    expect(source).not.toHaveBeenCalled();
    expect(lacks).toEqual({});
  });

  it('are told as not counted, for the orders of the request the source refused alone', async () => {
    const { rows, lacks, notCounted } = counting();
    const source = sourceWith({ '801SRC200': 1 });
    source.mockRejectedValueOnce(new Error('QUERY_TIMEOUT'));

    await rows.count(
      Array.from({ length: 201 }, (_, n) => order(n)),
      () => true,
      source,
    );

    expect(source).toHaveBeenCalledTimes(2);
    expect(notCounted).toHaveLength(200);
    expect(lacks).toEqual({ '801TGT200': 1 });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('QUERY_TIMEOUT'));
  });

  it('are told as not counted where the run asks its source nothing', async () => {
    const { rows, notCounted } = counting();

    await rows.count([order(1)], () => true, undefined);

    expect(notCounted).toEqual(['801TGT1']);
  });
});

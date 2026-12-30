import { describe, it, expect } from 'vitest';

import { ShortOfRows } from './ShortOfRows.js';

const line = (n: number, order: string) => ({ Id: `line-${n}`, OrderId: order });

/** Rows the target holds, by their id in the source. */
function target(...sourceIds: string[]) {
  const held = new Set(sourceIds);
  return {
    add: (id: string) => held.add(id),
    of: (id: string) => (held.has(id) ? `${id}-in-target` : undefined),
  };
}

describe('ShortOfRows', () => {
  it('names an order given its status without a product that did not go in, and says how many', () => {
    const org = target('order-1', 'order-2', 'line-1', 'line-3');
    const short = new ShortOfRows(org.of);
    short.read('OrderItem', [line(1, 'order-1'), line(2, 'order-1'), line(3, 'order-2')]);

    short.gaveStatus('Order', 'order-1-in-target', 'Activated');
    short.gaveStatus('Order', 'order-2-in-target', 'Activated');

    expect(short.reports()).toEqual([
      {
        objectApiName: 'Order',
        stage: 'scope',
        failedCount: 0,
        attemptedCount: 0,
        samples: [
          {
            recordSummary: 'Order order-1-in-target Status=Activated',
            messages: [
              'Given this status without 1 of the OrderItem records it has in the source, which ' +
                'did not go in: it is not whole. Settle why first. In VS Code, Retry failed then ' +
                'sets it back to a draft, writes the OrderItem and gives it this status again. ' +
                'From the command line, delete what the run created with --remove, then run it ' +
                'again. By hand, set it back to a draft first where the target takes no ' +
                'OrderItem on one past Draft.',
            ],
          },
        ],
      },
    ]);
  });

  it('adds the rows no read took, and tells apart a record whose rows were not counted', () => {
    const org = target('order-1', 'order-2', 'order-3', 'line-1');
    const short = new ShortOfRows(org.of);
    short.read('OrderItem', [line(1, 'order-1'), line(2, 'order-1')]);
    short.neverRead('order-1-in-target', 3);
    short.neverRead('order-2-in-target', 1);
    short.notCounted('order-3-in-target');

    for (const n of [1, 2, 3]) short.gaveStatus('Order', `order-${n}-in-target`, 'Activated');

    expect([...short.counted()]).toEqual([
      [
        'Order',
        {
          lacking: 'OrderItem',
          records: 2,
          named: [
            { id: 'order-1-in-target', lacks: 4 },
            { id: 'order-2-in-target', lacks: 1 },
          ],
          notCounted: 1,
        },
      ],
    ]);
  });

  it('looks at the rows of a page once the next one is read, when they were written', () => {
    const org = target('order-1');
    const short = new ShortOfRows(org.of);
    short.read('OrderItem', [line(1, 'order-1')]);
    org.add('line-1');
    short.read('OrderItem', [line(2, 'order-1')]);
    org.add('line-2');

    short.gaveStatus('Order', 'order-1-in-target', 'Activated');

    expect(short.reports()).toEqual([]);
  });

  it('counts the rows taken out before the write with those refused', () => {
    const short = new ShortOfRows(target('order-1', 'line-1').of);
    short.heldBack('OrderItem', line(3, 'order-1'));
    short.read('OrderItem', [line(1, 'order-1'), line(2, 'order-1')]);

    short.gaveStatus('Order', 'order-1-in-target', 'Activated');

    expect(short.reports()[0]?.samples[0]?.messages[0]).toContain('without 2 of the OrderItem');
    expect(short.reports()[0]?.samples[0]?.messages[0]).toContain('writes them and gives it');
  });

  it('settles a page when told to, and says of a run taken up what the part before it kept', () => {
    const org = target('order-1', 'line-1');
    const kept: Array<readonly [string, string]> = [];
    const journal = {
      rowNotIn: (row: string, parent: string) => void kept.push([row, parent]),
      rowsNotIn: () => kept,
    };
    const first = new ShortOfRows(org.of, journal);
    first.read('OrderItem', [line(1, 'order-1'), line(2, 'order-1'), line(3, 'order-1')]);
    first.settle();
    expect(kept).toEqual([
      ['line-2', 'order-1'],
      ['line-3', 'order-1'],
    ]);

    // Read again by the part that takes the run up: one refused again, counted once, one in.
    const second = new ShortOfRows(org.of, journal);
    second.read('OrderItem', [line(2, 'order-1'), line(3, 'order-1')]);
    org.add('line-3');
    second.gaveStatus('Order', 'order-1-in-target', 'Activated');

    expect(second.reports()[0]?.samples[0]?.messages[0]).toContain('without 1 of the OrderItem');
  });

  it('says nothing of an order that kept its draft, nor of an object whose status needs no rows', () => {
    const short = new ShortOfRows(target('order-1', 'contract-1').of);
    short.read('OrderItem', [line(1, 'order-1')]);
    short.read('Task', [{ Id: '00T000000000001', OrderId: 'order-1' }]);
    short.gaveStatus('Contract', 'contract-1-in-target', 'Activated');

    expect(short.reports()).toEqual([]);
  });

  it('names two and counts the others when there are more than three', () => {
    const orders = Array.from({ length: 5 }, (_, i) => `order-${i}`);
    const short = new ShortOfRows(target(...orders).of);
    short.read(
      'OrderItem',
      orders.map((order, i) => line(i, order)),
    );
    for (const order of orders) short.gaveStatus('Order', `${order}-in-target`, 'Activated');

    expect(short.reports()[0]?.samples.map(({ recordSummary }) => recordSummary)).toEqual([
      'Order order-0-in-target Status=Activated',
      'Order order-1-in-target Status=Activated',
      'Order (3 more)',
    ]);
    // What makes them whole is said of those named: a command line has no retry.
    expect(short.reports()[0]?.samples[2]?.messages).toEqual([
      'Given their status without all of their OrderItem records too: what makes those named whole ' +
        'does the same for these.',
    ]);
  });
});

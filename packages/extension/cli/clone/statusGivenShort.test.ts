import { describe, expect, it } from 'vitest';
import { ShortOfRows } from '../../src/modules/forge/stages/ShortOfRows.js';
import { statusGivenShortNotes } from './statusGivenShort.js';

/** The note a clone gives of `orders` orders, each activated short of its one product. */
function noteOf(orders: number) {
  const short = new ShortOfRows((id) => (id.startsWith('order-') ? `${id}-in-target` : undefined));
  const ids = Array.from({ length: orders }, (_, i) => `order-${i}`);
  short.read(
    'OrderItem',
    ids.map((order, i) => ({ Id: `line-${i}`, OrderId: order })),
  );
  for (const id of ids) short.gaveStatus('Order', `${id}-in-target`, 'Activated');
  return short.reports();
}

describe('statusGivenShortNotes', () => {
  it('counts the orders a clone activated short of a product, the ones it does not name included', () => {
    const said = (orders: number): string[] => statusGivenShortNotes(noteOf(orders));
    expect(said(1)).toEqual([
      'Order: 1 given its status without every OrderItem record it has in the source, which the ' +
        'org refused or the clone held back',
    ]);
    expect(said(5)).toEqual([
      'Order: 5 given their status without every OrderItem record they have in the source, which ' +
        'the org refused or the clone held back',
    ]);
  });

  it('names no id, and says nothing of another report', () => {
    expect(statusGivenShortNotes(noteOf(2)).join()).not.toContain('in-target');
    expect(statusGivenShortNotes(undefined)).toEqual([]);
    expect(
      statusGivenShortNotes([
        { objectApiName: 'OrderItem', failedCount: 1, samples: [] },
        {
          objectApiName: 'Contact',
          failedCount: 0,
          samples: [{ recordSummary: 'AccountId (2 records)', messages: ['Written with …'] }],
        },
        { objectApiName: 'Order', failedCount: 0, samples: ['not a sample'] },
      ]),
    ).toEqual([]);
  });
});

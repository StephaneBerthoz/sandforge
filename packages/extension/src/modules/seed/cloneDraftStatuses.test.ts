import { describe, it, expect, vi } from 'vitest';
import { CloneDraftStatuses, startsAsDraft } from './cloneDraftStatuses.js';

const STATUSES = [
  { ApiName: 'Draft', StatusCode: 'Draft' },
  { ApiName: 'Activated', StatusCode: 'Activated' },
];

/** A target that holds none of the source's records. */
const inNoTarget = (): undefined => undefined;

describe('startsAsDraft', () => {
  it('is an order or a contract, and nothing else', () => {
    expect(['Order', 'Contract', 'Account', 'Case'].filter(startsAsDraft)).toEqual([
      'Order',
      'Contract',
    ]);
  });
});

describe('CloneDraftStatuses', () => {
  it('puts the records past Draft at Draft, and answers the status each had', async () => {
    const query = vi.fn(async () => STATUSES);
    const drafts = new CloneDraftStatuses(query, inNoTarget);
    const payloads = [
      { Status: 'Activated' },
      { Status: 'Draft' },
      { Status: 'Unknown here' },
      { Status: null },
    ];

    expect(await drafts.startAsDrafts('Order', payloads)).toEqual([
      'Activated',
      undefined,
      undefined,
      undefined,
    ]);
    expect(payloads.map((payload) => payload.Status)).toEqual([
      'Draft',
      'Draft',
      'Unknown here',
      null,
    ]);
    await drafts.startAsDrafts('Order', [{ Status: 'Activated' }]);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('leaves the records of a target that cannot say its statuses, and of another object', async () => {
    const drafts = new CloneDraftStatuses(async () => {
      throw new Error('INVALID_TYPE');
    }, inNoTarget);
    const payloads = [{ Status: 'Activated' }];

    expect(await drafts.startAsDrafts('Order', payloads)).toEqual([]);
    expect(await drafts.startAsDrafts('Case', payloads)).toEqual([]);
    expect(payloads).toEqual([{ Status: 'Activated' }]);
  });

  it('gives the statuses back object by object in the order written, and says which it could not', async () => {
    const drafts = new CloneDraftStatuses(async () => STATUSES, inNoTarget);
    drafts.owe('Contract', '800a', 'Activated');
    drafts.owe('Order', '801a', 'Activated');
    drafts.owe('Order', '801b', 'Activated');
    const sent: string[] = [];

    const done = await drafts.giveBack(
      async (objectApiName, records) => {
        sent.push(`${objectApiName} ${records.map((r) => `${r.Id}=${r.Status}`).join(' ')}`);
        return records.map((record) =>
          record.Id === '801b'
            ? { success: false, errors: ['FAILED_ACTIVATION: no product'] }
            : { success: true, errors: [] },
        );
      },
      () => false,
    );

    expect(sent).toEqual(['Contract 800a=Activated', 'Order 801a=Activated 801b=Activated']);
    expect([...done.givenBack]).toEqual([
      ['Contract', ['800a']],
      ['Order', ['801a']],
    ]);
    expect([...done.leftDraft]).toEqual([
      ['Order', { records: 1, reasons: ['FAILED_ACTIVATION: no product'] }],
    ]);
  });

  it('says which orders got their status without a product that did not go in', async () => {
    const written = new Map([
      ['order-1', '801a'],
      ['order-2', '801b'],
      ['item-1', '802a'],
      ['item-3', '802c'],
    ]);
    const drafts = new CloneDraftStatuses(
      async () => STATUSES,
      (id) => written.get(id),
    );
    drafts.owe('Order', '801a', 'Activated');
    drafts.owe('Order', '801b', 'Activated');
    drafts.read('OrderItem', [
      { Id: 'item-1', OrderId: 'order-1' },
      { Id: 'item-2', OrderId: 'order-1' },
      { Id: 'item-3', OrderId: 'order-2' },
    ]);

    const { givenShort } = await drafts.giveBack(
      async (_object, records) => records.map(() => ({ success: true, errors: [] })),
      () => false,
    );

    expect([...givenShort]).toEqual([
      ['Order', { lacking: 'OrderItem', records: 1, named: [{ id: '801a', lacks: 1 }] }],
    ]);
  });

  it('sends nothing once the clone is cancelled, and counts what stays a draft', async () => {
    const drafts = new CloneDraftStatuses(async () => STATUSES, inNoTarget);
    drafts.owe('Order', '801a', 'Activated');
    const update = vi.fn();

    const done = await drafts.giveBack(update, () => true);

    expect(update).not.toHaveBeenCalled();
    expect([...done.leftDraft]).toEqual([['Order', { records: 1, reasons: [], cancelled: true }]]);
  });
});

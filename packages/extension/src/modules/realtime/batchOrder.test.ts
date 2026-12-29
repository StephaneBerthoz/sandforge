import { describe, expect, it, vi } from 'vitest';
import { batchOrder } from './batchOrder';

/** Objects whose deletions take others' records along, as a target says. */
const TAKES: Record<string, string[]> = {
  Account: ['Contact'],
  Lot__c: ['Parcel__c'],
  Parcel__c: ['Tree__c'],
  Ring__c: ['Loop__c'],
  Loop__c: ['Ring__c'],
};

const takenAlong = vi.fn(async (name: string) => new Set(TAKES[name]));

/** The parts of a batch in their order, each change written `Object -id`, `+id` created, `~id` updated. */
async function orderOf(...changes: string[]): Promise<string[]> {
  takenAlong.mockClear();
  const batch = changes.map((change) => {
    const [objectApiName, what] = change.split(' ');
    const changeType = { '-': 'DELETE', '+': 'CREATE', '~': 'UPDATE' }[what[0]] ?? '';
    return { objectApiName, changeType };
  });
  const order = await batchOrder(batch, [...batch.keys()], takenAlong);
  expect(order.flatMap(({ indexes }) => indexes).sort((a, b) => a - b)).toEqual([...batch.keys()]);
  return order.map(({ indexes }) => indexes.map((index) => changes[index]).join(', '));
}

describe('batchOrder', () => {
  it('writes the accounts before the contacts, and every other object as its changes came', async () => {
    expect(await orderOf('Lead ~1', 'Contact ~1', 'Case +1', 'Account +1', 'Lead ~2')).toEqual([
      'Lead ~1, Lead ~2',
      'Account +1',
      'Contact ~1',
      'Case +1',
    ]);
    expect(takenAlong).not.toHaveBeenCalled();
  });

  it('leaves a record to go with the one it hangs from, as far up as that goes', async () => {
    expect(await orderOf('Tree__c -1', 'Parcel__c -1', 'Case -1', 'Lot__c -1')).toEqual([
      'Case -1',
      'Lot__c -1',
      'Parcel__c -1',
      'Tree__c -1',
    ]);
    expect(await orderOf('Contact ~1', 'Contact -2', 'Account ~1', 'Account -2')).toEqual([
      'Account ~1',
      'Contact ~1',
      'Account -2',
      'Contact -2',
    ]);
  });

  it('moves a record to another parent before its old one goes', async () => {
    expect(await orderOf('Account ~1', 'Contact ~1', 'Account -2')).toEqual([
      'Account ~1',
      'Contact ~1',
      'Account -2',
    ]);
    expect(await orderOf('Lot__c ~1', 'Parcel__c ~1', 'Lot__c -2')).toEqual([
      'Lot__c ~1',
      'Parcel__c ~1',
      'Lot__c -2',
    ]);
    // Deleted among other changes, a detail keeps its place, and goes on its own.
    expect(await orderOf('Parcel__c -1', 'Parcel__c ~2', 'Lot__c -1')).toEqual([
      'Parcel__c -1, Parcel__c ~2',
      'Lot__c -1',
    ]);
  });

  it('keeps with its deletions the changes of an object that creates a record after them', async () => {
    // What hangs from the one created comes after it, and one of the same key after the one deleted.
    expect(await orderOf('Lot__c ~1', 'Lot__c -1', 'Parcel__c +1', 'Lot__c +2')).toEqual([
      'Lot__c ~1, Lot__c -1, Lot__c +2',
      'Parcel__c +1',
    ]);
  });

  it('deletes the contact of a person account with its account, among other contacts written', async () => {
    expect(await orderOf('Contact -1', 'Contact ~2', 'Account -1')).toEqual([
      'Account -1',
      'Contact -1, Contact ~2',
    ]);
  });

  it('keeps every change of the batch, those of objects that take each other along included', async () => {
    expect(await orderOf('Ring__c -1', 'Loop__c -1', 'Lead -1')).toEqual([
      'Lead -1',
      'Ring__c -1',
      'Loop__c -1',
    ]);
  });

  it('asks nothing of the target for a batch with no two objects to order', async () => {
    await orderOf('Lot__c -1', 'Lot__c -2');
    await orderOf('Lot__c ~1', 'Parcel__c -1');
    expect(takenAlong).not.toHaveBeenCalled();
  });

  it('orders only the changes to write', async () => {
    const batch = ['Lead', 'Case', 'Lead'].map((objectApiName) => ({
      objectApiName,
      changeType: 'UPDATE',
    }));
    expect(await batchOrder(batch, [0, 1], takenAlong)).toEqual([
      { objectApiName: 'Lead', indexes: [0] },
      { objectApiName: 'Case', indexes: [1] },
    ]);
  });
});

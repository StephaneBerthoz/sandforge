import { describe, expect, it, vi } from 'vitest';
import { deletionsAfterTheirParents, type BatchDeletions } from './batchOrder';

/** Objects whose deletions take others' records along, as a target says. */
const TAKES: Record<string, string[]> = {
  Lot__c: ['Parcel__c'],
  Parcel__c: ['Tree__c'],
  Ring__c: ['Loop__c'],
  Loop__c: ['Ring__c'],
};

/** The order of a batch of `deleted` objects, all their changes deletions, and of `mixed`, some of them. */
async function orderOf(
  names: string[],
  { mixed = [], none = [] }: { mixed?: string[]; none?: string[] } = {},
) {
  const deletions = {
    some: (name) => !none.includes(name),
    only: (name) => !none.includes(name) && !mixed.includes(name),
    takenAlong: vi.fn(async (name: string) => new Set(TAKES[name])),
  } satisfies BatchDeletions;
  const order = await deletionsAfterTheirParents(
    names.map((name, at) => [name, at] as const),
    deletions,
  );
  return { order: order.map(([name]) => name), read: deletions.takenAlong };
}

describe('deletionsAfterTheirParents', () => {
  it('leaves a record to go with the one it hangs from, as far up as that goes', async () => {
    expect((await orderOf(['Tree__c', 'Parcel__c', 'Case', 'Lot__c'])).order).toEqual([
      'Case',
      'Lot__c',
      'Parcel__c',
      'Tree__c',
    ]);
  });

  it('keeps where they are an object with other changes, and one whose parents lose none', async () => {
    const names = ['Parcel__c', 'Lot__c'];
    expect((await orderOf(names, { mixed: ['Parcel__c'] })).order).toEqual(names);
    expect((await orderOf(names, { none: ['Lot__c'] })).order).toEqual(names);
    // The parent's other changes hold nothing back.
    expect((await orderOf(names, { mixed: ['Lot__c'] })).order).toEqual(['Lot__c', 'Parcel__c']);
  });

  it('keeps every object of the batch, those that take each other along included', async () => {
    expect((await orderOf(['Ring__c', 'Loop__c', 'Lead'])).order).toEqual([
      'Lead',
      'Ring__c',
      'Loop__c',
    ]);
  });

  it('reads nothing of a batch with no pair to look for', async () => {
    const { read } = await orderOf(['Lot__c', 'Lead'], { none: ['Lot__c', 'Lead'] });
    expect(read).not.toHaveBeenCalled();
    expect((await orderOf(['Lot__c'])).read).not.toHaveBeenCalled();
  });
});

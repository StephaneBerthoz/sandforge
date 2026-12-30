import { describe, expect, it } from 'vitest';
import { cpuTimer } from '../../test/cpuTime.js';
import { addHeldByRefused, heldByRefusedOf, heldForRefusals } from './heldByRefusals.js';

const held = (of: Record<string, string[]>): Array<[string, ReadonlySet<string>]> =>
  Object.entries(of).map(([key, holders]) => [key, new Set(holders)]);

describe('heldForRefusals', () => {
  const refused = (objects: Record<string, string>) => (key: string) => objects[key];

  it('follows what a refused record holds from one record to the next', () => {
    const found = heldForRefusals(
      held({ item: ['order'], price: ['item'], product: ['price', 'item'], other: ['kept'] }),
      refused({ order: 'Order' }),
    );
    expect(Object.fromEntries([...found].map(([key, objects]) => [key, [...objects]]))).toEqual({
      item: ['Order'],
      price: ['Order'],
      product: ['Order'],
    });
  });

  it('names each refused object a record is kept for, and ends where records hold one another', () => {
    const found = heldForRefusals(
      held({ a: ['b', 'order'], b: ['a', 'case'] }),
      refused({ order: 'Order', case: 'Case' }),
    );
    expect([...(found.get('a') ?? [])].sort()).toEqual(['Case', 'Order']);
    expect([...(found.get('b') ?? [])].sort()).toEqual(['Case', 'Order']);
  });

  it('names nothing where what holds the records was not refused', () => {
    expect(heldForRefusals(held({ item: ['order'] }), refused({})).size).toBe(0);
    expect(heldForRefusals([['item', undefined]], refused({ item: 'Item' })).size).toBe(0);
  });

  it('follows two hundred thousand refused records of one object, in time that grows with their count', () => {
    const items = Array.from({ length: 200_000 }, (_, at): [string, ReadonlySet<string>] => [
      `item${at}`,
      new Set([`order${at}`]),
    ]);
    const worked = cpuTimer();

    const found = heldForRefusals(items, (key) => (key.startsWith('order') ? 'Order' : undefined));

    // Copied whole for each of them, the list of the refused took minutes.
    expect(worked()).toBeLessThan(20_000);
    expect(found.size).toBe(200_000);
    expect(found.get('item199999')).toEqual(new Set(['Order']));
  });
});

describe('heldByRefusedOf', () => {
  const refusals = new Map([
    ['item', new Set(['Order'])],
    ['price', new Set(['Order', 'Case'])],
  ]);

  it('counts the records kept for a refusal, and names the objects refused once', () => {
    expect(heldByRefusedOf(['item', 'price', 'free'], refusals)).toEqual({
      heldByRefused: 2,
      refusedHolders: ['Order', 'Case'],
    });
  });

  it('says nothing of an object none of whose records is', () => {
    expect(heldByRefusedOf(['free'], refusals)).toEqual({});
  });

  it('follows two hundred thousand records without a stack to outgrow', () => {
    const many = Array.from({ length: 200_000 }, (_, at): [string, ReadonlySet<string>] => [
      `k${at + 1}`,
      new Set([`k${at}`]),
    ]);
    const found = heldForRefusals(many, (key) => (key === 'k0' ? 'Order' : undefined));
    expect(found.size).toBe(200_000);
  });
});

describe('addHeldByRefused', () => {
  it('sums what two results of an object keep for a refusal, each refused object named once', () => {
    const into = { keptDependents: 3, heldByRefused: 2, refusedHolders: ['Order'] };
    addHeldByRefused(into, { heldByRefused: 1, refusedHolders: ['Order', 'Case'] });
    expect(into).toEqual({
      keptDependents: 3,
      heldByRefused: 3,
      refusedHolders: ['Order', 'Case'],
    });
  });

  it('takes what the second says where the first says nothing, and says nothing where neither does', () => {
    const into: Parameters<typeof addHeldByRefused>[0] = { keptDependents: 0 };
    addHeldByRefused(into, {});
    expect(into).toEqual({ keptDependents: 0 });
    addHeldByRefused(into, { heldByRefused: 1, refusedHolders: ['Order'] });
    expect(into).toEqual({ keptDependents: 0, heldByRefused: 1, refusedHolders: ['Order'] });
  });

  it('counts a record kept, then sent again and gone, in neither', () => {
    const into = { keptDependents: 0, heldByRefused: 2, refusedHolders: ['Order'] };
    addHeldByRefused(into, {});
    expect(into).toEqual({ keptDependents: 0 });
  });
});

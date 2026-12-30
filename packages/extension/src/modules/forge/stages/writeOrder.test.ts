import { describe, expect, it, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import type { FieldInfo } from '../ForgeExecutor.js';
import { singlePassOrder, writeOrderByFields, type OrderedRun } from './writeOrder.js';

const lookup = (name: string, parent: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  isReference: true,
  referenceTo: [parent],
  nillable: true,
  ...more,
});
const required = { nillable: false } as const;

/** A graph of `names`, in that order, with no edge of its own. */
const graphOf = (...names: string[]): ForgeGraph =>
  ({
    nodes: names.map((objectApiName) => ({ objectApiName, included: true, level: 0 })),
    edges: [],
  }) as unknown as ForgeGraph;
const namesOf = (nodes: readonly ForgeGraphNode[]): string[] => nodes.map((n) => n.objectApiName);

/** An account that names its main contact, which names its account. */
const SOURCE: Record<string, FieldInfo[]> = {
  Account: [lookup('Main__c', 'Contact')],
  Contact: [lookup('AccountId', 'Account')],
};
const TARGET: Record<string, FieldInfo[]> = {
  ...SOURCE,
  Account: [lookup('Main__c', 'Contact', required)],
};

const runOf = (over: Partial<OrderedRun> = {}): OrderedRun => ({
  source: (name) => Promise.resolve(SOURCE[name] ?? []),
  target: (name) => Promise.resolve(TARGET[name] ?? []),
  writes: () => true,
  renamed: () => undefined,
  stopped: () => false,
  ...over,
});

describe('writeOrderByFields', () => {
  it('writes first what a row may not go without, whichever the graph names first', () => {
    const fields = new Map([
      ['Account', TARGET['Account'] ?? []],
      ['Contact', SOURCE['Contact'] ?? []],
    ]);

    expect(namesOf(writeOrderByFields(graphOf('Account', 'Contact'), fields))).toEqual([
      'Contact',
      'Account',
    ]);
  });

  it('writes the prices before the lines that point at them, and what an order asks after them', () => {
    const fields = new Map([
      ['OrderItem', [lookup('PricebookEntryId', 'PricebookEntry')]],
      ['PricebookEntry', [lookup('Product2Id', 'Product2')]],
    ]);

    const order = namesOf(
      writeOrderByFields(graphOf('OrderItem', 'PricebookEntry', 'Product2'), fields),
    );

    expect(order).toEqual(['Product2', 'PricebookEntry', 'OrderItem']);
  });
});

describe('singlePassOrder', () => {
  it('writes the contacts first where the target alone requires the lookup of the account', async () => {
    const graph = graphOf('Account', 'Contact');

    expect(namesOf(await singlePassOrder(graph, runOf()))).toEqual(['Contact', 'Account']);
    // Of an object the target takes no record of, the source's word stands.
    expect(namesOf(await singlePassOrder(graph, runOf({ writes: () => false })))).toEqual([
      'Account',
      'Contact',
    ]);
  });

  it('asks the target of an object only where it may require more, and orders one whose describe fails as it stands', async () => {
    const target = vi.fn<OrderedRun['target']>(() => Promise.reject(new Error('INVALID_TYPE')));
    const graph = graphOf('Account', 'Contact', 'Lead');

    expect(namesOf(await singlePassOrder(graph, runOf({ target })))).toEqual([
      'Account',
      'Contact',
      'Lead',
    ]);
    expect(target.mock.calls.map(([name]) => name)).toEqual(['Account', 'Contact']);
  });

  it('describes nothing more once the run is stopped', async () => {
    const source = vi.fn<OrderedRun['source']>(() => Promise.resolve([]));

    await singlePassOrder(graphOf('Account'), runOf({ source, stopped: () => true }));

    expect(source).not.toHaveBeenCalled();
  });
});

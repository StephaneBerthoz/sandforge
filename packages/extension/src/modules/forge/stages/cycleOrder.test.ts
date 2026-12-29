import { describe, expect, it } from 'vitest';
import {
  CYCLE_WEIGHED_WHOLE,
  costOfOrder,
  stronglyConnected,
  withCyclesWeighed,
  type WeighedLookup,
} from './cycleOrder.js';

const lookup = (
  child: string,
  parent: string,
  left: WeighedLookup['left'] = 'filled',
): WeighedLookup => ({ child, parent, left });

/** Every order of `names`. */
function everyOrder(names: readonly string[]): string[][] {
  if (names.length < 2) return [[...names]];
  return names.flatMap((name, i) =>
    everyOrder([...names.slice(0, i), ...names.slice(i + 1)]).map((rest) => [name, ...rest]),
  );
}

/** Numbers between 0 and 1 that come out the same at each run. */
function drawn(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

describe('costOfOrder', () => {
  it('counts one lookup only an insert sets above all those the second pass fills in, and a required one above both', () => {
    const lookups = [
      lookup('B', 'A', 'required'),
      lookup('A', 'B', 'insertOnly'),
      lookup('A', 'C'),
      lookup('A', 'D'),
      lookup('B', 'C'),
    ];

    // Loses the insert-only lookup of A and nothing else.
    const insertOnlyLost = costOfOrder(['C', 'D', 'A', 'B'], lookups);
    // Loses the required one of B, and nothing else.
    const requiredLost = costOfOrder(['C', 'D', 'B', 'A'], lookups);
    // Loses the three the second pass fills in, and the insert-only one.
    const mostLost = costOfOrder(['A', 'B', 'C', 'D'], lookups);

    expect(insertOnlyLost).toBeGreaterThan(3);
    expect(mostLost).toBe(insertOnlyLost + 3);
    expect(requiredLost).toBeGreaterThan(mostLost);
  });
});

describe('withCyclesWeighed', () => {
  it('leaves an order no other beats as it came', () => {
    const lookups = [lookup('Contact', 'Account'), lookup('Account', 'Contact')];

    expect(withCyclesWeighed(['Contact', 'Account'], lookups)).toEqual(['Contact', 'Account']);
    expect(withCyclesWeighed(['Account', 'Contact'], lookups)).toEqual(['Account', 'Contact']);
  });

  it('writes what hangs from a cycle after it, and what it hangs from before', () => {
    const lookups = [
      lookup('A', 'B'),
      lookup('B', 'A'),
      lookup('Child', 'B'),
      lookup('A', 'Parent'),
    ];

    expect(withCyclesWeighed(['Child', 'A', 'B', 'Parent'], lookups)).toEqual([
      'Parent',
      'A',
      'B',
      'Child',
    ]);
  });

  it('finds an order as cheap as the cheapest of every order, on 400 graphs of up to six objects', () => {
    const next = drawn(11);
    for (let graph = 0; graph < 400; graph++) {
      const names = ['A', 'B', 'C', 'D', 'E', 'F'].slice(0, 3 + Math.floor(next() * 4));
      const lookups: WeighedLookup[] = [];
      for (const child of names) {
        for (const parent of names) {
          if (child === parent || next() > 0.35) continue;
          const kind = next();
          lookups.push(
            lookup(child, parent, kind < 0.15 ? 'required' : kind < 0.4 ? 'insertOnly' : 'filled'),
          );
        }
      }

      const order = withCyclesWeighed(names, lookups);

      expect([...order].sort()).toEqual(names);
      expect(costOfOrder(order, lookups)).toBe(
        Math.min(...everyOrder(names).map((each) => costOfOrder(each, lookups))),
      );
    }
  });

  it('keeps the order of a cycle of more objects than it weighs', () => {
    const names = Array.from({ length: CYCLE_WEIGHED_WHOLE + 1 }, (_, i) => `Object${i}__c`);
    // Each points at the next: the order given leaves all but one behind.
    const ring = names.map((name, i) => lookup(name, names[(i + 1) % names.length]));

    expect(withCyclesWeighed(names, ring)).toEqual(names);
    expect(withCyclesWeighed(names.slice(0, -1), ring.slice(0, -1))).toEqual(
      names.slice(0, -1).reverse(),
    );
  });
});

describe('stronglyConnected', () => {
  it('gives each cycle as one group, found after every group it points at', () => {
    const edge = (sourceObject: string, targetObject: string) => ({ sourceObject, targetObject });

    const groups = stronglyConnected(
      ['A', 'B', 'C'],
      [edge('A', 'B'), edge('B', 'A'), edge('B', 'C')],
    );

    expect(groups.map((group) => [...group].sort())).toEqual([['C'], ['A', 'B']]);
  });
});

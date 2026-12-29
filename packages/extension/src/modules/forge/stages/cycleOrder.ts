/**
 * The order the objects of a cycle are written in: the one that leaves the
 * fewest lookups pointing at a record written later.
 *
 * Which lookup a cycle gives up is not all the same. One the row cannot be
 * written without takes the row down; one only an insert sets stays empty for
 * good, since the second pass fills in the others by an update; the others
 * cost one update each.
 */

import type { ForgeGraphEdge } from '@sandforge/shared';

/**
 * The most objects of a cycle whose every order is weighed. An order is built
 * from the sets of objects already written, 4 096 of them for twelve objects,
 * not from the 479 million orders those sets stand for.
 */
export const CYCLE_WEIGHED_WHOLE = 12;

/** A lookup between two objects the run writes: what a write of the child before its parent costs. */
export interface WeighedLookup {
  /** The object the lookup points at. */
  readonly parent: string;
  /** The object that holds it. */
  readonly child: string;
  /**
   * What becomes of it when the child goes first: the row is refused
   * (`required`), the lookup stays empty (`insertOnly`), or the second pass
   * fills it in (`filled`).
   */
  readonly left: 'required' | 'insertOnly' | 'filled';
}

/**
 * What the lookups an order leaves behind cost, as one number: a required one
 * more than every lookup of the other two kinds, one only an insert sets more
 * than every lookup the second pass fills in.
 */
function weightsOf(
  lookups: readonly WeighedLookup[],
): Readonly<Record<WeighedLookup['left'], number>> {
  const filled = lookups.filter((lookup) => lookup.left === 'filled').length;
  const insertOnly = lookups.filter((lookup) => lookup.left === 'insertOnly').length;
  return { filled: 1, insertOnly: filled + 1, required: (insertOnly + 1) * (filled + 1) };
}

/** What `order` costs: each lookup whose child it writes before the parent, weighed. */
export function costOfOrder(order: readonly string[], lookups: readonly WeighedLookup[]): number {
  const at = new Map(order.map((name, index) => [name, index]));
  const weights = weightsOf(lookups);
  let cost = 0;
  for (const { parent, child, left } of lookups) {
    if ((at.get(child) ?? 0) < (at.get(parent) ?? 0)) cost += weights[left];
  }
  return cost;
}

/**
 * The cheapest order of the members of one cycle, every order of them
 * weighed; among orders that cost the same, the one closest to the order they
 * are given in.
 *
 * What is left to pay depends on the objects written so far and not on the
 * order they went in, so it is worked out once per set of them.
 */
function cheapestOrder(
  members: readonly string[],
  lookups: readonly WeighedLookup[],
  weights: ReturnType<typeof weightsOf>,
): string[] {
  const at = new Map(members.map((name, index) => [name, index]));
  /** For each member, its parents of the cycle and what each costs it when it goes first. */
  const parents = members.map((): Array<readonly [bit: number, weight: number]> => []);
  for (const { parent, child, left } of lookups) {
    const from = at.get(parent);
    const to = at.get(child);
    if (from === undefined || to === undefined || from === to) continue;
    parents[to].push([1 << from, weights[left]]);
  }
  const costOfNext = (written: number, next: number): number => {
    let cost = 0;
    for (const [bit, weight] of parents[next]) if ((written & bit) === 0) cost += weight;
    return cost;
  };
  const every = (1 << members.length) - 1;
  const stillToPay = new Array<number>(every + 1).fill(0);
  const throughNext = (written: number, next: number): number =>
    costOfNext(written, next) + stillToPay[written | (1 << next)];
  for (let written = every - 1; written >= 0; written--) {
    let least = Infinity;
    for (let next = 0; next < members.length; next++) {
      if ((written & (1 << next)) === 0) least = Math.min(least, throughNext(written, next));
    }
    stillToPay[written] = least;
  }
  const order: string[] = [];
  let written = 0;
  while (written !== every) {
    const next = members.findIndex(
      (_, index) =>
        (written & (1 << index)) === 0 && throughNext(written, index) === stillToPay[written],
    );
    order.push(members[next]);
    written |= 1 << next;
  }
  return order;
}

/**
 * `order` with every lookup between two cycles honored and each cycle of up to
 * {@link CYCLE_WEIGHED_WHOLE} objects written in its cheapest order. A larger
 * cycle keeps the order it came in. It never costs more than `order` does.
 *
 * @param order - The objects, in an order that already serves.
 * @param lookups - The lookups between them.
 */
export function withCyclesWeighed(
  order: readonly string[],
  lookups: readonly WeighedLookup[],
): string[] {
  const at = new Map(order.map((name, index) => [name, index]));
  const between = lookups.filter(
    ({ parent, child }) => parent !== child && at.has(parent) && at.has(child),
  );
  const weights = weightsOf(between);
  const cycles = stronglyConnected(
    order,
    between.map(({ parent, child }) => ({ sourceObject: parent, targetObject: child })),
  ).map((members) => [...members].sort((a, b) => (at.get(a) ?? 0) - (at.get(b) ?? 0)));
  const cycleOf = new Map(cycles.flatMap((members, i) => members.map((name) => [name, i])));
  const waits = cycles.map(() => new Set<number>());
  const inside = cycles.map((): WeighedLookup[] => []);
  for (const lookup of between) {
    const from = cycleOf.get(lookup.parent) ?? 0;
    const to = cycleOf.get(lookup.child) ?? 0;
    if (from === to) inside[to].push(lookup);
    else waits[to].add(from);
  }
  const written: string[] = [];
  const left = new Set(cycles.keys());
  while (left.size > 0) {
    // The first in the order given among those whose parents are written: one
    // always is, since what lies between the cycles is no cycle.
    let next: number | undefined;
    for (const i of left) {
      if ([...waits[i]].some((parent) => left.has(parent))) continue;
      if (next === undefined || (at.get(cycles[i][0]) ?? 0) < (at.get(cycles[next][0]) ?? 0)) {
        next = i;
      }
    }
    if (next === undefined) break;
    left.delete(next);
    const members = cycles[next];
    written.push(
      ...(members.length > 1 && members.length <= CYCLE_WEIGHED_WHOLE
        ? cheapestOrder(members, inside[next], weights)
        : members),
    );
  }
  return written;
}

/**
 * The strongly connected components of `names` under `edges` (Tarjan), an
 * object alone in its own when it is in no cycle, each found after every
 * component it points at.
 *
 * Iterative: the recursive form blew the call stack at >10K-node depth on
 * forged graphs (nodes are bounded server-side now, but this is
 * defense-in-depth — 50 is the realistic cap, but the algorithm shouldn't be
 * one-edge-away from RangeError on any input). An explicit "frame" array
 * simulates the recursion: each frame remembers (node v, edge iterator index
 * i); on the way down child frames are pushed, on the way up lowLink is
 * propagated and components are emitted. Equivalent to the recursive form,
 * O(V+E). A clone of the whole org levels its nodes by it too
 * (`WholeOrgDiscovery`), up to two thousand objects deep in the worst case.
 */
export function stronglyConnected(
  names: readonly string[],
  edges: ReadonlyArray<Pick<ForgeGraphEdge, 'sourceObject' | 'targetObject'>>,
): string[][] {
  const adj = new Map<string, string[]>();
  for (const name of names) adj.set(name, []);
  for (const edge of edges) adj.get(edge.sourceObject)?.push(edge.targetObject);

  let index = 0;
  const nodeIndex = new Map<string, number>();
  const lowLink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const components: string[][] = [];

  interface Frame {
    v: string;
    neighbors: string[];
    i: number;
  }

  const strongConnect = (root: string): void => {
    const callStack: Frame[] = [];
    nodeIndex.set(root, index);
    lowLink.set(root, index);
    index++;
    stack.push(root);
    onStack.add(root);
    callStack.push({ v: root, neighbors: adj.get(root) ?? [], i: 0 });

    while (callStack.length > 0) {
      const frame = callStack[callStack.length - 1];
      if (frame.i < frame.neighbors.length) {
        const w = frame.neighbors[frame.i++];
        if (!nodeIndex.has(w)) {
          // Recurse: push child frame, continue loop.
          nodeIndex.set(w, index);
          lowLink.set(w, index);
          index++;
          stack.push(w);
          onStack.add(w);
          callStack.push({ v: w, neighbors: adj.get(w) ?? [], i: 0 });
        } else if (onStack.has(w)) {
          lowLink.set(frame.v, Math.min(lowLink.get(frame.v)!, nodeIndex.get(w)!));
        }
        continue;
      }
      // All neighbors visited — pop this frame.
      const v = frame.v;
      callStack.pop();
      // Propagate lowLink to parent frame (matches the recursive
      // `lowLink[v] = min(lowLink[v], lowLink[w])` after recursion).
      const parent = callStack[callStack.length - 1];
      if (parent) {
        lowLink.set(parent.v, Math.min(lowLink.get(parent.v)!, lowLink.get(v)!));
      }
      // Emit the component rooted at v.
      if (lowLink.get(v) === nodeIndex.get(v)) {
        const component: string[] = [];
        let w: string;
        do {
          w = stack.pop()!;
          onStack.delete(w);
          component.push(w);
        } while (w !== v);
        components.push(component);
      }
    }
  };

  for (const name of names) {
    if (!nodeIndex.has(name)) strongConnect(name);
  }
  return components;
}

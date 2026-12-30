/**
 * The order a plan shows its objects in: the one its run writes them in.
 *
 * The objects of a cycle share one wave, and the graph names them in the
 * order of the alphabet. The run orders them by what a record cannot be
 * written without, the target's own requirements included: a lookup optional
 * in the source and required in the target sends the contacts before the
 * accounts. A plan that listed them by the source alone told the other order,
 * so both read the same rule here (`wavesInWriteOrder`).
 */

import type { AutopilotGraph, CycleResolution, ExecutionPlan } from '@sandforge/shared';
import {
  waveGroupsOf,
  wavesInWriteOrder,
  type DescribedLookupsOf,
} from '../../core/common/insertionOrder.js';
import type { DescribedLookup } from '../../core/metadata/describedLookups.js';

/** Reads an object's lookups as the target describes them. */
export type DescribeLookups = (objectApiName: string) => Promise<readonly DescribedLookup[]>;

/**
 * What the target says of the lookups of the objects that point at each other
 * in a graph: the only ones whose order hangs on it, so the only ones it is
 * asked about. One it would not describe is ordered as the source describes
 * it, as the run orders it.
 *
 * @param describe - The target's describe; absent, every cycle goes by the source.
 */
export async function lookupsOfCycles(
  graph: Pick<AutopilotGraph, 'nodes' | 'edges'>,
  describe: DescribeLookups | undefined,
): Promise<DescribedLookupsOf> {
  const { groups } = waveGroupsOf(
    graph.nodes.map((node) => node.objectApiName),
    graph.edges,
  );
  const described = new Map<string, readonly DescribedLookup[] | null>();
  if (describe) {
    for (const name of groups.filter((group) => group.length > 1).flat()) {
      described.set(name, await describe(name).catch(() => null));
    }
  }
  return (objectApiName) => described.get(objectApiName);
}

/** How two objects that point at each other are written, the first without its lookup at the second. */
export function twoPassesOf(first: string, second: string): string {
  return `Insert ${first} without ${second} lookup, insert ${second} with ${first} lookup, update ${first}`;
}

/** A cycle's resolution, its two objects told in the order the run writes them. */
function resolutionInOrder(
  resolution: CycleResolution,
  placeOf: ReadonlyMap<string, number>,
): CycleResolution {
  if (resolution.objects.length < 2) return resolution;
  const objects = [...resolution.objects].sort(
    (a, b) => (placeOf.get(a) ?? 0) - (placeOf.get(b) ?? 0),
  );
  const [first, second] = objects;
  return {
    ...resolution,
    objects,
    ...(resolution.strategy === 'nullable_lookup'
      ? { description: twoPassesOf(first, second) }
      : {}),
  };
}

/**
 * The plan with the objects of each wave in the order its run writes them,
 * and its cycles told in that order.
 *
 * @param edges - The lookups of the graph the plan was made from.
 * @param lookupsOf - What the target says of them ({@link lookupsOfCycles}).
 */
export function planInWriteOrder(
  plan: ExecutionPlan,
  edges: AutopilotGraph['edges'],
  lookupsOf: DescribedLookupsOf,
): ExecutionPlan {
  const ordered = wavesInWriteOrder(
    plan.waves.map((wave) => wave.objects),
    edges,
    lookupsOf,
  );
  const placeOf = new Map(ordered.flat().map((name, place) => [name, place]));
  return {
    ...plan,
    waves: plan.waves.map((wave, index) => ({ ...wave, objects: ordered[index] })),
    cycleResolutions: plan.cycleResolutions.map((cycle) => resolutionInOrder(cycle, placeOf)),
  };
}

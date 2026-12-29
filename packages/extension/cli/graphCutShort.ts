/**
 * What a command line says of a graph discovery cut short, and of which limit
 * did: its cap, on the objects holding records, or the most objects it
 * examines at that cap, empty ones included. Raising the cap raises both.
 */

/** What a tool that clones says of its `maxNodes`. */
export const MAX_NODES_SAID =
  'How many objects holding records discovery may reach (default 50). It examines four times as ' +
  'many at most, empty ones included: raising this raises both.';

/** How far a discovery went, as its graph or a dataset's coverage says it. */
export interface GraphReach {
  truncated?: boolean;
  /** The objects examined when that is the limit met (`ForgeGraph.examined`). */
  examined?: number;
}

/**
 * The limit a graph cut short met, after "cut", "stopped" or "TRUNCATED": the
 * line that says how far discovery reached names its cap beside it, and read
 * "26 objects at a cap of 50 (TRUNCATED)" of a walk its empty tables stopped.
 */
export function limitMet({ examined }: GraphReach): string {
  return examined === undefined
    ? 'at its cap'
    : `at the ${examined} objects it had examined, empty ones included, the most for this cap`;
}

/** The mark at the end of the graph's line; nothing of a graph walked whole. */
export function cutShortMark(graph: GraphReach): string {
  if (graph.truncated !== true) return '';
  return graph.examined === undefined ? ' (TRUNCATED)' : ` (TRUNCATED) ${limitMet(graph)}`;
}

/** What to do about it, under a list of the objects reached. */
export function cutShortAdvice(graph: GraphReach): string {
  return (
    `The graph was truncated: discovery stopped ${limitMet(graph)}, before it had walked ` +
    'everything. Raise --max-nodes if an object you need is missing.'
  );
}

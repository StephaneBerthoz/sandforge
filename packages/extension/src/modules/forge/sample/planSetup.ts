/**
 * What the plan of a sample of the whole org is held to by the run that writes
 * it: the choices it was drawn for, and none of what its source held that day.
 *
 * The fingerprint of a run takes the objects discovery found and the lookups
 * between them (`forgeRunFingerprint`). Of the whole org those are the tables
 * that hold records: one emptied or filled anywhere in the source between a
 * simulation and its run refused the plan as drawn for other flags, filters or
 * objects, none of which had changed. A plan holds ids: one gone since is
 * counted gone, and a table filled since has none in it and is not read.
 */
import type { ForgeGraph, WholeOrgSample } from '@sandforge/shared';
import { forgeRunFingerprint } from '../runFingerprint.js';

type Graph = Pick<ForgeGraph, 'nodes' | 'leftOut'>;
type Drawn = Pick<WholeOrgSample, 'objects' | 'whole' | 'dropped' | 'noRecordDrawn'>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const namesOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((name): name is string => typeof name === 'string') : [];

/**
 * The fingerprint a plan is kept under: that of the run's setup, with the
 * objects it leaves out by name, on the graph or in the setup, whichever says
 * it and whether or not they hold a record. Not which fields are anonymized:
 * they choose no record.
 */
export function planFingerprintOf(graph: ForgeGraph, setup: Record<string, unknown>): string {
  const config = isRecord(setup['config']) ? setup['config'] : undefined;
  const leftOut = new Set([
    ...namesOf(setup['excludedObjects']),
    ...namesOf(config?.['excludedObjects']),
    ...graph.nodes.flatMap((node) => (node.leftOutByUser === true ? [node.objectApiName] : [])),
  ]);
  return forgeRunFingerprint(
    { ...graph, nodes: [], edges: [] },
    {
      ...setup,
      ...(config ? { config: { ...config, excludedObjects: undefined } } : {}),
      excludedObjects: [...leftOut].map((name) => name.toLowerCase()).sort(),
    },
  );
}

/**
 * The fingerprints the plan of a setup may be kept under: its own, and the one
 * a version before 1.96.0 gave it, of the graph as it is found now.
 */
export function planFingerprintsOf(
  graph: ForgeGraph,
  setup: Record<string, unknown>,
): readonly [string, string] {
  return [planFingerprintOf(graph, setup), forgeRunFingerprint(graph, setup)];
}

/** What of a plan the graph of the run that writes it holds no more, or did not hold. */
export interface PlanInTheGraph {
  /** The objects of the plan whose table was counted empty since: their records are gone. */
  emptied: string[];
  /**
   * The objects of the plan the run cannot copy, for another reason than an
   * empty table, with the records the plan keeps of each.
   */
  notReached: Array<{ objectApiName: string; kept: number }>;
  /** The objects the run takes that held no record as the plan was drawn: it has none of them. */
  filled: string[];
}

/** {@link PlanInTheGraph} of what a plan drew, `sample`, and the graph of the run that takes it up. */
export function planInTheGraph(sample: Drawn, graph: Graph): PlanInTheGraph {
  const taken = new Set(graph.nodes.flatMap((n) => (n.included ? [n.objectApiName] : [])));
  const empty = new Set(
    (graph.leftOut ?? []).flatMap((o) => (o.reason === 'empty' ? [o.objectApiName] : [])),
  );
  const gone = sample.objects.filter(({ objectApiName }) => !taken.has(objectApiName));
  const known = new Set(
    [sample.objects, sample.whole, sample.dropped, sample.noRecordDrawn].flatMap((objects) =>
      objects.map(({ objectApiName }) => objectApiName),
    ),
  );
  return {
    emptied: gone.flatMap((o) => (empty.has(o.objectApiName) ? [o.objectApiName] : [])),
    notReached: gone.flatMap(({ objectApiName, kept }) =>
      empty.has(objectApiName) ? [] : [{ objectApiName, kept }],
    ),
    filled: [...taken].filter((name) => !known.has(name)),
  };
}

/** Whether every record of the plan is of an object the run copies, or of a table emptied since. */
export function holdsReachedAlone(sample: Drawn, graph: Graph): boolean {
  return planInTheGraph(sample, graph).notReached.length === 0;
}

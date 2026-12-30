/**
 * The objects a run meets once it reads: the products and prices its lines
 * name, a parent a record cannot be written without. No node of the graph
 * held them, so the org was not asked how it classifies their fields, and one
 * its admin alone classified as personal was written as the source holds it,
 * with nothing said.
 */

import {
  withForgeClassification,
  type ForgeClassificationResult,
  type ForgeGraph,
} from '@sandforge/shared';

import type { ForgeRunAnonymization } from './ForgeAnonymizer.js';
import { nodeTheRunAdds } from './nodeTheRunAdds.js';

/**
 * How the source org classifies the fields of the objects named; undefined
 * where the session reads none. It throws to stop the run, for an object the
 * org did not say it of that no one accepted: nothing was written yet.
 */
export type ClassifyMet = (
  objectApiNames: readonly string[],
) => Promise<ForgeClassificationResult | undefined>;

/**
 * What a run anonymizes, the objects it meets asked about as it does
 * (`ForgeRunAnonymization.meet`): each once, and none a node of `graph` that
 * goes in the run held, which was asked before it. A field the org designates
 * is anonymized as one a node names.
 *
 * @param graph - The graph the run executes.
 * @param anonymizationOf - What a run of a graph anonymizes (`runAnonymization`).
 * @param classifyMet - How the org classifies them; absent, none is asked about.
 */
export function anonymizingTheMet(
  graph: ForgeGraph,
  anonymizationOf: (graph: ForgeGraph) => ForgeRunAnonymization | undefined,
  classifyMet: ClassifyMet | undefined,
): ForgeRunAnonymization | undefined {
  const run = anonymizationOf(graph);
  if (!run || !classifyMet) return run;
  const asked = new Set(graph.nodes.flatMap((n) => (n.included ? [n.objectApiName] : [])));
  let known = graph;
  run.meet = async (objectApiNames) => {
    const met = [...new Set(objectApiNames)].filter((name) => !asked.has(name));
    if (met.length === 0) return;
    for (const name of met) asked.add(name);
    const read = await classifyMet(met);
    if (!read || read.objects.length === 0) return;
    const nodes = new Set(known.nodes.map((node) => node.objectApiName));
    const added = met.filter((name) => !nodes.has(name)).map((name) => nodeTheRunAdds(name, [], 0));
    known = withForgeClassification({ ...known, nodes: [...known.nodes, ...added] }, read, true);
    Object.assign(run, anonymizationOf(known));
  };
  return run;
}

/** The objects of the rows a run holds, once it has read them. */
export function objectsRead(
  read: Iterable<readonly [string, { readonly records: readonly unknown[] }]>,
): string[] {
  return [...read].flatMap(([name, { records }]) => (records.length > 0 ? [name] : []));
}

/** The objects a run is about to write, by what its gate is told: those of its rows, and of the parents it may copy for them. */
export function objectsWritten(
  told: ReadonlyArray<{
    readonly objectApiName: string;
    readonly rows: readonly unknown[];
    readonly counted?: { readonly rows: number };
    readonly mayFetch?: readonly string[];
  }>,
): string[] {
  return told.flatMap(({ objectApiName, rows, counted, mayFetch = [] }) =>
    (counted?.rows ?? rows.length) > 0 ? [objectApiName, ...mayFetch] : [],
  );
}

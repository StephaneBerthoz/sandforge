/**
 * The objects a run meets once it reads: the products and prices its lines
 * name, a parent a record cannot be written without. No node of the graph
 * held them, so the org was not asked how it classifies their fields, and one
 * its admin alone classified as personal was written as the source holds it,
 * with nothing said.
 */

import {
  forgeClassificationInMode,
  withForgeClassification,
  type ForgeClassificationRead,
  type ForgeClassificationResult,
  type ForgeExecutionResult,
  type ForgeGraph,
  type RunAnonymizationMode,
} from '@sandforge/shared';

import type { WriteConfirmation } from '../../core/precheck/ProductionGuard.js';
import type { ForgeRunAnonymization } from './ForgeAnonymizer.js';
import { nodeTheRunAdds } from './nodeTheRunAdds.js';

/**
 * How the source org classifies the fields of the objects named; undefined
 * where the session reads none. It throws to stop the run, for an object the
 * org did not say it of that no one accepted: nothing was written yet.
 */
export type ClassifyMet = (
  objectApiNames: readonly string[],
) => Promise<ClassificationOfTheMet | undefined>;

/** What the org said of them, and the fields of theirs the run was asked to leave as read, by object. */
export type ClassificationOfTheMet = ForgeClassificationResult & {
  asRead?: Readonly<Record<string, readonly string[]>>;
};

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
    const graphOfAll = { ...known, nodes: [...known.nodes, ...added] };
    known = withForgeClassification(graphOfAll, read, true, read.asRead);
    Object.assign(run, anonymizationOf(known));
  };
  return run;
}

/** What a run says it did not hear of the source org, in the question before its first write. */
type Asked = Pick<WriteConfirmation, 'classificationNotRead'>;

/**
 * The objects a run of the panel meets: those the org does not say the
 * classification of are asked about with the rest, in the one question before
 * its first write, and named in its result.
 */
export class ObjectsMetByARun {
  /** What the read sent, and what a result names of it: the fields it designates are anonymized. */
  private readonly said: ForgeClassificationRead = { requests: 0, refused: [] };
  /** The objects asked about: what a run it takes up said of them is said again. */
  private readonly asked = new Set<string>();

  /**
   * @param read - How the source org classifies the fields of the objects named.
   * @param mode - The run's mode, which says whether a checkbox is unticked.
   */
  constructor(
    private readonly read: (
      objectApiNames: readonly string[],
    ) => Promise<ForgeClassificationResult | undefined>,
    private readonly mode: RunAnonymizationMode | undefined,
  ) {}

  /** See `ForgeRunOptions.classifyMet`. */
  readonly classify: ClassifyMet = async (objectApiNames) => {
    const read = await this.read(objectApiNames);
    if (!read) return undefined;
    for (const name of objectApiNames) this.asked.add(name);
    const said = forgeClassificationInMode(read, this.mode);
    this.said.requests += said.requests;
    this.said.refused.push(...said.refused);
    if (said.hidden) (this.said.hidden ??= []).push(...said.hidden);
    if (said.copied) (this.said.copied ??= []).push(...said.copied);
    return said;
  };

  /** What the run asks before its first write, those the org did not say it of among them. */
  asking<A extends Asked>(ask: A | undefined): (A & Asked) | Asked | undefined {
    if (this.said.refused.length === 0) return ask;
    return {
      ...ask,
      classificationNotRead: [...this.ofOthers(ask?.classificationNotRead), ...this.said.refused],
    };
  }

  /** Of what was said, what is of an object not asked about here. */
  private ofOthers<T extends { objectApiName: string }>(said: readonly T[] = []): T[] {
    return said.filter(({ objectApiName }) => !this.asked.has(objectApiName));
  }

  /** The run's result, its graph saying of them what it says of its own objects. */
  inResult(result: ForgeExecutionResult): ForgeExecutionResult {
    const { requests, refused, hidden = [], copied = [] } = this.said;
    if (requests === 0) return result;
    const of = result.graph.classification;
    return {
      ...result,
      graph: {
        ...result.graph,
        classification: {
          ...of,
          requests: (of?.requests ?? 0) + requests,
          refused: [...this.ofOthers(of?.refused), ...refused],
          ...(hidden.length > 0 ? { hidden: [...this.ofOthers(of?.hidden), ...hidden] } : {}),
          ...(copied.length > 0 ? { copied: [...this.ofOthers(of?.copied), ...copied] } : {}),
        },
      },
    };
  }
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

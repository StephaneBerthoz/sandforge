/**
 * The personal fields of the graph Review shows, when no discovery of this run
 * named them: a starter template's graph, whose objects were never described,
 * and the graph of the last run, taken again with discovery skipped.
 */
import type {
  ForgeClassificationRead,
  ForgeClassificationResult,
  ForgeConfig,
  ForgeExecutionResult,
  ForgeGraph,
  ForgeGraphNode,
} from '@sandforge/shared';

/** Fields, by the object they are on. */
type FieldsByObject = Readonly<Record<string, readonly string[]>>;

/** Whether a node names a field for nothing but the source org's classification of it. */
function classifiedAlone(node: ForgeGraphNode, field: string): boolean {
  return node.orgClassified?.[field] !== undefined;
}

/** Whether a node names a personal field of its object that a read of the object gave. */
function namesPersonalFields(node: ForgeGraphNode): boolean {
  return node.piiFields.some((field) => !classifiedAlone(node, field));
}

/**
 * The last run's graph as the next run takes it: its objects and relations,
 * and none of its personal fields, which the extension reads again as it plans
 * the run.
 *
 * Those the graph named are the last run's: of another anonymization mode, of
 * a run that anonymized nothing and so selected none, of another source org,
 * or of before an admin added a field. A run that anonymized everything wrote
 * the fields the other mode had not named as the source holds them, and one
 * whose last run anonymized nothing replaced no field at all.
 *
 * An object says it has no field until then: read by nobody, its fields are
 * named by the run itself as it writes. Nor does it keep the failure of a run
 * before, which that read would take for a describe the org refused.
 */
export function graphToReadAgain(graph: ForgeGraph): ForgeGraph {
  const again: ForgeGraph = {
    ...graph,
    nodes: graph.nodes.map((node) => {
      const unread: ForgeGraphNode = {
        ...node,
        status: 'idle',
        fieldCount: 0,
        piiFields: [],
        anonymizeFields: [],
      };
      delete unread.piiFieldFacts;
      delete unread.orgClassified;
      delete unread.optOuts;
      return unread;
    }),
  };
  delete again.classification;
  delete again.leftAsChosen;
  return again;
}

/**
 * `graph`, the one on screen, with the personal fields the run that just
 * ended went by, where it says which it left. A run taken up from one an
 * earlier version kept had them read again as it began, and the screen still
 * held the graph of that one: a template saved from its results named no
 * field, or said that the person had left every one.
 */
export function withFieldsOfRun(
  graph: ForgeGraph | null,
  run: Pick<ForgeExecutionResult, 'graph'> | undefined,
): ForgeGraph | null {
  if (!graph || run?.graph?.leftAsChosen !== true) return graph;
  const { classification } = run.graph;
  const nodes = new Map(run.graph.nodes.map((node) => [node.objectApiName, node]));
  return {
    ...graph,
    ...(classification ? { classification } : {}),
    nodes: graph.nodes.map((node) => {
      const said = nodes.get(node.objectApiName);
      if (!said) return node;
      return {
        ...node,
        piiFields: [...said.piiFields],
        anonymizeFields: [...said.anonymizeFields],
        ...(said.piiFieldFacts ? { piiFieldFacts: said.piiFieldFacts } : {}),
        ...(said.orgClassified ? { orgClassified: said.orgClassified } : {}),
        ...(said.optOuts ? { optOuts: [...said.optOuts] } : {}),
      };
    }),
  };
}

/** The run whose graph the next one takes again, as the history keeps it. */
type LastRun = Pick<ForgeExecutionResult, 'config' | 'graph' | 'sourceOrgId'>;

/**
 * The personal fields the person took out of the last run's anonymization, by
 * object, for the run that takes its graph again to leave them as they are too;
 * none when that run says nothing of this one's: it anonymized nothing, in
 * another mode, or read another org.
 *
 * None either when it selected no field but those the org classifies, which
 * Review selects by itself: a version before 1.96.0 started such a run from the
 * graph of one that anonymized nothing, and nobody had taken a field out.
 */
export function leftAsReadBy(run: LastRun, config: ForgeConfig | null): Record<string, string[]> {
  return saysWhoLeft(run) && selectsForThis(run, config) ? notSelectedOn(run.graph) : {};
}

/**
 * The personal fields the last run left as they are and does not say who left,
 * by object: of one in the mode `everything` that a version before 1.96.0 kept,
 * a field may be one the list of a template saved in the other mode did not
 * hold. The run that takes its graph again anonymizes them, and Review names them.
 */
export function leftUnsaidBy(run: LastRun, config: ForgeConfig | null): Record<string, string[]> {
  return !saysWhoLeft(run) && selectsForThis(run, config) ? notSelectedOn(run.graph) : {};
}

/** Whether the fields a run left are those its person took out. */
function saysWhoLeft({ config, graph }: LastRun): boolean {
  return graph.leftAsChosen === true || config?.anonymizationMode !== 'everything';
}

/** Whether what a run selected says something of the run set up as `config`. */
function selectsForThis(run: LastRun, config: ForgeConfig | null): boolean {
  const before = run.config;
  if (!before?.anonymizePII || !config || run.sourceOrgId !== config.sourceOrgId) return false;
  return (
    (before.anonymizationMode ?? 'standard') === (config.anonymizationMode ?? 'standard') &&
    run.graph.nodes.some((node) =>
      node.anonymizeFields.some((field) => !classifiedAlone(node, field)),
    )
  );
}

/** The personal fields the nodes of `graph` name and do not select, by object. */
function notSelectedOn(graph: Pick<ForgeGraph, 'nodes'>): Record<string, string[]> {
  return Object.fromEntries(
    graph.nodes.flatMap((node): Array<[string, string[]]> => {
      const left = node.piiFields.filter((field) => !node.anonymizeFields.includes(field));
      return left.length > 0 ? [[node.objectApiName, left]] : [];
    }),
  );
}

/**
 * Where the read of the personal fields of a graph no discovery of this run
 * named stands: the extension reads them as it plans the run, and its answer
 * says which objects it could not read. Until it came, and of those objects,
 * a graph that names no personal field says nothing of them.
 */
export interface PersonalFieldsRead {
  /** The plan that brings them was asked for, and has not answered. */
  reading: boolean;
  /** The objects it could not read them of, once it answered. */
  notRead: readonly string[];
}

/**
 * The read once the plan answered: `notRead`, the objects its answer names.
 * One that failed names none: the objects it was to read then, those of an
 * earlier answer or all of the graph.
 */
export function personalFieldsReadAfter(
  before: PersonalFieldsRead,
  graph: Pick<ForgeGraph, 'nodes'> | null,
  notRead: readonly string[] | undefined,
): PersonalFieldsRead {
  if (notRead) return { reading: false, notRead: [...notRead] };
  const all = (graph?.nodes ?? []).map((node) => node.objectApiName);
  return { reading: false, notRead: before.notRead.length > 0 ? before.notRead : all };
}

/**
 * `graph` as the extension is to take it: an object whose personal fields are
 * still to be read says nothing of its fields.
 *
 * A simulation counts the fields of the objects it reads, and a node that
 * says how many it has reads as one that was described: asked to read its
 * personal fields again, the extension passed over it, and Review then said
 * that its records hold none.
 */
export function graphAsRead(
  graph: ForgeGraph,
  read: PersonalFieldsRead | null | undefined,
): ForgeGraph {
  if (!read) return graph;
  const unread = (node: ForgeGraphNode): boolean =>
    node.fieldCount > 0 &&
    !namesPersonalFields(node) &&
    (read.notRead.length > 0 ? read.notRead.includes(node.objectApiName) : read.reading);
  if (!graph.nodes.some(unread)) return graph;
  return {
    ...graph,
    nodes: graph.nodes.map((node) => (unread(node) ? { ...node, fieldCount: 0 } : node)),
  };
}

/** What Review says of a read of the personal fields. */
export interface PersonalFieldsReadSaid {
  reading: boolean;
  /** The objects the run writes whose personal fields could not be read. */
  notRead: string[];
  /**
   * On these, the fields the person had unticked for the last run, as
   * `Object.Field`: no node names them, and the run anonymizes those it
   * recognizes as it writes, these among them.
   */
  unticked: string[];
}

/**
 * What Review says of the read of the personal fields of `graph`, or null
 * once all of them are read, or of a graph a discovery named them on.
 *
 * @param left - The fields the last run left as they are (`leftAsReadBy`). One
 *   the node names, the source org classifying it, stays as it is all the same.
 */
export function personalFieldsReadSaid(
  read: PersonalFieldsRead | null | undefined,
  graph: Pick<ForgeGraph, 'nodes'> | null,
  left: FieldsByObject | null | undefined,
): PersonalFieldsReadSaid | null {
  if (!read || !graph) return null;
  const nodes = graph.nodes.filter((n) => n.included && read.notRead.includes(n.objectApiName));
  if (!read.reading && nodes.length === 0) return null;
  return {
    reading: read.reading,
    notRead: nodes.map((node) => node.objectApiName),
    unticked: nodes.flatMap(({ objectApiName, piiFields }) =>
      (left?.[objectApiName] ?? [])
        .filter((field) => !piiFields.includes(field))
        .map((field) => `${objectApiName}.${field}`),
    ),
  };
}

/** Of the personal fields discovery found, those a run that anonymizes takes and those it leaves. */
export interface PersonalFieldsPicked {
  /** The personal fields of the objects the run takes. */
  found: number;
  /** Of them, those it anonymizes. */
  anonymized: number;
  /** Those it writes as the source holds them, by object; none when it takes them all. */
  left: Array<{ objectApiName: string; fields: string[] }>;
}

/**
 * What a run that anonymizes does of the personal fields of `graph`: a
 * template, a preset or a field unticked in its object's details leaves some
 * as the source holds them, and the count of those found said nothing of it.
 *
 * @param excluded - The fields the run leaves out, by object: written by no
 *   row, they are not copied either.
 */
export function personalFieldsPicked(
  graph: Pick<ForgeGraph, 'nodes'> | null,
  excluded: FieldsByObject = {},
): PersonalFieldsPicked {
  const picked: PersonalFieldsPicked = { found: 0, anonymized: 0, left: [] };
  for (const node of graph?.nodes ?? []) {
    if (!node.included) continue;
    const anonymized = new Set(node.anonymizeFields);
    const out = new Set(excluded[node.objectApiName]);
    const fields = node.piiFields.filter((field) => !anonymized.has(field) && !out.has(field));
    picked.found += node.piiFields.length;
    picked.anonymized += node.piiFields.filter((field) => anonymized.has(field)).length;
    if (fields.length > 0) picked.left.push({ objectApiName: node.objectApiName, fields });
  }
  return picked;
}

/** How many fields `picked` leaves as the source holds them. */
export function personalFieldsLeft({ left }: PersonalFieldsPicked): number {
  return left.reduce((sum, { fields }) => sum + fields.length, 0);
}

/**
 * `graph` with the personal fields the extension read of its objects: those a
 * node did not name yet join it, selected when the run anonymizes, but for
 * those left as they are. What the page did of the node meanwhile stays, the
 * fields the source org classifies among it, whose read may answer first, and
 * how many fields a simulation counted.
 */
export function withPersonalFieldsRead(
  graph: ForgeGraph,
  read: ForgeGraph,
  anonymize: boolean,
  leftAsRead: FieldsByObject = {},
): ForgeGraph {
  const nodes = new Map(read.nodes.map((node) => [node.objectApiName, node]));
  return {
    ...graph,
    nodes: graph.nodes.map((node) => {
      const found = nodes.get(node.objectApiName);
      if (!found || namesPersonalFields(node)) return node;
      const added = found.piiFields.filter((field) => !node.piiFields.includes(field));
      if (added.length === 0 && found.fieldCount === 0 && !found.optOuts) return node;
      const left = new Set(leftAsRead[node.objectApiName]);
      return {
        ...node,
        fieldCount: node.fieldCount || found.fieldCount,
        piiFields: [...node.piiFields, ...added],
        ...(found.piiFieldFacts ? { piiFieldFacts: found.piiFieldFacts } : {}),
        ...(found.optOuts ? { optOuts: [...found.optOuts] } : {}),
        anonymizeFields: anonymize
          ? [...node.anonymizeFields, ...added.filter((field) => !left.has(field))]
          : node.anonymizeFields,
      };
    }),
  };
}

/**
 * `read` with what the reads of this graph's classification before it said:
 * an object put back in the run on Review is read after the others, and what
 * the row says of them stays. One a read had failed on, read since, is no
 * longer said not read.
 *
 * @param objects - The objects `read` is of.
 */
export function withClassificationBefore(
  before: ForgeClassificationRead | undefined,
  read: ForgeClassificationResult,
  objects?: readonly string[],
): ForgeClassificationResult {
  const readFor = objects ? [...(before?.readFor ?? []), ...objects] : undefined;
  return {
    ...read,
    ...(readFor ? { readFor } : {}),
    requests: read.requests + (before?.requests ?? 0),
    refused: [
      ...(before?.refused ?? []).filter((r) => !objects?.includes(r.objectApiName)),
      ...read.refused,
    ],
    hidden: [...(before?.hidden ?? []), ...(read.hidden ?? [])],
    copied: [...(before?.copied ?? []), ...(read.copied ?? [])],
  };
}

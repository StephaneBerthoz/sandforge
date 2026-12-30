/**
 * The personal fields of a run that takes another up, retried or resumed: read
 * again in the mode it is asked, and what the part already in the target wrote
 * of them as the source holds them.
 *
 * Until 1.96.0, a run could start from the graph of one that anonymized
 * nothing, or in another mode: it said it anonymized, and copied the fields
 * that graph did not name, or did not select. Taken up where it stopped, it
 * went on with the same graph, and the rest of its records went in the same way.
 */
import {
  forgeClassificationInMode,
  forgeFieldsChosen,
  forgeLineOfRuns,
  forgeRunCountsLeft,
  withForgeClassification,
  type ForgeClassificationResult,
  type ForgeConfig,
  type ForgeCopiedAsRead,
  type ForgeExecutionResult,
  type ForgeFieldsAnonymized,
  type ForgeGraph,
  type ForgeGraphNode,
} from '@sandforge/shared';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { WriteConfirmation } from '../../core/precheck/ProductionGuard.js';
import { logger } from '../../logger.js';
import { fieldsNamedOn } from './ForgeAnonymizer.js';

/** What the read of the personal fields asks of the source org. */
export interface PersonalFieldsReads {
  /** See `GraphDiscoveryService.readPersonalFields`. */
  readPersonalFields(
    graph: ForgeGraph,
    config: Pick<ForgeConfig, 'sourceOrgId' | 'anonymizePII' | 'anonymizationMode'>,
    signal?: AbortSignal,
    notRead?: (objectApiName: string) => void,
  ): Promise<ForgeGraph>;
  /** See `GraphDiscoveryService.readClassification`; none when the session cannot read it. */
  readClassification(
    sourceOrgId: string,
    objectApiNames: readonly string[],
    signal?: AbortSignal,
  ): Promise<ForgeClassificationResult | undefined>;
  /** See `fieldsEmptyIn`; absent when the session reads no record. */
  readFieldsEmpty?(
    sourceOrgId: string,
    objectApiName: string,
    fields: readonly string[],
    sourceIds: readonly string[],
  ): Promise<string[] | undefined>;
}

/** The most objects whose fields are looked at for a value, a request each: those the question names. */
const OBJECTS_LOOKED_AT = 12;

/** What a run says in its question of the run it takes up, and of what the org did not say. */
type SaidBeforeItWrites = Pick<WriteConfirmation, 'copiedAsReadBefore' | 'classificationNotRead'>;

/** What a run goes on with, once the one it takes up was looked at. */
export interface AnonymizationTakenUp {
  /** Its graph, with the personal fields it anonymizes. */
  graph: ForgeGraph;
  /**
   * The graph its setup is known by: as asked, of a run that takes another up,
   * the plans kept for that one being found by the setup it began with.
   */
  setUpWith: ForgeGraph;
  /** What the part already written holds of them as the source does: in its result. */
  copied?: ForgeCopiedAsRead;
  /** What it says and asks before it writes, when nobody was told of it yet. */
  ask?: SaidBeforeItWrites;
  /** The requests its read of the org's classification sent the source. */
  requests: number;
}

/** The runs a run that names `retryOf` takes up, the last first, as the history keeps them. */
export function runsTakenUp(
  retryOf: string | undefined,
  history: readonly ForgeExecutionResult[],
): ForgeExecutionResult[] {
  const last = history.find((run) => run.forgeId === retryOf);
  return forgeLineOfRuns(last, history).filter((run) => run !== undefined);
}

/**
 * Whether someone chose fields on `graph` ({@link forgeFieldsChosen}). A node
 * kept before it said what its object's describe did of each field is read
 * with what `read`, its object described again, says.
 */
function someoneChose(graph: Pick<ForgeGraph, 'nodes'>, read: Pick<ForgeGraph, 'nodes'>): boolean {
  const facts = new Map(read.nodes.map((node) => [node.objectApiName, node.piiFieldFacts]));
  return forgeFieldsChosen(
    graph.nodes.map((node) => {
      const piiFieldFacts = node.piiFieldFacts ?? facts.get(node.objectApiName);
      return piiFieldFacts ? { ...node, piiFieldFacts } : node;
    }),
  );
}

/** `node` with nothing said of its object's fields: one never described. */
function withoutPersonalFields(node: ForgeGraphNode): ForgeGraphNode {
  const unread: ForgeGraphNode = { ...node, fieldCount: 0, piiFields: [], anonymizeFields: [] };
  delete unread.piiFieldFacts;
  delete unread.orgClassified;
  delete unread.optOuts;
  return unread;
}

/** `graph` with what each node of `from` says of its object's personal fields. */
export function withPersonalFieldsOf(graph: ForgeGraph, from: ForgeGraph): ForgeGraph {
  const nodes = new Map(from.nodes.map((node) => [node.objectApiName, node]));
  return {
    ...graph,
    ...(from.classification ? { classification: from.classification } : {}),
    nodes: graph.nodes.map((node) => {
      const said = nodes.get(node.objectApiName);
      if (!said) return node;
      return {
        ...withoutPersonalFields(node),
        fieldCount: said.fieldCount,
        piiFields: [...said.piiFields],
        anonymizeFields: [...said.anonymizeFields],
        ...(said.piiFieldFacts ? { piiFieldFacts: said.piiFieldFacts } : {}),
        ...(said.orgClassified ? { orgClassified: said.orgClassified } : {}),
        ...(said.optOuts ? { optOuts: said.optOuts } : {}),
      };
    }),
  };
}

/**
 * The graph a page sends to take up the run of `entry`, its personal fields
 * put back as the run's journal says it began (`begun`) where they are those
 * the entry kept: a part that read them again keeps its own, and its page was
 * told the clone had been set up otherwise since.
 */
export function asItBegan(sent: ForgeGraph, entry: ForgeGraph, begun: ForgeGraph): ForgeGraph {
  const selectedOf = (graph: ForgeGraph): string =>
    JSON.stringify(
      graph.nodes
        .map((node) => [node.objectApiName, [...(node.anonymizeFields ?? [])].sort()])
        .sort(([a], [b]) => String(a).localeCompare(String(b))),
    );
  return entry.leftAsChosen && selectedOf(sent) === selectedOf(entry)
    ? withPersonalFieldsOf(sent, begun)
    : sent;
}

/**
 * What a run that anonymizes goes on with.
 *
 * One that takes up no other goes on with the graph it is handed, marked: the
 * fields it leaves are those its person left ({@link ForgeGraph.leftAsChosen}).
 * The objects whose classification the source org did not give are asked about
 * before it writes: Review names them, and nobody has accepted them yet.
 *
 * One that takes up a run so marked goes on with that run's fields, and with
 * those its graph never named: added to the source since, shown to the user it
 * is read as, or classified ({@link withFieldsSince}). One that takes up any
 * other has them read again, in its mode: a field that run's graph
 * did not name is anonymized, and so is every one it named when it selected
 * none. Where it selected some, those it left stand in the mode `standard`; in
 * the mode `everything` nothing says whether someone left them, and they are
 * anonymized too, which the run says before it writes.
 *
 * @param graph - The graph the run is handed.
 * @param line - The run it takes up, then the one that run took up, and so on.
 * @param reads - The reads of the source org.
 */
export async function anonymizationTakenUp(
  graph: ForgeGraph,
  config: ForgeConfig,
  line: readonly ForgeExecutionResult[],
  reads: PersonalFieldsReads,
  signal?: AbortSignal,
): Promise<AnonymizationTakenUp> {
  if (!config.anonymizePII) return { graph, setUpWith: graph, requests: 0 };
  if (line.length === 0) {
    const marked: ForgeGraph = { ...graph, leftAsChosen: true };
    const written = new Set(graph.nodes.flatMap((n) => (n.included ? [n.objectApiName] : [])));
    const unread = (graph.classification?.refused ?? []).filter((o) =>
      written.has(o.objectApiName),
    );
    return {
      graph: marked,
      setUpWith: marked,
      ...(unread.length > 0 ? { ask: { classificationNotRead: unread } } : {}),
      requests: 0,
    };
  }
  const told = line.find((run) => run.graph.leftAsChosen === true);
  if (told) {
    const begun: ForgeGraph = { ...withPersonalFieldsOf(graph, told.graph), leftAsChosen: true };
    const since = await withFieldsSince(begun, config, line, reads, signal);
    const copied = bothCopied(told.copiedAsReadBefore, since.copied);
    return {
      graph: since.graph,
      setUpWith: graph,
      ...(copied ? { copied } : {}),
      ...(since.copied ? { ask: { copiedAsReadBefore: since.copied } } : {}),
      requests: since.requests,
    };
  }
  const read = await personalFieldsReadAgain(graph, config, reads, signal);
  const kept = selectionTakenUp(graph, read.graph, config);
  const objects = line.flatMap((run) => copiedAsReadBy(run, kept.graph, config, read.notRead));
  const looked = await withFieldsEmpty(byObject(objects), config.sourceOrgId, line, reads, signal);
  const merged = looked.objects;
  const notRead = merged.map((object) => object.objectApiName).filter((o) => read.notRead.has(o));
  const copied: ForgeCopiedAsRead | undefined =
    objects.length === 0
      ? undefined
      : {
          objects: merged,
          ...(notRead.length > 0 ? { notRead } : {}),
          ...(objects.some((object) => object.unsure) ? { unsure: true as const } : {}),
          ...(kept.mayBeUnticked(objects) ? { mayBeUnticked: true as const } : {}),
        };
  const classificationNotRead = kept.graph.classification?.refused ?? [];
  const ask: SaidBeforeItWrites = {
    ...(copied ? { copiedAsReadBefore: copied } : {}),
    ...(classificationNotRead.length > 0 ? { classificationNotRead } : {}),
  };
  return {
    graph: { ...kept.graph, leftAsChosen: true },
    setUpWith: graph,
    ...(copied ? { copied } : {}),
    ...(Object.keys(ask).length > 0 ? { ask } : {}),
    requests: read.requests + looked.requests,
  };
}

/**
 * `begun` with the personal fields its source names now and it never did,
 * anonymized in what is left to write, and the objects whose records already
 * written may hold them as read: nothing says whether they were there to copy.
 * Those it named, selected or left, stay as they were; an object it said
 * nothing of has its fields named as it is written.
 */
async function withFieldsSince(
  begun: ForgeGraph,
  config: ForgeConfig,
  line: readonly ForgeExecutionResult[],
  reads: PersonalFieldsReads,
  signal: AbortSignal | undefined,
): Promise<{ graph: ForgeGraph; copied?: ForgeCopiedAsRead; requests: number }> {
  const read = await personalFieldsReadAgain(begun, config, reads, signal);
  const now = new Map(read.graph.nodes.map((node) => [node.objectApiName, node]));
  const added = new Map<string, string[]>();
  const nodes = begun.nodes.map((node): ForgeGraphNode => {
    const found = now.get(node.objectApiName);
    if (!found || !(node.fieldCount > 0 || node.piiFields.length > 0)) return node;
    const named = new Set(fieldsNamedOn(node));
    const fields = found.anonymizeFields.filter((field) => !named.has(field));
    if (fields.length === 0) return node;
    added.set(node.objectApiName, fields);
    const of = <T>(said: Readonly<Record<string, T>> | undefined): Record<string, T> =>
      Object.fromEntries(Object.entries(said ?? {}).filter(([field]) => fields.includes(field)));
    const facts = { ...node.piiFieldFacts, ...of(found.piiFieldFacts) };
    const classified = { ...node.orgClassified, ...of(found.orgClassified) };
    return {
      ...node,
      piiFields: [...node.piiFields, ...fields],
      anonymizeFields: [...node.anonymizeFields, ...fields],
      ...(Object.keys(facts).length > 0 ? { piiFieldFacts: facts } : {}),
      ...(Object.keys(classified).length > 0 ? { orgClassified: classified } : {}),
    };
  });
  if (added.size === 0) return { graph: begun, requests: read.requests };
  const graph = { ...begun, nodes };
  const none = new Set<string>();
  const objects = byObject(
    line
      .flatMap((run) => copiedAsReadBy(run, graph, config, none))
      .map(({ objectApiName, fields }) => ({
        objectApiName,
        fields: fields.filter((field) => added.get(objectApiName)?.includes(field)),
      }))
      .filter(({ fields }) => fields.length > 0),
  );
  const looked = await withFieldsEmpty(objects, config.sourceOrgId, line, reads, signal);
  return {
    graph,
    ...(objects.length > 0 ? { copied: { objects: looked.objects, unsure: true as const } } : {}),
    requests: read.requests + looked.requests,
  };
}

/** What two parts of a run left as read, said as one. */
function bothCopied(
  one: ForgeCopiedAsRead | undefined,
  other: ForgeCopiedAsRead | undefined,
): ForgeCopiedAsRead | undefined {
  if (!one || !other) return one ?? other;
  return { ...one, ...other, objects: byObject([...one.objects, ...other.objects]) };
}

/**
 * `objects` with, of each, the fields the source holds nothing in on the
 * records the runs of `line` wrote: the list names them after the others. An
 * object past those a question names is not looked at, nor one with a single
 * field, nor one whose ids the history does not keep.
 */
async function withFieldsEmpty(
  objects: readonly ForgeFieldsAnonymized[],
  sourceOrgId: string,
  line: readonly ForgeExecutionResult[],
  reads: PersonalFieldsReads,
  signal: AbortSignal | undefined,
): Promise<{ objects: ForgeFieldsAnonymized[]; requests: number }> {
  const written = new Map<string, string[]>();
  for (const { objectApiName, sourceIds } of line.flatMap((run) => run.idRemapCreated ?? [])) {
    written.set(objectApiName, [...(written.get(objectApiName) ?? []), ...sourceIds]);
  }
  let requests = 0;
  const looked = await Promise.all(
    objects.map(async (object, at): Promise<ForgeFieldsAnonymized> => {
      const ids = written.get(object.objectApiName) ?? [];
      if (at >= OBJECTS_LOOKED_AT || object.fields.length < 2 || ids.length === 0) return object;
      if (!reads.readFieldsEmpty || signal?.aborted) return object;
      requests += 1;
      const { objectApiName, fields } = object;
      const empty = await reads.readFieldsEmpty(sourceOrgId, objectApiName, fields, ids);
      return empty && empty.length > 0 ? { ...object, empty } : object;
    }),
  );
  return { objects: looked, requests };
}

/** `graph` with the personal fields of every object read again, those the source org classifies among them. */
async function personalFieldsReadAgain(
  graph: ForgeGraph,
  config: ForgeConfig,
  reads: PersonalFieldsReads,
  signal: AbortSignal | undefined,
): Promise<{ graph: ForgeGraph; notRead: ReadonlySet<string>; requests: number }> {
  const unread: ForgeGraph = {
    ...graph,
    nodes: graph.nodes.map((node) => ({ ...withoutPersonalFields(node), status: 'idle' as const })),
  };
  const notRead = new Set<string>();
  const described = await reads.readPersonalFields(unread, config, signal, (name) => {
    notRead.add(name);
  });
  const before = new Map(graph.nodes.map((node) => [node.objectApiName, node]));
  const found: ForgeGraph = {
    ...described,
    nodes: described.nodes.map((node) => {
      const said = before.get(node.objectApiName);
      // Its describe refused, an object keeps what the graph said of it: it is
      // read again as the run writes, and one that says nothing named then.
      return said && notRead.has(node.objectApiName)
        ? { ...said, fieldCount: said.piiFields.length > 0 ? said.fieldCount : 0 }
        : { ...node, status: said?.status ?? node.status };
    }),
  };
  const read = await classificationOf(graph, config, reads, signal);
  return {
    graph: withForgeClassification(found, withWhatStands(read, graph), true),
    notRead,
    requests: read.requests,
  };
}

/**
 * How the source org classifies the fields of the objects the run takes. A
 * read that failed whole leaves each as one the org refused, as Review does:
 * the run names them.
 */
async function classificationOf(
  graph: ForgeGraph,
  config: ForgeConfig,
  reads: PersonalFieldsReads,
  signal: AbortSignal | undefined,
): Promise<ForgeClassificationResult> {
  const objects = graph.nodes.filter((node) => node.included).map((node) => node.objectApiName);
  try {
    const read = await reads.readClassification(config.sourceOrgId, objects, signal);
    if (!read) throw new Error('This session cannot read how the org classifies its fields.');
    return forgeClassificationInMode(read, config.anonymizationMode);
  } catch (err: unknown) {
    const message = extractErrorMessage(err);
    logger.warn(`[forge] classification not read again: ${message}`);
    const refused = objects.map((objectApiName) => ({ objectApiName, message }));
    return { objects: [], requests: 0, refused };
  }
}

/**
 * `read` with what `graph` holds of the objects it did not answer for: how
 * the org classifies their fields stands as it was read for that graph, with
 * what it names there that no run reads or replaces. Only an object it was
 * never read for stays refused.
 */
function withWhatStands(
  read: ForgeClassificationResult,
  graph: ForgeGraph,
): ForgeClassificationResult {
  const refused = new Set(read.refused.map((object) => object.objectApiName));
  const before = graph.classification;
  const stands = ({ objectApiName }: { objectApiName: string }): boolean =>
    refused.has(objectApiName) &&
    before !== undefined &&
    before.readFor?.includes(objectApiName) !== false &&
    !before.refused.some((object) => object.objectApiName === objectApiName);
  const hidden = [...(read.hidden ?? []), ...(before?.hidden ?? []).filter(stands)];
  const copied = [...(read.copied ?? []), ...(before?.copied ?? []).filter(stands)];
  return {
    objects: [
      ...read.objects,
      ...graph.nodes.flatMap(({ objectApiName, included, orgClassified }) =>
        orgClassified && (refused.has(objectApiName) || !included)
          ? [{ objectApiName, fields: orgClassified }]
          : [],
      ),
    ],
    requests: read.requests || (before?.requests ?? 0),
    refused: read.refused.filter((object) => !stands(object)),
    ...(hidden.length > 0 ? { hidden } : {}),
    ...(copied.length > 0 ? { copied } : {}),
  };
}

/** `read` with the fields the run anonymizes, from those `graph` selected and left. */
function selectionTakenUp(
  graph: ForgeGraph,
  read: ForgeGraph,
  config: ForgeConfig,
): {
  graph: ForgeGraph;
  /** Whether some of these fields may have been left by someone. */
  mayBeUnticked: (objects: readonly ForgeFieldsAnonymized[]) => boolean;
} {
  const chosen = someoneChose(graph, read);
  const before = new Map(graph.nodes.map((node) => [node.objectApiName, node]));
  /** The fields `graph` named on an object and did not select. */
  const leftOn = (objectApiName: string): Set<string> => {
    const node = before.get(objectApiName);
    const selected = new Set(node?.anonymizeFields);
    return new Set(
      [...(node?.piiFields ?? []), ...Object.keys(node?.orgClassified ?? {})].filter(
        (field) => !selected.has(field),
      ),
    );
  };
  const stands = chosen && config.anonymizationMode !== 'everything';
  return {
    graph: {
      ...read,
      nodes: read.nodes.map((node): ForgeGraphNode => {
        const selected = before.get(node.objectApiName)?.anonymizeFields ?? [];
        const left = stands ? leftOn(node.objectApiName) : new Set<string>();
        return {
          ...node,
          piiFields: [...new Set([...node.piiFields, ...selected])],
          anonymizeFields: [
            ...new Set([...node.piiFields.filter((field) => !left.has(field)), ...selected]),
          ],
        };
      }),
    },
    mayBeUnticked: (objects) =>
      chosen &&
      objects.some(({ objectApiName, fields }) => {
        const left = leftOn(objectApiName);
        return fields.some((field) => left.has(field));
      }),
  };
}

/**
 * Per object `run` still has records of in the target, the fields `graph`
 * anonymizes and it did not; `unsure` when its journal alone says what it
 * wrote. An object of `notRead` is always one of them, whatever `run`
 * anonymized on it: which other fields it copied is known of no graph.
 */
function copiedAsReadBy(
  run: ForgeExecutionResult,
  graph: ForgeGraph,
  config: ForgeConfig,
  notRead: ReadonlySet<string>,
): Array<ForgeFieldsAnonymized & { unsure?: true }> {
  const taken = new Map(graph.nodes.map((node) => [node.objectApiName, node]));
  return forgeRunCountsLeft(run).flatMap(({ objectApiName }) => {
    const node = taken.get(objectApiName);
    if (!node) return [];
    const anonymized = anonymizedBy(run, objectApiName);
    const out = new Set([
      ...(anonymized ?? node.anonymizeFields),
      ...(config.fieldExclusions?.[objectApiName] ?? []),
    ]);
    const fields = node.anonymizeFields.filter(
      (field) => !out.has(field) && node.piiFieldFacts?.[field]?.computed !== true,
    );
    if (fields.length === 0 && !notRead.has(objectApiName)) return [];
    return [
      { objectApiName, fields, ...(run.anonymizedAsWritten ? {} : { unsure: true as const }) },
    ];
  });
}

/**
 * The fields `run` anonymized on an object, as it says or, kept from its
 * journal alone, as its graph selected them; undefined of an object whose node
 * said nothing of its fields, which the run named as it wrote.
 */
function anonymizedBy(run: ForgeExecutionResult, objectApiName: string): string[] | undefined {
  if (run.anonymizedAsWritten) {
    const written = run.anonymizedAsWritten.find((said) => said.objectApiName === objectApiName);
    return [...(written?.fields ?? []), ...(written?.notInTarget ?? [])];
  }
  const node = run.graph.nodes.find((said) => said.objectApiName === objectApiName);
  if (!node || !(node.fieldCount > 0 || (node.piiFields ?? []).length > 0)) return undefined;
  return node.anonymizeFields ?? [];
}

/** The fields of each object once, as the parts of a run left them. */
function byObject(objects: readonly ForgeFieldsAnonymized[]): ForgeFieldsAnonymized[] {
  const fields = new Map<string, Set<string>>();
  const empties = new Map<string, Set<string>>();
  for (const { objectApiName, fields: names, empty = [] } of objects) {
    fields.set(objectApiName, new Set([...(fields.get(objectApiName) ?? []), ...names]));
    empties.set(objectApiName, new Set([...(empties.get(objectApiName) ?? []), ...empty]));
  }
  return [...fields]
    .map(([objectApiName, names]): ForgeFieldsAnonymized => {
      const empty = [...(empties.get(objectApiName) ?? [])].sort();
      return { objectApiName, fields: [...names].sort(), ...(empty.length > 0 ? { empty } : {}) };
    })
    .sort((a, b) => a.objectApiName.localeCompare(b.objectApiName));
}

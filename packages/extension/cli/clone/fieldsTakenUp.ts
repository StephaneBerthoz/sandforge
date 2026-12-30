/**
 * The personal fields of a clone `--resume` takes up, against those its first
 * part anonymized.
 *
 * Before 1.96.0, a clone asked to anonymize everything was held to the fields
 * its template listed, or SandForge named fewer of them: what it wrote holds
 * the others as the source does. Its journal says what its graph selected.
 * Taken up, it anonymizes them in what it has left to write, and says, by
 * object, those the target already holds as they were read.
 *
 * Since, a source moves while a run is stopped: a field is added to it, shown
 * to the user it is read as, or classified in Setup, and one is deleted or
 * hidden. A personal field its first part never named is anonymized in what is
 * left, and said in the same way; one it anonymized stays so, whether the
 * source still names it or not.
 */
import {
  orgAloneNames,
  personalFieldsFirst,
  type ForgeConfig,
  type ForgeCopiedAsRead,
  type ForgeFieldsAnonymized,
  type ForgeGraph,
} from '@sandforge/shared';
import type {
  ForgeRunJournal,
  ForgeRunResumeHead,
} from '../../src/modules/forge/ForgeRunJournal.js';
import type { ForgeRunStore } from '../../src/modules/forge/ForgeRunStore.js';
import { fieldsNamedOn } from '../../src/modules/forge/ForgeAnonymizer.js';
import {
  fieldsEmptyIn,
  RECORDS_LOOKED_AT,
  type FieldsQuery,
} from '../../src/modules/forge/fieldsHoldingNothing.js';
import { sameRunSetup } from '../../src/modules/forge/runFingerprint.js';
import type { CloneAnonymization, FieldsSetAside } from '../anonymizationWords.js';
import { commandOf, typedWord } from '../invocation.js';

/** What of a journal's head says how its run was begun. */
type BegunRun = Pick<ForgeRunResumeHead, 'fingerprint' | 'startedWith'>;

/**
 * The graph a version before 1.96.0 began the run with, when it anonymized;
 * nothing for a run whose fields were read for it (`ForgeGraph.leftAsChosen`).
 */
function graphBegunBefore(head: Pick<BegunRun, 'startedWith'>): ForgeGraph | undefined {
  const { config, graph } = head.startedWith ?? {};
  return config?.anonymizePII === true && graph?.leftAsChosen !== true ? graph : undefined;
}

/** The fields each object of `graph` anonymizes, by its name. */
function selectedIn(graph: Pick<ForgeGraph, 'nodes'>): Map<string, readonly string[]> {
  return new Map(graph.nodes.map((node) => [node.objectApiName, node.anonymizeFields ?? []]));
}

/**
 * The graph `begun` as its discovery gave it, before the org's classification
 * was read: what the lists of its template were held against, and are held
 * against again (`withListsOfNoneSetAside`). Taken with the source's
 * fields as they are now, lists set aside then could stand, and the reverse.
 */
export function asDiscoveredThen(begun: ForgeGraph | undefined): ForgeGraph | undefined {
  if (!begun) return undefined;
  return {
    ...begun,
    nodes: begun.nodes.map((node) => ({
      ...node,
      piiFields: node.piiFields.filter((field) => !orgAloneNames(node, field)),
    })),
  };
}

/**
 * `graph` with each personal field the run `begun` anonymized and nothing
 * names in it still anonymized: the source no longer classifies it, no longer
 * shows it, or an earlier version alone took it for one. One that is named and
 * not selected is a choice, and stays one.
 */
export function withFieldsBegun(graph: ForgeGraph, begun: ForgeGraph | undefined): ForgeGraph {
  if (!begun) return graph;
  const selected = selectedIn(begun);
  return {
    ...graph,
    nodes: graph.nodes.map((node) => {
      const named = new Set(fieldsNamedOn(node));
      const kept = (selected.get(node.objectApiName) ?? []).filter((field) => !named.has(field));
      return kept.length === 0
        ? node
        : {
            ...node,
            piiFields: [...node.piiFields, ...kept],
            anonymizeFields: [...node.anonymizeFields, ...kept],
          };
    }),
  };
}

/**
 * The personal fields the run `head` began and the one of `graph` do not both
 * anonymize, by object and name: those it alone did, and those this one alone
 * does of the fields it named and left. One it never named was not there for
 * it to leave; one a run begun before 1.96.0 left, nobody chose to leave.
 */
function anonymizedOtherwise(
  head: Pick<BegunRun, 'startedWith'>,
  graph: Pick<ForgeGraph, 'nodes'>,
): { onlyThen: string[]; onlyNow: string[] } {
  const begun = head.startedWith?.graph;
  if (!begun) return { onlyThen: [], onlyNow: [] };
  const was = selectedIn(begun);
  const is = selectedIn(graph);
  const left = graphBegunBefore(head)
    ? new Map<string, readonly string[]>()
    : new Map(begun.nodes.map((node) => [node.objectApiName, fieldsNamedOn(node)]));
  const more = (one: typeof was, than: typeof was, of?: typeof was): string[] =>
    [...one].flatMap(([object, fields]) =>
      than.has(object)
        ? fields
            .filter((field) => !than.get(object)?.includes(field))
            .filter((field) => !of || of.get(object)?.includes(field) === true)
            .map((field) => `${object}.${field}`)
        : [],
    );
  return { onlyThen: more(was, is), onlyNow: more(is, was, left) };
}

/**
 * Whether the run `head` began is the one `graph` and `setup` make: every
 * option the same, and no field anonymized by one that the other copies as
 * read ({@link anonymizedOtherwise}). Its options are told by its fingerprint,
 * taken with the graph its journal keeps: what its source holds now is none of
 * them, and its line is not to blame for a table emptied since. A journal that
 * keeps no graph is held to the one discovery gives now.
 *
 * @param setAside - The template whose lists of fields this run sets aside: a
 *   version before 1.96.0 held the run to them, and its setup names them.
 */
export function takesUpItsSetup(
  head: BegunRun,
  graph: ForgeGraph,
  setup: unknown,
  setAside?: Pick<FieldsSetAside, 'fields'>,
): boolean {
  if (sameRunSetup(head.fingerprint, graph, setup)) return true;
  const begun = head.startedWith?.graph;
  if (!begun) return false;
  const heldToThem =
    setAside && graphBegunBefore(head)
      ? [{ ...Object(setup), anonymizeFields: setAside.fields }]
      : [];
  if (![setup, ...heldToThem].some((one) => sameRunSetup(head.fingerprint, begun, one))) {
    return false;
  }
  const { onlyThen, onlyNow } = anonymizedOtherwise(head, graph);
  return onlyThen.length === 0 && onlyNow.length === 0;
}

/** What a run was set up with, as much as says which fields it anonymizes. */
interface FieldsOfRun {
  graph: Pick<ForgeGraph, 'nodes'>;
  config?: Pick<ForgeConfig, 'anonymizePII'>;
}

/**
 * The personal fields the run `head` began and the run `now` do not both
 * anonymize, as a refused resume names what differs: the fingerprint holds
 * them, and the line said that what differed was in none of what the journal
 * keeps. None when one of the two anonymizes nothing, which is said of its
 * options. Those a run begun before 1.96.0 left are no reason to refuse it
 * ({@link takesUpItsSetup}): named, seventy of them hid the one that is.
 */
export function anonymizedOtherwiseWords(
  head: Pick<BegunRun, 'startedWith'>,
  now: FieldsOfRun,
): string[] {
  const then = head.startedWith;
  if (!then?.config.anonymizePII || !now.config?.anonymizePII) return [];
  const { onlyThen, onlyNow } = anonymizedOtherwise(head, now.graph);
  return [
    ...(onlyThen.length > 0
      ? [`it anonymized ${onlyThen.join(', ')}, which this one copies as read`]
      : []),
    ...(onlyNow.length > 0
      ? [`this one anonymizes ${onlyNow.join(', ')}, which it copied as read`]
      : []),
  ];
}

/**
 * Per object the run `head` began wrote records of, the personal fields this
 * run anonymizes and that part did not; nothing when there is none. Its
 * journal does not say which part wrote which field: past the first, a later
 * part may have anonymized them (`unsure`). Nor does it say whether a field it
 * never named was there to copy, as one is that the org classified since.
 */
export function copiedAsReadBefore(
  head: BegunRun,
  store: Pick<ForgeRunStore, 'mappings' | 'partCount'>,
  graph: ForgeGraph,
  { fieldExclusions }: Pick<ForgeConfig, 'fieldExclusions'> = {},
): ForgeCopiedAsRead | undefined {
  const { config, graph: begun } = head.startedWith ?? {};
  if (config?.anonymizePII !== true || !begun) return undefined;
  const before = graphBegunBefore(head) !== undefined;
  const nodes = new Map(begun.nodes.map((node) => [node.objectApiName, node]));
  const fields = new Map<string, string[]>();
  for (const { objectApiName, anonymizeFields, piiFieldFacts } of graph.nodes) {
    const then = nodes.get(objectApiName);
    // An object of which its graph said nothing had its fields named as it was written.
    if (!then || !(then.fieldCount > 0 || then.piiFields.length > 0)) continue;
    const out = new Set([
      ...(before ? then.anonymizeFields : fieldsNamedOn(then)),
      ...(fieldExclusions?.[objectApiName] ?? []),
    ]);
    const copied = anonymizeFields.filter(
      (field) => !out.has(field) && piiFieldFacts?.[field]?.computed !== true,
    );
    if (copied.length > 0) fields.set(objectApiName, copied.sort());
  }
  if (fields.size === 0) return undefined;
  const objects = new Map<string, ForgeFieldsAnonymized>();
  for (const { kind, objectApiName = '' } of store.mappings()) {
    const copied = fields.get(objectApiName);
    if (kind === 'existing' || copied === undefined) continue;
    objects.set(objectApiName, { objectApiName, fields: copied });
    if (objects.size === fields.size) break;
  }
  if (objects.size === 0) return undefined;
  return {
    objects: [...objects.values()].sort((a, b) => a.objectApiName.localeCompare(b.objectApiName)),
    ...(store.partCount > 1 || !before ? { unsure: true as const } : {}),
  };
}

/** The most objects looked at for a value: a request each. */
const OBJECTS_LOOKED_AT = 12;

/**
 * {@link copiedAsReadBefore} of the run whose journal is at `journal`, which
 * is read and let go.
 *
 * @param query - The source org's: the fields it holds nothing in, on the
 *   first records that part wrote, are named after the others. Absent, or
 *   refused, the list goes by the names of the fields alone.
 */
export async function copiedBefore(
  journals: Pick<ForgeRunJournal, 'headAt' | 'openAt'>,
  journal: string,
  graph: ForgeGraph,
  config: Pick<ForgeConfig, 'fieldExclusions'>,
  query?: FieldsQuery,
): Promise<ForgeCopiedAsRead | undefined> {
  const begun = (await journals.headAt(journal))?.resume;
  if (!begun) return undefined;
  const store = journals.openAt(journal);
  try {
    const copied = copiedAsReadBefore(begun, store, graph, config);
    if (!copied || !query) return copied;
    const objects: ForgeFieldsAnonymized[] = [];
    for (const object of copied.objects) {
      const { objectApiName, fields } = object;
      const look = objects.length < OBJECTS_LOOKED_AT && fields.length > 1;
      const empty = look
        ? await fieldsEmptyIn(query, objectApiName, fields, firstWritten(store, objectApiName))
        : undefined;
      objects.push(empty && empty.length > 0 ? { ...object, empty } : object);
    }
    return { ...copied, objects };
  } finally {
    store.close();
  }
}

/** The source ids of the first records of an object a run wrote, by its journal. */
function firstWritten(store: Pick<ForgeRunStore, 'mappings'>, objectApiName: string): string[] {
  const ids: string[] = [];
  for (const mapping of store.mappings()) {
    if (mapping.kind === 'existing' || mapping.objectApiName !== objectApiName) continue;
    ids.push(mapping.sourceId);
    if (ids.length === RECORDS_LOOKED_AT) break;
  }
  return ids;
}

/** The lines a clone says of {@link copiedAsReadBefore}, before it reads or writes a record. */
export function copiedBeforeLines(
  { objects, unsure }: ForgeCopiedAsRead,
  run: { source: string; target: string },
  journal: string,
): string[] {
  return [
    `the records this run has already written to ${run.target} ${unsure ? 'may hold' : 'hold'} these ` +
      `personal fields as ${run.source} holds them; it anonymizes them in what it has left to write:`,
    ...objects.map(
      ({ objectApiName, fields, empty }) =>
        `  ${objectApiName}: ${personalFieldsFirst(fields, empty).join(', ')}`,
    ),
    `to put those records right: ${commandOf('clone')} --remove ${typedWord(journal)} --target ` +
      `${typedWord(run.target)} deletes what the run created, then run the clone again; or mask ` +
      'them in place, in DataOps',
  ];
}

/** The clone that takes a run up, as {@link copiedBeforeSaid} reads it. */
interface CloneTakingUp {
  journals: Pick<ForgeRunJournal, 'headAt' | 'openAt'>;
  journal: string;
  graph: ForgeGraph;
  config: Pick<ForgeConfig, 'fieldExclusions'>;
  run: { source: string; target: string };
  /** A query of the source: see {@link copiedBefore}. */
  query?: FieldsQuery;
}

/**
 * {@link copiedBeforeLines} of the clone `taking`, once {@link copiedBefore}
 * is kept on its `anonymization` for its JSON to say; no line when it copied
 * none of them, or anonymizes nothing.
 */
export async function copiedBeforeSaid(
  { journals, journal, graph, config, run, query }: CloneTakingUp,
  anonymization: CloneAnonymization | undefined,
): Promise<string[]> {
  if (!anonymization) return [];
  const before = await copiedBefore(journals, journal, graph, config, query);
  if (!before) return [];
  anonymization.copiedAsReadBefore = before;
  return copiedBeforeLines(before, run, journal);
}

/** The same as `--json` says it, beside what the run copies: nothing for a run that takes none up. */
export function copiedBeforeJson(anonymization: CloneAnonymization | undefined): {
  copiedAsReadBefore?: ForgeCopiedAsRead;
} {
  const copiedAsReadBefore = anonymization?.copiedAsReadBefore;
  return copiedAsReadBefore ? { copiedAsReadBefore } : {};
}

/**
 * What a refused resume says when nothing its journal keeps tells what
 * differs: an option it does not keep, the rest being the same; or, of a
 * journal that keeps nothing of how its run began, or keeps it in a way this
 * version cannot read, that it cannot be named.
 */
export function differsUnnamedWords(
  head: Pick<BegunRun, 'startedWith'> & { setupUnread?: string },
): string {
  if (head.setupUnread !== undefined) {
    return (
      'what differs cannot be named, as its journal says what it began with in a way this ' +
      `version cannot read (${head.setupUnread})`
    );
  }
  if (head.startedWith === undefined) {
    return (
      'what differs cannot be named, as its journal, kept by an earlier version, says neither ' +
      'the options nor the objects it began with: an option of the line, or an object of the ' +
      'source emptied, filled, made or deleted since'
    );
  }
  return (
    'what differs is among what its journal does not keep: --upsert, --expand-orphans, ' +
    '--max-orphans, --max-nodes, --max-records-per-object, --files, --keep-contact-points, ' +
    '--exclude, --exclude-object, --owner-map, --map and the choices of --config or --template'
  );
}

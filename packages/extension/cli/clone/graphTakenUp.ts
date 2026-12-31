/**
 * The graph a clone `--resume` takes up goes on with: the one its journal says
 * it began with, against the one discovery gives of its source now.
 *
 * A source lives. Between a stop and the line that takes the run up, tables
 * are emptied and filled, objects are made and deleted, a permission is given.
 * Discovery walks on from no empty table: one emptied, though the run reads
 * nothing of it, takes its links and what it alone led to off the graph, and
 * past the most objects discovery examines, gives their places to others.
 * Held to that graph, the run was refused as set up otherwise, whose every
 * option was the same.
 *
 * So a run taken up reads the objects it set out to read. One it left out for
 * an empty table, or because an org did not let it be read or written, is read
 * too once it can be, as a run reads any that can. One discovery did not reach
 * then is left out, as the run left it. Each is said before a row is read.
 */
import {
  leftOutAsEmptyTable,
  type ForgeGraph,
  type ForgeGraphNode,
  type ForgeLeftOutReason,
} from '@sandforge/shared';
import type { ForgeRunJournal } from '../../src/modules/forge/ForgeRunJournal.js';
import {
  MB_PER_RECORD,
  SECONDS_PER_RECORD,
} from '../../src/modules/forge/GraphDiscoveryService.js';
import type { CliArgs } from './args.js';

/** What became of an object of the source since the run began. */
export interface ObjectSince {
  objectApiName: string;
  /**
   * - `emptied`: it held records, and holds none;
   * - `filled`: it held none, and holds some;
   * - `notReached`: discovery no longer reaches it, or the org no longer lets
   *   it be described or counted;
   * - `reached`: discovery reaches it, and did not then;
   * - `opened`: the run can take it, and could not: an org did not let it be
   *   read or written then, or did not have it.
   */
  change: 'emptied' | 'filled' | 'notReached' | 'reached' | 'opened';
  /** Its records as discovery counted them then; absent when it did not count them. */
  recordsThen?: number;
  /** The same now. */
  recordsNow?: number;
  /** Whether the run taken up reads it. */
  read: boolean;
}

/** The graph a run taken up goes on with, and what became of its source. */
export interface GraphTakenUp {
  graph: ForgeGraph;
  since: ObjectSince[];
  /** The graph its journal says it began with; absent of a journal that says none. */
  begun?: ForgeGraph;
}

/** What of a run taken up says how to read its source's changes. */
export interface TakenUpRun {
  /** It copies a sample: the records its plan holds, and none of a table that held none. */
  sampled?: boolean;
  /** The objects its journal says it wrote records of. */
  wrote?: ReadonlySet<string>;
}

const pairOf = ({ sourceObject, targetObject }: ForgeGraph['edges'][number]): string =>
  `${sourceObject}|${targetObject}`;

/** The records of a node as counted; nothing of one nobody counted. */
function countOf(node: ForgeGraphNode | undefined): number | undefined {
  if (!node || node.recordCountUnknown === true || node.errors.length > 0) return undefined;
  return node.recordCount;
}

/** The objects a whole org's discovery left out, by name, with why. */
function leftOutOf(graph: ForgeGraph): Map<string, ForgeLeftOutReason> {
  return new Map((graph.leftOut ?? []).map((out) => [out.objectApiName, out.reason]));
}

/**
 * The graph a run goes on with, begun with `begun` and discovered again as
 * `now`: the objects it began with, each with what its describe and its count
 * say now, those the user left out as the line has them now, a table filled
 * since among those it reads; the links it began with, and any other found
 * between these objects since.
 */
export function graphTakenUp(
  begun: ForgeGraph,
  now: ForgeGraph,
  { sampled = false, wrote = new Set() }: TakenUpRun = {},
): GraphTakenUp {
  const today = new Map(now.nodes.map((node) => [node.objectApiName, node]));
  const leftOutNow = leftOutOf(now);
  const since: ObjectSince[] = [];
  const tell = (
    change: ObjectSince['change'],
    then: ForgeGraphNode | undefined,
    node: ForgeGraphNode | undefined,
    read: boolean,
  ): void => {
    const objectApiName = (then ?? node)!.objectApiName;
    const recordsThen = change === 'filled' ? 0 : countOf(then);
    const recordsNow = change === 'emptied' ? 0 : countOf(node);
    since.push({
      objectApiName,
      change,
      ...(recordsThen !== undefined ? { recordsThen } : {}),
      ...(recordsNow !== undefined ? { recordsNow } : {}),
      read,
    });
  };

  const nodes = begun.nodes.map((then): ForgeGraphNode => {
    const node = today.get(then.objectApiName);
    // The line says again what it leaves out: an object it no longer names is
    // one it takes, and the run is refused for it.
    if (then.leftOutByUser === true) {
      if (node) return node;
      const left = { ...then, included: then.errors.length === 0 && then.recordCount > 0 };
      delete left.leftOutByUser;
      return left;
    }
    const seen = node && node.errors.length === 0 ? node : undefined;
    const taken = { ...(seen ?? then), level: then.level };
    if (!then.included) {
      // A lookup of a record an earlier part wrote of it may still be owed.
      if (!seen?.included) return { ...taken, included: wrote.has(then.objectApiName) };
      tell(leftOutAsEmptyTable(then) ? 'filled' : 'opened', then, seen, !sampled);
      return sampled ? then : taken;
    }
    const empty = seen ? leftOutAsEmptyTable(seen) : leftOutNow.get(then.objectApiName) === 'empty';
    if (empty && countOf(then) !== 0) tell('emptied', then, seen, true);
    else if (!empty && !seen) tell('notReached', then, node, true);
    return { ...taken, included: true };
  });

  const held = new Set(begun.nodes.map((node) => node.objectApiName));
  const leftOutThen = leftOutOf(begun);
  const takenSince = new Set<string>();
  for (const node of now.nodes) {
    if (held.has(node.objectApiName) || !node.included) continue;
    const why = leftOutThen.get(node.objectApiName);
    const change = why === undefined ? 'reached' : why === 'empty' ? 'filled' : 'opened';
    const read = change !== 'reached' && !sampled;
    tell(change, undefined, node, read);
    if (!read) continue;
    nodes.push(node);
    takenSince.add(node.objectApiName);
  }

  const names = new Set(nodes.map((node) => node.objectApiName));
  const pairs = new Set(begun.edges.map(pairOf));
  const edges = now.edges.filter(
    (edge) =>
      !pairs.has(pairOf(edge)) && names.has(edge.sourceObject) && names.has(edge.targetObject),
  );
  const totalRecords = nodes.reduce((sum, node) => sum + node.recordCount, 0);
  const asBegun = { ...begun };
  delete asBegun.leftAsChosen;
  delete asBegun.classification;
  return {
    graph: {
      ...asBegun,
      nodes,
      edges: [...begun.edges, ...edges],
      totalRecords,
      estimatedSizeMB: totalRecords * MB_PER_RECORD,
      estimatedDurationSeconds: totalRecords * SECONDS_PER_RECORD,
      ...(begun.leftOut
        ? { leftOut: begun.leftOut.filter(({ objectApiName }) => !takenSince.has(objectApiName)) }
        : {}),
    },
    since,
  };
}

/**
 * {@link graphTakenUp} of the run whose journal is at `journal`; `now` as it
 * is of a run that takes none up, and of a journal that is not there or does
 * not say what its run began with. What became of an object the run does not
 * read, whatever it is, is not said: one the line leaves out, or, of a clone of
 * tables, one it does not name.
 */
export async function graphOfTheRunTakenUp(
  now: ForgeGraph,
  journals: Pick<ForgeRunJournal, 'headAt' | 'openAt'>,
  journal: string | undefined,
  args: Pick<CliArgs, 'sample' | 'tables' | 'excludedObjects'>,
): Promise<GraphTakenUp> {
  const begun = journal && (await journals.headAt(journal))?.resume?.startedWith?.graph;
  if (!begun) return { graph: now, since: [] };
  const store = journals.openAt(journal);
  let wrote: Set<string>;
  try {
    wrote = new Set(store.countsByObject().map(({ objectApiName }) => objectApiName));
  } finally {
    store.close();
  }
  const taken = graphTakenUp(begun, now, { sampled: args.sample !== undefined, wrote });
  const leftOut = new Set(args.excludedObjects.map((name) => name.toLowerCase()));
  const tables =
    args.tables && new Set(args.tables.map(({ objectApiName }) => objectApiName.toLowerCase()));
  return {
    graph: taken.graph,
    // The journal's graph holds what the line leaves aside as not included, and
    // today's, read before the line is applied to it, as any other: every table
    // of the source a clone of one table does not name read as one the run could
    // copy now, and would.
    since: taken.since.filter(({ objectApiName }) => {
      const name = objectApiName.toLowerCase();
      return !leftOut.has(name) && (tables === undefined || tables.has(name));
    }),
    begun,
  };
}

/** The most objects a line names. */
const NAMED_MOST = 10;

/** `objects` by name, each with what `figure` says of it, the first few of many. */
function namedWith(
  objects: readonly ObjectSince[],
  figure: (object: ObjectSince) => number | undefined,
): string {
  const named = objects.slice(0, NAMED_MOST).map((object) => {
    const records = figure(object);
    return records === undefined ? object.objectApiName : `${object.objectApiName} (${records})`;
  });
  const more = objects.length - named.length;
  return `${named.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

/**
 * What a clone says of {@link ObjectSince}, before it reads or writes a record:
 * one that takes up a run, since that run began, or, given `event`, another.
 */
export function sinceLines(
  since: readonly ObjectSince[],
  source: string,
  event = 'the run began',
): string[] {
  const of = (change: ObjectSince['change'], read?: boolean): ObjectSince[] =>
    since.filter((object) => object.change === change && (read ?? object.read) === object.read);
  const then = ({ recordsThen }: ObjectSince): number | undefined => recordsThen;
  const now = ({ recordsNow }: ObjectSince): number | undefined => recordsNow;
  const say = (objects: readonly ObjectSince[], figure: typeof then, words: string): string[] =>
    objects.length > 0 ? [`  ${words}: ${namedWith(objects, figure)}`] : [];
  const lines = [
    ...say(
      of('emptied'),
      then,
      'hold no record now, and held some; there is nothing left to read of them',
    ),
    ...say(of('filled', true), now, 'hold records now, and held none; the run reads them too'),
    ...say(of('opened', true), now, 'can be copied now, and could not be; the run reads them too'),
    ...say(
      [...of('filled', false), ...of('opened', false)],
      now,
      'hold records that can be copied now, and did not; the plan of the sample has none of them, and the run copies none',
    ),
    ...say(
      of('notReached'),
      then,
      'not reached or not counted by discovery now; the run reads them all the same',
    ),
    ...say(
      of('reached'),
      now,
      'reached by discovery now, and not then; the run leaves them out, as it began',
    ),
  ];
  if (lines.length === 0) return [];
  return [`what changed in ${source} since ${event}, by object, with their records:`, ...lines];
}

/** The same as `--json` says it; nothing for a run that takes none up, or whose source did not move. */
export function sinceJson(since: readonly ObjectSince[]): { sourceSince?: ObjectSince[] } {
  return since.length > 0 ? { sourceSince: [...since] } : {};
}

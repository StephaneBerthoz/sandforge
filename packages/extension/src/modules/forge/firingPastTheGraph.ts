/**
 * What the target runs on the objects a clone writes past its graph, judged
 * at its write gate with the rest.
 *
 * What fires is read, asked about and muted on the objects of the graph. But
 * a record that cannot be written without one of an object the graph does not
 * hold brings it: read by its id once the rows are
 * (`ForgeExecutor.readParentsOutsideTheGraph`), or copied as a missing parent
 * (`withParentsFetched`). The flows, the triggers and the emails of that
 * object then ran with nobody asked.
 *
 * Only the rows name those objects. Read beforehand for each one a lookup of
 * the graph may name, the automation of half an org would be read and put to
 * the user for a clone that writes none of it. So it is read when the rows
 * bring such a record, nothing written yet.
 */

import type { ForgeGraph, ForgeTargetAutomation, MutePlan } from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { narrowedRunMute, type RunMute } from './AutomationMuteLease.js';
import type { ForgeWriteBoundary } from './ForgeExecutor.js';
import {
  objectsUpdatedAfterInsert,
  type UpdatedAfterInsert,
  type WritePlan,
} from './ForgeRunGate.js';
import {
  AUTOMATION_READ_MOST,
  automationLines,
  objectsTheRunWrites,
} from './TargetAutomationReader.js';
import type { RunEmails } from './targetDeliverability.js';
import { PLATFORM_PAIRS } from './sample/sampleFit.js';
import { writesOfTheRows, type RunWrites } from './writesOfTheRows.js';

/** The parts of the target's automation that hide what runs when they are not read. */
const PARTS_THAT_FIRE = ['flows', 'triggers', 'processes', 'workflowRules'] as const;

/** What the target runs on the objects a run writes past its graph. */
export interface PastTheGraph {
  /** Those objects, each once, as the rows name them. */
  objects: string[];
  /** Those of them the platform writes with the others, and no row is of: the relation of a contact with its account. */
  byThePlatform: string[];
  /** What the target runs on them and on the objects of the graph, read at once; its requests are of the run's two reads. */
  automation: ForgeTargetAutomation;
  /** Those of them whose records the run updates after inserting them. */
  updated: UpdatedAfterInsert[];
}

/** A run whose rows are known, for {@link automationPastTheGraph}. */
export interface RunPastTheGraph {
  graph: Pick<ForgeGraph, 'nodes' | 'edges'>;
  /** The objects the run leaves out by name. */
  leftOut?: ReadonlySet<string>;
  /** Whether it upserts: every object it writes is then one it updates. */
  upsert?: boolean;
  /** What the target runs on the objects of the graph, as the run read it first. */
  known: ForgeTargetAutomation;
  /** The objects the rows are of, or whose records their write may copy. */
  objects: readonly string[];
  /** The writes the rows make. */
  writes: RunWrites;
  /** The read of the target's automation on these objects. */
  read: (objectApiNames: string[]) => Promise<ForgeTargetAutomation>;
}

/**
 * The objects of the run's rows its graph does not write, with what the
 * target runs on them; undefined when there is none, and nothing is read.
 *
 * Read again with those of the graph, in one read: which permission set keeps
 * a flow quiet, and what that set lifts beside, is told of all the objects a
 * run writes at once. A read that fails is what could not be read, never
 * nothing.
 */
export async function automationPastTheGraph(
  run: RunPastTheGraph,
): Promise<PastTheGraph | undefined> {
  const ofTheGraph = objectsTheRunWrites(run.graph, run.leftOut);
  const known = new Set(ofTheGraph.map((name) => name.toLowerCase()));
  const ofTheRows = [...new Set(run.objects)].filter(
    (name) =>
      !known.has(name.toLowerCase()) && (run.writes(name, 'insert') || run.writes(name, 'update')),
  );
  if (ofTheRows.length === 0) return undefined;
  const byThePlatform = PLATFORM_PAIRS.filter(
    ({ objectApiName, writes }) =>
      ofTheRows.includes(objectApiName) &&
      run.writes(objectApiName, 'insert') &&
      !ofTheRows.includes(writes) &&
      !known.has(writes.toLowerCase()),
  ).map(({ writes }) => writes);
  const objects = [...ofTheRows, ...byThePlatform];
  const failed = (err: unknown): ForgeTargetAutomation => ({
    ...run.known,
    unread: PARTS_THAT_FIRE.map((part) => ({ part, reason: extractErrorMessage(err) })),
    requests: AUTOMATION_READ_MOST,
  });
  const read = await run.read([...ofTheGraph, ...objects]).catch(failed);
  // Both reads were sent the target.
  const automation = { ...read, requests: run.known.requests + read.requests };
  // Their names alone tell which are updated: an order, given back its status.
  const nodes = objects.map((objectApiName) => ({
    ...run.graph.nodes[0],
    objectApiName,
    included: true,
  }));
  return {
    objects,
    byThePlatform,
    automation,
    updated: objectsUpdatedAfterInsert(
      { nodes, edges: [] },
      { upsert: run.upsert === true },
    ).filter((object) => objects.includes(object.objectApiName)),
  };
}

/** What a run judged before its rows were read, for {@link judgedAtTheRows} to judge again. */
export interface JudgedBeforeTheRows extends Omit<RunPastTheGraph, 'known' | 'objects'> {
  /** What the target runs on the objects of the graph; absent when it was not read, or could not be. */
  known?: ForgeTargetAutomation;
  /**
   * The writes the graph says the run makes, and the objects it updates after
   * inserting their records, by which they are told: those past the graph
   * join them.
   */
  writes: RunWrites;
  updated: UpdatedAfterInsert[];
  updatedNames: Set<string>;
  /** Its mute, planned from the graph; absent for a run that does not mute. */
  mute?: RunMute;
  /** Plans the mute from what was read; undefined when it is refused and the run goes on to say it. */
  plan: (automation: ForgeTargetAutomation, writes: RunWrites) => Promise<RunMute | undefined>;
  /** Judges the emails of what still runs; undefined for a run that judges none. */
  emails: (
    automation: ForgeTargetAutomation,
    plan: MutePlan | undefined,
    writes: RunWrites,
  ) => Promise<RunEmails | undefined>;
}

/** What a run judges once its gate has the rows. */
export interface JudgedAtTheRows {
  /** The writes the rows make (`writesOfTheRows`). */
  writes: RunWrites;
  /** Its mute, planned again for them. */
  mute?: RunMute;
  /** What the target runs past the graph, when the rows write there, with the emails judged again. */
  past?: PastTheGraph & { emails?: RunEmails };
}

/**
 * What a run judges of the target's automation once its gate has the rows:
 * the writes they make, and its mute planned again for those
 * (`narrowedRunMute`). When they write past the graph, what the target runs
 * there is read, and the mute and the emails are judged from that read.
 */
export async function judgedAtTheRows(
  run: JudgedBeforeTheRows,
  boundary: Pick<ForgeWriteBoundary, 'objects'>,
  plan: Pick<WritePlan, 'objects'>,
): Promise<JudgedAtTheRows> {
  const ofTheRows = writesOfTheRows(boundary.objects, plan, run.writes);
  const past =
    run.known &&
    (await automationPastTheGraph({
      ...run,
      known: run.known,
      objects: boundary.objects.flatMap((object) => [
        object.objectApiName,
        ...(object.mayFetch ?? []),
      ]),
      writes: ofTheRows,
    }));
  if (!past) {
    return {
      writes: ofTheRows,
      ...(run.mute ? { mute: narrowedRunMute(run.mute, ofTheRows) } : {}),
    };
  }
  const writes: RunWrites = (name, write) =>
    ofTheRows(name, write) || (write === 'insert' && past.byThePlatform.includes(name));
  for (const object of past.updated) {
    run.updated.push(object);
    run.updatedNames.add(object.objectApiName);
  }
  const mute = run.mute && (await run.plan(past.automation, writes));
  const emails = await run.emails(past.automation, mute?.plan, writes);
  return {
    writes,
    ...(mute ? { mute } : {}),
    past: { ...past, ...(emails ? { emails } : {}) },
  };
}

/**
 * What a command says of the automation of the objects its rows write past
 * the graph: that it writes them, then what the target runs on them, as
 * `automationLines` says it.
 */
export function pastTheGraphLines(
  past: Pick<PastTheGraph, 'objects' | 'automation'>,
  target: string,
  options: Parameters<typeof automationLines>[2],
): string[] {
  const named = new Set(past.objects.map((name) => name.toLowerCase()));
  const [, ...lines] = automationLines(
    {
      ...past.automation,
      objectsRead: past.objects,
      objects: past.automation.objects.filter((o) => named.has(o.objectApiName.toLowerCase())),
    },
    target,
    options,
  );
  return [
    `target automation: what ${target} runs on ${past.objects.join(', ')}, not among the ` +
      'objects above and written with the records this clone copies',
    ...lines,
  ];
}

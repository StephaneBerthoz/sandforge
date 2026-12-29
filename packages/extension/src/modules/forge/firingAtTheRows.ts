/**
 * When a run is asked about what the target runs as it writes, and about the
 * emails that sends: before a row is read, or once the rows are known.
 *
 * Before a row is read, what fires is known per object of the graph, and an
 * object of the graph may hold no record of the run. Asked for the whole
 * graph, a clone of one lead without a contact was refused for the flows of
 * the contacts, and `--accept-automation` was the only way to clone it: the
 * option then accepted automation that could not run.
 *
 * So the panel puts its question before the read only when all of it is sure
 * to run — on objects the run is sure to write — or when nothing of the
 * target's automation could be read. Otherwise it puts it at the write gate,
 * which holds the rows, nothing written yet: what fires there on the objects
 * they are of is asked, with what fires on the parents their write may still
 * copy (`withParentsFetched`), and what fires on the others is not. The
 * command line, which has no one to ask, refuses before the read as soon as
 * one thing is sure to run.
 */

import {
  bypassesOfWrites,
  firedOnWriteOf,
  isRecordScoped,
  removalRisksOf,
  type ForgeAutomationWrite,
  type ForgeConfig,
  type ForgeGraph,
  type ForgeTargetAutomation,
} from '@sandforge/shared';
import {
  automationUnreadOf,
  type DeliverabilityGate,
  type UpdatedAfterInsert,
} from './ForgeRunGate.js';
import type { ForgeRunAudit } from './forgeRunAudit.js';
import type { RehearsalPlan } from './rehearsal/rehearse.js';
import { PLATFORM_PAIRS } from './sample/sampleFit.js';
import type { RunDeliverabilityRead } from './targetDeliverability.js';
import type { RunWrites } from './writesOfTheRows.js';

/** When a run is asked: not at all, before it reads a row, or once its rows are known. */
export type AskedWhen = 'none' | 'now' | 'atTheRows';

/** Whether the run is sure to write a record of an object, before a row of it is read. */
export type SurelyWritten = (objectApiName: string) => boolean;

/** A name as two names of one object are compared: the org reads API names without case. */
function keyOf(name: string): string {
  return name.toLowerCase();
}

/**
 * The objects a run is sure to write a record of, before it reads a row:
 *
 * - of a clone of a record, or of the records of a query, the object they are
 *   of: every other object is reached from them, and may hold none;
 * - of a clone of whole tables or of the whole org, each object discovery
 *   counted records of, unless a filter of the run may keep them all out;
 * - of a sample, none: its plan draws the records, and may draw none of a table;
 * - of a run taken up or tried again, none: what is left to write may hold no
 *   record of any one object, the first included.
 */
export function surelyWrittenOf(
  graph: Pick<ForgeGraph, 'nodes'>,
  config: Pick<
    ForgeConfig,
    'inputMode' | 'recordId' | 'soqlQuery' | 'queryScope' | 'objectSoqlFilters' | 'sample'
  >,
  run: { goesOn?: boolean } = {},
): SurelyWritten {
  if (run.goesOn === true || config.sample !== undefined) return () => false;
  const included = graph.nodes.filter((node) => node.included);
  if (isRecordScoped(config)) {
    const root = included.find((node) => node.level === 0);
    return (objectApiName) =>
      root !== undefined && keyOf(root.objectApiName) === keyOf(objectApiName);
  }
  const filtered = new Set(Object.keys(config.objectSoqlFilters ?? {}).map(keyOf));
  const counted = new Set(
    included
      .filter((node) => node.recordCount > 0)
      .map((node) => keyOf(node.objectApiName))
      .filter((name) => !filtered.has(name)),
  );
  return (objectApiName) => counted.has(keyOf(objectApiName));
}

/** The objects something of the target runs on as the run makes `writes`, as its question counts it. */
export function firingObjectsOf(
  automation: Pick<ForgeTargetAutomation, 'objects'>,
  writes: RunWrites,
): string[] {
  const on = (write: ForgeAutomationWrite): string[] =>
    firedOnWriteOf(automation, write, (name) => writes(name, write)).map(
      (fired) => fired.objectApiName,
    );
  return [...new Set([...on('insert'), ...on('update')])];
}

/**
 * When a run is asked about what the target runs as it inserts its records
 * and updates them: `now` when a part of it could not be read, or when some
 * of it runs on an object the run is sure to write — the question then names
 * all of it —, `atTheRows` when all that runs is on objects it may write
 * nothing of, `none` when nothing runs.
 *
 * @param automation - What the target runs, what a mute keeps quiet held quiet.
 * @param writes - The writes the graph says the run makes.
 */
export function automationAskedWhen(
  automation: Pick<ForgeTargetAutomation, 'objects' | 'unread'>,
  writes: RunWrites,
  surely: SurelyWritten,
): AskedWhen {
  if (automationUnreadOf(automation).length > 0) return 'now';
  const objects = firingObjectsOf(automation, writes);
  if (objects.length === 0) return 'none';
  return objects.some(surely) ? 'now' : 'atTheRows';
}

/**
 * When a run is asked about the emails of what still runs: `none` when its
 * gate asks nothing — nothing sends, the target delivers none, or the emails
 * were accepted —, `now` when what sends could not all be read or a sender
 * is on an object the run is sure to write, `atTheRows` otherwise.
 */
export function emailsAskedWhen(
  emails:
    | { ofRun: Pick<RunDeliverabilityRead, 'senders' | 'sendersUnread'>; gate: DeliverabilityGate }
    | undefined,
  surely: SurelyWritten,
): AskedWhen {
  if (emails === undefined || emails.gate.stop === undefined) return 'none';
  const { senders, sendersUnread } = emails.ofRun;
  return sendersUnread !== undefined || senders.some((sender) => surely(sender.objectApiName))
    ? 'now'
    : 'atTheRows';
}

/**
 * The writes of `writes` a rehearsal sends the target, as its plan says once
 * its rows are prepared: the inserts of its sample, those the platform makes
 * with them ({@link PLATFORM_PAIRS}), and the updates it sends after them.
 */
export function writesOfTheRehearsal(
  plan: Pick<RehearsalPlan, 'objects' | 'updates'>,
  writes: RunWrites,
): RunWrites {
  const sent = new Set(
    plan.objects.filter(({ rows }) => rows > 0).map((object) => keyOf(object.objectApiName)),
  );
  for (const pair of PLATFORM_PAIRS) {
    if (sent.has(keyOf(pair.objectApiName))) sent.add(keyOf(pair.writes));
  }
  const updated = new Set(
    plan.updates.filter(({ updates }) => updates > 0).map((o) => keyOf(o.objectApiName)),
  );
  return (objectApiName, write) =>
    writes(objectApiName, write) && (write === 'update' ? updated : sent).has(keyOf(objectApiName));
}

/**
 * Whether the panel's one question — what the target runs, the emails it
 * sends, and what may refuse a removal — waits for the write gate: when it
 * names something on an object the run may write no record of. Put before a
 * row is read, it named that object with the others, and a user weighed the
 * flows of contacts the run held none of. Once the rows are read it names what
 * they make run, and is not put when nothing of it is left. When all it names
 * is sure to run, it is put before the read: there is nothing to cut, and
 * someone who says no has waited for nothing.
 *
 * A read of the automation that failed names nothing: asked about before.
 *
 * @param reviewSkipped - Whether the run was started with Clone directly:
 *   what may refuse its removal is asked then though nothing fires.
 */
export function questionWaitsForTheRows(
  read:
    | { automation: Pick<ForgeTargetAutomation, 'objects' | 'unread' | 'objectsRead'> }
    | { unread: string },
  writes: RunWrites,
  emails: Parameters<typeof emailsAskedWhen>[0],
  surely: SurelyWritten,
  reviewSkipped = false,
): boolean {
  if (!('automation' in read)) return false;
  const { automation } = read;
  const asked = [
    automationAskedWhen(automation, writes, surely),
    emailsAskedWhen(emails, surely),
  ].some((when) => when !== 'none');
  const removal = removalRisksOf(automation).map((risk) => risk.objectApiName);
  if (!asked && !(reviewSkipped && removal.length > 0)) return false;
  const senders = asked && emails?.gate.stop !== undefined ? emails.ofRun.senders : [];
  return [
    ...firingObjectsOf(automation, writes),
    ...senders.map((sender) => sender.objectApiName),
    ...removal,
  ].some((objectApiName) => !surely(objectApiName));
}

/** What the panel's question on the target's automation is asked of. */
export interface AskedOfTheRun {
  /** The objects the graph says the run updates after inserting their records. */
  updated: readonly UpdatedAfterInsert[];
  /** The writes the run makes: the graph's before a row is read, those of the rows then. */
  writes: RunWrites;
  /**
   * Of those, the ones it is asked about when what runs as it makes the
   * others was asked about before: the writes past its graph.
   */
  asked?: RunWrites;
  /** What the run knows of its rows once its gate has them; absent before. */
  rows?: 'read' | 'counted';
  /** The run's entry in the audit trail, told what the question asks about. */
  audit: Pick<ForgeRunAudit, 'automationRead'>;
}

/**
 * What a question put at the write gate is made of: the objects the rows are
 * updated in, of those the graph says are, and the bypasses that keep quiet
 * what runs as the rows go in. Of the writes the graph says the run makes, it
 * is what the question put before a row is read is made of.
 */
export function askedOfTheRows(
  automation: Pick<ForgeTargetAutomation, 'objects'>,
  updated: readonly UpdatedAfterInsert[],
  rowWrites: RunWrites,
): {
  inserted: (objectApiName: string) => boolean;
  updated: UpdatedAfterInsert[];
  bypasses: string[];
} {
  return {
    inserted: (objectApiName) => rowWrites(objectApiName, 'insert'),
    updated: updated.filter((object) => rowWrites(object.objectApiName, 'update')),
    bypasses: bypassesOfWrites(automation, rowWrites),
  };
}

/**
 * What a clone of the panel is told of the last one between the same two orgs
 * that copied the same records: read from the history, whose entries hold the
 * ids of what each created, or name the journal that does, and from the plans
 * kept of the parts of a clone the history dropped. In a module of its own so
 * that the handler only calls it.
 */

import {
  forgeRemovalPlanLeft,
  forgeRunInLine,
  forgeRunRecordsLeft,
  runsInItsLine,
  sweepLookedEverywhere,
  type EarlierCopies,
  type ForgeConfig,
  type ForgeExecutionResult,
  type ForgeGraph,
  type ForgeRemovalPlan,
  type ForgeRunObjectRecords,
} from '@sandforge/shared';
import { countInTargetOver } from '../../core/common/earlierCopies.js';
import type { PagedReads } from '../../core/common/soqlQueryHelper.js';
import { earlierCloneCopies, type KeptClone } from '../../modules/forge/earlierClones.js';
import type { ForgeWriteBoundary } from '../../modules/forge/ForgeExecutor.js';

/** A plan that keeps the ids of its run in a journal. */
type PlanInJournal = ForgeRemovalPlan & Required<Pick<ForgeRemovalPlan, 'inJournal'>>;

/** The clone about to write, and where its earlier ones are kept. */
export interface PanelClone {
  config: Pick<ForgeConfig, 'sourceOrgId' | 'targetOrgId' | 'inputMode' | 'objectSoqlFilters'>;
  graph: Pick<ForgeGraph, 'nodes'>;
  /** The runs kept, newest first. */
  history: readonly ForgeExecutionResult[];
  /** The plans kept of runs, those the history dropped among them. */
  plans: () => Promise<readonly ForgeRemovalPlan[]>;
  /** An entry with its ids, read back from its journal where that holds them. */
  withIdsOf: (
    entry: ForgeExecutionResult,
  ) => Promise<{ entry: ForgeExecutionResult } | { gone: string }>;
  /** What a run whose plan names its journal left, read from there. */
  recordsOf: (
    plan: PlanInJournal,
  ) => Promise<{ records: readonly ForgeRunObjectRecords[] } | { gone: string }>;
  target: () => Promise<PagedReads>;
  /** Told of the requests each count sends the target: priced with the run's. */
  onSent: (requests: number) => void;
}

/** When a run started: what is kept of it says when it ended, and how long it took. */
function startOf({
  timestamp,
  duration,
}: Pick<ForgeExecutionResult, 'timestamp' | 'duration'>): string {
  const ended = Date.parse(timestamp);
  return Number.isNaN(ended) ? timestamp : new Date(ended - (duration || 0)).toISOString();
}

const startsFirst = (a: string, b: string): number => Date.parse(a) - Date.parse(b);

/**
 * The clones of the history between the two orgs, newest first, each read as
 * it is asked for: a run with the parts that took it up and its retries
 * (`runsInItsLine`), which are an entry each and one clone.
 */
async function* clonesOf({
  config,
  history,
  plans,
  withIdsOf,
  recordsOf,
}: Pick<
  PanelClone,
  'config' | 'history' | 'plans' | 'withIdsOf' | 'recordsOf'
>): AsyncGenerator<KeptClone> {
  const ofThePair = (run: ForgeExecutionResult): boolean =>
    run.sourceOrgId === config.sourceOrgId && run.targetOrgId === config.targetOrgId;
  const listed = new Set(history.map(({ forgeId }) => forgeId));
  let dropped: ForgeRemovalPlan[] | undefined;
  const read = new Set<string>();
  for (const last of history) {
    if (read.has(last.forgeId) || !ofThePair(last)) continue;
    dropped ??= (await plans()).filter(({ forgeId }) => !listed.has(forgeId));
    const runs = [...history, ...dropped].map(forgeRunInLine);
    const { inLine } = runsInItsLine(last.forgeId, runs, new Map());
    const left: ForgeRunObjectRecords[] = [];
    const unanswered: NonNullable<ForgeExecutionResult['mayHaveBeenWritten']> = [];
    const tables: Array<Record<string, string>> = [];
    const starts: string[] = [];
    for (const part of history) {
      if (!inLine.has(part.forgeId) || !ofThePair(part)) continue;
      read.add(part.forgeId);
      starts.push(startOf(part));
      // A run whose journal is gone names no record: none can be told of it.
      const ids = await withIdsOf(part);
      if ('gone' in ids) continue;
      left.push(...forgeRunRecordsLeft(ids.entry));
      // A removal that went through it, or a sweep of a run that had nothing
      // else to remove, looked for them and said what it left: asked again,
      // the clone was held for ever by a run whose removal it named.
      if (ids.entry.undo === undefined && !sweepLookedEverywhere(ids.entry.sweep)) {
        unanswered.push(...(ids.entry.mayHaveBeenWritten ?? []));
      }
      tables.push(ids.entry.idRemapTable ?? {});
    }
    // A plan names no source record: the tables of the parts after it do,
    // each part being handed those the parts before it wrote.
    for (const plan of dropped) {
      if (!inLine.has(plan.forgeId) || plan.targetOrgId !== config.targetOrgId) continue;
      starts.push(startOf(plan));
      const { inJournal } = plan;
      const kept = inJournal
        ? await recordsOf({ ...plan, inJournal })
        : { records: forgeRemovalPlanLeft(plan) };
      if ('records' in kept) left.push(...kept.records);
    }
    yield {
      startedAt: starts.sort(startsFirst)[0] ?? startOf(last),
      left,
      unanswered,
      tables,
      filters: last.config?.objectSoqlFilters,
    };
  }
}

/** What the last clone left of what this one inserts again; nothing when none did. */
export async function earlierClonesOf(
  { objects }: Pick<ForgeWriteBoundary, 'objects'>,
  clone: PanelClone,
): Promise<EarlierCopies | undefined> {
  const roots = new Set(
    clone.graph.nodes.filter(({ level }) => level === 0).map(({ objectApiName }) => objectApiName),
  );
  const count = countInTargetOver(clone.target);
  return earlierCloneCopies(
    clonesOf(clone),
    {
      objects,
      asked: (name) => clone.config.inputMode === 'org' || roots.has(name),
      filters: clone.config.objectSoqlFilters,
    },
    (objectApiName, ids) => {
      clone.onSent(Math.ceil(ids.length / 200));
      return count(objectApiName, ids);
    },
  );
}

/**
 * What a clone of the panel is told of the last one between the same two orgs
 * that copied the same records: read from the history, whose entries hold the
 * ids of what each created, or name the journal that does. In a module of its
 * own so that the handler only calls it.
 */

import {
  forgeRunRecordsLeft,
  sweepLookedEverywhere,
  type EarlierCopies,
  type ForgeConfig,
  type ForgeExecutionResult,
  type ForgeGraph,
} from '@sandforge/shared';
import { countInTargetOver } from '../../core/common/earlierCopies.js';
import type { PagedReads } from '../../core/common/soqlQueryHelper.js';
import { earlierCloneCopies, type KeptClone } from '../../modules/forge/earlierClones.js';
import type { ForgeWriteBoundary } from '../../modules/forge/ForgeExecutor.js';

/** The clone about to write, and where its earlier ones are kept. */
export interface PanelClone {
  config: Pick<ForgeConfig, 'sourceOrgId' | 'targetOrgId' | 'inputMode' | 'objectSoqlFilters'>;
  graph: Pick<ForgeGraph, 'nodes'>;
  /** The runs kept, newest first. */
  history: readonly ForgeExecutionResult[];
  /** An entry with its ids, read back from its journal where that holds them. */
  withIdsOf: (
    entry: ForgeExecutionResult,
  ) => Promise<{ entry: ForgeExecutionResult } | { gone: string }>;
  target: () => Promise<PagedReads>;
  /** Told of the requests each count sends the target: priced with the run's. */
  onSent: (requests: number) => void;
}

/** When a run of the history started: an entry says when it ended, and how long it took. */
function startOf({ timestamp, duration }: ForgeExecutionResult): string {
  const ended = Date.parse(timestamp);
  return Number.isNaN(ended) ? timestamp : new Date(ended - (duration || 0)).toISOString();
}

/** The clones of the history between the two orgs, each read as it is asked for. */
async function* clonesOf({
  config,
  history,
  withIdsOf,
}: Pick<PanelClone, 'config' | 'history' | 'withIdsOf'>): AsyncGenerator<KeptClone> {
  for (const kept of history) {
    if (kept.sourceOrgId !== config.sourceOrgId || kept.targetOrgId !== config.targetOrgId) {
      continue;
    }
    // A run whose journal is gone names no record: none can be told of it.
    const read = await withIdsOf(kept);
    if ('gone' in read) continue;
    yield {
      startedAt: startOf(kept),
      left: forgeRunRecordsLeft(read.entry),
      // A removal that went through it, or a sweep of a run that had nothing
      // else to remove, looked for them and said what it left: asked again,
      // the clone was held for ever by a run whose removal it named.
      unanswered:
        read.entry.undo === undefined && !sweepLookedEverywhere(read.entry.sweep)
          ? read.entry.mayHaveBeenWritten
          : undefined,
      table: read.entry.idRemapTable ?? {},
      filters: kept.config?.objectSoqlFilters,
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

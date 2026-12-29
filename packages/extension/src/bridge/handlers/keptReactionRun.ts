/**
 * A run of this machine as the read of what its target did because of it is
 * told of it (`run:reaction`), and why one cannot be read: a Sync or a Seed
 * run from its file, which the two keep alike, a clone from its history entry.
 */

import type { ForgeExecutionResult } from '@sandforge/shared';
import type { SweepInput } from '../../modules/forge/ForgeRunSweep.js';
import { restCallsOpen } from '../../modules/sync/inFlightCall.js';
import type { SyncRunKept } from '../../modules/sync/SyncRunCreations.js';
import type { ReactionRun } from './RunReactionHandler.js';

/** Nothing of the run is kept on this machine. */
export const REACTION_NOT_KEPT = {
  refused:
    'Nothing this run wrote is kept on this machine: what the org did because of it cannot be ' +
    'told from the rest.',
  code: 'NOT_KEPT',
};

/** The run has not ended. */
export const REACTION_RUNNING = {
  refused: 'The run is still writing: read what the org did once it has ended.',
  code: 'RUNNING',
};

/** The run created and wrote over nothing. */
const REACTION_NOTHING_WRITTEN = {
  refused: 'The run created and wrote over no record: nothing the org made is tied to it.',
  code: 'NOTHING_WRITTEN',
};

/**
 * `run` as the read is told of it.
 *
 * @param inputOf - What a sweep of it is told, as its module builds it.
 */
export function keptReactionRun(
  run: SyncRunKept,
  inputOf: ReactionRun['inputOf'],
): ReactionRun | { refused: string; code: string } {
  const wrote = [...run.created, ...(run.overwritten ?? [])].some(({ ids }) => ids.length > 0);
  if (!wrote) return REACTION_NOTHING_WRITTEN;
  return {
    targetOrgId: run.targetOrgId,
    runUserId: run.runUserId,
    takenBack: (run.removal?.removalSpans ?? []).length > 0 || run.removal?.undo !== undefined,
    callsOpen: restCallsOpen(run).length > 0 || (run.jobs ?? []).length > 0,
    inputOf,
  };
}

/**
 * The clone `entry` as the read is told of it.
 *
 * @param kept - Whether a part of it still writes its journal; the calls the
 *   journal names whose answer never came; and what a sweep of it is told, or
 *   why its ids cannot be read.
 */
export function cloneReactionRun(
  entry: ForgeExecutionResult | undefined,
  kept: {
    writing: (journalId: string) => boolean;
    callsOpen: (journalId: string) => number;
    inputOf: (
      entry: ForgeExecutionResult,
      ...read: Parameters<ReactionRun['inputOf']>
    ) => Promise<SweepInput | { gone: string }>;
  },
): ReactionRun | { refused: string; code: string } {
  if (!entry?.targetOrgId || !entry.idRemapCreated) return REACTION_NOT_KEPT;
  const { journalId } = entry;
  if (journalId !== undefined && kept.writing(journalId)) return REACTION_RUNNING;
  let callsOpen = false;
  try {
    callsOpen = journalId !== undefined && kept.callsOpen(journalId) > 0;
  } catch {
    // A journal gone names no call: its ids are said gone by the read itself.
  }
  return {
    targetOrgId: entry.targetOrgId,
    runUserId: entry.runUserId,
    takenBack: entry.undo !== undefined || (entry.removalSpans ?? []).length > 0,
    callsOpen,
    inputOf: async (conn, read) => {
      const input = await kept.inputOf(entry, conn, read);
      if ('gone' in input) throw new Error(input.gone);
      return input;
    },
  };
}

/**
 * When a run that names no record it created wrote to its target, for a
 * sweep of it to look there.
 *
 * A run is dated by the records it created, as the target dates them. One
 * whose calls all lost their answer names none: its sweep was refused for want
 * of a window, though those calls may have left records in the target, and a
 * clone of the same records told its user to make that sweep first. Its calls
 * went at the times its journal gives, or, of a run whose journal is gone,
 * between when it began and when it ended.
 */
import type { ForgeExecutionResult, ForgeWrittenBetween } from '@sandforge/shared';
import { writesWindow, type RunWrites } from '../seed/seedRunSweep.js';
import type { ForgeRunJournal } from './ForgeRunJournal.js';

/** What this reads of the run: which part of which journal it is, and when it was recorded. */
type RunOfCalls = Pick<
  ForgeExecutionResult,
  'journalId' | 'journalPart' | 'timestamp' | 'duration'
>;

/** What this asks of the journals of clones. */
type JournalsOfDates = Pick<ForgeRunJournal, 'present' | 'pathOf' | 'writeBoundsAt'>;

/** When the calls of `run` went, by its journal, on this machine's clock, and that clock's distance from the org's. */
async function callsInItsJournal(
  { journalId, journalPart }: RunOfCalls,
  journals: JournalsOfDates | undefined,
): Promise<Pick<RunWrites, 'at' | 'lastAt' | 'clock'> | undefined> {
  // Asked of a journal that is gone, the store would open an empty one.
  if (!journals || !journalId || !(await journals.present([journalId])).has(journalId)) {
    return undefined;
  }
  const { calls, clock } = journals.writeBoundsAt(journals.pathOf(journalId), journalPart);
  return calls && { ...calls, ...(clock ? { clock } : {}) };
}

/**
 * The window of the writes of `run`, on the org's clock: from its first call,
 * as its journal says it went, to its last, or to the end of the run when it
 * is later — a call that broke was sent before it, and the org may have run it
 * until then. Of a run whose journal is gone, or names no call, from when it
 * began to when it ended. Undefined when neither is told, or the org's clock
 * cannot be read.
 *
 * @param serverTime - The org's clock now, asked when the journal kept no reading of it.
 */
export async function datedByItsCalls(
  run: RunOfCalls,
  journals: JournalsOfDates | undefined,
  serverTime: () => Promise<string>,
): Promise<ForgeWrittenBetween | undefined> {
  const calls = await callsInItsJournal(run, journals).catch(() => undefined);
  const ended = Date.parse(run.timestamp);
  // A run a closed window stopped is recorded as of when its part began, for no
  // length of time: only its journal says when its calls went.
  const ran = Number.isFinite(ended) && run.duration > 0;
  if (!calls && !ran) return undefined;
  const at = calls?.at ?? new Date(ended - run.duration).toISOString();
  const last = Math.max(Date.parse(calls?.lastAt ?? at), ran ? ended : Number.NEGATIVE_INFINITY);
  try {
    return await writesWindow({
      ...calls,
      at,
      lastAt: new Date(last).toISOString(),
      serverTime,
    });
  } catch {
    return undefined;
  }
}

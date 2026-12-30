/**
 * A past run as its removal will have it, for what is listed before it.
 *
 * A removal first looks in the target for the calls the run had under way,
 * and takes what it finds as the run's. What is listed before the user types
 * the org's name is read without writing anything, and was read without those
 * records: the ones a sweep would take named them as the work of the target's
 * automation, and what the target runs was not read on an object only that
 * call wrote.
 */
import type { ForgeExecutionResult } from '@sandforge/shared';
import type { Connection } from 'jsforce';
import { inFlightTargetOf, tookSome } from './ForgeInFlight.js';
import type { ForgeRunJournal } from './ForgeRunJournal.js';
import { heardInEntry, idsOfBoth } from './journalEntry.js';
import type { RunsDuring } from './runsBesideCalls.js';

/**
 * `entry` with the ids of the records the target holds of the calls its run
 * never had an answer of, looked for as its removal looks for them, and kept
 * nowhere: `entry` itself when no call is open, or when a removal would look
 * for none — a run removed before, a journal another part of it wrote last or
 * that cannot be read. Throws when the target cannot be read for them: the
 * removal is refused then.
 *
 * @param connect - The target, reached only when there is a call to look for.
 * @param otherRuns - The other runs of this machine there (`InFlightTarget.otherRuns`).
 */
export async function withCallsFound(
  entry: ForgeExecutionResult,
  journal: ForgeRunJournal | undefined,
  connect: () => Promise<Connection>,
  otherRuns: RunsDuring,
): Promise<ForgeExecutionResult> {
  const { journalId, journalPart } = entry;
  if (!journal || !journalId || journalPart === undefined) return entry;
  if (!entry.idRemapCreated || entry.undo) return entry;
  try {
    if ((await journal.lastEnd(journalId))?.forgeId !== entry.forgeId) return entry;
    if (journal.callsInFlight(journalId) === 0) return entry;
  } catch {
    return entry;
  }
  const target = inFlightTargetOf(await connect(), otherRuns, { leaveOpen: true });
  const held = journal.addingInMemory(journal.pathOf(journalId));
  const reconciled = await held.reconcile(journalId, target, heardInEntry(entry));
  const more = tookSome(reconciled) || reconciled.heard !== undefined;
  const ids = more ? await held.idsOf(journalId, journalPart) : undefined;
  if (!ids) return entry;
  return {
    ...entry,
    // Its ids are with it from here on, whichever kept them, and those a Bulk
    // API job wrote that no row was matched to: left out, the sweep named
    // them as the work of the target's automation.
    remapInJournal: undefined,
    ...idsOfBoth(entry, ids),
  };
}

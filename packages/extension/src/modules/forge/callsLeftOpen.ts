/**
 * The calls of a clone its target may have run and never answered, for a
 * sweep of the run to look at their objects.
 *
 * A window closed during a call leaves a run that names no row of it: its
 * summary was never made, and only its journal says the call went. The list
 * read before a removal, told of the summary alone, looked at no object that
 * call alone wrote, and named none of the records left there, while the
 * removal said some may be left.
 */
import type { ForgeExecutionResult } from '@sandforge/shared';
import type { ForgeRunJournal } from './ForgeRunJournal.js';
import type { SweepInput } from './ForgeRunSweep.js';
import { unansweredOf } from './handWorkOfCalls.js';

/** What this reads of the run: which it is, its journal, its records and its lost rows. */
type RunWithCalls = Pick<
  ForgeExecutionResult,
  'forgeId' | 'journalId' | 'mayHaveBeenWritten' | 'idRemapTable'
>;

/** What this asks of the journals of clones. */
type JournalsOfCalls = Pick<
  ForgeRunJournal,
  'lastEnd' | 'pathOf' | 'calledObjectsAt' | 'openCallsAt'
>;

/**
 * The objects of the calls of `run` still open in its journal, and how many
 * rows of each no record is known of. A record the target was just found to
 * hold of such a call (`withCallsFound`) counts no more. With them, of the
 * objects the journal names none of, what the run says itself of its lost
 * answers; and that alone where its journal has none open, was written last by
 * another part of the run, or cannot be read.
 */
export async function callsLeftOpen(
  run: RunWithCalls,
  journals: JournalsOfCalls | undefined,
): Promise<Pick<SweepInput, 'calledObjects' | 'unansweredRows'>> {
  const said = unansweredOf(run.mayHaveBeenWritten);
  const { journalId } = run;
  if (!journals || journalId === undefined) return said;
  try {
    if ((await journals.lastEnd(journalId))?.forgeId !== run.forgeId) return said;
    const file = journals.pathOf(journalId);
    const calledObjects = journals.calledObjectsAt(file);
    if (calledObjects.length === 0) return said;
    const named = new Set(Object.keys(run.idRemapTable ?? {}));
    // An upsert, whose calls a journal of an older version does not keep, is
    // told of by the run alone.
    const kept = new Set(calledObjects.map((name) => name.toLowerCase()));
    const beside = (name: string): boolean => !kept.has(name.toLowerCase());
    return {
      calledObjects: [...calledObjects, ...(said.calledObjects ?? []).filter(beside)],
      unansweredRows: [
        ...journals.openCallsAt(file, named),
        ...(said.unansweredRows ?? []).filter(({ objectApiName }) => beside(objectApiName)),
      ],
    };
  } catch {
    return said;
  }
}

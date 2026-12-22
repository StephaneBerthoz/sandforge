/**
 * What a sweep of a clone is told that its created records do not say: when
 * its calls went, for a run that created none, and the objects of the calls
 * whose answer it lost.
 */

import { existsSync } from 'node:fs';
import type { Connection } from 'jsforce';

import { journalDirOf } from '../journalDir.js';
import type { RunSummary } from './sweepCli.js';
import { nodeRunJournal, type ForgeRunJournal } from '../../src/modules/forge/ForgeRunJournal.js';
import { removalOrg } from '../../src/modules/forge/ForgeRunRemoval.js';
import type { RunWrites } from '../../src/modules/seed/seedRunSweep.js';

/** What these read of a summary: its journal, which part of it the summary is of, and its lost calls. */
type JournaledRun = Pick<RunSummary, 'journal' | 'part'> & {
  result: Pick<RunSummary['result'], 'mayHaveBeenWritten'>;
};

/**
 * When the calls of a clone went, as its journal keeps them, and the org's
 * clock to read them on. Nothing for a run whose journal is gone, or that
 * sent none.
 */
export function callWritesOf(
  conn: Connection,
  summary: JournaledRun,
  journals: ForgeRunJournal = nodeRunJournal(journalDirOf()),
): RunWrites | undefined {
  if (summary.journal === undefined || !existsSync(summary.journal)) return undefined;
  const { calls } = journals.writeBoundsAt(summary.journal, summary.part);
  return calls && { ...calls, serverTime: removalOrg(conn, 'sandforge clone --sweep').serverTime };
}

/**
 * The objects of the calls whose answer the run never kept, for its sweep to
 * look at (`SweepInput.calledObjects`): none of its records names them. From
 * its journal, a run killed during a call having printed no summary; from the
 * summary once the journal is gone.
 */
export function calledObjectsOf(
  summary: JournaledRun,
  journals: ForgeRunJournal = nodeRunJournal(journalDirOf()),
): string[] {
  return summary.journal !== undefined && existsSync(summary.journal)
    ? journals.calledObjectsAt(summary.journal)
    : (summary.result.mayHaveBeenWritten ?? []).map((lost) => lost.objectApiName);
}

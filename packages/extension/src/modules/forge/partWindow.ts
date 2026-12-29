/**
 * The window a verification counts a clone's records in, of a run that took up
 * another where it stopped: from the first record it created itself.
 *
 * A clone of the whole org dates its first write by the records its user
 * created since a while before it began (`ForgeExecutor.readWrittenBetween`).
 * Killed, then resumed within ten minutes, it was dated from what the part
 * before it had written, and its verification said that part's records were
 * created "during the run" past what the run wrote: a double write, of a run
 * whose every record was there once.
 */

import type { ForgeExecutionResult, ForgeWrittenBetween } from '@sandforge/shared';

import type { RunToVerify } from './RunVerifier.js';

/** What a verification is told of when a run wrote (`RunToVerify`). */
export type WindowToVerify = Pick<RunToVerify, 'runStartedAt' | 'runEndedAt' | 'takenUp'>;

/**
 * The window of a run the target dated.
 *
 * @param dated - When it wrote, as its summary or its history entry says it.
 * @param part - Its part of the run's journal, from 0: past it, the run took
 *   up another.
 * @param own - When that part alone wrote, as the journal and the target say
 *   it (`ForgeRunJournal.writtenBetween`), where the journal is still there.
 */
export function windowOfThePart(
  dated: ForgeWrittenBetween,
  part: number | undefined,
  own: ForgeWrittenBetween | undefined,
): WindowToVerify {
  const first = Date.parse(dated.first);
  const runEndedAt = new Date(dated.last);
  if (!part) return { runStartedAt: new Date(first), runEndedAt };
  const itsOwn = Date.parse(own?.first ?? '');
  // Never past its last write: a journal the target answers no more is left aside.
  const runStartedAt =
    itsOwn > first && itsOwn <= runEndedAt.getTime() ? new Date(itsOwn) : new Date(first);
  return { runStartedAt, runEndedAt, takenUp: true };
}

/**
 * The window of the run of a history entry: its end as the target dated it, as
 * its removal reads it. One a closed window stopped is dated from its journal,
 * by its own part's span alone, since the records its user created in it are
 * counted against what the part wrote; one nothing dates, by when it was
 * recorded.
 *
 * @param datedBy - Reads from the run's journal when its part alone wrote.
 */
export async function windowOfEntry(
  entry: Pick<ForgeExecutionResult, 'writtenBetween' | 'journalId' | 'journalPart' | 'timestamp'>,
  datedBy: (part: {
    journalId?: string;
    part?: number;
    scope: 'part';
  }) => Promise<ForgeWrittenBetween | undefined>,
): Promise<WindowToVerify | Pick<RunToVerify, 'runRecordedAt'>> {
  const { writtenBetween, journalId, journalPart } = entry;
  const itsOwn =
    writtenBetween && !journalPart
      ? undefined
      : await datedBy({ journalId, part: journalPart, scope: 'part' });
  const dated = writtenBetween ?? itsOwn;
  return dated
    ? windowOfThePart(dated, journalPart, itsOwn)
    : { runRecordedAt: new Date(entry.timestamp) };
}

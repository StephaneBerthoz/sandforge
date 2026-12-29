/**
 * When the run a summary is of wrote, for `clone --verify`: what the changes
 * since the run, and the records its user created past those it wrote, are
 * read against. See `partWindow` for a run that took up another.
 */

import { existsSync } from 'node:fs';
import type { Connection } from 'jsforce';

import { nodeRunJournal, type ForgeRunJournal } from '../../src/modules/forge/ForgeRunJournal.js';
import { windowOfThePart, type WindowToVerify } from '../../src/modules/forge/partWindow.js';
import type { RunToVerify } from '../../src/modules/forge/RunVerifier.js';
import { journalDirOf } from '../journalDir.js';
import { recordedAhead } from '../removal/writtenOver.js';
import type { RunSummary } from '../removal/sweepCli.js';
import { datedFromItsJournal } from './remove.js';

/** What a verification is told of when the run wrote, dated or only recorded. */
type WhenItWrote = WindowToVerify & Pick<RunToVerify, 'runRecordedAt' | 'runRecordedAheadMs'>;

/**
 * The window of the run `summary` is of, by the target's own dates: those the
 * run kept, held for a part that took up another to what the journal says the
 * part itself wrote; those read from its journal where it kept none, its part's
 * alone when it names one. A run nothing dates is said by when it was recorded.
 */
export async function windowToVerify(
  conn: Connection,
  summary: RunSummary,
  journals: ForgeRunJournal = nodeRunJournal(journalDirOf()),
): Promise<WhenItWrote> {
  const { journal, part } = summary;
  const kept = summary.result.writtenBetween;
  const own =
    part !== undefined && journal !== undefined && existsSync(journal) && (part > 0 || !kept)
      ? await journals.writtenBetweenAt(journal, conn, part)
      : undefined;
  const dated =
    kept ?? own ?? (await datedFromItsJournal(conn, summary, journals)).result.writtenBetween;
  if (dated) return windowOfThePart(dated, part, own);
  return summary.finishedAt
    ? { runRecordedAt: new Date(summary.finishedAt), ...recordedAhead(summary) }
    : {};
}

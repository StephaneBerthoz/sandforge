/**
 * What a restore did, as its answer says it in a sentence: each of its counts
 * that is not zero has its words. One stopped once the org had refused rows
 * said how many it had put back and that the same restore puts back the rest,
 * and named none of those refused.
 */

import type { DataOpsRollbackResponse } from '@sandforge/shared';
import type { CopiesLeftToTheirEvent } from './invitedCopies.js';
import { latestGivenBack, type ChangedSinceCount } from './keptSince.js';
import type { ValuesNotPutBack } from './putBackWithout.js';
import type { BackFromTheBin } from './restoreBin.js';
import type { NotHeldTally } from './restoreDiff.js';
import type { KeptAsChanged } from './restoreKeptChanged.js';
import type { RowRefusals } from './rowRefusals.js';

type Answer = DataOpsRollbackResponse['payload'];

/** How a restore ended, and what it counted. */
export interface RestoreDone extends Required<
  Pick<Answer, 'status' | 'totalRestored' | 'totalFailed' | 'totalUnchanged'>
> {
  /** Whether a Stop ended it before every batch was written. */
  cancelled: boolean;
  /** Whether a command line started it, whose words name its options. */
  onCommandLine: boolean;
}

/** What counts the rest, each with words of its own. */
export interface RestoreTallies {
  fromTheBin: Pick<BackFromTheBin, 'words' | 'unwrittenWords'>;
  /** The rows it did not put back: refused, or left as someone changed them while their call waited. */
  refusals: Pick<RowRefusals, 'failedWords'>;
  notHeld: Pick<NotHeldTally, 'sentence'>;
  notTaken: Pick<ValuesNotPutBack, 'sentence'>;
  leftAsHeld: { inWhichFields(): string };
  copiesLeft: Pick<CopiesLeftToTheirEvent, 'sentence'>;
  /** The records it left, changed since the Sync run its backup is of, or as the masking wrote. */
  keptChanged: Pick<KeptAsChanged, 'sentence'>;
  /** Of a masking's backup, the records given what someone typed before it wrote over them. */
  changedSince: ChangedSinceCount | undefined;
}

/** How it ended, with what it put back, and the rows it did not. */
function endedWords(
  done: RestoreDone,
  { fromTheBin, refusals }: Pick<RestoreTallies, 'fromTheBin' | 'refusals'>,
): string {
  const { status, cancelled, totalRestored, totalFailed } = done;
  const refused = totalFailed > 0 ? `, ${refusals.failedWords(totalFailed)}` : '';
  if (cancelled) {
    return (
      `Rollback cancelled: ${fromTheBin.words(totalRestored, 'records ')} before the cancel` +
      `${refused}; the rest still hold the values they had, and the same restore puts them back`
    );
  }
  if (refused) return `Rollback ${status}: ${fromTheBin.words(totalRestored, '')}${refused}`;
  // Records held back, changed since the Sync run, set again by the org's
  // automation or short of a value: partial, and not completed.
  return (
    `Rollback ${status === 'partial' ? 'partial' : 'completed'}: ` +
    fromTheBin.words(totalRestored, 'records ')
  );
}

/** The sentence of a restore's answer, on its records. */
export function restoreSentence(done: RestoreDone, tallies: RestoreTallies): string {
  const { fromTheBin, notHeld, notTaken, leftAsHeld, copiesLeft, keptChanged, changedSince } =
    tallies;
  const { totalUnchanged, onCommandLine } = done;
  return (
    endedWords(done, tallies) +
    notHeld.sentence() +
    notTaken.sentence() +
    latestGivenBack(changedSince ?? { latest: 0 }) +
    (totalUnchanged > 0
      ? `; ${totalUnchanged} already held the backup's values${leftAsHeld.inWhichFields()} ` +
        `and were not written${fromTheBin.unwrittenWords()}`
      : '') +
    copiesLeft.sentence() +
    keptChanged.sentence(onCommandLine)
  );
}

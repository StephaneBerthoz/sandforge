/**
 * What stops an act that puts records back when a masking left stopped on the
 * org could not be told of them, told by what the extension says of it, for
 * the panel to say it in its own language.
 *
 * Any act that gives values back may end on it: a restore, a rewind and its
 * undo, the undo of an emptying, the removal of a Sync run. Each page reads
 * its refusals with wordings of its own, and takes these in: the extension
 * writes them in one place, `restoredRuns.ts`, in English, for the command
 * line and the log too. They are recognized here word for word, so one changed
 * where it is written is changed here with it: `maskingUntoldWords.test.ts`,
 * in the extension, reads both.
 */

import { wording, wordsIn, type SyncNoteWords, type Wording } from './wordings.js';

/** The sentences of such a refusal: what was not put back, why, and what to do. */
export const MASKING_UNTOLD: readonly Wording[] = [
  wording(
    'common.stoppedMasking.refused.maskingNotTold',
    'No more {{apiName}} records were put back: a masking left stopped on this org would leave ' +
      'them unmasked once resumed.',
  ),
  wording(
    'common.stoppedMasking.refused.maskingNotToldAny',
    'No more records were put back: a masking left stopped on this org would leave them unmasked ' +
      'once resumed.',
  ),
  wording(
    'common.stoppedMasking.refused.journalUnopened',
    'Its journal, {{path}}, could not be opened ({{why}}): close what holds it, or give yourself ' +
      'the right to read it.',
  ),
  wording(
    'common.stoppedMasking.refused.placeNotKept',
    'Where it stopped could not be kept ({{why}}): free room on the disk.',
  ),
  wording('common.stoppedMasking.refused.journalUnread', 'Its journal was not read ({{why}}).'),
  wording('common.stoppedMasking.refused.startAgain', 'Then start this again.'),
  wording(
    'common.stoppedMasking.refused.setNotTold',
    'No more {{apiName}} records were put back: the masking in slices {{_}} is still open, and ' +
      'those it has to mask again could not be noted — {{why}}. Free room on the disk and restore ' +
      'again, or give that masking up first.',
  ),
];

/**
 * What stopped an act before it put back records a stopped masking could not
 * be told of, for a page that is refused nothing else in sentences.
 *
 * @param text - The refusal as the extension wrote it.
 * @returns Its sentences in order, or nothing when a part of it is not known.
 */
export function maskingUntoldWords(text: string): SyncNoteWords[] | undefined {
  return wordsIn(text, MASKING_UNTOLD);
}

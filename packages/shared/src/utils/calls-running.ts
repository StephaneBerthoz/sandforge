/**
 * The calls an org may still be running of a run that stopped, told by what
 * the extension says of them, for the panel to say it in its own language.
 *
 * The extension writes them in English, for the command line too: each call by
 * its object and its records, why it may still run, and when to ask again.
 * Each is recognized here word for word, so one changed where it is written
 * (`modules/sync/unansweredCalls.ts`, in the extension) is changed here with
 * it: `unansweredCalls.words.test.ts`, beside it, reads both.
 */

import { wording, wordsIn, type SyncNoteWords, type Wording } from './wordings.js';

/** From when to ask again, as `callEndsWords` writes it. */
export const FROM_THEN = 'from {{until}}, in about {{minutes}} minute(s)';

const NO_ANSWER =
  'their [delete|update|undelete|insert] got no answer: the org may still be running it, which ' +
  'Salesforce lets last ten minutes at most, and what it writes would come after this read: ask ' +
  `again ${FROM_THEN}`;

const OF_RECORDS = '{{count}} {{apiName}} record(s): ';

const JOB = 'Bulk API job {{job}}';
const DOES = '[deletes|writes]';

/** Each call, with why it may still run. */
export const CALLS_RUNNING: readonly Wording[] = [
  wording('common.callsRunning.noAnswer', `${OF_RECORDS}${NO_ANSWER}`),
  wording(
    'common.callsRunning.noteUnread',
    `Records not known, the note of the call that names them not read ({{why}}): ${NO_ANSWER}`,
  ),
  wording(
    'common.callsRunning.jobOpen',
    `${OF_RECORDS}${JOB}, which ${DOES} them, is open and never closed: it ${DOES} nothing ` +
      'unless it is closed, and is ended when read again from {{until}}',
  ),
  wording(
    'common.callsRunning.jobWorking',
    `${OF_RECORDS}${JOB} is still [deleting|writing] them in the org: ask again once it has ended`,
  ),
  wording(
    'common.callsRunning.jobUnreadUntil',
    `${OF_RECORDS}${JOB}, which ${DOES} them, could not be read back ({{why}}), and may still be ` +
      'running: ask again once the org answers for it, or from {{until}}, when no job of that day ' +
      'is left',
  ),
  wording(
    'common.callsRunning.jobUnread',
    `${OF_RECORDS}${JOB}, which ${DOES} them, could not be read back ({{why}}), and may still be ` +
      'running: ask again once the org answers for it',
  ),
];

/** What a restore waits for: whose calls they are, and that nothing was restored. */
const RESTORE_HELD: readonly Wording[] = [
  wording(
    'common.callsRunning.restoreSync',
    'The Sync run {{_}} stopped as it was writing over records this backup holds, and the org may ' +
      'still be writing them, which would put its values back over the restored ones. Nothing was ' +
      'restored.',
  ),
  wording(
    'common.callsRunning.restoreMasking',
    'A masking of this org stopped as it was writing over records this backup holds, and the org ' +
      'may still be writing them, which would mask them again over the restored values. Nothing ' +
      'was restored.',
  ),
];

/** A restore names them one a sentence, where an undo sets them apart as the items of a list. */
const ONE_CALL: readonly Wording[] = [...CALLS_RUNNING];

/**
 * Where a sentence ends and the next call begins. Read as one text, a job
 * would run over the calls named after it: each is told apart first.
 */
const NEXT_CALL = /\. (?=[\d,]+ \w+ record\(s\): |Records not known, )/;

/**
 * Why a restore is refused while the org may still be running a call of the
 * Sync run its backup is of, or of a masking of its records, for a panel to
 * say it in its own language: whose calls they are first, then each call.
 *
 * @param text - The refusal as the extension wrote it (`RESTORE_CALL_UNDERWAY`).
 * @returns Its sentences in order, or nothing when a part of it is not known.
 */
export function restoreHeldWords(text: string): SyncNoteWords[] | undefined {
  const [held, ...calls] = text.split(NEXT_CALL);
  const said = [wordsIn(`${held}.`, RESTORE_HELD), ...calls.map((call) => wordsIn(call, ONE_CALL))];
  return said.every((words) => words !== undefined) ? said.flat() : undefined;
}

/** The keys the panel must hold words under: what a call still running may be said by. */
export function callsRunningKeys(): string[] {
  return [...RESTORE_HELD, ...CALLS_RUNNING].flatMap(({ keys }) => keys).sort();
}

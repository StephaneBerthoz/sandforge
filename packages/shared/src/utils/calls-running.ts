/**
 * The calls an org may still be running of a run that stopped, told by what
 * the extension says of them, for the panel to say it in its own language.
 *
 * The extension writes them in English, for the command line too: the run that
 * left each call when it is not the one asked about, its object and its
 * records, why it may still run, and when to ask again. Each is recognized
 * here word for word, so one changed where it is written
 * (`modules/sync/unansweredCalls.ts` and `callsOut.ts`, in the extension) is
 * changed here with it: `unansweredCalls.words.test.ts`, beside them, reads
 * both.
 */

import {
  wording,
  wordsIn,
  type SyncNoteWords,
  type Wording,
  type WordingLists,
} from './wordings.js';

/** From when to ask again, as `callEndsWords` writes it. */
export const FROM_THEN = 'from {{until}}, in about {{minutes}} minute(s)';

const NO_ANSWER =
  'their [delete|update|undelete|insert] got no answer: the org may still be running it, which ' +
  'Salesforce lets last ten minutes at most, and what it writes would come after this read: ask ' +
  `again ${FROM_THEN}`;

const OF_RECORDS = '{{count}} {{apiName}} record(s): ';

const JOB = 'Bulk API job {{job}}';
const DOES = '[deletes|writes]';

/** The run that left a call, by the word it is named with. */
const RUNS: readonly Wording[] = [
  wording('common.callsRunning.by.sync', 'a Sync'),
  wording('common.callsRunning.by.realtime', 'a Real-Time session'),
  wording('common.callsRunning.by.seed', 'a Seed run'),
  wording('common.callsRunning.by.empty', 'an emptying'),
  wording('common.callsRunning.by.masking', 'a masking'),
  wording('common.callsRunning.by.restore', 'a restore'),
  wording('common.callsRunning.by.clone', 'a clone'),
  wording('common.callsRunning.by.load', 'a Frozen Dataset load'),
  wording('common.callsRunning.by.removal', 'the deletion of what a run wrote'),
  wording('common.callsRunning.by.cleanup', 'a cleanup'),
  wording('common.callsRunning.by.erasure', 'an erasure'),
  wording('common.callsRunning.by.rewind', 'a rewind'),
  wording('common.callsRunning.by.undo', 'the undo of a rewind'),
  wording('common.callsRunning.by.emptyUndo', 'the undo of an emptying'),
  wording('common.callsRunning.by.autopilot', 'an Autopilot copy'),
  wording('common.callsRunning.by.users', 'a run of sandforge users'),
];

/** Each call by its records, with why it may still run. */
const CALLS: readonly Wording[] = [
  wording('common.callsRunning.noAnswer', `${OF_RECORDS}${NO_ANSWER}`),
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
    'common.callsRunning.jobPriced',
    `${OF_RECORDS}${JOB}, which ${DOES} them, could not be read back ({{why}}), and is priced to ` +
      'have ended by {{until}}: ask again from then',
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

/** Each call, one of another run by that run first. */
export const CALLS_RUNNING: readonly Wording[] = [
  ...CALLS,
  ...[
    'Records not known, the note of the call that names them not read ({{why}}): ',
    'a run whose note does not read ({{why}}): ',
  ].map((unread) => wording('common.callsRunning.noteUnread', `${unread}${NO_ANSWER}`)),
  wording('common.callsRunning.ofRun', '{{run:runs}}, {{call:calls}}'),
];

/** The lists {@link CALLS_RUNNING} holds. */
export const CALLS_RUNNING_LISTS: WordingLists = { runs: RUNS, calls: CALLS };

/** What a restore waits for: whose calls they are, one run after the other. */
const RESTORE_HELD: readonly Wording[] = [
  wording(
    'common.callsRunning.restoreSync',
    'The Sync run {{_}} stopped as it was writing over records this backup holds, and the org may ' +
      'still be writing them, which would put its values back over the restored ones.',
  ),
  wording(
    'common.callsRunning.restoreMasking',
    'A masking of this org stopped as it was writing over records this backup holds, and the org ' +
      'may still be writing them, which would mask them again over the restored values.',
  ),
  wording(
    'common.callsRunning.restoreRestore',
    'A restore of this org stopped as it was putting back records this backup holds, and the org ' +
      'may still be writing them, which would put the values of that restore over this one’s.',
  ),
  wording(
    'common.callsRunning.restoreRun',
    'A run stopped as it was writing to this org, which may still be writing what it was sent ' +
      'over the restored values.',
  ),
  wording(
    'common.callsRunning.restoreOther',
    'A run of SandForge got no answer for a call over records of an object this backup holds, and ' +
      'the org may still be running it, which would come after the restored values.',
  ),
  wording('common.callsRunning.nothingRestored', 'Nothing was restored.'),
];

/** The keys of the sentences a refused restore opens on, before the calls it waits for. */
export const RESTORE_HELD_KEYS: ReadonlySet<string> = new Set(
  RESTORE_HELD.flatMap(({ keys }) => keys),
);

/** A restore names them one a sentence, the last without its full stop. */
const RESTORE: readonly Wording[] = [
  ...RESTORE_HELD,
  ...CALLS_RUNNING,
  ...CALLS_RUNNING.map(({ keys, said }) => wording(keys, `${said}.`)),
];

/**
 * Why a restore is refused while the org may still be running a call of the
 * Sync run its backup is of, of a masking of its records or of another run,
 * for a panel to say it in its own language: whose calls they are first
 * ({@link RESTORE_HELD_KEYS}), then each call.
 *
 * @param text - The refusal as the extension wrote it (`RESTORE_CALL_UNDERWAY`).
 * @returns Its sentences in order, or nothing when a part of it is not known.
 */
export function restoreHeldWords(text: string): SyncNoteWords[] | undefined {
  return wordsIn(text, RESTORE, CALLS_RUNNING_LISTS);
}

/** The keys the panel must hold words under: what a call still running may be said by. */
export function callsRunningKeys(): string[] {
  const said = [...RESTORE_HELD, ...CALLS_RUNNING, ...CALLS, ...RUNS];
  return [...new Set(said.flatMap(({ keys }) => keys))].sort();
}

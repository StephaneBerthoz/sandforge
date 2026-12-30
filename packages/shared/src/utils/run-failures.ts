/**
 * Why a run of any module failed, told by what it says of it: the one line a
 * page has of a run that wrote nothing, in Live Operations and on the page it
 * was started from.
 *
 * The run writes it in English, for the log and the command line too. Each is
 * recognized here word for word, so one changed where it is written is changed
 * here with it: `runFailureSources.test.ts`, in the extension, reads both.
 */

import { countOf, wording, wordsIn, type SyncNoteWords, type Wording } from './wordings.js';

/** Why the target cannot find a record by the field a configuration matches on. */
const NOT_A_KEY: readonly Wording[] = [
  wording('common.runFailed.cause.notInTarget', 'not in the target org'),
  wording(
    'common.runFailed.cause.notFilterable',
    'not filterable, so no read can find a record by it',
  ),
  wording('common.runFailed.cause.formula', 'a formula'),
  wording('common.runFailed.cause.decimals', 'a number with decimals'),
  wording('common.runFailed.cause.textArea', 'a text area'),
  wording('common.runFailed.cause.encrypted', 'encrypted'),
  wording('common.runFailed.cause.multiSelect', 'a multi-select picklist'),
  wording('common.runFailed.cause.dateTime', 'a date and time'),
  wording('common.runFailed.cause.ofType', 'of type {{type}}'),
];

/** Every line a run that failed is told by, beside what the org itself said. */
export const RUN_FAILURE_WORDINGS: readonly Wording[] = [
  wording('common.runFailed.forge', 'Forge execution finished with a failure status.'),
  wording('common.runFailed.notSynced', 'No record could be synced.'),
  wording('common.runFailed.notSeeded', 'The seed wrote no records.'),
  wording('common.runFailed.notCloned', 'No record could be cloned.'),
  wording('common.runFailed.notImported', 'No row could be imported.'),
  wording('common.runFailed.notWritten', 'No record could be written.'),
  wording(
    'common.runFailed.notDeleted',
    '[Nothing|No record] this [run|load] created could be deleted.',
  ),
  wording('common.runFailed.sweepLeft', 'The sweep left records in the org.'),
  wording('common.runFailed.orgRefused', 'The org refused the {{count}} record(s)'),
  wording(
    'common.runFailed.emptying',
    'Nothing the emptying set out to do went through: its result says why.',
  ),
  wording(
    'common.runFailed.rewind',
    'Nothing the rewind set out to write went through: its result says why.',
  ),
  wording(
    'common.runFailed.undo',
    'Nothing the undo set out to write went through: its result says why.',
  ),
  wording('common.runFailed.pipeline', 'Pipeline failed'),
  wording(
    'common.runFailed.pipelineTimeout',
    'Pipeline ran out of time: sandforge.pipeline.timeout stopped it after {{number}} ms.',
  ),
  // What keeps a run of Sync from its first write.
  ...NOT_A_KEY.map(({ keys, said }) =>
    wording(
      ['common.runFailed.matchedOn', ...keys],
      `{{apiName}} is matched on {{field}}, which is ${said}. Match it on another field: its ` +
        "externalId in an SFDMU export, or its matchKey under the configuration's matched objects.",
    ),
  ),
  wording(
    'common.runFailed.matchedUnread',
    'The {{apiName}} records this configuration matches and never writes could not be matched ' +
      'in the target ({{why}}), so nothing was written.',
  ),
  wording(
    'common.runFailed.relatedUnread',
    'The {{apiName}} records related to those of the other objects could not be read from the ' +
      'source ({{why}}), so nothing was written.',
  ),
];

/** Why a run failed: the key of its words, what they hold, and the cause they give in words of their own. */
export interface RunFailureWords {
  key: string;
  params: Record<string, string | number>;
  /** The key of the words under `cause`, for a sentence that gives one. */
  cause?: string;
}

/**
 * Why a run failed, for a panel to say it in its own language.
 *
 * @param text - The line as the run wrote it.
 * @returns What it says, or nothing for what the org said, or a line of no run.
 */
export function runFailureWords(text: string): RunFailureWords | undefined {
  const said: SyncNoteWords[] | undefined = wordsIn(text, RUN_FAILURE_WORDINGS);
  if (said === undefined) return undefined;
  const [{ key, params }, cause] = said;
  return {
    key,
    params: Object.fromEntries(
      Object.entries(params).map(([name, value]) => [
        name,
        name === 'number' ? countOf(String(value)) : (value as string | number),
      ]),
    ),
    ...(cause ? { cause: cause.key } : {}),
  };
}

/** The keys the panel must hold words under: each line a run that failed may be told by. */
export function runFailureKeys(): string[] {
  return [...new Set(RUN_FAILURE_WORDINGS.flatMap(({ keys }) => keys))].sort();
}

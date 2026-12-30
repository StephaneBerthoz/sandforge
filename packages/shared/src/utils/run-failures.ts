/**
 * Why a run of any module failed, told by what it says of it: the one line a
 * page has of a run that wrote nothing, in Live Operations and on the page it
 * was started from. They are read among the refusals (`refusal-words.ts`),
 * which a page fetches with the first one it shows.
 *
 * The run writes it in English, for the log and the command line too. Each is
 * recognized word for word, so one changed where it is written is changed
 * here with it: `runFailureSources.test.ts`, in the extension, reads both.
 */

import { wording, type Wording } from './wordings.js';

/** Why the target cannot find a record by the field a configuration matches on. */
export const NOT_A_KEY: readonly Wording[] = [
  wording('refusals.notAKey.notInTarget', 'not in the target org'),
  wording('refusals.notAKey.notFilterable', 'not filterable, so no read can find a record by it'),
  wording('refusals.notAKey.formula', 'a formula'),
  wording('refusals.notAKey.decimals', 'a number with decimals'),
  wording('refusals.notAKey.textArea', 'a text area'),
  wording('refusals.notAKey.encrypted', 'encrypted'),
  wording('refusals.notAKey.multiSelect', 'a multi-select picklist'),
  wording('refusals.notAKey.dateTime', 'a date and time'),
  wording('refusals.notAKey.ofType', 'of type {{type}}'),
];

/** Every line a run that failed is told by, beside what the org itself said. */
export const RUN_FAILED: readonly Wording[] = [
  wording('refusals.runFailed.forge', 'Forge execution finished with a failure status.'),
  wording('refusals.runFailed.notSynced', 'No record could be synced.'),
  wording('refusals.runFailed.notSeeded', 'The seed wrote no records.'),
  wording('refusals.runFailed.notCloned', 'No record could be cloned.'),
  wording('refusals.runFailed.notImported', 'No row could be imported.'),
  wording('refusals.runFailed.notWritten', 'No record could be written.'),
  wording(
    'refusals.runFailed.notDeleted',
    '[Nothing|No record] this [run|load] created could be deleted.',
  ),
  wording('refusals.runFailed.sweepLeft', 'The sweep left records in the org.'),
  wording('refusals.runFailed.orgRefused', 'The org refused the {{number}} record(s)'),
  wording(
    'refusals.runFailed.changedMeanwhile',
    '{{number}} record(s) changed as their update waited to go again, and left so',
  ),
  wording(
    'refusals.runFailed.emptying',
    'Nothing the emptying set out to do went through: its result says why.',
  ),
  wording(
    'refusals.runFailed.rewind',
    'Nothing the rewind set out to write went through: its result says why.',
  ),
  wording(
    'refusals.runFailed.undo',
    'Nothing the undo set out to write went through: its result says why.',
  ),
  wording('refusals.runFailed.pipeline', 'Pipeline failed'),
  wording(
    'refusals.runFailed.pipelineTimeout',
    'Pipeline ran out of time: sandforge.pipeline.timeout stopped it after {{number}} ms.',
  ),
  // What keeps a run of Sync from its first write.
  wording(
    'refusals.runFailed.matchedOn',
    '{{apiName}} is matched on {{field}}, which is {{cause:notAKey}}. Match it on another field: ' +
      "its externalId in an SFDMU export, or its matchKey under the configuration's matched " +
      'objects.',
  ),
  wording(
    'refusals.runFailed.matchedUnread',
    'The {{apiName}} records this configuration matches and never writes could not be matched ' +
      'in the target ({{why}}), so nothing was written.',
  ),
  wording(
    'refusals.runFailed.relatedUnread',
    'The {{apiName}} records related to those of the other objects could not be read from the ' +
      'source ({{why}}), so nothing was written.',
  ),
];

/**
 * The tasks a rewind deletes with the emails that name them, of a checkpoint
 * that holds emails and no tasks.
 *
 * Salesforce deletes the task an email names with the email, and no
 * relationship of the email's describe lists it (`emailTaskTogether.ts`): read
 * through those alone, a preview said nothing of the task a colleague's email
 * made since would take along, and a rewind of picked objects deleted it
 * without asking.
 */

import { TASK } from '../../core/common/platformRecords.js';
import { idLists } from '../dataops/RecordRemoval.js';
import { readModeOf } from './checkpointFields.js';
import type { CompositeReader } from './compositeQueries.js';
import { readStreams, type ObjectRead } from './orgStreams.js';

/**
 * Of the tasks `emailOfTask` names, by key, those created at `from` or later:
 * each with the email it goes with. An older one, there before its email, is
 * none: the deletion keeps it, and its email with it.
 *
 * @throws When the org would not read them.
 */
export async function emailTasksOutside(
  reader: CompositeReader,
  emailOfTask: ReadonlyMap<string, string>,
  from: string,
  signal?: AbortSignal,
): Promise<Array<{ task: string; email: string }>> {
  const going: Array<{ task: string; email: string }> = [];
  const live = readModeOf(TASK) === 'scanAllLive';
  const reads = idLists([...emailOfTask.keys()]).map((list): ObjectRead => ({
    objectApiName: TASK,
    soql:
      `SELECT Id FROM ${TASK} WHERE Id IN (${list}) AND CreatedDate >= ${from}` +
      (live ? ' AND IsDeleted = false' : ''),
    scanAll: live,
  }));
  const outcomes = await readStreams(
    reader,
    reads,
    (_, rows) => {
      for (const { Id: id } of rows) {
        const task = typeof id === 'string' ? id.slice(0, 15) : '';
        const email = emailOfTask.get(task);
        if (email !== undefined) going.push({ task, email });
      }
    },
    signal,
  );
  for (const outcome of outcomes) {
    if (outcome.read) continue;
    throw new Error(
      `The ${TASK} records its deletion would delete too could not be read: ${outcome.reason}`,
    );
  }
  return going;
}

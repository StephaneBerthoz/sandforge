/**
 * The task an email of the target names, told from one it should not name.
 *
 * Tying an email to its contacts makes Salesforce write a task a contact, and
 * choose which of them the email names (`ActivityId`): one of two recipients'
 * in the source, the other's in the target, for the same email. Compared with
 * the source's, a run nobody could fault was called partial, for a field
 * nobody can change.
 *
 * So what an email names is right when the target holds that task, it is of
 * somebody the email is tied to and no other email names it: nobody but
 * Salesforce sets the field once the email is in, and a run sends the task it
 * maps, or none.
 */

import { TIED_TO } from '../../core/common/emailRelations.js';
import { EMAIL_TASK_FIELD, isTiedTo, relationsOfEmails } from '../../core/common/emailTasks.js';
import { EMAIL_MESSAGE, TASK } from '../../core/common/platformRecords.js';
import { byIdReadsOf } from '../dataops/archivedActivities.js';
import { idLists, readRecordsById } from '../dataops/RecordRemoval.js';
import type { VerifiedOrg } from './RunVerifier.js';

/** An email of the target, and the task it names: null for none. */
export interface EmailNamingATask {
  readonly email: string;
  readonly task: string | null;
}

/** What the target says of the emails asked, by the first characters of their ids. */
export interface EmailsOwnTasks {
  /** The emails tied to a contact, a lead or a user: Salesforce chose what they name. */
  readonly tied: ReadonlySet<string>;
  /** Of them, those that name a task the target holds, theirs alone, of somebody they are tied to. */
  readonly nameTheirs: ReadonlySet<string>;
}

const keyOf = (id: unknown): string => (typeof id === 'string' ? id.slice(0, 15) : '');

/** Whether a lookup is the one an email names its task by. */
export function namesATask(objectApiName: string, field: string): boolean {
  return objectApiName === EMAIL_MESSAGE && field === EMAIL_TASK_FIELD;
}

/**
 * Whom the emails are tied to in the target, and whether the task each names
 * is one of theirs.
 *
 * @throws What the target answered a read it refused.
 */
export async function emailsOwnTasks(
  target: Pick<VerifiedOrg, 'query' | 'queryAll'>,
  emails: readonly EmailNamingATask[],
): Promise<EmailsOwnTasks> {
  const relations = await relationsOfEmails(
    async (soql) => (await target.query(soql)).records as Array<Record<string, unknown>>,
    emails.map(({ email }) => email),
  );
  const people = new Map<string, Set<string>>();
  for (const relation of relations) {
    if (!isTiedTo(relation[TIED_TO])) continue;
    const email = keyOf(relation['EmailMessageId']);
    people.set(email, (people.get(email) ?? new Set()).add(keyOf(relation[TIED_TO])));
  }
  const tasks = emails.flatMap(({ email, task }) =>
    task !== null && people.has(keyOf(email)) ? [task] : [],
  );
  const whoOf = new Map<string, string>();
  if (tasks.length > 0) {
    const held = await readRecordsById(
      byIdReadsOf(target, TASK),
      TASK,
      ['WhoId'],
      [...new Set(tasks)],
    );
    for (const task of held) whoOf.set(keyOf(task['Id']), keyOf(task['WhoId']));
  }
  const theirs = emails.flatMap(({ email, task }) => {
    const who = task === null ? undefined : whoOf.get(keyOf(task));
    return task !== null && who !== undefined && people.get(keyOf(email))?.has(who)
      ? [{ email: keyOf(email), task }]
      : [];
  });
  const naming = await emailsNaming(
    target,
    theirs.map(({ task }) => task),
  );
  return {
    tied: new Set(people.keys()),
    nameTheirs: new Set(
      theirs.flatMap(({ email, task }) =>
        (naming.get(keyOf(task))?.size ?? 0) > 1 ? [] : [email],
      ),
    ),
  };
}

/** The emails of the target that name each of `tasks`, all by the first characters of their ids. */
async function emailsNaming(
  target: Pick<VerifiedOrg, 'query'>,
  tasks: readonly string[],
): Promise<Map<string, Set<string>>> {
  const naming = new Map<string, Set<string>>();
  for (const list of idLists([...new Set(tasks)])) {
    const { records } = await target.query(
      `SELECT Id, ${EMAIL_TASK_FIELD} FROM ${EMAIL_MESSAGE} WHERE ${EMAIL_TASK_FIELD} IN (${list})`,
    );
    for (const row of records as Array<Record<string, unknown>>) {
      const task = keyOf(row[EMAIL_TASK_FIELD]);
      naming.set(task, (naming.get(task) ?? new Set()).add(keyOf(row['Id'])));
    }
  }
  return naming;
}

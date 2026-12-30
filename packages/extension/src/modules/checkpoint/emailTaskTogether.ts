/**
 * An email and the task it names, deleted together and brought back together.
 *
 * Salesforce deletes the task an email names (`ActivityId`) with the email
 * (Salesforce Help, knowledge article 000384885), and brings it back with it:
 * the org answers the undelete of the task alone "Entity is not in the
 * recycle bin". No relationship of either object lists it, so what reads the
 * records that go along through an object's child relationships never finds
 * it. Seen live: the rewind of an email deleted by hand sent its task first,
 * said it refused, then brought it back with the email; and the undo of that
 * rewind kept the email for its task, however many times it was asked.
 */

import { EMAIL_TASK_FIELD } from '../../core/common/emailTasks.js';
import { EMAIL_MESSAGE, TASK, type SoqlQuery } from '../../core/common/platformRecords.js';
import { idLists } from '../dataops/RecordRemoval.js';
import { orgDateTime } from '../sync/SyncDelta.js';
import type { CompositeReader } from './compositeQueries.js';
import { readStreams, type ObjectRead } from './orgStreams.js';
import { byIds } from './rewindPlatformRecords.js';

type Row = Readonly<Record<string, unknown>>;

const keyOf = (id: unknown): string | undefined =>
  typeof id === 'string' && id !== '' ? id.slice(0, 15) : undefined;

/** A task that goes and comes back with an email, by their ids. */
export interface TaskWithItsEmail {
  id: string;
  email: string;
}

/** What {@link tasksInBinWith} read of the emails asked. */
export interface TasksInBin {
  /** The tasks in the recycle bin the emails name, each beside its email. */
  tasks: TaskWithItsEmail[];
  /** The emails whose task was not told: they name none, or the org would not say. */
  untold: string[];
}

/** The task each of these rows of emails names, where it names one. */
function namedBy(rows: Iterable<Row>): TaskWithItsEmail[] {
  return [...rows].flatMap(({ Id: email, [EMAIL_TASK_FIELD]: id }) =>
    typeof email === 'string' && typeof id === 'string' && id !== '' ? [{ id, email }] : [],
  );
}

/**
 * The tasks the recycle bin holds that `emails`, in it too, name: what comes
 * back with them. An org that will not answer names none, and its emails are
 * among the untold: read once they are back, they say which task they name.
 *
 * @param query - Reads the recycle bin too.
 */
export async function tasksInBinWith(
  query: SoqlQuery,
  emails: readonly string[],
): Promise<TasksInBin> {
  if (emails.length === 0) return { tasks: [], untold: [] };
  try {
    const named = namedBy(
      await byIds(
        query,
        emails,
        (list) =>
          `SELECT Id, ${EMAIL_TASK_FIELD} FROM ${EMAIL_MESSAGE} ` +
          `WHERE Id IN (${list}) AND IsDeleted = true`,
      ),
    );
    const told = new Set(named.map(({ email }) => keyOf(email)));
    const untold = emails.filter((email) => !told.has(keyOf(email)));
    if (named.length === 0) return { tasks: [], untold };
    const held = await byIds(
      query,
      named.map(({ id }) => id),
      (list) => `SELECT Id FROM ${TASK} WHERE Id IN (${list}) AND IsDeleted = true`,
    );
    const inBin = new Set(held.map(({ Id: id }) => keyOf(id)));
    return { tasks: named.filter(({ id }) => inBin.has(keyOf(id))), untold };
  } catch {
    return { tasks: [], untold: [...emails] };
  }
}

/**
 * The tasks `emails` name, in the org again: of emails just brought back, what
 * came back with them. Best effort: none when the org will not say.
 */
export async function tasksBackWith(
  query: SoqlQuery,
  emails: readonly string[],
): Promise<TaskWithItsEmail[]> {
  if (emails.length === 0) return [];
  try {
    return namedBy(
      await byIds(
        query,
        emails,
        (list) => `SELECT Id, ${EMAIL_TASK_FIELD} FROM ${EMAIL_MESSAGE} WHERE Id IN (${list})`,
      ),
    );
  } catch {
    return [];
  }
}

/**
 * By the key of the task each names, the emails among `rows` that `taken`
 * takes: what the org deletes each of those tasks with.
 */
export async function emailOfEachTask(
  rows: AsyncIterable<Row>,
  taken: (email: string) => boolean,
): Promise<Map<string, string>> {
  const emails = new Map<string, string>();
  for await (const row of rows) {
    for (const { id, email } of namedBy([row]))
      if (taken(email)) emails.set(id.slice(0, 15), email);
  }
  return emails;
}

/** How far apart, at most, the org dates two records one delete took: it dates to the second. */
const ONE_DELETE_MS = 1_000;

/** Whether one delete took both, by the dates the org gave them. */
const inOneDelete = (a: number | undefined, b: number): boolean =>
  a !== undefined && Math.abs(a - b) <= ONE_DELETE_MS;

/** A record deleted since, as the reads of the recycle bin tell it. */
interface DeletedRecord {
  stamp: number;
  /** The records whose delete takes it along, by key. */
  parents: string[];
}

/**
 * Which email each task deleted since went with, told by the rows of the
 * deleted emails: the one that names it, deleted with it, to a second. A task
 * deleted at another moment is on its own.
 */
export class EmailsDeletedWithTheirTask {
  /** By the key of a task, the emails deleted since that name it. */
  private readonly naming = new Map<string, string[]>();
  private readonly went = new Map<string, string>();

  /** Be told a row of a deleted record: an email's names its task. */
  told(objectApiName: string, row: Row): void {
    const [task, email] = [keyOf(row[EMAIL_TASK_FIELD]), keyOf(row.Id)];
    if (objectApiName !== EMAIL_MESSAGE || task === undefined || email === undefined) return;
    this.naming.set(task, [...(this.naming.get(task) ?? []), email]);
  }

  /** Name the email of each task among `records` that went with it beside what it hangs from. */
  linkIn(...records: ReadonlyArray<ReadonlyMap<string, DeletedRecord>>): void {
    const of = (key: string): DeletedRecord | undefined =>
      records.find((each) => each.has(key))?.get(key);
    for (const [task, emails] of this.naming) {
      const deleted = of(task);
      if (deleted === undefined) continue;
      const email = emails.find((each) => inOneDelete(of(each)?.stamp, deleted.stamp));
      if (email === undefined) continue;
      deleted.parents.push(email);
      this.went.set(task, email);
    }
  }

  /** The email a task went with, by key: none for any other record. */
  of(key: string): string[] {
    const email = this.went.get(key);
    return email === undefined ? [] : [email];
  }
}

/**
 * Of the tasks `records`, deleted since, those that went with an email no read
 * of the checkpoint's objects tells: it holds no email. By key; none when the
 * org keeps no emails, or will not say.
 *
 * @throws {OrgReadStopped} When the run was stopped.
 */
export async function wentWithAnEmail(
  reader: CompositeReader,
  records: ReadonlyArray<{ id: string; stamp: number }>,
  signal?: AbortSignal,
): Promise<Set<string>> {
  const stamps = new Map(records.map(({ id, stamp }) => [keyOf(id), stamp]));
  const went = new Set<string>();
  const reads = idLists(records.map(({ id }) => id)).map((list): ObjectRead => ({
    objectApiName: EMAIL_MESSAGE,
    soql:
      `SELECT Id, ${EMAIL_TASK_FIELD}, SystemModstamp FROM ${EMAIL_MESSAGE} ` +
      `WHERE ${EMAIL_TASK_FIELD} IN (${list}) AND IsDeleted = true`,
    scanAll: true,
  }));
  await readStreams(
    reader,
    reads,
    (_, rows) => {
      for (const row of rows) {
        const task = keyOf(row[EMAIL_TASK_FIELD]);
        const at = orgDateTime(row.SystemModstamp);
        if (task === undefined || at === null) continue;
        if (inOneDelete(stamps.get(task), Date.parse(at))) went.add(task);
      }
    },
    signal,
  );
  return went;
}

/**
 * The tasks of a run's emails, linked to those Salesforce writes for them:
 * how every module that writes emails with their tasks finds them in the
 * target and gives them what the source's hold (`emailTasks.ts` says why).
 */

import type { LinkedWithoutField } from '@sandforge/shared';
import { TIED_TO } from './emailRelations.js';
import {
  EMAIL_IS_ON,
  EMAIL_TASK_FIELD,
  TASK_SUBTYPE,
  emailTasksOfTheTarget,
  emailsNaming,
  emailsToTie,
  fieldsOfTheTask,
  giveTasksTheirFields,
  isEmailTask,
  isTiedTo,
  pairedEmailTasks,
  type EmailTasksGiven,
  type TaskAnswer,
  type TaskToPair,
} from './emailTasks.js';
import { extractErrorMessage } from './extractErrorMessage.js';
import {
  EMAIL_MESSAGE,
  TASK,
  emailOnACase,
  tasksWrittenWithEmails,
  type SoqlQuery,
} from './platformRecords.js';

/**
 * How long before a run's first write a task of its emails may say it was
 * made: the clocks of the org and of this machine differ.
 */
export const EMAIL_TASK_SLACK_MS = 10 * 60_000;

type Row = Readonly<Record<string, unknown>>;

/** A task about to be written. */
export interface TaskToWrite {
  /** What the run names it by: its id in the source, or its reference in a file. */
  readonly id: string;
  /** As the source holds it. */
  readonly source: Row;
  /** As the write would send it, its lookups at the target's records. */
  readonly payload: Row;
  /** The fields filled in once every record is written. */
  readonly owed?: ReadonlySet<string>;
}

/** The email a task is named by, once the run wrote it. */
export interface EmailWritten {
  /** What the run names it by. */
  readonly source: string;
  /** Its id in the target. */
  readonly id: string;
  readonly onACase: boolean;
}

/** What {@link findEmailTasks} is asked. */
export interface EmailTasksSought {
  readonly tasks: readonly TaskToWrite[];
  /** The email the run wrote that names a task, by the task's id. */
  readonly emailOf: (task: string) => EmailWritten | undefined;
  /** Whether the run ties its emails: it writes their relations, and whom they name. */
  readonly ties: boolean;
  readonly query: SoqlQuery;
  /** Whether the target's tasks can be read with a field. */
  readonly readable?: (field: string) => boolean;
  /** When the run first wrote: no task of its emails is older. */
  readonly began: Date;
  /** Whether a task of the target is one the run wrote, or linked before. */
  readonly taken: (id: string) => boolean;
  /**
   * Whether an email of the target is a copy the runs made: asked where the
   * tasks looked for may be older than this run, a person's among them. A task
   * another email names is that email's.
   */
  readonly ours?: (email: string) => boolean;
}

/** What the target holds of the tasks sought. */
export interface EmailTasksFound {
  /** The target's record of each task Salesforce wrote, by the task's place. */
  readonly records: Map<number, Record<string, unknown>>;
  /** The email on a case that names each task, when the target gave it none, by the task's id. */
  readonly withoutTheirs: Map<string, EmailWritten>;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** A date as SOQL reads one, to the second. */
const soqlInstant = (date: Date): string => date.toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * Of the tasks about to be written, those Salesforce wrote itself with an
 * email of the run, or as it tied one.
 *
 * @throws What the target answered a read it refused.
 */
export async function findEmailTasks(sought: EmailTasksSought): Promise<EmailTasksFound> {
  const { tasks, ties, query, readable = () => true, began, taken } = sought;
  const emailOf = new Map<string, EmailWritten>();
  for (const { id } of tasks) {
    const email = sought.emailOf(id);
    if (email) emailOf.set(id, email);
  }
  const taskOf = await tasksWrittenWithEmails(query, [
    ...new Set([...emailOf.values()].map(({ id }) => id)),
  ]);
  const withoutTheirs = new Map(
    [...emailOf].filter(([, { id, onACase }]) => onACase && !taskOf.has(id)),
  );
  const rows = new Map<number, TaskToPair>();
  tasks.forEach(({ id, source, payload }, index) => {
    const theirs = taskOf.get(emailOf.get(id)?.id ?? '');
    const ofAnEmail = ties && readable(TASK_SUBTYPE) && isEmailTask(source);
    if (theirs === undefined && !ofAnEmail) return;
    rows.set(index, {
      who: payload['WhoId'],
      what: payload['WhatId'],
      subject: payload['Subject'],
      ofAnEmail,
      ...(theirs !== undefined ? { named: theirs } : {}),
    });
  });
  if (rows.size === 0) return { records: new Map(), withoutTheirs };
  const held = await emailTasksOfTheTarget(query, {
    whos: [...rows.values()].flatMap(({ who, ofAnEmail }) => (ofAnEmail ? [who] : [])),
    named: [...rows.values()].flatMap(({ named }) => (named === undefined ? [] : [named])),
    fields: [...rows.keys()]
      .flatMap((index) => Object.keys(tasks[index].payload))
      .filter((field) => field !== 'attributes')
      .concat('Description', 'ActivityDate')
      .filter(readable),
    since: soqlInstant(new Date(began.getTime() - EMAIL_TASK_SLACK_MS)),
  });
  // One its email names is there, whatever the read made of it.
  const answered = new Set(held.map((task) => text(task['Id']).slice(0, 15)));
  for (const { named } of rows.values()) {
    if (named !== undefined && !answered.has(named.slice(0, 15))) held.push({ Id: named });
  }
  const { ours } = sought;
  const naming = ours
    ? await emailsNaming(query, [...new Set(held.map((task) => text(task['Id'])))], () => false)
    : new Map<string, Row>();
  const anothers = new Set(
    [...naming].flatMap(([task, email]) =>
      ours?.(text(email['Id'])) === false ? [task.slice(0, 15)] : [],
    ),
  );
  return {
    records: pairedEmailTasks(rows, held, (id) => taken(id) || anothers.has(id.slice(0, 15))),
    withoutTheirs,
  };
}

/** How the linked tasks are given their fields. */
export interface EmailTasksGiving {
  /** Whether an update of the target sets a field of a task. */
  readonly updatable: (field: string) => boolean;
  /** Sends an update of tasks; absent where the run updates nothing. */
  readonly update?: (records: Array<Record<string, unknown>>) => Promise<readonly TaskAnswer[]>;
  /** Told each task given fields, by its place, and what was sent of it. */
  readonly gave?: (index: number, sent: Row) => void;
  /** Whether the run was cancelled. */
  readonly stopped?: () => boolean;
}

/** Give the target's tasks what the source's hold: see `giveTasksTheirFields`. */
export function giveEmailTasks(
  tasks: readonly TaskToWrite[],
  records: ReadonlyMap<number, Row>,
  { updatable, update, gave, stopped }: EmailTasksGiving,
): Promise<EmailTasksGiven> {
  const indexOf = new Map<string, number>();
  const toGive = [...records].map(([index, held]) => {
    const id = text(held['Id']);
    indexOf.set(id, index);
    const { payload, source, owed } = tasks[index];
    return { id, ...fieldsOfTheTask(payload, source, held, updatable, owed) };
  });
  return giveTasksTheirFields(
    toGive,
    update,
    (id, sent) => {
      const index = indexOf.get(id);
      if (index !== undefined) gave?.(index, sent);
    },
    stopped,
  );
}

/** What the tasks of a page came to, once linked. */
export interface EmailTasksLinked {
  /** The target's task each is linked to, by what the run names it. */
  linked: Map<string, string>;
  /** The fields some were left without, and why. */
  without: LinkedWithoutField[];
  /** The email on a case that went in without its task, and got none: by the task's id. */
  withoutTheirs: Map<string, EmailWritten>;
  /** Why the target's tasks were not looked up, when they could not be: each goes in as read. */
  unread?: string;
}

/** What a run knows of its emails and of their tasks, from one object's turn to the next. */
export class EmailTaskLinks {
  /** The email that names each task, by the task's id. */
  private readonly naming = new Map<string, { source: string; onACase: boolean }>();
  /** The target's tasks linked, by the first characters of their ids. */
  private readonly taken = new Set<string>();

  /** @param began - When the run first wrote: no task of its emails is older. */
  constructor(private readonly began: Date = new Date()) {}

  /**
   * Note the task each email read names.
   *
   * @param idOf - What the run names an email by.
   * @param objectOf - As for `emailOnACase`.
   */
  read(
    emails: Iterable<Row>,
    idOf: (email: Row) => string = (email) => text(email['Id']),
    objectOf?: (id: string) => string | undefined,
  ): void {
    for (const email of emails) {
      const [source, task] = [idOf(email), text(email[EMAIL_TASK_FIELD])];
      if (source === '' || task === '') continue;
      this.naming.set(task, { source, onACase: emailOnACase({ ...email }, objectOf) });
    }
  }

  /**
   * The emails, among those noted on a case, that a relation is to tie to a
   * contact, a lead or a user: they go in without the task they name, and wait
   * for none. All of them where the relations or the target could not be read:
   * a task written before its email is tied would be lost.
   *
   * @param emails - What the run names them by.
   * @param relations - The relations the source holds of those emails.
   */
  async tiedAmong(
    emails: Iterable<string>,
    relations: (emails: string[]) => Promise<Iterable<Row>>,
    copyOf: (id: string) => string | undefined,
    target: SoqlQuery | undefined,
    tiesTo: (id: string) => boolean = isTiedTo,
  ): Promise<ReadonlySet<string>> {
    const naming = new Set(
      [...this.naming.values()].flatMap(({ source, onACase }) => (onACase ? [source] : [])),
    );
    const asked = [...emails].filter((id) => naming.has(id));
    if (asked.length === 0) return new Set();
    try {
      return await emailsToTie(await relations(asked), copyOf, target, tiesTo);
    } catch {
      return new Set(asked);
    }
  }

  /** Note tasks of the target that are the run's own, or another's: none is linked to one. */
  take(ids: Iterable<string>): void {
    for (const id of ids) this.taken.add(id.slice(0, 15));
  }

  /**
   * Link, of the tasks about to be written, each Salesforce wrote itself, given
   * by an update what the source's holds: sent, it would stand beside
   * Salesforce's, twice for one email.
   *
   * @param to.writtenAs - The target's id of an email the run wrote.
   * @param to.makeReady - Makes the payloads of the tasks linked, given by
   *   their places, what the target is sent: of a writer whose insert does so
   *   to the rows it sends alone. Told with them the target's tasks, before
   *   an update writes one.
   * @param to.since - When the first of the emails a run before this one wrote
   *   went in, where one of these tasks is of such an email.
   */
  async link(
    tasks: readonly TaskToWrite[],
    to: Pick<EmailTasksSought, 'ties' | 'query' | 'readable' | 'ours'> &
      EmailTasksGiving & {
        readonly writtenAs: (email: string) => string | undefined;
        readonly makeReady?: (indexes: number[], records: string[]) => Promise<void> | void;
        readonly since?: Date;
      },
  ): Promise<EmailTasksLinked> {
    let found: EmailTasksFound;
    try {
      found = await findEmailTasks({
        tasks,
        emailOf: (task) => {
          const email = this.naming.get(task);
          const id = email && to.writtenAs(email.source);
          return id === undefined ? undefined : { ...email!, id };
        },
        ties: to.ties,
        query: to.query,
        ...(to.readable ? { readable: to.readable } : {}),
        ...(to.ours ? { ours: to.ours } : {}),
        began: to.since !== undefined && to.since < this.began ? to.since : this.began,
        taken: (id) => this.taken.has(id.slice(0, 15)),
      });
    } catch (err: unknown) {
      return {
        linked: new Map(),
        without: [],
        withoutTheirs: new Map(),
        unread: extractErrorMessage(err),
      };
    }
    const { records, withoutTheirs } = found;
    const linked = new Map<string, string>();
    for (const [index, record] of records) linked.set(tasks[index].id, text(record['Id']));
    this.take(linked.values());
    for (const task of linked.keys()) withoutTheirs.delete(task);
    if (records.size > 0) await to.makeReady?.([...records.keys()], [...linked.values()]);
    const { without } = await giveEmailTasks(tasks, records, to);
    return { linked, without, withoutTheirs };
  }
}

/** A record by what the run names it, its lookups naming the others the same way. */
export interface NamedRecord {
  readonly referenceId: string;
  readonly fields: Row;
}

/**
 * Before a write, the tasks the platform is to write as the relations tie the
 * emails, each with its email: one a contact an email is tied to, the source's
 * task of that contact on the record the email is on, or else the one the
 * email names.
 *
 * @param held - Whom an email can be tied to.
 */
export function tasksOfTheTied(
  tasks: readonly NamedRecord[],
  emails: readonly NamedRecord[],
  relations: readonly NamedRecord[],
  held: { has(referenceId: string): boolean },
): Map<string, string> {
  /** The contacts of each tied email whose task is not told yet. */
  const left = new Map<string, Set<unknown>>();
  for (const { fields } of relations) {
    const { EmailMessageId: email, [TIED_TO]: named } = fields;
    if (typeof email !== 'string' || typeof named !== 'string' || !held.has(named)) continue;
    left.set(email, (left.get(email) ?? new Set()).add(named));
  }
  const tied = emails.filter(({ referenceId }) => left.has(referenceId));
  const taskOf = new Map(tasks.map((task) => [task.referenceId, task]));
  const emailOf = new Map<string, string>();
  const take = (task: NamedRecord, email: NamedRecord, person: unknown): void => {
    if (left.get(email.referenceId)?.delete(person))
      emailOf.set(task.referenceId, email.referenceId);
  };
  /** The source's task each tied email names, with the email. */
  const named = tied.flatMap((email) => {
    const task = taskOf.get(String(email.fields[EMAIL_TASK_FIELD]));
    return task ? [{ task, email }] : [];
  });
  for (const { task, email } of named) take(task, email, task.fields['WhoId']);
  for (const task of tasks) {
    const { WhoId: person, WhatId: record } = task.fields;
    if (emailOf.has(task.referenceId) || !isEmailTask(task.fields) || !person) continue;
    const email = tied.find(
      ({ referenceId, fields }) =>
        left.get(referenceId)?.has(person) && EMAIL_IS_ON.some((field) => fields[field] === record),
    );
    if (email) take(task, email, person);
  }
  for (const { task, email } of named) {
    const [person] = left.get(email.referenceId) ?? [];
    if (!emailOf.has(task.referenceId) && person !== undefined) take(task, email, person);
  }
  return emailOf;
}

/**
 * What a plan says of the tasks it copies with emails, before the run: which
 * of them Salesforce writes is known once the emails are in, so none is
 * counted. Nothing for a plan that copies one without the other.
 */
export function emailTasksPlanLines(
  objects: ReadonlyArray<{ objectApiName: string; rows: number }>,
): string[] {
  const writes = (name: string): boolean =>
    objects.some(({ objectApiName, rows }) => objectApiName === name && rows > 0);
  if (!writes(EMAIL_MESSAGE) || !writes(TASK)) return [];
  return [
    `  ${TASK}: the task of an email is written by the target, with the email or as it is tied to ` +
      "its contacts. The run links to it, and an update gives it the source's fields.",
  ];
}

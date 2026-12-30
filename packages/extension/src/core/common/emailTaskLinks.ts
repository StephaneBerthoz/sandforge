/**
 * The tasks of a run's emails, linked to those Salesforce writes for them:
 * how every module that writes emails with their tasks finds them in the
 * target and gives them what the source's hold (`emailTasks.ts` says why).
 */

import type { LinkedWithoutField } from '@sandforge/shared';
import { TIED_TO, hasTheListOf } from './emailRelations.js';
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
  tiesOf,
  unlistedAmong,
  writtenByOneCall,
  type EmailTasksGiven,
  type TaskAnswer,
  type TaskToPair,
  type TieOfTheTarget,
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
   * Whether an email of the target is one the run created, or the runs it goes
   * on from: a task is linked for no other.
   */
  readonly ours: (email: string) => boolean;
  /** The caller's own from one call to the next: see {@link FirstTasks}. */
  readonly firsts: FirstTasks;
  /**
   * Tasks known to be Salesforce's already, by the first characters of their
   * ids: those it wrote for an email of an earlier run (`lateEmailTies.ts`).
   */
  readonly known?: ReadonlySet<string>;
}

/** What the target holds of the tasks sought. */
export interface EmailTasksFound {
  /** The target's record of each task Salesforce wrote, by the task's place. */
  readonly records: Map<number, Record<string, unknown>>;
  /** The email on a case that names each task, when the target gave it none, by the task's id. */
  readonly withoutTheirs: Map<string, EmailWritten>;
}

/**
 * The tasks the emails of a run name, as Salesforce wrote them, by the first
 * characters of their ids. Given the source's fields with their page, they no
 * more say which tasks of the pages after were written beside them.
 */
export type FirstTasks = Map<string, Row>;

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const keyOf = (id: unknown): string => text(id).slice(0, 15);

/** A date as SOQL reads one, to the second. */
export const soqlInstant = (date: Date): string => date.toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * Of `held`, the tasks Salesforce wrote for the emails of `ties`: those the
 * emails name, and those one call wrote beside one of these for somebody the
 * email is tied to, unless another email names them.
 *
 * @param taskOf - The task each email names.
 * @returns By the first characters of the id of each, the email it is of:
 *   several where the tasks of two emails tell nothing apart.
 */
export async function writtenForTheEmails(
  held: ReadonlyArray<Record<string, unknown>>,
  ties: readonly TieOfTheTarget[],
  taskOf: ReadonlyMap<string, string>,
  { query, taken, firsts }: Pick<EmailTasksSought, 'query' | 'taken' | 'firsts'>,
): Promise<Map<string, ReadonlySet<string>>> {
  const named = new Map([...taskOf].map(([email, task]) => [keyOf(task), new Set([email])]));
  const others = new Map<string, Row[]>();
  for (const task of held) {
    if (named.has(keyOf(task['Id']))) {
      if (taken(text(task['Id'])) || firsts.has(keyOf(task['Id']))) continue;
      const { WhatId, Subject, CreatedDate, CreatedById } = task;
      firsts.set(keyOf(task['Id']), { WhatId, Subject, CreatedDate, CreatedById });
      continue;
    }
    const who = keyOf(task['WhoId']);
    others.set(who, [...(others.get(who) ?? []), task]);
  }
  const now = new Map(held.map((task) => [keyOf(task['Id']), task]));
  const beside = new Map<string, { id: string; emails: Set<string> }>();
  for (const { email, who, at } of ties) {
    const id = keyOf(taskOf.get(email));
    const asWritten = firsts.get(id);
    const first = asWritten ?? now.get(id);
    if (!first) continue;
    // One an earlier run gave the source's fields no more has Salesforce's.
    const changed = asWritten === undefined;
    for (const task of others.get(keyOf(who)) ?? []) {
      if (
        writtenByOneCall(first, task, { changed }) ||
        writtenByOneCall(first, task, { changed, at })
      ) {
        const known = beside.get(keyOf(task['Id']));
        if (known) known.emails.add(email);
        else beside.set(keyOf(task['Id']), { id: text(task['Id']), emails: new Set([email]) });
      }
    }
  }
  const asked = [...beside.values()].map(({ id }) => id);
  const anothers = await emailsNaming(query, asked, () => false);
  for (const task of anothers.keys()) beside.delete(keyOf(task));
  return new Map([...[...beside].map(([id, { emails }]) => [id, emails] as const), ...named]);
}

/**
 * Of the tasks about to be written, those Salesforce wrote itself with an
 * email of the run, or as it tied one.
 *
 * @throws What the target answered a read it refused.
 */
export async function findEmailTasks(sought: EmailTasksSought): Promise<EmailTasksFound> {
  const { tasks, query, readable = () => true, began } = sought;
  const emailOf = new Map<string, EmailWritten>();
  for (const { id } of tasks) {
    const email = sought.emailOf(id);
    if (email) emailOf.set(id, email);
  }
  const written = new Set([...emailOf.values()].map(({ id }) => id));
  const ofAnEmail = ({ source }: TaskToWrite): boolean =>
    sought.ties && readable(TASK_SUBTYPE) && isEmailTask(source);
  const whos = new Set(tasks.filter(ofAnEmail).map(({ payload }) => payload['WhoId']));
  const since = soqlInstant(new Date(began.getTime() - EMAIL_TASK_SLACK_MS));
  const ties = (await tiesOf(query, whos, since)).filter(
    ({ email }) => written.has(email) || sought.ours(email),
  );
  const taskOf = await tasksWrittenWithEmails(query, [
    ...new Set([...written, ...ties.map(({ email }) => email)]),
  ]);
  const withoutTheirs = new Map(
    [...emailOf].filter(([, { id, onACase }]) => onACase && !taskOf.has(id)),
  );
  const rows = new Map<number, TaskToPair>();
  tasks.forEach((task, index) => {
    const { id, payload } = task;
    const theirs = taskOf.get(emailOf.get(id)?.id ?? '');
    if (theirs === undefined && !ofAnEmail(task)) return;
    rows.set(index, {
      who: payload['WhoId'],
      what: payload['WhatId'],
      subject: payload['Subject'],
      ofAnEmail: ofAnEmail(task),
      ...(theirs !== undefined ? { named: theirs } : {}),
    });
  });
  // No email of the run names a task: Salesforce wrote none.
  const known = sought.known ?? new Set();
  if (taskOf.size === 0 && known.size === 0) return { records: new Map(), withoutTheirs };
  const held = await emailTasksOfTheTarget(query, {
    whos,
    named: taskOf.values(),
    fields: [...rows.keys()]
      .flatMap((index) => Object.keys(tasks[index].payload))
      .filter((field) => field !== 'attributes')
      .concat('Description', 'ActivityDate')
      .filter(readable),
    since,
  });
  // One its email names is there, whatever the read made of it.
  const answered = new Set(held.map((task) => keyOf(task['Id'])));
  for (const { named } of rows.values()) {
    if (named !== undefined && !answered.has(keyOf(named))) held.push({ Id: named });
  }
  const emailsOfEach = await writtenForTheEmails(held, ties, taskOf, sought);
  const theirs = held.filter(({ Id: id }) => emailsOfEach.has(keyOf(id)) || known.has(keyOf(id)));
  return { records: pairedEmailTasks(rows, theirs, sought.taken), withoutTheirs };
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
  /** The target's id of each email the run created, by what the run names it. */
  private readonly written = new Map<string, string>();
  /** The same, by the first characters of their ids. */
  private readonly ours = new Set<string>();
  /** The target's tasks linked, by the first characters of their ids. */
  private readonly taken = new Set<string>();
  private readonly firsts: FirstTasks = new Map();
  /** The relations not to be sent, by source id: see `unlistedAmong`. */
  readonly unlisted = new Set<string>();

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
   * @param emails - Each by what the run names it (`Id`), with the addresses
   *   it goes in with.
   * @param relations - The relations the source holds of those emails.
   * @param tiesTo - As for `emailsToTie`.
   */
  async tiedAmong(
    emails: Iterable<Row>,
    relations: (emails: string[]) => Promise<Iterable<Row>>,
    copyOf: (id: string) => string | undefined,
    target: SoqlQuery | undefined,
    tiesTo: (id: string) => boolean = isTiedTo,
  ): Promise<ReadonlySet<string>> {
    const naming = new Set(
      [...this.naming.values()].flatMap(({ source, onACase }) => (onACase ? [source] : [])),
    );
    const asked = new Map(
      [...emails]
        .map((email) => [text(email['Id']), email] as const)
        .filter(([id]) => naming.has(id)),
    );
    if (asked.size === 0) return new Set();
    try {
      const read = [...(await relations([...asked.keys()]))];
      const emailOf = (id: string): Row | undefined => asked.get(id);
      const tied = await emailsToTie(read, copyOf, target, tiesTo, emailOf);
      for (const id of unlistedAmong(read, tied, emailOf)) this.unlisted.add(id);
      return tied;
    } catch {
      return new Set(asked.keys());
    }
  }

  /**
   * Note an email the run created. One linked to an email the target held is
   * none: its tasks are the target's own.
   *
   * @param source - What the run names it by.
   * @param id - Its id in the target.
   */
  wrote(source: string, id: string): void {
    this.written.set(source, id);
    this.ours.add(keyOf(id));
  }

  /** Whether an email noted is one the run created. */
  get wroteEmails(): boolean {
    return this.written.size > 0;
  }

  /** Note tasks of the target that are the run's own, or another's: none is linked to one. */
  take(ids: Iterable<string>): void {
    for (const id of ids) this.taken.add(keyOf(id));
  }

  /**
   * Link, of the tasks about to be written, each Salesforce wrote itself, given
   * by an update what the source's holds: sent, it would stand beside
   * Salesforce's, twice for one email.
   *
   * @param to.ours - Whether an email is one a run before this one created.
   * @param to.known - See {@link EmailTasksSought.known}.
   * @param to.makeReady - Makes the payloads of the tasks linked, given by
   *   their places, what the target is sent: of a writer whose insert does so
   *   to the rows it sends alone. Told with them the target's tasks, before
   *   an update writes one.
   * @param to.since - When the first of the emails a run before this one wrote
   *   went in, where one of these tasks is of such an email.
   */
  async link(
    tasks: readonly TaskToWrite[],
    to: Pick<EmailTasksSought, 'ties' | 'query' | 'readable'> &
      Partial<Pick<EmailTasksSought, 'ours' | 'known'>> &
      EmailTasksGiving & {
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
          const id = email && this.written.get(email.source);
          return id === undefined ? undefined : { ...email!, id };
        },
        ties: to.ties,
        query: to.query,
        ...(to.readable ? { readable: to.readable } : {}),
        ours: (email) => this.ours.has(keyOf(email)) || to.ours?.(email) === true,
        firsts: this.firsts,
        ...(to.known ? { known: to.known } : {}),
        began: to.since !== undefined && to.since < this.began ? to.since : this.began,
        taken: (id) => this.taken.has(keyOf(id)),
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
  const read = new Map(emails.map(({ referenceId, fields }) => [referenceId, fields]));
  /** The contacts of each tied email whose task is not told yet. */
  const left = new Map<string, Set<unknown>>();
  for (const { fields } of relations) {
    const { EmailMessageId: email, [TIED_TO]: named } = fields;
    if (typeof email !== 'string' || typeof named !== 'string' || !held.has(named)) continue;
    if (!hasTheListOf(fields, read.get(email))) continue;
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

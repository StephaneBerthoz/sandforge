/**
 * The tasks Salesforce writes for an email it ties to people, taken for the
 * source's.
 *
 * Tying an email to its contacts makes Salesforce write its tasks again: it
 * deletes the one the email names (`ActivityId`) and makes one a contact, of
 * the subtype `Email`, beside whatever tasks were there. Seen on a real org,
 * the clone of a case wrote the two tasks of an email, then tied the email:
 * the first contact's task, with what a person had typed on it, was in the
 * recycle bin, and the second contact had the email twice.
 *
 * So the relations of a tied email go in before its tasks. Those Salesforce
 * made are then read back, each taken for the source's task of the same
 * contact on the same record, and given by an update what the source's holds.
 * A task Salesforce made none for goes in as any other.
 */

import type { SaveErrorDetail } from './existingRecordMatch.js';
import { EMAIL_RELATION, TIED_TO, untiedRelations } from './emailRelations.js';
import { EMAIL_MESSAGE, TASK, type SoqlQuery } from './platformRecords.js';
import { sameValue } from './sameValue.js';
import { assertSoqlIdentifier, sanitizeSoqlValue } from './soqlValidator.js';

/** The field that tells the task of an email from a call or a to-do. */
export const TASK_SUBTYPE = 'TaskSubtype';

/** What {@link TASK_SUBTYPE} holds on the task of an email. */
const EMAIL_SUBTYPE = 'Email';

/** The lookup of an email at one of its tasks. */
export const EMAIL_TASK_FIELD = 'ActivityId';

/** Ids per `IN` list. */
const ID_CHUNK = 200;

/** The tasks one update takes. */
export const TASKS_PER_UPDATE = 200;

/** What pairs a task of the target with the source's, read of each whatever it is given. */
const PAIRED_BY = ['WhoId', 'WhatId', 'Subject'] as const;

/**
 * The fields Salesforce fills as it writes the task of an email, from the
 * email itself: emptied where the source's task holds none.
 */
const FILLED_FROM_THE_EMAIL = ['Description', 'ActivityDate'] as const;

/** What an update never sets, or only a task's creation does and the platform's holds already. */
const NEVER_GIVEN: ReadonlySet<string> = new Set(['Id', 'attributes', TASK_SUBTYPE]);

type Row = Readonly<Record<string, unknown>>;

const idKey = (id: unknown): string => (typeof id === 'string' && id !== '' ? id.slice(0, 15) : '');
const isFilled = (value: unknown): boolean => value !== undefined && value !== null && value !== '';
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** Whether a task is an email's, as its subtype says. */
export function isEmailTask(row: Row): boolean {
  return row[TASK_SUBTYPE] === EMAIL_SUBTYPE;
}

/** `ask` once per list of ids, and every row of the answers. */
async function askedByLists(
  query: SoqlQuery,
  ids: Iterable<string>,
  ask: (inList: string) => string,
): Promise<Array<Record<string, unknown>>> {
  const all = [...new Set(ids)];
  const rows: Array<Record<string, unknown>> = [];
  for (let i = 0; i < all.length; i += ID_CHUNK) {
    const inList = all
      .slice(i, i + ID_CHUNK)
      .map((id) => `'${sanitizeSoqlValue(id)}'`)
      .join(', ');
    for (const row of await query(ask(inList))) rows.push(row);
  }
  return rows;
}

/** Whether an id is a contact's or a lead's: whom Salesforce writes a task of an email for. */
export const isAWho = (id: unknown): boolean =>
  typeof id === 'string' && (id.startsWith('003') || id.startsWith('00Q'));

/** Whether an id is of a record an email can be tied to: a contact's, a lead's or a user's. */
export const isTiedTo = (id: unknown): boolean =>
  isAWho(id) || (typeof id === 'string' && id.startsWith('005'));

/** The relations the source holds of the emails `ids`, with whom each names. */
export async function relationsOfEmails(
  query: SoqlQuery,
  ids: Iterable<string>,
): Promise<Array<Record<string, unknown>>> {
  return askedByLists(
    query,
    ids,
    (inList) =>
      `SELECT Id, EmailMessageId, ${TIED_TO} FROM ${EMAIL_RELATION} WHERE EmailMessageId IN (${inList})`,
  );
}

/**
 * The emails these relations are to tie to a contact, a lead or a user, by the
 * id a relation names its email under: one whose person has a copy, or is held
 * by the target under the source's id, as the relation is tied when it goes
 * (`untiedRelations`).
 *
 * One of a user alone is among them: whether Salesforce writes its task again
 * is not known, and a task written before would be lost if it does.
 *
 * @param copyOf - The target's record of an id of the source, once written.
 * @param tiesTo - Whether an id is of a record an email can be tied to.
 */
export async function emailsToTie(
  relations: Iterable<Row>,
  copyOf: (id: string) => string | undefined,
  target: SoqlQuery | undefined,
  tiesTo: (id: string) => boolean = isTiedTo,
): Promise<Set<string>> {
  const tied = new Set<string>();
  const toAsk: Array<{ email: string; read: string }> = [];
  for (const relation of relations) {
    const [email, read] = [relation['EmailMessageId'], relation[TIED_TO]];
    if (typeof email !== 'string' || typeof read !== 'string' || !tiesTo(read)) continue;
    if (copyOf(read) !== undefined) tied.add(email);
    else toAsk.push({ email, read });
  }
  const asked = toAsk.filter(({ email }) => !tied.has(email));
  if (asked.length === 0) return tied;
  const untied = await untiedRelations(
    asked.map(({ read }) => ({ sent: {}, read })),
    target,
  );
  asked.forEach(({ email }, index) => {
    if (!untied.has(index)) tied.add(email);
  });
  return tied;
}

/** What tells the record an email is on. */
export const EMAIL_IS_ON = ['ParentId', 'RelatedToId'] as const;

/** An email of these rows for each task one of them names, by the task's id. */
export function emailsByTask(
  emails: Iterable<Readonly<Record<string, unknown>>>,
): Map<string, Readonly<Record<string, unknown>>> {
  const naming = new Map<string, Readonly<Record<string, unknown>>>();
  for (const email of emails) {
    const task = email[EMAIL_TASK_FIELD];
    if (typeof task === 'string' && task !== '') naming.set(task, email);
  }
  return naming;
}

/**
 * The email that names each of these tasks, by the task's id, as the org
 * asked holds them, with what each is on.
 *
 * @param reads - Whether the org has a field of an email: one that relates its
 *   emails to cases alone has no `RelatedToId`.
 */
export async function emailsNaming(
  query: SoqlQuery,
  tasks: Iterable<string>,
  reads: (field: string) => boolean,
): Promise<Map<string, Readonly<Record<string, unknown>>>> {
  const columns = ['Id', EMAIL_TASK_FIELD, ...EMAIL_IS_ON.filter(reads)].join(', ');
  return emailsByTask(
    await askedByLists(
      query,
      tasks,
      (inList) =>
        `SELECT ${columns} FROM ${EMAIL_MESSAGE} WHERE ${EMAIL_TASK_FIELD} IN (${inList})`,
    ),
  );
}

/** A task about to be written, as what tells the platform's of it: its lookups at the target's records. */
export interface TaskToPair {
  who?: unknown;
  what?: unknown;
  subject?: unknown;
  /** The target's task the copy of its email names, when an email of the run names it in the source. */
  named?: string;
  /** Whether it is an email's by its subtype: another is paired by its email alone. */
  ofAnEmail: boolean;
}

/** What is asked of the target's tasks. */
export interface TasksAsked {
  /** The people the tasks about to be written are of. */
  whos: Iterable<unknown>;
  /** The tasks the run's emails name in the target. */
  named: Iterable<string>;
  /** The fields to read beside those that pair a task. */
  fields?: readonly string[];
  /** The instant no task of the run's emails is older than, as a date the target reads. */
  since: string;
}

/**
 * The tasks of emails the target holds for the people asked, made since the
 * run began, and those its emails name whoever they are of.
 */
export async function emailTasksOfTheTarget(
  query: SoqlQuery,
  { whos, named, fields = [], since }: TasksAsked,
): Promise<Array<Record<string, unknown>>> {
  const columns = [...new Set(['Id', ...PAIRED_BY, 'CreatedDate', ...fields])]
    .map((field) => assertSoqlIdentifier(field))
    .join(', ');
  const people = [...whos].filter((who): who is string => idKey(who) !== '');
  const ofThePeople = await askedByLists(
    query,
    people,
    (inList) =>
      `SELECT ${columns} FROM ${TASK} WHERE ${TASK_SUBTYPE} = '${EMAIL_SUBTYPE}' ` +
      `AND CreatedDate >= ${since} AND WhoId IN (${inList})`,
  );
  const held = new Set(ofThePeople.map((task) => idKey(task['Id'])));
  const others = await askedByLists(
    query,
    [...named].filter((id) => !held.has(idKey(id))),
    (inList) => `SELECT ${columns} FROM ${TASK} WHERE Id IN (${inList})`,
  );
  return [...ofThePeople, ...others];
}

/** The requests that give so many linked tasks their fields. */
export function emailTaskUpdates(tasks: number): number {
  return Math.ceil(tasks / TASKS_PER_UPDATE);
}

/**
 * The target's task each task about to be written is linked to, by its index:
 * none is given twice, and none of `taken` is — the run's own, and those an
 * earlier write linked.
 *
 * Taken first is the one the copy of its email names, when it is of the same
 * person; then those of the same person on the same record, of the same
 * subject before another; then, of the same person and subject, one on another
 * record, the source's having been moved; last, the one its email names
 * whoever it is of, which the source's task tells of nobody, or of somebody
 * else. Of several alike the latest are taken, in the order they were made:
 * an earlier run may have left its own of the same person and record.
 */
export function pairedEmailTasks(
  rows: ReadonlyMap<number, TaskToPair>,
  held: ReadonlyArray<Record<string, unknown>>,
  taken: (id: string) => boolean = () => false,
): Map<number, Record<string, unknown>> {
  const paired = new Map<number, Record<string, unknown>>();
  const free = new Map<string, Record<string, unknown>>();
  for (const task of held) {
    const id = task['Id'];
    if (typeof id === 'string' && !taken(id)) free.set(idKey(id), task);
  }
  const link = (index: number, task: Record<string, unknown>): void => {
    paired.set(index, task);
    free.delete(idKey(task['Id']));
  };
  const namedOf = (row: TaskToPair): Record<string, unknown> | undefined =>
    row.named === undefined ? undefined : free.get(idKey(row.named));
  for (const [index, row] of rows) {
    const task = namedOf(row);
    if (task && idKey(row.who) !== '' && idKey(task['WhoId']) === idKey(row.who)) link(index, task);
  }
  type Key = (of: { who: unknown; what: unknown; subject: unknown }) => string;
  const keys: Key[] = [
    ({ who, what, subject }) => [idKey(who), idKey(what), text(subject)].join('|'),
    ({ who, what }) => [idKey(who), idKey(what)].join('|'),
    ({ who, subject }) => (text(subject) === '' ? '' : [idKey(who), text(subject)].join('|')),
  ];
  for (const key of keys) {
    const wanted = new Map<string, number[]>();
    for (const [index, row] of rows) {
      if (paired.has(index) || !row.ofAnEmail || idKey(row.who) === '') continue;
      const of = key({ who: row.who, what: row.what, subject: row.subject });
      if (of !== '') wanted.set(of, [...(wanted.get(of) ?? []), index]);
    }
    if (wanted.size === 0) continue;
    const groups = new Map<string, Array<Record<string, unknown>>>();
    for (const task of free.values()) {
      const of = key({ who: task['WhoId'], what: task['WhatId'], subject: task['Subject'] });
      if (wanted.has(of)) groups.set(of, [...(groups.get(of) ?? []), task]);
    }
    for (const [of, indexes] of wanted) {
      const group = (groups.get(of) ?? []).sort(byCreation).slice(-indexes.length);
      group.forEach((task, at) => link(indexes[at], task));
    }
  }
  for (const [index, row] of rows) {
    const task = paired.has(index) ? undefined : namedOf(row);
    if (task) link(index, task);
  }
  return paired;
}

/** Two tasks in the order they were made. */
function byCreation(a: Row, b: Row): number {
  const [made, then] = [text(a['CreatedDate']), text(b['CreatedDate'])];
  if (made !== then) return Date.parse(made) - Date.parse(then) || (made < then ? -1 : 1);
  return text(a['Id']) < text(b['Id']) ? -1 : 1;
}

/** What a linked task is given, and what no update can give it. */
export interface TaskFields {
  given: Record<string, unknown>;
  /** The fields the source's task holds that only a creation sets. */
  lost: string[];
}

/**
 * What an update gives the platform's task of the source's: each field the
 * write would have sent that it holds otherwise, and, emptied, what the
 * platform filled in from the email where the source's task holds nothing.
 *
 * @param payload - The row as the write would send it.
 * @param source - The same as the source holds it.
 * @param owed - The fields filled in once every record is written.
 */
export function fieldsOfTheTask(
  payload: Row,
  source: Row,
  held: Row,
  updatable: (field: string) => boolean,
  owed: ReadonlySet<string> = new Set(),
): TaskFields {
  const given: Record<string, unknown> = {};
  const lost: string[] = [];
  for (const [field, value] of Object.entries(payload)) {
    if (NEVER_GIVEN.has(field) || owed.has(field) || sameValue(value, held[field])) continue;
    if (updatable(field)) given[field] = value ?? null;
    else if (isFilled(value)) lost.push(field);
  }
  for (const field of FILLED_FROM_THE_EMAIL) {
    const empty = field in source && !isFilled(source[field]);
    if (empty && !isFilled(payload[field]) && isFilled(held[field]) && updatable(field)) {
      given[field] = null;
    }
  }
  return { given, lost };
}

/** What the target answered the update of a task. */
export interface TaskAnswer {
  success: boolean;
  errors: readonly string[];
  errorDetails?: readonly SaveErrorDetail[];
}

/** What giving the linked tasks the source's fields came to. */
export interface EmailTasksGiven {
  /** The tasks that took an update. */
  given: number;
  /** Fields some were left without, how many tasks, and the target's first words of it. */
  without: Array<{ field: string; tasks: number; why: string }>;
  /** Tasks that took no update at all, and the first reason. */
  left?: { tasks: number; why: string };
}

/** Why a field only a creation sets is lost. */
export const SET_AT_CREATION = 'Salesforce wrote the task, and no update sets this field';

/** What {@link giveTasksTheirFields} is handed of each task: what it is given, and what it cannot be. */
export interface TaskToGive extends TaskFields {
  id: string;
}

/**
 * Give the linked tasks what the source's held, in calls of up to
 * {@link TASKS_PER_UPDATE}. A task the target refuses for fields it names goes
 * again without them, so that one field does not keep the others out.
 *
 * @param send - One update of the target, one answer a record, in order; a
 *   call that throws leaves its tasks as they are, and so do the ones after a
 *   stop.
 * @param told - Told each task that took its update, and what of it.
 */
export async function giveTasksTheirFields(
  tasks: readonly TaskToGive[],
  send: ((records: Array<Record<string, unknown>>) => Promise<readonly TaskAnswer[]>) | undefined,
  told: (id: string, sent: Row) => void = () => undefined,
  stopped: () => boolean = () => false,
): Promise<EmailTasksGiven> {
  let given = 0;
  const without = new Map<string, { tasks: number; why: string }>();
  const lose = (field: string, why: string): void => {
    const known = without.get(field);
    if (known) known.tasks++;
    else without.set(field, { tasks: 1, why });
  };
  let left: EmailTasksGiven['left'];
  const leave = (count: number, why: string): void => {
    left = { tasks: (left?.tasks ?? 0) + count, why: left?.why ?? why };
  };
  for (const { lost } of tasks) for (const field of lost) lose(field, SET_AT_CREATION);
  let toSend = tasks.flatMap(({ id, given: fields }) =>
    Object.keys(fields).length > 0 ? [{ Id: id, ...fields }] : [],
  );
  while (toSend.length > 0) {
    const again: typeof toSend = [];
    for (let at = 0; at < toSend.length; at += TASKS_PER_UPDATE) {
      const call = toSend.slice(at, at + TASKS_PER_UPDATE);
      if (!send || stopped()) {
        leave(call.length, send ? 'the run was cancelled first' : 'the run sends no update');
        continue;
      }
      let answers: readonly TaskAnswer[];
      try {
        answers = await send(call.map((record) => ({ ...record })));
      } catch (err: unknown) {
        leave(call.length, err instanceof Error ? err.message : String(err));
        continue;
      }
      call.forEach((record, i) => {
        const answer = answers[i];
        if (answer?.success) {
          given++;
          told(record.Id, record);
          return;
        }
        const why = answer?.errors[0] ?? 'no answer came for it';
        const named = new Set(
          (answer?.errorDetails ?? []).flatMap(({ fields }) => fields.map((f) => f.toLowerCase())),
        );
        const refused = Object.keys(record).filter(
          (field) => field !== 'Id' && named.has(field.toLowerCase()),
        );
        const kept = Object.entries(record).filter(([field]) => !refused.includes(field));
        for (const field of refused) lose(field, why);
        if (refused.length === 0) leave(1, why);
        else if (kept.length > 1) again.push(Object.fromEntries(kept) as (typeof toSend)[number]);
      });
    }
    toSend = again;
  }
  return {
    given,
    without: [...without].map(([field, of]) => ({ field, ...of })),
    ...(left ? { left } : {}),
  };
}

/** What a run says of the linked tasks it could not give everything: nothing when it gave it all. */
export function emailTasksShortWords({ without, left }: EmailTasksGiven): string[] {
  return [
    ...without.map(({ field, tasks, why }) => `${tasks} linked without ${field}: ${why}`),
    ...(left
      ? [
          `${left.tasks} linked and left as Salesforce wrote ${left.tasks === 1 ? 'it' : 'them'}, ` +
            `without the fields of the source's: ${left.why}`,
        ]
      : []),
  ];
}

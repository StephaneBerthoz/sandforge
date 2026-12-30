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
 *
 * A task of the target is Salesforce's for an email of the run when that email
 * names it, or when one call wrote it beside the one the email names
 * ({@link writtenByOneCall}). A person who emails the same contact from the
 * copied case has a task that differs in nothing else, and that one is left
 * alone: taken for the run's, it would lose what is typed on it.
 */

import type { LinkedWithoutField } from '@sandforge/shared';
import type { SaveErrorDetail } from './existingRecordMatch.js';
import { EMAIL_RELATION, TIED_TO, hasTheListOf, untiedRelations } from './emailRelations.js';
import { asThePlatformMade, type AsLeft } from './fillWhereLeft.js';
import { takenOf } from './ownRecords.js';
import { EMAIL_MESSAGE, TASK, type SoqlQuery } from './platformRecords.js';
import { sameValue } from './sameValue.js';
import { assertSoqlIdentifier, assertSoqlWhere, sanitizeSoqlValue } from './soqlValidator.js';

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

/** Who wrote a task and changed it last, and when: read with what it holds, and given to none. */
export const WRITTEN_AND_CHANGED = [
  'CreatedDate',
  'CreatedById',
  'LastModifiedDate',
  'LastModifiedById',
] as const;

/**
 * The fields Salesforce fills as it writes the task of an email, from the
 * email itself: emptied where the source's task holds none.
 */
const FILLED_FROM_THE_EMAIL = ['Description', 'ActivityDate'] as const;

/** How far apart the tasks one call writes are dated, in milliseconds: the org dates to the second. */
export const SAME_CALL_MS = 2_000;

/** What an update never sets, or only a task's creation does and the platform's holds already. */
const NEVER_GIVEN: ReadonlySet<string> = new Set(['Id', 'attributes', TASK_SUBTYPE]);

type Row = Readonly<Record<string, unknown>>;

const idKey = (id: unknown): string => (typeof id === 'string' && id !== '' ? id.slice(0, 15) : '');
const isFilled = (value: unknown): boolean => value !== undefined && value !== null && value !== '';
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** When a task was made, or another date of a record, epoch milliseconds: `NaN` for none. */
export const instantOf = (row: Row, field = 'CreatedDate'): number => Date.parse(text(row[field]));

/**
 * Whether `task` was written for the same email as `first`, the one that email
 * names, by one call: by the same user, at the same moment, and, unless
 * `first` was changed since, on the same record under the same subject.
 *
 * @param at - The moment, when another than that of `first`: a relation's, of
 *   an email whose relations went in more than one call.
 */
export function writtenByOneCall(
  first: Row,
  task: Row,
  { changed = false, at = instantOf(first) }: { changed?: boolean; at?: number } = {},
): boolean {
  const same = changed ? ['CreatedById'] : ['CreatedById', 'WhatId', 'Subject'];
  return (
    same.every((field) => (first[field] ?? null) === (task[field] ?? null)) &&
    Math.abs(instantOf(task) - at) <= SAME_CALL_MS
  );
}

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

/**
 * The relations the source holds of the emails `ids`, with whom each names, as
 * the sender or a recipient of which kind.
 *
 * @param where - The filter the run reads relations by, when it has one.
 */
export async function relationsOfEmails(
  query: SoqlQuery,
  ids: Iterable<string>,
  where?: string,
): Promise<Array<Record<string, unknown>>> {
  const filter = where ? ` AND (${assertSoqlWhere(where)})` : '';
  return askedByLists(
    query,
    ids,
    (inList) =>
      `SELECT Id, EmailMessageId, ${TIED_TO}, RelationType FROM ${EMAIL_RELATION} ` +
      `WHERE EmailMessageId IN (${inList})${filter}`,
  );
}

/**
 * The emails these relations are to tie to a contact, a lead or a user, by the
 * id a relation names its email under: one whose person has a copy, or is held
 * by the target under the source's id, as the relation is tied when it goes
 * (`untiedRelations`). A person the run read and did not write is neither,
 * whatever the target holds under that id: the relation is tied to nobody, and
 * the email taken for tied went in without its task, which it never named.
 *
 * One of a user alone is among them: whether Salesforce writes its task again
 * is not known, and a task written before would be lost if it does. One that
 * goes in without the addresses of all those it names is not: it is tied to
 * none of them, and keeps the task it names.
 *
 * @param copyOf - The target's record of an id of the source, once written.
 * @param tiesTo - Whether an id is of a record the run's relations can tie an
 *   email to: false of one it read and did not write.
 * @param emailOf - An email as it goes in, by the id a relation names it under.
 */
export async function emailsToTie(
  relations: Iterable<Row>,
  copyOf: (id: string) => string | undefined,
  target: SoqlQuery | undefined,
  tiesTo: (id: string) => boolean = isTiedTo,
  emailOf: (id: string) => Row | undefined = () => undefined,
): Promise<Set<string>> {
  const tied = new Set<string>();
  const toAsk: Array<{ email: string; read: string }> = [];
  for (const relation of relations) {
    const [email, read] = [relation['EmailMessageId'], relation[TIED_TO]];
    if (typeof email !== 'string' || typeof read !== 'string' || !tiesTo(read)) continue;
    if (!hasTheListOf(relation, emailOf(email))) continue;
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

/**
 * The relations, by source id, of the emails tied to nobody for want of the
 * addresses they go in with ({@link emailsToTie}). Such an email may still wait
 * for the task it names: a relation sent before it would name no email.
 */
export function unlistedAmong(
  relations: Iterable<Row>,
  tied: ReadonlySet<string>,
  emailOf: (id: string) => Row | undefined,
): string[] {
  return [...relations].flatMap((relation) => {
    const email = text(relation['EmailMessageId']);
    if (tied.has(email) || !isTiedTo(relation[TIED_TO])) return [];
    return hasTheListOf(relation, emailOf(email)) ? [] : [text(relation['Id'])];
  });
}

/** A relation of the target that ties an email to somebody. */
export interface TieOfTheTarget {
  readonly email: string;
  readonly who: string;
  /** When it was last written, epoch milliseconds: as it was tied. */
  readonly at: number;
}

/**
 * The relations the target holds that tie an email to one of `whos`, written
 * since the instant given: those of any email, whoever sent it.
 */
export async function tiesOf(
  query: SoqlQuery,
  whos: Iterable<unknown>,
  since: string,
): Promise<TieOfTheTarget[]> {
  const rows = await askedByLists(
    query,
    [...whos].filter((who): who is string => idKey(who) !== ''),
    (inList) =>
      `SELECT Id, EmailMessageId, ${TIED_TO}, SystemModstamp FROM ${EMAIL_RELATION} ` +
      `WHERE ${TIED_TO} IN (${inList}) AND SystemModstamp >= ${since}`,
  );
  return rows.map((row) => ({
    email: text(row['EmailMessageId']),
    who: text(row[TIED_TO]),
    at: instantOf(row, 'SystemModstamp'),
  }));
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
  const columns = [...new Set(['Id', ...PAIRED_BY, ...WRITTEN_AND_CHANGED, ...fields])]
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

/**
 * The requests that give so many linked tasks their fields: an update a call,
 * what the tasks of the call hold right before it (`OwnRecords.update`), and
 * once the target's clock.
 */
export function emailTaskUpdates(tasks: number): number {
  return tasks > 0 ? 2 * Math.ceil(tasks / TASKS_PER_UPDATE) + 1 : 0;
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
  /** Set where nothing was sent of it: someone gave each of its fields a value since. */
  nothingLeft?: true;
  /** Those of its fields someone set since, left as they are. */
  kept?: readonly string[];
}

/** What giving the linked tasks the source's fields came to. */
export interface EmailTasksGiven {
  /** The tasks that took an update. */
  given: number;
  /** The fields some were left without, how many tasks, and why: the first reason of each kind. */
  without: LinkedWithoutField[];
}

/** What {@link giveTasksTheirFields} is handed of each task: what it is given, and what it cannot be. */
export interface TaskToGive extends TaskFields {
  id: string;
  /** The task as the target answered it before. */
  held?: Row;
}

/**
 * Sends an update of tasks the platform wrote, told what tells its words in
 * one from what someone typed there since (`asThePlatformMade`).
 */
export type SendTasks = (
  records: Array<Record<string, unknown>>,
  asLeft: AsLeft,
) => Promise<readonly TaskAnswer[]>;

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
  send: SendTasks | undefined,
  told: (id: string, sent: Row) => void = () => undefined,
  stopped: () => boolean = () => false,
): Promise<EmailTasksGiven> {
  let given = 0;
  const heldOf = new Map<unknown, Row | undefined>(tasks.map(({ id, held }) => [id, held]));
  const asLeft = asThePlatformMade((id) => heldOf.get(id));
  const without = new Map<string, LinkedWithoutField>();
  const lose = (
    fields: Iterable<string>,
    why: LinkedWithoutField['why'],
    refusal?: string,
  ): void => {
    for (const field of fields) {
      if (field === 'Id') continue;
      const known = without.get(`${field} ${why}`);
      if (known) known.records++;
      else {
        without.set(`${field} ${why}`, {
          field,
          records: 1,
          why,
          ...(refusal !== undefined ? { refusal } : {}),
        });
      }
    }
  };
  for (const { lost } of tasks) lose(lost, 'fixed');
  let toSend = tasks.flatMap(({ id, given: fields }) =>
    Object.keys(fields).length > 0 ? [{ Id: id, ...fields }] : [],
  );
  while (toSend.length > 0) {
    const again: typeof toSend = [];
    for (let at = 0; at < toSend.length; at += TASKS_PER_UPDATE) {
      const call = toSend.slice(at, at + TASKS_PER_UPDATE);
      if (!send || stopped()) {
        for (const record of call) {
          if (send) lose(Object.keys(record), 'stopped');
          else lose(Object.keys(record), 'refused', 'the run sends no update');
        }
        continue;
      }
      let answers: readonly TaskAnswer[];
      try {
        answers = await send(
          call.map((record) => ({ ...record })),
          asLeft,
        );
      } catch (err: unknown) {
        const why = err instanceof Error ? err.message : String(err);
        for (const record of call) lose(Object.keys(record), 'refused', why);
        continue;
      }
      call.forEach((record, i) => {
        const answer = answers[i];
        if (answer?.success) {
          const sent = takenOf(record, answer);
          if (!sent) return;
          given++;
          told(record.Id, sent);
          return;
        }
        // A call cut short by a stop answers for the tasks it reached alone.
        if (!answer && stopped()) {
          lose(Object.keys(record), 'stopped');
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
        lose(refused.length > 0 ? refused : Object.keys(record), 'refused', why);
        if (refused.length > 0 && kept.length > 1) {
          again.push(Object.fromEntries(kept) as (typeof toSend)[number]);
        }
      });
    }
    toSend = again;
  }
  return { given, without: [...without.values()] };
}

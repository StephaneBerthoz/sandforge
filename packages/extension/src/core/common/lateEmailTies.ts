/**
 * The emails a run ties to their contacts that a run before it wrote: a Retry
 * the target now takes the relations of, or a later pass of a sync.
 *
 * As such an email is tied, Salesforce deletes the task it names and writes
 * one a contact (`emailTasks.ts`). The task it deleted was the earlier run's,
 * or Salesforce's own, and may have been typed on since; the others stand
 * beside those Salesforce has just written. So what the task named holds is
 * read before the relations go. Afterwards the one Salesforce wrote for the
 * same person is given it, or the task is made again when there is none; and,
 * of two of the same person, Salesforce's goes, a moment old, never the other.
 */

import type { LinkedWithoutField } from '@sandforge/shared';
import { EMAIL_RELATION, TIED_TO } from './emailRelations.js';
import {
  TASK_SUBTYPE,
  TASKS_PER_UPDATE,
  emailTasksOfTheTarget,
  emailsNaming,
  giveTasksTheirFields,
  instantOf,
  isEmailTask,
  type TaskAnswer,
  type TaskToGive,
  type TieOfTheTarget,
} from './emailTasks.js';
import { EMAIL_TASK_SLACK_MS, soqlInstant, writtenForTheEmails } from './emailTaskLinks.js';
import { extractErrorMessage } from './extractErrorMessage.js';
import { TASK, tasksWrittenWithEmails, type SoqlQuery } from './platformRecords.js';
import { sameValue } from './sameValue.js';
import { assertSoqlIdentifier, sanitizeSoqlValue } from './soqlValidator.js';
import { readColumnsApart } from './wideRead.js';

type Row = Record<string, unknown>;

/** What the target says of a field of a task. */
export interface TaskField {
  readonly name: string;
  readonly queryable?: boolean;
  readonly createable?: boolean;
  readonly updateable?: boolean;
}

/** What the run writes the target with; each absent where it writes nothing of the kind. */
export interface LateTieWrites {
  readonly update?: (records: Row[]) => Promise<readonly TaskAnswer[]>;
  readonly insert?: (records: Row[]) => Promise<readonly (TaskAnswer & { id?: string })[]>;
  readonly remove?: (
    ids: string[],
  ) => Promise<readonly { success: boolean; errors: readonly string[] }[]>;
}

/** What tying emails earlier runs wrote came to. */
export interface LateTiesSettled {
  /** The task that stands for each one Salesforce deleted, by the id of the one deleted. */
  readonly moved: ReadonlyMap<string, string>;
  /** Of these, the ones the run made, Salesforce having written none for their person. */
  readonly made: ReadonlySet<string>;
  /** What the tasks it deleted held, with who last modified each and when, by their ids. */
  readonly held: ReadonlyMap<string, Readonly<Row>>;
  /** The tasks Salesforce deleted that none stands for, and why. */
  readonly lost: ReadonlyMap<string, string>;
  /** The fields some were left without, and why. */
  readonly without: readonly LinkedWithoutField[];
  /** The tasks Salesforce wrote beside one of an earlier run, deleted. */
  readonly deleted: readonly string[];
  /** Those that could not be, and why. */
  readonly twice: ReadonlyMap<string, string>;
  /** Why the tasks were not looked up, when they could not be. */
  readonly unread?: string;
}

/** Ids per `IN` list. */
const ID_CHUNK = 200;

/** What a task is told by: never given, nor sent on its own account. */
const TOLD_BY = ['Id', 'WhoId', 'WhatId', 'Subject'] as const;

/** Who last modified a task, and when: read with what it holds, and given to none. */
const MODIFIED = ['LastModifiedDate', 'LastModifiedById'] as const;

/** The lookups Salesforce sets on the task of an email, kept where the task deleted held none. */
const SET_BY_THE_TIE: ReadonlySet<string> = new Set(['WhoId', 'WhatId']);

/** What a task holds in an org whose describe says nothing. */
const FIELDS_OF_ANY_TASK: readonly TaskField[] = [
  'Subject',
  'Description',
  'Status',
  'Priority',
  'ActivityDate',
  'OwnerId',
  'WhoId',
  'WhatId',
].map((name) => ({ name, createable: true, updateable: true }));

/** How many ids a report names. */
const IDS_SAID = 5;

/** Some ids, as a report names them. */
export const someIds = (ids: Iterable<string>): string => {
  const all = [...ids];
  return `${all.slice(0, IDS_SAID).join(', ')}${all.length > IDS_SAID ? ', …' : ''}`;
};

/** Each reason once, as a report gives them. */
export const reasonsOf = (of: ReadonlyMap<string, string>): string =>
  [...new Set(of.values())].join(' | ');

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const keyOf = (id: unknown): string => text(id).slice(0, 15);
const isFilled = (value: unknown): boolean => value !== undefined && value !== null && value !== '';

/** The subject of an email's task less the word Salesforce puts before it, in the language of its user. */
const bareSubject = (subject: unknown): string =>
  text(subject)
    .replace(/^[^:]*:\s*/, '')
    .trim();

const NOTHING: LateTiesSettled = {
  moved: new Map(),
  held: new Map(),
  made: new Set(),
  lost: new Map(),
  without: [],
  deleted: [],
  twice: new Map(),
};

/** A task Salesforce wrote as the emails were tied. */
interface Theirs {
  readonly task: Row;
  /** The email that names it, or those one call may have written it for. */
  readonly emails: ReadonlySet<string>;
  readonly named: boolean;
}

/** One of a run: told the emails before their relations go, asked what became of them after. */
export class LateEmailTies {
  /** The task each email named before it was tied, by the email's id; empty for none. */
  private before = new Map<string, string>();
  /** What those tasks held, by the first characters of their ids. */
  private held = new Map<string, Row>();
  private notedAt = 0;
  private unasked: string | undefined;
  /**
   * The tasks Salesforce wrote then that stand for none yet, by the first
   * characters of their ids: one the run has still to write is linked to its own.
   */
  readonly free = new Set<string>();

  /**
   * @param fieldsOfTasks - The fields the target has of a task, when it says.
   */
  constructor(
    private readonly target: SoqlQuery,
    private readonly fieldsOfTasks: () => Promise<readonly TaskField[] | undefined>,
  ) {}

  /**
   * Note emails of the target whose relations are about to go, with the task
   * each names and all it holds.
   *
   * @param emails - Their ids, none of an email the run wrote itself.
   */
  async about(emails: Iterable<string>): Promise<void> {
    const ids = [...new Set(emails)].filter((id) => !this.before.has(id));
    if (ids.length === 0) return;
    this.notedAt ||= Date.now();
    for (const id of ids) this.before.set(id, '');
    try {
      const named = await tasksWrittenWithEmails(this.target, ids);
      for (const [email, task] of named) this.before.set(email, task);
      for (const task of await this.byId(named.values())) this.held.set(keyOf(task['Id']), task);
    } catch (err: unknown) {
      this.unasked = extractErrorMessage(err);
    }
  }

  /**
   * What Salesforce did of the tasks of the emails noted, put right; nothing
   * is noted any more.
   *
   * @param standsFor - Whether a task of the target is one an earlier run
   *   wrote or linked: of two of a person, that one stays.
   */
  async settle(
    standsFor: (task: string) => boolean,
    writes: LateTieWrites,
  ): Promise<LateTiesSettled> {
    if (this.before.size === 0) return NOTHING;
    const { before, held, unasked } = this;
    const since = soqlInstant(new Date(this.notedAt - EMAIL_TASK_SLACK_MS));
    [this.before, this.held, this.notedAt, this.unasked] = [new Map(), new Map(), 0, undefined];
    let written: { gone: Array<[string, string]>; theirs: Theirs[] };
    try {
      written = await this.rewritten(before, since, standsFor);
    } catch (err: unknown) {
      return { ...NOTHING, unread: extractErrorMessage(err) };
    }
    const { gone, theirs } = written;
    const moved = new Map<string, string>();
    const lost = new Map<string, string>();
    const again: string[] = [];
    for (const [email, task] of gone) {
      const was = held.get(keyOf(task));
      const own = was && takeOne(theirs, email, was);
      if (own) moved.set(task, text(own['Id']));
      else if (was) again.push(task);
      else lost.set(task, unasked ?? 'the target did not say what it held');
    }
    const fields = await this.fields();
    const without = await this.give(moved, held, fields, writes.update);
    const made = await this.makeAgain(again, held, fields, writes.insert);
    for (const [task, answer] of made) {
      if (answer.id !== undefined) moved.set(task, answer.id);
      else lost.set(task, answer.why);
    }
    const left = theirs.map(({ task }) => task);
    for (const task of left) this.free.add(keyOf(task['Id']));
    const { deleted, twice, unread } = await this.deleteTheSecond(left, standsFor, writes.remove);
    for (const id of [...deleted, ...twice.keys()]) this.free.delete(keyOf(id));
    const why = unread ?? unasked;
    return {
      moved,
      held: new Map(
        gone.flatMap(([, task]) => {
          const was = held.get(keyOf(task));
          return was ? [[task, was] as const] : [];
        }),
      ),
      made: new Set([...made.values()].flatMap(({ id }) => id ?? [])),
      lost,
      without,
      deleted,
      twice,
      ...(why !== undefined ? { unread: why } : {}),
    };
  }

  /** The fields the target has of a task; those of any where it does not say. */
  private fields(): Promise<readonly TaskField[]> {
    return this.fieldsOfTasks()
      .catch(() => undefined)
      .then((fields) => (fields && fields.length > 0 ? fields : FIELDS_OF_ANY_TASK));
  }

  /** Tasks of the target by id, with every field a write can give another. */
  private async byId(ids: Iterable<string>): Promise<Row[]> {
    const fields = await this.fields();
    const columns = new Set<string>([
      ...TOLD_BY,
      ...MODIFIED,
      ...fields
        .filter(({ queryable, createable, updateable }) => {
          return queryable !== false && (createable === true || updateable === true);
        })
        .map(({ name }) => assertSoqlIdentifier(name)),
    ]);
    return this.byLists(ids, (list) => {
      return `SELECT ${[...columns].join(', ')} FROM ${TASK} WHERE Id IN (${list})`;
    });
  }

  private async byLists(ids: Iterable<string>, ask: (list: string) => string): Promise<Row[]> {
    const all = [...new Set(ids)];
    const rows: Row[] = [];
    const read = async (soql: string): Promise<Row[]> => [...(await this.target(soql))];
    for (let at = 0; at < all.length; at += ID_CHUNK) {
      const list = all.slice(at, at + ID_CHUNK).map((id) => `'${sanitizeSoqlValue(id)}'`);
      for (const row of await readColumnsApart(ask(list.join(', ')), read)) rows.push(row);
    }
    return rows;
  }

  /**
   * What became of the tasks of the emails noted: those named that are there
   * no more, by their email, and those Salesforce wrote since, by theirs.
   */
  private async rewritten(
    before: ReadonlyMap<string, string>,
    since: string,
    standsFor: (task: string) => boolean,
  ): Promise<{ gone: Array<[string, string]>; theirs: Theirs[] }> {
    const now = await tasksWrittenWithEmails(this.target, [...before.keys()]);
    const changed = [...before].filter(([email, task]) => keyOf(now.get(email)) !== keyOf(task));
    const standing = await this.standing(changed.flatMap(([, task]) => (task === '' ? [] : task)));
    const gone = changed.filter(([, task]) => task !== '' && !standing.has(keyOf(task)));
    const taskOf = new Map(
      changed.flatMap(([email]) => {
        const task = now.get(email);
        return task === undefined ? [] : [[email, task] as const];
      }),
    );
    if (taskOf.size === 0) return { gone, theirs: [] };
    const ties = await this.tiesOfEmails(taskOf.keys());
    const sinceThen = await emailTasksOfTheTarget(this.target, {
      whos: ties.map(({ who }) => who),
      named: taskOf.values(),
      since,
    });
    const held = sinceThen.filter((task) => !standsFor(text(task['Id'])));
    const emailsOf = await writtenForTheEmails(held, ties, taskOf, {
      query: this.target,
      taken: () => false,
      firsts: new Map(),
    });
    const named = new Set([...taskOf.values()].map(keyOf));
    const theirs = held.flatMap((task): Theirs[] => {
      const id = keyOf(task['Id']);
      const emails = emailsOf.get(id);
      return emails ? [{ task, emails, named: named.has(id) }] : [];
    });
    return { gone, theirs };
  }

  /** Of tasks of the target, those that are there, by the first characters of their ids. */
  async standing(ids: readonly string[]): Promise<ReadonlySet<string>> {
    const rows = await this.byLists(ids, (list) => `SELECT Id FROM ${TASK} WHERE Id IN (${list})`);
    return new Set(rows.map((row) => keyOf(row['Id'])));
  }

  /** The relations that tie these emails to somebody. */
  private async tiesOfEmails(emails: Iterable<string>): Promise<TieOfTheTarget[]> {
    const rows = await this.byLists(
      emails,
      (list) =>
        `SELECT Id, EmailMessageId, ${TIED_TO}, SystemModstamp FROM ${EMAIL_RELATION} ` +
        `WHERE EmailMessageId IN (${list})`,
    );
    return rows
      .filter((row) => text(row[TIED_TO]) !== '')
      .map((row) => ({
        email: text(row['EmailMessageId']),
        who: text(row[TIED_TO]),
        at: instantOf(row, 'SystemModstamp'),
      }));
  }

  /** Give the tasks Salesforce wrote what those it deleted held. */
  private async give(
    moved: ReadonlyMap<string, string>,
    held: ReadonlyMap<string, Row>,
    fields: readonly TaskField[],
    update: LateTieWrites['update'],
  ): Promise<LinkedWithoutField[]> {
    if (moved.size === 0) return [];
    let now: Map<string, Row>;
    try {
      now = new Map((await this.byId(moved.values())).map((task) => [keyOf(task['Id']), task]));
    } catch {
      // Given whole: what it holds already is given once more.
      now = new Map();
    }
    const updatable = fields.filter(
      ({ name, updateable }) => updateable === true && name !== TASK_SUBTYPE,
    );
    const toGive = [...moved].map(([task, id]): TaskToGive => {
      const was = held.get(keyOf(task)) ?? {};
      const own = now.get(keyOf(id)) ?? {};
      const given: Row = {};
      for (const { name } of updatable) {
        if (!(name in was) || sameValue(was[name], own[name])) continue;
        if (!isFilled(was[name]) && (SET_BY_THE_TIE.has(name) || !isFilled(own[name]))) continue;
        given[name] = was[name] ?? null;
      }
      return { id, given, lost: [] };
    });
    return (await giveTasksTheirFields(toGive, update)).without;
  }

  /** Make again the tasks Salesforce deleted and wrote none for: the id of each, or why there is none. */
  private async makeAgain(
    tasks: readonly string[],
    held: ReadonlyMap<string, Row>,
    fields: readonly TaskField[],
    insert: LateTieWrites['insert'],
  ): Promise<Map<string, { id: string } | { id?: undefined; why: string }>> {
    const made = new Map<string, { id: string } | { id?: undefined; why: string }>();
    const creatable = fields.filter(({ createable }) => createable === true);
    for (let at = 0; at < tasks.length; at += TASKS_PER_UPDATE) {
      const call = tasks.slice(at, at + TASKS_PER_UPDATE);
      const rows = call.map((task) => {
        const was = held.get(keyOf(task)) ?? {};
        return Object.fromEntries(
          creatable.flatMap(({ name }) => (isFilled(was[name]) ? [[name, was[name]]] : [])),
        );
      });
      let why = 'the run creates nothing';
      const answers = insert
        ? await insert(rows).catch((err: unknown) => {
            why = extractErrorMessage(err);
            return [];
          })
        : [];
      call.forEach((task, place) => {
        const answer = answers[place];
        made.set(
          task,
          answer?.success === true && answer.id
            ? { id: answer.id }
            : { why: answer?.errors[0] ?? why },
        );
      });
    }
    return made;
  }

  /** Of the tasks Salesforce wrote, delete each that stands beside one of an earlier run. */
  private async deleteTheSecond(
    theirs: readonly Row[],
    standsFor: (task: string) => boolean,
    remove: LateTieWrites['remove'],
  ): Promise<{ deleted: string[]; twice: Map<string, string>; unread?: string }> {
    const deleted: string[] = [];
    const twice = new Map<string, string>();
    let second: string[];
    try {
      second = await this.besideTheirs(theirs, standsFor);
    } catch (err: unknown) {
      return { deleted, twice, unread: extractErrorMessage(err) };
    }
    for (let at = 0; at < second.length; at += TASKS_PER_UPDATE) {
      const call = second.slice(at, at + TASKS_PER_UPDATE);
      let why = 'the run deletes nothing';
      const answers = remove
        ? await remove(call).catch((err: unknown) => {
            why = extractErrorMessage(err);
            return [];
          })
        : [];
      call.forEach((id, place) => {
        if (answers[place]?.success === true) deleted.push(id);
        else twice.set(id, answers[place]?.errors[0] ?? why);
      });
    }
    return { deleted, twice };
  }

  /**
   * Of the tasks Salesforce wrote, those of a person an earlier run's task of
   * the same record is of: under the same subject first, then under another,
   * which a person or a mask may have changed, unless an email names that one.
   */
  private async besideTheirs(
    theirs: readonly Row[],
    standsFor: (task: string) => boolean,
  ): Promise<string[]> {
    const own = new Set(theirs.map((task) => keyOf(task['Id'])));
    const people = theirs.flatMap((task) => text(task['WhoId']) || []);
    const others = (
      await this.byLists(
        people,
        (list) =>
          `SELECT ${TOLD_BY.join(', ')}, ${TASK_SUBTYPE} FROM ${TASK} ` +
          `WHERE ${TASK_SUBTYPE} = 'Email' AND WhoId IN (${list})`,
      )
    ).filter((task) => {
      const id = text(task['Id']);
      return isEmailTask(task) && !own.has(keyOf(id)) && standsFor(id);
    });
    const second = new Set<Row>();
    const taken = new Set<Row>();
    const pair = (from: readonly Row[], keyFor: (task: Row) => string): void => {
      const beside = new Map<string, Row[]>();
      for (const task of from) {
        const key = keyFor(task);
        const alike = beside.get(key);
        if (alike) alike.push(task);
        else beside.set(key, [task]);
      }
      for (const task of theirs) {
        const other = second.has(task) ? undefined : beside.get(keyFor(task))?.pop();
        if (!other) continue;
        second.add(task);
        taken.add(other);
      }
    };
    const personOn = (task: Row): string => `${keyOf(task['WhoId'])}|${keyOf(task['WhatId'])}`;
    pair(others, (task) => `${personOn(task)}|${bareSubject(task['Subject'])}`);
    const left = new Set(theirs.filter((task) => !second.has(task)).map(personOn));
    const candidates = others.filter((task) => !taken.has(task) && left.has(personOn(task)));
    if (candidates.length > 0) {
      const ids = candidates.map((task) => text(task['Id']));
      const named = await emailsNaming(this.target, ids, () => false);
      const ofAnother = new Set([...named.keys()].map(keyOf));
      pair(
        candidates.filter((task) => !ofAnother.has(keyOf(task['Id']))),
        personOn,
      );
    }
    return [...second].map((task) => text(task['Id']));
  }
}

/**
 * Take, of the tasks Salesforce wrote, the one of an email that stands for the
 * task it deleted: that of the same person, the one the email names first, or
 * else the one it names of nobody. For a task of nobody, the one it names.
 */
function takeOne(theirs: Theirs[], email: string, was: Readonly<Row>): Row | undefined {
  const person = keyOf(was['WhoId']);
  const find = (named: boolean, of: (who: string) => boolean): number =>
    theirs.findIndex(
      (each) => each.named === named && each.emails.has(email) && of(keyOf(each.task['WhoId'])),
    );
  const isTheirs = (who: string): boolean => person === '' || who === person;
  const place = [find(true, isTheirs), find(false, isTheirs), find(true, (who) => who === '')].find(
    (at) => at >= 0,
  );
  return place === undefined ? undefined : theirs.splice(place, 1)[0].task;
}

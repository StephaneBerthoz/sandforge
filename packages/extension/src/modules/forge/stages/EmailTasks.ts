/**
 * The tasks of a clone's emails, linked to those Salesforce writes for them.
 *
 * Salesforce writes a task with an email related to anything but a case, and
 * writes the tasks of an email again as it ties it to its contacts: one a
 * contact, the one the email named deleted (`core/common/emailTasks.ts`). So
 * an email tied to somebody goes in without the task it names, its relations
 * after it, and its tasks last: each is linked here to the one Salesforce
 * made, and given what the source's holds.
 *
 * One for a run, shared by the nodes and the pages it writes.
 */

import {
  EMAIL_TASK_FIELD,
  TASK_SUBTYPE,
  emailsByTask,
  emailsNaming,
  emailsToTie,
  isAWho,
  isEmailTask,
  isTiedTo,
  relationsOfEmails,
  unlistedAmong,
  type EmailTasksGiven,
  type TaskAnswer,
} from '../../../core/common/emailTasks.js';
import {
  findEmailTasks,
  giveEmailTasks,
  type EmailTasksFound,
  type EmailWritten,
  type FirstTasks,
  type TaskToWrite,
} from '../../../core/common/emailTaskLinks.js';
import {
  EMAIL_RELATION,
  TIED_TO,
  emailRelationUntied,
  hasTheListOf,
  listsOnly,
} from '../../../core/common/emailRelations.js';
import { USER_KEY_PREFIX } from '../../../core/common/sameOwners.js';
import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import {
  EMAIL_MESSAGE,
  TASK,
  emailOnACase,
  linkedWithoutNotes,
  type RowsLeftToThePlatform,
  type SoqlQuery,
} from '../../../core/common/platformRecords.js';
import type { ExecutionObjectError, FieldInfo } from '../ForgeExecutor.js';
import type { ForgeRunStore } from '../ForgeRunStore.js';
import type { IdRemapper } from '../IdRemapper.js';
import type { RunRetried } from '../runRetried.js';
import type { PendingFkUpdate } from './BatchWriter.js';
import { EmailsTiedLate } from './EmailsTiedLate.js';
import type { CleanedRecord } from './RecordCleaner.js';

type Row = Record<string, unknown>;

/** What the run is, as it is asked about its emails. */
export interface EmailsOfTheRun {
  /** The objects the run writes. */
  readonly graph: { readonly nodes: ReadonlyArray<{ included: boolean; objectApiName: string }> };
  readonly config: {
    readonly fieldExclusions: Readonly<Record<string, readonly string[]>>;
    readonly ownerMappings: Readonly<Record<string, string>>;
    /** What the runs this one retries wrote. */
    readonly writtenBefore: { byTheRunRetried(sourceId: string): boolean };
  };
  /** Whether every row was read before the first write, and is in `preread` still. */
  readonly readsEverythingFirst: boolean;
  readonly preread: ReadonlyMap<string, { readonly records: ReadonlyArray<Row> }>;
  readonly remapper: IdRemapper;
  /** The source ids the run read. */
  readonly idsRead: { has(id: string): boolean };
  /** The target's users the run gives its records to, when it looks for them. */
  readonly sameOwners?: {
    learn(ids: Iterable<string>): Promise<void>;
    userId(sourceId: string): string | undefined;
  };
  readonly simulated: { idFor(keyPrefix: string | null | undefined): string } | null;
}

/** How the run asks its two orgs. */
export interface EmailTasksAsk {
  readonly source: SoqlQuery;
  readonly target: SoqlQuery;
  /** The fields an org has of an email. */
  readonly emailFields: (org: 'source' | 'target') => Promise<readonly FieldInfo[]>;
  /** The fields the target has of a task. */
  readonly taskFields: () => Promise<readonly FieldInfo[]>;
}

/** What the target takes of a task. */
export interface TasksInTheTarget {
  readonly fields?: readonly FieldInfo[];
  readonly updatable?: ReadonlySet<string>;
  readonly keyPrefix?: string | null;
}

/** What the run does with the tasks linked. */
export interface TasksLinked {
  /** The task is Salesforce's, written with an email the run created. */
  withItsEmail(sourceId: string): void;
  /** The lookups to fill in once every record is written. */
  owe(updates: readonly PendingFkUpdate[]): void;
  /** Sends an update of tasks; absent where the run updates nothing. */
  update?: (records: Row[]) => Promise<readonly TaskAnswer[]>;
  /** Told each task given fields, by its row and what was sent of it. */
  gave(row: CleanedRecord, sent: Readonly<Row>): void;
  /** Whether the run was cancelled. */
  stopped(): boolean;
}

/** What linking the tasks of a page came to. */
export interface EmailTasksSaid {
  linked: number;
  given: number;
  errors: ExecutionObjectError[];
}

const NOBODY: ReadonlySet<string> = new Set();

const RECORD_SUMMARY = '(tasks the platform wrote with the emails)';

const idOf = (row: Readonly<Row>): string => String(row['Id'] ?? '');
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Whose task on which record, in the source's ids. */
const personOn = (who: unknown, what: unknown): string => `${text(who)}|${text(what)}`;

/** The record an email is on. */
const recordOf = (email: Readonly<Row>): string =>
  text(email['RelatedToId']) || text(email['ParentId']);

const isAUser = (id: string): boolean => id.startsWith(USER_KEY_PREFIX);

/** The first characters of a task's id, and of an email's. */
const [TASK_KEY_PREFIX, EMAIL_KEY_PREFIX] = ['00T', '02s'];

/** An entry of the run's report that counts no failure. */
const reported = (stage: 'scope' | 'insert', attempted: number, messages: string[]) => ({
  objectApiName: TASK,
  stage,
  failedCount: 0,
  attemptedCount: attempted,
  samples: [{ recordSummary: RECORD_SUMMARY, messages }],
});

export class EmailTasks {
  /** The target's tasks linked so far, by the first characters of their ids. */
  private readonly taken = new Set<string>();
  /** The emails the runs this one retries created, by the first characters of their ids. */
  private readonly emailsBefore = new Set<string>();
  private readonly firsts: FirstTasks = new Map();
  /** The relations not to be sent, by source id: see `unlistedAmong`. */
  private readonly unlisted = new Set<string>();
  /** Of a simulation: the record each tied email is on, its addresses, and whom a real run would tie it to. */
  private readonly onWhat = new Map<string, { on: string; lists: Readonly<Row> }>();
  private readonly tiedTo = new Map<string, Set<string>>();
  /** Of a simulation: how many tasks a real run would find of somebody on a record, not yet linked. */
  private readonly awaited = new Map<string, number>();
  private notLookedUp = false;
  /** The emails of the run this one retries that this one ties. */
  readonly tiedLate = new EmailsTiedLate(
    (soql) => this.ask.target(soql),
    () => this.ask.taskFields(),
    this.taken,
  );

  /**
   * @param ask - The run's two orgs.
   * @param began - When the run first wrote, itself or those it goes on from:
   *   no task of its emails is older.
   */
  constructor(
    private readonly ask: EmailTasksAsk,
    private began: Date,
  ) {}

  /**
   * Take what the parts and the runs this one goes on from left: when the
   * first of them wrote, their emails, and the tasks of the target they linked
   * or created, which none of this one's is linked to.
   */
  goOnFrom(before: {
    store?: Pick<ForgeRunStore, 'resumes' | 'firstBegan' | 'mappings'>;
    retried?: Pick<RunRetried, 'wroteFrom'>;
    writtenBefore: Iterable<[string, string]> & EmailsOfTheRun['config']['writtenBefore'];
  }): void {
    const { store, retried, writtenBefore } = before;
    for (const date of [store?.firstBegan, retried?.wroteFrom]) {
      const at = Date.parse(date ?? '');
      if (Number.isFinite(at) && at < this.began.getTime()) this.began = new Date(at);
    }
    const take = (sourceId: string, targetId: string): void => {
      if (!sourceId.startsWith(TASK_KEY_PREFIX)) return;
      this.taken.add(targetId.slice(0, 15));
      this.tiedLate.wroteBefore(sourceId, targetId);
    };
    const wrote = (sourceId: string, targetId: string): void => {
      take(sourceId, targetId);
      if (sourceId.startsWith(EMAIL_KEY_PREFIX) && writtenBefore.byTheRunRetried(sourceId)) {
        this.emailsBefore.add(targetId.slice(0, 15));
      }
    };
    for (const [sourceId, targetId] of writtenBefore) wrote(sourceId, targetId);
    if (!store?.resumes) return;
    for (const { sourceId, targetId, kind } of store.mappings()) {
      if (kind === 'existing') wrote(sourceId, targetId);
    }
  }

  /** Whether the run ties its emails: it writes their relations, and whom they name. */
  private ties(run: EmailsOfTheRun): boolean {
    return (
      writes(run, EMAIL_RELATION) &&
      writes(run, EMAIL_MESSAGE) &&
      run.config.fieldExclusions[EMAIL_RELATION]?.includes(TIED_TO) !== true
    );
  }

  /**
   * The ids of the emails among `rows` to be tied to a contact, a lead or a
   * user: they go in without the task they name, which Salesforce writes again
   * as their relations tie them, and wait for none. Of a run that reads its
   * tables a page at a time, the source is asked whom they name.
   *
   * @param unread - What they are where the source does not answer: tied, as
   *   they first go in, for no task to be lost; not tied, of those that waited
   *   all the same, for each to go in.
   */
  async tiedAmong(
    run: EmailsOfTheRun,
    rows: ReadonlyArray<Row>,
    unread: 'tied' | 'untied' = 'tied',
  ): Promise<ReadonlySet<string>> {
    if (!this.ties(run)) return NOBODY;
    // One on no case goes in without its task whatever it is tied to: only a
    // simulation asks of it, to say which tasks Salesforce would write.
    const asked = rows.filter(
      (row) => text(row[EMAIL_TASK_FIELD]) !== '' && (run.simulated || emailOnACase(row)),
    );
    if (asked.length === 0) return NOBODY;
    let tied: ReadonlySet<string>;
    // The addresses each goes in with, less those the run leaves out.
    const leftOut = (run.config.fieldExclusions[EMAIL_MESSAGE] ?? []).map((field) => [field, null]);
    const lists = new Map(
      asked.map((row) => [idOf(row), { ...listsOnly(row), ...Object.fromEntries(leftOut) }]),
    );
    try {
      const relations = run.readsEverythingFirst
        ? this.relationsInHand(run, asked)
        : await relationsOfEmails(this.ask.source, asked.map(idOf));
      const users = relations.map((row) => text(row[TIED_TO])).filter(isAUser);
      if (users.length > 0) await run.sameOwners?.learn(new Set(users));
      const userOf = (id: string): string | undefined =>
        isAUser(id) ? (run.config.ownerMappings[id] ?? run.sameOwners?.userId(id)) : undefined;
      tied = await emailsToTie(
        relations,
        (id) => run.remapper.get(id) ?? userOf(id),
        this.ask.target,
        // One the run read has had its turn, before the emails: it is not in.
        (id) => isTiedTo(id) && !(run.idsRead.has(id) && run.remapper.get(id) === undefined),
        (id) => lists.get(id),
      );
      const unlisted = unlistedAmong(relations, tied, (id) => lists.get(id));
      for (const id of unlisted) this.unlisted.add(id);
    } catch {
      return unread === 'tied' ? new Set(asked.map(idOf)) : NOBODY;
    }
    if (run.simulated) {
      for (const row of asked) {
        const id = idOf(row);
        if (tied.has(id)) this.onWhat.set(id, { on: recordOf(row), lists: lists.get(id) ?? {} });
      }
    }
    return tied;
  }

  /** The relations of some emails, of a run that read every row before it wrote. */
  private relationsInHand(run: EmailsOfTheRun, emails: ReadonlyArray<Row>): Row[] {
    const ids = new Set(emails.map(idOf));
    return (run.preread.get(EMAIL_RELATION)?.records ?? []).filter((relation) =>
      ids.has(text(relation['EmailMessageId'])),
    );
  }

  /**
   * The rows of `rows` but the relations of an address their email goes in
   * without, that email waiting for the task it names: held back as rows whose
   * parent is not written, they would say so of an email about to be.
   */
  listed(
    objectApiName: string,
    rows: readonly Record<string, unknown>[],
    left: Pick<RowsLeftToThePlatform, 'leaveOutAs'>,
  ): Record<string, unknown>[] {
    if (objectApiName !== EMAIL_RELATION || this.unlisted.size === 0) return [...rows];
    return rows.filter((row) => {
      if (!this.unlisted.has(idOf(row))) return true;
      left.leaveOutAs(EMAIL_RELATION, idOf(row), emailRelationUntied('address'));
      return false;
    });
  }

  /** Of a simulation, the relations a real run would send: whom each email would be tied to. */
  wouldTie(run: Pick<EmailsOfTheRun, 'simulated'>, relations: readonly CleanedRecord[]): void {
    if (!run.simulated) return;
    for (const { source } of relations) {
      const email = text(source['EmailMessageId']);
      const who = text(source[TIED_TO]);
      const what = this.onWhat.get(email);
      const people = this.tiedTo.get(email) ?? new Set();
      if (what === undefined || !isAWho(who) || people.has(who)) continue;
      if (!hasTheListOf(source, what.lists)) continue;
      this.tiedTo.set(email, people.add(who));
      this.await(personOn(who, what.on), 1);
    }
  }

  private await(key: string, more: number): void {
    this.awaited.set(key, (this.awaited.get(key) ?? 0) + more);
  }

  /**
   * Link, of the tasks about to be written, each Salesforce wrote itself with
   * an email of the run, or as it tied one: given what the source's holds,
   * mapped to that record and out of the rows the write sends. Sent, it would
   * stand beside Salesforce's, twice for one email.
   *
   * A task Salesforce made none for goes in with the others, and the email on
   * a case that names it, which went in without it, is given it once it is
   * written.
   *
   * @param cleaned - The node's rows as cleaned; those linked are removed.
   * @param payloads - Their payloads, index-aligned; those linked are removed.
   */
  async link(
    run: EmailsOfTheRun,
    cleaned: CleanedRecord[],
    payloads: Row[],
    target: TasksInTheTarget,
    to: TasksLinked,
  ): Promise<EmailTasksSaid> {
    const said: EmailTasksSaid = { linked: 0, given: 0, errors: [] };
    if (cleaned.length === 0 || !writes(run, EMAIL_MESSAGE)) return said;
    const tasks = cleaned.map((row, index): TaskToWrite => ({
      id: idOf(row.source),
      source: row.source,
      payload: payloads[index] ?? {},
      owed: new Set(row.nullifiedFks.map(({ field }) => field)),
    }));
    let found: EmailTasksFound;
    try {
      const naming = await this.emailsOf(run, cleaned);
      found = run.simulated
        ? this.simulated(run, cleaned, naming, target)
        : await this.found(run, tasks, naming, target);
    } catch (err: unknown) {
      if (!this.notLookedUp) {
        said.errors.push(
          reported('scope', 0, [`Not looked up, so written as read: ${extractErrorMessage(err)}`]),
        );
      }
      this.notLookedUp = true;
      return said;
    }
    const { records } = found;
    await this.oweTheirTasks(cleaned, found, to);
    if (records.size === 0) return said;
    // Given their fields before they are linked: a run stopped in between
    // finds them again when it is taken up, and gives what is left.
    if (!run.simulated) {
      const { given, without } = await this.give(cleaned, tasks, records, target, to);
      said.given = given;
      const short = linkedWithoutNotes(without);
      if (short.length > 0) said.errors.push(reported('insert', records.size, short));
    }
    for (const [index, record] of records) {
      const row = cleaned[index];
      const sourceId = idOf(row.source);
      const recordId = idOf(record);
      // A real run counts the emails and phones of the update instead.
      if (run.simulated) to.gave(row, payloads[index] ?? row.cleaned);
      // The run's to delete: Salesforce says it deletes the task an email names
      // with it, and nothing of those of its other contacts.
      run.remapper.add(sourceId, recordId, TASK);
      this.taken.add(recordId.slice(0, 15));
      to.withItsEmail(sourceId);
      if (row.nullifiedFks.length > 0) {
        to.owe(
          row.nullifiedFks.map((nf): PendingFkUpdate => ({
            objectApiName: TASK,
            newId: recordId,
            sourceId,
            fieldName: nf.field,
            sourceRefId: nf.sourceRefId,
            ...(nf.insertOnly ? { insertOnly: true as const } : {}),
          })),
        );
      }
    }
    run.remapper.persist();
    for (const index of [...records.keys()].sort((a, b) => b - a)) {
      cleaned.splice(index, 1);
      payloads.splice(index, 1);
    }
    said.linked = records.size;
    return said;
  }

  /**
   * Owe the task it names to each email on a case that went in without it and
   * that the target gave none, its relations refused: filled in once the task
   * is written, or said to be left empty where only an insert sets it.
   */
  private async oweTheirTasks(
    cleaned: readonly CleanedRecord[],
    { records, withoutTheirs }: EmailTasksFound,
    to: TasksLinked,
  ): Promise<void> {
    const owed = cleaned.flatMap(({ source }, index): PendingFkUpdate[] => {
      const email = records.has(index) ? undefined : withoutTheirs.get(idOf(source));
      if (email === undefined) return [];
      return [
        {
          objectApiName: EMAIL_MESSAGE,
          newId: email.id,
          sourceId: email.source,
          fieldName: EMAIL_TASK_FIELD,
          sourceRefId: idOf(source),
        },
      ];
    });
    if (owed.length === 0) return;
    const fields = await this.ask.emailFields('target').catch(() => []);
    const fixed = fields.some(
      ({ name, updateable }) => name === EMAIL_TASK_FIELD && updateable === false,
    );
    to.owe(owed.map((update) => (fixed ? { ...update, insertOnly: true as const } : update)));
  }

  /** The email of the source that names each task of the page, by the task's id. */
  private async emailsOf(
    run: EmailsOfTheRun,
    cleaned: readonly CleanedRecord[],
  ): Promise<ReadonlyMap<string, Readonly<Row>>> {
    if (run.readsEverythingFirst) {
      return emailsByTask(run.preread.get(EMAIL_MESSAGE)?.records ?? []);
    }
    // Read without its subtype, any task may be an email's.
    const tasks = cleaned.flatMap(({ source }) =>
      isEmailTask(source) || source[TASK_SUBTYPE] === undefined ? [idOf(source)] : [],
    );
    if (tasks.length === 0) return new Map();
    const fields = await this.ask.emailFields('source').catch(() => []);
    return emailsNaming(this.ask.source, tasks, (field) =>
      fields.some(({ name, queryable }) => name === field && queryable !== false),
    );
  }

  /** What the target holds of the tasks of the page. */
  private found(
    run: EmailsOfTheRun,
    tasks: readonly TaskToWrite[],
    naming: ReadonlyMap<string, Readonly<Row>>,
    target: TasksInTheTarget,
  ): Promise<EmailTasksFound> {
    const { remapper, config } = run;
    return findEmailTasks({
      tasks,
      emailOf: (task) => {
        const email = naming.get(task);
        if (!email) return undefined;
        const source = idOf(email);
        const id = remapper.get(source);
        const ofTheRun =
          remapper.wasWritten(source) || config.writtenBefore.byTheRunRetried(source);
        if (id === undefined || !ofTheRun) return undefined;
        return { source, id, onACase: emailOnACase(email) };
      },
      ties: this.ties(run),
      query: this.ask.target,
      readable: (field) =>
        target.fields === undefined ||
        target.fields.some(({ name, queryable }) => name === field && queryable !== false),
      began: this.began,
      ours: (id) => this.emailsBefore.has(id.slice(0, 15)) || remapper.createdTarget(id),
      firsts: this.firsts,
      known: this.tiedLate.free,
      taken: (id) => this.taken.has(id.slice(0, 15)) || remapper.createdTarget(id),
    });
  }

  /** Give the target's tasks what the source's hold. */
  private give(
    cleaned: readonly CleanedRecord[],
    tasks: readonly TaskToWrite[],
    records: ReadonlyMap<number, Row>,
    target: TasksInTheTarget,
    to: TasksLinked,
  ): Promise<EmailTasksGiven> {
    return giveEmailTasks(tasks, records, {
      updatable: (field) =>
        target.updatable
          ? target.updatable.has(field)
          : target.fields?.find(({ name }) => name === field)?.updateable !== false,
      ...(to.update ? { update: to.update } : {}),
      gave: (index, sent) => to.gave(cleaned[index], sent),
      stopped: () => to.stopped(),
    });
  }

  /** The tasks a real run would find written, each under an id of the simulation. */
  private simulated(
    run: EmailsOfTheRun,
    cleaned: readonly CleanedRecord[],
    naming: ReadonlyMap<string, Readonly<Row>>,
    target: TasksInTheTarget,
  ): EmailTasksFound {
    const records = new Map<number, Row>();
    const withoutTheirs = new Map<string, EmailWritten>();
    const link = (index: number, key: string | undefined): void => {
      records.set(index, { Id: run.simulated?.idFor(target.keyPrefix) ?? '' });
      if (key !== undefined && (this.awaited.get(key) ?? 0) > 0) this.await(key, -1);
    };
    cleaned.forEach(({ source }, index) => {
      const email = naming.get(idOf(source));
      if (!email || !run.remapper.isCreated(idOf(email))) return;
      const people = this.tiedTo.get(idOf(email));
      // Salesforce writes the task of an email on a case as it ties it alone.
      if (!people && emailOnACase(email)) return;
      const who = text(source['WhoId']);
      const theirs = people?.has(who) ? who : [...(people ?? [])][0];
      link(index, theirs === undefined ? undefined : personOn(theirs, recordOf(email)));
    });
    cleaned.forEach(({ source }, index) => {
      if (records.has(index) || !isEmailTask(source)) return;
      const key = personOn(source['WhoId'], source['WhatId']);
      if ((this.awaited.get(key) ?? 0) > 0) link(index, key);
    });
    cleaned.forEach(({ source: task }, index) => {
      const email = records.has(index) ? undefined : naming.get(idOf(task));
      if (!email || !emailOnACase(email)) return;
      // Tied to a user alone, it goes in without the task no write makes for it.
      const source = idOf(email);
      const id = this.onWhat.has(source) ? run.remapper.get(source) : undefined;
      if (id !== undefined) withoutTheirs.set(idOf(task), { source, id, onACase: true });
    });
    return { records, withoutTheirs };
  }
}

/** Whether the run writes an object. */
function writes(run: Pick<EmailsOfTheRun, 'graph'>, objectApiName: string): boolean {
  return run.graph.nodes.some((node) => node.included && node.objectApiName === objectApiName);
}

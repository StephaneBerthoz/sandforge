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
  emailTasksOfTheTarget,
  emailTasksShortWords,
  emailsByTask,
  emailsNaming,
  emailsToTie,
  fieldsOfTheTask,
  giveTasksTheirFields,
  isAWho,
  isEmailTask,
  pairedEmailTasks,
  relationsOfEmails,
  type EmailTasksGiven,
  type TaskAnswer,
  type TaskToPair,
} from '../../../core/common/emailTasks.js';
import { EMAIL_RELATION, TIED_TO } from '../../../core/common/emailRelations.js';
import { USER_KEY_PREFIX } from '../../../core/common/sameOwners.js';
import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import {
  EMAIL_MESSAGE,
  TASK,
  emailOnACase,
  tasksWrittenWithEmails,
  type SoqlQuery,
} from '../../../core/common/platformRecords.js';
import { soqlDateTimeOf } from '../../sync/SyncDelta.js';
import type { ExecutionObjectError, FieldInfo } from '../ForgeExecutor.js';
import type { ForgeRunStore } from '../ForgeRunStore.js';
import type { IdRemapper } from '../IdRemapper.js';
import { JOURNAL_LAST_WRITE_SLACK_MS } from '../journalDates.js';
import type { RunRetried } from '../runRetried.js';
import type { PendingFkUpdate } from './BatchWriter.js';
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

/** The tasks of a page, linked, and the emails still without one. */
interface TasksFound {
  /** The target's record of each task linked, by the row's index. */
  records: Map<number, Row>;
  /** The email on a case that names each task of the page, when the target gave it none, by the task's id. */
  withoutTheirs: Map<string, string>;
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

/** The first characters of a task's id. */
const TASK_KEY_PREFIX = '00T';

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
  /** The source ids of the tasks linked. */
  private readonly linkedRows = new Set<string>();
  /** Of a simulation: the record each tied email is on, and whom a real run would tie it to. */
  private readonly onWhat = new Map<string, string>();
  private readonly tiedTo = new Map<string, Set<string>>();
  /** Of a simulation: how many tasks a real run would find of somebody on a record, not yet linked. */
  private readonly awaited = new Map<string, number>();
  private notLookedUp = false;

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
   * first of them wrote, and the tasks of the target they linked or created,
   * which none of this one's is linked to.
   */
  goOnFrom(before: {
    store?: Pick<ForgeRunStore, 'resumes' | 'firstBegan' | 'mappings'>;
    retried?: Pick<RunRetried, 'wroteFrom'>;
    writtenBefore: Iterable<[string, string]>;
  }): void {
    const { store, retried, writtenBefore } = before;
    for (const date of [store?.firstBegan, retried?.wroteFrom]) {
      const at = Date.parse(date ?? '');
      if (Number.isFinite(at) && at < this.began.getTime()) this.began = new Date(at);
    }
    const take = (sourceId: string, targetId: string): void => {
      if (sourceId.startsWith(TASK_KEY_PREFIX)) this.taken.add(targetId.slice(0, 15));
    };
    for (const [sourceId, targetId] of writtenBefore) take(sourceId, targetId);
    if (!store?.resumes) return;
    for (const { sourceId, targetId, kind } of store.mappings()) {
      if (kind === 'existing') take(sourceId, targetId);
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
      );
    } catch {
      return unread === 'tied' ? new Set(asked.map(idOf)) : NOBODY;
    }
    if (run.simulated) {
      for (const row of asked) if (tied.has(idOf(row))) this.onWhat.set(idOf(row), recordOf(row));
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

  /** Of a simulation, the relations a real run would send: whom each email would be tied to. */
  wouldTie(run: Pick<EmailsOfTheRun, 'simulated'>, relations: readonly CleanedRecord[]): void {
    if (!run.simulated) return;
    for (const { source } of relations) {
      const email = text(source['EmailMessageId']);
      const who = text(source[TIED_TO]);
      const what = this.onWhat.get(email);
      const people = this.tiedTo.get(email) ?? new Set();
      if (what === undefined || !isAWho(who) || people.has(who)) continue;
      this.tiedTo.set(email, people.add(who));
      this.await(personOn(who, what), 1);
    }
  }

  private await(key: string, more: number): void {
    this.awaited.set(key, (this.awaited.get(key) ?? 0) + more);
  }

  /** Whether the task `sourceId` was linked to one Salesforce wrote with an email of the run. */
  holds(sourceId: string): boolean {
    return this.linkedRows.has(sourceId);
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
    let found: TasksFound;
    try {
      const naming = await this.emailsOf(run, cleaned);
      found = run.simulated
        ? this.simulated(run, cleaned, naming, target)
        : await this.found(run, cleaned, payloads, naming, target);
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
    await this.oweTheirTasks(run, cleaned, found, to);
    if (records.size === 0) return said;
    // Given their fields before they are linked: a run stopped in between
    // finds them again when it is taken up, and gives what is left.
    if (!run.simulated) {
      const given = await this.give(cleaned, payloads, records, target, to);
      said.given = given.given;
      const short = emailTasksShortWords(given);
      if (short.length > 0) said.errors.push(reported('insert', records.size, short));
    }
    for (const [index, record] of records) {
      const row = cleaned[index];
      const sourceId = idOf(row.source);
      const recordId = idOf(record);
      // A real run counts the emails and phones of the update instead.
      if (run.simulated) to.gave(row, payloads[index] ?? row.cleaned);
      run.remapper.addExisting(sourceId, recordId, TASK);
      this.taken.add(recordId.slice(0, 15));
      this.linkedRows.add(sourceId);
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
    run: EmailsOfTheRun,
    cleaned: readonly CleanedRecord[],
    { records, withoutTheirs }: TasksFound,
    to: TasksLinked,
  ): Promise<void> {
    const owed = cleaned.flatMap(({ source }, index): PendingFkUpdate[] => {
      const email = records.has(index) ? undefined : withoutTheirs.get(idOf(source));
      const newId = email === undefined ? undefined : run.remapper.get(email);
      if (email === undefined || newId === undefined) return [];
      return [
        {
          objectApiName: EMAIL_MESSAGE,
          newId,
          sourceId: email,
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

  /** What the target holds of the tasks of the page: see {@link TasksFound}. */
  private async found(
    run: EmailsOfTheRun,
    cleaned: readonly CleanedRecord[],
    payloads: readonly Row[],
    naming: ReadonlyMap<string, Readonly<Row>>,
    target: TasksInTheTarget,
  ): Promise<TasksFound> {
    const { remapper, config } = run;
    /** The target's email that names each task, when the run or one it goes on from wrote it. */
    const emailOf = new Map<string, string>();
    for (const { source } of cleaned) {
      const email = naming.get(idOf(source));
      if (!email) continue;
      const id = idOf(email);
      const written = remapper.get(id);
      if (written === undefined) continue;
      if (remapper.wasWritten(id) || config.writtenBefore.byTheRunRetried(id)) {
        emailOf.set(idOf(source), written);
      }
    }
    const taskOf = await tasksWrittenWithEmails(this.ask.target, [...new Set(emailOf.values())]);
    const withoutTheirs = new Map<string, string>();
    for (const [task, written] of emailOf) {
      const email = naming.get(task);
      if (email && !taskOf.has(written) && emailOnACase(email)) {
        withoutTheirs.set(task, idOf(email));
      }
    }
    const ties =
      this.ties(run) && target.fields?.some(({ name }) => name === TASK_SUBTYPE) !== false;
    const rows = new Map<number, TaskToPair>();
    cleaned.forEach(({ source }, index) => {
      const theirs = taskOf.get(emailOf.get(idOf(source)) ?? '');
      const ofAnEmail = ties && isEmailTask(source);
      if (theirs === undefined && !ofAnEmail) return;
      const payload = payloads[index] ?? {};
      rows.set(index, {
        who: payload['WhoId'],
        what: payload['WhatId'],
        subject: payload['Subject'],
        ofAnEmail,
        ...(theirs !== undefined ? { named: theirs } : {}),
      });
    });
    if (rows.size === 0) return { records: new Map(), withoutTheirs };
    const readable = (field: string): boolean =>
      target.fields === undefined ||
      target.fields.some(({ name, queryable }) => name === field && queryable !== false);
    const held = await emailTasksOfTheTarget(this.ask.target, {
      whos: [...rows.values()].flatMap(({ who, ofAnEmail }) => (ofAnEmail ? [who] : [])),
      named: [...rows.values()].flatMap(({ named }) => (named === undefined ? [] : [named])),
      fields: [...rows.keys()]
        .flatMap((index) => Object.keys(payloads[index] ?? {}))
        .concat('Description', 'ActivityDate')
        .filter(readable),
      since: soqlDateTimeOf(
        new Date(this.began.getTime() - JOURNAL_LAST_WRITE_SLACK_MS).toISOString(),
      ),
    });
    // One its email names is there, whatever the read made of it.
    const answered = new Set(held.map((task) => idOf(task).slice(0, 15)));
    for (const { named } of rows.values()) {
      if (named !== undefined && !answered.has(named.slice(0, 15))) held.push({ Id: named });
    }
    const records = pairedEmailTasks(
      rows,
      held,
      (id) => this.taken.has(id.slice(0, 15)) || remapper.createdTarget(id),
    );
    return { records, withoutTheirs };
  }

  /** Give the target's tasks what the source's hold. */
  private give(
    cleaned: readonly CleanedRecord[],
    payloads: readonly Row[],
    records: ReadonlyMap<number, Row>,
    target: TasksInTheTarget,
    to: TasksLinked,
  ): Promise<EmailTasksGiven> {
    const updatable = (field: string): boolean =>
      target.updatable
        ? target.updatable.has(field)
        : target.fields?.find(({ name }) => name === field)?.updateable !== false;
    const rowOf = new Map<string, CleanedRecord>();
    const tasks = [...records].map(([index, held]) => {
      const row = cleaned[index];
      const id = idOf(held);
      rowOf.set(id, row);
      const owed = new Set(row.nullifiedFks.map(({ field }) => field));
      return {
        id,
        ...fieldsOfTheTask(payloads[index] ?? {}, row.source, held, updatable, owed),
      };
    });
    return giveTasksTheirFields(
      tasks,
      to.update,
      (id, sent) => {
        const row = rowOf.get(id);
        if (row) to.gave(row, sent);
      },
      () => to.stopped(),
    );
  }

  /** The tasks a real run would find written, each under an id of the simulation. */
  private simulated(
    run: EmailsOfTheRun,
    cleaned: readonly CleanedRecord[],
    naming: ReadonlyMap<string, Readonly<Row>>,
    target: TasksInTheTarget,
  ): TasksFound {
    const records = new Map<number, Row>();
    const withoutTheirs = new Map<string, string>();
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
    cleaned.forEach(({ source }, index) => {
      const email = records.has(index) ? undefined : naming.get(idOf(source));
      // Tied to a user alone, it goes in without the task no write makes for it.
      if (email && this.onWhat.has(idOf(email)) && emailOnACase(email)) {
        withoutTheirs.set(idOf(source), idOf(email));
      }
    });
    return { records, withoutTheirs };
  }
}

/** Whether the run writes an object. */
function writes(run: Pick<EmailsOfTheRun, 'graph'>, objectApiName: string): boolean {
  return run.graph.nodes.some((node) => node.included && node.objectApiName === objectApiName);
}

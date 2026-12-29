/**
 * The emails a Retry ties to their contacts where the run it retries could
 * not: the target refused their relations, and their tasks went in all the
 * same (`EmailTasks`).
 *
 * As the Retry ties one, Salesforce deletes the task it names and writes one a
 * contact: the task the run had given the source's words is gone, or stands
 * there beside Salesforce's. So the task deleted is written again, linked to
 * Salesforce's by the turn of the tasks as any other is; and of two standing
 * for one of the source, Salesforce's goes, made a moment ago by this run's
 * own relation. The run retried's may have been typed on since.
 */

import { TIED_TO } from '../../../core/common/emailRelations.js';
import { TASK_SUBTYPE, isEmailTask, isTiedTo } from '../../../core/common/emailTasks.js';
import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import {
  ACTIVITY_OF_RELATION,
  TASK,
  tasksWrittenWithEmails,
  type SoqlQuery,
} from '../../../core/common/platformRecords.js';
import { sanitizeSoqlValue } from '../../../core/common/soqlValidator.js';
import type { ExecutionObjectError, UpdateResult } from '../ForgeExecutor.js';
import type { CleanedRecord } from './RecordCleaner.js';

type Row = Record<string, unknown>;

/** What the run is, as it is asked about the emails it ties. */
export interface TiesOfTheRun {
  readonly config: {
    readonly writtenBefore: { byTheRunRetried(sourceId: string): boolean };
  };
  readonly remapper: { get(sourceId: string): string | undefined };
  /** Set of a run that only simulates its writes. */
  readonly simulated: unknown;
}

/** Deletes tasks of the target, and answers of each in its order. */
export type RemoveTasks = (ids: string[]) => Promise<readonly UpdateResult[]>;

/** What the ties came to, of the tasks the run retried wrote. */
export interface LateTiesSettled {
  /** The rows whose task Salesforce deleted: written again. */
  readonly again: ReadonlySet<Row>;
  readonly errors: ExecutionObjectError[];
}

/** What Salesforce did of the tasks as the emails were tied. */
interface Rewritten {
  /** The tasks it deleted, by the first characters of their ids. */
  readonly gone: ReadonlySet<string>;
  /** Those it wrote, less the ones a row of the source was matched to. */
  readonly theirs: Row[];
}

const IDS_PER_CALL = 200;

/** How far apart the tasks one call makes are dated, in milliseconds: the org dates to the second. */
const SAME_CALL_MS = 2_000;

/** How many ids a report names. */
const IDS_SAID = 5;

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const keyOf = (id: unknown): string => text(id).slice(0, 15);
const dateOf = (task: Readonly<Row>, field = 'CreatedDate'): number =>
  Date.parse(text(task[field]));

/** Whose task on which record. */
const personOn = (who: unknown, what: unknown): string => `${keyOf(who)}|${keyOf(what)}`;

/** Whether two tasks are of one email, written by one call. */
const ofOneCall = (a: Readonly<Row>, b: Readonly<Row>): boolean =>
  ['WhatId', 'Subject', 'CreatedById'].every((field) => a[field] === b[field]) &&
  Math.abs(dateOf(a) - dateOf(b)) <= SAME_CALL_MS;

/** An entry of the run's report that counts no failure. */
const reported = (message: string): ExecutionObjectError => ({
  objectApiName: TASK,
  stage: 'scope',
  failedCount: 0,
  attemptedCount: 0,
  samples: [
    {
      recordSummary: '(tasks the platform wrote as this run tied their emails)',
      messages: [message],
    },
  ],
});

export class EmailsTiedLate {
  /** The task each email about to be tied named before it was, by the email's id in the target. */
  private readonly named = new Map<string, string>();
  private rewritten: Promise<Rewritten> | undefined;
  /** The tasks written again, by their ids in the source. */
  private readonly again = new Set<string>();
  /** Why the target would not say which task the emails named, when it would not. */
  private unasked: string | undefined;

  /**
   * @param target - Asks the target.
   * @param taken - The tasks of the target no other of the source is linked
   *   to, by the first characters of their ids: told those deleted, which an
   *   email may name still.
   */
  constructor(
    private readonly target: SoqlQuery,
    private readonly taken: Set<string>,
  ) {}

  /**
   * Note the emails the run retried wrote that `relations`, about to be sent,
   * tie to somebody, with the task each names until then. Nothing is asked for
   * a run that writes its emails itself.
   */
  async about(run: TiesOfTheRun, relations: readonly CleanedRecord[]): Promise<void> {
    if (run.simulated) return;
    const emails = relations.flatMap(({ source, cleaned }) => {
      const email = text(source['EmailMessageId']);
      const ties = isTiedTo(source[TIED_TO]) && text(cleaned[TIED_TO]) !== '';
      if (!ties || !run.config.writtenBefore.byTheRunRetried(email)) return [];
      const id = run.remapper.get(email);
      return id === undefined || this.named.has(id) ? [] : [id];
    });
    if (emails.length === 0) return;
    this.rewritten = undefined;
    for (const id of emails) this.named.set(id, '');
    try {
      for (const [id, task] of await tasksWrittenWithEmails(this.target, [...new Set(emails)]))
        this.named.set(id, task);
    } catch (err: unknown) {
      this.unasked = extractErrorMessage(err);
    }
  }

  /**
   * Of `rows`, tasks the run retried wrote, those Salesforce deleted as this
   * one tied their email. Of the tasks it wrote then, each that stands beside
   * another of `rows` is deleted, or said when it cannot be.
   *
   * @param remove - Absent where the run deletes nothing.
   */
  async settle(
    run: TiesOfTheRun,
    rows: ReadonlyArray<Row>,
    remove?: RemoveTasks,
  ): Promise<LateTiesSettled> {
    const again = new Set<Row>();
    if (this.named.size === 0 || rows.length === 0) return { again, errors: [] };
    const errors = this.saidUnasked();
    const ours = (row: Row): string => text(run.remapper.get(text(row['Id'])));
    const twice: string[] = [];
    try {
      const { gone, theirs } = await (this.rewritten ??= this.whatWasRewritten());
      /** Takes, of Salesforce's, the one of the row's person on its record. */
      const matched = (row: Row): string | undefined => {
        const of = (field: string): string | undefined => run.remapper.get(text(row[field]));
        const key = personOn(of('WhoId'), of('WhatId'));
        const at = theirs.findIndex((task) => personOn(task['WhoId'], task['WhatId']) === key);
        return at < 0 ? undefined : text(theirs.splice(at, 1)[0]['Id']);
      };
      for (const row of rows) {
        if (!gone.has(keyOf(ours(row)))) continue;
        again.add(row);
        matched(row);
      }
      const both = rows.flatMap((row) => {
        const task = isEmailTask(row) && !again.has(row) ? matched(row) : undefined;
        return task === undefined ? [] : [{ row, task }];
      });
      const standing = await this.standing(both.map(({ row }) => ours(row)));
      for (const { row, task } of both) {
        if (standing.has(keyOf(ours(row)))) twice.push(task);
        else again.add(row);
      }
    } catch (err: unknown) {
      this.named.clear();
      errors.push(
        reported(
          'Not looked up: they may stand beside those the run retried wrote. ' +
            extractErrorMessage(err),
        ),
      );
    }
    for (const row of again) this.again.add(text(row['Id']));
    return { again, errors: [...errors, ...(await this.removed(twice, remove))] };
  }

  /** Of rows of an object, the relations of the tasks written again, deleted with those they replace. */
  relationsAgain(objectApiName: string, rows: ReadonlyArray<Row>): ReadonlySet<Row> {
    const field = ACTIVITY_OF_RELATION[objectApiName];
    if (field === undefined || this.again.size === 0) return new Set();
    return new Set(rows.filter((row) => this.again.has(text(row[field]))));
  }

  /** What is said once of the emails whose task was not read before they were tied. */
  private saidUnasked(): ExecutionObjectError[] {
    const why = this.unasked;
    if (why === undefined) return [];
    this.unasked = undefined;
    return [
      reported(
        `Which task each email named was not read before it was tied (${why}): one the target ` +
          'deleted, of somebody it wrote none again for, is missing.',
      ),
    ];
  }

  /** Of tasks of the target, those that are there, by the first characters of their ids. */
  private async standing(ids: readonly string[]): Promise<ReadonlySet<string>> {
    const rows = await this.byLists(ids, (list) => `SELECT Id FROM ${TASK} WHERE Id IN (${list})`);
    return new Set(rows.map((row) => keyOf(row['Id'])));
  }

  /** What became of the tasks of the emails tied: the one each named, and those written since. */
  private async whatWasRewritten(): Promise<Rewritten> {
    const now = await tasksWrittenWithEmails(this.target, [...this.named.keys()]);
    const gone = new Set<string>();
    const firsts = new Set<string>();
    for (const [email, task] of now) {
      const before = this.named.get(email) ?? '';
      if (keyOf(task) === keyOf(before)) continue;
      if (before !== '') gone.add(keyOf(before));
      firsts.add(task);
    }
    if (firsts.size === 0) return { gone, theirs: [] };
    const columns = 'Id, WhoId, WhatId, Subject, CreatedDate, CreatedById, LastModifiedDate';
    const named = await this.byLists(
      firsts,
      (list) => `SELECT ${columns} FROM ${TASK} WHERE Id IN (${list})`,
    );
    const since = Math.min(...named.map((task) => dateOf(task)).filter(Number.isFinite));
    if (!Number.isFinite(since)) return { gone, theirs: [] };
    const from = new Date(since - SAME_CALL_MS).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const others = await this.byLists(
      named.flatMap((task) => text(task['WhatId']) || []),
      (list) =>
        `SELECT ${columns} FROM ${TASK} WHERE ${TASK_SUBTYPE} = 'Email' ` +
        `AND WhatId IN (${list}) AND CreatedDate >= ${from}`,
    );
    const theirs = new Map(
      [...named, ...others.filter((task) => named.some((first) => ofOneCall(first, task)))].map(
        (task) => [keyOf(task['Id']), task],
      ),
    );
    return { gone, theirs: [...theirs.values()].filter(({ Id }) => !this.taken.has(keyOf(Id))) };
  }

  private async byLists(ids: Iterable<string>, ask: (list: string) => string): Promise<Row[]> {
    const all = [...new Set(ids)];
    const rows: Row[] = [];
    for (let at = 0; at < all.length; at += IDS_PER_CALL) {
      const list = all.slice(at, at + IDS_PER_CALL).map((id) => `'${sanitizeSoqlValue(id)}'`);
      for (const row of await this.target(ask(list.join(', ')))) rows.push(row);
    }
    return rows;
  }

  /** Delete tasks that stand twice, and what is to be said of it. */
  private async removed(ids: string[], remove?: RemoveTasks): Promise<ExecutionObjectError[]> {
    if (ids.length === 0) return [];
    const left: string[] = [];
    const why = new Set<string>();
    for (let at = 0; at < ids.length; at += IDS_PER_CALL) {
      const sent = ids.slice(at, at + IDS_PER_CALL);
      const answers = remove ? await remove(sent).catch(refusedAll) : [];
      sent.forEach((id, place) => {
        this.taken.add(keyOf(id));
        if (answers[place]?.success === true) return;
        left.push(id);
        for (const reason of answers[place]?.errors ?? []) why.add(reason);
      });
    }
    const deleted = ids.length - left.length;
    return [
      ...(deleted > 0
        ? [reported(`${deleted} deleted: the run retried had written them already.`)]
        : []),
      ...(left.length > 0
        ? [
            reported(
              `${left.length} stand beside those the run retried wrote, for you to delete ` +
                `(${left.slice(0, IDS_SAID).join(', ')}${left.length > IDS_SAID ? ', …' : ''})` +
                (why.size > 0 ? `: ${[...why].join(' | ')}` : ''),
            ),
          ]
        : []),
    ];

    function refusedAll(err: unknown): UpdateResult[] {
      const errors = [extractErrorMessage(err)];
      return ids.map((id) => ({ id, success: false, errors }));
    }
  }
}

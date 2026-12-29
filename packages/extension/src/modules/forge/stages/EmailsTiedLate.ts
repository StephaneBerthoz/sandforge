/**
 * The emails a Retry ties to their contacts where the run it retries could
 * not: the target refused their relations, and their tasks went in all the
 * same (`EmailTasks`). What Salesforce does of those tasks then is put right
 * by `LateEmailTies`: here, which emails they are, what each task is the copy
 * of from then on, and what the run's report says of it.
 */

import { TIED_TO } from '../../../core/common/emailRelations.js';
import { isEmailTask, isTiedTo } from '../../../core/common/emailTasks.js';
import {
  LateEmailTies,
  reasonsOf,
  someIds,
  type LateTieWrites,
  type TaskField,
} from '../../../core/common/lateEmailTies.js';
import {
  ACTIVITY_OF_RELATION,
  TASK,
  linkedWithoutNote,
  type SoqlQuery,
} from '../../../core/common/platformRecords.js';
import type { ExecutionObjectError } from '../ForgeExecutor.js';
import type { CleanedRecord } from './RecordCleaner.js';

type Row = Record<string, unknown>;

/** What the run is, as it is asked about the emails it ties. */
export interface TiesOfTheRun {
  readonly config: {
    readonly writtenBefore: { byTheRunRetried(sourceId: string): boolean };
  };
  readonly remapper: {
    get(sourceId: string): string | undefined;
    add(sourceId: string, targetId: string, objectApiName: string): void;
    addExisting(sourceId: string, targetId: string, objectApiName: string): void;
  };
  /** Set of a run that only simulates its writes. */
  readonly simulated: unknown;
}

/** How the run writes the tasks, and what it is told of them. */
export interface TasksOfTheTies extends LateTieWrites {
  /** The task is Salesforce's, written with an email of the run's. */
  withItsEmail(sourceId: string): void;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const keyOf = (id: unknown): string => text(id).slice(0, 15);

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
  private readonly ties: LateEmailTies;
  /** The source's id of each task the run retried wrote, by the first characters of the target's. */
  private readonly sourceOf = new Map<string, string>();
  /** The tasks another now stands for, by their ids in the source. */
  private readonly moved = new Set<string>();

  /**
   * @param target - Asks the target.
   * @param fields - The fields the target has of a task.
   * @param taken - The tasks of the target no other of the source is linked
   *   to, by the first characters of their ids: told those of the run retried,
   *   and those that stand for one of them.
   */
  constructor(
    target: SoqlQuery,
    fields: () => Promise<readonly TaskField[]>,
    private readonly taken: Set<string>,
  ) {
    this.ties = new LateEmailTies(target, fields);
  }

  /** Note a task a run before this one wrote or linked. */
  wroteBefore(sourceId: string, targetId: string): void {
    this.sourceOf.set(keyOf(targetId), sourceId);
  }

  /** The tasks Salesforce wrote then for one the run has still to write. */
  get free(): ReadonlySet<string> {
    return this.ties.free;
  }

  /**
   * Note the emails the run retried wrote that `relations`, about to be sent,
   * tie to somebody. Nothing is asked for a run that writes its emails itself.
   */
  async about(run: TiesOfTheRun, relations: readonly CleanedRecord[]): Promise<void> {
    if (run.simulated) return;
    await this.ties.about(
      relations.flatMap(({ source, cleaned }) => {
        const email = text(source['EmailMessageId']);
        const ties = isTiedTo(source[TIED_TO]) && text(cleaned[TIED_TO]) !== '';
        if (!ties || !run.config.writtenBefore.byTheRunRetried(email)) return [];
        return run.remapper.get(email) ?? [];
      }),
    );
  }

  /**
   * Put right the tasks of the emails noted, once their relations went: each
   * of the source is mapped to the one that stands for it now.
   *
   * @returns What the run's report says of it.
   */
  async settle(run: TiesOfTheRun, to: TasksOfTheTies): Promise<ExecutionObjectError[]> {
    const { moved, made, lost, without, deleted, twice, unread } = await this.ties.settle(
      (task) => this.taken.has(keyOf(task)),
      to,
    );
    for (const [was, now] of moved) {
      this.taken.add(keyOf(now));
      const sourceId = this.sourceOf.get(keyOf(was));
      if (sourceId === undefined) continue;
      this.sourceOf.set(keyOf(now), sourceId);
      this.moved.add(sourceId);
      if (made.has(now)) run.remapper.add(sourceId, now, TASK);
      else {
        run.remapper.addExisting(sourceId, now, TASK);
        to.withItsEmail(sourceId);
      }
    }
    // Deleted or not, they stand for none another email may name.
    for (const id of [...deleted, ...twice.keys()]) this.taken.add(keyOf(id));
    const given = moved.size - made.size;
    const short = linkedWithoutNote(without);
    return [
      ...(given > 0
        ? [
            `${given} written by the platform in place of one it deleted, and given what that ` +
              'one held.',
          ]
        : []),
      ...(made.size > 0
        ? [
            `${made.size} made again as it was: the platform deleted it, and wrote none for its ` +
              'contact.',
          ]
        : []),
      ...(short ? [short] : []),
      ...(lost.size > 0
        ? [
            `${lost.size} deleted by the platform and not made again, in the target's recycle ` +
              `bin (${someIds(lost.keys())}): ${reasonsOf(lost)}`,
          ]
        : []),
      ...(deleted.length > 0
        ? [`${deleted.length} deleted: the run retried had written them already.`]
        : []),
      ...(twice.size > 0
        ? [
            `${twice.size} stand beside those the run retried wrote, for you to delete ` +
              `(${someIds(twice.keys())}): ${reasonsOf(twice)}`,
          ]
        : []),
      ...(unread !== undefined
        ? [`Not all looked up: some may stand beside those the run retried wrote. ${unread}`]
        : []),
    ].map(reported);
  }

  /**
   * Of rows of an object the run retried wrote, those to write again: the
   * relations of the tasks another stands for, deleted with them; and, where
   * Salesforce wrote a task that stands for none, the tasks of emails that are
   * no more in the target, which are linked to it.
   */
  async writtenAgain(
    run: Pick<TiesOfTheRun, 'remapper'>,
    objectApiName: string,
    rows: ReadonlyArray<Row>,
  ): Promise<ReadonlySet<Row>> {
    if (objectApiName === TASK && this.free.size > 0) {
      const copyOf = (row: Row): string => text(run.remapper.get(text(row['Id'])));
      const copied = rows.filter((row) => isEmailTask(row) && copyOf(row) !== '');
      const standing = await this.ties.standing(copied.map(copyOf)).catch(() => undefined);
      return new Set(standing ? copied.filter((row) => !standing.has(keyOf(copyOf(row)))) : []);
    }
    const field = ACTIVITY_OF_RELATION[objectApiName];
    if (field === undefined || this.moved.size === 0) return new Set();
    return new Set(rows.filter((row) => this.moved.has(text(row[field]))));
  }
}

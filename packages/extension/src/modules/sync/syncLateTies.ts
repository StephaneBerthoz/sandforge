/**
 * The emails a Sync ties to their contacts that an earlier run of its
 * configuration copied: the target refused their relations then, or that run
 * left every relation to the platform, as those of 1.95 did.
 *
 * The platform deletes the task such an email names, with what was typed on
 * it, and writes one a contact beside those the earlier run copied: a second
 * pass left four tasks for two, and nothing said it. What it did is put right
 * once the relations are written (`core/common/lateEmailTies.ts`), whether
 * the run writes tasks or not.
 */

import type {
  LinkedWithoutField,
  SyncObjectConfig,
  SyncObjectResult,
  SyncWriteCheck,
} from '@sandforge/shared';
import { EMAIL_RELATION, TIED_TO } from '../../core/common/emailRelations.js';
import { isTiedTo } from '../../core/common/emailTasks.js';
import {
  LateEmailTies,
  reasonsOf,
  someIds,
  type LateTieWrites,
  type TaskField,
} from '../../core/common/lateEmailTies.js';
import { EMAIL_MESSAGE, TASK, type SoqlQuery } from '../../core/common/platformRecords.js';
import type { OwnRecords } from '../../core/common/ownRecords.js';
import { to18 } from '../../core/common/salesforceId.js';
import type { DataSync, OperationOutcome } from './DataSync.js';
import { RUN_NOTES } from './runNotes.js';
import { writesEmailRelations } from './syncEmailRelations.js';
import { emailTasksCheckLines } from './syncEmailTasks.js';
import type { SyncCopyReplaced } from './SyncIdMap.js';
import { stampOf } from './syncOverwrites.js';
import type { HeldStamp } from './SyncRunCreations.js';
import type { TargetWriteFields } from './targetWriteFields.js';

type Row = Readonly<Record<string, unknown>>;

/** The rows of relations a write is about to send, as `SyncOrchestrator` prepares them. */
interface RelationsPrepared {
  readonly records: readonly Row[];
  readonly sourceIds: ReadonlyArray<string | undefined>;
}

/** What the tasks of the emails tied came to, for the run to go by and to say. */
export interface SyncLateTiesSettled {
  /** The tasks the platform wrote then that are no email's to link: those linked, deleted or named. */
  readonly taken: readonly string[];
  /** The source records of those it deleted that none stands for: the run writes them again. */
  readonly lost: readonly string[];
  /** Whether a task of an earlier run is another record now, its relations gone with it. */
  readonly moved: boolean;
  readonly without: readonly LinkedWithoutField[];
  readonly notes: readonly string[];
  /** How many are left for the user to look at, named in `notes`. */
  readonly left: number;
}

/** How a run writes the tasks, and keeps what became of them. */
export interface LateTiesOfTheRun {
  readonly dataSync: Pick<DataSync, 'write' | 'updateRecords' | 'updateOwnRecords'>;
  /** What the tasks are given their fields by, each only where nobody typed in it since. */
  readonly own?: OwnRecords;
  /** The run's tasks, or an object of its own for them, as an insert. */
  readonly tasks: SyncObjectConfig;
  /** See `SyncOrchestratorDeps.madeForTheRun`. */
  readonly madeForTheRun?: (objectApiName: string, ids: readonly string[]) => void;
  /** Told the tasks the platform deleted, which a removal of the run brings back. */
  readonly deleted: (ids: readonly string[], held: readonly HeldStamp[]) => void;
  /** Told those that stand in their place, which it deletes, by their source records. */
  readonly written: (
    outcomes: readonly OperationOutcome[],
    sourceIds: ReadonlyArray<string | undefined>,
  ) => void;
  /** Told which copy of an earlier run each stands for. */
  readonly replaced: (replaced: readonly SyncCopyReplaced[]) => void;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const keyOf = (id: string): string => id.slice(0, 15);

/** The prefix of the ids of emails. */
const EMAIL_PREFIX = '02s';

/** The emails earlier runs copied that this one may tie, at most, by what it knows of their copies. */
export function emailsOfEarlierRuns(earlier: ReadonlyMap<string, string> | undefined): number {
  let emails = 0;
  for (const source of earlier?.keys() ?? []) if (source.startsWith(EMAIL_PREFIX)) emails++;
  return emails;
}

/** Of the relations a gate counts, how many emails of earlier runs they may tie, at most. */
export function emailsTiedLateAtMost(
  emails: number,
  written: ReadonlyArray<{ objectApiName: string; operation: string; rows: number }>,
): number {
  const relations = written.find(
    ({ objectApiName, operation }) =>
      objectApiName === EMAIL_RELATION && (operation === 'insert' || operation === 'upsert'),
  );
  return Math.min(emails, relations?.rows ?? 0);
}

/** The fields the target has of a task: none where its describe did not say. */
const taskFieldsOf = ({ fields, creatable, updatable }: TargetWriteFields): TaskField[] =>
  (fields ?? []).map(({ name }) => ({
    name,
    createable: creatable.has(name),
    updateable: (updatable ?? creatable).has(name),
  }));

/** One of a run: told the emails it creates and the relations it is about to send. */
export class SyncLateTies {
  private readonly ties: LateEmailTies;
  /** The emails this run created, by the first characters of their ids: none is tied late. */
  private readonly created = new Set<string>();
  /** The source record each copy of an earlier run is of, by the first characters of its id. */
  private readonly sourceOf = new Map<string, string>();

  private constructor(
    earlier: ReadonlyMap<string, string>,
    target: SoqlQuery,
    fields: () => Promise<readonly TaskField[] | undefined>,
  ) {
    this.ties = new LateEmailTies(target, fields);
    for (const [source, copy] of earlier) this.sourceOf.set(keyOf(copy), source);
  }

  /**
   * Of a run that writes relations of emails; undefined for any other, and
   * where the run reads nothing of the target.
   *
   * @param objects - The objects the run writes, less those it leaves out.
   * @param earlier - What earlier runs of the configuration wrote, by the
   *   first fifteen characters of each source id.
   * @param describe - What the target lets a write of an object carry.
   */
  static of(
    objects: readonly SyncObjectConfig[],
    earlier: ReadonlyMap<string, string> | undefined,
    query: ((soql: string) => Promise<readonly unknown[]>) | undefined,
    describe: ((objectApiName: string) => Promise<TargetWriteFields>) | undefined,
  ): SyncLateTies | undefined {
    if (!query || !objects.some(writesEmailRelations)) return undefined;
    return new SyncLateTies(
      earlier ?? new Map(),
      async (soql) => (await query(soql)) as Array<Record<string, unknown>>,
      async () => describe && taskFieldsOf(await describe(TASK)),
    );
  }

  /** The tasks the platform wrote then that stand for none yet: see {@link LateEmailTies.free}. */
  get free(): ReadonlySet<string> {
    return this.ties.free;
  }

  /** Note the emails a write created. */
  noteEmails(
    config: Pick<SyncObjectConfig, 'objectApiName' | 'operation'>,
    outcomes: readonly OperationOutcome[],
  ): void {
    if (config.objectApiName !== EMAIL_MESSAGE) return;
    for (const { success, id, created } of outcomes) {
      if (success && id && (config.operation === 'insert' || created === true)) {
        this.created.add(keyOf(id));
      }
    }
  }

  /**
   * Note the emails the relations about to be sent tie, less those of this
   * run, with the task each names.
   *
   * @param copyOf - The copy in the target of a record of the source.
   */
  async about(
    { records, sourceIds }: RelationsPrepared,
    copyOf: (id: string) => string | undefined,
  ): Promise<void> {
    await this.ties.about(emailsTied(records, sourceIds, copyOf, this.created));
  }

  /**
   * Put right the tasks of the emails noted, once the write of their relations
   * is through, however it ended.
   */
  async settle(run: LateTiesOfTheRun): Promise<SyncLateTiesSettled> {
    const { moved, held, made, lost, without, deleted, twice, unread } = await this.ties.settle(
      (task) => this.sourceOf.has(keyOf(task)),
      writesOf(run),
    );
    const sourceOf = (task: string): string | undefined => {
      const source = this.sourceOf.get(keyOf(task));
      return source === undefined ? undefined : to18(keyOf(source));
    };
    const gone = [...moved.keys(), ...lost.keys()];
    if (gone.length > 0) {
      run.deleted(
        gone,
        [...held.values()].flatMap((task) => stampOf(task) ?? []),
      );
    }
    if (moved.size > 0) {
      run.written(
        [...moved.values()].map((id) => ({ success: true, created: true, errors: [], id })),
        [...moved.keys()].map(sourceOf),
      );
      run.replaced(
        [...moved].flatMap(([was, now]): SyncCopyReplaced[] => {
          const source = sourceOf(was);
          return source === undefined ? [] : [[source, was, now]];
        }),
      );
    }
    for (const [was, now] of moved) {
      const source = sourceOf(was);
      if (source !== undefined) this.sourceOf.set(keyOf(now), source);
    }
    const given = moved.size - made.size;
    return {
      taken: [...moved.values(), ...deleted, ...twice.keys()],
      lost: [...lost.keys()].flatMap((task) => sourceOf(task) ?? []),
      moved: moved.size > 0,
      without,
      left: lost.size + twice.size,
      notes: [
        ...(given > 0 ? [RUN_NOTES.lateTiesGiven(given)] : []),
        ...(made.size > 0 ? [RUN_NOTES.lateTiesMadeAgain(made.size)] : []),
        ...(deleted.length > 0 ? [RUN_NOTES.lateTiesDeleted(deleted.length)] : []),
        ...(lost.size > 0
          ? [RUN_NOTES.lateTiesLost(lost.size, someIds(lost.keys()), reasonsOf(lost))]
          : []),
        ...(twice.size > 0
          ? [RUN_NOTES.lateTiesTwice(twice.size, someIds(twice.keys()), reasonsOf(twice))]
          : []),
        ...(unread !== undefined ? [RUN_NOTES.lateTiesUnread(unread)] : []),
      ],
    };
  }
}

/** The writes that put the tasks right, through the run's own writer. */
function writesOf({ dataSync, own, tasks, madeForTheRun }: LateTiesOfTheRun): LateTieWrites {
  return {
    update: async (records, asLeft) => {
      madeForTheRun?.(
        TASK,
        records.map(({ Id: id }) => text(id)),
      );
      if (!own) return dataSync.updateRecords(TASK, records, tasks.batchSize);
      const said = await dataSync.updateOwnRecords(own, TASK, records, tasks.batchSize, {
        asLeft,
      });
      if (said.stopped) throw said.stopped;
      return said.answers;
    },
    insert: async (records) => (await dataSync.write(tasks, records)).outcomes,
    remove: async (ids) =>
      (
        await dataSync.write(
          { ...tasks, operation: 'delete' },
          ids.map((Id) => ({ Id })),
        )
      ).outcomes,
  };
}

/** The result of the relations that tied them, with what became of the tasks of their emails. */
export function withLateTies(
  result: SyncObjectResult,
  settled: SyncLateTiesSettled | undefined,
): SyncObjectResult {
  if (!settled || result.objectApiName !== EMAIL_RELATION) return result;
  const { without, notes, left } = settled;
  return {
    ...result,
    errors: [...result.errors, ...notes],
    ...(without.length > 0 ? { linkedWithout: [...(result.linkedWithout ?? []), ...without] } : {}),
    ...(left > 0 ? { emailTasksLeft: left } : {}),
  };
}

/** The emails, of those the target holds, that relations about to be created tie to somebody. */
function emailsTied(
  records: readonly Row[],
  sourceIds: ReadonlyArray<string | undefined>,
  copyOf: (id: string) => string | undefined,
  created: ReadonlySet<string>,
): Set<string> {
  const emails = new Set<string>();
  records.forEach((relation, at) => {
    const [email, id] = [text(relation['EmailMessageId']), sourceIds[at]];
    if (email === '' || !isTiedTo(relation[TIED_TO])) return;
    // An upsert that finds the relation ties nothing: its record is set at its creation.
    if (id !== undefined && copyOf(id) !== undefined) return;
    const copy = copyOf(email) ?? email;
    if (!created.has(keyOf(copy))) emails.add(copy);
  });
  return emails;
}

/**
 * How many emails earlier runs copied a simulated run would tie.
 *
 * @param earlierCopyOf - The copy an earlier run made of a record of the source.
 */
export function emailsTiedLate(
  { records, sourceIds }: RelationsPrepared,
  earlierCopyOf: (id: string) => string | undefined,
): number {
  const tied = emailsTied(records, sourceIds, earlierCopyOf, new Set());
  const copied = new Set(
    records.flatMap((relation) => earlierCopyOf(text(relation['EmailMessageId'])) ?? []),
  );
  return [...tied].filter((email) => copied.has(email)).length;
}

/** What a simulation says of the emails {@link emailsTiedLate} counts. */
export function emailsTiedLateNote(emails: number): string {
  return (
    `${emails} email(s) an earlier run copied would be tied to their contacts: as it ties one, ` +
    'the platform deletes the task it names and writes one a contact. The run would give that ' +
    'one what the task deleted held, and delete the one of a contact who has theirs already.'
  );
}

/**
 * The lines the command prints of the emails, under what a run's gate counted:
 * the tasks of those it creates, then those of earlier runs it ties.
 */
export function emailsCheckLines(
  check: Pick<SyncWriteCheck, 'tasksByThePlatform' | 'tasksLinked' | 'emailsTiedLate'>,
): string[] {
  const { emailsTiedLate: emails = 0 } = check;
  const lines = emailTasksCheckLines(check);
  if (emails === 0) return lines;
  return [
    ...lines,
    `  beside them, up to ${emails} email(s) an earlier run copied are tied to their contacts: the ` +
      `platform deletes the ${TASK} each names and writes one a contact, which the run gives what ` +
      'the one deleted held, or deletes where the contact has theirs already',
  ];
}

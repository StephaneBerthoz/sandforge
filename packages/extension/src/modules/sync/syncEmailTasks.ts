/**
 * The tasks of the emails a Sync creates, linked to those the platform writes
 * itself (`core/common/emailTaskLinks.ts`).
 *
 * Tying an email to its contacts makes the platform write its tasks again:
 * seen between two real orgs, a sync left each email its tasks twice, the
 * second pass wrote again those the platform had deleted, and taking the
 * first pass back ended partial. So the emails go first (`syncWriteOrder`),
 * one a relation is to tie without the task it names, then the relations, and
 * the tasks are linked to those the platform made, each given by an update
 * what the source's holds. An email on a case that nobody is tied to still
 * names its task: that one is written just before it.
 */

import type {
  LinkedWithoutField,
  SyncLookupsLeftOut,
  SyncObjectConfig,
  SyncObjectResult,
  SyncWriteCheck,
  SyncWriteOrderMove,
} from '@sandforge/shared';
import { EMAIL_RELATION } from '../../core/common/emailRelations.js';
import {
  EMAIL_TASK_FIELD,
  TASKS_PER_UPDATE,
  emailTaskUpdates,
  emailsNaming,
  isEmailTask,
  isTiedTo,
} from '../../core/common/emailTasks.js';
import { EmailTaskLinks, tasksOfTheTied } from '../../core/common/emailTaskLinks.js';
import type { AsLeft } from '../../core/common/fillWhereLeft.js';
import {
  EMAIL_MESSAGE,
  TASK,
  emailOnACase,
  type SoqlQuery,
} from '../../core/common/platformRecords.js';
import { RECORDS_PER_CALL, idLists } from '../dataops/RecordRemoval.js';
import { emailTaskRequestsOfThePlan } from '../forge/emailTasksAtTheGate.js';
import { isCrossReferenceFailure, type OperationOutcome } from './DataSync.js';
import { withoutTaken } from './directRelations.js';
import { RUN_NOTES } from './runNotes.js';
import type { SyncRunLinks } from './syncRowPreparation.js';
import type { TargetWriteFields } from './targetWriteFields.js';

type Row = Record<string, unknown>;

/** The rows a turn is handed, as `SyncOrchestrator` prepares them. */
interface PreparedRows {
  records: Row[];
  sourceIds: Array<string | undefined>;
  sources: Row[];
  unsettled: Row[];
}

/** A task as the write would send it, and its place among the rows prepared. */
export interface TaskPayload {
  readonly at: number;
  readonly payload: Row;
  /** The lookups the run settled, at records it wrote: the others are as the source holds them. */
  readonly settled: ReadonlySet<string>;
}

/** What reads and writes the target, and tells the run, as the tasks are linked. */
export interface TaskLinking {
  readonly rows: readonly TaskPayload[];
  readonly target: Pick<TargetWriteFields, 'fields' | 'updatable'> | null;
  readonly query?: SoqlQuery;
  /** The same over the source: what tells the emails of an earlier run. */
  readonly source?: SoqlQuery;
  /** The copy in the target of a record of the source. */
  readonly copyOf: (sourceId: string) => string | undefined;
  /** The tasks known to be the platform's, of emails an earlier run copied (`SyncLateTies.free`). */
  readonly known?: ReadonlySet<string>;
  /** Makes the payloads of the tasks linked what the target is sent. */
  readonly ready: (payloads: Row[]) => void;
  /** Told the tasks linked, each by its source id, before an update writes one. */
  readonly linked: (pairs: ReadonlyArray<readonly [string, string]>) => void;
  readonly gave: (payload: Row, sent: Readonly<Row>) => void;
  readonly update: (records: Row[], asLeft: AsLeft) => Promise<OperationOutcome[]>;
  readonly stopped: () => boolean;
}

/** What linking the tasks came to. */
interface TasksLinked {
  records: number;
  given: number;
  without: LinkedWithoutField[];
  lookupsLeftOut: SyncLookupsLeftOut[];
  notes: string[];
}

/** The tasks written before the emails that name them. */
interface WrittenFirst {
  ids: ReadonlySet<string>;
  result: SyncObjectResult;
}

/** An object of a run, and how many records of it the gate counts to write. */
type CountedObject = Pick<SyncObjectConfig, 'objectApiName' | 'operation'> & {
  rows: number;
  batchSize?: number;
};

const keyOf = (id: string): string => id.slice(0, 15);
const idOf = (row: Readonly<Row>): string => (typeof row['Id'] === 'string' ? row['Id'] : '');
const isOf = (object: string, config: Pick<SyncObjectConfig, 'objectApiName'>): boolean =>
  config.objectApiName.toLowerCase() === object.toLowerCase();
const creates = ({ operation }: Pick<SyncObjectConfig, 'operation'>): boolean =>
  operation === 'insert' || operation === 'upsert';

/** What a run knows of its emails and of their tasks, from one object's turn to the next. */
export class SyncEmailTasks {
  private readonly links = new EmailTaskLinks();
  /** What the configuration's earlier runs wrote in the target, by the first characters of its ids. */
  private readonly before = new Set<string>();
  private readonly emails: Row[] = [];
  private relationsTied: readonly Row[] = [];
  private first?: WrittenFirst;
  private said?: TasksLinked;

  private constructor(
    /** The object of the run its tasks are written as. */
    readonly tasks: SyncObjectConfig,
    private readonly relations: SyncObjectConfig | undefined,
    private readonly earlier: ReadonlyMap<string, string>,
  ) {
    this.links.take(earlier.values());
    for (const id of earlier.values()) this.before.add(keyOf(id));
  }

  /**
   * Of a run that creates both emails and tasks; undefined for any other.
   *
   * @param objects - The objects the run writes, less those it leaves out.
   * @param earlier - What earlier runs of the configuration wrote, by the
   *   first fifteen characters of each source id.
   */
  static of(
    objects: readonly SyncObjectConfig[],
    earlier: ReadonlyMap<string, string> = new Map(),
  ): SyncEmailTasks | undefined {
    const created = (object: string): SyncObjectConfig | undefined =>
      objects.find((config) => isOf(object, config) && creates(config));
    const tasks = created(TASK);
    if (!tasks || !created(EMAIL_MESSAGE)) return undefined;
    return new SyncEmailTasks(tasks, created(EMAIL_RELATION), earlier);
  }

  /** Note tasks of the target that are another's: none is linked to one. */
  take(ids: Iterable<string>): void {
    this.links.take(ids);
  }

  /** Whether an object is the run's emails, or its tasks. */
  isEmails(config: SyncObjectConfig): boolean {
    return isOf(EMAIL_MESSAGE, config);
  }

  isTasks(config: Pick<SyncObjectConfig, 'objectApiName'>): boolean {
    return isOf(TASK, config);
  }

  /**
   * The emails about to be written: those a relation is to tie go without the
   * task they name, and the others on a case wait for the ones in `first`,
   * which have no copy yet.
   *
   * @param reads.relations - The relations the source holds of emails, under a filter.
   * @param reads.notWritten - Whether the run holds back what names a record of
   *   the source, which it could not write.
   */
  async emailsRead<P extends PreparedRows>(
    prepared: P,
    reads: {
      copyOf: (id: string) => string | undefined;
      relations: (emails: string[], where?: string) => Promise<Row[]>;
      notWritten?: (id: string) => boolean;
      target?: SoqlQuery;
    },
  ): Promise<{ prepared: P; first: string[] }> {
    const { sources } = prepared;
    this.links.read(sources);
    this.emails.push(...sources);
    const { relations } = this;
    const tied = relations
      ? await this.links.tiedAmong(
          // By the addresses they go in with: a list the run leaves out ties nobody.
          sources.map((source, at) => ({ ...prepared.records[at], Id: idOf(source) })),
          (emails) => reads.relations(emails, relations.where),
          reads.copyOf,
          reads.target,
          (id) => isTiedTo(id) && reads.notWritten?.(id) !== true,
        )
      : new Set<string>();
    const first = new Set<string>();
    const records = prepared.records.map((record, at) => {
      const task = record[EMAIL_TASK_FIELD];
      if (typeof task !== 'string' || task === '') return record;
      if (!tied.has(idOf(sources[at]))) {
        if (reads.copyOf(task) === undefined) first.add(task);
        return record;
      }
      const without = { ...record };
      delete without[EMAIL_TASK_FIELD];
      return without;
    });
    return { prepared: { ...prepared, records }, first: [...first] };
  }

  /** Note the emails a write created: the platform writes tasks for no other. */
  noteEmails(
    config: Pick<SyncObjectConfig, 'operation'>,
    outcomes: readonly OperationOutcome[],
    sourceIds: ReadonlyArray<string | undefined>,
  ): void {
    outcomes.forEach(({ success, id, created }, at) => {
      const source = sourceIds[at];
      if (!success || !id || source === undefined) return;
      if (config.operation !== 'insert' && created !== true) return;
      this.links.wrote(source, id);
    });
  }

  /** Note the relations a simulation found the run would tie. */
  noteTied(relations: readonly Row[]): void {
    this.relationsTied = relations;
  }

  /** Note the tasks written before the emails that name them, and what their write came to. */
  noteFirst(ids: Iterable<string>, result: SyncObjectResult): void {
    this.first = { ids: new Set([...ids].map(keyOf)), result };
  }

  /** The tasks written before their emails, by the first characters of their ids. */
  get writtenFirst(): ReadonlySet<string> {
    return this.first?.ids ?? new Set();
  }

  /**
   * Of the tasks about to be written that no email of this run names, those
   * an email an earlier run wrote does: that run ended before it linked them.
   *
   * @returns When the first of those emails went in.
   */
  private async emailsOfEarlierRuns(
    tasks: readonly Readonly<Row>[],
    { source, query, copyOf }: Pick<TaskLinking, 'source' | 'query' | 'copyOf'>,
  ): Promise<Date | undefined> {
    if (!source || !query || this.earlier.size === 0) return undefined;
    const named = new Set(this.emails.map((email) => email[EMAIL_TASK_FIELD]));
    const asked = tasks.filter((task) => isEmailTask(task) && !named.has(task['Id'])).map(idOf);
    if (asked.length === 0) return undefined;
    const copies: string[] = [];
    for (const [task, email] of await emailsNaming(source, asked, () => false)) {
      const copy = copyOf(idOf(email));
      if (copy === undefined) continue;
      copies.push(copy);
      this.links.wrote(idOf(email), copy);
      this.links.read([{ Id: idOf(email), [EMAIL_TASK_FIELD]: task }]);
    }
    let since: number | undefined;
    for (const list of idLists([...new Set(copies)])) {
      const soql = `SELECT Id, CreatedDate FROM ${EMAIL_MESSAGE} WHERE Id IN (${list})`;
      for (const { CreatedDate: at } of await query(soql)) {
        const made = typeof at === 'string' ? Date.parse(at) : Number.NaN;
        if (!Number.isNaN(made)) since = Math.min(since ?? made, made);
      }
    }
    return since === undefined ? undefined : new Date(since);
  }

  /**
   * The tasks to send of `prepared`, once those the platform wrote for the
   * run's emails are linked to its own and given the source's fields; what
   * that came to is said on the object's result ({@link joined}).
   *
   * Where the target cannot be read, the tasks go as read, and that is said.
   */
  async link<P extends PreparedRows>(prepared: P, linking: TaskLinking): Promise<P> {
    const { rows, target, copyOf } = linking;
    const said: TasksLinked = { records: 0, given: 0, without: [], lookupsLeftOut: [], notes: [] };
    this.said = said;
    const own = rows.flatMap(({ at, payload, settled }) => {
      const id = prepared.sourceIds[at];
      // An upsert finds the copy an earlier run made of a task by itself.
      const held = this.tasks.operation === 'upsert' && id !== undefined && copyOf(id);
      return id === undefined || held ? [] : [{ at, id, settled, payload: { ...payload } }];
    });
    if (own.length === 0 || (!this.links.wroteEmails && this.earlier.size === 0)) return prepared;
    const { query } = linking;
    if (!query) {
      said.notes.push(RUN_NOTES.emailTasksNotLookedUp('the run reads nothing of the target'));
      return prepared;
    }
    let since: Date | undefined;
    try {
      since = await this.emailsOfEarlierRuns(
        own.map(({ at }) => prepared.sources[at]),
        linking,
      );
    } catch (err: unknown) {
      said.notes.push(
        RUN_NOTES.emailTasksNotLookedUp(err instanceof Error ? err.message : String(err)),
      );
      return prepared;
    }
    // No email the platform would have written a task for.
    if (!this.links.wroteEmails) return prepared;
    const names = target?.fields && new Set(target.fields.map(({ name }) => name));
    const lookups = new LookupsNotTaken();
    const given = new Set<number>();
    const answer = await this.links.link(
      own.map(({ at, id, payload }) => ({ id, source: prepared.sources[at], payload })),
      {
        ties: this.relations !== undefined,
        query,
        ...(names ? { readable: (field: string) => names.has(field) } : {}),
        updatable: (field) => target?.updatable?.has(field) ?? true,
        ours: (id) => this.before.has(keyOf(id)),
        ...(since ? { since } : {}),
        ...(linking.known ? { known: linking.known } : {}),
        makeReady: (places, ids) => {
          linking.ready(places.map((place) => own[place].payload));
          linking.linked(places.map((place, i) => [own[place].id, ids[i]] as const));
          places.forEach((place, i) => lookups.watch(ids[i], own[place].settled));
        },
        update: (records, asLeft) =>
          lookups.sentAgainWithout(
            records,
            (some) => linking.update(some, asLeft),
            (field) => isLookup(target, field),
          ),
        gave: (place, sent) => {
          given.add(place);
          linking.gave(own[place].payload, sent);
        },
        stopped: linking.stopped,
      },
    );
    if (answer.unread !== undefined) {
      said.notes.push(RUN_NOTES.emailTasksNotLookedUp(answer.unread));
    }
    if (answer.withoutTheirs.size > 0) {
      said.notes.push(RUN_NOTES.emailsWithoutTheirTask(answer.withoutTheirs.size));
    }
    said.records = answer.linked.size;
    said.given = given.size;
    said.without = answer.without;
    said.lookupsLeftOut = lookups.said();
    const taken = new Set(own.flatMap(({ at, id }) => (answer.linked.has(id) ? [at] : [])));
    return withoutTaken(prepared, taken);
  }

  /**
   * The tasks a simulated run would send, less those it would link to the
   * ones the platform writes for its emails: how many, noted for the objects after.
   */
  simulated<P extends PreparedRows>(
    prepared: P,
    links: Pick<SyncRunLinks, 'targetOf' | 'noteWritten'>,
  ): { prepared: P; linked: number } {
    const record = (row: Row) => ({ referenceId: idOf(row), fields: row });
    const emails = this.emails.filter((email) => links.targetOf(idOf(email)) !== undefined);
    const theirs = new Set(
      tasksOfTheTied(
        prepared.sources.map(record),
        emails.map(record),
        this.relationsTied.map(record),
        { has: isTiedTo },
      ).keys(),
    );
    for (const email of emails) {
      const [task, on] = [email[EMAIL_TASK_FIELD], email['RelatedToId']];
      if (typeof task === 'string' && on && !emailOnACase(email)) theirs.add(task);
    }
    const taken = new Set<number>();
    prepared.sourceIds.forEach((id, at) => {
      if (id === undefined || !theirs.has(id)) return;
      taken.add(at);
      links.noteWritten(id, id);
    });
    return { prepared: withoutTaken(prepared, taken), linked: taken.size };
  }

  /** Whether the run did something of its tasks that no result says yet. */
  get unsaid(): boolean {
    return this.first !== undefined || (this.said?.records ?? 0) > 0;
  }

  /**
   * The result of the run's tasks, with those written before their emails and
   * those linked to the platform's: once, whatever result comes first. That of
   * another object is left as it is.
   */
  joined(result: SyncObjectResult): SyncObjectResult {
    if (!this.isTasks(result)) return result;
    const { first, said } = this;
    this.first = this.said = undefined;
    const all = first ? sumOfTurns(first.result, result) : result;
    if (!said) return all;
    const { records, given, without, lookupsLeftOut, notes } = said;
    return {
      ...all,
      skipped: all.skipped + records,
      errors: [...all.errors, ...notes],
      ...(records > 0 ? { writtenByThePlatform: { records, given } } : {}),
      ...(without.length > 0 ? { linkedWithout: without } : {}),
      ...(lookupsLeftOut.length > 0
        ? { lookupsLeftOut: [...(all.lookupsLeftOut ?? []), ...lookupsLeftOut] }
        : {}),
    };
  }
}

const isLookup = (target: Pick<TargetWriteFields, 'fields'> | null, field: string): boolean =>
  (target?.fields?.find(({ name }) => name === field)?.referenceTo?.length ?? 0) > 0;

/**
 * The lookups the linked tasks went without: at a record the target does not
 * hold, as the source reads it. It refuses the row for one without always
 * naming it: sent again without them, as a row written is
 * (`DataSync.retryRefused`), the task takes the rest.
 */
class LookupsNotTaken {
  private readonly settledOf = new Map<string, ReadonlySet<string>>();
  private readonly without = new Map<string, readonly string[]>();
  private refusal?: string;

  watch(id: string, settled: ReadonlySet<string>): void {
    this.settledOf.set(id, settled);
  }

  async sentAgainWithout(
    records: Row[],
    send: (records: Row[]) => Promise<OperationOutcome[]>,
    isLookup: (field: string) => boolean,
  ): Promise<OperationOutcome[]> {
    const answers = [...(await send(records))];
    const again: Array<{ at: number; record: Row; left: string[] }> = [];
    records.forEach((record, at) => {
      const refusal = answers[at]?.success === false ? answers[at].errors[0] : undefined;
      if (refusal === undefined || !isCrossReferenceFailure(refusal)) return;
      const settled = this.settledOf.get(idOf(record));
      const left = Object.keys(record).filter((field) => isLookup(field) && !settled?.has(field));
      if (left.length === 0) return;
      this.refusal ??= refusal;
      const kept = Object.fromEntries(Object.entries(record).filter(([f]) => !left.includes(f)));
      again.push({ at, record: kept, left });
    });
    // Nothing but those lookups: the task holds the rest already.
    const toSend = again.filter(({ record }) => Object.keys(record).length > 1);
    const second = toSend.length > 0 ? await send(toSend.map(({ record }) => record)) : [];
    const answerOf = new Map(toSend.map(({ at }, i) => [at, second[i]]));
    for (const { at, record, left } of again) {
      const nothingElse = Object.keys(record).length <= 1;
      if (nothingElse) answers[at] = { success: true, errors: [], id: idOf(record) };
      else if (answerOf.get(at)) answers[at] = answerOf.get(at) as OperationOutcome;
      if (answers[at].success) this.without.set(idOf(record), left);
    }
    return answers;
  }

  said(): SyncLookupsLeftOut[] {
    if (this.without.size === 0) return [];
    const fields = [...new Set([...this.without.values()].flat())].sort();
    return [
      {
        records: this.without.size,
        fields,
        reason: 'notInTarget',
        ...(this.refusal !== undefined ? { refusal: this.refusal } : {}),
      },
    ];
  }
}

/** One result of an object written in two turns. */
function sumOfTurns(first: SyncObjectResult, then: SyncObjectResult): SyncObjectResult {
  const joined = <T>(a: readonly T[] | undefined, b: readonly T[] | undefined): T[] => [
    ...(a ?? []),
    ...(b ?? []),
  ];
  const sum = (a = 0, b = 0): number => a + b;
  const lookups = joined(first.lookupsLeftOut, then.lookupsLeftOut);
  const currencies = joined(first.currenciesReplaced, then.currenciesReplaced);
  const dropped = sum(first.refusalsDropped, then.refusalsDropped);
  const [a, b] = [first.writtenWithoutFields, then.writtenWithoutFields];
  const [locked, lockedThen] = [first.sentAgainForALock, then.sentAgainForALock];
  const [split, splitThen] = [first.upsertSplit, then.upsertSplit];
  const [stopped, stoppedThen] = [first.notSentAgain, then.notSentAgain];
  return {
    ...first,
    ...then,
    processed: first.processed + then.processed,
    success: first.success + then.success,
    failed: first.failed + then.failed,
    skipped: first.skipped + then.skipped,
    conflictCount: first.conflictCount + then.conflictCount,
    errors: joined(first.errors, then.errors),
    ...(dropped > 0 ? { refusalsDropped: dropped } : {}),
    ...(stopped && stoppedThen
      ? { notSentAgain: { ...stopped, records: stopped.records + stoppedThen.records } }
      : {}),
    ...(lookups.length > 0 ? { lookupsLeftOut: lookups } : {}),
    ...(currencies.length > 0 ? { currenciesReplaced: currencies } : {}),
    ...(a && b
      ? { writtenWithoutFields: { rows: a.rows + b.rows, fields: joined(a.fields, b.fields) } }
      : {}),
    ...(locked && lockedThen
      ? {
          sentAgainForALock: {
            rows: locked.rows + lockedThen.rows,
            written: locked.written + lockedThen.written,
            stillLocked: locked.stillLocked + lockedThen.stillLocked,
          },
        }
      : {}),
    ...(split && splitThen
      ? {
          upsertSplit: {
            created: split.created + splitThen.created,
            updated: split.updated + splitThen.updated,
          },
        }
      : {}),
  };
}

/**
 * Of the tasks a run's gate counts, those the platform may write itself for
 * the emails the run creates, at most: one an email, and one a relation.
 */
export function tasksThePlatformMayWrite(
  written: ReadonlyArray<{ objectApiName: string; operation: string; rows: number }>,
): number {
  const created = (object: string): number =>
    written.find(
      ({ objectApiName, operation }) =>
        objectApiName.toLowerCase() === object.toLowerCase() &&
        (operation === 'insert' || operation === 'upsert'),
    )?.rows ?? 0;
  const emails = created(EMAIL_MESSAGE);
  if (emails === 0) return 0;
  return Math.min(created(TASK), emails + created(EMAIL_RELATION));
}

/** Of the tasks a run writes, how many it may link to the platform's, and of what emails. */
function emailTasksCounted(
  written: ReadonlyArray<CountedObject>,
  copied: number,
): { tasks: CountedObject; emails: number; relations: number; ofEarlier: number } | undefined {
  const created = written.filter(creates);
  const tasks = created.find((object) => isOf(TASK, object));
  const emails = created.find((object) => isOf(EMAIL_MESSAGE, object))?.rows ?? 0;
  if (!tasks || tasks.rows === 0 || emails + copied === 0) return undefined;
  const relations = created.find((object) => isOf(EMAIL_RELATION, object))?.rows ?? 0;
  return { tasks, emails, relations, ofEarlier: Math.min(tasks.rows, copied) };
}

/** The updates that give the tasks a run links the source's fields, a call each, at most. */
export function emailTaskCallsOf(written: ReadonlyArray<CountedObject>, copied = 0): number[] {
  const counted = emailTasksCounted(written, copied);
  if (!counted) return [];
  const { tasks, emails, relations, ofEarlier } = counted;
  const linked = Math.min(tasks.rows, emails + relations + ofEarlier);
  const size = Math.min(TASKS_PER_UPDATE, Math.max(1, tasks.batchSize ?? TASKS_PER_UPDATE));
  return Array.from({ length: Math.ceil(linked / size) }, (_, at) =>
    Math.min(size, linked - at * size),
  );
}

/**
 * What finding the tasks the platform wrote for the run's emails asks the
 * target, at most, and the call that writes first those an email tied to
 * nobody names: the updates that give them their fields are apart
 * ({@link emailTaskCallsOf}).
 *
 * @param copied - The emails an earlier run copied: a run that ended before
 *   it wrote their tasks leaves them to this one, which asks when those emails
 *   went in, and which email names each task it finds.
 */
export function emailTaskRequestsOf(written: ReadonlyArray<CountedObject>, copied = 0): number {
  const counted = emailTasksCounted(written, copied);
  if (!counted) return 0;
  const { tasks, emails, relations, ofEarlier } = counted;
  const [read, tied] = [emails + ofEarlier, Math.max(relations, ofEarlier)];
  return (
    // Those an email tied to nobody names go in calls of their own, before it.
    (emails > 0 ? 1 : 0) +
    emailTaskRequestsOfThePlan([
      { objectApiName: EMAIL_MESSAGE, rows: read },
      { objectApiName: EMAIL_RELATION, rows: tied },
      { objectApiName: TASK, rows: tasks.rows },
    ]) -
    emailTaskUpdates(Math.min(tasks.rows, read + tied)) +
    (ofEarlier > 0 ? 2 * Math.ceil(ofEarlier / RECORDS_PER_CALL) : 0)
  );
}

/** What a simulation says of the tasks it found a run would link. */
export function tasksLinkedNote(linked: number): string {
  return `${linked} record(s) would be linked to the task the platform writes for their email, not written.`;
}

/** The lines the command prints of them under what a run's gate counted. */
export function emailTasksCheckLines(
  check: Pick<SyncWriteCheck, 'tasksByThePlatform' | 'tasksLinked'>,
): string[] {
  const { tasksByThePlatform = 0, tasksLinked = 0 } = check;
  const then = "links each, gives it the source's fields and does not send it";
  return [
    ...(tasksLinked > 0
      ? [
          `  not counted: ${tasksLinked} ${TASK} record(s) the platform writes itself for the ` +
            `emails the run creates: the run ${then}`,
        ]
      : []),
    ...(tasksByThePlatform > 0
      ? [
          `  of them, up to ${tasksByThePlatform} ${TASK} record(s) the platform writes itself ` +
            `for the emails the run creates: the run ${then}`,
        ]
      : []),
  ];
}

/** Why a run writes an object after another, as the command says it. */
export function movedWhy({ field, why }: Pick<SyncWriteOrderMove, 'field' | 'why'>): string {
  if (why === 'emailTasks') {
    return 'the platform writes the tasks of an email itself, and the run links to them';
  }
  if (why === 'feedPosts') {
    return 'the platform posts each to the feed itself, and the run links to those posts';
  }
  return `its ${field} names one`;
}

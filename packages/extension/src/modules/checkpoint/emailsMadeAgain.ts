/**
 * The emails a rewind makes again, their relations and their tasks, in the
 * order Salesforce takes them.
 *
 * With an email it writes a relation to each of its addresses, and refuses a
 * second one by address alone. With one on no case it writes a task, and
 * refuses the task the copy names. As a relation ties an email to a contact it
 * deletes the task the email names and writes one a contact
 * (`emailTasks.ts`). Made before their email, as parents go, the tasks of the
 * checkpoint went to the recycle bin or stood beside those until the next
 * pass, and the relations by address alone were refused.
 *
 * So such an email goes in without the task it names, its relations next, the
 * tasks last. What Salesforce wrote is taken for the checkpoint's, as any
 * record made again is, and gets the values the checkpoint holds. An email on
 * a case that is tied to nobody still names its task, which goes in before it.
 *
 * Such an email whose task is gone from the org, and that the pass does not
 * make again — the checkpoint holds no tasks — goes in without it: Salesforce
 * takes the id of a task it does not hold, and nobody can then delete the
 * email, nor its case. Its other lookups go by the same rule
 * (`lookupsTaken.ts`).
 */

import type { LinkedWithoutField } from '@sandforge/shared';
import { EMAIL_RELATION, TIED_TO } from '../../core/common/emailRelations.js';
import {
  EMAIL_TASK_SLACK_MS,
  findEmailTasks,
  giveEmailTasks,
} from '../../core/common/emailTaskLinks.js';
import type { FirstTasks, TaskToWrite } from '../../core/common/emailTaskLinks.js';
import { EMAIL_TASK_FIELD, emailsToTie, isTiedTo } from '../../core/common/emailTasks.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { keyPrefixesOnce, objectOfId, standardObjectOfId } from '../../core/common/keyPrefixes.js';
import { EMAIL_LOOKUPS_HELD_ONLY } from '../../core/common/lookupsTaken.js';
import type { OrgClock } from '../../core/common/orgClock.js';
import {
  EMAIL_MESSAGE,
  TASK,
  emailOnACase,
  lookupsThePlatformFills,
} from '../../core/common/platformRecords.js';
import { askedWithArchived } from '../dataops/archivedActivities.js';
import type { OrgRow } from './compositeQueries.js';
import type { CheckpointFolder } from './OrgCheckpointStore.js';
import {
  PlatformRecords,
  allRowsOf,
  byIds,
  writtenBefore,
  type EmailsHeld,
  type PlatformRecordsOrg,
} from './rewindPlatformRecords.js';
import { giveTasksAsTheyStand, type RemadeValuesOrg } from './remadeValues.js';
import { SNAPSHOT_CHUNK_IDS, SnapshotIndex, type Recreated } from './snapshotIndex.js';
import type { IdSpool, RecordKeySet } from './spooledRunRecords.js';

/** Records of one object a pass makes again in one go. */
export interface RecreateTurn {
  readonly objectApiName: string;
  readonly count: number;
  /** Their ids, `size` at a time: the same pages each time they are asked. */
  pages(size?: number): AsyncIterable<string[]>;
}

/** The objects a record of which hangs from a task: they wait for the tasks. */
const HANG_FROM_A_TASK: ReadonlySet<string> = new Set([
  'TaskRelation',
  'Attachment',
  'TopicAssignment',
]);

/** Records of the checkpoint read at a time. */
const ROWS_PER_READ = 200;

/** What the platform's own words of an unread target begin with, as `platformRecordsOf` says them. */
const unreadWords = (err: unknown): string =>
  `What the platform wrote itself could not be read (${extractErrorMessage(err)}): ` +
  'made as the checkpoint holds it.';

/** The key the org knows a record by, whichever length its Id is written in. */
const keyOf = (id: unknown): string => (typeof id === 'string' ? id.slice(0, 15) : '');

/** What the emails are read from, and what the pass makes. */
export interface EmailsMadeAgainInput {
  org: PlatformRecordsOrg & {
    query(soql: string, options?: { scanAll?: boolean }): ReturnType<PlatformRecordsOrg['query']>;
    describeGlobal(): Promise<unknown>;
  };
  folder: CheckpointFolder;
  /** The checkpoint's snapshot, and the objects it holds. */
  checkpoint: { snapshotId: string };
  /** What the pass makes again, parents first. */
  spool: Pick<IdSpool, 'objects' | 'pages'>;
  /** The keys of every record of it. */
  planned: RecordKeySet;
  /** The records made again before this pass. */
  made: Recreated;
  /** When the rewind began, on the org's clock, epoch milliseconds. */
  begun: number;
}

/** A batch of records a pass is about to make again. */
export interface BatchToMake {
  /** The Id the checkpoint holds each by. */
  from: readonly string[];
  /** Each as the checkpoint holds it, its lookups at the records' Ids now. */
  rows: readonly OrgRow[];
  /** Each as the insert would send it. */
  records: ReadonlyArray<Record<string, unknown>>;
}

/** See the head of the file. */
export class EmailsMadeAgain implements EmailsHeld {
  /** By the key of a task, the email of the checkpoint that names it. */
  private readonly naming = new Map<string, { email: string; onACase: boolean }>();
  /** The emails, by key, that go in without the task they name. */
  private readonly untasked = new Set<string>();
  /** The emails, by key, that wait for the task they name. */
  private readonly waiting = new Set<string>();
  /** By the key of a relation of an email that waits, nothing more: it waits with it. */
  private readonly waitingRelations = new Set<string>();
  /** The emails, by key, that name no task once made again, and named one. */
  private readonly withoutTheirTask = new Set<string>();
  /** Per email, by key, the lookups it goes in without: the org does not say it holds what they name. */
  private readonly namingNothing = new Map<string, Set<string>>();
  private readonly firsts: FirstTasks = new Map();
  /** When the first of the emails made again went in, and the first of this pass, on the org's clock. */
  private dated: Promise<{ first: number; now: number } | undefined> | undefined;

  private constructor(private readonly input: EmailsMadeAgainInput) {}

  /** What the emails of a pass name, and whom they are to be tied to: nothing is read for a pass of none. */
  static async read(input: EmailsMadeAgainInput): Promise<EmailsMadeAgain> {
    const emails = new EmailsMadeAgain(input);
    const makes = (name: string): boolean =>
      input.spool.objects.some(({ objectApiName }) => objectApiName === name);
    if (makes(EMAIL_MESSAGE)) await emails.readPlanned(makes(EMAIL_RELATION));
    if (makes(TASK)) await emails.readMadeBefore();
    return emails;
  }

  /** The emails the pass makes: the task each names, and which of them wait for it. */
  private async readPlanned(tied: boolean): Promise<void> {
    const { org, spool, planned } = this.input;
    const relations: Array<{ key: string; EmailMessageId: string; [TIED_TO]: unknown }> = [];
    if (tied) {
      for await (const { key, row } of this.held(EMAIL_RELATION, spool.pages(EMAIL_RELATION))) {
        const email = this.heldKeyOf(row['EmailMessageId']);
        relations.push({ key, EmailMessageId: email, [TIED_TO]: row[TIED_TO] });
      }
    }
    const naming = relations.filter((relation) => isTiedTo(relation[TIED_TO]));
    let toTie: ReadonlySet<string>;
    try {
      toTie = await emailsToTie(naming, (id) => (planned.has(id) ? id : undefined), allRowsOf(org));
    } catch {
      // Whom they name could not be asked: a task written before its email is tied would be lost.
      toTie = new Set(naming.map(({ EmailMessageId }) => EmailMessageId));
    }
    /** By the object it is of, the ids the emails name that the pass does not make again. */
    const named = new Map<string, Map<string, Array<{ key: string; field: string }>>>();
    const keyPrefixes = keyPrefixesOnce(() => org.describeGlobal());
    for await (const { key, row } of this.held(EMAIL_MESSAGE, spool.pages(EMAIL_MESSAGE))) {
      if (lookupsThePlatformFills(EMAIL_MESSAGE, row, toTie.has(key)).length > 0) {
        this.untasked.add(key);
      }
      for (const field of EMAIL_LOOKUPS_HELD_ONLY) {
        const id = row[field];
        if (typeof id !== 'string' || id === '' || planned.has(this.heldKeyOf(id))) continue;
        if (field === EMAIL_TASK_FIELD && this.untasked.has(key)) continue;
        const object =
          field === EMAIL_TASK_FIELD
            ? TASK
            : (standardObjectOfId(id) ?? objectOfId(id, await keyPrefixes()));
        if (object === undefined) {
          // Of none the org has, or would list: not said to be there.
          this.goesWithout(key, field);
          continue;
        }
        const ids = named.get(object) ?? new Map<string, Array<{ key: string; field: string }>>();
        named.set(object, ids.set(id, [...(ids.get(id) ?? []), { key, field }]));
      }
      const task = this.heldKeyOf(row[EMAIL_TASK_FIELD]);
      if (task === '') continue;
      this.naming.set(task, { email: key, onACase: emailOnACase(row) });
      if (this.untasked.has(key)) {
        if (!planned.has(task)) this.withoutTheirTask.add(key);
      } else if (planned.has(task)) this.waiting.add(key);
    }
    for (const { key, EmailMessageId } of relations) {
      if (this.waiting.has(EmailMessageId)) this.waitingRelations.add(key);
    }
    for (const [object, ids] of named) {
      const there = await this.heldInTheOrg(object, ids.keys());
      for (const [id, emails] of ids) {
        if (there.has(keyOf(id))) continue;
        for (const { key, field } of emails) this.goesWithout(key, field);
      }
    }
  }

  /** Note a lookup an email goes in without. */
  private goesWithout(key: string, field: string): void {
    this.namingNothing.set(key, (this.namingNothing.get(key) ?? new Set()).add(field));
  }

  /** The keys of the records of `ids` the org says it holds, an archived task among them. */
  private async heldInTheOrg(
    objectApiName: string,
    ids: Iterable<string>,
  ): Promise<ReadonlySet<string>> {
    const { org } = this.input;
    const live = askedWithArchived((soql, options) =>
      allRowsOf({
        query: (statement) => org.query(statement, options),
        queryMore: (next) => org.queryMore(next),
      })(soql),
    );
    try {
      const rows = await byIds(
        live,
        ids,
        (list) => `SELECT Id FROM ${objectApiName} WHERE Id IN (${list})`,
      );
      return new Set(rows.map(({ Id: id }) => keyOf(id)));
    } catch {
      // Not said to be there: none of them is taken for held.
      return new Set();
    }
  }

  /** The tasks named by the emails a pass before this one made, stopped before their tasks. */
  private async readMadeBefore(): Promise<void> {
    const { folder, checkpoint, made, planned } = this.input;
    if (made.empty) return;
    let index: SnapshotIndex;
    try {
      index = await SnapshotIndex.read(folder, checkpoint.snapshotId, EMAIL_MESSAGE, made);
    } catch {
      // The checkpoint holds no emails.
      return;
    }
    for await (const { key, row } of this.held(EMAIL_MESSAGE, pagesOf(index.madeAgain()))) {
      const task = this.heldKeyOf(row[EMAIL_TASK_FIELD]);
      if (planned.has(task)) this.naming.set(task, { email: key, onACase: emailOnACase(row) });
    }
  }

  /** See `EmailsHeld`. */
  async heldOf(ids: readonly string[], made: Recreated): Promise<OrgRow[]> {
    const { folder, checkpoint } = this.input;
    const { snapshotId } = checkpoint;
    const index = await SnapshotIndex.read(folder, snapshotId, EMAIL_MESSAGE, made);
    const rows: OrgRow[] = [];
    const batches = await index.chunk(ids).batches(snapshotId, EMAIL_MESSAGE, ROWS_PER_READ);
    for await (const batch of batches ?? []) rows.push(...batch);
    return rows;
  }

  /** The key the checkpoint holds a record by, whichever Id names it. */
  private heldKeyOf(id: unknown): string {
    const key = keyOf(id);
    return this.input.made.originalOf(key) ?? key;
  }

  /** The checkpoint's rows of `pages`, each with the key it holds it by. */
  private async *held(
    objectApiName: string,
    pages: AsyncIterable<string[]> | Iterable<string[]>,
  ): AsyncGenerator<{ key: string; row: OrgRow }> {
    const { folder, checkpoint, made } = this.input;
    const { snapshotId } = checkpoint;
    let index: SnapshotIndex | undefined;
    for await (const ids of pages) {
      index ??= await SnapshotIndex.read(folder, snapshotId, objectApiName, made);
      const batches = await index.chunk(ids).batches(snapshotId, objectApiName, ROWS_PER_READ);
      for await (const batch of batches ?? []) {
        for (const row of batch) yield { key: this.heldKeyOf(row.Id), row };
      }
    }
  }

  /**
   * What the pass makes again, a turn an object, parents first: the tasks once
   * the relations of the emails are in, the emails that wait for a task after
   * them with their relations, then what hangs from a task.
   */
  get turns(): RecreateTurn[] {
    const { spool } = this.input;
    const all = spool.objects.map(({ objectApiName, count }): RecreateTurn => ({
      objectApiName,
      count,
      pages: (size) => spool.pages(objectApiName, size),
    }));
    const placeOf = (name: string): number =>
      all.findIndex(({ objectApiName }) => objectApiName === name);
    const [task, email, relation] = [TASK, EMAIL_MESSAGE, EMAIL_RELATION].map(placeOf);
    if (task < 0 || Math.max(email, relation) < 0) return all;
    const last = Math.max(task, email, relation);
    const before = all.slice(0, last + 1).filter((_, place) => place !== task);
    const hanging = before.filter(({ objectApiName }) => HANG_FROM_A_TASK.has(objectApiName));
    const waits: Array<readonly [string, ReadonlySet<string>]> = [
      [EMAIL_MESSAGE, this.waiting],
      [EMAIL_RELATION, this.waitingRelations],
    ];
    const without = (turn: RecreateTurn): RecreateTurn => {
      const waiting = waits.find(([name]) => name === turn.objectApiName)?.[1];
      return waiting === undefined ? turn : among(turn, waiting, false);
    };
    return [
      ...before.filter((turn) => !hanging.includes(turn)).map(without),
      all[task],
      ...waits.flatMap(([name, waiting]) =>
        placeOf(name) < 0 ? [] : [among(all[placeOf(name)], waiting, true)],
      ),
      ...hanging,
      ...all.slice(last + 1),
    ].filter(({ count }) => count > 0);
  }

  /**
   * Leave out of an email about to go the task Salesforce refuses, or would
   * delete, and the lookups at a record the org is not known to hold.
   */
  leaveOut(objectApiName: string, from: string, written: Record<string, unknown>): void {
    if (objectApiName !== EMAIL_MESSAGE) return;
    if (this.untasked.has(keyOf(from))) delete written[EMAIL_TASK_FIELD];
    for (const field of this.namingNothing.get(keyOf(from)) ?? []) delete written[field];
  }

  /**
   * Of a batch of tasks about to be made, those Salesforce wrote with an email
   * made again, or as it tied one. Nothing for another object: the relations of
   * emails are told with the other records it writes (`platformRecordsOf`).
   *
   * @param made - The records made again so far, those of this pass included.
   * @param isNew - Whether the pass made the record of an Id.
   */
  async recordsOf(
    objectApiName: string,
    batch: BatchToMake,
    made: Recreated,
    isNew: (id: string) => boolean,
  ): Promise<PlatformRecords | undefined> {
    if (objectApiName !== TASK) return undefined;
    try {
      return await this.tasksOf(batch, made, isNew);
    } catch (err: unknown) {
      return new PlatformRecords(objectApiName, batch.records, new Map(), unreadWords(err));
    }
  }

  /** The tasks of the batch Salesforce wrote with an email made again, or as it tied one. */
  private async tasksOf(
    { from, rows, records }: BatchToMake,
    made: Recreated,
    isNew: (id: string) => boolean,
  ): Promise<PlatformRecords> {
    const dated = await (this.dated ??= this.datesOf(made, isNew));
    if (dated === undefined) return new PlatformRecords(TASK, records);
    const tasks = records.map((payload, place): TaskToWrite => ({
      id: keyOf(from[place]),
      source: rows[place],
      payload,
      // Left empty for now, or for good, for a record that is not there.
      owed: new Set(
        Object.keys(rows[place]).filter((field) => {
          const held = rows[place][field] ?? null;
          return held !== null && field in payload && (payload[field] ?? null) === null;
        }),
      ),
    }));
    const { records: written, withoutTheirs } = await findEmailTasks({
      tasks,
      emailOf: (task) => {
        const email = this.naming.get(task);
        const id = email && made.currentOf(email.email);
        return id === undefined ? undefined : { source: email!.email, id, onACase: email!.onACase };
      },
      ties: true,
      query: allRowsOf(this.input.org),
      // The org's own date: its clock and this machine's are not set side by side.
      began: new Date(dated.first + EMAIL_TASK_SLACK_MS),
      taken: (id) => made.originalOf(keyOf(id)) !== undefined,
      ours: (email) => made.originalOf(keyOf(email)) !== undefined,
      firsts: this.firsts,
    });
    for (const { source } of withoutTheirs.values()) this.withoutTheirTask.add(source);
    // Those of an email an earlier pass made may have been changed since: the
    // pass after this one keeps their values before it writes over them.
    const toGive = new Map(
      [...written].filter(([, row]) => !(Date.parse(String(row.CreatedDate)) < dated.now)),
    );
    return new EmailTaskRecords(tasks, written, toGive, this.input.begun);
  }

  /** The dates of the emails made again so far: undefined when none was. */
  private async datesOf(
    made: Recreated,
    isNew: (id: string) => boolean,
  ): Promise<{ first: number; now: number } | undefined> {
    const { folder, checkpoint, org } = this.input;
    if (this.naming.size === 0 && this.untasked.size === 0) return undefined;
    const index = await SnapshotIndex.read(folder, checkpoint.snapshotId, EMAIL_MESSAGE, made);
    const rows = await byIds(
      allRowsOf(org),
      index.madeAgain(),
      (list) => `SELECT Id, CreatedDate FROM ${EMAIL_MESSAGE} WHERE Id IN (${list})`,
    );
    const earliest = (of: readonly OrgRow[]): number =>
      of.reduce(
        (first, row) => Math.min(first, Date.parse(String(row.CreatedDate))),
        Number.POSITIVE_INFINITY,
      );
    if (rows.length === 0) return undefined;
    return { first: earliest(rows), now: earliest(rows.filter((row) => isNew(String(row.Id)))) };
  }

  /** What is to be said of the emails `made` that name no task and named one, or go without a lookup. */
  notes(made: Recreated): string[] {
    const without = new Map<string, number>();
    for (const [email, fields] of this.namingNothing) {
      if (made.currentOf(email) === undefined) continue;
      for (const field of fields) without.set(field, (without.get(field) ?? 0) + 1);
    }
    const said = [...without].map(
      ([field, emails]) =>
        `${emails} email(s) made again go without ${field}: the record it named is not in the ` +
        'org any more, or the org would not say.' +
        (field === EMAIL_TASK_FIELD
          ? ' Salesforce takes an email that names a task it does not hold, and nobody can ' +
            'then delete that email.'
          : ''),
    );
    const count = [...this.withoutTheirTask].filter(
      (email) => made.currentOf(email) !== undefined,
    ).length;
    if (count === 0) return said;
    return [
      ...said,
      `${count} email(s) made again do not name the task they named: Salesforce sets that field ` +
        'itself as it ties an email to its contacts, and lets no one change it. The tasks ' +
        'themselves are as the checkpoint holds them.',
    ];
  }
}

/** The tasks of a batch, those Salesforce wrote given what the checkpoint holds. */
class EmailTaskRecords extends PlatformRecords {
  /** @param begun - When the rewind began, epoch milliseconds. */
  constructor(
    private readonly tasks: readonly TaskToWrite[],
    written: ReadonlyMap<number, Record<string, unknown>>,
    private readonly toGive: ReadonlyMap<number, Record<string, unknown>>,
    begun: number,
  ) {
    super(
      TASK,
      tasks.map(({ payload }) => ({ ...payload })),
      new Map([...written].map(([place, row]) => [place, String(row['Id'])])),
      undefined,
      undefined,
      writtenBefore(written.values(), begun),
    );
  }

  override async giveValues(
    org: RemadeValuesOrg,
    updateable: readonly string[],
    _isNew: (id: string) => boolean,
    clock: OrgClock,
  ): Promise<string[]> {
    const { without } = await giveEmailTasks(this.tasks, this.toGive, {
      updatable: (field) => updateable.includes(field),
      update: (records) => giveTasksAsTheyStand(org, records, clock),
    });
    return without.map(leftWithoutWords);
  }
}

/** What a rewind says of a field some of the tasks Salesforce wrote went without. */
function leftWithoutWords({ field, records, why, refusal }: LinkedWithoutField): string {
  const reason =
    why === 'fixed'
      ? 'the org lets no one update it'
      : (refusal ?? 'the org gave no answer for it');
  return `${records} written by Salesforce with an email went without ${field}: ${reason}`;
}

/** Of the records of `turn`, those `keys` names, or the others. */
function among(turn: RecreateTurn, keys: ReadonlySet<string>, named: boolean): RecreateTurn {
  return {
    objectApiName: turn.objectApiName,
    count: named ? keys.size : turn.count - keys.size,
    pages: async function* (size) {
      for await (const page of turn.pages(size)) {
        const ids = page.filter((id) => keys.has(keyOf(id)) === named);
        if (ids.length > 0) yield ids;
      }
    },
  };
}

/** `ids`, as many at a time as a chunk of the snapshot reads. */
function* pagesOf(ids: Iterable<string>): Generator<string[]> {
  let page: string[] = [];
  for (const id of ids) {
    page.push(id);
    if (page.length < SNAPSHOT_CHUNK_IDS) continue;
    yield page;
    page = [];
  }
  if (page.length > 0) yield page;
}

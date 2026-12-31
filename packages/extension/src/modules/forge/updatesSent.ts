/**
 * What tells what the last update of a killed run wrote from a change someone
 * made.
 *
 * Once its records are in, a clone fills in the lookups they went in without:
 * whom a contact reports to, the parent of an account. Killed during that
 * call, a run leaves the org to end it: the contacts are dated after the run's
 * last line, by the run's own user, and no line says whose doing it is. Its
 * removal read them as changed since the run, and kept them with their
 * account.
 *
 * So each update is kept in the journal right before it goes: the records it
 * writes, the fields it fills and a digest of the values it sends, never the
 * values. That of a value someone typed, a field of a relation between a
 * contact and an account, is made under this machine's key, which the journal
 * does not hold: trying values against the digest gives none back. That of an
 * id, a flag or a status needs none, and is recognized on another machine too.
 * Its answer closes it. Of a call no answer closed, the removal takes a
 * record for the run's own when the org says the same: the run's user was the
 * last to modify it, while the org could still run the call, and it holds what
 * the call sent. One given another value since, by whoever, or changed by
 * someone else, is theirs.
 *
 * The run's own user, who opens the org to see what the killed run left, may
 * have typed in another field of it: nothing but the date tells that. The org
 * saves the records of a REST call together, moments after it went: one dated
 * well after the others, or well after the call when none is dated near it, is
 * theirs too (`savedByTheCall`). Kept for a call the org was long to run, it
 * can be asked for again; deleted, what was typed is lost. Typed within those
 * moments, or before a Bulk API job ends, it cannot be told.
 *
 * What the org dated anew in the save of such a call, a parent whose total it
 * recalculated, is the run's doing too.
 *
 * The statuses given back are told apart by when the org dates the record
 * activated, which says more: see `statusSent`.
 */
import type { ForgeStatusSent, ForgeUpdateSent, ForgeWrittenBetween } from '@sandforge/shared';
import * as z from 'zod';

import { isValidSalesforceId18 } from '../../core/common/salesforceId.js';
import { whatTheWriteLeft } from '../../core/common/thrownWrite.js';
import { tellingSendsAgain } from '../../core/engine/sameSentTwice.js';
import { holdsWhatWasSent, sentValuesDigest, underKey } from '../dataops/MaskingCheckpointStore.js';
import { readRecordsById, type OrgSession } from '../dataops/RecordRemoval.js';
import { readUnansweredCalls, type RunningCallsOrg } from '../sync/unansweredCalls.js';
import type { BulkWriteRecordsOptions, UpdateResult } from './ForgeExecutor.js';
import { keyPrintedUnder, keyToPrintUnder } from './machinePrintKey.js';
import { SAME_SAVE_MS } from './sweepTies.js';

/** The tag of the lines of an update. A word: every letter is the tag of another line. A version that does not know it skips the line. */
const UPDATING_TAG = 'updating';
const TAGGED = `["${UPDATING_TAG}","`;

/** What a line says of an update the org answered, with when; and of one opened as a job, with its id. */
const ANSWERED = 'answered';
const JOB = 'job';

/** How much of a digest is kept: enough that no other value of a record has it. */
const DIGEST_KEPT = 16;

/** How long after the first record of such a save its automation may date another. */
const SAVE_LASTS_MS = 10_000;

/** The drift of one clock from the other, and the second the org rounds its dates to. */
const CLOCK_DRIFT_MS = 10_000;

const idSchema = z.string().regex(/^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/);
const nameSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/);
const dateSchema = z.string().refine((at) => Number.isFinite(Date.parse(at)));

/** What an update sent, as a journal's line and a removal plan hold it. */
export const updateRowsSchema = z.array(
  z.object({
    fields: z.array(nameSchema).min(1),
    records: z.array(z.tuple([idSchema, z.string().min(1).max(64)])),
  }),
);

const updateSentSchema = z.object({
  objectApiName: nameSchema,
  rows: updateRowsSchema,
  at: dateSchema,
  lastAt: dateSchema.optional(),
  job: idSchema.optional(),
});

/**
 * What no answer closed, as the window of a run holds it in a removal plan or
 * a summary. One of these that does not read tells nothing, and drops neither.
 */
export const unansweredShape = {
  statusesSent: z
    .array(
      z.object({ objectApiName: nameSchema, id: idSchema, status: z.string(), at: dateSchema }),
    )
    .optional()
    .catch(undefined),
  updatesSent: z.array(updateSentSchema).optional().catch(undefined),
};

const goesSchema = z.tuple([
  z.literal(UPDATING_TAG),
  z.string(),
  nameSchema,
  dateSchema,
  z.array(z.tuple([z.array(nameSchema).min(1), z.array(z.tuple([idSchema, z.string()]))])),
]);

type Row = Readonly<Record<string, unknown>>;

const keyOf = (id: string): string => id.slice(0, 15);

/** The one field of an update that gives a status back: `statusSent` tells what it left. */
const STATUS_ALONE = 'Status';

/** Whether what `row` holds of `fields` is ids, flags, a status or nothing: no value to find out by trying some. */
const holdsNoTypedValue = (row: Row, fields: readonly string[]): boolean =>
  fields.every((field) => {
    const held = row[field];
    return (
      field === STATUS_ALONE ||
      held === null ||
      held === undefined ||
      typeof held === 'boolean' ||
      (typeof held === 'string' && isValidSalesforceId18(held))
    );
  });

/** What tells what `row` was sent, under `key` where it takes one; nothing without that key. */
function digestOf(
  row: Row,
  fields: readonly string[],
  key: () => string | undefined,
): string | undefined {
  const digest = sentValuesDigest(row, fields);
  if (holdsNoTypedValue(row, fields)) return digest.slice(0, DIGEST_KEPT);
  const under = key();
  return under === undefined ? undefined : underKey(digest, under);
}

/** Whether `row`, read back, holds what `digest` was made of; not known of one whose key is not here. */
const holdsTheSent = (
  row: Row,
  fields: readonly string[],
  digest: string,
  key: string | undefined,
): boolean =>
  digest.length === DIGEST_KEPT
    ? sentValuesDigest(row, fields).slice(0, DIGEST_KEPT) === digest
    : holdsWhatWasSent(row, { fields: [...fields], digest }, key);

const givesItsStatusBack = (row: Row): boolean =>
  Object.keys(row).every((field) => field === 'Id' || field === STATUS_ALONE);

/** The statuses an update gives and fills nothing else with, sent at `at`. */
function statusesOf(objectApiName: string, records: readonly Row[], at: string): ForgeStatusSent[] {
  return records.flatMap((row) => {
    const { Id: id, Status: status } = row;
    return givesItsStatusBack(row) && idSchema.safeParse(id).success && status
      ? [{ objectApiName, id: String(id), status: String(status), at }]
      : [];
  });
}

/** What an update sends its records, those that fill the same fields together. */
export function updateRowsOf(records: readonly Row[]): ForgeUpdateSent['rows'] {
  const byFields = new Map<string, ForgeUpdateSent['rows'][number]>();
  let made: string | undefined;
  const key = (): string | undefined => (made ??= keyToPrintUnder());
  for (const row of records) {
    const { Id: id } = row;
    const fields = Object.keys(row)
      .filter((field) => field !== 'Id' && nameSchema.safeParse(field).success)
      .sort();
    if (!idSchema.safeParse(id).success || fields.length === 0) continue;
    const digest = digestOf(row, fields, key);
    if (digest === undefined) continue;
    const same = byFields.get(fields.join()) ?? { fields, records: [] };
    byFields.set(fields.join(), same);
    same.records.push([String(id), digest]);
  }
  return [...byFields.values()];
}

/** An update of the run, kept while it is out. */
export interface UpdateKept {
  /** It goes once more: the network broke the send before. */
  again(): void;
  /** The org opened it as the Bulk API job `job`. */
  opened(job: string): void;
  /** The org answered it, `last` being the last record it says it wrote, or never had it. */
  answered(last?: string): void;
}

/** How a run's journal keeps its updates. */
export interface UpdatesKeptAs {
  /**
   * Set for a journal that has no line of its own for the statuses a run gives
   * back: each is told by its value, as any other field.
   */
  statusesToo?: true;
  /** The clock its lines are dated by. */
  now?: () => Date;
}

/** The updates of a run its journal keeps while they are out, and those no answer closed. */
export class UpdatesKept {
  private readonly open = new Map<string, ForgeUpdateSent>();
  private readonly statuses = new Map<string, ForgeStatusSent[]>();

  /** @param write - Adds a line to the journal; `now`, on the disk before it returns. */
  constructor(
    private readonly write: (line: string, now: boolean) => void,
    private readonly as: UpdatesKeptAs = {},
  ) {}

  private at(): string {
    return (this.as.now?.() ?? new Date()).toISOString();
  }

  /**
   * An update is about to go, `call` naming it in the journal. Of one that
   * gives statuses back, whose line is `statusSent`'s, only when it was
   * answered is kept there: the run was writing until then.
   */
  goes(call: string, objectApiName: string, records: readonly Row[]): UpdateKept {
    const rows = nameSchema.safeParse(objectApiName).success
      ? updateRowsOf(records.filter((row) => this.as.statusesToo || !givesItsStatusBack(row)))
      : [];
    const say = (now: boolean, ...what: unknown[]): void =>
      this.write(JSON.stringify([UPDATING_TAG, call, ...what]), now);
    const update: ForgeUpdateSent = { objectApiName, rows, at: this.at() };
    const told = rows.length > 0;
    if (!this.as.statusesToo)
      this.statuses.set(call, statusesOf(objectApiName, records, update.at));
    if (told) {
      this.open.set(call, update);
      say(
        true,
        objectApiName,
        update.at,
        rows.map(({ fields, records: of }) => [fields, of]),
      );
    }
    return {
      again: () => {
        update.lastAt = this.at();
        if (told) say(true, update.lastAt);
      },
      opened: (job) => {
        update.job = job;
        if (told) say(true, JOB, job);
      },
      answered: (last) => {
        this.open.delete(call);
        this.statuses.delete(call);
        const wrote = told && last !== undefined ? [objectApiName, last] : [];
        say(false, ANSWERED, this.at(), ...wrote);
      },
    };
  }

  /** Those no answer closed, as the window of the run names them; nothing when there is none. */
  get unanswered(): Pick<ForgeWrittenBetween, 'updatesSent' | 'statusesSent'> {
    const statusesSent = [...this.statuses.values()].flat();
    return {
      ...(this.open.size > 0 ? { updatesSent: [...this.open.values()] } : {}),
      ...(statusesSent.length > 0 ? { statusesSent } : {}),
    };
  }
}

/**
 * When a run wrote, as its summary says it, with the updates its journal has
 * no answer of and `theirs`, the records someone changed as it wrote: these
 * alone, of a run the org did not date.
 */
export function windowSaid(
  window: ForgeWrittenBetween | undefined,
  journal: Pick<UpdatesJournal, 'updatesUnanswered'> | undefined,
  theirs: Pick<ForgeWrittenBetween, 'changedAsItWrote'>,
): { writtenBetween?: ForgeWrittenBetween } & Pick<ForgeWrittenBetween, 'changedAsItWrote'> {
  return window
    ? { writtenBetween: { ...window, ...journal?.updatesUnanswered, ...theirs } }
    : theirs;
}

/** The journal of a run, as its updates are kept in it. */
export interface UpdatesJournal {
  /** An update is about to go: see `ForgeRunStore.updating`. */
  updating(objectApiName: string, records: readonly Row[]): UpdateKept;
  /** Those no answer closed: see `ForgeRunStore.updatesUnanswered`. */
  readonly updatesUnanswered?: UpdatesKept['unanswered'];
}

/** A write of the run, whose first argument names its org. */
type Write = (...args: unknown[]) => Promise<unknown>;

/** The id of the last record the answer of an update, by a call or a job, says it wrote. */
function lastWrittenOf(answer: unknown): string | undefined {
  const { answers = answer } = (answer ?? {}) as { answers?: unknown };
  const rows = Array.isArray(answers) ? (answers as Array<Partial<UpdateResult> | undefined>) : [];
  return rows.filter((row) => row?.success === true).at(-1)?.id;
}

/**
 * Send an update `kept` in the journal while it is out: said again each time
 * the network broke it and it goes once more, and left open when it ends with
 * no answer the org may have written it after.
 *
 * @param mayHave - Whether it may, once it threw: as its error says, unless told.
 */
export async function sentWhileKept<Answer>(
  kept: UpdateKept,
  send: () => Promise<Answer>,
  mayHave: (err: unknown) => boolean = (err) => whatTheWriteLeft(err) === 'may-have-written',
): Promise<Answer> {
  try {
    const answer = await tellingSendsAgain(() => kept.again(), send);
    kept.answered(lastWrittenOf(answer));
    return answer;
  } catch (err: unknown) {
    if (!mayHave(err)) kept.answered();
    throw err;
  }
}

/** `deps`, each of its updates kept in the run's journal while it is out; as they are for a run that keeps none. */
export function updatesKeptIn<D extends object>(
  deps: D,
  journal: () => UpdatesJournal | undefined,
): D {
  return new Proxy(deps, {
    get: (target, property, receiver) => {
      const value: unknown = Reflect.get(target, property, receiver);
      const inAJob = property === 'bulkWriteRecords';
      if (typeof value !== 'function' || (!inAJob && property !== 'updateRecords')) return value;
      const send: Write = async (...args) => (await Reflect.apply(value, target, args)) as unknown;
      return async (...args: unknown[]): Promise<unknown> => {
        if (inAJob && args[2] !== 'update') return send(...args);
        const [, objectApiName, ...rest] = args as [string, string, ...unknown[]];
        const records = rest[inAJob ? 1 : 0] as readonly Row[];
        const kept = journal()?.updating(objectApiName, records);
        if (!kept) return send(...args);
        if (!inAJob) return sentWhileKept(kept, () => send(...args));
        let opened = false;
        const options = args[4] as BulkWriteRecordsOptions;
        args[4] = {
          ...options,
          onOpened: (job: string) => {
            opened = true;
            kept.opened(job);
            options.onOpened?.(job);
          },
        };
        // A job writes nothing before it is opened.
        return sentWhileKept(
          kept,
          () => send(...args),
          () => opened,
        );
      };
    },
  });
}

// ─── What the journal says of them ───────────────────────────────────────────

/** Reads, line by line, the updates of a part of a run that no line says the answer of. */
export class UpdatesSentRead {
  private readonly open = new Map<string, { line: string; lastAt?: string; job?: string }>();
  /** When the last of those answered was, on the clock of the machine that sent it: the part was writing until then. */
  answeredAt?: string;
  /** The last record it says it wrote, which the org dates that write by. */
  lastWritten?: { objectApiName: string; id: string };

  /** Take `line`; false for one that says nothing of an update. */
  take(line: string): boolean {
    if (!line.startsWith(TAGGED)) return false;
    const call = line.slice(TAGGED.length, line.indexOf('"', TAGGED.length));
    const known = this.open.get(call);
    // Most are closed by the next line: only those that are not are read whole.
    if (!known && !line.startsWith(`${TAGGED}${call}","${ANSWERED}"`)) {
      this.open.set(call, { line });
      return true;
    }
    const [, , how, what, objectApiName, id] = parsed(line) ?? [];
    if (how === ANSWERED) {
      this.open.delete(call);
      if (dateSchema.safeParse(what).success) this.answeredAt = String(what);
      if (nameSchema.safeParse(objectApiName).success && idSchema.safeParse(id).success) {
        this.lastWritten = { objectApiName: String(objectApiName), id: String(id) };
      }
    } else if (known && how === JOB) {
      if (idSchema.safeParse(what).success) known.job = String(what);
    } else if (known && dateSchema.safeParse(how).success) known.lastAt = String(how);
    return true;
  }

  /** Those updates; nothing when there is none, or none that reads. */
  get unanswered(): { updatesSent?: ForgeUpdateSent[] } {
    const updatesSent = [...this.open.values()].flatMap(({ line, lastAt, job }) => {
      const read = goesSchema.safeParse(parsed(line));
      if (!read.success) return [];
      const [, , objectApiName, at, rows] = read.data;
      return [
        {
          objectApiName,
          rows: rows.map(([fields, records]) => ({ fields, records })),
          at,
          ...(lastAt !== undefined ? { lastAt } : {}),
          ...(job !== undefined ? { job } : {}),
        },
      ];
    });
    return updatesSent.length > 0 ? { updatesSent } : {};
  }
}

/** A line of a journal, read; nothing for one cut as it was written. */
function parsed(line: string): unknown[] | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

// ─── What a removal makes of them ────────────────────────────────────────────

/** The updates a part of a run sent and had no answer of, with how far the org's clock stood ahead of its own. */
export interface UpdatesOfPart {
  sent: readonly ForgeUpdateSent[] | undefined;
  aheadMs: number;
}

/** The records of a run its unanswered updates wrote, and when the org saved them. */
export interface UpdatesLanded {
  /**
   * Whether the date `modified` of a record is one such an update left on it:
   * on a record it was sent, or, of any other, in the same save.
   */
  left(key: string, modified: number): boolean;
}

/**
 * What the updates of `parts` wrote that no line answers: see the head of this
 * file. The org is asked nothing of a run whose every update was answered. A
 * record that cannot be read is left out, as changed since the run; so is each
 * of a Bulk API job that cannot be read back, whose end is not known.
 *
 * @param ingestJobs - How a Bulk API job is read back by its id.
 * @param writtenAs - The key of the user the run wrote as.
 * @param leaveOpen - Set by a preview, which ends no job left open.
 */
export async function updatesLanded(
  org: Pick<OrgSession, 'query'> & Pick<RunningCallsOrg, 'serverTime'>,
  ingestJobs: RunningCallsOrg['ingestJobs'],
  parts: readonly UpdatesOfPart[],
  writtenAs: () => Promise<string | undefined>,
  leaveOpen = false,
): Promise<UpdatesLanded | undefined> {
  if (!parts.some(({ sent }) => sent && sent.length > 0)) return undefined;
  const user = await writtenAs();
  if (user === undefined) return undefined;
  const named = new Set<string>();
  const landed = new Map<string, number>();
  for (const { sent = [], aheadMs } of parts) {
    for (const update of sent) {
      const ids = update.rows.flatMap(({ records }) => records.map(([id]) => id));
      for (const id of ids) named.add(keyOf(id));
      const went = update.lastAt ?? update.at;
      const goneFor = Date.parse(went) - Date.parse(update.at);
      const { ended, running } = await readUnansweredCalls(
        [
          {
            objectApiName: update.objectApiName,
            ids,
            at: went,
            ...(update.job !== undefined ? { job: update.job } : {}),
          },
        ],
        'update',
        {
          ...(org.serverTime
            ? { serverTime: () => org.serverTime?.() ?? Promise.resolve('') }
            : {}),
          ...(ingestJobs ? { ingestJobs } : {}),
        },
        { clock: [{ at: went, ahead: aheadMs }], ...(leaveOpen ? { leaveOpen } : {}) },
      );
      const [ran] = [...ended, ...running.flatMap(({ wrote }) => wrote ?? [])];
      if (!ran || ran.unread !== undefined) continue;
      const window = {
        from: ran.from - goneFor - CLOCK_DRIFT_MS,
        until: ran.until,
        ...(update.job === undefined ? { went: [ran.from - goneFor, ran.from] } : {}),
      };
      for (const [key, date] of await landedAsSent(org, update, user, window))
        landed.set(key, date);
    }
  }
  const saves = [...new Set(landed.values())];
  return {
    left: (key, modified) =>
      named.has(key)
        ? landed.get(key) === modified
        : saves.some((save) => Math.abs(modified - save) <= SAME_SAVE_MS),
  };
}

/**
 * Whether the date the org gave a record of a REST call is one that call left,
 * `dates` being those of all its records and `went` when it went, on the org's
 * clock. The org saves them together, moments after: the first dated so says
 * when, and one dated well after it was changed since. Where none is dated so,
 * a call of one record its user came back to among them, nothing tells the
 * call's doing from theirs, and it is taken for theirs.
 */
export function savedByTheCall(
  dates: Iterable<number>,
  went: readonly number[],
): (date: number) => boolean {
  let first = Number.POSITIVE_INFINITY;
  for (const date of dates) {
    const soon = went.some(
      (at) => date >= at - CLOCK_DRIFT_MS && date <= at + CLOCK_DRIFT_MS + SAVE_LASTS_MS,
    );
    if (soon) first = Math.min(first, date);
  }
  return (date) => date >= first && date <= first + SAVE_LASTS_MS;
}

/**
 * The records `update` was sent that hold what it sent them and that `user`
 * was the last to modify, from `from` to `until`, by key, each with when that
 * was: of a REST call, those it saved ({@link savedByTheCall}).
 *
 * @param window - `went`, of a REST call: each time it is known to have gone.
 */
export async function landedAsSent(
  org: Pick<OrgSession, 'query'>,
  { objectApiName, rows }: Pick<ForgeUpdateSent, 'objectApiName' | 'rows'>,
  user: string,
  { from, until, went }: { from: number; until: number; went?: readonly number[] },
): Promise<Map<string, number>> {
  const dates = new Map<string, number>();
  for (const { fields, records } of rows) {
    for (const [key, date] of await heldAsSent(org, objectApiName, fields, records, user)) {
      if (date >= from && date <= until) dates.set(key, date);
    }
  }
  if (!went) return dates;
  const saved = savedByTheCall(dates.values(), went);
  return new Map([...dates].filter(([, date]) => saved(date)));
}

/**
 * Of `records`, of one object, those `user` was the last to modify and that
 * hold what they were sent for `fields`, by key, each with when that was. None
 * when the org does not let them be read.
 */
async function heldAsSent(
  org: Pick<OrgSession, 'query'>,
  objectApiName: string,
  fields: readonly string[],
  records: ReadonlyArray<readonly [id: string, digest: string]>,
  user: string,
): Promise<Map<string, number>> {
  const held = new Map<string, number>();
  const sent = new Map(records.map(([id, digest]) => [keyOf(id), digest]));
  const key = keyPrintedUnder();
  try {
    const rows = await readRecordsById(
      org,
      objectApiName,
      [...new Set([...fields, 'LastModifiedDate', 'LastModifiedById'])],
      records.map(([id]) => id),
    );
    for (const row of rows) {
      if (typeof row.Id !== 'string' || typeof row.LastModifiedById !== 'string') continue;
      const date = Date.parse(String(row.LastModifiedDate));
      if (keyOf(row.LastModifiedById) !== keyOf(user) || !Number.isFinite(date)) continue;
      const digest = sent.get(keyOf(row.Id));
      if (digest !== undefined && holdsTheSent(row, fields, digest, key))
        held.set(keyOf(row.Id), date);
    }
  } catch {
    // Unread, a record is kept as changed since the run.
  }
  return held;
}

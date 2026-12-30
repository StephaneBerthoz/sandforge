/**
 * Gives the records a run wrote the values it left to set later, each only
 * where its record still holds what the run left there: the lookup a second
 * pass fills in is still empty, the order a run makes active is still a draft.
 *
 * Minutes go by between the insert of a record and that write, hours in a run
 * of a whole org, and the record is there for anyone to open. Sent unseen, the
 * value went over what someone had typed meanwhile, and nothing said so: seen
 * live, a contact given a manager by hand had the run's put in its place.
 *
 * So the records of each call are read right before it goes, and the call is
 * held to that read (`updateUnlessChanged`): one read a call of two hundred.
 * What someone set stays, taken out of the update and told; what already holds
 * the run's value is not sent again. A record the org would not say of is not
 * written: it may hold what someone typed. One it no longer shows is sent, its
 * refusal saying why.
 *
 * A record nobody wrote to since the run did holds what the run's write left
 * there: a default of the org's own automation, or, in one the org held before
 * and an upsert matched, the value of then. The run's goes over that, as it is
 * what the source holds. A record the run made tells it by its dates. In one
 * that was matched, they tell that someone changed something, not what: the
 * value of then is read as the upsert answers (`HeldThen`), and one that is no
 * longer there was given since. Where nobody read it, the lookup stays as it
 * is, owed: a parent of old kept because a colleague had corrected a phone
 * was said to be their choice.
 */

import { extractErrorMessage } from './extractErrorMessage.js';
import type { OrgClock } from './orgClock.js';
import type { SoqlQuery } from './platformRecords.js';
import { assertSoqlIdentifier, sanitizeSoqlValue } from './soqlValidator.js';
import {
  readFrom,
  updateUnlessChanged,
  type RecordRead,
  type UpdateOutcome,
  type WriteCondition,
} from './updateUnlessChanged.js';

/** A record of the org by its `Id`, and the fields it is to be given. */
export type RowToFill = Record<string, unknown>;

/** The records one read names, as many as one call updates. */
export const FILLED_PER_CALL = 200;

/**
 * What a run asks its target before it updates its own rows: which of their
 * fields are still as it left them, a read a call of 200 whether REST sends it
 * or a job does, and once its clock, which the call is dated by
 * ({@link fillWhereLeft}).
 */
export function readsBeforeUpdates(updates: ReadonlyArray<{ rows: number }>): number {
  const reads = updates.reduce((sum, { rows }) => sum + Math.ceil(rows / FILLED_PER_CALL), 0);
  return reads > 0 ? reads + 1 : 0;
}

/**
 * What dates the last change of a record: all of it, or, of an object that
 * keeps no creation date or no change at all, what it does keep.
 */
const DATED_BY: ReadonlyArray<readonly string[]> = [
  ['LastModifiedDate', 'LastModifiedById', 'CreatedDate', 'CreatedById'],
  ['LastModifiedDate'],
  [],
];

/** Whether `held` is what the run left in `field` of the record of `row`. */
export type AsLeft = (held: unknown, field: string, row: RowToFill) => boolean;

/** What tells what a record holds now from what the run left there. */
export interface WhereLeft {
  /** Whether the org held the record of `row` before the run, which wrote over it: made by the run, unless said. */
  matched?: (row: RowToFill) => boolean;
  /**
   * What `field` held as the run was through with the record of `row`, null
   * for nothing, where it was read then: another value was given since, or
   * that one taken out, whatever the dates say. Undefined where it was not: a
   * record of the run's is told by its dates, and of a matched one nothing
   * tells.
   */
  heldThen?: (row: RowToFill, field: string) => unknown;
  /** Unless said otherwise, what the run left is nothing. */
  asLeft?: AsLeft;
  /** Told of each value someone gave a field since: it stays, taken out of its row. */
  kept?: (row: RowToFill, field: string, held: unknown) => void;
  /** Told of each field that holds the run's value already: taken out of its row, nothing left to send. */
  already?: (row: RowToFill, field: string) => void;
  /**
   * Told of each field of a matched record that holds another value, the org's
   * of old or someone's since: nothing says which ({@link WHOSE_NOT_KNOWN}).
   * Taken out of its row, it is not set, and not told by `kept`.
   */
  unsure?: (row: RowToFill, field: string) => void;
}

/** What a run says of a field someone gave a value since the run wrote its record: that value stays. */
export const SET_SINCE = 'Set to another value since the run wrote the record: left as it is.';

/** Why a lookup of a matched record was not set, when what it held as the run wrote the record was not read. */
export const WHOSE_NOT_KNOWN =
  'It names another record, and nothing says whether it did before the run or someone set it ' +
  'since: left as it is. Set it in the target, or empty it there and resume the run or run it again.';

/** Why a field the org would not say was still as the run left it was not set. */
export function notSaidWhy(why: string): string {
  return (
    `The target did not say whether it is still empty (${why}): it was not set, which could ` +
    'have written over what someone set since.'
  );
}

const isEmpty = (value: unknown): boolean => value === null || value === undefined || value === '';

/** The answer the platform gives an invitee, who has given none. */
const NOT_ANSWERED = 'New';

/**
 * Whether a field holds what the platform leaves in a record it makes itself —
 * the role of an opportunity's contact, the relation of an event's invitee —:
 * nothing, a box not ticked, or an invitee's answer that has not come.
 */
export const asThePlatformLeft = (held: unknown, field?: string): boolean =>
  isEmpty(held) || held === false || (field === 'Status' && held === NOT_ANSWERED);
const keyOf = (id: unknown): string => String(id).slice(0, 15);
const RECORD_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** Whether two values are the same, an Id by either of its lengths. */
function same(a: unknown, b: unknown): boolean {
  const [one, other] = [String(a), String(b)];
  if (RECORD_ID.test(one) && RECORD_ID.test(other)) return keyOf(one) === keyOf(other);
  return one === other;
}

/** The fields a row has left to give. */
const fieldsOf = (row: RowToFill): string[] => Object.keys(row).filter((field) => field !== 'Id');

/**
 * {@link asThePlatformLeft} of records the run read before it writes to them,
 * `readOf` each: what one nobody had written to held then is the platform's
 * too, whatever the run's own calls have dated since.
 */
export function asThePlatformMade(
  readOf: (id: unknown) => Readonly<Record<string, unknown>> | undefined,
): AsLeft {
  return (held, field, row) => {
    if (asThePlatformLeft(held, field)) return true;
    const read = readOf(row['Id']);
    return read !== undefined && asMade(read) && same(held, read[field]);
  };
}

/** Whether nobody wrote to a record since it was made, as its org says. */
function asMade(record: Readonly<Record<string, unknown>>): boolean {
  const { LastModifiedDate: at, LastModifiedById: by, CreatedDate: made, CreatedById } = record;
  return !isEmpty(made) && at === made && (isEmpty(by) || same(by, CreatedById));
}

/** Whether an org refused a read for a column of {@link DATED_BY} its object does not have. */
function lacksADate(err: unknown): boolean {
  const { errorCode } = (err ?? {}) as { errorCode?: unknown };
  const said = extractErrorMessage(err);
  return (
    (errorCode === 'INVALID_FIELD' || /INVALID_FIELD|No such column/i.test(said)) &&
    DATED_BY[0].some((column) => said.includes(column))
  );
}

/** The org the records are in: what the fills of one run share. */
export class OrgToFill {
  /** By object, the place in {@link DATED_BY} of the columns it keeps. */
  private readonly datedBy = new Map<string, number>();

  /**
   * @param writesOver - Told of the records of a call, as read, with their
   *   dates, right before the run writes to them: the org then names the run
   *   as the last to have modified each. Those it made itself, and apart,
   *   `matched`, those the org held before it.
   */
  constructor(
    private readonly query: SoqlQuery,
    readonly clock: OrgClock,
    readonly writesOver?: (
      objectApiName: string,
      records: ReadonlyArray<Readonly<Record<string, unknown>>>,
      matched?: true,
    ) => void | Promise<void>,
  ) {}

  /** Have the records written so far read once: see `OrgClock.pastNow`. */
  pastWhatWasJustWritten(): Promise<void> {
    return this.clock.pastNow();
  }

  /** The records `ids` with `fields` and what dates their last change, by the first 15 characters of their Id. */
  async read(
    objectApiName: string,
    ids: readonly unknown[],
    fields: Iterable<string>,
  ): Promise<Map<string, Record<string, unknown>>> {
    const asked = [...new Set(fields)];
    const named = ids.map((id) => `'${sanitizeSoqlValue(String(id))}'`).join(', ');
    for (;;) {
      const dated = this.datedBy.get(objectApiName) ?? 0;
      const columns = ['Id', ...asked, ...DATED_BY[dated]].map((name) =>
        assertSoqlIdentifier(name),
      );
      try {
        const rows = await this.query(
          `SELECT ${[...new Set(columns)].join(', ')} FROM ${assertSoqlIdentifier(objectApiName)} ` +
            `WHERE Id IN (${named})`,
        );
        return new Map(rows.map((row) => [keyOf(row['Id']), row]));
      } catch (err: unknown) {
        if (dated === DATED_BY.length - 1 || !lacksADate(err)) throw err;
        this.datedBy.set(objectApiName, dated + 1);
      }
    }
  }
}

/**
 * Take out of `row` what `record` holds that is not what the run left there;
 * true when some is left to give. Of one someone changed while its update
 * waited for the connection to come back, as the connection `told` it, a value
 * its dates alone would tell is theirs, though the org may name the run's own
 * user.
 */
function leaveWhatWasSet(
  row: RowToFill,
  record: Readonly<Record<string, unknown>>,
  { asLeft = isEmpty, matched, heldThen, kept, already, unsure }: WhereLeft,
  told = false,
): boolean {
  const wasThere = matched?.(row) === true;
  for (const field of fieldsOf(row)) {
    const held = record[field];
    const then = heldThen?.(row, field);
    if (asLeft(held, field, row) && isEmpty(then)) continue;
    if (same(held, row[field])) already?.(row, field);
    else if (then === undefined ? !wasThere && asMade(record) && !told : same(held, then)) continue;
    else if (then === undefined && wasThere) unsure?.(row, field);
    else kept?.(row, field, held);
    delete row[field];
  }
  return fieldsOf(row).length > 0;
}

/** Tell `org` of the records of `rows` the run is about to write to: see {@link OrgToFill.writesOver}. */
async function tellWrittenOver(
  objectApiName: string,
  rows: readonly RowToFill[],
  read: ReadonlyMap<string, Record<string, unknown>>,
  org: OrgToFill,
  { matched }: WhereLeft,
): Promise<void> {
  const [made, held]: Array<Array<Record<string, unknown>>> = [[], []];
  for (const row of rows) {
    const record = read.get(keyOf(row['Id']));
    if (record) (matched?.(row) === true ? held : made).push(record);
  }
  if (made.length > 0) await org.writesOver?.(objectApiName, made);
  if (held.length > 0) await org.writesOver?.(objectApiName, held, true);
}

/**
 * What came of a row: nothing was left to give it, or what
 * `updateUnlessChanged` says, its answer undefined where the org gave none.
 */
export type FillOutcome<A> = UpdateOutcome<A | undefined, 'nothing left'>;

/** The errors of an answer, with their codes, whether a port of ours reads them apart or into a line each. */
function codesOf(answer: unknown): unknown[] {
  const { errors, errorDetails } = (answer ?? {}) as { errors?: unknown; errorDetails?: unknown };
  if (Array.isArray(errorDetails)) return errorDetails;
  return (Array.isArray(errors) ? errors : []).map((error: unknown) =>
    typeof error === 'string' ? { statusCode: error.split(':', 1)[0] } : error,
  );
}

/** One call of updates, and what it goes through. */
export interface FillOneCall<A> extends WhereLeft {
  objectApiName: string;
  /** Those of one call, {@link FILLED_PER_CALL} at most. What is not sent is taken out of its row. */
  rows: readonly RowToFill[];
  org: OrgToFill;
  /** Sends one update of `rows` held to `condition`, answered row by row; one that throws is told as it threw. */
  send: (
    rows: readonly RowToFill[],
    condition: WriteCondition | undefined,
  ) => Promise<readonly A[]>;
  /** Stops before the next call. */
  signal?: AbortSignal;
}

/**
 * Send one call of updates, each field only where its record still holds what
 * the run left there: see the module's comment.
 *
 * @returns What came of each row; none for one the writing stopped before.
 */
export async function fillWhereLeft<A>({
  objectApiName,
  rows,
  org,
  send,
  signal,
  ...left
}: FillOneCall<A>): Promise<Map<RowToFill, FillOutcome<A>>> {
  type Answered = { errors: unknown[]; answer: A | undefined };
  const came = await updateUnlessChanged<RowToFill, Answered, 'nothing left'>({
    rows,
    clock: org.clock,
    ...(signal ? { signal } : {}),
    readAgain: (these, told) =>
      readFrom(async () => {
        const read = await org.read(
          objectApiName,
          these.map((row) => row['Id']),
          these.flatMap(fieldsOf),
        );
        const found = new Map<RowToFill, RecordRead<'nothing left'>>();
        const sent: RowToFill[] = [];
        for (const row of these) {
          const record = read.get(keyOf(row['Id']));
          if (!record) continue;
          const some = leaveWhatWasSet(row, record, left, told.has(row));
          if (some) sent.push(row);
          found.set(row, {
            at: Date.parse(String(record['LastModifiedDate'] ?? '')),
            ...(some ? {} : { theirs: 'nothing left' }),
          });
        }
        await tellWrittenOver(objectApiName, sent, read, org, left);
        return found;
      }),
    send: async (these, condition) => {
      const answers = await send(these, condition);
      return these.map((_, at) => ({ errors: codesOf(answers[at]), answer: answers[at] }));
    },
  });
  return new Map(
    [...came].map(([row, of]) => [row, 'answer' in of ? { answer: of.answer.answer } : of]),
  );
}

/** Rows looked at before a write that no date can hold, a Bulk API job's: {@link whatIsLeftToFill}. */
export interface LeftToFill {
  /** Those with something left to give. */
  readonly toSend: RowToFill[];
  /** Those whose fields all hold a value by now: the run's, or someone's. */
  readonly nothingLeft: RowToFill[];
  /** Those the org would not say of, in the order given, and why. */
  readonly unread: RowToFill[];
  readonly why?: unknown;
}

/** Reads sent at once ahead of such a write. */
const READS_AT_ONCE = 4;

/**
 * Take out of `rows` what is not where the run left it, by a read a
 * {@link FILLED_PER_CALL} of them. What someone sets from that read on is not
 * seen: a job carries no date the org would hold it to.
 */
export async function whatIsLeftToFill({
  objectApiName,
  rows,
  org,
  ...left
}: Omit<FillOneCall<never>, 'send' | 'signal'>): Promise<LeftToFill> {
  const pages: RowToFill[][] = [];
  for (let at = 0; at < rows.length; at += FILLED_PER_CALL) {
    pages.push(rows.slice(at, at + FILLED_PER_CALL));
  }
  const came: Array<Map<string, Record<string, unknown>> | { why: unknown }> = [];
  for (let at = 0; at < pages.length; at += READS_AT_ONCE) {
    const read = await Promise.all(
      pages.slice(at, at + READS_AT_ONCE).map((page) =>
        org
          .read(
            objectApiName,
            page.map((row) => row['Id']),
            page.flatMap(fieldsOf),
          )
          .catch((why: unknown) => ({ why })),
      ),
    );
    came.push(...read);
  }
  const toSend: RowToFill[] = [];
  const nothingLeft: RowToFill[] = [];
  const unread: RowToFill[] = [];
  let why: unknown;
  for (const [at, page] of pages.entries()) {
    const read = came[at];
    const before = toSend.length;
    for (const row of page) {
      if (!(read instanceof Map)) {
        unread.push(row);
        why ??= read.why;
        continue;
      }
      const record = read.get(keyOf(row['Id']));
      const some = !record || leaveWhatWasSet(row, record, left);
      (some ? toSend : nothingLeft).push(row);
    }
    if (!(read instanceof Map)) continue;
    await tellWrittenOver(objectApiName, toSend.slice(before), read, org, left);
  }
  return { toSend, nothingLeft, unread, ...(unread.length > 0 ? { why } : {}) };
}

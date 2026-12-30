/**
 * Which of the records matched to the rows of a clone's call, by what the
 * journal kept of those rows, that call wrote.
 *
 * A clone killed while a call was out finds in the target the records of its
 * window that hold a row's values, and takes them as its own: a resume links
 * to them, a removal deletes them. Holding the values is not enough. Told that
 * the clone of an account had stopped, a person types that account in, the
 * same ten minutes, as the same user: the call never reached the org, the one
 * record matched is that person's, and the removal deleted it. Nor do the
 * values always tell: the fields every row of a call fills may be a record
 * type and a status, which any case made that day holds.
 *
 * So a record matched is the call's when it was created while the call may
 * have run, and as a call creates:
 *
 * - with others of the same call, all within `SAME_SAVE_MS`: a call is
 *   one save, and records typed by hand come one at a time. They are every row
 *   the call is still owed, or the fields compared tell one record from
 *   another ({@link tellsRecords});
 * - or alone, as the call went: within {@link ALONE_WITHIN_MS} of it, by the
 *   org's clock as the run read it. Nobody told that the run stopped has typed
 *   a record in and saved it by then. Later, or by a clock the run did not
 *   keep, a record alone may be a person's.
 *
 * When two groups of records hold different rows of one call, one is not the
 * call's, and nothing says which, but for a call that went several times: one save
 * each time (`callSaves.ts`). What is not proven stays in the target,
 * counted among the rows it may hold, and is named by its id.
 *
 * Another clone writes as a call does, in one save: nothing here tells its
 * records from the call's. What the other runs of this machine name is set
 * apart before, and nothing is asked here while one that names none may have
 * written the object (`reconcileInFlight`).
 */

import { LONGEST_CALL_MS } from '../../core/common/callStillRunning.js';
import { ofSend, savesOf, savesTogether } from './callSaves.js';
import { TIE_LEAD_MS } from './sweepTies.js';

/**
 * How long after its call went a record alone is still the call's: less than
 * it takes to hear that the run stopped, open the org and type a record in.
 */
export const ALONE_WITHIN_MS = 10_000;

/** How far off a call may be dated by a clock read after the run: this machine's may have been set since. */
const ROUGHLY_MS = 2 * 60_000;

/** A field of the object, as its describe says it. */
export interface MatchedField {
  name: string;
  type: string;
}

/** The types of the fields that hold what a person writes, or a record they point at. */
const TELLING: ReadonlySet<string> = new Set([
  'string',
  'textarea',
  'email',
  'phone',
  'url',
  'combobox',
  'reference',
]);

/** The lookups many records hold the same value of, whoever made them. */
const SHARED_LOOKUP: ReadonlySet<string> = new Set([
  'ownerid',
  'recordtypeid',
  'createdbyid',
  'lastmodifiedbyid',
]);

/**
 * Whether the values of `compared` tell one record of an object from another:
 * one of them at least is a text, or a lookup other than its owner and its
 * record type. A status, a tick, a date and a figure are the values of many.
 */
export function tellsRecords(
  compared: readonly string[],
  fields: readonly MatchedField[],
): boolean {
  const typeOf = new Map(fields.map(({ name, type }) => [name.toLowerCase(), type]));
  return compared.some((field) => {
    const name = field.toLowerCase();
    return !SHARED_LOOKUP.has(name) && TELLING.has(typeOf.get(name) ?? '');
  });
}

/** The call whose rows the records were matched to. */
export interface MatchedCall {
  /** Its rows no record was named of yet. */
  rows: number;
  /** When it went, the first time of several, by the org's clock. */
  went: number;
  /** When each of its sends went, of a call that went several times. */
  sends?: readonly number[];
  /** Whether that clock is as the run read it as it wrote: read since, it dates the call roughly. */
  clockKept: boolean;
  /** Whether what was compared tells one record from another ({@link tellsRecords}): asked when it matters. */
  tells: () => Promise<boolean>;
}

/**
 * Of `matched`, records each matched to a row of its own of `call`, those the
 * call wrote: see the module's comment. One with no date of its creation is
 * proven nothing of.
 */
export async function writtenByTheCall<T extends { created: number }>(
  matched: readonly T[],
  call: MatchedCall,
): Promise<Set<T>> {
  const { went, sends = [went], clockKept } = call;
  const last = sends.at(-1) ?? went;
  const lead = clockKept ? TIE_LEAD_MS : ROUGHLY_MS;
  const whileItRan = matched.filter(
    ({ created }) => created >= went - lead && created <= last + LONGEST_CALL_MS + lead,
  );
  const saves = savesOf(whileItRan);
  const together = savesTogether(saves, sends);
  if (!together) return new Set();
  /** The record alone that a send went with, unless one of those groups is that send's. */
  const alone = (sent: number, nth: number): T[] => {
    const itsOwn = saves.filter((save) => ofSend(save, sends, nth));
    if (!clockKept || itsOwn.some((save) => together.includes(save))) return [];
    return itsOwn.find(([{ created }]) => created <= sent + ALONE_WITHIN_MS) ?? [];
  };
  const proven = new Set([...together.flat(), ...sends.flatMap(alone)]);
  if (proven.size === 0) return proven;
  const whole = proven.size > 1 && proven.size === call.rows;
  return whole || (await call.tells()) ? proven : new Set();
}

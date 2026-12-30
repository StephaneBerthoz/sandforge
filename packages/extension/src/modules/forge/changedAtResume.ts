/**
 * What tells, of a clone cut and taken up, the records of its earlier parts
 * that a later one had the org date anew from those a person changed.
 *
 * The org dates a record anew when another is written under it: an order
 * whose items go in has its total recalculated, and reads as modified then,
 * by whoever wrote the items. Read as changed since the run, the orders a
 * resume wrote the items of stayed with their prices, products and account,
 * and 2 records of 14 went. Read as the run's own, an order a colleague had
 * changed as the resume ran went too, unsaid: the org keeps the last date
 * alone, the run's, which covers theirs.
 *
 * So a part that takes a run up reads how the org dates the records of the
 * parts before it that a write goes to, or under, right before the write and
 * right after its answer, and keeps both in the journal
 * (`ResumeStamps`). A removal follows those dates from the end of the
 * part that created the record ({@link ownLaterWrites}): it takes the record
 * for the run's own when each date found is one the run had left, and the
 * date it has now the last of them. A date the run did not leave is
 * someone's, the user the run writes as included, and the record stays.
 *
 * A change made while a write is on its way is covered by it, and nothing
 * shows it: the seconds of a call, half a minute of a Bulk API job. What the
 * journal does not tell — kept by a version before, a read the org refused,
 * a record the org dated anew far from what was written, or by a call that
 * ended once the run was killed — reads as changed, and is told apart where
 * the run's user is the last to have modified it: the org may alone have.
 */
import type { ForgeFoundAtResume, ForgeStampedAtResume } from '@sandforge/shared';
import * as z from 'zod';
import { readRecordsById, type OrgSession } from '../dataops/RecordRemoval.js';
import { LEFT_AS_SET, STATUS_KEPT } from './ForgeRunStore.js';
import { statusesLanded, type StatusUnanswered } from './statusSent.js';

/** The tag of the line that keeps what a part of 1.93.0 found changed of one object as it began. */
const FOUND_AT_RESUME_TAG = 'h';
/** The tag of the line that keeps how the org dates the records a write is about to go to or under. */
const BEFORE_WRITE_TAG = 'm';
/** The tag of the line that keeps how that write left them. */
const AFTER_WRITE_TAG = 'l';

/** How long after a run lost the answer of a write the org may still date a record by it. */
const LANDS_WITHIN_MS = 60_000;

export const ID_RE = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;
const idSchema = z.string().regex(ID_RE);
const foundSchema = z.tuple([
  z.literal(FOUND_AT_RESUME_TAG),
  z.string().min(1),
  z.string().min(1),
  z.array(z.tuple([idSchema, z.string(), z.string()])),
]);
const keptSchema = z.tuple([z.literal(BEFORE_WRITE_TAG), idSchema]);
const beforeSchema = z.tuple([
  z.literal(BEFORE_WRITE_TAG),
  z.string(),
  z.array(z.tuple([idSchema, z.string(), z.string()])),
  z.string(),
]);
const afterSchema = z.tuple(
  [z.literal(AFTER_WRITE_TAG), z.string(), z.array(z.tuple([idSchema, z.string()]))],
  z.string(),
);

/** A record by its first fifteen characters. */
export const keyOf = (id: string): string => id.slice(0, 15);

/** A date the org gave, as a time; NaN for none. */
const timeOf = (value: unknown): number =>
  typeof value === 'string' ? Date.parse(value) : Number.NaN;

/** A line of a journal, read; nothing for one cut as it was written. */
function parsed(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

/** How the org dates a record: when it was last modified, and by whom. */
export interface Stamp {
  id: string;
  at: string;
  by: string;
}

/**
 * The line a part that keeps those begins with, and the user it writes as: a
 * record it says nothing of after, it did not read.
 */
export function stampsKeptLine(user: string): string {
  return JSON.stringify([BEFORE_WRITE_TAG, user]);
}

/**
 * The line that keeps how the org dates the records the write `write` is about
 * to go to or under, and when it goes, `sentAt`, on this machine's clock: a
 * part killed since ends no earlier, an update having no other line.
 */
export function foundBeforeLine(write: number, found: readonly Stamp[], sentAt: Date): string {
  return JSON.stringify([
    BEFORE_WRITE_TAG,
    String(write),
    found.map(({ id, at, by }) => [id, at, by]),
    sentAt.toISOString(),
  ]);
}

/**
 * The line that keeps the records the write `write` left dated anew.
 * `lostAt` is when its answer was lost, if it was: the org may land it after.
 */
export function leftAfterLine(
  write: number,
  left: ReadonlyArray<Pick<Stamp, 'id' | 'at'>>,
  lostAt?: Date,
): string {
  return JSON.stringify([
    AFTER_WRITE_TAG,
    String(write),
    left.map(({ id, at }) => [id, at]),
    ...(lostAt ? [lostAt.toISOString()] : []),
  ]);
}

/** What a line of a journal of 1.93.0 says a part found changed as it began; nothing for any other line. */
export function foundAtResumeOf(line: string): ForgeFoundAtResume | undefined {
  if (!line.startsWith(`["${FOUND_AT_RESUME_TAG}"`)) return undefined;
  const read = foundSchema.safeParse(parsed(line));
  if (!read.success) return undefined;
  const [, objectApiName, from, changed] = read.data;
  return { objectApiName, from, changed: changed.map(([id, at, by]) => ({ id, at, by })) };
}

// ─── What the journal says of it ─────────────────────────────────────────────

/** Reads, line by line, how the writes of one part found and left the records of the parts before it. */
export class StampsRead {
  /** Key of the user the part wrote as; none of a part that kept nothing. */
  private user?: string;
  private readonly records = new Map<string, ForgeStampedAtResume>();
  /** When the last of those writes went, on the clock of the machine that sent it. */
  lastSentAt?: string;
  /** The records of each write no line says the end of yet. */
  private readonly open = new Map<string, string[]>();

  /** Take `line`; false for one that says nothing of it. */
  take(line: string): boolean {
    if (line.startsWith(`["${BEFORE_WRITE_TAG}"`)) {
      const value = parsed(line);
      const kept = keptSchema.safeParse(value);
      if (kept.success) this.user = keyOf(kept.data[1]);
      const read = beforeSchema.safeParse(value);
      if (read.success) {
        this.before(read.data[1], read.data[2]);
        this.lastSentAt = read.data[3];
      }
      return true;
    }
    if (line.startsWith(`["${AFTER_WRITE_TAG}"`)) {
      const read = afterSchema.safeParse(parsed(line));
      if (read.success) this.after(read.data[1], read.data[2], read.data[3]);
      return true;
    }
    return false;
  }

  private before(write: string, found: ReadonlyArray<[string, string, string]>): void {
    this.open.set(
      write,
      found.map(([id]) => keyOf(id)),
    );
    for (const [id, at, by] of found) {
      const known = this.records.get(keyOf(id));
      if (!known) {
        this.records.set(keyOf(id), { id, from: at, by, to: at, unanswered: true });
      } else if (known.to !== at || (known.to !== known.from && keyOf(by) !== this.user)) {
        // Changed since the last write left it: dated otherwise, or, within
        // the second the org dates to, by someone else.
        this.records.set(keyOf(id), { id, from: known.from, by: known.by });
      } else known.unanswered = true;
    }
  }

  private after(write: string, left: ReadonlyArray<[string, string]>, lostAt?: string): void {
    const at = new Map(left.map(([id, date]) => [keyOf(id), date]));
    for (const key of this.open.get(write) ?? []) {
      const record = this.records.get(key);
      if (!record) continue;
      const moved = at.get(key);
      delete record.unanswered;
      if (record.to === undefined) continue;
      if (moved !== undefined) record.to = moved;
      else if (lostAt !== undefined) record.unanswered = lostAt;
    }
    this.open.delete(write);
  }

  /** What the part says of each such record; undefined for a part of a version that kept none. */
  get stamps(): ForgeStampedAtResume[] | undefined {
    return this.user === undefined ? undefined : [...this.records.values()];
  }
}

/**
 * Reads, line by line, the records one part of a run says it wrote to beyond
 * those it created: a lookup filled in (`["p", id, field]`), a status given
 * back (`["g", object, id]`), and one whose call was never answered
 * (`["k", object, id, "unknown"]`), which may have given it. Unsaid, that one
 * read as someone's change: its order stayed, with its products and account.
 * Not one the part found past Draft (`"past"`), nor one the org refused it as
 * a draft (`STATUS_KEPT`): it wrote nothing to it. An article published reads
 * as a status given back, one whose publication was never answered as one
 * never answered, and one the org refused to publish as one past Draft
 * (`publicationOf`).
 */
export class WroteToRead {
  private readonly said = new Set<string>();
  /** Those whose status the part asked for, by the last word it has of each. */
  private readonly asked = new Set<string>();

  /** Take `line`; false for one that says nothing of it. */
  take(line: string): boolean {
    const tag = /^\["([pgkv])"/.exec(line)?.[1];
    if (tag === undefined) return false;
    const value = parsed(line);
    if (!Array.isArray(value)) return true;
    const id: unknown = tag === 'p' ? value[1] : value[2];
    if (typeof id !== 'string' || !ID_RE.test(id)) return true;
    const how: unknown = value[3];
    // Someone had set the lookup: the part wrote nothing there.
    if (tag === 'p' && how === LEFT_AS_SET) return true;
    const untouched =
      (tag === 'k' && how === 'past') ||
      (tag === 'g' && how === STATUS_KEPT) ||
      (tag === 'v' && how === undefined);
    if (untouched) this.asked.delete(id);
    else if (tag === 'p' || tag === 'g') this.said.add(id);
    else this.asked.add(id);
    return true;
  }

  /** Those records, each once. */
  get ids(): string[] {
    return [...new Set([...this.said, ...this.asked])];
  }
}

// ─── What a removal makes of it ──────────────────────────────────────────────

/** A part of the run after the one that created a record, as a removal reads it, on the org's clock. */
export interface LaterPart {
  /** When it ended, with the leeway a machine's clock is read with. */
  end: number;
  /** When the last write it kept the dates of went, with that leeway, where that is after its end. */
  lastSent?: number;
  /** How far the org's clock runs ahead of the one the part was dated by. */
  aheadMs: number;
  /** Keys of the records of earlier parts its journal says it wrote to. */
  wrote: ReadonlySet<string>;
  /** What it found changed as it began, by record key: a part of 1.93.0. */
  found: ReadonlyMap<string, { at: number; by: string }>;
  /** How its writes found and left them, by record key; absent from a part of a version before. */
  stamps?: ReadonlyMap<string, ForgeStampedAtResume>;
}

/** `found`, by record key. */
export function foundByRecord(
  found: readonly ForgeFoundAtResume[] | undefined,
): Map<string, { at: number; by: string }> {
  return new Map(
    (found ?? []).flatMap(({ changed }) =>
      changed.map(({ id, at, by }) => [keyOf(id), { at: timeOf(at), by: keyOf(by) }] as const),
    ),
  );
}

/** A record modified after the part that created it ended, as the org dates it. */
export interface ModifiedLater {
  id: string;
  modified: number;
  /** When the part that created it ended. */
  ownEnd: number;
  /** Until when the call that created it can have dated it, landed once that part was killed during it. */
  landed?: number;
  /** The parts after that one, the first first. */
  later: readonly LaterPart[];
  /** The statuses the run was giving it back when it was killed, on the org's clock (`statusSent`). */
  statusSent?: readonly StatusUnanswered[];
  /** Whether an update of the run whose answer it never had left it so (`updatesSent`). */
  byUpdate?: boolean;
  /**
   * Whether the change a later part found, dated `at` and made by the user of
   * key `by` as the part that created the record wrote, is someone else's
   * than the run's; not told, it is the run's.
   */
  theirs?: (at: number, by: string) => boolean;
}

/** The dates the run can have left on a record. */
interface LeftByTheRun {
  /** The last date its journal says it left. */
  last: number;
  /** Until when it can have left another, as its user: a write of it never answered, or a call landed late. */
  until: number;
}

/** Whether the run can have dated a record `at`, its user the last to modify it. */
function canHaveLeft(left: LeftByTheRun, at: number): boolean {
  return at === left.last || at <= left.until;
}

/**
 * What the later parts left on `record`; nothing once one found a date the
 * run had not left, and `theirs` when that one is of a change someone made as
 * the part that created it was still writing.
 */
function leftByTheRun(record: ModifiedLater, user: string): LeftByTheRun | 'theirs' | undefined {
  const key = keyOf(record.id);
  let left: LeftByTheRun = { last: Number.NaN, until: record.landed ?? Number.NaN };
  const known = (at: number, by: string): boolean =>
    at <= record.ownEnd || (by === user && canHaveLeft(left, at));
  for (const { end, lastSent, aheadMs, wrote, found, stamps } of record.later) {
    const stamp = stamps?.get(key);
    const seen = stamp ? { at: timeOf(stamp.from), by: keyOf(stamp.by) } : found.get(key);
    if (seen && seen.at <= record.ownEnd && record.theirs?.(seen.at, seen.by)) return 'theirs';
    if (seen && !known(seen.at, seen.by)) return undefined;
    if (stamp) {
      if (stamp.to === undefined) return undefined;
      const { unanswered } = stamp;
      left = {
        last: timeOf(stamp.to),
        until:
          unanswered === undefined
            ? Number.NaN
            : unanswered === true
              ? (lastSent ?? end)
              : timeOf(unanswered) + aheadMs + LANDS_WITHIN_MS,
      };
    } else if (!stamps && wrote.has(key)) {
      // A version before read no date as it wrote: its own word, until it ended.
      left = { last: seen?.at ?? left.last, until: end };
    }
  }
  return left;
}

/** Of records modified after the part that created them ended, by key, what their dates tell. */
export interface LaterWrites {
  /** Those a later part of the run dated so. */
  own: Set<string>;
  /**
   * Of the others, those the run's user was the last to modify: by hand, or
   * by the org alone, for a call that landed once the run was killed or an
   * automation that went on after its answer. Nothing tells which.
   */
  redated: Set<string>;
  /** Those someone else had changed while the part that created them was still writing. */
  changedBefore: Set<string>;
}

/**
 * Of `records`, of one object, each modified after the part that created it
 * ended, those a later part of the run dated so. Any other changed since the
 * run: by a person, or by nobody the journal can name.
 *
 * @param user - The user the run wrote as, the last to modify what it left:
 *   without it, nothing tells a record is not someone's.
 */
export async function ownLaterWrites(
  org: Pick<OrgSession, 'query'>,
  objectApiName: string,
  records: readonly ModifiedLater[],
  user: string | undefined,
): Promise<LaterWrites> {
  const writes: LaterWrites = { own: new Set(), redated: new Set(), changedBefore: new Set() };
  if (user === undefined || records.length === 0) return writes;
  const runUser = keyOf(user);
  const dated = new Set<string>();
  /** Those no date of the run's covers, and nobody was seen to change, it was giving a status. */
  const sent: Array<{ id: string; statusSent: readonly StatusUnanswered[] }> = [];
  for (const record of records) {
    const left = leftByTheRun(record, runUser);
    if (left === 'theirs') writes.changedBefore.add(keyOf(record.id));
    else if (left && (record.byUpdate || canHaveLeft(left, record.modified))) {
      dated.add(keyOf(record.id));
    } else if (left && record.statusSent)
      sent.push({ id: record.id, statusSent: record.statusSent });
  }
  for (const key of await statusesLanded(org, objectApiName, sent, runUser)) dated.add(key);
  try {
    // The org dates to the second: someone else's change in the same one
    // shows by its user alone.
    const ids = records.map(({ id }) => id);
    for (const row of await readRecordsById(org, objectApiName, ['LastModifiedById'], ids)) {
      const { Id, LastModifiedById } = row;
      if (typeof Id !== 'string' || typeof LastModifiedById !== 'string') continue;
      if (keyOf(LastModifiedById) !== runUser) continue;
      const key = keyOf(Id);
      if (writes.changedBefore.has(key)) continue;
      (dated.has(key) ? writes.own : writes.redated).add(key);
    }
  } catch {
    // Unread, a record is kept as changed since the run.
  }
  return writes;
}

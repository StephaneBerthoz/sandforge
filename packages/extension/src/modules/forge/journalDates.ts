/**
 * When the target dated the writes of a run its journal alone dates: read
 * from the records the journal names (`JournalWriteBounds`), by the target's
 * own clock. See `ForgeRunJournal.writtenBetween`.
 */

import type {
  ForgeLastModified,
  ForgeStatusSent,
  ForgeUpdateSent,
  ForgeWrittenBetween,
} from '@sandforge/shared';
import type { Connection } from 'jsforce';

import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { orgAheadOf } from '../seed/seedRunSweep.js';
import { aheadAt, type ClockReading } from '../sync/clockReadings.js';
import { LATE_BY_MS } from './lateLanding.js';

/**
 * What dating a run from its journal reads of the org it wrote to. Its clock
 * is read only where the machine's cannot stand for it; without one, the
 * two are taken to agree.
 */
export type JournalDatesTarget = Pick<Connection, 'query'> & {
  soap?: Pick<Connection['soap'], 'getServerTimestamp'>;
  /** Whether it answers the records of its recycle bin too, whose system stamp is that of their delete. */
  deletedToo?: true;
};

/** How many objects a run whose first or last record its target shows no more is dated by at most. */
export const OBJECTS_DATED = 5;

/**
 * How long past the journal's last line, on the clock of the machine that
 * wrote it, the last write a run dated from its journal ends at may be: a
 * record written to since — edited by hand, a day later — does not stretch
 * the run's window to that day.
 */
export const JOURNAL_LAST_WRITE_SLACK_MS = 10 * 60_000;

/** A record a journal names. */
export interface JournalRecord {
  objectApiName: string;
  id: string;
}

/** A record its run created, with when the part that did began, on the clock of the machine that ran it. */
export interface JournalCreated extends JournalRecord {
  since?: string;
  /** Found in the target since the run had stopped, by a call it had no answer to. */
  found?: true;
}

/**
 * What a journal's lines say of when its run wrote, or of one of its parts
 * alone when asked of one: see `ForgeRunJournal.writeBoundsAt`.
 */
export interface JournalWriteBounds {
  first?: JournalCreated;
  lastCreated?: JournalCreated;
  /** The objects of the records so found. */
  foundOf?: string[];
  /**
   * The first record it created of each object, the first first, and the last
   * of each, the last first, of {@link OBJECTS_DATED} objects at most: what
   * dates its window once the target shows its first or its last no more.
   */
  ofEach?: { first: JournalCreated[]; last: JournalCreated[] };
  /** The last records it wrote to since they were created, the last first. */
  lastUpdated?: JournalRecord[];
  /** The last articles it sent to be published after those, whose answer no line says. */
  publishing?: JournalRecord[];
  /** The user the run wrote as, where its head names one. */
  runUserId?: string;
  /** The latest time its lines hold, on the clock of the machine that wrote them. */
  lastAt?: string;
  /** Of a part, when the part after it began, on that clock. */
  nextAt?: string;
  /**
   * When it stopped writing, on that clock: when it ended, or its last call
   * went. The end a window writes for a run it finds interrupted is not the
   * run's.
   */
  stoppedAt?: string;
  /**
   * When the last Bulk API job of it that wrote after its sender had stopped
   * ended, as the org dated it (`jobEndedLine`).
   */
  jobEnded?: string;
  /**
   * When the calls that write records went, on the clock of the machine that
   * wrote the journal: the first, and the latest time a line holds since.
   * What dates a run that created no record.
   */
  calls?: { at: string; lastAt: string };
  /**
   * How far the target's clock stood ahead of the one that wrote it, each
   * time a part read it (`journalClock`): what moves its times onto the
   * target's. Absent from a journal kept before: the gap now stands for it.
   */
  clock?: ClockReading[];
  /**
   * Who was the last to modify the records of each part as it ended, where
   * it kept that (`changedWhileWriting`).
   */
  lastModified?: ForgeLastModified[];
  /** The records someone changed while a call of it waited to go again (`journalChanges`). */
  changedAsItWrote?: string[];
  /** The statuses it was giving back as it was killed, or whose answer was lost (`statusSent`). */
  statusesSent?: ForgeStatusSent[];
  /** The updates of records no line says the answer of (`updatesSent`). */
  updatesSent?: ForgeUpdateSent[];
}

/** When a record was created by the run, and whether its system stamp says it. */
interface CreatedOn {
  at: number;
  byStamp: boolean;
}

/**
 * The span of the writes the bounds name, as the target dates them: from when
 * the first record was created to when the last was, or the last one written
 * to since was, an article sent to be published among them. None when it does
 * not hold both.
 *
 * @param scope - `'part'`: the span of what was created alone, which a
 *   verification counts the run's user's records in.
 */
export async function datedByTarget(
  bounds: JournalWriteBounds,
  target: JournalDatesTarget,
  scope: 'run' | 'part',
): Promise<ForgeWrittenBetween | undefined> {
  const { first, lastCreated } = bounds;
  if (!first || !lastCreated) return undefined;
  const dates = new DatesRead(target, bounds);
  const begun = await dates.createdOn(first);
  const ended = begun && (await dates.createdOn(lastCreated, begun));
  if (!begun || !ended) return undefined;
  let to = ended.at;
  // A stamp is of the last save of a record, the second pass's among them: the
  // run began no later than its first call went, nor than its last record.
  const from = begun.byStamp
    ? Math.min(begun.at, to, (await dates.onItsClock(bounds.calls?.at)) ?? to)
    : begun.at;
  if (to < from) return undefined;
  if (scope === 'run') to = Math.max(to, await dates.lastUpdate());
  // A Bulk API job the run closed went on to its end after the run had
  // stopped, its records dated as it wrote them: the run's writes end with
  // the job, as the org dated its end (`jobEndedLine`). Ended at its last
  // line, a removal kept as changed since the run the 2 520 cases such a
  // job wrote, live.
  const jobEnded = epochOf(bounds.jobEnded);
  if (jobEnded > to) to = jobEnded;
  const landed = Math.max(jobEnded || 0, lastCreated.found ? ended.at : 0);
  const landedLate = scope === 'run' && (await dates.landedLate(landed)) ? bounds.foundOf : [];
  return {
    first: new Date(from).toISOString(),
    last: new Date(to).toISOString(),
    ...(scope === 'run' && bounds.stoppedAt ? dates.stopped(bounds.stoppedAt) : {}),
    ...(landedLate?.length ? { landedLate } : {}),
    ...(scope === 'run' && bounds.lastModified ? { lastModified: bounds.lastModified } : {}),
    ...(scope === 'run' && bounds.changedAsItWrote
      ? { changedAsItWrote: bounds.changedAsItWrote }
      : {}),
    ...(scope === 'run' && bounds.statusesSent ? { statusesSent: bounds.statusesSent } : {}),
    ...(scope === 'run' && bounds.updatesSent ? { updatesSent: bounds.updatesSent } : {}),
  };
}

/**
 * The window a sweep looks in, of a run whose first or last record the target
 * shows no more: from the first record it still dates to the last one, the
 * first and the last of each object, and to when the run's calls went, moved
 * onto the target's clock. A feed item deleted is in no read, the recycle bin
 * included: a clone that ended with one was swept once, and refused its second
 * sweep for want of a window. None when neither says both.
 *
 * No removal is dated so: a window that ends after the run's last write, by
 * the drift of one clock from the other, would take what someone changed
 * right after it.
 */
export async function windowStillTold(
  bounds: JournalWriteBounds,
  target: JournalDatesTarget,
): Promise<ForgeWrittenBetween | undefined> {
  const dates = new DatesRead(target, bounds);
  const firstDated = async (records: readonly JournalCreated[], after?: CreatedOn) => {
    for (const record of records) {
      const on = await dates.createdOn(record, after);
      if (on) return on;
    }
    return undefined;
  };
  const begun = await firstDated(bounds.ofEach?.first ?? []);
  const ended = await firstDated(bounds.ofEach?.last ?? [], begun);
  const called = await dates.onItsClock(bounds.calls?.at);
  const stopped = await dates.onItsClock(bounds.stoppedAt);
  const from = Math.min(begun?.at ?? Number.POSITIVE_INFINITY, called ?? Number.POSITIVE_INFINITY);
  const to = Math.max(ended?.at ?? Number.NEGATIVE_INFINITY, stopped ?? Number.NEGATIVE_INFINITY);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return undefined;
  return { first: new Date(from).toISOString(), last: new Date(to).toISOString() };
}

/** The dates of a run's records, read from its target one at a time, and what they are held to. */
class DatesRead {
  /** How far the target's clock runs ahead now, once read: undefined where it cannot be. */
  private aheadRead: Promise<number | undefined> | undefined;

  constructor(
    private readonly target: JournalDatesTarget,
    private readonly bounds: JournalWriteBounds,
  ) {}

  /**
   * Whether a write of the run may be dated so: no later than its journal's
   * last line allows, nor than when the next part began, for one part.
   */
  private async mayBeItsWrite(at: number): Promise<boolean> {
    const lastAt = epochOf(this.bounds.lastAt);
    const nextAt = epochOf(this.bounds.nextAt);
    if (nextAt <= lastAt + JOURNAL_LAST_WRITE_SLACK_MS) {
      return at <= nextAt + (await this.ahead(nextAt));
    }
    if (!(at > lastAt + JOURNAL_LAST_WRITE_SLACK_MS)) return true;
    return at <= lastAt + JOURNAL_LAST_WRITE_SLACK_MS + Math.max(0, await this.ahead(lastAt));
  }

  /**
   * When the run last wrote to a record since it created it, as the target
   * dates that record; before all time when none tells it. A record written
   * to after that dates no write of the run: the one it wrote to before does.
   * An article whose publication was never answered may not have been written
   * to: each of those is read, and the latest stands.
   */
  async lastUpdate(): Promise<number> {
    let last = Number.NEGATIVE_INFINITY;
    for (const record of this.bounds.lastUpdated ?? []) {
      last = await this.updateOf(record);
      if (Number.isFinite(last)) break;
    }
    for (const record of this.bounds.publishing ?? []) {
      last = Math.max(last, await this.updateOf(record));
    }
    return last;
  }

  /** When a record was last written to, where the run may have; before all time otherwise. */
  private async updateOf(record: JournalRecord): Promise<number> {
    const at = await this.dateOf(record, 'LastModifiedDate');
    return at !== undefined && (await this.mayBeItsWrite(at)) ? at : Number.NEGATIVE_INFINITY;
  }

  /** A record's system stamp; undefined for one deleted, whose stamp is of its delete. */
  private async stampOf(record: JournalRecord): Promise<number | undefined> {
    if (!this.target.deletedToo) return this.dateOf(record, 'SystemModstamp');
    const row = await this.fieldsOf(record, ['SystemModstamp', 'IsDeleted']);
    const stamp = epochOf(row?.['SystemModstamp']);
    return row?.['IsDeleted'] === false && Number.isFinite(stamp) ? stamp : undefined;
  }

  /** A date of a record, or undefined when the target does not answer one. */
  private async dateOf(
    record: JournalRecord,
    field: 'CreatedDate' | 'LastModifiedDate' | 'SystemModstamp',
  ): Promise<number | undefined> {
    const date = epochOf((await this.fieldsOf(record, [field]))?.[field]);
    return Number.isFinite(date) ? date : undefined;
  }

  /**
   * When the run created a record. One whose creation date is older than the
   * part that created it, or, of its last, than its first, keeps the date
   * the run copied from its source, the target letting the run's user set it:
   * it is dated by its system stamp, which no one sets, as the run dates such
   * an object itself (`ForgeExecutor.readWrittenBetween`). The feed items a
   * clone wrote last kept their source's dates: its window ended before it
   * began, and the sweep of a run cut short and taken up, removed by its
   * journal, was refused for want of one. Every record it created keeping
   * them, the window was their source's, years before the run, and its
   * removal took nothing.
   *
   * A stamp that cannot be read, or past the journal's end, dates nothing;
   * nor does one of a record someone else changed since.
   */
  async createdOn(record: JournalCreated, first?: CreatedOn): Promise<CreatedOn | undefined> {
    const created = await this.dateOf(record, 'CreatedDate');
    if (created === undefined) return undefined;
    // Its own date cannot come before the first record's, where that one is its own too.
    const after = first && !first.byStamp ? first.at : Number.NEGATIVE_INFINITY;
    let since = epochOf(record.since) - JOURNAL_LAST_WRITE_SLACK_MS;
    // A machine whose clock runs ahead of the target's dates its part late.
    if (created < since) since += Math.min(0, await this.ahead(epochOf(record.since)));
    if (!(created < since) && created >= after) return { at: created, byStamp: false };
    const stamp = await this.stampOf(record);
    if (stamp === undefined || stamp < Math.max(created, after)) return undefined;
    if (!(await this.mayBeItsWrite(stamp))) return undefined;
    if (first && (await this.changedByAnother(record, since))) return undefined;
    return { at: stamp, byStamp: true };
  }

  /** Whether a call or a job that ended at `landed`, on the target's clock, went on past when the run stopped. */
  async landedLate(landed: number): Promise<boolean> {
    if (!(landed > 0) || this.bounds.stoppedAt === undefined) return false;
    const stoppedAt = epochOf(this.bounds.stoppedAt);
    return landed > stoppedAt + (await this.ahead(stoppedAt)) + LATE_BY_MS;
  }

  /** When the run stopped, on the clock that wrote its journal, with the gap the journal kept then. */
  stopped(stoppedAt: string): Pick<ForgeWrittenBetween, 'stoppedAt' | 'stoppedAheadMs'> {
    const stoppedAheadMs = aheadAt(this.bounds.clock, stoppedAt);
    return { stoppedAt, ...(stoppedAheadMs === undefined ? {} : { stoppedAheadMs }) };
  }

  /** A time of the journal, on the target's clock; undefined where that cannot be read. */
  async onItsClock(time: string | undefined): Promise<number | undefined> {
    const at = epochOf(time);
    if (!Number.isFinite(at)) return undefined;
    const ahead = await this.aheadOf(at);
    return ahead === undefined ? undefined : at + ahead;
  }

  /**
   * Whether someone other than the run's user modified the record since the
   * run created it: its last modification is then no copy of its source's,
   * and its author is the one the target says.
   */
  private async changedByAnother(record: JournalRecord, since: number): Promise<boolean> {
    const { runUserId } = this.bounds;
    if (runUserId === undefined) return false;
    const row = await this.fieldsOf(record, ['LastModifiedDate', 'LastModifiedById']);
    const by = row?.['LastModifiedById'];
    return (
      epochOf(row?.['LastModifiedDate']) >= since &&
      typeof by === 'string' &&
      by.slice(0, 15) !== runUserId.slice(0, 15)
    );
  }

  private async ahead(at: number): Promise<number> {
    return (await this.aheadOf(at)) ?? 0;
  }

  /** How far the target's clock stood ahead at `at`, as the journal kept it; as it stands now where it kept none. */
  private async aheadOf(at: number): Promise<number | undefined> {
    const kept = aheadAt(this.bounds.clock, at);
    if (kept !== undefined) return kept;
    const { soap } = this.target;
    this.aheadRead ??= soap
      ? orgAheadOf({
          at: this.bounds.calls?.at ?? '',
          serverTime: async () => (await soap.getServerTimestamp()).timestamp,
        })
      : Promise.resolve(undefined);
    return this.aheadRead;
  }

  private async fieldsOf(
    { objectApiName, id }: JournalRecord,
    fields: readonly string[],
  ): Promise<Record<string, unknown> | undefined> {
    try {
      const answer = await this.target.query<Record<string, unknown>>(
        `SELECT ${fields.join(', ')} FROM ${assertSoqlIdentifier(objectApiName)} WHERE Id = '${id}'`,
      );
      return answer.records[0];
    } catch {
      return undefined;
    }
  }
}

/** A date as a number, or NaN where there is none that reads. */
function epochOf(value: unknown): number {
  return typeof value === 'string' ? Date.parse(value) : Number.NaN;
}

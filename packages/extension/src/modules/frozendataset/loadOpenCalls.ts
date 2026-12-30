/**
 * The calls of a Frozen load no answer came for, as its journal tells them
 * line by line, and as its mapping keeps them once the load is over.
 *
 * A load names a call before it goes, and what it created as it answers. One
 * call alone was held: the last one said, cleared by the next answer. A REST
 * call that broke once it was out — a connection reset, a timeout — is
 * answered all the same, its rows refused, and was written down as a call that
 * created nothing: the org may have held two hundred records of it that no
 * file named, and the next load wrote them a second time. And a Bulk API job
 * whose state could not be read ended its load, whose mapping then took the
 * place of the journal, the job named nowhere while the org ran on with it.
 *
 * So each such call stays with its load, beside the one the load was killed
 * during, until something settles it: the job read back by its id, a sweep
 * that finds nothing of the call left in its window, or the person's word.
 */

import { SF_LIMITS, type ForgeWrittenBetween } from '@sandforge/shared';

import { aheadAt, type ClockReading } from '../sync/clockReadings.js';

/**
 * What settled a call no answer came for: a sweep, or its listing, that
 * looked through the call's window on its object and found nothing of it
 * there; the person, who accepted it when nothing of the load was left in the
 * org to date that window (`--accept-unread-call`), or when the org could no
 * longer be asked about its job (`--accept-unread-job`); or the Bulk API job
 * itself, read back by its id.
 */
export type LoadCallSettledBy = 'sweep' | 'sweep-list' | 'accepted' | 'job';

/**
 * A call a load's journal names with no answer after it: written down before
 * it went. The target took up to `rows` records of it, whose ids never came
 * back.
 */
export interface JournalCall {
  objectApiName: string;
  rows: number;
  /** When it went, on this machine's clock: a call tried again, the last time it was said. */
  at: string;
  /** The Bulk API job it is, by the id the org gave it: read back by it once it has ended. */
  job?: string;
  /** Set for a REST call that broke once it was out: its load went on, or ended, after it. */
  broke?: true;
  /**
   * Set for a call of a journal that names each Bulk API job by its id before
   * the job is closed: a call with no `job` is then a REST call. Absent from a
   * journal written before, where a call of many rows may have been a job
   * (`mayBeAJob`).
   */
  jobsNamed?: true;
  /**
   * Once a sweep, its listing, its job or the person settled it: what did, and
   * when. A call settled is no call `stoppedCalls` names; it stays with its
   * load, which it dates.
   */
  settlement?: { by: LoadCallSettledBy; settledAt: string };
}

/** The calls of a load no answer came for: the one it was killed during, and every other. */
export interface CallsUnanswered {
  inFlight?: JournalCall;
  unanswered?: JournalCall[];
}

/**
 * What dates the calls of a load that names no record it created — taken back
 * since, or stopped as its first call went: the dates the org gave its
 * records, kept with the load once they were read (`sweepWindow`), and how far
 * the org's clock stood ahead of this machine's as the load wrote, read before
 * its first call went. Either sets a call's window with nothing left in the org
 * or its recycle bin.
 */
export interface CallDating {
  /** The first and last date the org gave the records the load had created. */
  window?: ForgeWrittenBetween;
  clock?: readonly ClockReading[];
}

/** What of `load` dates its calls whatever became of its records ({@link CallDating}), or undefined. */
export function callDatingOf(load: {
  writtenBetween?: ForgeWrittenBetween;
  sweepWindow?: ForgeWrittenBetween;
  clock?: readonly ClockReading[];
}): CallDating | undefined {
  const window = load.writtenBetween ?? load.sweepWindow;
  const clock = aheadAt(load.clock, 0) === undefined ? undefined : load.clock;
  return window || clock
    ? { ...(window ? { window } : {}), ...(clock ? { clock } : {}) }
    : undefined;
}

/** Whether `call` is the call a line names: its object, and the same instant. */
export function isCall(
  call: Pick<JournalCall, 'objectApiName' | 'at'>,
  object: string,
  at: string,
): boolean {
  return call.objectApiName === object && Date.parse(call.at) === Date.parse(at);
}

/** What a line names a call by, its object and the instant it went: equal where {@link isCall} says so. */
const callKey = (object: string, at: string): string => `${object} ${Date.parse(at)}`;

/** Every call of the load no answer came for, settled or not: the one it was killed during first. */
export function callsUnansweredOf(load: CallsUnanswered): JournalCall[] {
  return [...(load.inFlight ? [load.inFlight] : []), ...(load.unanswered ?? [])];
}

/** Those of them that nothing settled. */
export function callsOpenOf(load: CallsUnanswered): JournalCall[] {
  return callsUnansweredOf(load).filter((call) => call.settlement === undefined);
}

/**
 * `load` with the call of `object` that went at `at` settled, or undefined
 * when it holds no such call open.
 */
export function withCallSettled<T extends CallsUnanswered>(
  load: T,
  call: Pick<JournalCall, 'objectApiName' | 'at'>,
  settlement: NonNullable<JournalCall['settlement']>,
): T | undefined {
  const names = (one: JournalCall): boolean =>
    one.settlement === undefined && isCall(one, call.objectApiName, call.at);
  if (load.inFlight && names(load.inFlight)) {
    return { ...load, inFlight: { ...load.inFlight, settlement } };
  }
  const calls = load.unanswered ?? [];
  const at = calls.findIndex(names);
  if (at < 0) return undefined;
  return {
    ...load,
    unanswered: calls.map((one, index) => (index === at ? { ...one, settlement } : one)),
  };
}

/**
 * Whether a call the journal of a stopped load ends on is a Bulk API job the
 * org never processed. A journal that names each job names it before it is
 * closed, and the org writes nothing of a job until then: a call of more rows
 * than a REST call carries, with no job named after it, wrote nothing.
 */
function neverClosed(call: JournalCall): boolean {
  return (
    call.jobsNamed === true &&
    call.job === undefined &&
    call.broke === undefined &&
    call.rows > SF_LIMITS.REST_API_BATCH_SIZE
  );
}

/**
 * The calls of one load, told in the order its journal takes them — by the
 * load as it writes, and by the journal read back.
 */
export class LoadCallsTold {
  private underWay: JournalCall | undefined;
  /** The calls left behind, in the order they were, those whose job answered since gone. */
  private readonly left = new Set<JournalCall>();
  /**
   * The same by what a line names them by, a call by {@link callKey} and a job
   * by its id: looked for among all of them, a journal of thousands of calls
   * that broke took minutes to read back.
   */
  private readonly leftBy = new Map<string, JournalCall[]>();
  /** When the first call went; undefined until one was said. */
  firstSentAt: string | undefined;

  /** @param jobsNamed - Whether the journal names each Bulk API job by its id (its head says so). */
  constructor(private readonly jobsNamed: boolean) {}

  /**
   * A call is about to go, or goes again; or, given `job`, the call said just
   * before is that Bulk API job. A job no answer came for before the next call
   * stays: the org runs it on to its end.
   */
  sending(objectApiName: string, rows: number, at: string, job?: string): void {
    if (this.underWay?.job !== undefined && this.underWay.job !== job) this.leave(this.underWay);
    this.firstSentAt ??= at;
    this.underWay = {
      objectApiName,
      rows,
      at,
      ...(job !== undefined ? { job } : {}),
      ...(this.jobsNamed ? { jobsNamed: true as const } : {}),
    };
  }

  /** The REST call said last broke once it was out: it stays, whatever the load does next. */
  broke(objectApiName: string, rows: number, at: string): void {
    if (this.underWay && isCall(this.underWay, objectApiName, at)) this.underWay = undefined;
    // Two calls of one object that went in the same millisecond, and broke:
    // named as one, of the rows of both.
    const same = this.leftNamed(callKey(objectApiName, at)).find((call) => call.broke === true);
    if (same) same.rows += rows;
    else this.leave({ objectApiName, rows, at, broke: true, jobsNamed: true });
  }

  /** The call said last answered. */
  answered(): void {
    this.underWay = undefined;
  }

  /** The job `id` answered, whenever it was said: read back by its id since. */
  jobAnswered(id: string): void {
    if (this.underWay?.job === id) this.underWay = undefined;
    const [answered] = this.leftNamed(id);
    if (answered) this.left.delete(answered);
  }

  /** The call said last does not go: the sas could not take its line, and a job is aborted for it. */
  notSent(): void {
    this.underWay = undefined;
  }

  /** The call of `objectApiName` that went at `at` is settled. */
  settled(
    objectApiName: string,
    at: string,
    settlement: NonNullable<JournalCall['settlement']>,
  ): void {
    const open = [
      ...(this.underWay && isCall(this.underWay, objectApiName, at) ? [this.underWay] : []),
      ...this.leftNamed(callKey(objectApiName, at)),
    ].find((call) => call.settlement === undefined);
    if (open) open.settlement = settlement;
  }

  /** Keep `call` among those left behind. */
  private leave(call: JournalCall): void {
    this.left.add(call);
    for (const key of [callKey(call.objectApiName, call.at), call.job]) {
      if (key === undefined) continue;
      const named = this.leftBy.get(key);
      if (named) named.push(call);
      else this.leftBy.set(key, [call]);
    }
  }

  /** The calls left behind that `key` names, in their order. */
  private leftNamed(key: string): JournalCall[] {
    return (this.leftBy.get(key) ?? []).filter((call) => this.left.has(call));
  }

  /** Whether the last call said is waiting for its answer. */
  get awaiting(): boolean {
    return this.underWay !== undefined;
  }

  /** The call said last, as its line named it: what a call that broke was. */
  get last(): JournalCall | undefined {
    return this.underWay;
  }

  /** What a journal read back leaves unanswered: its load was killed during the last call said. */
  ofAStoppedLoad(): CallsUnanswered {
    const inFlight = this.underWay && !neverClosed(this.underWay) ? this.underWay : undefined;
    return {
      ...(inFlight ? { inFlight } : {}),
      ...(this.left.size > 0 ? { unanswered: [...this.left] } : {}),
    };
  }

  /**
   * What a load that ended, or failed, leaves unanswered. Its last call said,
   * when nothing answered it, is a Bulk API job: a REST call is always
   * answered, or said broken. A job the org opened may have written; one it
   * never opened wrote nothing.
   */
  ofAnEndedLoad(): CallsUnanswered {
    const calls = [...this.left, ...(this.underWay?.job !== undefined ? [this.underWay] : [])];
    return calls.length > 0 ? { unanswered: calls } : {};
  }
}

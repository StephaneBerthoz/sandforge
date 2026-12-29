/**
 * What a masking in slices may still send of the requests it was given, and
 * the words it stops with when a step does not fit in them.
 *
 * The bound holds every request of the command, from the connection on
 * (`requestTally.ts`), what the run owes the org as it ends among them: the
 * mute it took given back, what its duplicate rules wrote read. A step begins
 * only when it fits with those in what is left. A bound that leaves no room
 * for the first is refused before anything is written, with the number that
 * does: a run that read the org for forty requests and masked nothing left
 * its caller to guess it.
 */

import type { SforceLimitInfo } from '../../../core/common/sforceLimitParser.js';
import type { RequestTally } from '../../../core/connection/requestTally.js';
import type { ToLastCheck } from './retries.js';
import { sliceRequests } from './slicePlan.js';

/**
 * The share of the org's daily API requests past which a masking run makes no
 * further call: the line `checkApiLimits` logs as critical. A run writes back
 * every row of every object, two hundred a call, so an object of a few hundred
 * thousand rows takes thousands of calls. Left to run on, it would use the last
 * of the org's allowance, and every integration of the org would be refused
 * with it until the requests of the last 24 hours age out.
 */
export const MASKING_API_STOP_PERCENT = 95;

/** The reads of what the duplicate rules wrote for the records written: the items, and their sets. */
export const RULES_READS = 2;

/** Why a run in slices stopped before its last. */
export interface SliceStop {
  code?: string;
  message: string;
  /** What the panel's words of its code hold. */
  params?: Record<string, string | number>;
  /** Set when its bound, or the org's day, stopped it: what it used of it, in words. */
  budget?: string;
  /**
   * Set when its slices were gone through, and the last check alone is left:
   * the requests of a resume that makes it, about.
   */
  lastCheck?: number;
}

/** What a run may still send. */
export class RequestRoom {
  /** What giving back the mute it holds sends; nothing when it holds none. */
  mute = 0;
  /** What reading what its duplicate rules wrote for the records written so far sends. */
  rules: () => number = () => 0;
  private readingRules = false;

  constructor(
    private readonly tally: RequestTally,
    /** The most requests the run was given; undefined when it was given no bound. */
    readonly most: number | undefined,
  ) {
    tally.holdTo(most, () => this.owed());
  }

  /** The requests sent so far. */
  sent(): number {
    return this.tally.sent();
  }

  /** What the run sends as it ends, whatever ends it. */
  owed(): number {
    return this.mute + (this.readingRules ? 0 : this.rules());
  }

  /** Whether `more` requests, and those the run owes, stay within its bound. */
  has(more: number): boolean {
    return this.most === undefined || this.sent() + more + this.owed() <= this.most;
  }

  /** Run the read of what the duplicate rules wrote, on the requests kept for it. */
  async forRules<T>(read: () => Promise<T>): Promise<T> {
    this.readingRules = true;
    try {
      return await read();
    } finally {
      this.readingRules = false;
    }
  }

  /** Give back the mute the run holds, on the requests kept for it. */
  async forMute<T>(giveBack: () => Promise<T>): Promise<T> {
    const answer = await this.tally.owed(giveBack);
    this.mute = 0;
    return answer;
  }

  /** The run has ended: what is sent after it is no longer held. */
  close(): void {
    this.tally.holdTo(undefined);
  }
}

/** How a run names its bound, where it is said. */
function boundWords(most: number, onPage: boolean): string {
  return `the ${most} of ${onPage ? 'the requests it was given' : '--max-requests'}`;
}

/**
 * Why a run stops before its next step, which does not fit in what is left of
 * its bound.
 *
 * @param step.estimate - What the step takes, and what the run owes after it, about.
 * @param step.inSlice - Set when the run stops inside a slice, some of its records masked.
 */
export function pastBound(step: {
  sent: number;
  estimate: number;
  most: number;
  onPage: boolean;
  inSlice?: boolean;
}): SliceStop {
  const { sent, estimate, most, onPage, inSlice } = step;
  return {
    budget: `the run sent ${sent} request(s) of ${boundWords(most, onPage)}`,
    message:
      `Stopped ${inSlice ? 'in a slice' : 'between slices'}: the run sent ${sent} request(s), ` +
      `and ${inSlice ? 'its next records take' : 'the next slice takes'} about ${estimate} more, ` +
      `past ${boundWords(most, onPage)}.`,
  };
}

/**
 * Whether the next step of a run would take it past its bound of requests, or
 * the org past the share of its day the run leaves to its integrations: said,
 * and the run stops between two slices.
 *
 * @param usage - What the org says it used of its day, when it did.
 */
export function sliceBudgetStop(
  room: RequestRoom,
  usage: SforceLimitInfo | undefined,
  estimate: number,
  onPage: boolean,
): SliceStop | undefined {
  if (room.most !== undefined && !room.has(estimate)) {
    const { most } = room;
    return pastBound({ sent: room.sent(), estimate: estimate + room.owed(), most, onPage });
  }
  if (
    usage &&
    usage.apiLimit > 0 &&
    ((usage.apiUsage + estimate) / usage.apiLimit) * 100 >= MASKING_API_STOP_PERCENT
  ) {
    const used = `the org used ${usage.apiUsage} of its ${usage.apiLimit} daily API requests`;
    return {
      budget: used,
      message:
        `Stopped between slices: ${used}, and the next slice takes about ${estimate} more, ` +
        `past the ${MASKING_API_STOP_PERCENT}% the run leaves the org's integrations below.`,
    };
  }
  return undefined;
}

/**
 * What a run that stopped says when its slices went through every record it
 * counted: what is left is the check of the records created while it went. It
 * said a slice was left, over 382 records of 382 masked. A record the org
 * refused is gone through too, and a resume sends it again before the check,
 * as it deletes the field history a run left: both are among its requests.
 *
 * @param check.why - What it used of its bound, or of the org's day.
 * @param check.resume - How the run goes on, as its line or its page says it.
 * @param left - What is left, and what its resume sends (`toLastCheck`).
 */
export function lastCheckLeft(
  check: { why: string; resume: string },
  left: ToLastCheck,
): SliceStop {
  const { why, resume } = check;
  const { requests, refused, historyOf, inAll } = left;
  const first = [
    ...(refused > 0 ? [`sends the ${refused} record(s) refused again`] : []),
    ...(historyOf > 0 ? [`deletes the field history of ${historyOf} record(s) not reached`] : []),
  ];
  return {
    budget: why,
    lastCheck: inAll,
    message:
      'Every record the run counted is in a slice it went through' +
      (refused > 0 ? `, ${refused} of them refused by the org` : '') +
      '. One check is left, of the records created while it went, which no slice holds: ' +
      `${why}, and the check takes about ${requests} more. ` +
      `${resume[0].toUpperCase()}${resume.slice(1)} ` +
      (first.length > 0 ? `${first.join(', ')}, then makes it` : 'makes it') +
      `, in about ${inAll} request(s), what it reads first among them.`,
  };
}

/** What a command sends whatever it masks, before it writes: the org loaded, connected and typed, its limits, what it runs. */
const READS_OF_A_RUN = 28;
/** And of each object: its describe, those of who its records are about, its counts, its field history. */
const READS_OF_AN_OBJECT = 7;

/**
 * About the requests a run has sent once its first slice is masked, when the
 * bound cut its reads and no more is known of it: enough, not the least.
 *
 * @param objects - The objects counted so far.
 */
export function aboutFirstSlice(
  objects: ReadonlyArray<{ total: number }>,
  size: number,
  pageSize: number,
): number {
  const rows = objects.find(({ total }) => total > 0)?.total ?? size;
  const slice = sliceRequests(Math.min(size, rows), pageSize, {
    masking: true,
    duplicateRule: true,
    peopleReads: 2,
  });
  return READS_OF_A_RUN + READS_OF_AN_OBJECT * Math.max(1, objects.length) + slice;
}

/**
 * Why a run is refused before its first write: its bound does not reach the
 * end of its first slice.
 *
 * @param bound.needed - The requests that do.
 * @param bound.cut - Set when the reads before it did not all fit: the number is then about.
 * @param bound.resumes - Whether the run resumes a set: what it masks first is a slice left.
 */
export function boundTooLowMessage(bound: {
  most: number;
  needed: number;
  cut: boolean;
  resumes: boolean;
  onPage: boolean;
}): string {
  const { most, needed, cut, resumes, onPage } = bound;
  return (
    `${onPage ? `The ${most} requests the run was given` : `--max-requests ${most}`} would not ` +
    `reach the end of ${resumes ? 'the next step of its set' : 'its first slice'}: ` +
    `${cut ? 'about ' : ''}${needed} are needed, for what the run reads before it writes and ` +
    `that. Nothing was masked. Give ${needed} or more; a run that stops between two slices is ` +
    'resumed.' +
    (cut && !onPage
      ? ' The same line with --dry-run, which the bound does not hold, says how many a run sends.'
      : '')
  );
}

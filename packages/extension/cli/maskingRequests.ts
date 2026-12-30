/**
 * What a line of `sandforge dataops` sends the org, counted from the moment
 * it loads it, and held to `--max-requests`.
 *
 * The handler counted its own masking alone: a line given 40 requests loaded
 * the org, typed it, read its describes and what it runs before its question,
 * read them again for the run, and only then began to count. It sent 79 and
 * said 35. The command now counts in one tally (`requestTally.ts`) whatever it
 * reads and writes through, asks each thing once (`readOnce.ts`), and refuses
 * a bound that does not reach the end of the first slice before it writes.
 */

import type {
  MaskingHistoryObject,
  MutePlan,
  RunAndVerification,
  SlicePlan,
} from '@sandforge/shared';
import { historyHoldsValues, SLICE_REFUSAL } from '@sandforge/shared';
import type { RequestTally } from '../src/core/connection/requestTally.js';
import { muteLeaseRequests } from '../src/modules/forge/AutomationMuteLease.js';
import { aboutFirstSlice, boundTooLowMessage } from '../src/modules/dataops/slices/requestRoom.js';
import { SLICE_WRITE_BATCH } from '../src/modules/dataops/slices/slicePlan.js';
import { HISTORY_COUNT_RECORDS } from '../src/modules/dataops/maskingHistory.js';
import { VERIFY_MAX_REQUESTS } from '../src/modules/dataops/maskingVerification.js';
import type { RunRefusal } from './runRefused.js';

/**
 * Below what loading an org sends before a call can be held back — through
 * `sf`, then its session and its record checked —, no bound holds: refused
 * before the org is asked anything.
 */
export const LEAST_REQUESTS = 8;

/**
 * Whether the bound of a run may not hold its verification too, with what each
 * takes: every record was masked, then nothing was left to read them again
 * with. A run given no bound verifies itself in a thousand requests at most.
 *
 * @param most - The most requests the run is given; undefined when it is given none.
 * @returns Undefined when the bound holds both, or when the plan says nothing of a verification.
 */
export function verificationShort(
  most: number | undefined,
  plan: RunAndVerification | undefined,
): { requests: number; verify: number; both: number } | undefined {
  if (plan?.verify === undefined) return undefined;
  const { requests, verify } = plan;
  const both = requests + verify;
  if (most === undefined ? verify <= VERIFY_MAX_REQUESTS : both <= most) return undefined;
  return { requests, verify, both };
}

/** What a run asked to verify itself says before its question when {@link verificationShort}. */
export function verificationMayNotFit(
  most: number | undefined,
  plan: RunAndVerification | undefined,
): string | undefined {
  const short = verificationShort(most, plan);
  if (!short) return undefined;
  const { requests, verify, both } = short;
  return most === undefined
    ? `--verify: it takes about ${verify} requests, and stops at ${VERIFY_MAX_REQUESTS} without ` +
        `--max-requests: ${both} or more holds the run and its verification.`
    : `--verify: --max-requests ${most} may not hold it too: the run takes about ${requests} ` +
        `requests and its verification about ${verify} more, ${both} in all.`;
}

/**
 * The bound that lets `dataops verify` read every record, as its line gives
 * it: its own connection counts in it. Nothing where its default does.
 */
export function verifyBound(takes: number | undefined): string {
  const needed = (takes ?? 0) + CONNECTS_IN;
  return needed <= VERIFY_MAX_REQUESTS
    ? ''
    : ` --max-requests ${Math.ceil(needed / ROUNDED_TO) * ROUNDED_TO}`;
}

/** What `dataops verify` sends beside its reads, at most: the org loaded, and its objects described. */
const CONNECTS_IN = 50;

/** A bound said is a round number. */
const ROUNDED_TO = 100;

/**
 * What a run says of its `--verify` when it sent every request it was given,
 * or when its verification stopped before it read every record.
 *
 * @param verification.line - The line that makes it, with requests of its own.
 * @param verification.takes - What it takes, about, where the plan says it.
 * @param verification.stoppedAt - The requests it had, of one that began.
 */
export function verificationPastBoundLine(
  most: number | undefined,
  verification: { line: string; takes: number | undefined; stoppedAt?: number },
): string {
  const { line, takes, stoppedAt } = verification;
  const about = takes !== undefined ? `, and it takes about ${takes}` : '';
  if (stoppedAt === undefined) {
    return (
      `--verify: not made, the run having sent the ${most} requests of --max-requests, which ` +
      `hold it too${about}. ${line} makes it, with requests of its own.`
    );
  }
  const ofBound = most !== undefined ? `, what the run left of --max-requests ${most}` : '';
  return (
    `--verify: stopped at ${stoppedAt} request(s)${ofBound}${about}. ${line} reads every record, ` +
    'with requests of its own.'
  );
}

/** What the reads of a line leave to know of its bound, once they are made. */
export interface ReadsMade {
  /** The most requests the line was given; undefined when it was given none. */
  most: number | undefined;
  tally: RequestTally;
  /** The objects counted, before the org was asked more than the bound allows. */
  objects: ReadonlyArray<{ count: number | null }>;
  /** The plan the coverage answered, when it answered one. */
  plan?: SlicePlan;
  /** The records a slice holds, and a page of a read. */
  size: number;
  pageSize: number;
  resumes: boolean;
}

/**
 * Why a run is refused before its question: the bound cut its reads, or the
 * run would not end its first slice within it. Undefined when it goes.
 */
export function boundRefusal(reads: ReadsMade): RunRefusal | undefined {
  const { most, tally, plan, objects, size, pageSize, resumes } = reads;
  if (most === undefined) return undefined;
  const { cut } = tally;
  const needed =
    cut || plan?.firstSlice === undefined
      ? aboutFirstSlice(
          objects.map((o) => ({ total: o.count ?? size })),
          size,
          pageSize,
        )
      : plan.firstSlice;
  if (!cut && needed <= most) return undefined;
  return {
    code: SLICE_REFUSAL.requestsTooLow,
    message: boundTooLowMessage({
      most,
      // Cut, the reads alone passed the bound: the number said is past it too.
      needed: Math.max(needed, most + 1),
      cut: cut || plan?.firstSlice === undefined,
      resumes,
      onPage: false,
    }),
  };
}

/**
 * Add to a plan what the line sends beside what its coverage planned: the
 * reads made since for its question, what a mute reads again, assigns and
 * gives back, and the field history deleted.
 *
 * @param plan - The coverage's plan, or what it says of a run of whole objects, changed in place:
 *   the same is printed and given in `--json`.
 */
export function planWithTheRest(
  plan: Pick<SlicePlan, 'requests' | 'firstSlice'> & Partial<Pick<SlicePlan, 'parts'>>,
  rest: {
    /** What reading what the org runs sent, past what the coverage had read. */
    readSince: number;
    mutePlan?: Pick<MutePlan, 'assign'>;
    /**
     * What field history and the feed keep, whether `--purge-history` deletes
     * it, and the records masked of each object.
     */
    history?: {
      of: readonly MaskingHistoryObject[];
      purge: boolean;
      masked: ReadonlyArray<{ objectApiName: string; records: number }>;
    };
  },
): void {
  const { readSince, mutePlan, history } = rest;
  // A mute is planned on the org again before it is taken: what it assigns may have moved.
  const before = readSince + (mutePlan ? readSince : 0) + muteLeaseRequests(mutePlan);
  const recordsOf = (name: string): number =>
    history?.masked.find((o) => o.objectApiName === name)?.records ?? 0;
  const sum = (of: (object: MaskingHistoryObject, records: number) => number): number =>
    (history?.of ?? []).reduce((all, o) => all + of(o, recordsOf(o.objectApiName)), 0);
  const deletes = history?.purge ? sum(purgeRequests) : 0;
  // Not deleted, the posts of the feed are counted as the run ends.
  const counts = history && !history.purge ? sum(postsLeftRequests) : 0;
  plan.requests += before + deletes + counts;
  if (plan.parts) {
    plan.parts.reads += before + counts;
    plan.parts.updates += deletes;
  }
  if (plan.firstSlice !== undefined) plan.firstSlice += before;
}

/** What counting, as a run ends, the posts of the feed of the first records it masked sends. */
function postsLeftRequests(of: MaskingHistoryObject, records: number): number {
  return of.feed ? Math.ceil(Math.min(records, HISTORY_COUNT_RECORDS) / SLICE_WRITE_BATCH) : 0;
}

/**
 * What deleting the field history of an object's records sends, about: of each
 * two hundred records, their lines read, those lines deleted two hundred a
 * call — the ones the org keeps, and the one each field masked adds —, and
 * what is left counted. Of its feed, the posts read, and where there are
 * some, deleted and counted again: a run adds none.
 */
export function purgeRequests(
  history: Pick<MaskingHistoryObject, 'rows' | 'trackedFields' | 'unread' | 'feed'>,
  records: number,
): number {
  if (records === 0) return 0;
  const batches = Math.ceil(records / SLICE_WRITE_BATCH);
  if (history.feed) {
    const posts = history.rows ?? records;
    const holding = Math.min(batches, posts);
    return batches + holding + Math.max(holding, Math.ceil(posts / SLICE_WRITE_BATCH));
  }
  if (!historyHoldsValues(history)) return 0;
  const lines = (history.rows ?? 0) + records * history.trackedFields.length;
  return 2 * batches + Math.max(batches, Math.ceil(lines / SLICE_WRITE_BATCH));
}

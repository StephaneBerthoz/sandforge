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

import type { MaskingHistoryObject, MutePlan, SlicePlan } from '@sandforge/shared';
import { historyHoldsValues, SLICE_REFUSAL } from '@sandforge/shared';
import type { RequestTally } from '../src/core/connection/requestTally.js';
import { muteLeaseRequests } from '../src/modules/forge/AutomationMuteLease.js';
import { aboutFirstSlice, boundTooLowMessage } from '../src/modules/dataops/slices/requestRoom.js';
import { SLICE_WRITE_BATCH } from '../src/modules/dataops/slices/slicePlan.js';
import type { RunRefusal } from './runRefused.js';

/**
 * Below what loading an org sends before a call can be held back — through
 * `sf`, then its session and its record checked —, no bound holds: refused
 * before the org is asked anything.
 */
export const LEAST_REQUESTS = 8;

/** What a verification at the end of a run reads anything with: its connection checked, a describe, a read. */
export const LEAST_TO_VERIFY = 3;

/**
 * What a run says of its `--verify` when it sent all but a few of the
 * requests it was given: the verification is held to them too.
 *
 * @param line - The line that makes the verification, with requests of its own.
 */
export function verificationPastBoundLine(most: number, line: string): string {
  return (
    `--verify: not made, the run having sent the ${most} requests of --max-requests or nearly, ` +
    `which hold it too. ${line} makes it, with requests of its own.`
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
 * @param plan - The coverage's plan, changed in place: the same is printed and given in `--json`.
 */
export function planWithTheRest(
  plan: SlicePlan,
  rest: {
    /** What reading what the org runs sent, past what the coverage had read. */
    readSince: number;
    mutePlan?: Pick<MutePlan, 'assign'>;
    /** With `--purge-history`, what field history keeps, and the records masked of each object. */
    purge?: {
      history: readonly MaskingHistoryObject[];
      masked: ReadonlyArray<{ objectApiName: string; records: number }>;
    };
  },
): void {
  const { readSince, mutePlan, purge } = rest;
  // A mute is planned on the org again before it is taken: what it assigns may have moved.
  const before = readSince + (mutePlan ? readSince : 0) + muteLeaseRequests(mutePlan);
  const deletes = (purge?.history ?? []).reduce(
    (sum, of) =>
      sum +
      purgeRequests(
        of,
        purge?.masked.find((o) => o.objectApiName === of.objectApiName)?.records ?? 0,
      ),
    0,
  );
  plan.requests += before + deletes;
  plan.parts.reads += before;
  plan.parts.updates += deletes;
  if (plan.firstSlice !== undefined) plan.firstSlice += before;
}

/**
 * What deleting the field history of an object's records sends, about: of each
 * two hundred records, their lines read, those lines deleted two hundred a
 * call — the ones the org keeps, and the one each field masked adds —, and
 * what is left counted.
 */
export function purgeRequests(
  history: Pick<MaskingHistoryObject, 'rows' | 'trackedFields' | 'unread'>,
  records: number,
): number {
  if (records === 0 || !historyHoldsValues(history)) return 0;
  const batches = Math.ceil(records / SLICE_WRITE_BATCH);
  const lines = (history.rows ?? 0) + records * history.trackedFields.length;
  return 2 * batches + Math.max(batches, Math.ceil(lines / SLICE_WRITE_BATCH));
}

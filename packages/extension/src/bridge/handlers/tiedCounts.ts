/**
 * The records tied to what a masking masks, counted for the preview of a run
 * and said by the run it precedes (`countTied`).
 *
 * A run held to a filter writes over what its filter reads, and its records
 * leave the filter as it goes: counted as it ended, those tied to them would
 * be none, so they are counted before it writes. Those of a run of whole
 * objects are the same after it, and counted then. Either takes the counts of
 * its preview when it had one, and asks the org nothing more.
 *
 * Held to a number of requests, a run masks with them first: these counts take
 * what it leaves, and are said not made where it leaves too few. A page waits
 * for them no longer than it says: what else it counted is not held up by an
 * org slow to count its tasks.
 */

import type { Connection } from 'jsforce';
import type { MaskingTiedObject, SlicePlan } from '@sandforge/shared';
import { sanitizeSoqlObjectName, TIED_PAST_BOUND } from '@sandforge/shared';

import type { RequestTally } from '../../core/connection/requestTally.js';
import { codeOf } from '../../modules/dataops/maskingVerification.js';
import {
  countTied,
  tiedBeside,
  tiedStatements,
  type MaskedObject,
} from '../../modules/dataops/tiedRecords.js';

/** How long the counts of a preview stand for the run it precedes. */
const KEPT_MS = 60 * 60_000;

/** How long the page waits for these counts, of the two minutes it waits for them and the others. */
export const PAGE_WAITS_MS = 45_000;

/** What they are said not made for when they take longer, beside the codes of the org. */
const TIMED_OUT = 'COUNT_TIMED_OUT';

/** An object a masking masks, and the filter its rows are held to. */
interface MaskedWork {
  objectName: string;
  where?: string;
}

/** What the counts are read through: the org's connection, and the describes read once for it. */
interface TiedReads {
  conn: Pick<Connection, 'query'>;
  described: { describe(objectApiName: string): Promise<unknown> };
}

/** See the module's comment. */
export class TiedCounts {
  /** The last counts of each org, and what they are of. */
  private readonly kept = new Map<string, { of: string; at: number; tied: MaskingTiedObject[] }>();

  /** The counts on their way for each org's next run: none is kept past the run that began without them. */
  private readonly asked = new Map<string, object>();

  constructor(private readonly now: () => number = Date.now) {}

  /**
   * Count them for the preview of a run, and keep them for the run.
   *
   * @param held - The requests of the command the preview is part of, if it
   *   is, and the plan of its run: the counts are added to what it sends.
   *   Under a bound, the run makes them as it ends where it can, and they are
   *   not made here where the bound does not hold them past the run. Of a page,
   *   how long it waits: the counts that come later are kept for the run.
   */
  async count(
    reads: TiedReads,
    orgId: string,
    work: readonly MaskedWork[],
    held: { requests?: RequestTally; plan?: SlicePlan; withinMs?: number } = {},
  ): Promise<MaskingTiedObject[]> {
    const { requests, plan, withinMs } = held;
    const masked = await maskedOf(reads, work);
    const left = requests?.left();
    if (left !== undefined) {
      // Of whole objects, the run counts them itself once it ended.
      if (!isFiltered(masked)) return [];
      const ofRun = plan ? Math.max(0, plan.requests - requests!.sent()) : 0;
      if (ofRun + sendsOf(masked) > left) return [];
    }
    const before = requests?.sent() ?? 0;
    const asking = {};
    this.asked.set(orgId, asking);
    const counting = counted(reads, masked).then((tied) => {
      if (this.asked.get(orgId) === asking) {
        this.kept.set(orgId, { of: keyOf(work), at: this.now(), tied });
      }
      return tied;
    });
    const tied = await (withinMs === undefined
      ? counting
      : inTime(counting, withinMs, () => notCounted(masked, TIMED_OUT)));
    const sent = (requests?.sent() ?? 0) - before;
    if (plan && sent > 0) {
      plan.requests += sent;
      plan.parts.reads += sent;
    }
    return tied;
  }

  /**
   * Those of a run, asked before it writes: its preview's, or its own where it
   * had none.
   *
   * @param room - Whether the run may send so many requests more, and the
   *   bound it is held to, if any.
   * @returns What gives them once it ended, told whether it stopped short: one
   *   that did asks the org nothing more.
   */
  async ofRun(
    reads: TiedReads,
    orgId: string,
    work: readonly MaskedWork[],
    room: { most: number | undefined; has(requests: number): boolean },
  ): Promise<(stopped: boolean) => Promise<MaskingTiedObject[]>> {
    const kept = this.kept.get(orgId);
    this.kept.delete(orgId);
    this.asked.delete(orgId);
    if (kept && kept.of === keyOf(work) && this.now() - kept.at < KEPT_MS) {
      return async () => kept.tied;
    }
    const masked = await maskedOf(reads, work);
    const filtered = isFiltered(masked);
    if (filtered && room.most === undefined) {
      const tied = await counted(reads, masked);
      return async () => tied;
    }
    return async (stopped) => {
      if (stopped) return [];
      return !filtered && room.has(sendsOf(masked)) ? counted(reads, masked) : notCounted(masked);
    };
  }
}

/** Whether a run writes over what a filter of its reads. */
function isFiltered(masked: readonly MaskedObject[]): boolean {
  return masked.some(({ where }) => where !== undefined);
}

/** The requests counting them sends. */
function sendsOf(masked: readonly MaskedObject[]): number {
  return tiedBeside(masked).reduce((sum, name) => sum + tiedStatements(name, masked).length, 0);
}

async function counted(
  { conn }: TiedReads,
  masked: readonly MaskedObject[],
): Promise<MaskingTiedObject[]> {
  const query = async (soql: string, options?: { scanAll?: boolean }) => {
    const answer = await conn.query<Record<string, unknown>>(soql, { ...options });
    return { totalSize: answer.totalSize, records: answer.records };
  };
  return countTied(query, masked, codeOf);
}

/** What `counting` gives, or, past `ms`, what stands for it. */
async function inTime<T>(counting: Promise<T>, ms: number, otherwise: () => T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(otherwise()), ms);
  });
  try {
    return await Promise.race([counting, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The objects whose records may be tied, said not counted: for the bound of the run, unless told. */
function notCounted(
  masked: readonly MaskedObject[],
  unread: string = TIED_PAST_BOUND,
): MaskingTiedObject[] {
  return tiedBeside(masked)
    .filter((name) => tiedStatements(name, masked).length > 0)
    .map((objectApiName) => ({ objectApiName, records: null, unread }));
}

/** What tells the counts of two maskings apart: their objects, and the filter of each. */
function keyOf(work: readonly MaskedWork[]): string {
  return JSON.stringify(
    work.map(({ objectName, where }) => [objectName.toLowerCase(), where ?? null]),
  );
}

/** The objects masked as their ties are looked for, each with its describe where the org gives it. */
async function maskedOf(reads: TiedReads, work: readonly MaskedWork[]): Promise<MaskedObject[]> {
  return Promise.all(
    work.map(async ({ objectName, where }) => {
      const objectApiName = sanitizeSoqlObjectName(objectName);
      const described = await Promise.resolve()
        .then(() => reads.described.describe(objectApiName))
        .catch(() => undefined);
      return {
        objectApiName,
        ...(where !== undefined ? { where } : {}),
        ...(described !== undefined ? { described } : {}),
      };
    }),
  );
}

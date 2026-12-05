/**
 * The REST call a run of `sandforge seed` or `sandforge sync` had under way
 * when it stopped, as their removals say it and settle it.
 *
 * A run killed during a REST call leaves in the org up to the rows of that
 * call, whose ids the org never gave back: its file names the call and none
 * of its records (`SyncRunKept.inFlight`). Sync's removal said so; Seed's read
 * the Bulk API jobs alone, and a seed killed during its first call said "The
 * run created nothing" with up to 200 records of it in the org. Both now say
 * the call on a line, and under one `--json` key, `inFlightCall`.
 *
 * Nothing of the call is deleted on a guess: the records the run's user
 * created in its window are for `--sweep-list` to show, and for `--sweep` to
 * take what it ties to the run. Once one of them has looked through the
 * call's window, on the call's object, the run's file takes a mark
 * (`SyncRunCreations.settleInFlight`), and no removal names the call again.
 * The call's date is this machine's, the window the org's: the two are set
 * side by side by how far the org's clock stood when the sweep read it
 * ({@link orgClock}), and a window the call cannot be placed in settles
 * nothing.
 */

import type { ForgeSweepListing } from '@sandforge/shared';
import { SWEEP_TRAIL_MS } from '../src/modules/forge/ForgeRunSweep.js';
import type { RunWrites } from '../src/modules/seed/seedRunSweep.js';
import type {
  CallSettledBy,
  SyncRunCreations,
  SyncRunKept,
} from '../src/modules/sync/SyncRunCreations.js';

/** The call, as a removal's line and its `--json` name it: its object, its rows, when it went. */
export interface InFlightCall {
  objectApiName: string;
  rows: number;
  /** When it went, on this machine's clock. */
  at: string;
}

/**
 * The REST call a run stopped during, or undefined: the call under way of a
 * run with no end that no Bulk API job id names, a job being read back by its
 * id (`answerJobsInFlight`).
 */
export function restCallUnderWay(
  run: Pick<SyncRunKept, 'end' | 'inFlight'>,
): InFlightCall | undefined {
  const call = run.inFlight;
  if (run.end !== undefined || call === undefined || call.job !== undefined) return undefined;
  return { objectApiName: call.objectApiName, rows: call.rows, at: call.at };
}

/**
 * The line a removal says of the call.
 *
 * @param listingWords - What shows the run's window, as the command names it
 *   (`sweepOptionWords('--sweep-list')`).
 */
export function inFlightCallLine(call: InFlightCall, target: string, listingWords: string): string {
  return (
    `  the run stopped during a call of ${call.rows} ${call.objectApiName} ` +
    `row(s): those ${target} took are not in its file, and stay; ` +
    `${listingWords} shows what the run's user created in the run's window`
  );
}

/** The call under `inFlightCall`, for a removal's `--json`, or nothing once settled. */
export function inFlightCallJson(call: InFlightCall | undefined): { inFlightCall?: InFlightCall } {
  return call
    ? { inFlightCall: { objectApiName: call.objectApiName, rows: call.rows, at: call.at } }
    : {};
}

/**
 * What a removal says of a run whose file leaves it nothing to remove: removed
 * already, or created nothing — unless it stopped during a call, which may
 * have created records its file never named.
 */
export function nothingToRemoveLines(
  removedAt: string | undefined,
  call: InFlightCall | undefined,
  target: string,
  listingWords: string,
): string[] {
  const head =
    removedAt !== undefined
      ? `what the run created was removed already, on ${removedAt}`
      : call
        ? "The run's file names nothing it created: there is nothing of it to remove from the file."
        : 'The run created nothing: there is nothing of it to remove.';
  return call ? [head, inFlightCallLine(call, target, listingWords)] : [head];
}

/** The org's clock, as a sweep read it: see {@link orgClock}. */
export interface OrgClock {
  /** `serverTime`, each answer of which says how far the org's clock stands from this machine's. */
  of(serverTime: () => Promise<string>): () => Promise<string>;
  /** How far the org's clock stood ahead of this machine's when last read; undefined until then. */
  ahead(): number | undefined;
}

/**
 * The org's clock as a sweep's window is moved onto it (`writtenSince`): the
 * same read, kept, halfway through the call as the sweep reckons it, so the
 * call's date can be set in the window the sweep looked in.
 *
 * @param now - This machine's clock, in epoch milliseconds.
 */
export function orgClock(now: () => number = () => Date.now()): OrgClock {
  let ahead: number | undefined;
  return {
    of: (serverTime) => async () => {
      const before = now();
      const said = await serverTime();
      const orgNow = Date.parse(said);
      if (Number.isFinite(orgNow)) ahead = orgNow - (before + now()) / 2;
      return said;
    },
    ahead: () => ahead,
  };
}

/**
 * The writes a sweep of a run that stopped part way is dated by beside its
 * records: its first write to its last, the call it stopped during among
 * them, whose line stays in its file once the call is settled. Its records
 * alone ended the window a minute after the last one the file names, and the
 * call came after it: dated so once its listing had settled the call, the
 * sweep that followed looked short of where the listing had. Undefined for a
 * run that ended, which its records date, or whose file dates no write.
 */
export function callWrites(
  run: Pick<SyncRunKept, 'end' | 'firstWrittenAt' | 'lastWriteAt'>,
  serverTime: () => Promise<string>,
): RunWrites | undefined {
  if (run.end !== undefined || run.firstWrittenAt === undefined) return undefined;
  return {
    at: run.firstWrittenAt,
    ...(run.lastWriteAt !== undefined ? { lastAt: run.lastWriteAt } : {}),
    serverTime,
  };
}

/** Whether `names` holds `name`, spelled either way. */
function holds(names: readonly string[] | undefined, name: string): boolean {
  return (names ?? []).some((known) => known.toLowerCase() === name.toLowerCase());
}

/**
 * Why a sweep's listing did not look through the call's window, on the call's
 * object, or undefined when it did: from before the call went to a minute
 * after, the trail a sweep gives a run's last write, on the org's clock.
 *
 * @param ahead - How far the org's clock stood ahead of this machine's when
 *   the sweep read it ({@link OrgClock.ahead}).
 */
export function callUncovered(
  listing: ForgeSweepListing | undefined,
  call: InFlightCall,
  ahead: number | undefined,
): string | undefined {
  if (!listing) return 'the sweep read nothing';
  if (listing.refusal !== undefined || listing.window === undefined) return 'the sweep was refused';
  const object = call.objectApiName;
  const unread = listing.unread.map((entry) => entry.objectApiName);
  if (!holds(listing.looked, object) || holds(unread, object) || holds(listing.notLooked, object)) {
    return `the sweep did not look at ${object}`;
  }
  if (ahead === undefined) {
    return "the org's clock could not be read, and the call's date is this machine's";
  }
  const went = Date.parse(call.at) + ahead;
  const from = Date.parse(listing.window.from);
  const to = Date.parse(listing.window.to);
  // The window is said to the second: a second's leeway either side.
  if (!(from <= went + 1_000 && to + 1_000 >= went + SWEEP_TRAIL_MS)) {
    return "the sweep's window does not reach a minute past the call";
  }
  return undefined;
}

/** What settling the call did, and the line that says it. */
export interface CallSettled {
  settled: boolean;
  line: string;
}

/**
 * Settle the call once a sweep, or its listing, looked through its window:
 * the mark written to the run's file, and a line that says it. Otherwise the
 * line says why the call stays named, and nothing is written.
 */
export async function settleCoveredCall(input: {
  store: Pick<SyncRunCreations, 'settleInFlight'>;
  runId: string;
  call: InFlightCall;
  listing: ForgeSweepListing | undefined;
  ahead: number | undefined;
  by: CallSettledBy;
  now?: () => Date;
}): Promise<CallSettled> {
  const { call, by } = input;
  const named = `  the call of ${call.rows} ${call.objectApiName} row(s) the run stopped during`;
  const uncovered = callUncovered(input.listing, call, input.ahead);
  if (uncovered !== undefined) {
    return { settled: false, line: `${named} stays named: ${uncovered}` };
  }
  const settledAt = (input.now?.() ?? new Date()).toISOString();
  const kept = await input.store
    .settleInFlight(input.runId, call, by, settledAt)
    .catch(() => false);
  const looked =
    `this ${by === 'sweep' ? 'sweep' : 'listing'} looked at ${call.objectApiName} through the ` +
    "call's window, and said above what the run's user created there";
  return kept
    ? {
        settled: true,
        line: `${named} is settled: ${looked}; the run's file names the call no more`,
      }
    : {
        settled: false,
        line:
          `${named}: ${looked}, but the run's file could not take the mark: the next removal ` +
          'names the call again',
      };
}

/**
 * The call a removal still names once its sweep, or its listing, has read:
 * settled and said when the sweep looked through its window
 * ({@link settleCoveredCall}), and said as named still otherwise.
 *
 * @param store - The store of the run's file; absent for a run taken back
 *   from its summary, which names no call.
 * @returns The call while it stays named; undefined once settled, or of a
 *   run that stopped during none.
 */
export async function callAfterSweep(input: {
  store: Pick<SyncRunCreations, 'settleInFlight'> | undefined;
  runId: string;
  call: InFlightCall | undefined;
  listing: ForgeSweepListing | undefined;
  clock: Pick<OrgClock, 'ahead'>;
  by: CallSettledBy;
  say: (line: string) => void;
  now?: () => Date;
}): Promise<InFlightCall | undefined> {
  const { store, call } = input;
  if (!store || !call) return call;
  const settled = await settleCoveredCall({
    store,
    runId: input.runId,
    call,
    listing: input.listing,
    ahead: input.clock.ahead(),
    by: input.by,
    ...(input.now ? { now: input.now } : {}),
  });
  input.say(settled.line);
  return settled.settled ? undefined : call;
}

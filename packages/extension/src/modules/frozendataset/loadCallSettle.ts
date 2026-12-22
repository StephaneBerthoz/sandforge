/**
 * Settling the call a Frozen load was killed during, once the sweep of its
 * removal, or that sweep's listing, looked through the call's window on its
 * object and nothing of it is left there: as a Seed or Sync removal settles
 * its own (`settleCoveredCall`), the mark written to the sas by its store,
 * which writes it only for a call it holds open.
 *
 * Made by the command line after the removal it asked for, and by the
 * panel's removal itself: settled on the command line alone, the panel's
 * sweep took what the call left and the call stayed named, each load of the
 * sas into the org refused for it, with nothing on the page that settled it.
 */

import { DEFAULT_ROBUSTNESS_CONFIG, SF_LIMITS } from '@sandforge/shared';
import type { ForgeSweepListing, ForgeSweepResult, FrozenLoadCallInfo } from '@sandforge/shared';
import type { RemovalOrg } from '../forge/ForgeRunRemoval.js';
import { createdRead } from '../seed/seedRunSweep.js';
import {
  ACCEPT_UNREAD_CALL,
  callWord,
  orgClock,
  settleCoveredCall,
  type CallSettled,
} from '../sync/inFlightCall.js';
import { loadCreatedRecords } from './loadRecords.js';
import type {
  RecordedLoad,
  SasReferenceIdMappingStore,
  StoppedCall,
} from './SasReferenceIdMappingStore.js';

/** The most statements the load's records are dated by, per object: its first ids and its last. */
const RECORDS_DATING_STATEMENTS = 2;

/**
 * Whether a call a load stopped during may have been a Bulk API job rather
 * than a REST call: more rows than a REST call carries (`REST_API_BATCH_SIZE`),
 * or than the Bulk API threshold the writer sends one job of all its rows
 * past. Its journal names it as a call, without the job's id, which the org
 * runs on to its end whatever stopped the load: a sweep run before the job
 * ended found nothing of it, and settled the call, the job's rows written
 * after it in no file and no load refused for them. Such a call is settled at
 * the person's word alone, as Sync's jobs are (`acceptUnreadJobs`).
 *
 * @param bulkThreshold - The threshold the writer goes by: the default one,
 *   which the command line's loads go by, unless given.
 */
export function mayBeAJob(
  call: { rows: number },
  bulkThreshold: number = DEFAULT_ROBUSTNESS_CONFIG.bulk.threshold,
): boolean {
  return call.rows > Math.min(SF_LIMITS.REST_API_BATCH_SIZE, bulkThreshold);
}

/** What settling the call a load stopped during reads, beside the sweep's listing. */
export interface LoadCallToSettle {
  /** The store of the sas into the target, which writes the mark (`settleCall`). */
  store: Pick<SasReferenceIdMappingStore, 'settleCall'>;
  /** The call, as the store named it open. */
  stopped: StoppedCall;
  /**
   * The records the load created, by object, as the mapping named them
   * before a removal took them: what the org's clock is checked against, and
   * whether anything of the load is left to date the call's window. Or why
   * the mapping could not be read, which settles nothing: read as none, a
   * mapping that failed once let the mark go without the clock's check.
   */
  created: ReadonlyArray<{ objectApiName: string; ids: readonly string[] }> | { unread: string };
  /** The org, to read its clock and how it dated those records. */
  removal: Pick<RemovalOrg, 'serverTime' | 'queryDeleted'>;
  /** What the sweep listed, or the listing that names what it was to take. */
  listing: ForgeSweepListing | undefined;
  /** What the sweep did, for one that ran: what it left, rather than what its listing found. */
  sweep?: ForgeSweepResult;
  by: 'sweep' | 'sweep-list';
  /** The removal, as its line names it: the command line's own, `sandforge frozen remove …` unless given. */
  removalLine?: string;
  /** The Bulk API threshold the writer goes by: see {@link mayBeAJob}. */
  bulkThreshold?: number;
  signal?: AbortSignal;
  now?: () => Date;
}

/**
 * Settle the call the load stopped during once the sweep of its removal, or
 * that sweep's listing, looked through the call's window on its object and
 * nothing of it is left there: its mark written to the sas by the store.
 * Otherwise the line says why the call stays named, and nothing is written.
 * The org's clock is read now, and set against how the org dated the load's
 * records as it wrote them: the call's date is this machine's, the window
 * the org's.
 *
 * Every read before the mark settles nothing when it fails, stops or is
 * bounded: the listing refused, or that did not look at the call's object,
 * or could not read it, or found more of it than a sweep takes; a sweep
 * refused, cancelled, or that could not read it; the org's clock unread; the
 * load's records undated. And a load that names no record it created any
 * more — taken back whole — leaves nothing to set the org's clock against:
 * its sweep, dated by the dates kept of its records (`removalWindow`), takes
 * what it finds, and the call is settled at the person's word alone. Settled
 * by a sweep there, nothing checked the call's place in the window.
 */
export async function settleLoadCall(input: LoadCallToSettle): Promise<CallSettled> {
  const { stopped, removal, signal } = input;
  const { rows, objectApiName } = stopped.call;
  const named = `  the call of ${rows} ${objectApiName} row(s) the run stopped during stays named: `;
  if ('unread' in input.created) {
    return {
      settled: false,
      line:
        `${named}the records the load created could not be read from the sas ` +
        `(${input.created.unread}), and the org's clock is checked against them`,
    };
  }
  const created = input.created;
  const removalLine = input.removalLine ?? 'sandforge frozen remove …';
  const accepting = (call: Pick<StoppedCall['call'], 'objectApiName' | 'at'>): string =>
    `${removalLine} ${ACCEPT_UNREAD_CALL} ${callWord(call)} settles it at your word, deleting ` +
    'nothing';
  if (mayBeAJob(stopped.call, input.bulkThreshold)) {
    return {
      settled: false,
      line: `${named}${jobWords(stopped.call, removalLine)}`,
    };
  }
  if (!created.some(({ ids }) => ids.length > 0)) {
    return {
      settled: false,
      line:
        `${named}nothing the load created is named in the sas any more to set the call in its ` +
        `window by: ${accepting(stopped.call)}`,
      unchecked: 'runGone',
    };
  }
  const clock = orgClock();
  await clock
    .of(() => removal.serverTime())()
    .catch(() => undefined);
  clock.datesRecordsBy(async () => {
    const read = (part: 'ends' | 'middle') =>
      createdRead(removal, created, signal, RECORDS_DATING_STATEMENTS, part);
    const ends = await read('ends');
    if (ends.written || !ends.complete) return ends.written;
    const middle = await read('middle');
    return middle.written ?? (middle.complete ? null : undefined);
  });
  const loadedAt = stopped.loadedAt ?? stopped.startedAt;
  return settleCoveredCall({
    store: {
      settleInFlight: (_load, call, by, settledAt) =>
        input.store.settleCall(call, stopped.loadedAt, by, settledAt),
    },
    run: {
      runId: loadedAt,
      created: created.map(({ objectApiName: object, ids }) => ({
        objectApiName: object,
        ids: [...ids],
      })),
      // Its first call no later than its first write; its last answer no
      // earlier than its last: kept with the load since its journal dated
      // them, its start and its call otherwise.
      firstWrittenAt: stopped.calls?.first ?? stopped.startedAt,
      lastWrittenAt: stopped.calls?.last ?? loadedAt,
    },
    call: { objectApiName, rows, at: stopped.call.at },
    listing: input.listing,
    ...(input.sweep ? { sweep: input.sweep } : {}),
    // A Frozen removal given the word settles the call and stops there: it
    // takes nothing of the load back, as a Seed or Sync removal does.
    acceptWords: accepting,
    clock,
    by: input.by,
    ...(input.now ? { now: input.now } : {}),
  });
}

/**
 * Why a call that may have been a Bulk API job is settled by no sweep, and
 * how it is: see {@link mayBeAJob}. The word is refused while the load's
 * records date its window, hence the load taken back first — whole, a record
 * changed since included, which `--yes` alone keeps.
 *
 * @param removal - The removal, as the command line types it.
 */
export function jobWords(
  call: Pick<StoppedCall['call'], 'objectApiName' | 'at' | 'rows'>,
  removal: string,
): string {
  return (
    `${call.rows} row(s) may have gone as a Bulk API job, which the org runs on to its end ` +
    'whatever stopped the load, and which nothing names by its id: no sweep can tell what it ' +
    'wrote, nor that it ended; once you have dealt with what it left, take the load back ' +
    `whole — ${removal} --yes, with --include-changed if a record changed since —, then ` +
    `${removal} ${ACCEPT_UNREAD_CALL} ${callWord(call)} ` +
    'settles it at your word, deleting nothing'
  );
}

/** What of a load its call is read from. */
type LoadWithCall = Pick<
  RecordedLoad,
  'endedAt' | 'startedAt' | 'inFlight' | 'calls' | 'created' | 'mapping'
>;

/**
 * The call a load was killed during that nothing settled, as the store names
 * it open (`stoppedCalls`): undefined for a load that stopped during none, or
 * whose call is settled.
 */
export function openCallOfLoad(load: LoadWithCall): StoppedCall | undefined {
  const call = load.inFlight;
  if (!call || call.settlement) return undefined;
  return {
    call: { objectApiName: call.objectApiName, rows: call.rows, at: call.at },
    startedAt: load.startedAt ?? load.endedAt,
    loadedAt: load.endedAt,
    ...(load.calls ? { calls: load.calls } : {}),
    ...(loadCreatedRecords(load).some(({ ids }) => ids.length > 0)
      ? { namesRecords: true as const }
      : {}),
  };
}

/**
 * The call of the load the panel's card shows (`FrozenLoadRecordsInfo`):
 * nothing for a load that stopped during none, or whose call is settled.
 */
export function callInfoOf(
  load: LoadWithCall,
  bulkThreshold?: number,
): { inFlightCall?: FrozenLoadCallInfo } {
  const open = openCallOfLoad(load);
  return open ? { inFlightCall: callInfo(open, bulkThreshold) } : {};
}

/** A call open as the panel names it: datable only while records date it and it went by REST. */
function callInfo(open: StoppedCall, bulkThreshold: number | undefined): FrozenLoadCallInfo {
  const job = mayBeAJob(open.call, bulkThreshold);
  return {
    objectApiName: open.call.objectApiName,
    rows: open.call.rows,
    at: open.call.at,
    datable: open.namesRecords === true && !job,
    ...(job ? { job: true as const } : {}),
  };
}

/**
 * What the panel's removal of a load says of the call the load was killed
 * during, once its sweep is through (`FrozenRemovalResult.inFlightCall`):
 * settled by {@link settleLoadCall}, by the listing the sweep read before
 * its first delete and what it left, the org's clock set against the
 * records the load named before the removal took them; named still, with
 * the line that says why, otherwise. Undefined for a load that stopped
 * during no call, or one settled, and for a removal asked without its sweep,
 * which looked through no window and settles nothing.
 *
 * @param load - The load as the removal read it, before it took its records.
 */
export async function removalCallOf(input: {
  store: Pick<SasReferenceIdMappingStore, 'settleCall'>;
  load: LoadWithCall;
  removal: Pick<RemovalOrg, 'serverTime' | 'queryDeleted'>;
  sweeping: { readonly listing: ForgeSweepListing | undefined } | undefined;
  sweep: ForgeSweepResult | undefined;
  signal?: AbortSignal;
  /** The Bulk API threshold the writer goes by: see {@link mayBeAJob}. */
  bulkThreshold?: number;
}): Promise<(FrozenLoadCallInfo & { settled: boolean; said: string }) | undefined> {
  const stopped = openCallOfLoad(input.load);
  if (!stopped || !input.sweeping || !input.sweep) return undefined;
  // Read before the removal keeps what it did in the mapping: whatever went
  // wrong here leaves the call named, and the removal recorded all the same.
  const { sweeping, sweep } = input;
  const settled = await (async () =>
    settleLoadCall({
      store: input.store,
      stopped,
      created: loadCreatedRecords(input.load),
      removal: input.removal,
      listing: sweeping.listing,
      sweep,
      by: 'sweep',
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.bulkThreshold !== undefined ? { bulkThreshold: input.bulkThreshold } : {}),
    }))().catch((err: unknown) => ({
    settled: false,
    line:
      `the call of ${stopped.call.rows} ${stopped.call.objectApiName} row(s) the run stopped ` +
      `during stays named: ${err instanceof Error ? err.message : String(err)}`,
  }));
  return {
    ...callInfo(stopped, input.bulkThreshold),
    settled: settled.settled,
    said: settled.line.trim(),
  };
}

/**
 * The object of the call the load was killed during that nothing settled,
 * for its sweep to look at (`SweepInput.calledObjects`), as a Seed or Sync
 * run's sweep looks at the object of the call it stopped during: looked at
 * only when a record the load wrote reached it, or the target's automation
 * creates it, the call's object was looked at by no sweep, and what the call
 * left there stayed, the call named for good. Its listing, which the
 * removal's confirmation shows, is read from the same input as the sweep: it
 * lists what the sweep then takes.
 */
export function calledOf(load: Pick<RecordedLoad, 'inFlight'>): { calledObjects?: string[] } {
  const call = load.inFlight;
  return call && !call.settlement ? { calledObjects: [call.objectApiName] } : {};
}

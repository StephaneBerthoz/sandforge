/**
 * Settling the REST calls of a Frozen load no answer came for — the one it was
 * killed during, and each that broke once it was out —, once the sweep of its
 * removal, or that sweep's listing, looked through the call's window on its
 * object and nothing of it is left there: as a Seed or Sync removal settles
 * its own (`settleCoveredCall`), the mark written to the sas by its store,
 * which writes it only for a call it holds open. A Bulk API job is settled by
 * no sweep: it is read back by its id (`loadJobs`).
 *
 * Made by the command line after the removal it asked for, and by the
 * panel's removal itself: settled on the command line alone, the panel's
 * sweep took what the call left and the call stayed named, each load of the
 * sas into the org refused for it, with nothing on the page that settled it.
 */

import { DEFAULT_ROBUSTNESS_CONFIG, SF_LIMITS } from '@sandforge/shared';
import type {
  ForgeSweepListing,
  ForgeSweepResult,
  ForgeUndoStatus,
  FrozenCallRunning,
  FrozenCallStaysWhy,
  FrozenLoadCallInfo,
  FrozenLoadCallResult,
  FrozenReloadSweepListing,
  FrozenRemovalResult,
} from '@sandforge/shared';
import { CALL_PRINTS, printsOfCall } from '../../core/common/callPrints.js';
import { callLeftMs, endsAt, mayStillRunWords } from '../../core/common/callStillRunning.js';
import type { RemovalOrg } from '../forge/ForgeRunRemoval.js';
import type { UnansweredRows } from '../forge/handWorkOfCalls.js';
import type { SweepInput, SweepParts } from '../forge/ForgeRunSweep.js';
import { takenByRemoval } from '../forge/previewedRemoval.js';
import { removalStatusWithSweep } from '../forge/removalOutcome.js';
import { createdRead } from '../seed/seedRunSweep.js';
import {
  ACCEPT_UNREAD_CALL,
  callWord,
  orgClock,
  settleCoveredCall,
  type CallSettled,
} from '../sync/inFlightCall.js';
import { statusLeavingRunOpen, type CallLeft } from '../sync/removalLeftOpen.js';
import { aheadAt } from '../sync/clockReadings.js';
import { callDatingOf, callsOpenOf, type JournalCall } from './loadOpenCalls.js';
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
 * past. The journals written before loads named their jobs name it as a call,
 * without the job's id, which the org runs on to its end whatever stopped the
 * load: a sweep run before the job ended found nothing of it, and settled the
 * call, the job's rows written after it in no file and no load refused for
 * them. Such a call is settled at the person's word alone. A journal that
 * names its jobs leaves none to guess at (`JournalCall.jobsNamed`).
 *
 * @param bulkThreshold - The threshold the writer goes by: the default one,
 *   which the command line's loads go by, unless given.
 */
export function mayBeAJob(
  call: Pick<JournalCall, 'rows' | 'job' | 'broke' | 'jobsNamed'>,
  bulkThreshold: number = DEFAULT_ROBUSTNESS_CONFIG.bulk.threshold,
): boolean {
  if (call.jobsNamed || call.broke || call.job !== undefined) return false;
  return call.rows > Math.min(SF_LIMITS.REST_API_BATCH_SIZE, bulkThreshold);
}

/** What settling a call of a load did: a run's ({@link CallSettled}), with a load's own reasons. */
export type LoadCallSettled = Omit<CallSettled, 'why'> & { why?: FrozenCallStaysWhy };

/** The removal of a load as its lines name it, for want of the command line's own. */
export const LOAD_REMOVAL_LINE = 'sandforge frozen remove …';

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
  /** The org, to read its clock, how it dated those records, and whether its user sees them all. */
  removal: Pick<RemovalOrg, 'serverTime' | 'queryDeleted' | 'query'>;
  /** What the sweep listed, or the listing that names what it was to take. */
  listing: ForgeSweepListing | undefined;
  /** What the sweep did, for one that ran: what it left, rather than what its listing found. */
  sweep?: ForgeSweepResult;
  by: 'sweep' | 'sweep-list';
  /** The removal, as its line names it: the command line's own, `sandforge frozen remove …` unless given. */
  removalLine?: string;
  /** The Bulk API threshold the writer goes by: see {@link mayBeAJob}. */
  bulkThreshold?: number;
  /** Set for a sweep that is previewed: what it would do is said, and the store is given nothing. */
  foreseen?: true;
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
 * load's records undated. A load that names no record it created — taken back
 * whole since, or killed as its first call went — is dated as its sweep is
 * (`removalWindow`): by the dates kept of its records, which the org's clock
 * is checked against as it was against them, or by that clock as the load's
 * journal read it before the call. With neither, the call is settled at the
 * person's word alone: settled by a sweep there, nothing checked the call's
 * place in the window.
 */
export async function settleLoadCall(input: LoadCallToSettle): Promise<LoadCallSettled> {
  const { stopped, removal, signal } = input;
  const { rows, objectApiName } = stopped.call;
  const named =
    `  the call of ${rows} ${objectApiName} row(s) ` +
    `${stopped.call.broke ? 'that broke once it was out' : 'the run stopped during'} stays named: `;
  if ('unread' in input.created) {
    return {
      settled: false,
      line:
        `${named}the records the load created could not be read from the sas ` +
        `(${input.created.unread}), and the org's clock is checked against them`,
      why: { code: 'recordsUnread', said: input.created.unread },
    };
  }
  const created = input.created;
  const removalLine = input.removalLine ?? LOAD_REMOVAL_LINE;
  const accepting = (call: Pick<StoppedCall['call'], 'objectApiName' | 'at'>): string =>
    `${removalLine} ${ACCEPT_UNREAD_CALL} ${callWord(call)} settles it at your word, deleting ` +
    'nothing';
  if (stopped.call.job !== undefined) {
    return {
      settled: false,
      line: `  ${jobReadBackWords({ ...stopped.call, job: stopped.call.job }, removalLine)}`,
      why: { code: 'job' },
    };
  }
  // Before the word each of the two below sends to: nothing is to be found of a
  // call the org has yet to write, and the word is refused until then.
  const machineNow = () => (input.now?.() ?? new Date()).getTime();
  const now = machineNow();
  const leftMs = callLeftMs(Date.parse(stopped.call.at), now);
  if (leftMs > 0) {
    const retryAt = endsAt(leftMs, now);
    return {
      settled: false,
      line: `${named}${mayStillRunWords(retryAt, leftMs)}`,
      why: { code: 'stillRunning', retryAt },
      retryAt,
    };
  }
  if (mayBeAJob(stopped.call, input.bulkThreshold)) {
    return {
      settled: false,
      line: `${named}${jobWords(stopped.call, removalLine)}`,
      why: { code: 'mayBeJob' },
    };
  }
  const datedBy = stopped.datedBy;
  const names = created.some(({ ids }) => ids.length > 0);
  const undated: LoadCallSettled = {
    settled: false,
    line:
      `${named}nothing the load created is named in the sas any more to set the call in its ` +
      `window by: ${accepting(stopped.call)}`,
    why: { code: 'runGone' },
    unchecked: 'runGone',
  };
  if (!names && !datedBy) return undated;
  const clock = orgClock(machineNow);
  clock.readsOrg(removal);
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
  // Named, and none of them left in the org or its recycle bin: dated as one that names none.
  const gone = !names || (datedBy !== undefined && (await clock.recordsDated()) === null);
  const settled = await settleCoveredCall({
    store: {
      settleInFlight: (_load, call, by, settledAt) =>
        input.store.settleCall(call, stopped.loadedAt, by, settledAt),
    },
    run: {
      runId: loadedAt,
      created: gone
        ? []
        : created.map(({ objectApiName: object, ids }) => ({
            objectApiName: object,
            ids: [...ids],
          })),
      ...(gone && datedBy?.window ? { datedBy: datedBy.window } : {}),
      ...(datedBy?.clock ? { clock: [...datedBy.clock] } : {}),
      // Its first call no later than its first write; its last answer no
      // earlier than its last: kept with the load since its journal dated
      // them, its start and its call otherwise.
      firstWrittenAt: stopped.calls?.first ?? stopped.startedAt,
      lastWrittenAt: stopped.calls?.last ?? loadedAt,
    },
    call: {
      objectApiName,
      rows,
      at: stopped.call.at,
      ...(stopped.call.broke ? { broke: true as const } : {}),
    },
    listing: input.listing,
    ...(input.sweep ? { sweep: input.sweep } : {}),
    // A Frozen removal given the word settles the call and stops there: it
    // takes nothing of the load back, as a Seed or Sync removal does.
    acceptWords: accepting,
    // Nothing of the load has to leave the recycle bin first: the mapping
    // names no record of a load taken back whole.
    sameAgain: (call) =>
      `delete all the load created — ${removalLine} --yes, with --include-changed if it keeps ` +
      `records changed since —, then ${accepting(call)}`,
    clock,
    by: input.by,
    ...(input.foreseen ? { foreseen: true as const } : {}),
    ...(input.now ? { now: input.now } : {}),
  });
  // Kept dates the org's clock no longer agrees with are no more moved to the
  // call than none, and a sweep refused, or whose clock cannot be read, for a
  // load of which nothing is left has nothing more to ask for: no sweep
  // reaches it, and only the word is left.
  return gone && OF_NO_SWEEP.has(settled.why?.code) ? undated : settled;
}

/** Why no sweep looked through a call's window that a load gone whole gives nothing more to read for. */
const OF_NO_SWEEP: ReadonlySet<string | undefined> = new Set([
  'windowShort',
  'refused',
  'clockUnread',
]);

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
    'wrote, nor that it ended; once you have dealt with what it left, delete all the load ' +
    `created — ${removal} --yes, with --include-changed if a record changed since —, then ` +
    `${removal} ${ACCEPT_UNREAD_CALL} ${callWord(call)} ` +
    'settles it at your word, deleting nothing'
  );
}

/**
 * How a Bulk API job of a load the journal names by its id is answered: read
 * back by that id, what it created going with its load (`loadJobs`).
 *
 * @param removal - The removal, as the command line types it.
 */
export function jobReadBackWords(
  call: Pick<StoppedCall['call'], 'objectApiName' | 'rows'> & { job: string },
  removal: string,
): string {
  return (
    `Bulk API job ${call.job} of ${call.rows} ${call.objectApiName} row(s) runs on to its end in ` +
    `the org whatever became of the load: ${removal} reads it back by its id, and what it ` +
    'created is deleted with the load'
  );
}

/** What of a load its calls are read from. */
type LoadWithCalls = Pick<
  RecordedLoad,
  | 'endedAt'
  | 'startedAt'
  | 'inFlight'
  | 'unanswered'
  | 'calls'
  | 'created'
  | 'mapping'
  | 'callsAlone'
  | 'writtenBetween'
  | 'sweepWindow'
  | 'clock'
>;

/**
 * The calls of a load no answer came for that nothing settled, as the store
 * names them open (`stoppedCalls`), the one it was killed during first: none
 * for a load every call of which answered, or was settled.
 */
export function openCallsOfLoad(load: LoadWithCalls): StoppedCall[] {
  const namesRecords = loadCreatedRecords(load).some(({ ids }) => ids.length > 0);
  const datedBy = callDatingOf(load);
  return callsOpenOf(load).map((call) => ({
    call,
    startedAt: load.startedAt ?? load.endedAt,
    // One that named no record is held by its journal alone, which names it by its call.
    ...(load.callsAlone ? { asLoad: load.endedAt } : { loadedAt: load.endedAt }),
    ...(datedBy ? { datedBy } : {}),
    ...(load.calls ? { calls: load.calls } : {}),
    ...(namesRecords ? { namesRecords: true as const } : {}),
  }));
}

/**
 * The calls of the load the panel's card shows (`FrozenLoadRecordsInfo`):
 * nothing for a load with none open.
 */
export function callInfoOf(
  load: LoadWithCalls,
  bulkThreshold?: number,
): { inFlightCall?: FrozenLoadCallInfo; otherCalls?: FrozenLoadCallInfo[] } {
  return firstAndOthers(openCallsOfLoad(load).map((open) => callInfo(open, bulkThreshold)));
}

/** Calls as an answer names them: the first under the key it always had, the others beside it. */
function firstAndOthers<T>(calls: readonly T[]): { inFlightCall?: T; otherCalls?: T[] } {
  const [first, ...others] = calls;
  return {
    ...(first !== undefined ? { inFlightCall: first } : {}),
    ...(others.length > 0 ? { otherCalls: others } : {}),
  };
}

/** Whether something dates the call's window, for a sweep to look through: see {@link settleLoadCall}. */
export function callDatable(open: StoppedCall, bulkThreshold?: number): boolean {
  return (
    (open.namesRecords === true || open.datedBy !== undefined) &&
    open.call.job === undefined &&
    !mayBeAJob(open.call, bulkThreshold)
  );
}

/** A call open as the panel names it: datable only while something dates it and it went by REST. */
function callInfo(open: StoppedCall, bulkThreshold: number | undefined): FrozenLoadCallInfo {
  const { call } = open;
  const job = mayBeAJob(call, bulkThreshold);
  return {
    objectApiName: call.objectApiName,
    rows: call.rows,
    at: call.at,
    datable: callDatable(open, bulkThreshold),
    ...(job ? { job: true as const } : {}),
    ...(call.job !== undefined ? { jobId: call.job } : {}),
    ...(call.broke ? { broke: true as const } : {}),
  };
}

/**
 * What the sweep of a load would take, as a removal's confirmation is told
 * it: its list, and the calls it settles that the org may still be running,
 * each with from when it can no longer be. What they write yet is in no list,
 * and a removal confirmed before leaves it: the confirmation said "Nothing
 * found for the sweep to delete" twenty seconds before the org wrote the
 * call's records.
 */
export function listedLoad(
  load: LoadWithCalls,
  listing: ForgeSweepListing,
  bulkThreshold?: number,
  now: number = Date.now(),
): FrozenReloadSweepListing {
  const callsRunning: FrozenCallRunning[] = openCallsOfLoad(load).flatMap((open) => {
    const leftMs = callLeftMs(Date.parse(open.call.at), now);
    return leftMs > 0 && callDatable(open, bulkThreshold)
      ? [{ ...callInfo(open, bulkThreshold), retryAt: endsAt(leftMs, now) }]
      : [];
  });
  return {
    loadedAt: load.endedAt,
    listing,
    ...(callsRunning.length > 0 ? { callsRunning } : {}),
  };
}

/** A call as the panel is told what became of it: settled, or why it stays named. */
export function callResultOf(
  stopped: StoppedCall,
  settled: LoadCallSettled,
  bulkThreshold?: number,
): FrozenLoadCallResult {
  return {
    ...callInfo(stopped, bulkThreshold),
    settled: settled.settled,
    said: settled.line.trim(),
    ...(settled.why ? { why: settled.why } : {}),
    ...(settled.unchecked ? { unchecked: settled.unchecked } : {}),
  };
}

/** What a removal leaves of its load's calls: see {@link removalCallsOf}. */
export interface RemovalCalls {
  /** For the removal's answer: nothing without its sweep, which settles nothing. */
  said: Pick<FrozenRemovalResult, 'inFlightCall' | 'otherCalls'>;
  /** The first call the removal leaves open; undefined once none is. */
  left?: { objectApiName: string };
}

/**
 * What the panel's removal of a load says of the load's calls no answer came
 * for, once its sweep is through (`FrozenRemovalResult.inFlightCall`), those
 * left open first: each settled by {@link settleLoadCall}, by the listing the
 * sweep read before its first delete and what it left, the org's clock set
 * against the records the load named before the removal took them; named
 * still, with the line that says why, otherwise. A removal asked without its
 * sweep looked through no window: it settles nothing, and says nothing of
 * them but that they are left.
 *
 * Of a removal that is previewed (`foreseen`), what it would leave of them is
 * said by what its sweep would leave, and nothing is settled. A Bulk API job
 * is no part of it: the removal reads it back by its id first, which a
 * preview does not.
 *
 * @param load - The load as the removal read it, before it took its records.
 */
export async function removalCallsOf(input: {
  store: Pick<SasReferenceIdMappingStore, 'settleCall'>;
  load: LoadWithCalls;
  removal: Pick<RemovalOrg, 'serverTime' | 'queryDeleted' | 'query'>;
  sweeping: { readonly listing: ForgeSweepListing | undefined } | undefined;
  sweep: ForgeSweepResult | undefined;
  signal?: AbortSignal;
  /** The Bulk API threshold the writer goes by: see {@link mayBeAJob}. */
  bulkThreshold?: number;
  foreseen?: true;
}): Promise<RemovalCalls> {
  const open = openCallsOfLoad(input.load).filter(
    ({ call }) => !input.foreseen || call.job === undefined,
  );
  if (open.length === 0) return { said: {} };
  const { sweeping, sweep } = input;
  if (!sweeping || !sweep) return { said: {}, left: open[0].call };
  // Read before the removal keeps what it did in the mapping: whatever went
  // wrong here leaves the call named, and the removal recorded all the same.
  const calls: FrozenLoadCallResult[] = [];
  for (const stopped of open) {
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
        ...(input.foreseen ? { foreseen: true as const } : {}),
      }))().catch((err: unknown): LoadCallSettled => {
      const said = err instanceof Error ? err.message : String(err);
      return {
        settled: false,
        line:
          `the call of ${stopped.call.rows} ${stopped.call.objectApiName} row(s) ` +
          `${stopped.call.broke ? 'that broke once it was out' : 'the run stopped during'} stays ` +
          `named: ${said}`,
        why: { code: 'failed', said },
      };
    });
    calls.push(callResultOf(stopped, settled, input.bulkThreshold));
  }
  const left = calls.filter((call) => !call.settled);
  return {
    said: firstAndOthers([...left, ...calls.filter((call) => call.settled)]),
    ...(left.length > 0 ? { left: left[0] } : {}),
  };
}

/**
 * What a removal of the load would leave of the load's calls, for its preview,
 * which writes nothing: {@link removalCallsOf}, by what the sweep asked with
 * the removal would leave once both are through. The preview ended done,
 * exit 0, on a load whose call its removal then left open, exit 3.
 *
 * @param parts - The sweep asked with the removal, once it read what it takes.
 * @param runGoes - Whether the removal takes the load's record of that key
 *   (`takenByRemoval`).
 */
export async function removalCallsAhead(
  input: Pick<
    Parameters<typeof removalCallsOf>[0],
    'store' | 'load' | 'removal' | 'bulkThreshold'
  > & {
    parts: Pick<SweepParts, 'listing' | 'foreseen'> | undefined;
    runGoes: (key: string) => boolean;
  },
): Promise<RemovalCalls> {
  const { parts, runGoes, ...of } = input;
  return removalCallsOf({
    ...of,
    sweeping: parts,
    sweep: parts?.foreseen(runGoes),
    foreseen: true,
  });
}

/**
 * The first call of the load the sweep of its list would leave named, the
 * load's records gone with it: what the list ends partial for, as that sweep
 * does. Read off what the sweep would do, nothing settled; undefined when it
 * would leave none, and nothing is read of a load that keeps no call.
 *
 * @param parts - The sweep the list was read by.
 */
export async function loadCallsAhead(
  input: Omit<Parameters<typeof removalCallsAhead>[0], 'runGoes' | 'parts'> & {
    parts: Pick<SweepParts, 'listing' | 'foreseen'>;
  },
): Promise<RemovalCalls['left']> {
  const runGoes = takenByRemoval(loadCreatedRecords(input.load), {});
  return (await removalCallsAhead({ ...input, runGoes })).left;
}

/**
 * How the removal of a load ended: as what became of the load's records says,
 * partial once one of its sweeps — the load's, or that of another load swept
 * with it — did not take all it was asked to, and partial while it leaves a
 * call of the load, or a Bulk API job, no answer came for (`left`), as the
 * removal of a Seed or a Sync run does. It ended a success, exit 0, and the
 * next load of the sas was refused for the call it had named.
 */
export function loadRemovalStatus(
  own: ForgeUndoStatus,
  sweeps: ReadonlyArray<Pick<ForgeSweepResult, 'status'> | undefined>,
  left: CallLeft,
): ForgeUndoStatus {
  return statusLeavingRunOpen(sweeps.reduce(removalStatusWithSweep, own), left, 0);
}

/**
 * The objects of the calls of the load no answer came for that nothing
 * settled, for its sweep to look at (`SweepInput.calledObjects`), as a Seed or
 * Sync run's sweep looks at the object of the call it stopped during: looked
 * at only when a record the load wrote reached it, or the target's automation
 * creates it, the call's object was looked at by no sweep, and what the call
 * left there stayed, the call named for good. Its listing, which the
 * removal's confirmation shows, is read from the same input as the sweep: it
 * lists what the sweep then takes. With them the rows each carried, which the
 * load may have written there itself (`SweepInput.unansweredRows`), and what
 * tells those rows from someone's work: their prints, when the load kept them,
 * and how far the org's clock stood ahead as the call went.
 */
export function calledOf(
  load: Pick<RecordedLoad, 'inFlight' | 'unanswered' | 'clock' | typeof CALL_PRINTS>,
): Pick<SweepInput, 'calledObjects' | 'calls'> & { unansweredRows?: UnansweredRows[] } {
  const open = callsOpenOf(load);
  if (open.length === 0) return {};
  return {
    calledObjects: [...new Set(open.map((call) => call.objectApiName))],
    unansweredRows: open.map(({ objectApiName, rows }) => ({ objectApiName, rows })),
    calls: open.map(({ objectApiName, at }) => {
      const ahead = aheadAt(load.clock, at);
      const prints = printsOfCall(load[CALL_PRINTS], { objectApiName, at });
      return {
        objectApiName,
        at,
        ...(ahead !== undefined ? { ahead } : {}),
        ...(prints ? { prints } : {}),
      };
    }),
  };
}

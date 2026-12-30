/**
 * The window the sweep of a Frozen load's removal looks through, for a load
 * the target did not date as it ended: one killed part way, read back from
 * its journal.
 *
 * Such a load is dated by the records it created, read back from the org and
 * its recycle bin, from the first `CreatedDate` to the last, as a Seed or a
 * Sync run is. Two things went wrong with that alone.
 *
 * The window ended a minute after the load's last record, and the call the
 * load was killed during went after that record: run for real, two to four
 * seconds after. Settling the call takes a window that reaches a minute past
 * the call (`callUncovered`), so no sweep could settle it, and the person was
 * sent to take the load back whole and settle it at their word. While records
 * of the load date it, the window now reaches the call, its date moved onto
 * the org's clock by how far that clock stands from this machine's
 * (`writtenSince`), as a Sync run's window reaches the call it stopped
 * during; those records are what the org's clock is then checked against
 * before the call is settled (`settleCoveredCall`).
 *
 * And once a removal, or a reload's purge, took the load's records, nothing
 * dated it any more: every sweep of it after was refused ("The target did not
 * date this run's writes"), a removal asked to sweep alone after the load was
 * taken back whole could take nothing of what came late, and a load a reload
 * kept for what its sweep left made every removal with a sweep end partial.
 * The dates the first sweep read of the records are now kept with the load
 * (`SasReferenceIdMappingStore.recordWindow`), and every sweep after it is
 * dated by them.
 *
 * The call stayed out of reach all the same: with nothing left to check the
 * org's clock against, the window was not moved to it, and the one line that
 * settled the call was the command line's, at the person's word, while every
 * load of the same data stayed refused. The dates kept check that clock as the
 * records did (`clockOff`), and the window reaches the call by them. Of a load
 * killed during its very first call, which names no record at all, the reading
 * of the org's clock its journal holds from before that call went dates it, as
 * a Sync run that created nothing is dated by its own (`writesWindow`).
 */

import type { ForgeWrittenBetween } from '@sandforge/shared';
import type { RemovalOrg } from '../forge/ForgeRunRemoval.js';
import { createdRead, orgAheadOf, writesWindow, writtenSince } from '../seed/seedRunSweep.js';
import type { RunWrites } from '../seed/seedRunSweep.js';
import { aheadAt, clockOff } from '../sync/clockReadings.js';
import { callsOpenOf, callsUnansweredOf } from './loadOpenCalls.js';
import { loadCreatedRecords } from './loadRecords.js';
import type { RecordedLoad, SasReferenceIdMappingStore } from './SasReferenceIdMappingStore.js';

/** What of a load its window is read from. */
export type LoadDated = Pick<
  RecordedLoad,
  | 'endedAt'
  | 'writtenBetween'
  | 'sweepWindow'
  | 'inFlight'
  | 'unanswered'
  | 'calls'
  | 'clock'
  | 'jobEndedAt'
>;

/** How the window of a load is read now, and kept. */
export interface LoadWindowReads {
  /** The org, its recycle bin and its clock. */
  org: Pick<RemovalOrg, 'queryDeleted' | 'serverTime'>;
  /** The records the load names now, by object: their `CreatedDate`s date it. */
  created: ReadonlyArray<{ readonly objectApiName: string; readonly ids: readonly string[] }>;
  /** Stops the read; a read stopped dates the window, and keeps nothing. */
  signal?: AbortSignal;
  /**
   * The store that keeps with the load the dates read of its records, for
   * the sweeps after them (`recordWindow`): given by a removal or a reload
   * that sweeps, never by a listing, which writes nothing.
   */
  keepIn?: Pick<SasReferenceIdMappingStore, 'recordWindow'> | undefined;
}

/**
 * The window a sweep of the load looks through: as the target dated it as it
 * ended; or from the dates of its records, read now and kept before — the
 * span of both, which no record of the load stands outside —, begun no later
 * than its first call and ended no earlier than the last call no answer came
 * for, on the org's clock, while records read now date it, or the target as
 * the load ended. That clock unread, the records' dates alone end it: a call
 * past them is then said past the window, and not settled. Nothing read now,
 * see {@link sinceItsRecordsWent}. A Bulk API job of the load read back since
 * carries it to when the org dated the job's end, which came after the load's
 * last record. Undefined when nothing dates it.
 *
 * The dates read now are kept, the first time, from a read that went through
 * all of the load's records (`LoadWindowReads.keepIn`): a window kept is never
 * widened, and never moved to the call in what is kept.
 */
export async function loadWindowOf(
  load: LoadDated,
  reads: LoadWindowReads,
): Promise<ForgeWrittenBetween | undefined> {
  if (load.writtenBetween) return toItsCalls(load, load.writtenBetween, reads);
  const read = await createdRead(reads.org, reads.created, reads.signal, undefined, 'ends');
  const now = read.written;
  if (!now) return sinceItsRecordsWent(load, reads);
  // Kept from a read that went through all the load's records: one a stop
  // cut short may have missed its first or its last.
  if (!load.sweepWindow && read.complete) {
    await reads.keepIn?.recordWindow(load.endedAt, now).catch(() => false);
  }
  return toItsCalls(load, load.sweepWindow ? spanOf(load.sweepWindow, now) : now, reads);
}

/**
 * The window of a load none of whose records is left in the org or its recycle
 * bin. The dates kept of them, carried to its last call no answer came for
 * while one is open and the org's clock is where it stood as they were dated:
 * as the journal read it before the first call went, or as it stands now. One
 * that moved since places the call nowhere, and the dates kept are the window
 * alone. Of a load that never named one, its calls on the clock its journal
 * read; undefined when it read none.
 */
async function sinceItsRecordsWent(
  load: LoadDated,
  reads: LoadWindowReads,
): Promise<ForgeWrittenBetween | undefined> {
  const kept = load.sweepWindow;
  const open = callsOpenOf(load).length > 0;
  if (!kept) {
    return open && aheadAt(load.clock, 0) !== undefined
      ? writesWindow(callsWritten(load, reads))
      : undefined;
  }
  if (!open) return kept;
  const writes = callsWritten(load, reads);
  const ahead = aheadAt(load.clock, Date.parse(writes.lastAt)) ?? (await orgAheadOf(writes));
  if (ahead === undefined) return kept;
  const { first, last } = load.calls ?? { first: undefined, last: undefined };
  if (clockOff(ahead, kept, { first, last }) !== 0) return kept;
  return toItsCalls({ ...load, clock: load.clock ?? [{ at: writes.lastAt, ahead }] }, kept, reads);
}

/** The load's calls no answer came for, as a run's writes the org's clock dates: at least one. */
function callsWritten(load: LoadDated, reads: LoadWindowReads): RunWrites & { lastAt: string } {
  const calls = callsUnansweredOf(load);
  const last = calls.reduce((a, b) => (Date.parse(b.at) > Date.parse(a.at) ? b : a));
  return {
    at: load.calls?.first ?? last.at,
    lastAt: last.at,
    serverTime: () => reads.org.serverTime(),
    ...(load.clock ? { clock: load.clock } : {}),
  };
}

/** The load's window as its records date it, carried to its last call no answer came for, and its last job. */
async function toItsCalls(
  load: LoadDated,
  dated: ForgeWrittenBetween,
  reads: LoadWindowReads,
): Promise<ForgeWrittenBetween | undefined> {
  const ended = load.jobEndedAt;
  const records =
    ended !== undefined && Date.parse(ended) > Date.parse(dated.last)
      ? { ...dated, last: ended }
      : dated;
  return callsUnansweredOf(load).length === 0
    ? records
    : writtenSince(records, callsWritten(load, reads));
}

/** The span from the earlier first of `a` and `b` to the later last. */
function spanOf(a: ForgeWrittenBetween, b: ForgeWrittenBetween): ForgeWrittenBetween {
  return {
    first: Date.parse(b.first) < Date.parse(a.first) ? b.first : a.first,
    last: Date.parse(b.last) > Date.parse(a.last) ? b.last : a.last,
  };
}

/**
 * Keep with a load the target did not date the dates of the records it names,
 * read as a removal without its sweep takes them back: the removal leaves
 * none of them named, and a sweep asked after it — of what the load's
 * automation made, of what came late — was refused for a window nothing dated
 * any more ("The target did not date this run's writes"), and ended partial.
 * Read from the org and its recycle bin by the ids the load named before the
 * removal; kept only from a read that went through them all, and never over
 * a window kept before. A read that fails keeps nothing, and the removal is
 * recorded all the same.
 *
 * @param load - The load as the removal read it, before it took its records.
 */
export async function keepLoadDates(
  load: LoadDated & Pick<RecordedLoad, 'mapping' | 'created'>,
  org: Pick<RemovalOrg, 'queryDeleted'>,
  keepIn: Pick<SasReferenceIdMappingStore, 'recordWindow'>,
  signal?: AbortSignal,
): Promise<void> {
  if (load.writtenBetween || load.sweepWindow) return;
  const created = loadCreatedRecords(load);
  if (!created.some(({ ids }) => ids.length > 0)) return;
  const read = await createdRead(org, created, signal, undefined, 'ends').catch(() => undefined);
  if (read?.written && read.complete) {
    await keepIn.recordWindow(load.endedAt, read.written).catch(() => false);
  }
}

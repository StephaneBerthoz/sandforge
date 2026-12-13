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
 * dated by them. Nothing is left then to check the org's clock against, and
 * the window is not moved to the call: a sweep takes what it finds there, and
 * the call is settled at the person's word.
 */

import type { ForgeWrittenBetween } from '@sandforge/shared';
import type { RemovalOrg } from '../forge/ForgeRunRemoval.js';
import { createdRead, writtenSince } from '../seed/seedRunSweep.js';
import type { RecordedLoad, SasReferenceIdMappingStore } from './SasReferenceIdMappingStore.js';

/** What of a load its window is read from. */
export type LoadDated = Pick<
  RecordedLoad,
  'endedAt' | 'writtenBetween' | 'sweepWindow' | 'inFlight' | 'calls'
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
 * than its first call and ended no earlier than the call it was killed
 * during, on the org's clock, while records read now date it. That clock
 * unread, or nothing read now, the records' dates alone end it: a call past
 * them is then said past the window, and not settled. Undefined when nothing
 * dates it.
 *
 * The dates read now are kept, the first time, from a read that went through
 * all of the load's records (`LoadWindowReads.keepIn`): a window kept is never
 * widened, and never moved to the call.
 */
export async function loadWindowOf(
  load: LoadDated,
  reads: LoadWindowReads,
): Promise<ForgeWrittenBetween | undefined> {
  if (load.writtenBetween) return load.writtenBetween;
  const read = await createdRead(reads.org, reads.created, reads.signal, undefined, 'ends');
  const now = read.written;
  if (!now) return load.sweepWindow;
  // Kept from a read that went through all the load's records: one a stop
  // cut short may have missed its first or its last.
  if (!load.sweepWindow && read.complete) {
    await reads.keepIn?.recordWindow(load.endedAt, now).catch(() => false);
  }
  const records = load.sweepWindow ? spanOf(load.sweepWindow, now) : now;
  const call = load.inFlight;
  if (!call) return records;
  return writtenSince(records, {
    at: load.calls?.first ?? call.at,
    lastAt: call.at,
    serverTime: () => reads.org.serverTime(),
  });
}

/** The span from the earlier first of `a` and `b` to the later last. */
function spanOf(a: ForgeWrittenBetween, b: ForgeWrittenBetween): ForgeWrittenBetween {
  return {
    first: Date.parse(b.first) < Date.parse(a.first) ? b.first : a.first,
    last: Date.parse(b.last) > Date.parse(a.last) ? b.last : a.last,
  };
}

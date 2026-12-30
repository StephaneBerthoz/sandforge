/**
 * When a Bulk API job the org no longer answers for is taken to have ended, at
 * the latest: the time its rows are priced to take, a minute's trail on. A job
 * a person says has ended, and one the org says it does not hold, are held to
 * it alike: read in error a few seconds after it went, a job may be queued.
 */

import { bulkJobSeconds } from '../../core/engine/bulkJobCost.js';

/** The org's clock and this machine's agree to the minute: what a job is given past its price. */
const TRAIL_MS = 60_000;

/** How long after its line a Bulk API job is priced to write: its wait and 60 records saved a second. */
function jobSpanMs(rows: number): number {
  return Math.ceil(bulkJobSeconds(rows, 'save') * 1000);
}

/**
 * When a job is priced to have ended, a minute's trail on, rounded up to the
 * minute: on the org's clock when `ahead` says how far it stands from this
 * machine's, in epoch milliseconds; not a number when its date does not read.
 */
export function jobPricedEnd(job: { at: string; rows: number }, ahead = 0): number {
  const ends = Date.parse(job.at) + ahead + jobSpanMs(job.rows) + TRAIL_MS;
  return Math.ceil(ends / 60_000) * 60_000;
}

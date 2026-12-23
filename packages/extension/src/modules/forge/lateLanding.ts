/**
 * When a call a clone was killed during landed in the target.
 *
 * A process killed as a call was under way leaves the org to end it: what it
 * writes is dated by when the org did, a minute after the journal's last line
 * where the target's automation is long. Read against that line, a clone
 * killed so and taken up had every record of that call read as changed since
 * the run, and what they hung from kept for them: a removal took 0 of 14.
 *
 * The part is not ended later for it: what someone changed between its last
 * line and that landing is theirs. The records of the call, found in the
 * target since, say when it landed by when they were created, a date nobody
 * changes; a record the run's user last modified in that moment is the run's.
 */
import type { ForgeRunObjectRecords } from '@sandforge/shared';
import { readRecordsById, type OrgSession } from '../dataops/RecordRemoval.js';

/** When a call landed, on the org's clock. */
export interface Landing {
  start: number;
  end: number;
}

/**
 * How long after the last record of a call was created the org may date what
 * it writes under them, its totals and what its automation changes: the
 * leeway a part's end is read with.
 */
const LANDS_FOR_MS = 10_000;

/** Whether `at` falls within `landing`. */
export function withinLanding(at: number, landing: Landing | undefined): boolean {
  return landing !== undefined && at >= landing.start && at <= landing.end;
}

/**
 * When the calls that created `found` landed, those that did after `after`,
 * the end of the part that sent them; undefined when none did, or when the
 * org does not say: what they wrote then reads as changed since the run.
 */
export async function landingAfter(
  org: Pick<OrgSession, 'query'>,
  found: readonly ForgeRunObjectRecords[] | undefined,
  after: number,
): Promise<Landing | undefined> {
  let start = Number.POSITIVE_INFINITY;
  let last = Number.NEGATIVE_INFINITY;
  for (const { objectApiName, ids } of found ?? []) {
    try {
      for (const row of await readRecordsById(org, objectApiName, ['CreatedDate'], ids)) {
        const created =
          typeof row.CreatedDate === 'string' ? Date.parse(row.CreatedDate) : Number.NaN;
        if (!(created > after)) continue;
        start = Math.min(start, created);
        last = Math.max(last, created);
      }
    } catch {
      // Not told by these: the others may.
    }
  }
  return start <= last ? { start, end: last + LANDS_FOR_MS } : undefined;
}

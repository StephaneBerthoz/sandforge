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
 * changes. They alone are read against that moment: nobody can have changed
 * them before it. A record that was there already, which the org dated anew
 * as it wrote under it, may have been changed by someone while the clone was
 * stopped, and that date covers theirs: it stays, and the removal says why.
 *
 * A clone never taken up is dated from its journal, and does end with that
 * landing. What the org dated in between tells who modified it last: a record
 * someone else than the run's user did is theirs ({@link changedOnceStopped}).
 * One the call dated anew after them no longer says so, and goes.
 */
import type { ForgeRunObjectRecords } from '@sandforge/shared';
import { readRecordsById, type OrgSession } from '../dataops/RecordRemoval.js';

/** When a call landed, on the org's clock, and what it wrote. */
export interface Landing {
  start: number;
  end: number;
  /** Keys of the records it created, and of those the platform copied from them. */
  created: Set<string>;
}

/**
 * How long after the last record of a call was created the org may date the
 * others anew, its automation going on: the leeway a part's end is read with.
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
  const written = new Set<string>();
  for (const { objectApiName, ids } of found ?? []) {
    try {
      for (const row of await readRecordsById(org, objectApiName, ['CreatedDate'], ids)) {
        const created =
          typeof row.CreatedDate === 'string' ? Date.parse(row.CreatedDate) : Number.NaN;
        if (!(created > after)) continue;
        start = Math.min(start, created);
        last = Math.max(last, created);
        if (typeof row.Id === 'string') written.add(row.Id.slice(0, 15));
      }
    } catch {
      // Not told by these: the others may.
    }
  }
  return start <= last ? { start, end: last + LANDS_FOR_MS, created: written } : undefined;
}

/**
 * Of the records `ids` of a run, of one object, modified after the run had
 * stopped writing and no later than its last call landed, the keys of those
 * its user did not leave so: someone changed them meanwhile. One whose last
 * modifier the org does not say is told by its dates: never modified since it
 * was created, it is the run's; any other is taken for theirs.
 *
 * @param user - The user the run wrote as, when it is known.
 */
export async function changedOnceStopped(
  org: Pick<OrgSession, 'query'>,
  objectApiName: string,
  ids: readonly string[],
  user: string | undefined,
): Promise<Set<string>> {
  const theirs = new Set(ids.map((id) => id.slice(0, 15)));
  const read = async (
    columns: readonly string[],
    runs: (row: Record<string, unknown>) => boolean,
  ): Promise<boolean> => {
    try {
      for (const row of await readRecordsById(org, objectApiName, columns, ids)) {
        if (typeof row.Id === 'string' && runs(row)) theirs.delete(row.Id.slice(0, 15));
      }
      return true;
    } catch {
      return false;
    }
  };
  const byAuthor = await read(
    ['LastModifiedById'],
    (row) =>
      user !== undefined &&
      typeof row.LastModifiedById === 'string' &&
      row.LastModifiedById.slice(0, 15) === user.slice(0, 15),
  );
  if (!byAuthor || user === undefined) {
    await read(
      ['CreatedDate', 'LastModifiedDate'],
      (row) => Date.parse(String(row.LastModifiedDate)) <= Date.parse(String(row.CreatedDate)),
    );
  }
  return theirs;
}

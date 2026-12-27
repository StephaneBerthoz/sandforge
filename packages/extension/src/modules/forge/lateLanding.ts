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
 * changes. They alone are read so, each against the save that created it:
 * nobody can have changed them before it, and one changed after it, by hand
 * as the run's own user, is that person's. A record that was there already,
 * which the org dated anew as it wrote under it, may have been changed by
 * someone while the clone was stopped, and that date covers theirs: it stays,
 * and the removal says why.
 *
 * A clone never taken up is dated from its journal, and does end with that
 * landing. What the org dated in between tells who modified it last: a record
 * someone else than the run's user did is theirs ({@link changedOnceStopped}).
 * One that call dated anew no longer says so: it stays too, counted apart, as
 * of a run taken up. Gone with the run, an order took along what a colleague
 * had typed in it while its last item was landing, and nothing said so.
 */
import type { ForgeRunObjectRecords } from '@sandforge/shared';
import { readRecordsById, type OrgSession } from '../dataops/RecordRemoval.js';
import { SAME_SAVE_MS } from './sweepTies.js';

/**
 * How long past when the run stopped a call may end and still be read as
 * ended with it: the drift of one clock from the other, the second the org
 * rounds its dates to, and a call of an ordinary length.
 */
export const LATE_BY_MS = 10_000;

/** A call that landed once its run had stopped, for one whose end it is. */
export interface LateCall {
  /** From when what is modified no longer tells the run's writes from it, on the org's clock. */
  after: number;
  /** When the run began: a record created before it copies the date of its source. */
  start: number;
  /** The objects it wrote: a copied date does not tell its records from those there before. */
  objects: readonly string[];
}

/** Of the records modified once a run had stopped, by key, those a removal of it keeps. */
export interface ChangedOnceStopped {
  /** Those someone changed meanwhile. */
  theirs: Set<string>;
  /** Those there before the call that landed late, which the org dated anew: whether someone changed them too is not told. */
  redated: Set<string>;
}

/** When a call landed, on the org's clock, and what it wrote. */
export interface Landing {
  start: number;
  /** The end of the save that created the last of its records. */
  end: number;
  /**
   * The saves that created them, in order, those that ran into one another as
   * one. The org may end a call in several, minutes apart: what someone made
   * between two of them, as the run's own user too, is not the call's.
   */
  saves: Array<{ start: number; end: number }>;
  /**
   * By key, the records it created, and those the platform copied from them,
   * with the end of the save that did: modified later, one changed since.
   */
  created: Map<string, number>;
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
  const written = new Map<string, number>();
  for (const { objectApiName, ids } of found ?? []) {
    try {
      for (const row of await readRecordsById(org, objectApiName, ['CreatedDate'], ids)) {
        const created =
          typeof row.CreatedDate === 'string' ? Date.parse(row.CreatedDate) : Number.NaN;
        if (!(created > after)) continue;
        if (typeof row.Id === 'string') written.set(row.Id.slice(0, 15), created + SAME_SAVE_MS);
      }
    } catch {
      // Not told by these: the others may.
    }
  }
  const saves: Landing['saves'] = [];
  for (const end of [...new Set(written.values())].sort((a, b) => a - b)) {
    const [start, before] = [end - SAME_SAVE_MS, saves.at(-1)];
    if (before && start <= before.end) before.end = end;
    else saves.push({ start, end });
  }
  const [first, last] = [saves.at(0), saves.at(-1)];
  return first && last ? { start: first.start, end: last.end, saves, created: written } : undefined;
}

/**
 * Of the records `ids` of a run, of one object, modified after the run had
 * stopped writing and no later than its last call landed, the keys of those
 * its user did not leave so: someone changed them meanwhile. One whose last
 * modifier the org does not say is told by its dates: never modified since it
 * was created, it is the run's; any other is taken for theirs. With them,
 * those of the run's user a call that landed late (`late`) dated anew.
 *
 * @param user - The user the run wrote as, when it is known.
 */
export async function changedOnceStopped(
  org: Pick<OrgSession, 'query'>,
  objectApiName: string,
  ids: readonly string[],
  user: string | undefined,
  late?: LateCall,
): Promise<ChangedOnceStopped> {
  const theirs = new Set(ids.map((id) => id.slice(0, 15)));
  const redated = new Set<string>();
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
  const datedAnew = (row: Record<string, unknown>): boolean => {
    if (!late || !(Date.parse(String(row.LastModifiedDate)) > late.after)) return false;
    const created = Date.parse(String(row.CreatedDate));
    if (created > late.after) return false;
    return !(created < late.start && late.objects.includes(objectApiName));
  };
  const byAuthor = await read(
    ['LastModifiedById', ...(late ? ['CreatedDate', 'LastModifiedDate'] : [])],
    (row) => {
      const itsUser =
        user !== undefined &&
        typeof row.LastModifiedById === 'string' &&
        row.LastModifiedById.slice(0, 15) === user.slice(0, 15);
      if (itsUser && datedAnew(row)) redated.add(String(row.Id).slice(0, 15));
      return itsUser;
    },
  );
  if (!byAuthor || user === undefined) {
    await read(
      ['CreatedDate', 'LastModifiedDate'],
      (row) => Date.parse(String(row.LastModifiedDate)) <= Date.parse(String(row.CreatedDate)),
    );
  }
  return { theirs, redated };
}

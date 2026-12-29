/**
 * What someone else changed of the records a restore is about to write,
 * since it read them: their dates read again right before the call.
 *
 * A restore reads up to 2,000 records together, then writes them 200 at a
 * time, each write with its triggers and flows: what someone changed while
 * the first went was written over by the last, and nothing told it, the
 * record's own date being the restore's from then on. Read again for each
 * call, what is left is the moment between that read and the write: a REST
 * collection takes no condition on a record's date, so nothing closes it.
 */

import type { RemovalOrg } from '../forge/ForgeRunRemoval.js';
import { idLists, RECORDS_PER_CALL } from '../dataops/RecordRemoval.js';

/** A record a restore is about to write, as it read it. */
export interface ReadRecord {
  Id: string;
  LastModifiedDate?: unknown;
  /** Absent when the restore did not read who changed it last. */
  LastModifiedById?: unknown;
}

/** Who last modified a record someone changed since it was read, and when; NaN where the org gave no date. */
export interface ChangedSince {
  by?: string;
  at: number;
}

/** The first fifteen characters of an id, which name a record whichever length it is written in. */
const keyOf = (id: string): string => id.slice(0, 15);

/**
 * Of `records`, by key, those someone else changed since they were read, with
 * who did: dated otherwise now, or by another user, and last changed by none
 * of `own`, the restore's own writers — its automation restamps what it writes
 * under. A record the org no longer gives is none of them: its write answers
 * why.
 *
 * @param object - The object's API name, checked as an identifier.
 * @throws When the org does not answer: nothing may be written on it.
 */
export async function changedSinceRead(
  org: Pick<RemovalOrg, 'query'>,
  object: string,
  records: readonly ReadRecord[],
  own: ReadonlySet<string>,
): Promise<Map<string, ChangedSince>> {
  const read = new Map(records.map((record) => [keyOf(record.Id), record]));
  const changed = new Map<string, ChangedSince>();
  for (const list of idLists(
    records.map((record) => record.Id),
    RECORDS_PER_CALL,
  )) {
    const answer = await org.query(
      `SELECT Id, LastModifiedDate, LastModifiedById FROM ${object} WHERE Id IN (${list})`,
    );
    for (const row of answer.records as Array<Record<string, unknown>>) {
      if (typeof row.Id !== 'string') continue;
      const before = read.get(keyOf(row.Id));
      if (!before) continue;
      const by = typeof row.LastModifiedById === 'string' ? keyOf(row.LastModifiedById) : undefined;
      if (by !== undefined && own.has(by)) continue;
      const at = Date.parse(String(row.LastModifiedDate ?? ''));
      const redated = at !== Date.parse(String(before.LastModifiedDate ?? ''));
      // Two changes of one second carry one date: another user tells them apart.
      const byAnother =
        typeof before.LastModifiedById === 'string' && by !== keyOf(before.LastModifiedById);
      if (!redated && !byAnother) continue;
      const who = typeof row.LastModifiedById === 'string' ? { by: row.LastModifiedById } : {};
      changed.set(keyOf(row.Id), { ...who, at });
    }
  }
  return changed;
}

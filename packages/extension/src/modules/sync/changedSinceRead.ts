/**
 * What someone else changed of the records a restore is about to write,
 * since it read them: their dates read again right before the call.
 *
 * A restore reads up to 2,000 records together, then writes them 200 at a
 * time, each write with its triggers and flows: what someone changed while
 * the first went was written over by the last, and nothing told it, the
 * record's own date being the restore's from then on. Read again for each
 * call, what is left is the moment between that read and the write, which the
 * date the write carries closes (`updateUnlessChanged`): the org refuses what
 * was changed in it, and that is read again here too.
 */

import { orgDateOf, type RecordRead } from '../../core/common/updateUnlessChanged.js';
import type { RemovalOrg } from '../forge/ForgeRunRemoval.js';
import { idLists, RECORDS_PER_CALL } from '../dataops/RecordRemoval.js';

/** A record a restore is about to write, as it read it. */
export interface ReadRecord {
  Id: string;
  /** Absent once the restore wrote it itself: what it is dated now is taken for its own. */
  LastModifiedDate?: unknown;
  /** Absent when the restore did not read who changed it last. */
  LastModifiedById?: unknown;
  /** Set once someone changed it while its write waited for the connection to come back, whoever the org names. */
  changedAsItWaited?: boolean;
}

/** Who last modified a record someone changed since it was read, and when; NaN where the org gave no date. */
export interface ChangedSince {
  by?: string;
  at: number;
}

/** The first fifteen characters of an id, which name a record whichever length it is written in. */
const keyOf = (id: string): string => id.slice(0, 15);

/**
 * `records` as the org dates them now, by key, those someone else changed
 * since they were read with who did: dated otherwise now, or by another user,
 * and last changed by none of `own`, the restore's own writers — its
 * automation restamps what it writes under —, or changed as its write waited
 * for the connection to come back. A record the org no longer gives
 * is not among them: its write answers why.
 *
 * @param object - The object's API name, checked as an identifier.
 * @param saysWho - Whether the object says who last changed its records: of
 *   one that does not, whatever is dated otherwise now is someone's.
 * @throws When the org does not answer: nothing may be written on it.
 */
export async function changedSinceRead(
  org: Pick<RemovalOrg, 'query'>,
  object: string,
  records: readonly ReadRecord[],
  own: ReadonlySet<string>,
  saysWho = true,
): Promise<Map<string, RecordRead<ChangedSince>>> {
  const read = new Map(records.map((record) => [keyOf(record.Id), record]));
  const dated = new Map<string, RecordRead<ChangedSince>>();
  const who = saysWho ? ', LastModifiedById' : '';
  for (const list of idLists(
    records.map((record) => record.Id),
    RECORDS_PER_CALL,
  )) {
    const answer = await org.query(
      `SELECT Id, LastModifiedDate${who} FROM ${object} WHERE Id IN (${list})`,
    );
    for (const row of answer.records as Array<Record<string, unknown>>) {
      if (typeof row.Id !== 'string') continue;
      const before = read.get(keyOf(row.Id));
      if (!before) continue;
      const by = typeof row.LastModifiedById === 'string' ? keyOf(row.LastModifiedById) : undefined;
      const at = Date.parse(String(row.LastModifiedDate ?? ''));
      const readAt = Date.parse(String(before.LastModifiedDate ?? ''));
      const redated = Number.isFinite(readAt) && at !== readAt;
      // Two changes of one second carry one date: another user tells them apart.
      const byAnother =
        saysWho &&
        typeof before.LastModifiedById === 'string' &&
        by !== keyOf(before.LastModifiedById);
      const theirs =
        before.changedAsItWaited === true ||
        ((redated || byAnother) && !(by !== undefined && own.has(by)));
      dated.set(keyOf(row.Id), {
        at: orgDateOf(row),
        ...(theirs
          ? {
              theirs: {
                ...(typeof row.LastModifiedById === 'string' ? { by: row.LastModifiedById } : {}),
                at,
              },
            }
          : {}),
      });
    }
  }
  return dated;
}

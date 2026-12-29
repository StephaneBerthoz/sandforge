/**
 * What the restore of a backup tells the maskings left stopped of the records
 * it brings back from the recycle bin: those it asks for, and those that come
 * back with them.
 *
 * The contacts of a deleted account come back with it. A restore told the
 * maskings of the records its backup holds: of a backup of accounts alone,
 * their contacts came back in clear behind a masking that had passed them,
 * and its resume left them so. What a backup does not hold is looked for in
 * the recycle bin, as the other acts do (`comesAlong.ts`).
 */

import type { Connection } from 'jsforce';

import { CLOCK_LEEWAY_MS } from '../forge/ForgeRunRemoval.js';
import { idKey } from '../forge/sample/sampleRank.js';
import { orgAheadOf } from '../sync/SyncRunRestore.js';
import { tellingWhatComesAlong, type BinReads } from './comesAlong.js';
import type { MaskingsTold } from './maskingsTold.js';
import { orgSession } from './RecordRemoval.js';
import type { MaskingNotice } from './restoredRuns.js';

/** What says when the records of a backup were read. */
export interface BackupRead {
  /** When its read began; absent from a backup taken before it was kept. */
  readFrom?: string;
  /** When its read ended; of what a Sync run wrote over, when the run first kept some. */
  timestamp?: string;
  origin?: string;
}

/**
 * An instant every record of a backup was in the org at, or after, on this
 * machine's clock: one that is in the recycle bin now was deleted since. The
 * first of all dates when the backup does not say.
 *
 * @param set - Of a set of slices, when it was begun.
 */
export function inTheOrgFrom(backup: BackupRead, set?: { startedAt: string }): string {
  return (
    set?.startedAt ??
    backup.readFrom ??
    (backup.origin === 'sync' ? backup.timestamp : undefined) ??
    new Date(0).toISOString()
  );
}

/** What a restore tells as it brings records back. */
export interface RestoreTelling {
  /** Told of records of an object just before the call that brings them back. */
  before(objectApiName: string, ids: readonly string[]): Promise<void>;
  /** What could not be looked for, a sentence each, with what to do. */
  notes(): string[];
  /** The same, each by the code the panel words it by. */
  notices(): MaskingNotice[];
}

/**
 * What a restore tells `maskings` through, each record once: one the backup
 * holds may come back with its parent as well. Nothing more is asked of the
 * org when none is left stopped.
 *
 * @param describe - The describes the restore already reads.
 * @param from - As {@link inTheOrgFrom} gives it.
 */
export function tellingRestore(
  maskings: Pick<MaskingsTold, 'before' | 'goneThrough'>,
  conn: Connection,
  describe: BinReads['describe'],
  from: string,
): RestoreTelling {
  const session = orgSession(conn, 'dataops:rollback');
  const told = new Set<string>();
  const once: Pick<MaskingsTold, 'before' | 'goneThrough'> = {
    goneThrough: (heldAt) => maskings.goneThrough(heldAt),
    before: async (objectApiName, rows, undeleted, heldAt) => {
      const untold = rows.filter(({ id }) => !told.has(idKey(id)));
      if (untold.length === 0) return;
      await maskings.before(objectApiName, untold, undeleted, heldAt);
      for (const { id } of untold) told.add(idKey(id));
    },
  };
  const serverTime = async (): Promise<string> => (await conn.soap.getServerTimestamp()).timestamp;
  const along = tellingWhatComesAlong(
    once,
    {
      describe,
      describeGlobal: () => session.describeGlobal(),
      queryDeleted: (soql) => session.query(soql, { scanAll: true }),
    },
    // The restore's own call follows, for the records told here.
    async () => undefined,
    { heldAt: from, aheadMs: async () => (await orgAheadOf({ serverTime })) - CLOCK_LEEWAY_MS },
  );
  return {
    before: async (objectApiName, ids) => {
      await along.undelete([...ids]);
      await once.before(
        objectApiName,
        ids.map((id) => ({ id })),
        true,
      );
    },
    notes: along.notes,
    notices: along.notices,
  };
}

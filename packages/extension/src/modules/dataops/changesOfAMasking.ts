/**
 * What a masking run gives {@link ChangedSinceSnapshot}: where its snapshots
 * keep what records held since, and how its org says who changed them.
 */

import type { ForgeTargetAutomation } from '@sandforge/shared';
import type { OrgClock } from '../../core/common/orgClock.js';
import type { PagedReads } from '../../core/common/soqlQueryHelper.js';
import type { ConfigStore } from '../../core/storage/ConfigStore.js';
import { idKey } from '../forge/sample/sampleRank.js';
import { soqlDateTimeOf } from '../sync/SyncDelta.js';
import { rowsById } from './archivedActivities.js';
import {
  ChangedSinceSnapshot,
  lastChangesIn,
  lastChangesStatement,
  mayWriteOthers,
  type ChangesOfARun,
} from './changedSinceSnapshot.js';
import type { MaskingCheckpoint } from './MaskingCheckpointStore.js';
import { maskingPage } from './maskingPages.js';
import type { BackupSlice } from './slices/backupSet.js';

type Row = Record<string, unknown>;

/** The masking run it is of. */
export interface MaskingOfChanges {
  orgId: string;
  conn: PagedReads;
  /** Where the lines are kept, beside the rows of the snapshots. */
  kept: { since: ChangesOfARun['lines']; keepSince: ChangesOfARun['keep'] };
  config: Pick<ConfigStore, 'get' | 'getKeysByPrefix'>;
  /** What the org runs as it writes; undefined when it was not read. */
  automation?: ForgeTargetAutomation;
  clock: OrgClock;
  runUser: ChangesOfARun['runUser'];
  /** Whether the run may send so many requests more, before each it does without. */
  may: (requests: number) => boolean;
  /** Told of each request answered. */
  asked: (what: string) => void;
  /** The run it carries on. */
  resumed?: MaskingCheckpoint;
  /** When its snapshot, or the first of its slices, began to be read. */
  takenAt?: string;
}

/** What a snapshot says of itself, as far as another masking's is told by it. */
interface SnapshotKept {
  orgId?: string;
  timestamp?: string;
  setId?: string;
  masking?: unknown;
  objects?: ReadonlyArray<{ objectApiName: string }>;
}

/** What tells, for a masking run, what someone changed on its records since its snapshot was read. */
export function changesOfAMasking(of: MaskingOfChanges): ChangedSinceSnapshot {
  const { conn, resumed, clock } = of;
  const startedAt = Date.now();
  return new ChangedSinceSnapshot({
    lines: (...asked) => of.kept.since(...asked),
    keep: (...asked) => of.kept.keepSince(...asked),
    automated: of.automation === undefined || mayWriteOthers(of.automation),
    runUser: of.runUser,
    lastChanges: async (objectApiName, ids) => {
      if (!of.may(2)) return undefined;
      const taken = Date.parse(of.takenAt ?? '');
      const since = Number.isFinite(taken)
        ? soqlDateTimeOf(new Date(taken + (await clock.aheadMs()) - 60_000).toISOString())
        : undefined;
      try {
        const soql = lastChangesStatement(objectApiName, ids, since);
        const rows = await rowsById(conn, objectApiName, soql);
        of.asked(`dataops:anonymize who changed ${objectApiName}`);
        return lastChangesIn(rows);
      } catch {
        // Not told: what changed is kept in doubt, or left as the snapshot has it.
        return undefined;
      }
    },
    ...(resumed
      ? {
          resumed: {
            stoppedAt: resumed.savedAt,
            startedAt,
            rebuilt: resumed.rebuilt === true,
            maskedByAnother: (objectApiName) => maskedByAnother(of, resumed, objectApiName),
            aheadMs: () => clock.aheadMs(),
          },
        }
      : {}),
  });
}

/** Whether a snapshot of another masking of the object was taken here since this one's was. */
function maskedByAnother(
  { config, orgId, takenAt }: MaskingOfChanges,
  resumed: MaskingCheckpoint,
  objectApiName: string,
): boolean {
  return config.getKeysByPrefix('backup:').some((key) => {
    const id = key.slice('backup:'.length);
    if (id.includes(':') || id === `${resumed.id}-snapshot`) return false;
    const other = config.get<SnapshotKept>(key);
    if (other?.orgId !== orgId) return false;
    if (other.masking === undefined && other.setId === undefined) return false;
    if (other.setId !== undefined && other.setId === resumed.setId) return false;
    if ((other.timestamp ?? '') < (takenAt ?? resumed.savedAt)) return false;
    return (other.objects ?? []).some((o) => o.objectApiName === objectApiName);
  });
}

/**
 * The records of a slice past the one its masking stopped at that changed
 * since the slice was read, by Id, as the org holds them now: a slice is
 * masked from its snapshot's file, which holds what they held then.
 *
 * @param may - Whether the run may send one request more; undefined is answered when it may not.
 */
export async function changedInSlice(
  conn: PagedReads,
  objectApiName: string,
  fields: string,
  slice: Pick<BackupSlice, 'lastId' | 'readSince' | 'afterId'>,
  afterId: string | undefined,
  pageSize: number,
  may: () => boolean,
  asked: (what: string) => void,
): Promise<Map<string, Row> | undefined> {
  const changed = new Map<string, Row>();
  if (slice.lastId === undefined) return changed;
  const conditions = [
    `Id <= '${slice.lastId}'`,
    ...(slice.readSince !== undefined
      ? [`LastModifiedDate >= ${soqlDateTimeOf(slice.readSince)}`]
      : []),
  ].join(' AND ');
  let after = afterId ?? slice.afterId;
  for (;;) {
    if (!may()) return undefined;
    const page = await maskingPage(conn, objectApiName, fields, pageSize, after, conditions);
    asked(`dataops:anonymize query ${objectApiName}`);
    for (const row of page.records) changed.set(idKey(String(row.Id)), row);
    after = page.records.at(-1)?.Id as string | undefined;
    if (!page.truncated || after === undefined) return changed;
  }
}

/** The slice a masking stopped in: the one it had begun to mask, or the last it finished. */
export function sliceStoppedIn(slices: readonly BackupSlice[]): BackupSlice | undefined {
  return slices.find((slice) => slice.state === 'masking') ?? slices.at(-1);
}

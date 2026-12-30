/**
 * What a restore that names a set of slices reads, and why it is refused.
 *
 * A set is restored as one backup whose parts are its slices, each read from
 * its own snapshot, in the order `restoreOrder.ts` gives; a slice named alone,
 * as its set's slice.
 */

import { SLICE_REFUSAL } from '@sandforge/shared';

import type { BackupSet, BackupSetStore, BackupSlice } from './backupSet.js';
import { slicesToRestore } from './restoreOrder.js';

/** One part of a restore: an object of a backup, or a slice of a set, each read from its own snapshot. */
export interface RestorePart {
  snapshotId: string;
  objectApiName: string;
  recordCount: number;
  /** Of a set, the slice: noted once it is written back whole. */
  slice?: BackupSlice;
}

/** A slice of a set a restore did not read again: restored before, and not asked for again. */
export interface SliceSkipped {
  index: number;
  objectApiName: string;
  restored: number;
  failed: number;
  unchanged: number;
  skipped: true;
}

/** A set as a restore reads a backup's metadata. */
export interface SetAsBackup {
  orgId: string;
  organizationId?: string;
  timestamp: string;
  totalRecords: number;
  objects: Array<{ objectApiName: string; recordCount: number }>;
}

/** What a restore reads of a set, or why it reads nothing. */
export type RestoreOfSet =
  | { set?: BackupSet; meta?: SetAsBackup; parts?: RestorePart[]; skipped?: SliceSkipped[] }
  | { refused: { code: string; message: string } };

/** Where the sets are kept, and how the ways out of a refusal are named to whoever reads it. */
export interface RestoreOfSetDeps {
  sets: Pick<BackupSetStore, 'get'>;
  /** How the run of a set still open is resumed, and given up. */
  ways: (setId: string) => { resume: string; abandon: string };
  /** What restores again the slices restored already. */
  rewriteAll: string;
}

/**
 * Of a restore that names a set of slices — or a slice of one, as its
 * set's —, the backup it reads as: the set's objects, and its slices as
 * parts, each from its own snapshot, in their order. Every slice not
 * restored yet, the ones asked for, or every one with `rewriteAll`. Refused
 * for a masking set still open, whose run would mask over what the restore
 * puts back, for a slice the set does not hold, and when every slice was
 * restored already. Nothing for a backup that is no set.
 *
 * @param kept - The backup's own metadata, when one is kept under that id.
 */
export function restoreOfSet(
  payload: { orgId: string; operationId: string; slices?: number[]; rewriteAll?: boolean },
  kept: { origin?: string; setId?: string; slice?: { index: number } } | undefined,
  deps: RestoreOfSetDeps,
): RestoreOfSet {
  const setId =
    kept === undefined ? payload.operationId : kept.origin === 'slice' ? kept.setId : undefined;
  if (setId === undefined) {
    return payload.slices
      ? {
          refused: {
            code: 'NOT_A_SLICE_SET',
            message:
              `Backup ${payload.operationId} holds no slices: restore it whole, without naming ` +
              'a slice.',
          },
        }
      : {};
  }
  const set = deps.sets.get(setId);
  if (!set || set.orgId !== payload.orgId) return {};
  if (set.kind === 'masking' && set.state === 'open') {
    const ways = deps.ways(set.setId);
    return {
      refused: {
        code: SLICE_REFUSAL.runOpen,
        message:
          `Set ${set.setId} is still open: its masking run stopped part way, and resumed it ` +
          `would mask again over what a restore puts back. Give it up first (${ways.abandon}), ` +
          `then restore it; or resume it to its end (${ways.resume}). Nothing was written.`,
      },
    };
  }
  const asked = payload.slices ?? (kept?.slice ? [kept.slice.index] : undefined);
  const taken = slicesToRestore(set);
  const unknown = (asked ?? []).filter((n) => !taken.some((t) => t.slice.index === n));
  if (unknown.length > 0) {
    return {
      refused: {
        code: 'SLICE_NOT_FOUND',
        message:
          `Set ${set.setId} holds no slice ${unknown.join(', ')}: its slices are ` +
          `${
            taken
              .map((t) => t.slice.index)
              .sort((a, b) => a - b)
              .join(', ') || 'none'
          }. ` +
          'Nothing was written.',
      },
    };
  }
  const chosen = asked ? taken.filter((t) => asked.includes(t.slice.index)) : taken;
  const again = (t: (typeof taken)[number]): boolean =>
    asked !== undefined || payload.rewriteAll === true || t.slice.restoredAt === undefined;
  const parts = chosen.filter(again).map((t): RestorePart => ({
    snapshotId: t.slice.snapshotId,
    objectApiName: t.objectApiName,
    recordCount: t.slice.rows,
    slice: t.slice,
  }));
  const skipped = chosen
    .filter((t) => !again(t))
    .map((t): SliceSkipped => ({
      index: t.slice.index,
      objectApiName: t.objectApiName,
      restored: 0,
      failed: 0,
      unchanged: 0,
      skipped: true,
    }));
  if (parts.length === 0 && skipped.length > 0) {
    const last = skipped
      .map((sk) => taken.find((t) => t.slice.index === sk.index)?.slice.restoredAt ?? '')
      .sort()
      .at(-1);
    return {
      refused: {
        code: 'NOTHING_TO_RESTORE',
        message:
          `Every slice of set ${set.setId} was restored already (the last on ${last}): ` +
          `nothing was written. ${deps.rewriteAll} restores them again.`,
      },
    };
  }
  const objects = set.objects
    .map((o) => ({
      objectApiName: o.objectApiName,
      recordCount: parts
        .filter((pt) => pt.objectApiName === o.objectApiName)
        .reduce((sum, pt) => sum + pt.recordCount, 0),
    }))
    .filter((o) => parts.some((pt) => pt.objectApiName === o.objectApiName));
  return {
    set,
    meta: {
      orgId: set.orgId,
      ...(set.organizationId !== undefined ? { organizationId: set.organizationId } : {}),
      timestamp: set.startedAt,
      totalRecords: objects.reduce((sum, o) => sum + o.recordCount, 0),
      objects,
    },
    parts,
    skipped,
  };
}

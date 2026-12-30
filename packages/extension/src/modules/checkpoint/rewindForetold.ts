/**
 * How a rewind ends by what still differs once it is through, and what its
 * preview knows already it would leave: a lead converted since, a record its
 * plan keeps for what hangs from it, an object no read could open. The dry run
 * named each and ended as if nothing would differ, where the rewind it was of
 * ended partial.
 */

import type { RewindCannotUndoReason, RewindDiff, RewindSelectionPlan } from '@sandforge/shared';
import { remadeRefused } from '@sandforge/shared';
import { previewTotals } from './rewindBounds.js';

/**
 * What a rewind cannot take back and ends partial on, each time: it differs
 * still from the checkpoint. What is gone for good is not, which every rewind
 * of the checkpoint would end partial on, nor a file's newer version.
 */
export type LeftDiffering = Exclude<RewindCannotUndoReason, 'goneForGood' | 'newFileVersion'>;

const leftDiffering = (reason: RewindCannotUndoReason): reason is LeftDiffering =>
  reason !== 'goneForGood' && reason !== 'newFileVersion';

/**
 * How a rewind that went through ends: `differs`, how many kinds of records
 * or objects still differ or could not be read, and whether it did anything.
 */
export function rewindEndedLeaving(
  differs: number,
  did: boolean,
): 'success' | 'partial' | 'failure' {
  if (differs === 0) return 'success';
  return did ? 'partial' : 'failure';
}

/** Records of one object a rewind would leave differing, by its preview, with why. */
export interface RewindStays {
  objectApiName: string;
  /** How many; absent of an object no read could open. */
  count?: number;
  why: LeftDiffering | RewindSelectionPlan['left'][number]['reason'] | 'remakeRefused' | 'unread';
}

/** What a rewind would do and leave, as its preview read it. */
export interface RewindRead {
  /** The preview's diff, as the rewind's flags and objects leave it to be done. */
  diff: Pick<RewindDiff, 'objects' | 'unread'>;
  /** What a rewind of some objects, or one that keeps what records outside hang from, leaves. */
  plan?: Pick<RewindSelectionPlan, 'left' | 'objects'>;
  /** Whether it writes anything, a file's link among them. */
  writes: boolean;
}

/** What the rewind `read` is of would leave differing, by object and by why. */
export function rewindStaysOf({ diff, plan }: Omit<RewindRead, 'writes'>): RewindStays[] {
  const picked = plan ? new Set(plan.objects) : undefined;
  return [
    ...diff.objects.flatMap(({ objectApiName, cannotUndo, toRecreateRequired }): RewindStays[] => {
      const refused = toRecreateRequired?.refused?.count ?? 0;
      return [
        ...cannotUndo.flatMap(({ reason, count }): RewindStays[] =>
          count > 0 && leftDiffering(reason) ? [{ objectApiName, count, why: reason }] : [],
        ),
        ...(refused > 0 ? [{ objectApiName, count: refused, why: 'remakeRefused' as const }] : []),
      ];
    }),
    // Of an object not picked, what is left is counted apart, and ends nothing;
    // a row whose key another holds waits for the second pass, which brings it back.
    ...(plan?.left ?? [])
      .filter(
        ({ objectApiName, reason, count }) =>
          count > 0 && reason !== 'keyTaken' && picked?.has(objectApiName) !== false,
      )
      .map(({ objectApiName, reason, count }) => ({ objectApiName, count, why: reason })),
    ...diff.unread.map(({ objectApiName }) => ({ objectApiName, why: 'unread' as const })),
  ];
}

/** How the rewind `read` is of would end, nothing changing meanwhile: by the rule it ends by itself. */
export function foretoldRewindStatus(read: RewindRead): 'success' | 'partial' | 'failure' {
  const { toDelete, toGiveBack, toBringBack, toRecreate } = previewTotals(read.diff);
  const refused = remadeRefused(read.diff.objects);
  // One whose every write is a record made again that the org refuses does nothing.
  const onlyRefused =
    refused > 0 && toDelete + toGiveBack + toBringBack === 0 && toRecreate <= refused;
  return rewindEndedLeaving(rewindStaysOf(read).length, !(read.writes && onlyRefused));
}

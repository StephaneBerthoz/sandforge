/**
 * How the removal of a Sync run its preview reads would end: by the rule the
 * removal itself ends by, what it gives back and brings back counted with
 * what it deletes (`withRestore`, `withUndelete`).
 */

import type { ForgeUndoStatus } from '@sandforge/shared';
import { previewedResult, type PreviewedObject } from '../forge/previewedRemoval.js';
import { removalStatus } from '../forge/removalOutcome.js';
import { withRestore, withUndelete } from './SyncRunRemoval.js';

/** What a preview says it would give back of one object, and leave as it is. */
export interface PreviewedGiveBack {
  objectApiName: string;
  /** The records it sets out to give back their values from before the run. */
  upTo: number;
  toGiveBack?: number;
  keptChanged?: number;
  keptRedated?: number;
  keptChangedDuring?: number;
  alreadyGone?: number;
  unread?: number;
  underway?: number;
}

/** What a preview says it would bring back of one object, and cannot. */
export interface PreviewedBringBack {
  objectApiName: string;
  upTo: number;
  notComingBack?: number;
  madeAgain?: number;
  underway?: number;
}

/** Of one object, the records a removal would leave holding what the run wrote over them. */
export function notGivenBack(object: PreviewedGiveBack): number {
  return (object.keptChanged ?? 0) + (object.unread ?? 0) + (object.underway ?? 0);
}

/** Of one object, the records the run deleted that a removal would leave deleted. */
export function notBroughtBack(object: PreviewedBringBack): number {
  return (object.notComingBack ?? 0) + (object.underway ?? 0);
}

/**
 * How the removal a preview read would end, the org refusing nothing of what
 * it sends: partial, or a failure, while it leaves a record of the run in the
 * org, one it wrote over with the run's values, or one it deleted deleted.
 */
export function previewedSyncStatus(preview: {
  objects: readonly PreviewedObject[];
  /** `notKept`: records of every object together whose values from before the run are no longer kept. */
  giveBack?: { objects: readonly PreviewedGiveBack[]; notKept?: number };
  bringBack?: readonly PreviewedBringBack[];
}): ForgeUndoStatus {
  const deleted = preview.objects.map(previewedResult);
  const notKept = preview.giveBack?.notKept ?? 0;
  const none = { alreadyGone: 0, keptChanged: 0, refused: 0, underway: 0, reasons: [] };
  const restored = {
    cancelled: false,
    objects: [
      ...(preview.giveBack?.objects ?? []).map((object) => ({
        objectApiName: object.objectApiName,
        planned: object.upTo,
        restored: object.toGiveBack ?? object.upTo - notGivenBack(object),
        keptChanged: object.keptChanged ?? 0,
        alreadyGone: object.alreadyGone ?? 0,
        refused: object.unread ?? 0,
        notKept: 0,
        underway: object.underway ?? 0,
        reasons: [],
      })),
      // The preview counts them together, and of no object.
      ...(notKept > 0
        ? [{ ...none, objectApiName: '', planned: notKept, restored: 0, notKept }]
        : []),
    ],
  };
  const undeleted = {
    cancelled: false,
    objects: (preview.bringBack ?? []).map((object) => ({
      objectApiName: object.objectApiName,
      planned: object.upTo + (object.madeAgain ?? 0) + (object.notComingBack ?? 0),
      undeleted: Math.max(0, object.upTo - (object.underway ?? 0)),
      alreadyBack: 0,
      madeAgain: object.madeAgain ?? 0,
      goneForGood: object.notComingBack ?? 0,
      refused: 0,
      underway: object.underway ?? 0,
      reasons: [],
    })),
  };
  return withUndelete(
    withRestore(removalStatus(deleted, false), deleted, restored),
    deleted,
    restored,
    undeleted,
  );
}

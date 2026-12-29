/**
 * What an undo of a rewind takes back, counted from the rewind's journal on
 * this machine, before the org is read: what the command line says before its
 * question, and what Production Guard is asked about on a sandbox marked
 * Staging.
 */

import type { OrgCheckpoint } from '@sandforge/shared';
import { setBackToDraftOf } from '../../core/removal/recordsToDraft.js';
import type { CheckpointFolder } from './OrgCheckpointStore.js';
import { readRewindJournal, undoCannotOfJournal, undoPlansOf } from './rewindJournal.js';

/** What an undo takes back, read from its rewind's journal: see {@link undoCounts}. */
export interface UndoCounts {
  bringBack: number;
  giveBack: number;
  /** What it sends back to the bin on its own, what it made again among it. */
  remove: number;
  /** What goes back to the bin with a record of {@link remove}. */
  along: number;
  /** What comes back with a record of {@link bringBack}; absent, none the journal names. */
  bringBackAlong?: number;
  remade: number;
  /**
   * Of what it made again, the orders: set back to Draft first when past it,
   * the one way Salesforce deletes one — an update.
   */
  drafted: number;
  /**
   * Of {@link bringBack}, what the rewind said Undo couldn't bring back:
   * tried, and named as it fails. Absent, none.
   */
  cannot?: number;
  /** The objects of {@link remove}, and those of all it writes. */
  objects?: { removed: string[]; written: string[] };
}

/**
 * What an undo of the rewind `rewindId` takes back, read from its journal on
 * this machine, or nothing when the journal cannot be read: the undo itself
 * then refuses.
 */
export async function undoCounts(
  folder: CheckpointFolder,
  checkpoint: Pick<OrgCheckpoint, 'objects'>,
  rewindId: string,
): Promise<UndoCounts | undefined> {
  try {
    const plans = await undoPlansOf(folder, rewindId, checkpoint.objects);
    try {
      const cannot = undoCannotOfJournal(
        await readRewindJournal(folder, rewindId),
        checkpoint.objects,
      ).reduce((total, { count }) => total + count, 0);
      const removed = plans.remove.spool.objects.map(({ objectApiName }) => objectApiName);
      const written = [plans.remove.spool, plans.bringBack, plans.giveBack].flatMap((of) =>
        of.objects.map(({ objectApiName }) => objectApiName),
      );
      return {
        objects: { removed, written: [...new Set(written)] },
        ...(cannot > 0 ? { cannot } : {}),
        bringBack: plans.bringBack.count,
        bringBackAlong: plans.comesWithParent.count,
        giveBack: plans.giveBack.count,
        // What came back with a parent goes back to the bin with it, never
        // sent on its own: not counted among what it sends.
        remove: plans.remove.spool.count,
        along: plans.goesWithParent.count,
        remade: plans.remade.keys.size,
        drafted: plans.remade.objects
          .filter(({ objectApiName }) => setBackToDraftOf([objectApiName]).length > 0)
          .reduce((total, { count }) => total + count, 0),
      };
    } finally {
      await plans.dispose();
    }
  } catch {
    return undefined;
  }
}

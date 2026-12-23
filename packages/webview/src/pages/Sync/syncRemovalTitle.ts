import type { SyncRemovalResult } from '@sandforge/shared';
import { tookAllItsRecords } from '../Forge/ForgeRunRemovalView';

/**
 * The title of a Sync removal that took every record its run's file names and
 * is partial for something else, which its status alone gives no words for:
 * "the others stay, as listed" was said with none listed.
 *
 * - a call the run stopped during, or a Bulk API job of it, still open, said
 *   above the result;
 * - values it could not give back, or records it could not bring back, listed
 *   below it.
 *
 * `undefined` leaves the result the title of its status.
 *
 * @param jobs - The Bulk API jobs of the run no line answers yet.
 */
export function syncRemovalTitleKey(result: SyncRemovalResult, jobs: number): string | undefined {
  if (result.status !== 'partial' || !tookAllItsRecords(result.objects)) return undefined;
  // What a sweep left is listed under it, and has a title of its own.
  if (result.sweep !== undefined && result.sweep.status !== 'success') return undefined;
  if ((result.inFlightCall !== undefined && !result.inFlightCall.settled) || jobs > 0) {
    return 'runRemoval.sync.resultLeftOpen';
  }
  return result.restored || result.undeleted ? 'runRemoval.sync.resultNotGivenBack' : undefined;
}

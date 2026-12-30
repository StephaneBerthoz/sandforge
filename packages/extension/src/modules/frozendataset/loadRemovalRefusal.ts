/**
 * Why a removal of a Frozen load is refused before the org is read, and when
 * the sweep asked with it goes all the same: a load none of whose records is
 * left to delete may leave in the org what its automation made, what came
 * late, or what a call no answer came for wrote.
 */

import { loadRecordsKept, loadRecordsLeft } from './loadRecords.js';
import { callsOpenOf } from './loadOpenCalls.js';
import type { RecordedLoad } from './SasReferenceIdMappingStore.js';

/** What a refused removal adds of the records a load created that no removal takes, if any. */
function keptByThePlatformNote(
  kept: ReadonlyArray<{ objectApiName: string; count: number }>,
): string {
  if (kept.length === 0) return '';
  const objects = kept.map(({ objectApiName, count }) => `${objectApiName} (${count})`).join(', ');
  return ` Kept in the org, the platform does not delete them: ${objects}.`;
}

/**
 * Why a removal of the load a request names takes nothing, or undefined when
 * it has records to take: no load recorded, another load since the one
 * shown, one recorded before loads kept what they created, or none of its
 * records left for a removal. Asked by the removal and by its preview alike,
 * before either reads the org. One refused for having none left may still run
 * its sweep alone: see {@link sweepsAlone}.
 */
export function removalRefusalOf(
  load: RecordedLoad | undefined,
  request: { targetOrgId: string; loadedAt: string },
): { message: string; code: string } | undefined {
  if (!load) {
    return {
      message: 'No load into this org was recorded in this sas: there is nothing to delete.',
      code: 'NO_LOAD',
    };
  }
  if (load.orgId !== request.targetOrgId || load.endedAt !== request.loadedAt) {
    return {
      message:
        'Another load was recorded since this one was shown, and nothing was deleted: check what a removal deletes now, then confirm it again.',
      code: 'LOAD_CHANGED',
    };
  }
  if (!load.created) {
    return {
      message:
        'This load was recorded before loads kept what they created: its records cannot be told from the ones it linked, and cannot be deleted from here, nor replaced by a reload, which would delete what someone changed since. Refresh the sandbox to start again from its copy, or find the records the loading user created that day and delete them yourself.',
      code: 'NOT_RECORDED',
    };
  }
  if (loadRecordsLeft(load).length > 0) return undefined;
  // What the load created that no removal takes is said, not counted as
  // nothing created: see `loadRecordsKept`.
  const kept = keptByThePlatformNote(loadRecordsKept(load));
  if (load.removal) {
    return {
      message: `The records this load created were already deleted, on ${load.removal.removedAt}.${kept}`,
      code: 'ALREADY_REMOVED',
    };
  }
  if (load.callsAlone) return { message: callAloneWords(load), code: 'NOTHING_TO_REMOVE' };
  return kept
    ? { message: `This load created nothing a removal deletes.${kept}`, code: 'NOTHING_TO_REMOVE' }
    : { message: 'This load created no record to delete.', code: 'NOTHING_TO_REMOVE' };
}

/**
 * What is said of a load stopped before it named a record it created, asked to
 * be removed without its sweep: what looks for what its call wrote, or, while
 * nothing dates that call, the word that settles it.
 */
function callAloneWords(load: RecordedLoad): string {
  const [call] = callsOpenOf(load);
  const named = call ? ` of ${call.rows} ${call.objectApiName} row(s)` : '';
  return (
    `This load stopped during a call${named}, before it named a record it created: there is no ` +
    'record of its own to delete. ' +
    (load.clock
      ? 'Ask its removal with its sweep, which looks for what the call wrote, deletes it, and ' +
        'settles the call once nothing of it is left.'
      : 'Nothing dates that call: look in the org for what it wrote, then settle it at your word.')
  );
}

/**
 * Whether the sweep asked with a removal refused with `code` runs alone: of a
 * load a removal took back, and of one that leaves a call no answer came for,
 * whose records the sweep looks for.
 */
export function sweepsAlone(code: string | undefined, load: RecordedLoad | undefined): boolean {
  return (
    code === 'ALREADY_REMOVED' ||
    (code === 'NOTHING_TO_REMOVE' && load !== undefined && callsOpenOf(load).length > 0)
  );
}

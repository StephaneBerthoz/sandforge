import type { SyncUndeleteObjectResult } from '@sandforge/shared';
import type { CallStillRunning } from '../../src/modules/sync/unansweredCalls.js';

/**
 * What a removal brought back from the recycle bin of what the run deleted,
 * as the source had deleted them, per object, and what it left deleted, or
 * the org may still be deleting, with why.
 */
export function undeletedLines(undeleted: readonly SyncUndeleteObjectResult[]): string[] {
  return undeleted.flatMap((o) => {
    const left = [
      o.alreadyBack > 0 ? `${o.alreadyBack} back in the org already` : '',
      o.goneForGood > 0 ? `${o.goneForGood} no longer in the recycle bin, gone for good` : '',
      o.refused > 0 ? `${o.refused} refused` : '',
      (o.underway ?? 0) > 0
        ? `${o.underway} the org may still be deleting, left for the next removal to bring back`
        : '',
      (o.notReached ?? 0) > 0 ? `${o.notReached} not reached` : '',
    ].filter(Boolean);
    return [
      `  ${o.objectApiName}: ${o.undeleted} of ${o.planned} the run deleted brought back from ` +
        `the recycle bin${left.length > 0 ? `; ${left.join(', ')}` : ''}`,
      ...o.reasons.map((reason) => `      ${reason}`),
    ];
  });
}

/** What a preview notes of the deletes of the run the org may still be running, one by one. */
export function deletesUnderwayNotes(running: readonly CallStillRunning[]): string[] {
  return running.map(
    ({ call, why }) =>
      `${call.ids.length} ${call.objectApiName} record(s) the run was deleting as it stopped ` +
      `would not all come back now, and those left out stay for the next removal: ${why}`,
  );
}

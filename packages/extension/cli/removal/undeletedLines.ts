import type { SyncRestoreObjectResult, SyncUndeleteObjectResult } from '@sandforge/shared';
import type { RunCallsNow } from '../../src/modules/sync/unansweredCalls.js';

/**
 * What a removal brought back from the recycle bin of what the run deleted,
 * as the source had deleted them, per object, what it made again of those
 * the recycle bin gives back no more, and what it left deleted, or
 * the org may still be deleting, with why.
 */
export function undeletedLines(undeleted: readonly SyncUndeleteObjectResult[]): string[] {
  return undeleted.flatMap((o) => {
    const left = [
      (o.madeAgain ?? 0) > 0 ? `${o.madeAgain} made again under new Ids` : '',
      o.alreadyBack > 0 ? `${o.alreadyBack} back in the org already` : '',
      o.goneForGood > 0
        ? `${o.goneForGood} gone for good, no longer in the recycle bin or never restored from it`
        : '',
      o.refused > 0 ? `${o.refused} refused` : '',
      deletesUnderwayWords(o),
      (o.notReached ?? 0) > 0 ? `${o.notReached} not reached` : '',
    ].filter(Boolean);
    return [
      `  ${o.objectApiName}: ${o.undeleted} of ${o.planned} the run deleted brought back from ` +
        `the recycle bin${left.length > 0 ? `; ${left.join(', ')}` : ''}`,
      ...cameAlongLines(o.cameAlong),
      ...o.reasons.map((reason) => `      ${reason}`),
    ];
  });
}

/** What came back with them of what the org had deleted along with them, whoever made it. */
function cameAlongLines(cameAlong: SyncUndeleteObjectResult['cameAlong'] = []): string[] {
  const read = cameAlong.filter(({ unread }) => unread === undefined);
  return [
    ...(read.length > 0
      ? [
          '      back with them, of what the org had deleted along with them, whoever made it: ' +
            read.map((o) => `${o.objectApiName}: ${o.back} of ${o.planned}`).join(', '),
        ]
      : []),
    ...cameAlong.flatMap(({ objectApiName, planned, unread }) =>
      unread === undefined
        ? []
        : [
            `      whether the ${planned} record(s) of ${objectApiName} deleted along with them ` +
              `came back could not be read: ${unread}`,
          ],
    ),
  ];
}

/** Of what the run deleted, those the org may still be deleting, said; empty when none. */
export function deletesUnderwayWords(object: Pick<SyncUndeleteObjectResult, 'underway'>): string {
  return (object.underway ?? 0) > 0
    ? `${object.underway} the org may still be deleting, left for the next removal to bring back`
    : '';
}

/** Of what the run wrote over, those the org may still be writing, said; empty when none. */
export function overwritesUnderwayWords(object: Pick<SyncRestoreObjectResult, 'underway'>): string {
  return (object.underway ?? 0) > 0
    ? `${object.underway} the org may still be writing, left for the next removal to give back`
    : '';
}

/**
 * What a preview notes of the calls of the run the org may still be running,
 * one by one: those that delete records, and those that write them over.
 */
export function callsUnderwayNotes({
  deleting,
  overwriting,
}: Pick<RunCallsNow<unknown>, 'deleting' | 'overwriting'>): string[] {
  return [
    ...deleting.map(
      ({ call, why }) =>
        `${call.ids.length} ${call.objectApiName} record(s) the run was deleting as it stopped ` +
        `would not all come back now, and those left out stay for the next removal: ${why}`,
    ),
    ...overwriting.map(
      ({ call, why }) =>
        `${call.ids.length} ${call.objectApiName} record(s) the run was writing over as it ` +
        `stopped would not be given back now, and stay for the next removal: ${why}`,
    ),
  ];
}

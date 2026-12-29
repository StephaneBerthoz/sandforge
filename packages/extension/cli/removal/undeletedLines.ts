import type { SyncUndeleteObjectResult } from '@sandforge/shared';

/**
 * What a removal brought back from the recycle bin of what the run deleted,
 * as the source had deleted them, per object, and what it left deleted with
 * why.
 */
export function undeletedLines(undeleted: readonly SyncUndeleteObjectResult[]): string[] {
  return undeleted.flatMap((o) => {
    const left = [
      o.alreadyBack > 0 ? `${o.alreadyBack} back in the org already` : '',
      o.goneForGood > 0 ? `${o.goneForGood} no longer in the recycle bin, gone for good` : '',
      o.refused > 0 ? `${o.refused} refused` : '',
      (o.notReached ?? 0) > 0 ? `${o.notReached} not reached` : '',
    ].filter(Boolean);
    return [
      `  ${o.objectApiName}: ${o.undeleted} of ${o.planned} the run deleted brought back from ` +
        `the recycle bin${left.length > 0 ? `; ${left.join(', ')}` : ''}`,
      ...o.reasons.map((reason) => `      ${reason}`),
    ];
  });
}

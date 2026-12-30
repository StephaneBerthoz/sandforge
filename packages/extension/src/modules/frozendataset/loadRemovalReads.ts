/**
 * How the removal of a Frozen load, the preview of one and the reload that
 * replaces it read the records of the load: when it wrote them, on the
 * target's clock, and whose the changes made meanwhile are.
 */

import type { FrozenRemovalPreviewObject } from '@sandforge/shared';
import type { RemovalPreviewObject, RunRemovalOptions } from '../forge/ForgeRunRemoval.js';
import { loadRecordsLeft } from './loadRecords.js';
import type { RecordedLoad } from './SasReferenceIdMappingStore.js';

/**
 * The name a load's removals give it, among what each counted
 * (`RunPartNamed.part`): a constant, kept beside the load it is of. When it
 * ended does not name it: that is read from another date where an older file
 * kept none.
 */
const THE_LOAD = 'load';

/**
 * The load's span as the target dated its writes, read back as it ended,
 * and what earlier removals left on its records: what its removal, and the
 * preview of one, read it by. This machine's clock is never compared with
 * the org's. A load the target did not date — recorded before loads kept it,
 * or whose dates could not all be read back — is dated by this machine's
 * clock, as it began and as it wrote its last record, read on the org's clock
 * as the removal starts, and ends with its last write as the org dated it
 * (`endedByItsWrites`): ten seconds of leeway after its end took a contact
 * made by hand under its account five seconds after for the load's, and it
 * went with the account.
 *
 * One someone changed while a call of the load waited to go again is kept too,
 * the load's own user included, as the load was told of it (`changedAsItWrote`).
 *
 * A record someone else changed while the load was still writing is kept
 * (`readWhoChanged`), told by all the load created: as long as no removal
 * took any, since the mapping forgets what one takes. What the first of them
 * counted is kept with when it ran, and read by the next. One someone changed
 * before the load wrote to it again is kept too: the target says the load
 * changed it last, and the load that it was not (`changedBefore`).
 */
export function removalSpanOf(
  load: RecordedLoad,
): Pick<
  RunRemovalOptions,
  | 'runStartedAt'
  | 'runEndedAt'
  | 'runDurationMs'
  | 'runRecordedAt'
  | 'endedByItsWrites'
  | 'writtenUntil'
  | 'updatesSent'
  | 'removalStamps'
  | 'removalSpans'
  | 'runUserId'
  | 'readWhoChanged'
  | 'lastModified'
  | 'changedAsItWrote'
  | 'ofPart'
> {
  const span = load.writtenBetween;
  const began = load.startedAt === undefined ? Number.NaN : Date.parse(load.startedAt);
  const ended = Date.parse(load.endedAt);
  const whole = load.removal === undefined && load.removalSpans.length === 0;
  return {
    ...(span
      ? { runStartedAt: new Date(span.first), runEndedAt: new Date(span.last) }
      : {
          ...(Number.isFinite(began) && Number.isFinite(ended)
            ? { runDurationMs: Math.max(0, ended - began) }
            : {}),
          ...(Number.isFinite(ended)
            ? { runRecordedAt: new Date(ended), endedByItsWrites: true }
            : {}),
        }),
    // A Bulk API job of the load read back since wrote on until the org ended it.
    ...(load.jobEndedAt ? { writtenUntil: new Date(load.jobEndedAt) } : {}),
    // Killed as it filled in its lookups, a load left them to the target to end.
    ...(load.updatesSent ? { updatesSent: load.updatesSent } : {}),
    removalStamps: load.removalStamps,
    removalSpans: load.removalSpans,
    ...(load.runUserId ? { runUserId: load.runUserId } : {}),
    readWhoChanged: true,
    ...(load.changedBefore ? { lastModified: load.changedBefore } : {}),
    ...(load.changedAsItWrote ? { changedAsItWrote: load.changedAsItWrote } : {}),
    ofPart: {
      part: THE_LOAD,
      ...(whole
        ? {
            created: loadRecordsLeft(load).map(({ objectApiName, ids }) => ({
              objectApiName,
              count: ids.length,
            })),
          }
        : {}),
    },
  };
}

/**
 * What a preview read of each object of a load, as `frozen:remove:preview`
 * answers it: those it would keep for records that stay counted where it read
 * what hangs from them, none included, since left out they read as not read.
 */
export function previewedObjects(
  objects: readonly RemovalPreviewObject[],
): FrozenRemovalPreviewObject[] {
  return objects.map((object) => ({
    objectApiName: object.objectApiName,
    planned: object.planned,
    toDelete: object.toDelete,
    alreadyGone: object.alreadyGone,
    changedSince: object.changedSince,
    keptChanged: object.keptChanged,
    ...(object.keptChangedDuring ? { keptChangedDuring: object.keptChangedDuring } : {}),
    ...(object.keptRedated ? { keptRedated: object.keptRedated } : {}),
    ...(object.redatedByAutomation ? { redatedByAutomation: object.redatedByAutomation } : {}),
    ...(object.unread > 0 ? {} : { keptDependents: object.keptDependents ?? 0 }),
    ...(object.heldBy ? { heldBy: object.heldBy } : {}),
    ...(object.heldUnread ? { heldUnread: object.heldUnread } : {}),
    ...(object.heldByAutomation ? { heldByAutomation: object.heldByAutomation } : {}),
    ...(object.heldByRefused
      ? { heldByRefused: object.heldByRefused, refusedHolders: object.refusedHolders ?? [] }
      : {}),
    ...(object.cameAlong ? { cameAlong: object.cameAlong } : {}),
    ...(object.tookAlong ? { tookAlong: object.tookAlong } : {}),
    ...(object.takenUnderKept ? { takenUnderKept: object.takenUnderKept } : {}),
    changedBy: object.changedBy,
    undeletable: object.undeletable,
    notVisible: object.notVisible,
    unread: object.unread,
    reasons: object.reasons,
  }));
}

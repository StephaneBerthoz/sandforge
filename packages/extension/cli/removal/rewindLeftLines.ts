import { heldUnreadOf, type RewindResult } from '@sandforge/shared';
import { DUPLICATE_SET_OBJECT } from '../../src/modules/forge/duplicateRecordSets.js';
import { leadingReason } from '../../src/modules/forge/ForgeRunRemoval.js';
import { notVisibleWhy } from './removalCounts.js';
import { linesOf } from './undoLeftLines.js';

/**
 * What a rewind says of the records it left, object by object. One that went
 * through read the org again: what still differs is listed with why
 * (`residual`), and this adds what was gone before it came to it. One stopped
 * part way read nothing again: it said to rewind again, and neither how many
 * records it had not come to nor what the org had refused it, which only its
 * `--json` counted.
 */

const NOT_REACHED = 'the rewind stopped before them';

/** The org answers so of what went with a record deleted just before it: not that someone had deleted it. */
const GONE_ALREADY =
  'to delete, gone already: with a record this rewind deleted, or deleted by someone since the ' +
  'preview';

/** Of the records it was to delete, those it kept for what hangs from them, by why. */
function heldLines(object: RewindResult['deleted'][number]): string[] {
  const { objectApiName, keptDependents, heldBy, heldByRefused = 0, refusedHolders = [] } = object;
  const unread = heldUnreadOf(object);
  return linesOf(objectApiName, [
    [
      keptDependents - unread - heldByRefused,
      `to delete, kept: records hang from them${heldBy.length > 0 ? ` (${heldBy.join(', ')})` : ''}`,
    ],
    [
      heldByRefused,
      `to delete, kept: they go with records the org refused to delete (${refusedHolders.join(', ')})`,
    ],
    [unread, 'to delete, kept: what hangs from them could not be read'],
  ]);
}

/** The records a rewind left, each count that is not zero in its words. */
export function rewindLeftLines(
  result: Pick<RewindResult, 'status' | 'deleted' | 'restored' | 'undeleted' | 'recreated'>,
): string[] {
  const { status, deleted, restored, undeleted, recreated = [] } = result;
  const gone = deleted.flatMap((object) =>
    linesOf(object.objectApiName, [[object.alreadyGone, GONE_ALREADY]]),
  );
  if (status !== 'cancelled') return gone;
  // Those of a duplicate record set are said apart, stopped or not.
  const ofObjects = deleted.filter((object) => object.objectApiName !== DUPLICATE_SET_OBJECT);
  const refused = [...ofObjects, ...restored, ...undeleted, ...recreated];
  return [
    ...refused.flatMap(({ objectApiName, refused: count, reasons }) =>
      linesOf(objectApiName, [
        [count, `refused: ${leadingReason(reasons) ?? 'the org gave no reason'}`],
      ]),
    ),
    ...ofObjects.flatMap((object) => [
      ...linesOf(object.objectApiName, [
        [object.keptChanged, 'to delete, changed since the preview: left as they are'],
      ]),
      ...heldLines(object),
    ]),
    ...gone,
    ...deleted.flatMap((object) =>
      linesOf(object.objectApiName, [
        [object.notVisible, `to delete, not visible to this user (${notVisibleWhy(object)})`],
        [object.notReached, `to delete, not reached: ${NOT_REACHED}`],
      ]),
    ),
    ...restored.flatMap((object) =>
      linesOf(object.objectApiName, [
        [object.keptChanged, 'to give back, changed since the preview: left as they are'],
        [object.alreadyGone, 'to give back, no longer in the org'],
        [object.restoredWithout, 'given back but for a value the org refused'],
        [object.notKept, 'to give back, their values not kept on this machine'],
        [object.underway, 'the org may still be writing them'],
        [object.notReached, `to give back, not reached: ${NOT_REACHED}`],
      ]),
    ),
    ...undeleted.flatMap((object) =>
      linesOf(object.objectApiName, [
        [object.goneForGood, 'to bring back, no longer in the recycle bin'],
        [object.underway, 'the org may still be bringing them back'],
        [object.notReached, `to bring back, not reached: ${NOT_REACHED}`],
      ]),
    ),
    ...recreated.flatMap((object) =>
      linesOf(object.objectApiName, [
        [object.notReached, `to make again, not reached: ${NOT_REACHED}`],
      ]),
    ),
  ];
}

import type { ForgeUndoObjectResult, RewindResult } from '@sandforge/shared';
import { platformCopiesWords, tookAlongLines } from './sweepCli.js';
import { filesLeftLine, notVisibleWhy, uncheckedLines } from './removalCounts.js';
import { underKeptLines, underOtherPartsLines } from './keptWords.js';
import { leadingReason } from '../../src/modules/forge/ForgeRunRemoval.js';

/**
 * What the undo of a rewind says of the records it left, object by object,
 * each count that is not zero in its words. What it kept for what hangs from
 * them is among what still differs (`residual`), as is what the org's
 * automation set again: an undo that ended "its reasons are said below" over
 * an email it had kept for its task said nothing below.
 */

type Counted = readonly [count: number | undefined, words: string];

/** A line for each count of an object that is not zero. */
export const linesOf = (objectApiName: string, counts: readonly Counted[]): string[] =>
  counts.flatMap(([count = 0, words]) =>
    count > 0 ? [`  ${objectApiName} ${count.toLocaleString('en-US')} — ${words}`] : [],
  );

const NOT_REACHED = 'not reached: the undo stopped before them';

/** The org answers so of what went with a record deleted just before it: not that someone had deleted it. */
const GONE_ALREADY =
  'gone already: with a record this undo deleted, or deleted by someone since the rewind';

/** Of what the undo was to send back to the recycle bin, what it says beside its totals. */
function deletedLines(object: ForgeUndoObjectResult): string[] {
  return [
    ...linesOf(object.objectApiName, [
      [object.alreadyGone, GONE_ALREADY],
      [object.notVisible, `not visible to this user (${notVisibleWhy(object)})`],
      [object.acceptedGone, 'found nowhere, settled as gone at your word'],
      [
        object.keptRedated,
        'of those kept as changed, dated anew by the org alone: whether someone changed them ' +
          'cannot be told',
      ],
      [object.notReached, NOT_REACHED],
    ]),
    ...(platformCopiesWords(object) !== ''
      ? [`  ${object.objectApiName}${platformCopiesWords(object, 'rewind')}`]
      : []),
    ...underKeptLines(object, 'went', 'rewind'),
    ...underOtherPartsLines(object, 'went', 'rewind'),
    ...tookAlongLines(object, 'rewind'),
    ...(object.filesLeft && object.filesLeft.count > 0
      ? [`      ${filesLeftLine(object.filesLeft, 'rewind')}`]
      : []),
  ];
}

/** What an undo left of each object, what the org refused it with its words. */
export function undoLeftLines(
  result: Pick<RewindResult, 'deleted' | 'restored' | 'undeleted'>,
): string[] {
  const { deleted, restored, undeleted } = result;
  return [
    ...[...deleted, ...restored, ...undeleted].flatMap(({ objectApiName, refused, reasons }) =>
      linesOf(objectApiName, [
        [refused, `refused: ${leadingReason(reasons) ?? 'the org gave no reason'}`],
      ]),
    ),
    ...deleted.flatMap(deletedLines),
    ...restored.flatMap((object) =>
      linesOf(object.objectApiName, [
        [object.alreadyGone, 'their values not given back: they are no longer in the org'],
        [object.notKept, 'their values from before the rewind are no longer kept on this machine'],
        [
          object.restoredWithout,
          'given back but for fields the org no longer takes, which keep the values of the rewind',
        ],
        [object.underway, 'the org may still be writing them: undo again to give them back'],
        [object.notReached, NOT_REACHED],
      ]),
    ),
    ...undeleted.flatMap((object) =>
      linesOf(object.objectApiName, [
        [object.madeAgain, 'made again under new Ids'],
        [object.goneForGood, "no longer in the recycle bin: they can't come back"],
        [object.underway, 'the org may still be deleting them: undo again to bring them back'],
        [object.notReached, NOT_REACHED],
      ]),
    ),
    ...uncheckedLines([...new Set(deleted.flatMap(({ unchecked }) => unchecked))]).map(
      (line) => `  ${line}`,
    ),
  ];
}

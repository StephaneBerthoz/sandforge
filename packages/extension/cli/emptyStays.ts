/**
 * What the dry run of an emptying, or of its undo, says last when what it
 * reads for would leave something: how many records, why, and the code that
 * run would end on. The dry run ends on the same one.
 */

import type {
  DataOpsEmptyCounted,
  DataOpsEmptyStatus,
  DataOpsEmptyUndoLost,
} from '@sandforge/shared';
import type { EmptyStays } from '../src/modules/dataops/empty/emptyForetold.js';
import { FAILED_EXIT, PARTIAL_EXIT } from './exitCodes.js';
import { relayedBy } from './relayWords.js';

/** The most kinds the line names; the rest are said above it. */
const NAMED = 5;

/** How a run ending on `status` is said to end, its code beside it for whoever reads one. */
function endWords(status: DataOpsEmptyStatus): string {
  const failed = status === 'failure';
  const ends = failed ? 'in failure' : 'partial';
  return relayedBy() === undefined ? `${ends}, exit ${failed ? FAILED_EXIT : PARTIAL_EXIT}` : ends;
}

/** How many records, as a sentence says it: `2`, `at most 2`, `some`. */
function some({ records, atMost, atLeast }: DataOpsEmptyCounted = {}): string {
  if (records === undefined) return 'some';
  return `${atMost ? 'at most ' : atLeast ? 'at least ' : ''}${records.toLocaleString('en-US')}`;
}

/** The kinds named, and how many more there are. */
function named(kinds: readonly string[]): string {
  const more = kinds.length - NAMED;
  return [
    ...kinds.slice(0, NAMED),
    ...(more > 0 ? [`and ${more} more kind(s), said above`] : []),
  ].join('; ');
}

/** What keeps the records of a kind that stays. */
function whyWords({ why, by }: EmptyStays): string {
  if (why === 'activated') return 'left activated, which keeps them and what they hang from';
  if (why === 'direct') return 'deleted only with their contact';
  return by !== undefined && by.length > 0
    ? `kept by ${by.join(', ')}`
    : 'kept by what blocks them';
}

/** What an emptying would leave of what it sends; nothing when it would end a success. */
export function emptyStaysLine(
  status: DataOpsEmptyStatus,
  stays: readonly EmptyStays[],
): string | undefined {
  if (status === 'success') return undefined;
  const kinds = stays.map(
    (each) => `${each.objectApiName}: ${some(each.records)} would stay, ${whyWords(each)}`,
  );
  return `The emptying would end ${endWords(status)}: ${named(kinds)}.`;
}

/** What an undo that would end short would not bring back, as the emptying's own dry run said it. */
export function undoLeavesLine(
  status: DataOpsEmptyStatus,
  lost: readonly DataOpsEmptyUndoLost[],
): string {
  const kinds = lost.map(
    (each) =>
      `${each.objectApiName}: ${some(each.records)}` +
      (each.field !== undefined ? `, by ${each.field}` : ''),
  );
  return (
    `The undo would end ${endWords(status)}: what the emptying said Undo cannot bring back ` +
    `stays deleted (${named(kinds)}).`
  );
}

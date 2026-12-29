/**
 * What a removal a stop signal cut says last: what is left of the run in the
 * org, and the line that takes it.
 *
 * It ends 3, as one that left records does, its answer saying `cancelled`.
 * On a terminal it said neither: the objects' lines counted what was "not
 * reached", each on its own, and nothing said that the same line goes on.
 */

import type {
  ForgeRelationsGivenBack,
  ForgeUndoObjectResult,
  ForgeUndoStatus,
  SyncRestoreObjectResult,
  SyncUndeleteObjectResult,
} from '@sandforge/shared';
import { ACCOUNT_CONTACT_RELATION } from '../../src/core/common/platformRecords.js';
import { commandOf, typedWord } from '../invocation.js';
import { relayedBy } from '../relayWords.js';

/** How a removal ended, and what it did of each object. */
export interface StoppedRemoval {
  status: ForgeUndoStatus;
  objects: readonly ForgeUndoObjectResult[];
  /** Of a clone: what it did with the relations whose empty fields the run had filled. */
  relations?: ForgeRelationsGivenBack | undefined;
  /** Of a Sync run: what it gave back of what the run wrote over. */
  restored?: readonly SyncRestoreObjectResult[] | undefined;
  /** Of a Sync run: what it brought back from the recycle bin. */
  undeleted?: readonly SyncUndeleteObjectResult[] | undefined;
}

/** `3 record(s) left to remove (Contact 2, Account 1)`, of what a stop kept from its turn; undefined for none. */
function leftWords(
  what: string,
  objects: ReadonlyArray<{ objectApiName: string; notReached?: number | undefined }>,
): string | undefined {
  const left = objects.filter((object) => (object.notReached ?? 0) > 0);
  if (left.length === 0) return undefined;
  const count = left.reduce((sum, object) => sum + (object.notReached ?? 0), 0);
  const each = left.map((object) => `${object.objectApiName} ${object.notReached ?? 0}`);
  return `${count} record(s) ${what} (${each.join(', ')})`;
}

/**
 * The line an interrupted removal ends on, or undefined of one that no stop
 * cut. Relayed by an environment or the MCP server, whose reader runs that
 * command and not this script's line, it names no line.
 *
 * @param tool - The script that removes: its line is the one that was typed.
 * @param words - The words it was typed with, the script's own left out.
 */
export function removalStoppedLine(
  tool: 'seed' | 'sync' | 'clone',
  removal: StoppedRemoval,
  words: readonly string[],
): string | undefined {
  if (removal.status !== 'cancelled') return undefined;
  const left = [
    leftWords('left to remove', removal.objects),
    leftWords('left to empty again', [
      {
        objectApiName: ACCOUNT_CONTACT_RELATION,
        notReached: removal.relations?.notReached,
      },
    ]),
    leftWords('left to give their values back', removal.restored ?? []),
    leftWords('left to bring back', removal.undeleted ?? []),
  ].filter((each) => each !== undefined);
  const what =
    left.length > 0
      ? `, with ${left.join(', ')}`
      : ', its deletes done and what goes with them not';
  const again =
    relayedBy() === undefined
      ? `the same line takes it up: ${[commandOf(tool), ...words.map((word) => typedWord(word))].join(' ')}`
      : 'the next removal of the run takes it up';
  return `interrupted: the removal stopped before it was through${what}; ${again}`;
}

/**
 * What a clone says, as it ends, of the parents it brought along that stand
 * alone in the target: the records they were brought along for were refused
 * after them. Named by id, with what deletes them: a contact brought along
 * for a relation the target refused stayed there, and no line said it.
 */

import type { ForgeParentsLeftAlone } from '@sandforge/shared';
import { commandOf, typedWord } from '../invocation.js';
import { envWords } from '../relayWords.js';

/** `Contact 1 (003…)`, with how many more past those a run names. */
function named({ objectApiName, rows, ids }: ForgeParentsLeftAlone): string {
  const more = rows - ids.length;
  return `${objectApiName} ${rows} (${ids.join(', ')}${more > 0 ? `, and ${more} more` : ''})`;
}

/**
 * The lines, after a blank one; nothing when none was left alone.
 *
 * @param file - The run's summary or journal, which its removal reads.
 */
export function parentsLeftAloneLines(
  { parentsLeftAlone = [] }: { parentsLeftAlone?: readonly ForgeParentsLeftAlone[] },
  { dryRun, target, file }: { dryRun: boolean; target: string; file?: string },
): string[] {
  if (parentsLeftAlone.length === 0) return [];
  const list = parentsLeftAlone.map(named).join('; ');
  if (dryRun) {
    return [
      '',
      `would be left alone in ${target}, the records they are brought along for not going in: ${list}`,
    ];
  }
  const removal =
    `${commandOf('clone')} --remove ${file !== undefined ? typedWord(file) : '<its --json summary>'} ` +
    `--target ${typedWord(target)}`;
  return [
    '',
    `left alone in ${target}, the records they were brought along for not going in: ${list}`,
    `  ${envWords(removal, "the environment's destroy")} deletes them, with the rest this run created`,
  ];
}

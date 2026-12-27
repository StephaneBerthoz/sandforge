import type { FrozenRemovalPreviewObject } from '@sandforge/shared';
import type { RemovalPreviewObject } from '../../src/modules/forge/ForgeRunRemoval.js';
import {
  keepAutomationsLines,
  keptAsChangedWords,
  keptForThoseThatStay,
  keptLines,
} from './keptWords.js';
import { namedIn } from './redatedByAutomation.js';
import { platformCopiesWords, tookAlongLines } from './sweepCli.js';

/**
 * What a removal's preview says per object, in the same words whatever wrote
 * the records: a clone, a sync, a seed, a frozen dataset's load, a
 * checkpoint's replay.
 */

/** One object of a preview, as its lines read it. */
type PreviewedObject = RemovalPreviewObject | FrozenRemovalPreviewObject;

/** The lines a preview says of each object, and what keeps a record it reads as the automation's. */
export function previewObjectLines(
  objects: readonly PreviewedObject[],
  {
    includeChanged,
    userNames,
    of = 'run',
  }: {
    includeChanged: boolean;
    /** What the users the counts name are called, by Id. */
    userNames: Readonly<Record<string, string>>;
    /** What wrote the records, as its command calls it. */
    of?: string;
  },
): string[] {
  const named = namedIn(userNames);
  const lines = objects.flatMap((o) => {
    const counts = [
      o.toDelete > 0 ? `${o.toDelete} to delete` : '',
      includeChanged && o.changedSince > 0
        ? `${o.changedSince} of them changed since the ${of}`
        : '',
      o.alreadyGone > 0 ? `${o.alreadyGone} gone already` : '',
      o.notVisible > 0 ? `${o.notVisible} not visible` : '',
      ...keptAsChangedWords(o, of),
      keptForThoseThatStay(o),
      o.undeletable > 0 ? `${o.undeletable} left, the user may not delete them` : '',
      o.unread > 0 ? `${o.unread} left, not read` : '',
    ].filter(Boolean);
    const by = Object.entries(o.changedBy).sort((a, b) => b[1] - a[1]);
    return [
      `  ${o.objectApiName}: ${counts.join(', ') || 'nothing'} of ${o.planned}${platformCopiesWords(o)}`,
      ...(by.length > 0
        ? [`      last changed by: ${by.map(([user, n]) => `${named(user)} ${n}`).join(' · ')}`]
        : []),
      ...keptLines(o, named, 'goes', of),
      ...tookAlongLines(o, of, 'would take'),
      ...o.reasons.map((reason) => `      ${reason}`),
    ];
  });
  return [...lines, ...keepAutomationsLines(objects, of)];
}

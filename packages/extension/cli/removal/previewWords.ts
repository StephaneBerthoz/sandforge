import type { ForgeUndoObjectResult, FrozenRemovalPreviewObject } from '@sandforge/shared';
import type { RemovalPreviewObject } from '../../src/modules/forge/ForgeRunRemoval.js';
import { DELETES_ALONE, previewUnreadOf } from '../../src/modules/forge/removalWrites.js';
import type { PreviewedObject as PreviewedStay } from '../../src/modules/forge/previewedRemoval.js';
import {
  heldLines,
  keepAutomationsLines,
  keptAsChangedWords,
  keptForThoseThatStay,
  keptLines,
} from './keptWords.js';
import { namedIn } from './redatedByAutomation.js';
import { platformCopiesWords, sweepOptionWords, tookAlongLines } from './sweepCli.js';

/**
 * What a removal's preview says per object, in the same words whatever wrote
 * the records: a clone, a sync, a seed, a frozen dataset's load, a
 * checkpoint's replay.
 */

/** One object of a preview, as its lines read it. */
type PreviewedObject = RemovalPreviewObject | FrozenRemovalPreviewObject;

/** What a preview of a removal that only deletes cannot tell: {@link previewUnreadOf}. */
export const PREVIEW_UNREAD = previewUnreadOf(DELETES_ALONE);

/**
 * The objects of a preview that read what hangs from the records, each
 * saying how many it would keep for records that stay, none included: left
 * out, a reader of `--json` takes it for not read, as an environment's plan does.
 */
export function heldCounted<T extends { unread: number; keptDependents?: number }>(
  objects: readonly T[],
): T[] {
  return objects.map((object) =>
    object.unread > 0 ? object : { ...object, keptDependents: object.keptDependents ?? 0 },
  );
}

/**
 * Of a preview read without a sweep, the records only the target's automation
 * likely holds, and what would take what holds them: nothing when there are none.
 */
export function heldByAutomationNotes(
  objects: ReadonlyArray<Pick<ForgeUndoObjectResult, 'heldByAutomation'>>,
  { sweep, of = 'run' }: { sweep: boolean; of?: string },
): string[] {
  const held = objects.reduce((sum, o) => sum + (o.heldByAutomation ?? 0), 0);
  if (held === 0 || sweep) return [];
  return [
    `${held} record(s) of the ${of} would be kept for records made under them as it ran, ` +
      `likely by the target's automation: ${sweepOptionWords('--sweep-list')} shows them, and ` +
      `what ${sweepOptionWords('--sweep')} would delete`,
  ];
}

/** Who last modified the records someone changed since, those with the most first; nothing for none. */
export function lastChangedByLines(
  changedBy: Readonly<Record<string, number>>,
  named: (userId: string) => string,
): string[] {
  const by = Object.entries(changedBy).sort((a, b) => b[1] - a[1]);
  if (by.length === 0) return [];
  return [`      last changed by: ${by.map(([user, n]) => `${named(user)} ${n}`).join(' · ')}`];
}

/** Of one object of a preview, the records a removal would leave in the org, each count with why. */
export function stayWords(o: PreviewedStay, of = 'run'): string[] {
  return [
    o.notVisible > 0 ? `${o.notVisible} not visible` : '',
    ...keptAsChangedWords(o, of),
    keptForThoseThatStay(o),
    o.undeletable > 0 ? `${o.undeletable} left, the user may not delete them` : '',
    o.unread > 0 ? `${o.unread} left, not read` : '',
  ].filter(Boolean);
}

/** The lines a preview says of each object, and what keeps a record it reads as the automation's. */
export function previewObjectLines(
  objects: readonly PreviewedObject[],
  {
    includeChanged,
    userNames,
    of = 'run',
    also = [],
  }: {
    includeChanged: boolean;
    /** What the users the counts name are called, by Id. */
    userNames: Readonly<Record<string, string>>;
    /** What wrote the records, as its command calls it. */
    of?: string;
    /** What it says beside them, of records it gives their values back: whose changes it reads as the automation's. */
    also?: ReadonlyArray<Pick<ForgeUndoObjectResult, 'redatedByAutomation'>>;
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
      ...stayWords(o, of),
    ].filter(Boolean);
    return [
      `  ${o.objectApiName}: ${counts.join(', ') || 'nothing'} of ${o.planned}${platformCopiesWords(o)}`,
      ...lastChangedByLines(o.changedBy, named),
      ...keptLines(o, named, 'goes', of),
      ...tookAlongLines(o, of, 'would also delete'),
      ...o.reasons.map((reason) => `      ${reason}`),
    ];
  });
  return [
    ...lines,
    ...keepAutomationsLines([...objects, ...also], of),
    ...heldLines(objects, { of, kept: 'would be kept', includeChanged }),
  ];
}

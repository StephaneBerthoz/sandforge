/**
 * What the removal of a run says of what it did: why it turns down an org,
 * what it deleted and kept of each object, what it gave back, and what it told
 * the saved configuration of the run.
 */

import type {
  ForgeUndoObjectResult,
  ForgeUndoStatus,
  SyncRemovalResult,
  SyncRestoreObjectResult,
} from '@sandforge/shared';
import { isDeveloperEdition, valueRefusedOn } from '@sandforge/shared';
import { keptAsChangedWords, keptForThoseThatStay, keptLines } from './removal/keptWords.js';
import { reasonLines } from './removal/reasonLines.js';
import { namedIn, redatedByAutomationLines } from './removal/redatedByAutomation.js';
import { overwritesUnderwayWords } from './removal/undeletedLines.js';
import { platformCopiesWords, tookAlongLines } from './removal/sweepCli.js';
import { lookedForIn } from './removal/valuesFrom.js';
import type { TypedTarget } from './targetKind.js';

/**
 * Why the command will not delete from an org: it is a production org. A
 * sandbox, or a Developer Edition org — which says IsSandbox false and holds
 * nobody's business — is not refused, as the clone command removes from both
 * and the panel's removal takes one for a development org. The command has
 * no guard to ask, and takes the org's own word for what it is.
 *
 * @param tool - The command that refuses: the seed command removes as this one does.
 */
export function removalRefusal(
  alias: string,
  org: TypedTarget,
  tool = 'sandforge sync',
): string | undefined {
  if (org.sandbox || isDeveloperEdition(org.edition)) return undefined;
  const said = org.edition
    ? `IsSandbox false, edition ${org.edition}`
    : 'IsSandbox false, and no edition';
  return (
    `${alias} is a production org (its Organization record says ${said}): ${tool} ` +
    'deletes records of sandboxes and Developer Edition orgs only. Nothing was deleted.'
  );
}

/** What a removal did, as the lines the command prints. */
export function removalSummaryLines(
  status: ForgeUndoStatus,
  objects: readonly ForgeUndoObjectResult[],
  userNames?: Readonly<Record<string, string>>,
): string[] {
  const counts = (o: ForgeUndoObjectResult): string =>
    [
      o.deleted > 0 ? `${o.deleted} deleted` : '',
      o.alreadyGone > 0 ? `${o.alreadyGone} already gone` : '',
      (o.notVisible ?? 0) > 0 ? `${o.notVisible} not visible` : '',
      ...keptAsChangedWords(o),
      keptForThoseThatStay(o),
      o.refused > 0 ? `${o.refused} refused` : '',
      (o.notReached ?? 0) > 0 ? `${o.notReached} not reached` : '',
    ]
      .filter(Boolean)
      .join(', ');
  return [
    `removal: ${status.toUpperCase()}`,
    ...objects.flatMap((o) => [
      `  ${o.objectApiName}: ${counts(o) || 'nothing'} of ${o.planned}${platformCopiesWords(o)}`,
      ...keptLines(o, namedIn(userNames), 'went'),
      ...tookAlongLines(o),
      ...reasonLines(o.reasons),
    ]),
  ];
}

/**
 * What a removal gave back of what the run wrote over, as the lines the
 * command prints: per object, the records holding their values from before
 * the run again, and those it left, with why. Exported so it can be tested.
 *
 * @param folder - Where the values from before were read, or looked for.
 */
export function restoredLines(
  restored: readonly SyncRestoreObjectResult[],
  userNames?: Readonly<Record<string, string>>,
  folder?: string,
): string[] {
  return restored.flatMap((o) => {
    const left = [
      ...keptAsChangedWords(o, 'run', 'left as they are'),
      o.alreadyGone > 0 ? `${o.alreadyGone} no longer in the org` : '',
      o.refused > 0 ? `${o.refused} refused` : '',
      o.notKept > 0
        ? `${o.notKept} whose values from before are no longer kept (their backup was deleted, or past its retention${lookedForIn(folder)})`
        : '',
      overwritesUnderwayWords(o),
      (o.notReached ?? 0) > 0 ? `${o.notReached} not reached` : '',
      (o.restoredWithout ?? 0) > 0
        ? `${o.restoredWithout} given back but for fields the org no longer takes, which keep the run's values`
        : '',
    ].filter(Boolean);
    return [
      `  ${o.objectApiName}: ${o.restored} of ${o.planned} given back their values from before ` +
        `the run${left.length > 0 ? `; ${left.join(', ')}` : ''}`,
      ...redatedByAutomationLines(o.redatedByAutomation, namedIn(userNames)),
      ...o.reasons.map((reason) => `      ${reason}`),
      ...(o.valuesRefused ?? []).map((value) => `      not taken — ${valueRefusedOn(value)}`),
    ];
  });
}

/** What a removal told the saved configuration its run was of. */
export type ConfigurationTold = Pick<SyncRemovalResult, 'readWhole' | 'filesForgotten'> & {
  /** How many of its pairs it forgot: see `SyncIdMap`. */
  linksForgotten?: number;
  /** What the maskings left stopped, told of what it put back, mask again: a sentence each. */
  maskingsTold?: string[];
};

/**
 * What a removal told the saved configuration its run was of, as the lines the
 * command prints: the objects its next run reads whole, the copied files it
 * forgot, the records whose copies no later run points a lookup at.
 */
export function configurationToldLines(
  configId: string | undefined,
  told: ConfigurationTold,
): string[] {
  if (configId === undefined) return [];
  return [
    ...(told.readWhole && told.readWhole.length > 0
      ? [`configuration ${configId}: its next run reads ${told.readWhole.join(', ')} whole`]
      : []),
    ...((told.filesForgotten ?? 0) > 0
      ? [
          `configuration ${configId}: ${told.filesForgotten} copied file(s) forgotten, copied ` +
            'again by its next run',
        ]
      : []),
    ...((told.linksForgotten ?? 0) > 0
      ? [
          `configuration ${configId}: ${told.linksForgotten} record(s) forgotten, which no later ` +
            'run points a lookup at',
        ]
      : []),
  ];
}

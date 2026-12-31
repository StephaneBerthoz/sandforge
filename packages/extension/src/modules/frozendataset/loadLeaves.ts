/**
 * What a removal of a load would leave in the org, by what its question has
 * ticked: the counts the panel lists apart from what the removal deletes, once
 * a refused reload sends its reader there.
 */

import { heldUnreadOf } from '@sandforge/shared';
import type { FrozenLoadLeaves } from '@sandforge/shared';
import { leftByRemovalOf, type PreviewedObject } from './undeletableHold.js';

/** What a preview of the removal is asked: what the question of the removal has ticked. */
export interface RemovalAsked {
  includeChanged: boolean;
  /** The ids of what the sweep takes before the removal deletes; absent without it. */
  sweptFirst?: ReadonlySet<string>;
}

/** A preview of the removal of one load, as {@link leavesOfLoad} reads it. */
export interface RemovalPreviewed {
  objects: readonly PreviewedObject[];
  /** The ids of what the target's automation likely made, alone to hold records: a sweep takes it. */
  madeByAutomation?: ReadonlySet<string>;
}

/** Per object, how many of its records a preview says stay. */
function leftIn({ objects }: RemovalPreviewed): Map<string, number> {
  return new Map(
    leftByRemovalOf([{ objects }]).map(({ objectApiName, left }) => [objectApiName, left]),
  );
}

/**
 * What a removal of the load that ended at `loadedAt` would leave of each object:
 * as its question opens, with the sweep, with what changed since included, and
 * with both, each read of a preview of that removal. Added up from the first
 * preview alone, an account someone changed over a contact the user may not
 * delete read as one the removal takes once told to include the change.
 *
 * A preview is read only for a tick that can take something of what stays: no
 * tick takes what the user may not delete or see, or could not read. What the
 * sweep takes is read again once it is out of the way, as what it held may
 * have held its parent.
 *
 * @param read - Previews the removal as asked.
 * @param opened - The preview with nothing ticked, when it was read already.
 */
async function leavesOfLoad(
  loadedAt: string,
  read: (asked: RemovalAsked) => Promise<RemovalPreviewed>,
  opened?: RemovalPreviewed,
): Promise<FrozenLoadLeaves> {
  const sweeping = async (
    before: RemovalPreviewed,
    includeChanged: boolean,
  ): Promise<RemovalPreviewed> => {
    const sweptFirst = new Set<string>();
    let after = before;
    for (;;) {
      const found = [...(after.madeByAutomation ?? [])].filter((id) => !sweptFirst.has(id));
      if (found.length === 0) return after;
      for (const id of found) sweptFirst.add(id);
      after = await read({ includeChanged, sweptFirst: new Set(sweptFirst) });
    }
  };
  const asOpened = opened ?? (await read({ includeChanged: false }));
  const swept = await sweeping(asOpened, false);
  const changeable = asOpened.objects.some(
    (object) => object.keptChanged > 0 || (object.keptDependents ?? 0) > heldUnreadOf(object),
  );
  const changed = changeable ? await read({ includeChanged: true }) : asOpened;
  const both = changeable ? await sweeping(changed, true) : swept;

  const [count, withSweep, withChanged, withBoth] = [asOpened, swept, changed, both].map(leftIn);
  return {
    loadedAt,
    objects: [...count].map(([objectApiName, left]) => ({
      objectApiName,
      count: left,
      withSweep: withSweep.get(objectApiName) ?? 0,
      withChanged: withChanged.get(objectApiName) ?? 0,
      withBoth: withBoth.get(objectApiName) ?? 0,
    })),
  };
}

/**
 * {@link leavesOfLoad} of each of `loads`; undefined when one could not be
 * read: the reload is refused all the same, and says why.
 *
 * @param read - Previews the removal of a load as asked.
 * @param opened - Of each load, that preview with nothing ticked, when it was read already.
 */
export async function leavesOfLoads<Load extends { endedAt: string }>(
  loads: readonly Load[],
  read: (load: Load, asked: RemovalAsked) => Promise<RemovalPreviewed>,
  opened: readonly RemovalPreviewed[] = [],
): Promise<FrozenLoadLeaves[] | undefined> {
  const leaves: FrozenLoadLeaves[] = [];
  try {
    for (const [at, load] of loads.entries()) {
      leaves.push(await leavesOfLoad(load.endedAt, (asked) => read(load, asked), opened[at]));
    }
  } catch {
    return undefined;
  }
  return leaves;
}

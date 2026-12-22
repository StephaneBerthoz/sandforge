/**
 * What stays in the target of the loads a reload replaces, and why: what a
 * removal of them would leave, and what their purge leaves under the records
 * of an object the configuration deactivates instead of deleting
 * (`undeletableObjects`).
 */

import type { RemovalPreviewObject } from '../forge/ForgeRunRemoval.js';
import type { TargetObjectDescribe } from './loadTypes.js';

/**
 * What a removal of the loads a reload replaces would leave in the org, per
 * object, from the preview of each: the records it keeps as changed since,
 * those it keeps for records that stay under them, those of an object the
 * user may not delete, those it cannot see and those it could not read.
 * Empty when it would take them all.
 *
 * A record held by nothing but what the target's automation likely made for
 * the load is left too, unless the reload is asked to sweep, which takes
 * those first, as it takes them before a removal's deletes.
 *
 * Neither leaves the reload anything to stand beside of an object the
 * configuration deactivates (`declared`): its purge deactivates those records
 * the user may not delete, and leaves in place what holds nothing but them.
 * Counted, a reload over a load holding one was refused for good.
 */
export function leftByRemovalOf(
  previews: ReadonlyArray<{
    objects: ReadonlyArray<
      Pick<
        RemovalPreviewObject,
        | 'objectApiName'
        | 'keptChanged'
        | 'undeletable'
        | 'notVisible'
        | 'unread'
        | 'keptDependents'
        | 'heldBy'
        | 'heldByAutomation'
      >
    >;
  }>,
  swept = false,
  declared: Readonly<Record<string, string>> = {},
): Array<{ objectApiName: string; left: number; why: string[] }> {
  const deactivated = (objectApiName: string): boolean =>
    Object.prototype.hasOwnProperty.call(declared, objectApiName);
  const byObject = new Map<string, { left: number; why: Set<string> }>();
  for (const { objects } of previews) {
    for (const object of objects) {
      const byAutomation = object.heldByAutomation ?? 0;
      const heldByDeactivated =
        object.heldBy !== undefined && object.heldBy.length > 0 && object.heldBy.every(deactivated);
      const held = heldByDeactivated
        ? 0
        : (object.keptDependents ?? 0) - (swept ? byAutomation : 0);
      const undeletable = deactivated(object.objectApiName) ? 0 : object.undeletable;
      const holders = object.heldBy && object.heldBy.length > 0 ? object.heldBy.join(', ') : '';
      const parts = [
        object.keptChanged > 0 ? `${object.keptChanged} changed since the load` : '',
        held > 0
          ? (holders
              ? `${held} kept for records that stay under them (${holders})`
              : // Named by no object, they were kept as what hangs from them could not be read.
                `${held} kept as what hangs from them could not be read`) +
            (!swept && byAutomation > 0
              ? `, ${byAutomation} of them for what the target's automation likely made for ` +
                'the load, which a sweep takes first'
              : '')
          : '',
        undeletable > 0 ? `${undeletable} the user may not delete` : '',
        object.notVisible > 0 ? `${object.notVisible} out of the user's sight` : '',
        object.unread > 0 ? `${object.unread} that could not be read` : '',
      ].filter(Boolean);
      const left =
        object.keptChanged + Math.max(0, held) + undeletable + object.notVisible + object.unread;
      if (left === 0) continue;
      const entry = byObject.get(object.objectApiName) ?? { left: 0, why: new Set<string>() };
      entry.left += left;
      for (const part of parts) entry.why.add(part);
      byObject.set(object.objectApiName, entry);
    }
  }
  return [...byObject].map(([objectApiName, { left, why }]) => ({
    objectApiName,
    left,
    why: [...why],
  }));
}

/** What {@link keptUnderDeactivated} reads of the target. */
export interface DeactivatedHoldReads {
  describe(objectApiName: string): Promise<TargetObjectDescribe>;
  /** The rows of `ids`, their Id and `fields`. */
  readRecords(
    objectApiName: string,
    fields: readonly string[],
    ids: readonly string[],
  ): Promise<Array<Record<string, unknown>>>;
}

/**
 * Take out of a purge's `residuals` each record that a record it deactivates
 * hangs from, through a relationship the target deletes along
 * (`cascadeChildren`): deleted, it would take with it the record the
 * configuration says to deactivate, not delete (`declared`). A parent whose
 * children could not be read is left in place too.
 *
 * @returns Per object, how many it left in place; empty when none.
 */
export async function keptUnderDeactivated(
  reads: DeactivatedHoldReads,
  residuals: Map<string, string[]>,
  declared: Readonly<Record<string, string>>,
): Promise<Record<string, number>> {
  const kept: Record<string, number> = {};
  const isDeclared = (objectApiName: string): boolean =>
    Object.prototype.hasOwnProperty.call(declared, objectApiName);
  for (const [parent, ids] of [...residuals]) {
    if (isDeclared(parent) || ids.length === 0) continue;
    let children: ReadonlyArray<{ childSObject: string; field: string }>;
    try {
      children = (await reads.describe(parent)).cascadeChildren ?? [];
    } catch {
      continue;
    }
    const parents = new Set(ids.map((id) => id.slice(0, 15)));
    const holding = new Set<string>();
    for (const { childSObject, field } of children) {
      const deactivated = isDeclared(childSObject) ? (residuals.get(childSObject) ?? []) : [];
      if (deactivated.length === 0) continue;
      try {
        for (const row of await reads.readRecords(childSObject, [field], deactivated)) {
          const points = row[field];
          if (typeof points === 'string' && parents.has(points.slice(0, 15))) {
            holding.add(points.slice(0, 15));
          }
        }
      } catch {
        for (const id of parents) holding.add(id);
      }
    }
    if (holding.size === 0) continue;
    const left = ids.filter((id) => !holding.has(id.slice(0, 15)));
    kept[parent] = ids.length - left.length;
    if (left.length > 0) residuals.set(parent, left);
    else residuals.delete(parent);
  }
  return kept;
}

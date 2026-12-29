/**
 * What a clone says, once its rows are read, of the objects it said the
 * target's automation runs on. It reads that automation before any row, on
 * every object of its graph: a clone of one account said "the 19 object(s) the
 * run writes", and seven of them had no record under that account.
 */

import type { WritePlan } from '../../src/modules/forge/ForgeRunGate.js';

/** The objects the line names, past which it says how many more. */
const NAMED = 10;

/**
 * Of the objects the clone may write, how many have a record to write, and
 * which have none; no line when each has one.
 *
 * @param automation - What was read of the target: its objects are those the clone may write.
 * @param plan - The rows the clone has to write, per object.
 */
export function objectsWithoutARecord(
  automation: { readonly objectsRead: readonly string[] },
  plan: { readonly objects: ReadonlyArray<Pick<WritePlan['objects'][number], 'objectApiName'>> },
): string[] {
  const written = new Set(plan.objects.map(({ objectApiName }) => objectApiName.toLowerCase()));
  const all = automation.objectsRead;
  const without = all.filter((name) => !written.has(name.toLowerCase()));
  if (without.length === 0) return [];
  const more = without.length - NAMED;
  const names = without.slice(0, NAMED).join(', ') + (more > 0 ? ` and ${more} more` : '');
  return [
    `  of the ${all.length} object(s) the run may write, ${all.length - without.length} ` +
      `${all.length - without.length === 1 ? 'has' : 'have'} a record to write and ` +
      `${without.length} ${without.length === 1 ? 'has' : 'have'} none: ${names}`,
  ];
}

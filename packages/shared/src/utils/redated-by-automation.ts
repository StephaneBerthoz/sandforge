import type { ForgeRedatedByAutomation } from '../types/forge.types.js';

/**
 * The records of several counts together, each user named once. Undefined
 * when there is none: a count says nothing of what it does not hold.
 */
export function redatedInAll(
  counts: ReadonlyArray<ForgeRedatedByAutomation | undefined>,
): ForgeRedatedByAutomation | undefined {
  const said = counts.filter((count) => count !== undefined);
  if (said.length === 0) return undefined;
  const afterRun = said.reduce((sum, count) => sum + (count.afterRun ?? 0), 0);
  return {
    count: said.reduce((sum, { count }) => sum + count, 0),
    users: [...new Set(said.flatMap(({ users }) => users))],
    ...(afterRun > 0 ? { afterRun } : {}),
  };
}

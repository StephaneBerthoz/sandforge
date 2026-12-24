import type { ForgeRedatedByAutomation } from '@sandforge/shared';

/**
 * Of one object's records, those someone else than the run's user was the last
 * to modify that a removal or its sweep takes all the same, with who: only the
 * reader knows that user for a colleague rather than an integration's.
 *
 * @param named - What the user of an Id is called: the Id itself where the org did not say.
 */
export function redatedByAutomationLines(
  redated: ForgeRedatedByAutomation | undefined,
  named: (userId: string) => string = (userId) => userId,
): string[] {
  if (!redated || redated.count === 0) return [];
  return [
    `      ${redated.count} last changed as the run wrote by ${redated.users.map(named).join(', ')}, ` +
      'who changed nearly all it wrote, or nearly all of one object as it wrote it: read as the ' +
      "target's automation, and not kept for it",
  ];
}

/** What the users of `names` are called, by Id: the Id itself for one it does not name. */
export const namedIn =
  (names: Readonly<Record<string, string>> | undefined) =>
  (userId: string): string =>
    names?.[userId] ?? userId;

/** The records of several counts together, the users of each named once. */
export function redatedInAll(
  counts: ReadonlyArray<ForgeRedatedByAutomation | undefined>,
): ForgeRedatedByAutomation | undefined {
  const said = counts.filter((count) => count !== undefined);
  if (said.length === 0) return undefined;
  return {
    count: said.reduce((sum, { count }) => sum + count, 0),
    users: [...new Set(said.flatMap(({ users }) => users))],
  };
}

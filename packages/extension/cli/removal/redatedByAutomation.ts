import type { ForgeRedatedByAutomation } from '@sandforge/shared';

/**
 * What keeps in the org a record a removal reads as the target's automation's:
 * its reader is the one who knows the user it names for a colleague, and a
 * change made since the run is kept whoever made it.
 */
export const KEPT_ONCE_CHANGED_AGAIN =
  "to keep a record read as the target's automation's, change any field of it before the removal: " +
  'a record changed since the run stays, whoever changed it';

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
  const when =
    (redated.afterRun ?? 0) > 0
      ? 'as the run wrote, or within 10 s of being created once it had ended,'
      : 'as the run wrote';
  return [
    `      ${redated.count} last changed ${when} by ${redated.users.map(named).join(', ')}, ` +
      'who changed nearly all it wrote, or nearly all of one object as it wrote it: read as the ' +
      "target's automation, and not kept for it",
  ];
}

/** What the users of `names` are called, by Id: the Id itself for one it does not name. */
export const namedIn =
  (names: Readonly<Record<string, string>> | undefined) =>
  (userId: string): string =>
    names?.[userId] ?? userId;

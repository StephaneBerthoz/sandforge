import type { ForgeRedatedByAutomation } from '@sandforge/shared';

/** Whose automation it is, by what wrote the records: a rewind has no target, it returns an org to its own past. */
const orgOf = (of: string): string => (of === 'rewind' ? 'the org' : 'the target');

/**
 * What keeps in the org a record a removal reads as the target's automation's:
 * its reader is the one who knows the user it names for a colleague, and a
 * change made since the run is kept whoever made it.
 *
 * @param of - What wrote the records, as its command calls it: a run, a load, a rewind.
 * @param taken - What takes them: a removal, or a rewind's undo.
 */
export const keptOnceChangedAgain = (of = 'run', taken = 'removal'): string =>
  `to keep a record read as ${orgOf(of)}'s automation's, change any field of it before the ${taken}: ` +
  `a record changed since the ${of} stays, whoever changed it`;

/** {@link keptOnceChangedAgain}, of a run. */
export const KEPT_ONCE_CHANGED_AGAIN = keptOnceChangedAgain();

/**
 * Of one object's records, those someone else than the run's user was the last
 * to modify that a removal or its sweep takes all the same, with who: only the
 * reader knows that user for a colleague rather than an integration's.
 *
 * @param named - What the user of an Id is called: the Id itself where the org did not say.
 * @param of - What wrote the records, as its command calls it.
 */
export function redatedByAutomationLines(
  redated: ForgeRedatedByAutomation | undefined,
  named: (userId: string) => string = (userId) => userId,
  of = 'run',
): string[] {
  if (!redated || redated.count === 0) return [];
  const when =
    (redated.afterRun ?? 0) > 0
      ? `as the ${of} wrote, or within 10 s of being created once it had ended,`
      : `as the ${of} wrote`;
  return [
    `      ${redated.count} last changed ${when} by ${redated.users.map(named).join(', ')}, ` +
      'who changed nearly all it wrote, or nearly all of one object as it wrote it: read as ' +
      `${orgOf(of)}'s automation, and not kept for it`,
  ];
}

/** What the users of `names` are called, by Id: the Id itself for one it does not name. */
export const namedIn =
  (names: Readonly<Record<string, string>> | undefined) =>
  (userId: string): string =>
    names?.[userId] ?? userId;

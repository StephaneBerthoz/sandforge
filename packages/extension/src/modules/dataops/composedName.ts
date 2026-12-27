/**
 * The name the org composes of a person's first and last name — a person
 * account's `Name` —, which a run reads and does not write: what a text that
 * gives it takes in its place. Emptied to `[REDACTED]`, it told nobody that
 * the note and its account are about one person.
 */

/** The fields the org composes a name of, in the order it writes them. */
const PARTS = ['FirstName', 'LastName'] as const;

/**
 * What the run writes in place of a row's composed name: its first and last
 * name, as the copy's own `Name` will read, or the one of the two it holds.
 *
 * Undefined for any other field, for a `Name` the row is written with, and
 * where the run anonymizes neither of the two: what they hold is then the
 * real name.
 *
 * @param field - The field read and not written.
 * @param written - The row as the run writes it.
 * @param anonymized - The fields the run anonymizes on it.
 */
export function composedNameOf(
  field: string,
  written: Readonly<Record<string, unknown>>,
  anonymized: readonly { name: string }[],
): string | undefined {
  if (field !== 'Name' || typeof written['Name'] === 'string') return undefined;
  const masked = new Set(anonymized.map(({ name }) => name));
  const held = PARTS.flatMap((part) => {
    const value = written[part];
    return typeof value === 'string' && value.trim() !== '' ? [{ part, value }] : [];
  });
  if (!held.some(({ part }) => masked.has(part))) return undefined;
  return held.map(({ value }) => value).join(' ');
}

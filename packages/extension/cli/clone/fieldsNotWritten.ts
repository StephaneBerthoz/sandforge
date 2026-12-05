/**
 * What a clone's summary says of the fields the target took none of the
 * values of (`ExecutionSummary.fieldsNotWritten`): each under its object,
 * with the rows that carried a value and why, the way to have it copied
 * where there is one.
 *
 * In a module of its own so that the clone's summary only calls it.
 */
import type { ForgeFieldNotWritten } from '@sandforge/shared';

/** Why the target took none of a field's values, and what has it copied, where something does. */
function whyWords(entry: ForgeFieldNotWritten): string {
  switch (entry.reason) {
    case 'absent':
      return 'not in the target; deploy it there to copy its values';
    case 'hidden':
      return (
        'hidden from the user the run writes as by field-level security; ' +
        'give that user Edit on it'
      );
    case 'not-creatable':
      return 'read only for the user the run writes as';
    case 'unclassified':
      return (
        'left out of what the target shows the user the run writes as, its FieldDefinition not read' +
        (entry.unclassifiedBecause !== undefined ? ` (${entry.unclassifiedBecause})` : '')
      );
  }
}

/**
 * The summary's lines of the fields the target took none of the values of,
 * a blank line first; none when there were none. A dry run says them as
 * what a run would leave out.
 */
export function fieldsNotWrittenLines(
  entries: readonly ForgeFieldNotWritten[] | undefined,
  dryRun: boolean,
): string[] {
  if (entries === undefined || entries.length === 0) return [];
  const objects = new Set(entries.map(({ objectApiName }) => objectApiName)).size;
  const head = dryRun
    ? 'fields a run would leave out of every record it writes'
    : 'fields left out of every record written';
  return [
    '',
    `${head}, the target taking none of their values (${objects} object(s)):`,
    ...entries.map(
      (entry) =>
        `  ${entry.objectApiName}  ${entry.field} on ${entry.rows} row${entry.rows === 1 ? '' : 's'}: ` +
        whyWords(entry),
    ),
  ];
}

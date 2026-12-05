/**
 * What a clone's summary says of the fields the target took none of the
 * values of (`ExecutionSummary.fieldsNotWritten`): each under its object,
 * with the rows sent that carried a value — written or refused alike — and
 * why, the way to have it copied where there is one.
 *
 * In a module of its own so that the clone's summary only calls it.
 */
import type { ForgeFieldNotWritten } from '@sandforge/shared';
import { isCustomField } from '../../src/core/metadata/fieldDefinitions.js';

/** Why the target took none of a field's values, and what has it copied, where something does. */
function whyWords(entry: ForgeFieldNotWritten): string {
  switch (entry.reason) {
    case 'absent':
      // A standard field comes with a feature of the org, which no deploy
      // brings: multiple currencies, the object's record types.
      return isCustomField(entry.field)
        ? 'not in the target; deploy it there to copy its values'
        : 'the target has no such field: the feature that gives it is off there';
    case 'hidden':
      return (
        'hidden from the user the run writes as by field-level security; ' +
        'give that user Edit on it'
      );
    case 'not-creatable':
      return 'read only for the user the run writes as';
    case 'unclassified':
      return (
        'left out of what the target shows the user the run writes as; hidden there or ' +
        'missing, its FieldDefinition could not tell' +
        (entry.unclassifiedBecause !== undefined ? ` (${entry.unclassifiedBecause})` : '')
      );
  }
}

/**
 * The summary's lines of the fields the target took none of the values of,
 * a blank line first; none when there were none. A dry run says them as
 * what a run would leave out of the records it sends.
 */
export function fieldsNotWrittenLines(
  entries: readonly ForgeFieldNotWritten[] | undefined,
  dryRun: boolean,
): string[] {
  if (entries === undefined || entries.length === 0) return [];
  const objects = new Set(entries.map(({ objectApiName }) => objectApiName)).size;
  const head = dryRun
    ? 'fields a run would leave out of the records it sends'
    : 'fields left out of the records sent';
  return [
    '',
    `${head}, the target taking none of their values (${objects} object(s)):`,
    ...entries.map(
      (entry) =>
        `  ${entry.objectApiName}  ${entry.field} on ${entry.rows} row${entry.rows === 1 ? '' : 's'} ` +
        `${dryRun ? 'to send' : 'sent'}: ${whyWords(entry)}`,
    ),
  ];
}

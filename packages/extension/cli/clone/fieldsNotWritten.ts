/**
 * What a clone's summary says of the fields the target took none of the
 * values of (`ExecutionSummary.fieldsNotWritten`): each under its object,
 * with the rows sent that carried a value — written or refused alike — and
 * why, the way to have it copied where there is one.
 *
 * In a module of its own so that the clone's summary only calls it, and an
 * environment says the same of a clone it ran.
 */
import type { ForgeFieldNotWritten } from '@sandforge/shared';
import { isCustomField } from '../../src/core/metadata/fieldDefinitions.js';

/**
 * Why the target took none of a field's values, and what has it copied, where
 * something does; said of `several` fields when more than one share it.
 */
function whyWords(entry: ForgeFieldNotWritten, several = false): string {
  switch (entry.reason) {
    case 'absent':
      // A standard field comes with a feature of the org, which no deploy
      // brings: multiple currencies, the object's record types.
      if (isCustomField(entry.field)) {
        return several
          ? 'not in the target; deploy them there to copy their values'
          : 'not in the target; deploy it there to copy its values';
      }
      return several
        ? 'the target has no such fields: the features that give them are off there'
        : 'the target has no such field: the feature that gives it is off there';
    case 'hidden':
      return (
        'hidden from the user the run writes as by field-level security; ' +
        `give that user Edit on ${several ? 'them' : 'it'}`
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

/** A field, and on how many of the rows sent it had a value. */
const onRows = ({ field, rows }: ForgeFieldNotWritten): string =>
  `${field} on ${rows} row${rows === 1 ? '' : 's'}`;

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
        `  ${entry.objectApiName}  ${onRows(entry)} ` +
        `${dryRun ? 'to send' : 'sent'}: ${whyWords(entry)}`,
    ),
  ];
}

/**
 * The same for whoever ran the clone among other scripts, an environment's
 * plan and its apply: a line an object and a reason, naming every field kept
 * out for it, as one permission set left out hides them all.
 */
export function fieldsNotWrittenNotes(
  entries: readonly ForgeFieldNotWritten[] | undefined,
  dryRun: boolean,
): string[] {
  const alike = new Map<string, ForgeFieldNotWritten[]>();
  for (const entry of entries ?? []) {
    const key = `${entry.objectApiName}: ${whyWords(entry)}`;
    alike.set(key, [...(alike.get(key) ?? []), entry]);
  }
  return [...alike.values()].map(
    (fields) =>
      `${fields[0].objectApiName}: ${dryRun ? 'would be sent' : 'sent'} without ` +
      `${fields.map(onRows).join(', ')}: ${whyWords(fields[0], fields.length > 1)}`,
  );
}

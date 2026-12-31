/**
 * What the command line says of the values a frozen dataset kept without a
 * rule: the real addresses and numbers one frozen by an earlier version still
 * holds, or may hold in a file that could not be read, and those an extraction emptied instead,
 * of these fields and of the others, or cut. Fields and counts: no value.
 */

import {
  personalFieldsFirst,
  type FrozenContactPointsKept,
  type FrozenValuesNotKept,
} from '@sandforge/shared';

const KIND_WORDS: Readonly<Record<FrozenContactPointsKept['kind'], string>> = {
  email: 'email address(es)',
  phone: 'phone number(s)',
};

/** Of a dataset frozen by an earlier version: what it holds as its source does, and the way out. */
export function contactPointsKeptLines(
  kept: readonly FrozenContactPointsKept[] | undefined,
): string[] {
  if (kept === undefined || kept.length === 0) return [];
  const held = kept
    .map(({ field, kind, values }) => `${values} ${KIND_WORDS[kind]} in ${field}`)
    .join(', ');
  return [
    `! the dataset holds, as its source does: ${held}. The version that froze it kept what this ` +
      'one does not. Extract it again, and replace the copies already shared.',
  ];
}

/** Of a dataset frozen by an earlier version: the objects whose files could not be read for them. */
export function contactPointsUnreadLines(objects: readonly string[] | undefined): string[] {
  if (objects === undefined || objects.length === 0) return [];
  return [
    `! the dataset's files of ${objects.join(', ')} could not be read. The version that froze it ` +
      'may have kept real email addresses or phone numbers there. Give your user the right to ' +
      "read them, in the dataset's data folder, or extract it again, before you share it.",
  ];
}

/** Of an extraction: the values it emptied in fields kept without a rule, and how to keep one. */
export function valuesNotKeptLines(emptied: readonly FrozenValuesNotKept[] | undefined): string[] {
  if (emptied === undefined || emptied.length === 0) return [];
  return [
    'emptied, no value the source lists for the picklist, or an address or a phone number: ' +
      emptied.map(({ field, values }) => `${field} (${values})`).join(', ') +
      '. To keep the values of such a field as they are, give it a rule {"generator": "keep", ' +
      '"approved": true} in the rules file, then extract again',
  ];
}

/** How many fields emptied without a rule are named: an empty rules file empties them all. */
const FIELDS_NAMED = 12;

/** Of an extraction: the fields it emptied for want of a rule, those that matter first, and the way out. */
export function clearedWithoutARuleLines(
  cleared: readonly FrozenValuesNotKept[] | undefined,
): string[] {
  if (cleared === undefined || cleared.length === 0) return [];
  const values = new Map(cleared.map((each) => [each.field, each.values]));
  const fields = personalFieldsFirst([...values.keys()]);
  const named = fields.slice(0, FIELDS_NAMED).map((field) => `${field} (${values.get(field)})`);
  const more = fields.length - named.length;
  return [
    'emptied, the rules file having no rule for them: ' +
      named.join(', ') +
      (more > 0
        ? ` and ${more} more field(s), which the manifest names (coverage.clearedWithoutARule)`
        : '') +
      '. To have one in the dataset, give it a rule that pseudonymizes it (rules --draft ' +
      'proposes one for each), then extract again',
  ];
}

/** Of an extraction: the texts it cut to the length of their field, and why. */
export function textsCutInADatasetLines(cut: readonly FrozenValuesNotKept[] | undefined): string[] {
  if (cut === undefined || cut.length === 0) return [];
  return [
    'text cut to the length of its field, its end left out: ' +
      cut.map(({ field, values }) => `${field} (${values})`).join(', ') +
      ': a made-up address or number can be longer than the one it replaces, and a load refuses ' +
      'a text longer than its field. The manifest counts them (coverage.textsCut)',
  ];
}

/**
 * What the command line says of the values a frozen dataset kept without a
 * rule: the real addresses and numbers one frozen by an earlier version still
 * holds, or may hold in a file that could not be read, and those an extraction emptied instead. Fields and counts: no value.
 */

import type { FrozenContactPointsKept, FrozenValuesNotKept } from '@sandforge/shared';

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

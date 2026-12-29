/**
 * What the command line says of the values a frozen dataset kept without a
 * rule: the real addresses and numbers one frozen by an earlier version still
 * holds, and those an extraction emptied instead. Fields and counts: no value.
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

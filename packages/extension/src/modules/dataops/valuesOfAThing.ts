/**
 * The names a contact typed for a service holds in its own fields, "Help" and
 * "Desk", told from the other values its texts are read for. Each value of a
 * record is looked for by itself, whatever its case: "open a help desk
 * ticket", in the description of that contact, had both words replaced, and
 * "Order 12" lost its first one. Such a name is left to be read whole and with
 * its capitals (`RunNames`), as in the texts of the records about it.
 *
 * Pure: values in, those to look for by themselves out.
 */

import { namesSomeoneWhole } from './everyPersonalField.js';
import { isFirstNameField, isLastNameField } from './firstNameFields.js';
import { plainLetters } from './lettersFolded.js';
import { saysAThing } from './namesOfAThing.js';
import type { KnownValue } from './textRedaction.js';

/** The words of a name, without its case nor its accents. */
function wordsOf(name: string): string[] {
  const plain = name
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}+/gu, '');
  return plainLetters(plain, true)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== '');
}

/** Whether a name held in two fields, or in one, is a service's, a role's or a place's. */
export function isAThing(name: string): boolean {
  const [first, ...others] = wordsOf(name);
  return others.length > 0 && saysAThing([first!], others) === 'thing';
}

/** What each list of values gives, for the many texts of a record. */
const read = new WeakMap<readonly KnownValue[], readonly KnownValue[]>();

/** The values of a record that are looked for by themselves: all, but the names of a contact typed for a service. */
export function withoutAThing(values: readonly KnownValue[]): readonly KnownValue[] {
  const held = read.get(values);
  if (held) return held;
  const isOf =
    (isIts: (field: string) => boolean) =>
    ({ field }: KnownValue): boolean =>
      field !== undefined && isIts(field);
  const lasts = values.filter(isOf(isLastNameField));
  const firsts = lasts.length === 0 ? [] : values.filter(isOf(isFirstNameField));
  const things = new Set<KnownValue>();
  for (const last of lasts) {
    if (isAThing(last.original)) things.add(last);
    for (const first of firsts) {
      if (isAThing(`${first.original} ${last.original}`)) things.add(first).add(last);
    }
  }
  for (const value of values) {
    const isWhole =
      value.whole === true ||
      (value.field !== undefined && namesSomeoneWhole('', value.field)) ||
      (value.field === 'Name' && lasts.length > 0);
    if (isWhole && isAThing(value.original)) things.add(value);
  }
  const left = things.size === 0 ? values : values.filter((value) => !things.has(value));
  read.set(values, left);
  return left;
}

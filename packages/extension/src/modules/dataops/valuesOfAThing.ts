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

import { asItsCompany } from './companyWord.js';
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
type LookedFor = ReadonlyMap<KnownValue, KnownValue>;
const read = new WeakMap<readonly KnownValue[], LookedFor>();
const readAlone = new WeakMap<readonly KnownValue[], LookedFor>();
const NONE: LookedFor = new Map();

/**
 * The values of a record that are looked for by themselves, each as a text is
 * read for it: all, but the names of a contact typed for a service, and that
 * of a company any text says as it is written alone (`asItsCompany`).
 *
 * @param isReadWhole - Whether the names of the record are looked for whole
 *   beside them; else a service's are looked for as any value is.
 */
export function lookedForAlone<V extends KnownValue>(
  values: readonly V[],
  isReadWhole = true,
): ReadonlyMap<V, KnownValue> {
  if (values.length === 0) return NONE as ReadonlyMap<V, KnownValue>;
  const cache = isReadWhole ? read : readAlone;
  const held = cache.get(values);
  if (held) return held as ReadonlyMap<V, KnownValue>;
  const isOf =
    (isIts: (field: string) => boolean) =>
    ({ field }: KnownValue): boolean =>
      field !== undefined && isIts(field);
  const lasts = values.filter(isOf(isLastNameField));
  const firsts = lasts.length === 0 ? [] : values.filter(isOf(isFirstNameField));
  const things = new Set<KnownValue>();
  for (const last of isReadWhole ? lasts : []) {
    if (isAThing(last.original)) things.add(last);
    for (const first of firsts) {
      if (isAThing(`${first.original} ${last.original}`)) things.add(first).add(last);
    }
  }
  for (const value of isReadWhole ? values : []) {
    const isWhole =
      value.whole === true ||
      (value.field !== undefined && namesSomeoneWhole('', value.field)) ||
      (value.field === 'Name' && lasts.length > 0);
    if (isWhole && isAThing(value.original)) things.add(value);
  }
  const left = new Map(
    values
      .filter((value) => !things.has(value))
      .map((value) => [value, asItsCompany(value, lasts.length > 0)] as const),
  );
  cache.set(values, left);
  return left;
}

/**
 * What a field the org requires is written with where the mode `everything`
 * would write it empty: a birthdate, a website, a country. Written empty, the
 * org refused the whole record for it (`REQUIRED_FIELD_MISSING`), and the
 * copy lacked a contact to be rid of a date.
 *
 * Pure: a type in, a value out.
 */

/** The page of no one: `.invalid` is served nowhere. */
const NO_PAGE = 'https://example.invalid';

/** Types a made-up word is written in: a combobox takes one its list does not offer. */
const TEXT_TYPES: ReadonlySet<string> = new Set([
  'string',
  'textarea',
  'encryptedstring',
  'combobox',
]);

const NUMBER_TYPES: ReadonlySet<string> = new Set(['double', 'int', 'long', 'currency', 'percent']);

/**
 * A value of the field's type that says nothing of anyone, or `undefined`
 * where none can be made up: a picklist holds its value to a list of the
 * org's, and an email or a phone has a method of its own, which empties none.
 * Such a field is left empty, and the org names it in refusing the record.
 *
 * @param type - The field's Salesforce type.
 * @param token - Eight hex digits or more, drawn from the value replaced.
 * @param length - The most characters the field takes, when the describe says.
 */
export function madeUpWhereRequired(
  type: string,
  token: string,
  length?: number,
): string | number | undefined {
  const lower = type.toLowerCase();
  if (lower === 'date') return '1970-01-01';
  if (lower === 'datetime') return '1970-01-01T00:00:00.000Z';
  if (NUMBER_TYPES.has(lower)) return 0;
  const drawn = token.slice(0, 8);
  const fits = (value: string): boolean =>
    length === undefined || length <= 0 || value.length <= length;
  if (lower === 'url') return fits(`${NO_PAGE}/${drawn}`) ? `${NO_PAGE}/${drawn}` : NO_PAGE;
  if (!TEXT_TYPES.has(lower)) return undefined;
  return fits(`fake_${drawn}`) ? `fake_${drawn}` : drawn.slice(0, length);
}

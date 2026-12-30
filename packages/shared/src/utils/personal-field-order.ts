import { apiNameWords, contactPointOf } from './contact-points.js';

/**
 * The standard fields that hold the name of a person or of a company, the
 * one a reader looks for first.
 */
const NAMES_READ_FIRST: readonly string[] = ['Name', 'FirstName', 'LastName', 'Company'];

/** The words of an API name that say its field holds the name of a person or of a company. */
const NAME_WORDS: ReadonlySet<string> = new Set([
  'name',
  'names',
  'firstname',
  'lastname',
  'middlename',
  'fullname',
  'surname',
  'company',
  'nom',
  'noms',
  'prenom',
  'prenoms',
]);

/** Where a field stands in a list of personal fields: a name, an email, a phone, anything else. */
function rankOf(field: string): number {
  if (apiNameWords(field).some((word) => NAME_WORDS.has(word))) return 0;
  const contactPoint = contactPointOf(field, 'string');
  if (contactPoint === 'email' || /username/i.test(field)) return 1;
  return contactPoint === 'phone' ? 2 : 3;
}

/**
 * Personal fields in the order a list names them, which a question, a line or
 * an answer cuts after the first few: names, emails and phone numbers, then
 * the others that hold something, each by its API name; last, those read and
 * found empty on every record looked at. By the alphabet alone, the parts of
 * an account's address came first, and its name, the one field that said
 * whose it was, was among those only counted.
 *
 * @param fields - The API names, in any order.
 * @param empty - Of them, those no record looked at holds a value in; none
 *   given when nobody looked.
 */
export function personalFieldsFirst(
  fields: readonly string[],
  empty: readonly string[] = [],
): string[] {
  const nothingIn = new Set(empty);
  const placed = fields.map((field) => {
    const first = NAMES_READ_FIRST.indexOf(field);
    return {
      field,
      nothing: nothingIn.has(field) ? 1 : 0,
      rank: rankOf(field),
      first: first === -1 ? NAMES_READ_FIRST.length : first,
    };
  });
  return placed
    .sort(
      (a, b) =>
        a.nothing - b.nothing ||
        a.rank - b.rank ||
        a.first - b.first ||
        a.field.localeCompare(b.field),
    )
    .map(({ field }) => field);
}

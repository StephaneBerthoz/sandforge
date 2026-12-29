/**
 * The fields a CSV import leaves empty that the org asks of every new record.
 *
 * The map step of the import and its check both name them: one rule, so that
 * the step never asks for a column the check does without, or the reverse.
 */

import { accountKindRequiring } from './account-kinds.js';

/** A field of the object the rows go to, by what an import without it meets. */
export interface FieldOnCreate {
  readonly name: string;
  readonly label: string;
  /** Whether a new record is refused without a value of it: the org gives it none itself. */
  readonly needsValue: boolean;
}

/** A field every new record needs that no column goes to. */
export interface RequiredFieldUnmapped {
  field: string;
  label: string;
  /**
   * Of an account's name, in an org with person accounts: the last name, which
   * a person account is asked for in its place. A column for either will do.
   */
  forPersonAccounts?: { field: string; label: string };
}

/**
 * The fields that name each kind of account, in an org with person accounts:
 * a company's `Name`, a person's `LastName`. The describe of such an org calls
 * both optional, as neither is asked of the other kind, and the org refuses
 * the account that gives neither. Undefined for any other object, and in an
 * org without person accounts, where an account has no last name and its
 * describe says its name is required.
 */
export function accountNamesOf<F extends { readonly name: string }>(
  objectApiName: string,
  fields: readonly F[],
): { business: F; person: F } | undefined {
  const of = (kind: 'business' | 'person'): F | undefined =>
    fields.find(({ name }) => accountKindRequiring(objectApiName, name) === kind);
  const business = of('business');
  const person = of('person');
  return business && person && { business, person };
}

/** The last name of a person account, which tells its row from a company's. */
const LAST_NAME = 'LastName';

/**
 * Whether an account is asked for a field as a person account alone: a field
 * of its contact, `__pc`. An org that requires one describes it as required
 * of every account, and a company's goes in without it.
 */
export function askedOfPersonAccounts(field: string): boolean {
  return field.endsWith('__pc');
}

/**
 * The fields every new record needs that no column goes to. The name of a
 * person account is made of its `LastName`, which stands for it; a file
 * without one holds companies, asked for no field of a person account. A file
 * of accounts with neither is asked for one of the two, whatever the describe
 * says of them ({@link accountNamesOf}).
 *
 * @param fields - The fields of the object a write takes.
 * @param mapped - The API names the columns go to.
 * @param objectApiName - The object the rows go to.
 */
export function requiredFieldsUnmapped(
  fields: readonly FieldOnCreate[],
  mapped: ReadonlySet<string>,
  objectApiName = '',
): RequiredFieldUnmapped[] {
  const persons = mapped.has(LAST_NAME);
  const names = accountNamesOf(objectApiName, fields);
  const said = ({ name, label }: FieldOnCreate) => ({ field: name, label });
  return fields.flatMap((field): RequiredFieldUnmapped[] => {
    const { name, needsValue } = field;
    if (mapped.has(name)) return [];
    if (names && name === names.person.name) return [];
    if (names && name === names.business.name) {
      return persons ? [] : [{ ...said(field), forPersonAccounts: said(names.person) }];
    }
    if (!needsValue || (persons ? name === 'Name' : askedOfPersonAccounts(name))) return [];
    return [said(field)];
  });
}

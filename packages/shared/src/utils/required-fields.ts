/**
 * The fields a CSV import leaves empty that the org asks of every new record.
 *
 * The map step of the import and its check both name them: one rule, so that
 * the step never asks for a column the check does without, or the reverse.
 */

/** A field of the object the rows go to, by what an import without it meets. */
export interface FieldOnCreate {
  readonly name: string;
  readonly label: string;
  /** Whether a new record is refused without a value of it: the org gives it none itself. */
  readonly needsValue: boolean;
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
 * without one holds companies, asked for no field of a person account.
 *
 * @param fields - The fields of the object.
 * @param mapped - The API names the columns go to.
 */
export function requiredFieldsUnmapped(
  fields: readonly FieldOnCreate[],
  mapped: ReadonlySet<string>,
): { field: string; label: string }[] {
  const persons = mapped.has(LAST_NAME);
  return fields
    .filter(
      ({ name, needsValue }) =>
        needsValue &&
        !mapped.has(name) &&
        !(persons ? name === 'Name' : askedOfPersonAccounts(name)),
    )
    .map(({ name, label }) => ({ field: name, label }));
}

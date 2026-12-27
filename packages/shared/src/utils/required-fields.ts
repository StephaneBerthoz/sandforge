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

/**
 * The fields every new record needs that no column goes to. The name of a
 * person account is made of its `LastName`, which stands for it.
 *
 * @param fields - The fields of the object.
 * @param mapped - The API names the columns go to.
 */
export function requiredFieldsUnmapped(
  fields: readonly FieldOnCreate[],
  mapped: ReadonlySet<string>,
): { field: string; label: string }[] {
  return fields
    .filter(
      ({ name, needsValue }) =>
        needsValue && !mapped.has(name) && !(name === 'Name' && mapped.has('LastName')),
    )
    .map(({ name, label }) => ({ field: name, label }));
}

/**
 * An org whose describe of an object lists no field.
 */

/**
 * Why an object described without a field is not read. Which of its fields
 * hold personal data is told from the describe, as is what to name of a
 * record: read all the same, its records gave a copy with nothing in it, or
 * one written as it was read, and a masking said it held nothing personal.
 *
 * @param org - The org that described it, as the sentence names it.
 */
export function describesNoField(objectApiName: string, org: 'org' | 'source org' = 'org'): string {
  return (
    `The ${org}'s describe of ${objectApiName} names no field, so what its records hold cannot ` +
    'be told and none of them is read. Give the user it is read as Read access to its fields, ' +
    'or leave it out.'
  );
}

/**
 * Why the target's describe of an object, without a field in it, says nothing
 * of what a row may set. Taken as the fields it lets the user set, none, each
 * record was created in the target with nothing in it.
 */
export function targetDescribesNoField(objectApiName: string): string {
  return (
    `The target org's describe of ${objectApiName} names no field, so which of them it takes ` +
    'cannot be told. Give the user the target is written as Edit access to its fields.'
  );
}

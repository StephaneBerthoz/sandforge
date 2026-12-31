/**
 * How a record of an object an admin added is read for the person it is, where
 * its fields say it is one (`isPersonObject`): their first and their last name
 * where each has a field of its own, `First_Name__c` and `Last_Name__c`, else
 * the two of their whole name, `Full_Name__c` or the `Name` of the record. A
 * `Name` that holds a number, "P-0001", names nobody.
 *
 * Whom a text is about was read of the contacts, the leads, the accounts and
 * the users alone: a case whose `Patient__c` is Octavia Pemberwick kept
 * "Octavia Pemberwick called", though the same words went where she is a
 * contact. The name of such a record is given under the names a contact's has,
 * `FirstName` and `LastName`, beside its own fields, so that what takes the one
 * takes the other.
 *
 * Pure: names, types and values in, names out.
 */

import { isOtherFirstNameField } from './firstNameFields.js';
import { halvesHeldBy, personNamePartsOf } from './personNameParts.js';
import type { PersonObjectField } from './personObjects.js';
import { namesInAWhole } from './runNames.js';

type Row = Readonly<Record<string, unknown>>;

/** The fields that name the person a record is, by API name. */
export interface FieldsOfAPerson {
  first?: string;
  last?: string;
  /** The first name they prefer, or go by. */
  others: readonly string[];
  /** Those that hold their whole name, the record's own `Name` last. */
  whole: readonly string[];
}

/** Whether the org writes a field itself, the number of a record. */
const isNumbered = ({ createable, updateable }: PersonObjectField): boolean =>
  createable === false && updateable === false;

/**
 * The fields the records of an object an admin added name their person by;
 * undefined where they are nobody, or no field shown names them.
 *
 * @param fields - The object's fields, those the user sees.
 */
export function fieldsOfAPerson(
  objectApiName: string,
  fields: readonly PersonObjectField[],
): FieldsOfAPerson | undefined {
  const parts = personNamePartsOf(objectApiName, fields);
  if (parts.size === 0) return undefined;
  const { first, last } = halvesHeldBy(parts);
  const shown = new Map(fields.map((field) => [field.name, field]));
  const whole = [...parts].flatMap(([name, part]) => {
    const field = shown.get(name);
    return part === 'wholeName' && field && !isNumbered(field) ? [name] : [];
  });
  if (whole.length === 0 && last === undefined) return undefined;
  const others = [...parts].flatMap(([name, part]) =>
    part === 'firstName' && isOtherFirstNameField(name) ? [name] : [],
  );
  return {
    ...(first ? { first } : {}),
    ...(last ? { last } : {}),
    others,
    whole: whole.sort((a, b) => Number(a === 'Name') - Number(b === 'Name')),
  };
}

/** The columns they are read by. */
export const columnsOfAPerson = ({ first, last, others, whole }: FieldsOfAPerson): string[] =>
  [first, last, ...others, ...whole].filter((name) => name !== undefined);

/** A value of a record that is written as a name is: some letters, and no digit. */
function nameIn(row: Row, field: string | undefined): string | undefined {
  const value = field === undefined ? undefined : row[field];
  if (typeof value !== 'string') return undefined;
  return /\p{L}/u.test(value) && !/\p{Nd}/u.test(value) ? value.trim() : undefined;
}

/**
 * A record with the name of its person under `FirstName` and `LastName`: of a
 * whole name, its two; of one in one word, that word as the last one.
 */
export function namedAsAContact(row: Row, { first, last, whole }: FieldsOfAPerson): Row {
  const lastName = nameIn(row, last);
  if (lastName !== undefined) {
    return { ...row, FirstName: nameIn(row, first) ?? null, LastName: lastName };
  }
  const said = whole.map((field) => nameIn(row, field)).find((name) => name !== undefined);
  const two = namesInAWhole(said);
  return { ...row, FirstName: two?.first ?? null, LastName: two?.last ?? said ?? null };
}

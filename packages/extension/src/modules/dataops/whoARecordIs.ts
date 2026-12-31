/**
 * The fields that say who a record is: the name, the address, the phones and
 * the emails of a contact, a lead, an account, or a record of an object an
 * admin added for people.
 *
 * An erasure reads the texts of the records that point at the person. Whoever
 * reports to them, is married to them or works for them points at them too,
 * and shares a first name, a last name, a phone or a street with them: read
 * as a text, those were written over with what is made up for the person, and
 * someone nobody asked to erase lost their own name.
 *
 * Pure: an object and its fields in, a yes or a no for each out.
 */

import type { DescribedField } from './DataQualityScanner.js';
import {
  everythingKindOf,
  fieldsBeside,
  type EveryPersonalFieldKind,
} from './everyPersonalField.js';
import { isPersonObject } from './personObjects.js';

/** The platform's objects whose records are someone, or the company someone works for. */
const SOMEONE: ReadonlySet<string> = new Set(['Account', 'Contact', 'Individual', 'Lead']);

/** What is written about someone, and a box ticked for them: neither says who they are. */
const ABOUT_THEM: ReadonlySet<EveryPersonalFieldKind> = new Set(['free_text', 'checkbox']);

/** An address or a number by its type, whatever the field is called. */
const REACHES_THEM: ReadonlySet<string> = new Set(['email', 'phone']);

/**
 * Whether each field of an object says who its record is.
 *
 * @param objectApiName - The object.
 * @param fields - Its described fields.
 */
export function fieldsOfWhoItIs(
  objectApiName: string,
  fields: readonly DescribedField[],
): (field: DescribedField) => boolean {
  if (!SOMEONE.has(objectApiName) && !isPersonObject(objectApiName, fields)) return () => false;
  const beside = fieldsBeside(objectApiName, fields);
  return (field) => {
    if (REACHES_THEM.has(field.type.toLowerCase())) return true;
    const kind = everythingKindOf(objectApiName, field, beside);
    return kind !== undefined && !ABOUT_THEM.has(kind);
  };
}

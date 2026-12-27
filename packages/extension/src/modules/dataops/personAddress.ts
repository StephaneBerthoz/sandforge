/**
 * The address of a person an admin added in a field of their own, `Home__c` of
 * Contact, as a run in the mode `everything` writes it: the made-up address of
 * that person, as over their mailing one, and looked for as that one is in the
 * texts of their record. Its street and its town took a token, `fake_4b2eebf9`,
 * and a description kept "can be found at 41 Pelham Row, Portland".
 */

import type { AutopilotAnonymizationRule } from '@sandforge/shared';

import { isCustomAddressPart, namesSomeoneWhole } from './everyPersonalField.js';

/** The part of a person's made-up address a field takes. */
export type PersonAddressPart = NonNullable<AutopilotAnonymizationRule['addressPart']>;

/** The part each field of a custom address takes; a state, a country and a coordinate take none. */
const MADE_UP: Readonly<Record<string, PersonAddressPart>> = {
  street: 'address',
  city: 'city',
  postalcode: 'postalCode',
};

/** The objects whose record is a person, whose name is in parts. */
const PEOPLE: ReadonlySet<string> = new Set(['contact', 'lead', 'user', 'individual']);

/**
 * The part of a person's made-up address a field of a custom address takes,
 * or undefined: a contact's or a lead's, and a person account's, whose fields
 * end in `__ps`. A company's address, `Site__c` of Account, is no one's.
 */
export function partOfAPersonsAddress(
  objectApiName: string,
  fieldName: string,
): PersonAddressPart | undefined {
  if (!isCustomAddressPart(fieldName)) return undefined;
  const isSomeones =
    /__ps$/i.test(fieldName) ||
    PEOPLE.has(objectApiName.toLowerCase()) ||
    namesSomeoneWhole(objectApiName, 'Name');
  const part = fieldName.split('__').at(-2)?.toLowerCase() ?? '';
  return isSomeones && Object.hasOwn(MADE_UP, part) ? MADE_UP[part] : undefined;
}

/** That part, as a rule of a run in the mode `everything` carries it: nothing for any other field. */
export function addressPartOfRule(
  objectApiName: string,
  fieldName: string,
): Pick<AutopilotAnonymizationRule, 'addressPart'> {
  const addressPart = partOfAPersonsAddress(objectApiName, fieldName);
  return addressPart === undefined ? {} : { addressPart };
}

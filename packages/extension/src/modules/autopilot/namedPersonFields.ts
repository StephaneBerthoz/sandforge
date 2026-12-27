/**
 * Which part of a person's name a field holds, read for the method `fake`:
 * the names of a persona go in the fields the platform names and in those an
 * admin named after a person's. A token there — `fake_1a2b3c4d` as a middle
 * name — was then written into every one-line text that named the person.
 *
 * Pure: names in, a part out.
 */

import { apiNameWords, isPersonNameField } from '../../core/precheck/PIIDetector.js';
import { namesAParty, namesSomeoneWhole } from '../dataops/everyPersonalField.js';
import { isFirstNameField } from '../dataops/shortTextRedaction.js';

/** A part of a person's name, or the whole of it. */
export type NamePart = 'first' | 'middle' | 'last' | 'whole';

/** The types a name is written in. */
const TEXT_TYPES: ReadonlySet<string> = new Set(['string', 'textarea', 'encryptedstring']);

/**
 * The words that say which first name a field holds, or whose: the ones Sync
 * reads to draw a first name (`syncTreatmentOf`).
 */
const WHICH_FIRST_NAME: ReadonlySet<string> = new Set([
  'local',
  'preferred',
  'usual',
  'usuel',
  'legal',
  'informal',
  'spouse',
]);

/**
 * The part of a person's name a field a rule covers holds, or `undefined`
 * where its name says none.
 *
 * "Nom" alone is a record's own name as often as a person's, and no detector
 * takes it for one by its API name. A rule on `Nom__c` says its label or the
 * org's classification did: it is read as a last name here, and nowhere else.
 *
 * @param objectApiName - The object of the field: a full name is a person's
 *   on a contact, a thing's on a product.
 * @param fieldApiName - The field's API name.
 * @param fieldType - Its Salesforce type. A rule that does not say it —
 *   Forge's, which makes up the names itself — has no part read.
 */
export function namePartOf(
  objectApiName: string,
  fieldApiName: string,
  fieldType: string | undefined,
): NamePart | undefined {
  if (fieldType === undefined || !TEXT_TYPES.has(fieldType.toLowerCase())) return undefined;
  const words = apiNameWords(fieldApiName).join(' ');
  if (/\bmiddle ?name\b/.test(words)) return 'middle';
  if (isFirstNameField(fieldApiName, WHICH_FIRST_NAME)) return 'first';
  if (namesSomeoneWhole(objectApiName, fieldApiName) || namesAParty(fieldApiName)) return 'whole';
  return isPersonNameField(fieldApiName) || words === 'nom' ? 'last' : undefined;
}

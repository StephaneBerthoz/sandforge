/**
 * What a masking wrote of a person account, under both names Salesforce shows
 * it by: the person's contact and its account are one record, `Contact.Email`
 * and `Account.PersonEmail` one value.
 *
 * A masking is kept under the names its run wrote (`dataChangeMarks.ts`). One
 * of the contacts alone names `Contact.Email`; a rewind compares and gives
 * back a person through the account alone, found `Account.PersonEmail` among
 * the fields nothing had masked, and wrote the real address back without a
 * question. The undo of a rewind brought it back from the recycle bin the
 * same way, and a replay set it up in another org.
 *
 * Read in an org with person accounts alone, which the flag on a checkpoint's
 * accounts or contacts tells: elsewhere a contact's phone and its account's
 * are two values. The phone and the fax have one name for a person account
 * and for a business one: masked on the contacts, they are set aside on every
 * account, as no name tells the two apart, and unmasking gives them back.
 */

import type { CheckpointObject } from '@sandforge/shared';
import { ACCOUNT, CONTACT } from '../../core/common/platformRecords.js';
import { contactFieldHeldIn, personAccountFieldOf } from '../dataops/personAccountMasking.js';
import { PERSON_ACCOUNT_FLAG } from './checkpointFields.js';
import type { DataChangeMark } from './dataChangeMarks.js';

/** Of a checkpoint's objects, what tells whether its org has person accounts. */
type HeldObjects = ReadonlyArray<Pick<CheckpointObject, 'fields'>>;

/** Whether the org a checkpoint holds `objects` of has person accounts. */
export function hasPersonAccounts(objects: HeldObjects): boolean {
  return objects.some((object) => object.fields.includes(PERSON_ACCOUNT_FLAG));
}

/**
 * A field of a contact by the name its account holds it under, in an org with
 * person accounts: one value, whichever of the two it is written to. Any
 * other field as it is.
 */
export function onTheAccount(field: string): string {
  const [object, name] = partsOf(field);
  if (object !== CONTACT.toLowerCase()) return field;
  const held = personAccountFieldOf(name);
  return held === undefined ? field : `${ACCOUNT}.${held}`;
}

/** The other way round: a person account's field by its contact's name, any other as it is. */
function onTheContact(field: string): string {
  const [object, name] = partsOf(field);
  if (object !== ACCOUNT.toLowerCase()) return field;
  const held = contactFieldHeldIn(name);
  return held === undefined ? field : `${CONTACT}.${held}`;
}

/** The object of `Object.Field`, lowercased, and the field as named. */
function partsOf(field: string): [object: string, name: string] {
  const dot = field.indexOf('.');
  return [field.slice(0, dot).toLowerCase(), field.slice(dot + 1)];
}

/**
 * `marks` as a rewind of a checkpoint of `objects`, or its undo, reads them:
 * a field masked of the contacts counts for the account that holds it too.
 *
 * Not the other way round: neither writes a person's contact, which goes with
 * its account, and the emails of the contacts of business accounts, which a
 * masking of the person accounts never touched, would stay behind.
 */
export function maskedOnTheAccount(
  marks: readonly DataChangeMark[],
  objects: HeldObjects,
): DataChangeMark[] {
  return withNames(marks, objects, (field) => [field, onTheAccount(field)]);
}

/**
 * `marks` as a replay of a checkpoint of `objects` reads them: under both
 * names, as it may set up the contacts without their accounts, a person's
 * among them.
 */
export function maskedOnBoth(
  marks: readonly DataChangeMark[],
  objects: HeldObjects,
): DataChangeMark[] {
  return withNames(marks, objects, (field) => [field, onTheAccount(field), onTheContact(field)]);
}

/** `marks`, each field masked under the names `named` gives it, in an org with person accounts. */
function withNames(
  marks: readonly DataChangeMark[],
  objects: HeldObjects,
  named: (field: string) => string[],
): DataChangeMark[] {
  if (!hasPersonAccounts(objects)) return [...marks];
  return marks.map((mark) =>
    mark.kind === 'masked' ? { ...mark, fields: [...new Set(mark.fields.flatMap(named))] } : mark,
  );
}

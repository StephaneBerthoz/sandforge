/**
 * The DataOps rule a personal field would be masked by: what a template drawn
 * from an inventory gives each field it found, and what a copy of a template
 * adds for the fields it leaves.
 *
 * Pure: it reads the field as the describe and the detector gave it, and
 * neither the org nor the page. A field a run cannot write gets nothing, as
 * does a field the org requires a value in that no method writes one of its
 * type for: a rule on either would be refused by the run, or by the org on
 * every record it holds.
 *
 * Each method is one the engine already writes (`AnonymizationEngine`):
 * - a name, an email, an address: Fake, the persona of the record where the
 *   engine has one for the field, an opaque token elsewhere and an address at
 *   `example.invalid` for a value that is one;
 * - a phone: Fake where the persona has a number for the field, which is in
 *   an area code no one is given (`+1-555-…`); elsewhere Fake writes a token,
 *   which a validation rule on the format refuses, so Preserve format: the
 *   shape kept, every digit a zero;
 * - a postal code: Truncate, its first {@link POSTAL_CODE_KEPT} characters
 *   kept — the region, nothing finer;
 * - a state or a country: Nullify, as an org with state and country picklists
 *   refuses a made-up one, and so a website or a company's number;
 * - an identifier (a social security, passport or national number, a card, an
 *   IBAN, a bank account): Hash, keyed with the run's key, or Mask, every
 *   character, where the digest does not fit the field;
 * - a long text: Redact, the emails, phone numbers, identifiers and the
 *   record's own masked names it holds replaced where they stand, the rest of
 *   the text kept; so is the one line that says what a task, an event, a case
 *   or an email is about, and each other text of one line a masking of
 *   everything recognized reads (`oneLineTextsInPlace.ts`);
 * - a person's number held as a number, in a template of everything
 *   recognized: Fake, which writes a made-up number of the field's own;
 * - a checkbox that says something of a person: Nullify, which unticks it, as
 *   it is never empty;
 * - a date, a picked value, a number, a special category (a gender, a
 *   religion…) and health data, a long text of them too: Nullify. Redact
 *   finds contact points and numbers in a text; a diagnosis written out is
 *   personal as a whole, and would stay;
 * - whatever it holds, a field where the org refuses a value another record
 *   holds, or an External ID records are matched on: Nullify, as an empty
 *   value repeats without a refusal; where the org requires one, Hash or Fake,
 *   which write one of its own for each record. Mask, Truncate and Preserve
 *   Format write the same on several: the first record took it, and the org
 *   refused every other whole, with its name and its phone.
 */

import type { SuggestedMaskingRule } from '@sandforge/shared';

import { contactPointOf, isPersonNameField } from '../../core/precheck/PIIDetector.js';
import { PERSONA_FIELD_MAP } from '../autopilot/SmartAnonymizer.js';
import { namesAPostalCode, namesAProvince } from './addressWords.js';
import { HASH_LENGTH } from './methodsThatDo.js';
import { ONE_LINE_PATTERN, isOneLine } from './oneLineTextsInPlace.js';
import type { PersonalDataField } from './personalDataFields.js';

/** Characters of a postal code a rule keeps: a French département, the region of a US ZIP code. */
export const POSTAL_CODE_KEPT = 2;

/** Characters of the token Fake writes where the persona has no value: `fake_` and 8 hex digits. */
export const FAKE_TOKEN_LENGTH = 13;

/** Types whose value is text: what Fake, Hash, Mask and Preserve format write. */
const TEXT_TYPES = new Set(['string', 'textarea', 'email', 'phone', 'url', 'encryptedstring']);

/** Types holding a date or a time, which only an empty value replaces. */
const DATE_TYPES = new Set(['date', 'datetime', 'time']);

/** Types holding a value picked from a list: a made-up one is not on it. */
const PICKED_TYPES = new Set(['picklist', 'multipicklist', 'combobox']);

/** Types holding a number, in which no method writes another, but for a person's ({@link PersonalDataField.personalNumber}). */
const NUMBER_TYPES = new Set(['int', 'long', 'double', 'currency', 'percent']);

/** The detector's patterns for a number that identifies a person or an account. */
const IDENTIFIER =
  /^(?:ssn|social_security|national_id|passport|driver_license|credit_card|iban|bank_account)/;

/** The detector's patterns for what a field says a person is (GDPR article 9, and the like). */
const ATTRIBUTES = new Set([
  'gender',
  'salutation',
  'marital_status',
  'nationality',
  'ethnic_origin',
  'religion',
  'political_opinion',
  'union_membership',
  'sexual_orientation',
  'disability',
]);

/** The detector's patterns for health data. */
const HEALTH = new Set(['medical', 'diagnosis', 'health', 'patient']);

/** The detector's patterns for a street or an address. */
const ADDRESS = new Set(['address', 'mailing_street', 'billing_street', 'street']);

/** What gives back a company whose name is replaced (`companyTraces`): a made-up one says nothing more. */
const COMPANY_TRACES = new Set(['website', 'company_identifier']);

/**
 * The words of an API name, lowercased: split at underscores and where a
 * small letter meets a capital, its suffix and namespace left out.
 * `MailingPostalCode` reads "mailing postal code", `Zip_Code__c` "zip code".
 */
function wordsOf(apiName: string): string[] {
  return apiName
    .replace(/__[a-z]+$/i, '')
    .replace(/^[a-z0-9]+__/i, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter((word) => word !== '')
    .map((word) => word.toLowerCase());
}

/** Whether a field's name says it holds a postal code. */
function isPostalCode(words: readonly string[]): boolean {
  const joined = words.join(' ');
  return /\b(?:postal ?code|post ?code|zip|code postal)\b/.test(joined);
}

/** Whether a field's name says it holds a state, a province or a country. */
function isStateOrCountry(words: readonly string[]): boolean {
  const last = words.at(-1);
  const named = last === 'code' ? words.at(-2) : last;
  return named === 'state' || named === 'province' || named === 'country';
}

/** The length the describe gives a text field, when it gives one. */
function lengthOf(field: PersonalDataField['field']): number | undefined {
  const length: unknown = field.length;
  return typeof length === 'number' && length > 0 ? length : undefined;
}

/** Whether no two records should hold one value of the field: the org refuses it, or matches records on it. */
function holdsOneEach(field: PersonalDataField['field']): boolean {
  return field.unique === true || field.externalId === true;
}

/** Hash, or Fake where the digest does not fit the field: a value of its own for each record. */
function hashOrFake(length: number | undefined): SuggestedMaskingRule {
  return length !== undefined && length < HASH_LENGTH ? { ruleType: 'fake' } : { ruleType: 'hash' };
}

/** Fake, or Mask where the token Fake writes does not fit the field. */
function fakeOrMask(length: number | undefined): SuggestedMaskingRule {
  return length !== undefined && length < FAKE_TOKEN_LENGTH
    ? { ruleType: 'mask' }
    : { ruleType: 'fake' };
}

/**
 * The rule a DataOps masking would give a personal field, or `undefined` when
 * no method a run writes fits it.
 *
 * @param found - A field the detector (or the org's classification) names,
 *   with its describe.
 * @param everything - The rule is one of a run in the mode `everything`, which
 *   writes a number of its own for each it reads, in the layout of that one
 *   (`fictionalNumbers.ts`): the shape alone, `00 00 00 00 00`, is one value
 *   for everyone.
 */
export function suggestMaskingRule(
  found: PersonalDataField,
  everything = false,
): SuggestedMaskingRule | undefined {
  const { field, pattern } = found;
  if (field.updateable !== true || field.calculated === true || field.autoNumber === true) {
    return undefined;
  }
  const type = field.type.toLowerCase();
  const nillable = field.nillable === true;
  const emptied: SuggestedMaskingRule | undefined = nillable ? { ruleType: 'nullify' } : undefined;
  const words = wordsOf(field.name);

  const length = lengthOf(field);
  if (holdsOneEach(field) && (TEXT_TYPES.has(type) || NUMBER_TYPES.has(type))) {
    if (emptied) return emptied;
    // An address and a number are each made up as one of its type.
    return type === 'email' || type === 'phone' || NUMBER_TYPES.has(type)
      ? { ruleType: 'fake' }
      : hashOrFake(length);
  }
  if (found.personalNumber === true) return { ruleType: 'fake' };

  // What an activity, a case or an email is about, and any other text of one
  // line a masking of everything reads, typed over a list or not.
  if (pattern === ONE_LINE_PATTERN || (pattern === 'free_text' && isOneLine(type))) {
    return { ruleType: 'redact' };
  }
  if (DATE_TYPES.has(type) || PICKED_TYPES.has(type) || NUMBER_TYPES.has(type)) return emptied;
  if (type === 'boolean') return { ruleType: 'nullify' };
  if (!TEXT_TYPES.has(type)) return undefined;

  // A word of another language says a postal code or a province in a field
  // named for an address: `CAP__c` is a cap elsewhere.
  const inAnAddress = ADDRESS.has(pattern);
  if (isPostalCode(words) || (inAnAddress && namesAPostalCode(field.name))) {
    return {
      ruleType: 'truncate',
      config: { truncateLength: POSTAL_CODE_KEPT, truncateKeep: 'first' },
    };
  }
  if (isStateOrCountry(words) || (inAnAddress && namesAProvince(field.name))) {
    return emptied ?? fakeOrMask(length);
  }

  if (COMPANY_TRACES.has(pattern)) return emptied ?? fakeOrMask(length);

  const persona = PERSONA_FIELD_MAP[field.name];
  if (persona !== undefined) return { ruleType: 'fake' };
  if (ADDRESS.has(pattern)) return fakeOrMask(length);
  if (type === 'textarea') {
    // Redact replaces the emails, numbers and names a text holds: a health
    // note or a religion written out is personal as a whole, and stays.
    if (ATTRIBUTES.has(pattern) || HEALTH.has(pattern)) return emptied ?? fakeOrMask(length);
    return { ruleType: 'redact' };
  }

  // A text is a person's name before a contact point: `Phone_First_Name__c`
  // holds no digit for Preserve format to replace.
  if (type !== 'email' && type !== 'phone') {
    if (pattern === 'person_name' || isPersonNameField(field.name)) return fakeOrMask(length);
  }
  const contactPoint = contactPointOf(field.name, field.type);
  if (contactPoint === 'email' || /^(?:email|person_email)/.test(pattern)) {
    return { ruleType: 'fake' };
  }
  if (contactPoint === 'phone' || /^(?:phone|mobile_phone)/.test(pattern)) {
    return { ruleType: everything ? 'fake' : 'preserve_format' };
  }
  if (IDENTIFIER.test(pattern)) {
    return length !== undefined && length < HASH_LENGTH
      ? { ruleType: 'mask' }
      : { ruleType: 'hash' };
  }
  if (ATTRIBUTES.has(pattern) || HEALTH.has(pattern)) return emptied ?? fakeOrMask(length);
  return fakeOrMask(length);
}

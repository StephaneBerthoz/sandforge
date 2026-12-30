/**
 * What tells an email address or a phone number, in a field's name and in a
 * text: read by the extension, which writes them so that they reach nobody,
 * and by the panel, which names them before it does. Each with words of its
 * own, the panel announced nothing of a `Tel__c` the run then replaced.
 */

import type { ForgeContactPointKind } from '../types/forge.types.js';

/**
 * The types a value is written in as text, beside the email and phone types:
 * a picklist or a checkbox named like a contact point holds a choice or a flag
 * (`Phone_Type__c`, `Email_Opt_Out__c`), and no address or number.
 */
const TEXT_TYPES: ReadonlySet<string> = new Set(['string', 'textarea', 'encryptedstring']);

/** The types that take no text: a field of one holds a count, a flag or a date, whatever its name. */
const TYPES_WITHOUT_TEXT: ReadonlySet<string> = new Set([
  'boolean',
  'int',
  'long',
  'double',
  'currency',
  'percent',
  'date',
  'datetime',
  'time',
]);

/** Whether a field of this type takes a text, so an address or a number written in one. */
export function takesText(type: string): boolean {
  return !TYPES_WITHOUT_TEXT.has(type.toLowerCase());
}

/** Words of an API name that give a field to email addresses. */
const EMAIL_WORDS: ReadonlySet<string> = new Set([
  'email',
  'emails',
  'mail',
  'mails',
  'courriel',
  'courriels',
]);

/**
 * The recipients of an email, kept as text: an email message's `ToAddress`,
 * `CcAddress` and `BccAddress` hold the addresses it went to, under no word
 * that names one, and the `RelationAddress` of its relations each of them.
 */
const RECIPIENT_FIELDS: ReadonlySet<string> = new Set([
  'ToAddress',
  'CcAddress',
  'BccAddress',
  'RelationAddress',
]);

/**
 * Whether a field holds the recipients of an email: one that takes addresses
 * and nothing else, whatever a text of another name takes.
 */
export function holdsRecipients(apiName: string): boolean {
  return RECIPIENT_FIELDS.has(apiName);
}

/**
 * The address an email was sent from, as the platform copies it beside its
 * `FromAddress`: a customer's, for an email received. Its describe calls it a
 * restricted picklist, and it holds addresses its list does not have.
 */
export const VALIDATED_SENDER = 'ValidatedFromAddress';

/**
 * Words of an API name that give a field to phone numbers: a text's, and a
 * number's, where the rest of the name leaves no doubt (`personal-numbers.ts`).
 */
export const PHONE_WORDS: ReadonlySet<string> = new Set([
  'phone',
  'phones',
  'telephone',
  'tel',
  'mobile',
  'cell',
  'fax',
  'sms',
  'gsm',
  'whatsapp',
  'portable',
]);

/**
 * The words of an API name, lowercased: split at underscores, where a small
 * letter meets a capital and between letters and digits, with its suffix and
 * a namespace left out. `Notification_Email__c` reads "notification email",
 * `SuppliedPhone` "supplied phone", `ns__SMSNumber__c` "sms number", and
 * `WhatsApp__c` "whatsapp": its own capital split it into two words.
 * Exported for the names of people the mode `everything` reads by their words
 * (`personNameWords`).
 */
export function apiNameWords(apiName: string): string[] {
  return apiName
    .replace(/__[a-z]+$/i, '')
    .replace(/^[a-z0-9]+__/i, '')
    .replace(/WhatsApp/g, 'Whatsapp')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([A-Za-z])(\d)/g, '$1 $2')
    .replace(/(\d)([A-Za-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter((word) => word !== '')
    .map((word) => word.toLowerCase());
}

/**
 * Whether a field holds a contact point, and which: an email or a phone field
 * by its type, a text field by the words of its API name — the last of them
 * that names one, as a name ends on what it holds. The patterns of the
 * extension's detector read the words of a label: `\bemail\b` finds
 * "Notification Email" and never `Notification_Email__c`, whose words an
 * underscore joins, and no pattern names a number for texts like
 * `SMS_Number__c`. Any other type holds none, whatever its name, but for
 * {@link VALIDATED_SENDER}.
 *
 * @param apiName - The field's API name.
 * @param type - Its Salesforce type, as the describe gives it.
 */
export function contactPointOf(apiName: string, type: string): ForgeContactPointKind | undefined {
  const lowerType = type.toLowerCase();
  if (lowerType === 'email') return 'email';
  if (lowerType === 'phone') return 'phone';
  if (apiName === VALIDATED_SENDER) return 'email';
  if (!TEXT_TYPES.has(lowerType)) return undefined;
  if (RECIPIENT_FIELDS.has(apiName)) return 'email';
  let kind: ForgeContactPointKind | undefined;
  for (const word of apiNameWords(apiName)) {
    if (EMAIL_WORDS.has(word) || word.endsWith('email')) kind = 'email';
    else if (PHONE_WORDS.has(word) || word.endsWith('phone')) kind = 'phone';
  }
  return kind;
}

/**
 * The second-level domains RFC 2606 reserves for examples, and the top-level
 * domains RFC 2606 and RFC 6761 reserve so that they are never delegated: no
 * mailbox under any of them belongs to anybody.
 */
const RESERVED_SECOND_LEVEL_DOMAINS: readonly string[] = [
  'example.com',
  'example.net',
  'example.org',
];
const RESERVED_TOP_LEVEL_DOMAINS: readonly string[] = ['example', 'invalid', 'test'];

/**
 * Whether mail to this domain reaches nobody: it is one of the reserved
 * second-level domains or under one, or it ends in a reserved top-level domain.
 */
export function isReservedEmailDomain(domain: string): boolean {
  const host = domain.toLowerCase().replace(/\.$/, '');
  return (
    RESERVED_SECOND_LEVEL_DOMAINS.some(
      (reserved) => host === reserved || host.endsWith(`.${reserved}`),
    ) || RESERVED_TOP_LEVEL_DOMAINS.some((tld) => host.endsWith(`.${tld}`))
  );
}

/**
 * An email address inside any text: its local part, and its domain. The local
 * part starts where a run of the characters it may hold starts, so a long run
 * with no '@' in it is read once and not once per character.
 */
export const EMAIL_ADDRESS =
  /(?<![\p{L}\p{N}._%+-])([\p{L}\p{N}._%+-]+)@((?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?\.)+\p{L}{2,63})(?![\p{L}\p{N}-])/gu;

const PHONE_FIELD = /phone|mobile|fax|telef|^tel$/i;

/**
 * Whether a record's value is read as a phone number by its field's name
 * alone, without its `__c` or `__pc` suffix: `Phone`, `MobilePhone`, `Fax`,
 * `Telefono__c`, `Tel__c`.
 */
export function namesAPhone(apiName: string): boolean {
  return PHONE_FIELD.test(apiName.replace(/__p?c$/i, ''));
}

const PHONE_CHARACTERS = /^\+?[\d ()./-]+$/;

/** Whether a value is made of nothing but a phone number's characters, a digit among them. */
export function isWholePhone(value: string): boolean {
  return /\d/.test(value) && PHONE_CHARACTERS.test(value.trim());
}

/** The digits a number to dial has at least, in a text named for a phone. */
const LEAST_DIGITS_IN_A_TEXT = 7;

/** Whether a text named for a phone holds an extension or a code, too short for a number to dial. */
export function isShortOfAPhone(text: string): boolean {
  return text.replace(/\D/g, '').length < LEAST_DIGITS_IN_A_TEXT;
}

/**
 * Whether the whole of a value is the number of its field: any in a phone
 * field, and in a text named for one (`SMS_Number__c`) what has the digits of
 * a number to dial.
 *
 * @param type - The field's Salesforce type, as the describe gives it.
 */
export function isNumberOfPhoneField(apiName: string, type: string, value: string): boolean {
  if (contactPointOf(apiName, type) !== 'phone' || !isWholePhone(value)) return false;
  return type.toLowerCase() === 'phone' || !isShortOfAPhone(value);
}

/**
 * A number written to be dialled, inside free text: in international form
 * (+33 …), with an area code in brackets ((415) …), national with its leading
 * 0 (06 12 34 56 78), in the North American 3-3-4 grouping, or in the national
 * forms of Spain and Brazil, which have no leading 0: a Spanish number's nine
 * digits from 6 to 9 grouped 3-3-3 or 3-2-2-2 (912 345 678, 612 34 56 78),
 * and a Brazilian one's area code before a hyphenated number (11 91234-5678).
 * Its digit groups are joined by one separator, or follow a bracket: the full
 * stop ending a sentence does not join the next one's figures to it, and no
 * run of digits can be split two ways, which would let a long one stall the
 * match. A run of digits written any other way — an amount, an IBAN, a SIRET —
 * is left as it is: turned into a phone number it would be corrupted for
 * nothing. A Spanish number is grouped as an amount written with spaces is, so
 * one next to a currency sign, followed by decimals or by more digit groups is
 * read as the amount or the identifier it is. None starts inside a word, an
 * email address or a longer run of digit groups.
 */
export const WRITTEN_PHONE =
  /(?<![\w+.@-])(?<!\d )(?:(?:\+\d+|\(\d{1,4}\)|0\d*)(?:[ ./-]?\(\d+\)|[ ./-]\d+|(?<=\))\d+)*|\d{3}[ .-]\d{3}[ .-]\d{4}|(?<![€$£¥] ?)(?:[6-9]\d{2}(?<sep>[ .-])\d{3}\k<sep>\d{3}|[6-9]\d{2} \d{2} \d{2} \d{2}|[1-9]{2} (?:9 ?)?\d{4}-\d{4})(?![ ./,-]?\d| ?[€$£¥%]))(?![\w@])/g;

/** A date, which a national number's leading 0 and its separators would otherwise take for one. */
const DATE = /^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}$/;

/**
 * Digits a phone number written in text has at least, and at most: fewer is a
 * short code or a fragment, more is longer than E.164 lets a number be.
 */
const PHONE_DIGITS = { least: 8, most: 15 } as const;

/** Whether a match of {@link WRITTEN_PHONE} has a phone number's digits, and is not a date. */
export function isWrittenPhone(number: string): boolean {
  const digits = number.replace(/\D/g, '').length;
  return digits >= PHONE_DIGITS.least && digits <= PHONE_DIGITS.most && !DATE.test(number);
}

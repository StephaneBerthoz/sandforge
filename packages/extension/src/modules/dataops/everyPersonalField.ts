/**
 * What "anonymize everything" covers of an object, beyond the fields the
 * personal data detector names and those the org classifies: the one rule
 * DataOps' automatic template, Forge and Autopilot read in the mode
 * `everything` (`sandforge.anonymization.mode`), so that none of them
 * anonymizes a field another leaves.
 *
 * The detector names a field from its name, its type and the values it
 * holds, a first, a middle and a last name among them. It leaves what holds
 * a person without saying so: an assistant's name, an account's name — a
 * customer's, which is confidential too — every part of an address but the
 * street of a mailing or billing one or a field named `Street`, a birthdate under a
 * name it does not know, and the free text people write about someone. The mode `everything`
 * covers, whether the detector named them or not:
 * - the names of people: first, middle and last names, a suffix, the name a
 *   web form supplied, the name an email was sent from, an assistant's name,
 *   those a quote or a delivery is for, a custom field the detector reads as
 *   a name, or whose words say a full name or whose name it is
 *   (`personNameWords`);
 * - the names of companies: an account's name, a lead's company, the company
 *   a web form supplied, the name D&B gives one — and what gives a name back
 *   beside it: a website, a profile on a network, a ticker symbol, a D-U-N-S
 *   number (`companyTraces`);
 * - every part of an address, a compound field's (street, city, state, postal
 *   code, country, and its coordinates), the way to it, or a field named as
 *   one;
 * - a date whose name says someone's birth, in the languages the detector reads
 *   a name in, or a death; a text that is a birthdate by its name;
 * - the recipients of an email, a long text of addresses and nothing else;
 * - every other long text (text area, long text, rich text);
 * - a person's number held as a number: a mobile, a social security, passport
 *   or card number typed in a Number field, by its name and the digits it
 *   takes (`personalNumberOf`), replaced by a made-up number;
 * - a checkbox that says something of a person, by its name or its label,
 *   which a run unticks (`personalCheckboxes`).
 *
 * A copy (Forge, Sync) reads besides the short texts no rule names for the
 * personal data they hold ({@link shortTextsOf}).
 *
 * Stay as they are: the Id, the lookups, the other checkboxes, what a person
 * chose among them, an opt-out or a consent, the dates the platform stamps,
 * the amounts, the counts and every other number, and what the org computes —
 * a formula, a number it assigns. A field nobody writes is not anonymized: the run could
 * not write it either.
 *
 * Pure: it reads the describe of one object, and neither the org nor the page.
 */

import {
  contactPointOf,
  countsOrMeasures,
  holdsRecipients,
  personalNumberOf,
  type NumberRoom,
  type PersonalNumberKind,
} from '@sandforge/shared';
import type { ClassifiedField } from '../../core/precheck/fieldClassification.js';
import {
  apiNameWords,
  holdsSomeonesName,
  isPersonNameField,
} from '../../core/precheck/PIIDetector.js';
import {
  isBesideAnAddress,
  readAsAnAddress,
  SURELY_AN_ADDRESS,
  type AddressBeside,
  type AddressReading,
} from './addressWords.js';
import { companyTraceOf } from './companyTraces.js';
import type { DescribedField } from './DataQualityScanner.js';
import { namesAWholePerson } from './personNameWords.js';
import { isCheckbox, untickedCheckbox } from './personalCheckboxes.js';
import {
  CHECKBOX_PATTERN,
  untickedFieldsOf,
  type PersonalDataField,
} from './personalDataFields.js';

/** What the mode `everything` adds a field for. */
export type EveryPersonalFieldKind =
  | 'email'
  | 'person_name'
  | 'company_name'
  | 'company_identifier'
  | 'website'
  | 'address'
  | 'birthdate'
  | 'free_text'
  | 'checkbox'
  | 'phone_number'
  | 'identity_number'
  | 'account_number';

/** What the mode adds a field of numbers for, by the person's number it holds. */
const NUMBER_KINDS: Readonly<Record<PersonalNumberKind, EveryPersonalFieldKind>> = {
  phone: 'phone_number',
  identity: 'identity_number',
  account: 'account_number',
};

const PERSONAL_NUMBERS: ReadonlySet<EveryPersonalFieldKind> = new Set(Object.values(NUMBER_KINDS));

/** Whether what the mode adds a field for is a person's number held as a number, which takes a made-up one. */
export function isPersonalNumber(kind: EveryPersonalFieldKind | undefined): boolean {
  return kind !== undefined && PERSONAL_NUMBERS.has(kind);
}

/** What the rule reads of a field: a Forge describe and a DataOps describe both give it. */
export interface EverythingCandidate extends NumberRoom {
  name: string;
  type: string;
  /** The most characters a text takes: what tells an Italian postal code, `CAP__c`, of five. */
  length?: number;
  createable?: boolean;
  updateable?: boolean;
  calculated?: boolean;
  autoNumber?: boolean;
  /** The compound field the field is a part of: an address, a location. */
  compoundFieldName?: unknown;
  /** The field's label, read of a checkbox alone; a describe kept without labels has none. */
  label?: string;
}

/** The names of the people a record names, each whole in one field of the platform's. */
const WHOLE_NAMES: readonly string[] = [
  'SuppliedName',
  // An email message's sender, as the mail named them: `FromAddress`, an
  // email field, was anonymized, and the name beside it copied as read.
  'FromName',
  'AssistantName',
  'PersonAssistantName',
];

/** The same, read whatever their case, as a file of rules may write them. */
const WHOLE_NAMES_IN_ANY_CASE: ReadonlySet<string> = new Set(
  WHOLE_NAMES.map((name) => name.toLowerCase()),
);

/** The parts of a person's name the platform keeps apart, and the names of the people a record names. */
const PERSON_NAMES: ReadonlySet<string> = new Set([
  'FirstName',
  'MiddleName',
  'LastName',
  'Suffix',
  ...WHOLE_NAMES,
]);

/**
 * The names a quote, an order's delivery and a shipment are for: a person's,
 * or a company's as often, which an account's name anonymized beside them
 * would give back.
 */
const PARTY_NAMES: ReadonlySet<string> = new Set([
  'QuoteToName',
  'BillingName',
  'ShippingName',
  'AdditionalName',
  'ShipToName',
  'DeliverToName',
  'FulfilledToName',
]);

/** Whether the platform's field of that name says who a quote, an order or a shipment is for. */
export function namesAParty(fieldName: string): boolean {
  return PARTY_NAMES.has(fieldName);
}

/**
 * The objects whose records are people, named in `Name` alone: whoever writes
 * in by a messaging channel, a technician. A contact's `Name` is composed of
 * its parts, and any other object's is its own.
 */
const PEOPLE: ReadonlySet<string> = new Set(['messagingenduser', 'serviceresource']);

/**
 * Whether the platform's field of that name holds a person's name, or a part
 * of one: what Forge puts in the category of a name, whose method writes a
 * made-up one where `other` emptied an email's sender.
 */
export function namesAPerson(fieldName: string): boolean {
  // A suffix ("Jr.") is no name to make up: Forge empties it, as it did.
  return PERSON_NAMES.has(fieldName) && fieldName !== 'Suffix';
}

/**
 * Whether a field holds a person's name whole: one of the platform's, the
 * name of a record that is someone, or a field whose words say so
 * (`namesAWholePerson`). What a verification looks for in the texts of the
 * other records, as a full name of the run. Not a quote's names, a company's
 * as often: an opportunity named after its account held none of a person.
 */
export function namesSomeoneWhole(objectApiName: string, fieldName: string): boolean {
  return (
    WHOLE_NAMES_IN_ANY_CASE.has(fieldName.toLowerCase()) ||
    (fieldName === 'Name' && PEOPLE.has(objectApiName.toLowerCase())) ||
    namesAWholePerson(objectApiName, fieldName)
  );
}

/**
 * The name whoever wrote in gave, on a web form or as their mail program
 * sends it, and the field of the address they gave beside it.
 */
const TYPED_BY_A_SENDER: ReadonlyMap<string, string> = new Map([
  ['suppliedname', 'SuppliedEmail'],
  ['fromname', 'FromAddress'],
]);

/**
 * Whether a field holds the name whoever wrote in gave themselves, a shared
 * box's or a tool's as often as a person's: "Microsoft Teams", "Help Desk".
 * Looked for in the texts of the records about that message alone, unless the
 * address they gave says it is their own (`isNamedByTheirAddress`).
 */
export function isTypedByASender(fieldName: string): boolean {
  return TYPED_BY_A_SENDER.has(fieldName.toLowerCase());
}

/** The field that holds the address whoever wrote in gave beside their name; undefined for any other name. */
export function addressOfASender(fieldName: string): string | undefined {
  return TYPED_BY_A_SENDER.get(fieldName.toLowerCase());
}

/** The lookups of a message at the records it is about. */
export const ABOUT_A_MESSAGE: readonly string[] = ['ParentId', 'RelatedToId'];

/**
 * The records a message's sender is looked for in the texts of: the message
 * itself, and the one it is on, a case.
 */
export function recordsOfTheMessage(record: Readonly<Record<string, unknown>>): unknown[] {
  return ['Id', ...ABOUT_A_MESSAGE].map((field) => record[field]);
}

/** Fields that hold a company's name, whatever the object. */
const COMPANY_NAMES: ReadonlySet<string> = new Set(['Company', 'CompanyName', 'SuppliedCompany']);

/** Types a name, a company or an address part is written in as text. */
const TEXT_TYPES: ReadonlySet<string> = new Set(['string', 'textarea', 'encryptedstring']);

/** Types a birthdate is written in, beside a text. */
const DATE_TYPES: ReadonlySet<string> = new Set(['date', 'datetime']);

/** Types an address part is written in: text, a picked state or country, the coordinates. */
const ADDRESS_PART_TYPES: ReadonlySet<string> = new Set([
  ...TEXT_TYPES,
  'picklist',
  'combobox',
  'double',
]);

/**
 * The parts of an address or of a location. `GeocodeAccuracy` is none of
 * them: it says how precise the coordinates are, and nothing of where someone
 * lives.
 */
const PARTS = '(?:Street|City|State|StateCode|PostalCode|Country|CountryCode|Latitude|Longitude)';

/**
 * A part of a standard address, after its prefix (`Mailing`, `Other`,
 * `Billing`, `Shipping`, `PersonMailing`, a quote's `QuoteTo` and
 * `Additional`, a return's `ShipFrom`…, or none for a lead's): read by name
 * where the describe does not say which compound the field is a part of.
 */
const ADDRESS_PART = new RegExp(
  '^(?:Person)?(?:Mailing|Other|Billing|Shipping|QuoteTo|Additional|ShipFrom|ShipTo|DeliverTo|' +
    `FulfilledTo)?${PARTS}$`,
);

/**
 * A part of an address or of a location an admin added, `Home__Street__s`,
 * `Site__Latitude__s`: the suffix `__s` is given to those parts alone, and
 * the compound they belong to is named as the admin named it, `Home__c`. A
 * person account holds its contact's under `__ps`, `Home__Street__ps`.
 */
const CUSTOM_ADDRESS_PART = new RegExp(`__${PARTS}__p?s$`, 'i');

/**
 * The parts of an address the org may hold to a list of its own, which
 * refuses a made-up one: a state, a country, their codes.
 */
export const LISTED_ADDRESS_PART = /(?:State|StateCode|Country|CountryCode)(?:__p?s)?$/;

/** What tells the way to an address, on a location and an address: the street in other words. */
const WAY_TO_ADDRESS = 'DrivingDirections';

/** Whether a field is a part of an address or of a location an admin added, a person account's too. */
export function isCustomAddressPart(fieldName: string): boolean {
  return CUSTOM_ADDRESS_PART.test(fieldName);
}

/** Words of a custom text field's API name that give it to an address. */
const ADDRESS_WORDS =
  /(?:^|_)(?:address|street|city|zip|postal_?code|postcode|code_?postal|adresse|ville)(?:_|$)/i;

/**
 * The words before a state or a country that say someone's: alone, a state is
 * a status, a country a market. See {@link STATE_OF_AN_ORDER} for a delivery's.
 */
const WHOSE_PLACE =
  '(?:home|billing|shipping|mailing|postal|delivery|residence|residential|permanent|address|domicile)';

/**
 * The name of a custom field whose last word is itself a part of an address,
 * its number aside: `Billing_City__c`, `Home_Country__c`, `Geo_Latitude__c`,
 * `Street_Number__c`. A list or a number is a part of one by it alone:
 * `Address_Type__c` and `Street_Count__c` say something of an address, and
 * nothing of where it is. In French, whose comes last: `Code_Postal_Livraison__c`.
 */
const ADDRESS_LAST_WORD = new RegExp(
  '(?:^|_)(?:address|adresse|street(?:_(?:number|no|nr))?|zip(?:_?code)?|postal_?code|postcode|' +
    'code_?postal(?:_(?:facturation|livraison|domicile|residence))?|' +
    `(?:city|ville)(?:_(?:code|name))?|latitude|longitude|${WHOSE_PLACE}_(?:state|country)(?:_?code)?)` +
    String.raw`(?:_?\d+)?$`,
  'i',
);

/** A list so named says where an order stands, pending or shipped, as often as a place. */
const STATE_OF_AN_ORDER = /(?:^|_)(?:delivery|shipping)_state(?:_?\d+)?$/i;

/** Someone's birth, in a name, in English or in French; read on its words, `patient_dob`, too. */
const BIRTH = /birth|(?:^|_)(?:dob|born|nee?_le)(?:_|$)|naissance|date_naiss(?:_|$)/i;

/**
 * The same in German, Spanish, Portuguese, Italian, Dutch and Japanese written
 * in Latin letters, and the words a birthday has there. A rebirth is none: "renacimiento", "rinascita".
 */
const BIRTH_OTHER_LANGUAGES = new RegExp(
  [
    'geburts?_?(?:datum|tag)',
    '(?:^|_)(?:geburt|geboren|geb_datum)(?:_|$)',
    'geboorte_?(?:datum|dag)',
    '(?<!re)(?:nacimiento|nascimento)',
    '(?<!ri)nascita',
    '(?:^|_)(?:nacid[oa]|nascid[oa]|fec(?:ha)?_nac|data_nasc)(?:_|$)',
    'cumpleanos|compleanno|seinengappi|tanjou?bi',
  ].join('|'),
);

/** What records a birth, whose date is the day it was issued: a certificate, an entry of a register. */
const BIRTH_RECORD =
  /certific|certid|partida|(?:^|_)(?:act[ae]|atto|geburtsakte|extrait)(?:_|$)|urkunde|registro/;

/**
 * What is done for a birth, a birthday or a death, whose date is its own: a
 * mail, a card or a present, a leave, a check of the date itself.
 */
const DONE_FOR_IT = new RegExp(
  [
    // A mail or a card, sent.
    '(?:^|_)(?:e_?mails?|mails?|sms|courriels?|correo|sent|envoi|envoyee?|envio|enviad[oa]|inviat[oa]|gesendet|versendet|verzonden)(?:_|$)',
    'birthday_(?:cards?|calls?|gifts?|messages?|wish(?:es)?|greetings?|party|bonus|vouchers?|coupons?|discounts?|offers?|campaigns?|reminders?|leave)',
    'geburtstags_?(?:e_?mail|mail|gruss|gruesse|karte|geschenk|brief|gutschein|rabatt|aktion|anruf|feier)',
    '(?:^|_)(?:felicitacion(?:es)?|felicitacao|felicitations?|auguri|tarjeta|regalo|cadeau)(?:_|$)',
    // A leave.
    '(?:^|_)(?:leave|conges?|permiso|licenca|congedo|urlaub|verlof)(?:_|$)',
    // The day something was done of the date.
    '(?:verified|checked|confirmed|updated|modified|changed|recorded|requested)_(?:on|at|date)(?!_of)(?:_|$)',
  ].join('|'),
);

/** A company's birthday, the day it was founded: nobody's. */
const NOBODYS_BIRTHDAY = /(?:^|_)(?:company|store|shop|brand|product|website|club)_birth_?day/;

/** Someone's death. */
const DEATH = /death_?date|date_of_death/;

/**
 * A birthdate and nothing else, for a text, which may hold a place of birth
 * or what a birthdate was read on.
 */
const BIRTHDATE_WHOLE = new RegExp(
  '(?:^|_)(?:dob|birth_?(?:date|day)|date_of_birth|date_(?:de_)?naissance|geburts?_?(?:datum|tag)|' +
    'fecha_(?:de_)?nacimiento|data_(?:d[ei]_)?(?:nascimento|nascita)|geboorte_?datum|seinengappi)' +
    '(?:_(?:text|txt|\\d+))?$',
);

/**
 * Whether a field holds someone's birthdate, or the date of a death, by its
 * name and its type. A name that ends with the birthdate is one whatever
 * comes before, `Certificate_Birth_Date__c`.
 */
function isBirthdate(name: string, type: string): boolean {
  const words = apiNameWords(name).join('_');
  if (NOBODYS_BIRTHDAY.test(words)) return false;
  if (BIRTHDATE_WHOLE.test(words)) return DATE_TYPES.has(type) || TEXT_TYPES.has(type);
  if (!DATE_TYPES.has(type) || BIRTH_RECORD.test(words) || DONE_FOR_IT.test(words)) return false;
  return (
    BIRTH.test(name) || BIRTH.test(words) || DEATH.test(words) || BIRTH_OTHER_LANGUAGES.test(words)
  );
}

/**
 * Whether a person or an integration writes the field: a run can write it
 * too. A describe that does not say — a Forge graph's of an object read
 * whole — reads as written, as Forge reads it.
 */
function writtenByPeople(field: Pick<EverythingCandidate, 'createable' | 'updateable'>): boolean {
  return field.createable !== false || field.updateable !== false;
}

/**
 * What the fields of an object say together, which the name of one alone does
 * not: "dirección" is an address beside a `Calle__c`, and a company's
 * management elsewhere.
 */
export interface FieldsBeside {
  /**
   * What they say of an address, or `named` where a rule names the field
   * already: what it holds is told then, and its word says a part of one.
   */
  address: AddressBeside | 'named';
  /** Whether they hold someone's name, which "Behinderung" is read beside. */
  someone: boolean;
}

/** What a rule treats is named already: a word that means something else too says what it was named for. */
export const NAMED_BY_A_RULE: FieldsBeside = { address: 'named', someone: true };

/** Read with nothing beside it: a word that means something else too says nothing. */
export const READ_ALONE: FieldsBeside = {
  address: { standard: false, named: new Map() },
  someone: false,
};

/**
 * What an object's fields say together, read once for all of them, before
 * {@link everythingKindOf} reads each.
 *
 * @param fields - The object's fields, those no run writes among them: what
 *   an object is about shows in what it computes too.
 */
export function fieldsBeside(
  fields: ReadonlyArray<Pick<EverythingCandidate, 'name' | 'type' | 'length'>>,
): FieldsBeside {
  const named = new Map<string, AddressReading>();
  let standard = false;
  for (const field of fields) {
    if (ADDRESS_PART.test(field.name)) {
      standard = true;
      continue;
    }
    const reading = isAddressPartNamed(field.name, field.type)
      ? SURELY_AN_ADDRESS
      : readAsAnAddress(field);
    if (reading) named.set(field.name.toLowerCase(), reading);
  }
  const someone = holdsSomeonesName(fields.map(({ name, type }) => ({ apiName: name, type })));
  return { address: { standard, named }, someone };
}

/**
 * What the fields of a record say together, where no describe is at hand:
 * read when a word that means something else too asks for it, and not for each
 * record.
 */
export function fieldsBesideInRecord(record: Readonly<Record<string, unknown>>): FieldsBeside {
  let read: FieldsBeside | undefined;
  const together = (): FieldsBeside =>
    (read ??= fieldsBeside(Object.keys(record).map((name) => ({ name, type: 'string' }))));
  return {
    get address() {
      return together().address;
    },
    get someone() {
      return together().someone;
    },
  };
}

/** Whether a part of a compound address, by the describe, or by its name. */
function isAddressPart(field: EverythingCandidate, beside: FieldsBeside): boolean {
  const compound = field.compoundFieldName;
  if (typeof compound === 'string' && /address$/i.test(compound)) {
    return !/GeocodeAccuracy$/.test(field.name);
  }
  // Of another compound, or of none a describe says: an admin's address is
  // named as they named it, and a location's coordinates are its own.
  return isAddressPartNamed(field.name, field.type, beside, field);
}

/**
 * Whether a field's name gives it to an address, where no describe says
 * which compound it is a part of: a part of a standard address or of one an
 * admin added, or a custom field whose name says it, a person account's
 * (`Home_City__pc`) as its contact's: by a word of it for a text, by its last
 * one for a list or a number; in the other languages, by `addressWords`.
 * Read too by what a free text is redacted with (`FrozenDatasetAnonymizer`),
 * which has the records' fields and no describe.
 *
 * @param type - The field's type; left out, it reads as a text.
 * @param beside - What the object's other fields say, for a word that means something else too.
 * @param size - The length or the digits the describe gives the field.
 */
export function isAddressPartNamed(
  name: string,
  type = 'string',
  beside: FieldsBeside = READ_ALONE,
  size: Pick<EverythingCandidate, 'length' | 'precision' | 'scale'> = {},
): boolean {
  if (ADDRESS_PART.test(name) || isCustomAddressPart(name) || name === WAY_TO_ADDRESS) return true;
  if (!/__p?c$/i.test(name)) return false;
  const words = name.replace(/__p?c$/i, '');
  const isText = TEXT_TYPES.has(type.toLowerCase());
  if (!isText && STATE_OF_AN_ORDER.test(words)) return false;
  if (ADDRESS_LAST_WORD.test(words) || (isText && ADDRESS_WORDS.test(words))) return true;
  const { length, precision, scale } = size;
  const reading = readAsAnAddress({ name, type, length, precision, scale });
  if (reading?.beside === undefined) return reading !== undefined;
  return beside.address === 'named' || isBesideAnAddress(name, reading, beside.address);
}

/**
 * What the mode `everything` anonymizes a field of an object for, or
 * `undefined` when it leaves the field to the detector and the org's
 * classification — and as it is, if neither names it.
 *
 * @param objectApiName - The object the field belongs to.
 * @param field - The field, as a describe gives it.
 * @param beside - What the object's fields say together ({@link fieldsBeside}),
 *   or {@link NAMED_BY_A_RULE} for a field a rule names already.
 */
export function everythingKindOf(
  objectApiName: string,
  field: EverythingCandidate,
  beside: FieldsBeside,
): EveryPersonalFieldKind | undefined {
  if (!writtenByPeople(field) || field.calculated === true || field.autoNumber === true) {
    return undefined;
  }
  const type = field.type.toLowerCase();
  // The recipients of an email, kept as a long text: addresses, and no words
  // to read for them. Redacted as a text, a name beside one stayed.
  if (TEXT_TYPES.has(type) && holdsRecipients(field.name)) return 'email';
  if (TEXT_TYPES.has(type)) {
    if (PERSON_NAMES.has(field.name) || isPersonNameField(field.name)) return 'person_name';
    if (COMPANY_NAMES.has(field.name)) return 'company_name';
    if (objectApiName.toLowerCase() === 'account' && field.name === 'Name') return 'company_name';
    if (namesAParty(field.name) || namesSomeoneWhole(objectApiName, field.name)) {
      return 'person_name';
    }
  }
  const number = personalNumberOf(field.name, type, field);
  if (number) return NUMBER_KINDS[number];
  if (ADDRESS_PART_TYPES.has(type) && isAddressPart(field, beside)) return 'address';
  if (isBirthdate(field.name, type)) return 'birthdate';
  if (type === 'textarea') return 'free_text';
  if (isCheckbox(field) && untickedCheckbox(field, beside.someone)) return 'checkbox';
  return companyTraceOf(field.name, type);
}

/**
 * Whether the mode `everything` writes a field empty whatever the method of
 * its category: a birthdate, a state or a country an org holds to its list,
 * and what gives a company back, which no made-up value is needed for.
 */
export function everythingEmpties(
  kind: EveryPersonalFieldKind | undefined,
  fieldName: string,
): boolean {
  if (kind === 'address') return LISTED_ADDRESS_PART.test(fieldName);
  return kind === 'birthdate' || kind === 'website' || kind === 'company_identifier';
}

/** The detector's pattern each kind is listed under, which the rule a field gets is chosen by. */
const KIND_PATTERN: Readonly<Record<EveryPersonalFieldKind, string>> = {
  email: 'email',
  person_name: 'person_name',
  company_name: 'company_name',
  company_identifier: 'company_identifier',
  website: 'website',
  address: 'address',
  birthdate: 'birthdate',
  free_text: 'free_text',
  checkbox: CHECKBOX_PATTERN,
  phone_number: 'phone',
  identity_number: 'national_id',
  account_number: 'bank_account',
};

/**
 * The detector's pattern of a text its API name alone gives to a phone number
 * or an email address, `Tel__c`, `SMS_Number__c`, by the rule the other
 * modules read it by. The detector names such a field by the numbers a sample
 * of its records shows: one that showed none, or words, was left unsaid.
 */
function contactPatternOf(field: EverythingCandidate): string | undefined {
  if (!SHORT_TEXT_TYPES.has(field.type.toLowerCase()) || !writtenByPeople(field)) return undefined;
  if (field.calculated === true || field.autoNumber === true) return undefined;
  return contactPointOf(field.name, field.type);
}

/** The objects whose `Subject` is a line typed about whoever the record is with. */
const ABOUT_SOMEONE: ReadonlySet<string> = new Set(['task', 'event', 'case', 'emailmessage']);

/**
 * Whether a field says in one line what a task, an event, a case or an email
 * is about, "Call Rémi Roy back": as personal as the text below it, and read
 * as it is. A masking in place reads the other texts of one line as a copy
 * does ({@link shortTextsOf}, `oneLineTextsInPlace.ts`).
 */
export function saysWhatItIsAbout(
  objectApiName: string,
  field: Pick<EverythingCandidate, 'name' | 'type' | 'createable' | 'updateable'>,
): boolean {
  return (
    field.name === 'Subject' &&
    ABOUT_SOMEONE.has(objectApiName.toLowerCase()) &&
    SHORT_TEXT_TYPES.has(field.type.toLowerCase()) &&
    writtenByPeople(field)
  );
}

/** Whether the detector named a subject by the values of the last records alone, and the org says nothing of it. */
function isSubjectNamedByItsValues(objectApiName: string, found: PersonalDataField): boolean {
  return (
    found.detectedBy === 'content' &&
    found.orgClassification === undefined &&
    saysWhatItIsAbout(objectApiName, found.field)
  );
}

/**
 * The detector's patterns for what a person has one or two of, a phone, a
 * passport or a card: how many there are, or what one costs, says nothing of
 * them. A score of health or a rate of disability does, and stays named.
 */
const COUNTED_PATTERNS: ReadonlySet<string> = new Set([
  'phone',
  'mobile_phone',
  'ssn',
  'social_security_number',
  'social_security',
  'social_security_fr',
  'national_id',
  'national_id_underscore',
  'passport',
  'driver_license',
  'credit_card_number',
  'credit_card',
  'credit_card_underscore',
  'iban',
  'bank_account',
  'bank_account_underscore',
]);

/**
 * Whether the detector took a count or an amount for what it counts: a number
 * labelled "Phone Count", or "Passport Fee".
 *
 * @param pattern - What the detector named the field for.
 * @param field - The field, as a describe gives it.
 */
export function isOnlyACount(
  pattern: string | undefined,
  field: { name: string; type: string },
): boolean {
  return (
    pattern !== undefined &&
    COUNTED_PATTERNS.has(pattern) &&
    countsOrMeasures(field.name, field.type)
  );
}

/**
 * Every personal field of an object in the mode `everything`: what the
 * detector or the org's classification named (`named`, as the inventory
 * lists it), then each field {@link everythingKindOf} adds, a text named for
 * a phone or an address, and the subject of an activity, a case or an email,
 * in the order of the describe. A field named already keeps what was said of
 * it, a person's number held as a number said so besides; a count the
 * detector took for what it counts is none, and a subject it named by what
 * the last records hold there, an address, is a text all the same: it was
 * replaced whole one day and left the next.
 *
 * @param objectApiName - The object.
 * @param fields - Its described fields.
 * @param named - The fields the detector or the org's classification named on it.
 * @param classified - The fields the org classifies as personal, when read: a
 *   checkbox among them is unticked too, which `named` leaves out.
 */
export function everyPersonalField(
  objectApiName: string,
  fields: readonly DescribedField[],
  named: readonly PersonalDataField[],
  classified?: ReadonlyMap<string, ClassifiedField>,
): PersonalDataField[] {
  const listed = new Set(named.map((n) => n.field.name.toLowerCase()));
  const beside = fieldsBeside(fields);
  const all: PersonalDataField[] = named
    .filter(
      (found) =>
        found.detectedBy !== 'name' ||
        found.orgClassification !== undefined ||
        !isOnlyACount(found.pattern, found.field),
    )
    .map((found) =>
      isPersonalNumber(everythingKindOf(objectApiName, found.field, beside))
        ? { ...found, personalNumber: true as const }
        : isSubjectNamedByItsValues(objectApiName, found)
          ? { ...found, detectedBy: 'name' as const, pattern: KIND_PATTERN.free_text }
          : found,
    );
  const unticked = new Map(
    untickedFieldsOf(objectApiName, fields, classified).map((d) => [d.field.name, d]),
  );
  for (const field of fields) {
    if (listed.has(field.name.toLowerCase())) continue;
    const checkbox = unticked.get(field.name);
    const kind = checkbox
      ? 'checkbox'
      : saysWhatItIsAbout(objectApiName, field)
        ? 'free_text'
        : everythingKindOf(objectApiName, field, beside);
    const pattern = kind === undefined ? contactPatternOf(field) : KIND_PATTERN[kind];
    if (pattern === undefined) continue;
    listed.add(field.name.toLowerCase());
    all.push(
      checkbox ?? {
        field,
        classification: kind === 'account_number' ? 'PCI' : 'PII',
        detectedBy: 'name',
        pattern,
        ...(isPersonalNumber(kind) ? { personalNumber: true as const } : {}),
      },
    );
  }
  return all;
}

/**
 * The fields of an object the mode `everything` anonymizes besides those a
 * module already names personal: by API name, in the order of the describe.
 * Forge and Autopilot add them to what their detector named.
 *
 * @param objectApiName - The object.
 * @param fields - Its described fields.
 * @param named - The API names already named personal.
 */
export function everythingFieldNames(
  objectApiName: string,
  fields: readonly EverythingCandidate[],
  named: readonly string[],
): string[] {
  const listed = new Set(named.map((n) => n.toLowerCase()));
  const beside = fieldsBeside(fields);
  return fields
    .filter(
      (f) =>
        !listed.has(f.name.toLowerCase()) &&
        everythingKindOf(objectApiName, f, beside) !== undefined,
    )
    .map((f) => f.name);
}

/**
 * The personal fields of an object a run anonymizes in its mode: those the
 * detector names (`detect`), and in the mode `everything` each field
 * {@link everythingKindOf} adds after them. What Forge's discovery puts on a
 * node.
 *
 * @param detect - The detector's names for the fields.
 * @param objectApiName - The object.
 * @param fields - Its described fields.
 * @param mode - The run's mode; absent, `standard`.
 */
export function personalFieldsOfMode<F extends EverythingCandidate>(
  detect: (fields: readonly F[]) => string[],
  objectApiName: string,
  fields: readonly F[],
  mode: 'standard' | 'everything' | undefined,
): string[] {
  const named = detect(fields);
  return mode === 'everything'
    ? [...named, ...everythingFieldNames(objectApiName, fields, named)]
    : named;
}

/**
 * Types a short text is written in: text of one line, the same beside a list
 * of values it offers, which restricts nothing — a task's subject, an
 * event's —, and the same encrypted by the org, which a user with View
 * Encrypted Data reads in clear; read masked, it is in no row.
 */
const SHORT_TEXT_TYPES: ReadonlySet<string> = new Set(['string', 'combobox', 'encryptedstring']);

/** What the pass over short texts reads of a field, besides what the mode reads. */
export interface ShortTextCandidate extends EverythingCandidate {
  /** The describe marks it an External ID: a write matches the target's records on it. */
  externalId?: boolean;
  /** The org holds it unique: a value repeated is refused, or links the row to another's record. */
  unique?: boolean;
}

/**
 * The short texts of an object a copy in the mode `everything` reads for the
 * personal data they hold (Forge, Sync): each text field of one line
 * ({@link SHORT_TEXT_TYPES}) a run writes that no rule names — neither the
 * detector, the org's classification nor the mode (`named`) —, what proves to
 * be personal data in it replaced where it stands (`redactShortText`).
 *
 * A short text was copied as read whatever it held: the IBAN, the social
 * security number, the address or the name of the record's person typed in a
 * reference field reached the target; so did what people type most of it in,
 * the subject of a task and of an event, which the org describes a
 * `combobox`. Left out, a field a value of which
 * finds a record, which a redaction would change in some rows and not in
 * others: an External ID, a field the org holds unique, and the fields `keys`
 * names — those a Sync matches the target's records on. A picklist, a
 * lookup, a number or an email field is none of them, and a field the org
 * computes is written by none. A masking of everything recognized reads the
 * same ones in place (`oneLineTextsInPlace.ts`).
 *
 * @param objectApiName - The object.
 * @param fields - Its described fields.
 * @param named - The fields its rules name, which go by their own method.
 * @param keys - The fields a write matches on, besides the External IDs.
 * @returns The fields, in the order of the describe.
 */
export function shortTextsOf<F extends ShortTextCandidate>(
  objectApiName: string,
  fields: readonly F[],
  named: readonly string[],
  keys: readonly string[] = [],
): F[] {
  const out = new Set([...named, ...keys].map((name) => name.toLowerCase()));
  const beside = fieldsBeside(fields);
  return fields.filter(
    (field) =>
      SHORT_TEXT_TYPES.has(field.type.toLowerCase()) &&
      field.name !== 'Id' &&
      !out.has(field.name.toLowerCase()) &&
      writtenByPeople(field) &&
      field.calculated !== true &&
      field.autoNumber !== true &&
      field.externalId !== true &&
      field.unique !== true &&
      everythingKindOf(objectApiName, field, beside) === undefined,
  );
}

/**
 * The parts of an address among an object's fields that nothing named yet:
 * the city, the state, the country, the coordinates. No detector names them,
 * and a template that masks the street alone still says where someone lives.
 *
 * @param objectApiName - The object.
 * @param fields - Its described fields.
 * @param named - The fields the detector or the org's classification named on it.
 */
export function addressPartsOf(
  objectApiName: string,
  fields: readonly DescribedField[],
  named: readonly PersonalDataField[],
): PersonalDataField[] {
  const already = new Set(named.map((n) => n.field.name.toLowerCase()));
  return everyPersonalField(objectApiName, fields, named).filter(
    ({ field, pattern }) =>
      pattern === KIND_PATTERN.address && !already.has(field.name.toLowerCase()),
  );
}

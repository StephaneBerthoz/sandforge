/**
 * The rule the Seed wizard gives a field it has just described, before anyone
 * edits it.
 *
 * The wizard used to give every text, number, date and checkbox field a faker
 * rule with no method, which SeedValidator refuses ('Faker rule requires a
 * fakerMethod'), and every picklist a random-pick rule with no values, which
 * it refuses too: a run nobody had edited never reached the org. The rule
 * built here names a method the generator implements, or is not a faker rule.
 */
import type { FieldRuleConfig, FieldRuleType } from '../types/seed.types.js';
import type { FakerMethodName } from './faker-methods.js';

/** Method by describe type, for the types whose type alone says what they hold. */
export const FAKER_METHOD_BY_FIELD_TYPE: Readonly<Record<string, FakerMethodName>> = {
  email: 'email',
  phone: 'phone',
  url: 'url',
  date: 'pastDate',
  datetime: 'pastDateTime',
  int: 'integer',
  double: 'integer',
  currency: 'integer',
  percent: 'integer',
};

/**
 * A part of an address by its field name: the standard address fields
 * (`Street`, `BillingStreet`, `MailingStreet`, `ShippingStreet`,
 * `OtherStreet`) and a custom field whose name ends in the part after an
 * underscore. A name that merely ends in the letters — `RealEstate__c` —
 * is no address.
 */
function addressPart(part: string): RegExp {
  return new RegExp(`^(billing|mailing|shipping|other)?${part}$|_${part}$`, 'i');
}

/**
 * Method by field name, for text fields, checked in order against the API
 * name without its `__c` or `__pc` suffix. A field these leave unanswered and
 * whose name ends in `Name` holds the name its object gives it (see
 * {@link defaultFakerMethod}); any other text field gets a sentence when a
 * method is asked for, and starts blank in the wizard unless the org requires
 * it (see {@link describedFieldRule}).
 */
export const FAKER_METHOD_BY_FIELD_NAME: ReadonlyArray<{
  pattern: RegExp;
  method: FakerMethodName;
}> = [
  // A user's login: an email address in form, unique across every org, which
  // a person's name is not, and the org refuses the user written with one.
  { pattern: /^user_?name$/i, method: 'username' },
  // A user's nickname is unique in its org, and a person's name repeats: the
  // locale's names came round every fifteen users, and the org refused the
  // sixteenth.
  { pattern: /^community_?nickname$/i, method: 'nickname' },
  { pattern: /first_?name$/i, method: 'firstName' },
  { pattern: /last_?name$/i, method: 'lastName' },
  // A middle name is a given name: a full name written in it reads as two people.
  { pattern: /middle_?name$/i, method: 'firstName' },
  // Where the field says whose name it holds, its object does not decide: a
  // web case's supplied name and a contact's name kept on another object are
  // a person's, a lead's company and a user's company name are a company's.
  { pattern: /(contact|person|assistant|supplied)_?name$/i, method: 'name' },
  { pattern: /(company|account)_?name$|company$/i, method: 'company' },
  // The parts of an address, standard (`BillingCity`, `MailingStreet`, a
  // lead's `City`) or custom (`Office_City__c`). Every other text field got a
  // lorem sentence: a street, a city and a postal code read "lorem ipsum
  // dolor sit amet", and each part is drawn from the same address of the
  // locale, so a record's city sits in its state and country.
  { pattern: addressPart('street'), method: 'streetAddress' },
  { pattern: addressPart('city'), method: 'city' },
  { pattern: addressPart('state'), method: 'state' },
  { pattern: addressPart('postal_?code'), method: 'zipCode' },
  { pattern: /zip_?code$/i, method: 'zipCode' },
  { pattern: addressPart('country'), method: 'country' },
];

/** Describe types read by field name. */
const TEXT_FIELD_TYPES: ReadonlySet<string> = new Set(['string', 'textarea']);

/**
 * Objects whose records are people, compared in lower case. Their `…Name`
 * fields hold a person's name; the `…Name` fields of every other object hold a
 * company's: an account named like a person reads as a contact everywhere it
 * appears.
 */
const PERSON_OBJECTS: ReadonlySet<string> = new Set(['contact', 'lead', 'user', 'individual']);

/**
 * A field of the person half of a person account, on the account itself: a
 * standard one is prefixed `Person` (`PersonAssistantName`), a custom one ends
 * in `__pc`, a part of a custom address in `__ps`.
 */
const PERSON_ACCOUNT_FIELD = /^Person[A-Z]|__p[cs]$/;

/**
 * The faker method a field of this type and name gets by default, or
 * undefined for a type no method fills sensibly (boolean, id, base64, …).
 *
 * A `…Name` text field whose name says no more is a person's name on a person
 * — Contact, Lead, User, or a person account's own fields — and a company's
 * name on any other object. Without an object it is a company's: the standard
 * name fields of a person say whose name they hold (first, last, middle,
 * assistant), and the `Name` of a contact, a lead or a user is a compound no
 * insert writes, so a `Name` a seed fills belongs to something else. Any
 * other text field, which nothing in its name reads, gets a sentence.
 *
 * @param unique - Whether the org refuses a value another record holds: the
 *   method is then one that repeats none in the run, and rarely one of an
 *   earlier run, which a field of few characters or digits leaves little room.
 */
export function defaultFakerMethod(
  fieldType: string,
  fieldApiName: string,
  objectApiName?: string,
  unique = false,
): FakerMethodName | undefined {
  const byName = fakerMethodByName(fieldType, fieldApiName, objectApiName);
  if (unique) return uniqueMethod(fieldType.toLowerCase(), byName);
  if (byName) return byName;
  return TEXT_FIELD_TYPES.has(fieldType.toLowerCase()) ? 'sentence' : undefined;
}

/**
 * The method a field's type and name say it holds, or undefined for a text
 * field nothing in its name reads — the sentence {@link defaultFakerMethod}
 * falls back on — and for a type no method fills sensibly.
 */
function fakerMethodByName(
  fieldType: string,
  fieldApiName: string,
  objectApiName: string | undefined,
): FakerMethodName | undefined {
  const type = fieldType.toLowerCase();
  const name = fieldApiName.replace(/__p?c$/i, '');
  const person =
    PERSON_ACCOUNT_FIELD.test(fieldApiName) ||
    (objectApiName !== undefined && PERSON_OBJECTS.has(objectApiName.toLowerCase()));
  if (TEXT_FIELD_TYPES.has(type)) {
    const byName = FAKER_METHOD_BY_FIELD_NAME.find(({ pattern }) => pattern.test(name))?.method;
    if (byName) return byName;
    // A person's title is the job they hold; an article's or a custom
    // object's title is not.
    if (person && /^title$/i.test(name)) return 'jobTitle';
    // A case is opened about something a customer reports: the lorem
    // subjects of seeded cases said nothing anyone could triage.
    if (objectApiName?.toLowerCase() === 'case' && /^subject$/i.test(name)) return 'caseSubject';
    if (!/name$/i.test(name)) return undefined;
    return person ? 'name' : 'company';
  }
  // An event is planned: the calendar view shows those to come first.
  if (type === 'datetime' && /^startdatetime$/i.test(name) && isEvent(objectApiName)) {
    return 'futureDateTime';
  }
  if (type === 'date') {
    // Every date was drawn before 2024: each seeded opportunity was already
    // past its close, and each contact born a year or two ago.
    if (/birth_?date$/i.test(name)) return 'birthdate';
    if (/close_?date$/i.test(name)) return 'futureDate';
  }
  // Own keys only: a describe type is data from the org.
  return Object.prototype.hasOwnProperty.call(FAKER_METHOD_BY_FIELD_TYPE, type)
    ? FAKER_METHOD_BY_FIELD_TYPE[type]
    : undefined;
}

/** The methods that give each record a value no other holds, in the run or in the org. */
const NEVER_REPEATS: ReadonlySet<FakerMethodName> = new Set(['username', 'nickname', 'uuid']);

/**
 * The method of a field the org holds unique. A sentence has eight forms and a
 * whole number a thousand, so 92 records in a hundred were refused; a name or
 * an address on a person's name comes back in the next run.
 */
function uniqueMethod(
  type: string,
  byName: FakerMethodName | undefined,
): FakerMethodName | undefined {
  if (byName && NEVER_REPEATS.has(byName)) return byName;
  if (type === 'email') return 'username';
  if (TEXT_FIELD_TYPES.has(type)) return 'uniqueText';
  return byName === 'integer' ? 'uniqueNumber' : byName;
}

/** Whether an object is the calendar's event. */
const isEvent = (objectApiName: string | undefined): boolean =>
  objectApiName?.toLowerCase() === 'event';

/**
 * Standard fields a rule of their own fills wrong, by object in lower case:
 * each holds with another field of its record, and drawn apart the two
 * contradict each other. An event has a start and a length, so its end and its
 * day follow from them; a repetition or a reminder says something only when it
 * is turned on; an order that ends before it starts is refused; and a line
 * takes one of its two prices, the platform computing the other. An email has
 * one sender: the platform copies it from `FromAddress` into
 * `ValidatedFromAddress`, and an address of that list drawn beside another
 * sender has the email refused.
 */
const FOLLOWS_ANOTHER_FIELD: Readonly<Record<string, RegExp>> = {
  event: /^(EndDateTime|ActivityDate|ActivityDateTime|(Recurrence|Reminder)[A-Za-z]*)$/i,
  task: /^(Recurrence|Reminder)[A-Za-z]*$/i,
  order: /^EndDate$/i,
  contract: /^EndDate$/i,
  opportunitylineitem: /^TotalPrice$/i,
  quotelineitem: /^TotalPrice$/i,
  emailmessage: /^ValidatedFromAddress$/i,
};

/**
 * When an email to a person came back: a date there tells the org the address
 * is dead, and every contact seeded had one.
 */
const EMAIL_BOUNCED_DATE = /^(Person)?EmailBouncedDate$/i;

/** Objects a record of which is born a draft: any other status is refused. */
const BORN_DRAFT: ReadonlySet<string> = new Set(['order', 'contract']);

/** The length of an event by default, in minutes, as the Leads template draws it. */
const EVENT_MINUTES = { minValue: 30, maxValue: 90 };

/** A createable field as `seed:describe-object` reports it. */
export interface DescribedSeedField {
  fieldApiName: string;
  type: string;
  picklistValues: string[];
  referenceTo: string[];
  /** Maximum length of a text value, 0 for types that have none. */
  length: number;
  /** Digits a number field holds before its decimal point; 0 or absent when unknown. */
  integerDigits?: number;
  /**
   * The object the field belongs to, which decides whose name a `…Name` field
   * holds: a person's on a contact, a company's on an account.
   */
  objectApiName?: string;
  /**
   * Whether the org refuses a record without the field. A text field nothing
   * in its name reads starts blank unless the org requires it.
   */
  required?: boolean;
  /** Whether the org refuses a value another record of the object holds. */
  unique?: boolean;
}

/**
 * The digits a number field holds before its decimal point, 0 for any other
 * type. The describe gives an integer field's as `digits`, and a double's,
 * currency's or percent's as its `precision` less its `scale`. A seed draws a
 * field's default number within them.
 */
export function integerDigitsOf(field: {
  type: string;
  precision?: number;
  scale?: number;
  digits?: number;
}): number {
  if (field.type === 'int') return field.digits ?? 0;
  return Math.max(0, (field.precision ?? 0) - (field.scale ?? 0));
}

/** The most a generated whole number reaches when no rule says otherwise. */
const DEFAULT_MOST = 1000;

/** The digits of a unique number: enough for two runs to share none, few enough to read. */
const UNIQUE_DIGITS = 9;

/**
 * A coordinate: the latitude or longitude of a standard address
 * (`BillingLatitude`) or of a geolocation field (`Site__Latitude__s`,
 * `Home__Latitude__ps` on a person account).
 */
const COORDINATE_FIELD = /(latitude|longitude)(__p?s)?$/i;

/**
 * The values a picklist is drawn from: all of them, but the draft alone for
 * the status of an order or a contract that has one.
 */
function startingValues(field: DescribedSeedField, object: string): string[] {
  if (BORN_DRAFT.has(object) && /^Status$/i.test(field.fieldApiName)) {
    const drafts = field.picklistValues.filter((value) => /^draft$/i.test(value));
    if (drafts.length > 0) return drafts;
  }
  return [...field.picklistValues];
}

/**
 * The rule a described field starts with. A faker rule carries the field's
 * length, so a generated value longer than the field is cut before the
 * insert instead of failing it with STRING_TOO_LONG.
 */
export function describedFieldRule(field: DescribedSeedField): {
  ruleType: FieldRuleType;
  config: FieldRuleConfig;
} {
  if (field.referenceTo.length > 0) {
    return {
      ruleType: 'reference',
      config: { referenceObject: field.referenceTo[0] },
    };
  }
  const object = field.objectApiName?.toLowerCase() ?? '';
  if (
    FOLLOWS_ANOTHER_FIELD[object]?.test(field.fieldApiName) ||
    EMAIL_BOUNCED_DATE.test(field.fieldApiName)
  ) {
    return { ruleType: 'static', config: {} };
  }
  if (field.type === 'picklist') {
    const values = startingValues(field, object);
    return values.length > 0
      ? { ruleType: 'picklist_random', config: { picklistValues: values } }
      : { ruleType: 'static', config: {} };
  }
  if (isEvent(object) && /^DurationInMinutes$/i.test(field.fieldApiName)) {
    return { ruleType: 'faker', config: { fakerMethod: 'integer', ...EVENT_MINUTES } };
  }
  // A coordinate drawn like any other number lands past 90 or 180, and the
  // org refuses the record: in a real sandbox every account a wizard run wrote
  // with its default rules was refused on its billing latitude. One drawn in
  // bounds would point nowhere near the address generated beside it, so a
  // coordinate is left for the author to set, like a type no generator fits.
  if (field.type === 'double' && COORDINATE_FIELD.test(field.fieldApiName)) {
    return { ruleType: 'static', config: {} };
  }
  // A text field nothing in its name reads starts blank, unless the org
  // requires it: each one got a lorem sentence — a site, an account number, a
  // department, a year cut to "lore" — and the records a wizard run wrote
  // looked broken. The command line fills what the platform insists on and
  // the fields a record is known by; the wizard starts from the same, and a
  // field left blank is set in Configure.
  if (
    field.required === false &&
    TEXT_FIELD_TYPES.has(field.type.toLowerCase()) &&
    !fakerMethodByName(field.type, field.fieldApiName, field.objectApiName)
  ) {
    // The field's length stays with it, for the rule it is given in Configure.
    return { ruleType: 'static', config: field.length > 0 ? { maxLength: field.length } : {} };
  }
  const fakerMethod = defaultFakerMethod(
    field.type,
    field.fieldApiName,
    field.objectApiName,
    field.unique,
  );
  // A whole number is drawn up to 1000, which a field of fewer digits refuses:
  // a two-digit score on a real sandbox's accounts turned every one of them
  // down. It is drawn within what the field holds, and a percentage within
  // 100, past which the org refused every opportunity's probability.
  const digits = field.integerDigits ?? 0;
  if (fakerMethod === 'uniqueNumber') {
    const most = digits > 0 ? { maxValue: 10 ** Math.min(digits, UNIQUE_DIGITS) - 1 } : {};
    return { ruleType: 'faker', config: { fakerMethod, ...most } };
  }
  const most = Math.min(
    digits > 0 ? 10 ** digits - 1 : DEFAULT_MOST,
    field.type === 'percent' ? 100 : DEFAULT_MOST,
  );
  if (fakerMethod === 'integer' && most < DEFAULT_MOST) {
    return { ruleType: 'faker', config: { fakerMethod, maxValue: most } };
  }
  if (fakerMethod) {
    return {
      ruleType: 'faker',
      config: field.length > 0 ? { fakerMethod, maxLength: field.length } : { fakerMethod },
    };
  }
  // Left for the author to set. Not sent until then, so the org gives it its
  // own default: a checkbox the org checks by default was written unchecked.
  return { ruleType: 'static', config: {} };
}

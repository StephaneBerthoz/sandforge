/**
 * SmartAnonymizer applies anonymization rules to records using 10 methods.
 * PersonaRegistry provides cross-object coherent fake data via keyed hashing.
 */

import { createHmac, randomBytes } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

import { contactPointOf, holdsRecipients } from '@sandforge/shared';
import type { AutopilotAnonymizationRule, AnonymizedPersona, ApiName } from '@sandforge/shared';

import {
  AddressBook,
  NOWHERE,
  addressesOf,
  asAddress,
  eachAddress,
  digitsOf,
  eachNumber,
  withinField,
} from '../../core/common/contactPointLists.js';
import { holdsLetterOrDigit, readsAs, redrawn } from '../../core/common/redrawnText.js';
import { namesSomeoneWhole } from '../dataops/everyPersonalField.js';
import { FictionalNumbers } from '../dataops/fictionalNumbers.js';
import type { PersonNamePart } from '../dataops/personNameParts.js';
import { madeUpWhereRequired } from '../dataops/requiredValues.js';
import { isNumberOfASender, NumbersOfPeople } from '../dataops/numbersOfPeople.js';
import { madeUpSender } from '../dataops/senderNames.js';
import type { RuleOnItsField } from '../dataops/fieldTakes.js';
import { ValuesApart } from '../dataops/valuesApart.js';
import { namePartOf } from './namedPersonFields.js';
import { NamesDrawnAhead } from './namesDrawnAhead.js';

/** Local alias matching the autopilot domain name. */
type AnonymizationRule = AutopilotAnonymizationRule;

/** What a run adds after an address of a domain that resolves, to make it unreachable. */
const UNREACHABLE_ENDING = '.invalid';

/** The French numbers kept for fiction, +33 6 39 98 XX XX, in E.164. */
const FICTION_PHONE_PREFIX = '+3363998';

/** The field types that hold a choice among the schema's values. */
const CHOICE_TYPES: ReadonlySet<string> = new Set(['picklist', 'multipicklist']);

/** The field types that hold a date. */
const DATE_TYPES: ReadonlySet<string> = new Set(['date', 'datetime']);

/** The field types that hold a number. */
const NUMBER_TYPES: ReadonlySet<string> = new Set(['int', 'long', 'double', 'currency', 'percent']);

/** The field type of a checkbox: ticked or not, never empty. */
const CHECKBOX_TYPE = 'boolean';

/** Characters of the token `fake` writes where a persona has no value: `fake_` and 8 hex digits. */
const FAKE_TOKEN_LENGTH = 13;

/**
 * Whether a field of the type takes no text: a picked value, a date, a number,
 * a checkbox.
 * Every method but `nullify` writes a text — a token, a mask, a digest, a band
 * of years — which a picklist or a date refuses with the record, and a number
 * with the whole call: the detector names a birthdate, a gender or a count of
 * emails by the words of its name, and a framework that requires `fake` of a
 * person's data wrote `fake_…` into it. Such a field is emptied, and a plan
 * says so. A checkbox is unticked: a clone names one, and an Autopilot run
 * that anonymizes everything (`detectPersonalFields`).
 *
 * @param fieldType - The field's Salesforce type, as the describe gives it.
 */
export function takesNoText(fieldType: string | undefined): boolean {
  const type = fieldType?.toLowerCase() ?? '';
  return (
    CHOICE_TYPES.has(type) ||
    DATE_TYPES.has(type) ||
    NUMBER_TYPES.has(type) ||
    type === CHECKBOX_TYPE
  );
}

/** Field name mapping from Salesforce API names to persona properties */
export const PERSONA_FIELD_MAP: Record<string, keyof AnonymizedPersona> = {
  FirstName: 'firstName',
  LastName: 'lastName',
  Email: 'email',
  Phone: 'phone',
  MobilePhone: 'phone',
  HomePhone: 'phone',
  MailingStreet: 'address',
  OtherStreet: 'address',
  BillingStreet: 'address',
  ShippingStreet: 'address',
  // A lead's, whose address has no prefix.
  Street: 'address',
  MailingCity: 'city',
  OtherCity: 'city',
  BillingCity: 'city',
  ShippingCity: 'city',
  MailingPostalCode: 'postalCode',
  OtherPostalCode: 'postalCode',
  BillingPostalCode: 'postalCode',
  ShippingPostalCode: 'postalCode',
  Company: 'company',
  CompanyName: 'company',
  Name: 'company',
  // A person account holds its contact's email, phones and mailing address
  // under these names: made up as a contact's are, an email and an address of
  // the same persona as the name, where an opaque token would be refused by
  // an email field.
  PersonEmail: 'email',
  PersonMobilePhone: 'phone',
  PersonHomePhone: 'phone',
  PersonOtherPhone: 'phone',
  PersonMailingStreet: 'address',
  PersonOtherStreet: 'address',
  PersonMailingCity: 'city',
  PersonOtherCity: 'city',
  PersonMailingPostalCode: 'postalCode',
  PersonOtherPostalCode: 'postalCode',
};

/** What a field takes of a persona: one of its parts, or its first and last name together. */
export type PersonaPart = keyof AnonymizedPersona | 'wholeName';

/**
 * What a field of an object takes of a persona, when it takes something. The
 * `Name` of a record that is someone -- a technician, whoever writes in by a
 * messaging channel -- is theirs; any other's is a company's, as an account's.
 */
export function personaPartOf(
  objectApiName: string,
  fieldApiName: string,
): PersonaPart | undefined {
  if (!Object.hasOwn(PERSONA_FIELD_MAP, fieldApiName)) return undefined;
  return fieldApiName === 'Name' && namesSomeoneWhole(objectApiName, fieldApiName)
    ? 'wholeName'
    : PERSONA_FIELD_MAP[fieldApiName];
}

/**
 * Keyed Fisher-Yates permutation of the characters of `value`.
 *
 * The swap sequence comes from an HMAC keystream, so the permutation cannot be
 * reproduced — and therefore cannot be undone — without `key`. Seeding from the
 * value itself makes the shuffle a public function of its own input: anyone
 * holding the anonymized data can recompute the permutation and invert it, so
 * the value is not protected at all. Deterministic for the same `value` and
 * `key`, so re-running a dataset still produces the same output.
 *
 * A permutation preserves the multiset of characters no matter how it is
 * derived, so `shuffle` stays the weakest method on offer: it hides ordering,
 * not content. Prefer `fake` or `hash` for anything that identifies a person.
 *
 * A value no order changes, or whose order was drawn for itself, has its
 * letters and digits redrawn: a family name of one Chinese character was
 * written as it was read.
 */
export function keyedShuffle(value: string, key: string): string {
  const chars = [...value];
  // 4 bytes per swap: modulo bias against a 2^32 range is negligible here.
  const stream = keystream(key, value, 4 * Math.max(chars.length - 1, 0));
  for (let i = chars.length - 1, offset = 0; i > 0; i--, offset += 4) {
    const j = stream.readUInt32BE(offset) % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  const shuffled = chars.join('');
  if (shuffled !== value || !holdsLetterOrDigit(value)) return shuffled;
  let drawn = value;
  for (let draw = 0; readsAs(drawn, value); draw++) {
    const bytes = keystream(key, `redrawn:${draw}:${value}`, 2 * value.length);
    let at = 0;
    drawn = redrawn(value, () => bytes[at++]);
  }
  return drawn;
}

/** The scripts that put no space between two words. */
const WITHOUT_SPACES =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/**
 * The words of a value: apart at its spaces, and, in a script that puts none
 * between two, where a dictionary parts them. Read at its spaces alone, an
 * address in Japanese was one word, and its first word the whole of it.
 */
function wordsOf(value: string): string[] {
  return value
    .split(/\s+/)
    .flatMap((word) =>
      WITHOUT_SPACES.test(word)
        ? [...new Intl.Segmenter('ja', { granularity: 'word' }).segment(word)].map(
            ({ segment }) => segment,
          )
        : [word],
    );
}

/** HMAC-SHA256 in counter mode: `byteLength` bytes derived from `key` and `seed`. */
function keystream(key: string, seed: string, byteLength: number): Buffer {
  const blocks: Buffer[] = [];
  while (blocks.length * 32 < byteLength) {
    blocks.push(createHmac('sha256', key).update(`${blocks.length}:${seed}`).digest());
  }
  return Buffer.concat(blocks).subarray(0, byteLength);
}

/**
 * A non-negative 31-bit integer drawn from HMAC-SHA256 of `seed` under `key`.
 *
 * Every value SmartAnonymizer invents is picked with one of these, so the pick
 * cannot be recomputed from the original without the key.
 */
function keyedSeed(key: string, seed: string): number {
  return createHmac('sha256', key).update(seed).digest().readUInt32BE(0) & 0x7fffffff;
}

/**
 * Given names a persona draws from: a hundred neutral English ones.
 *
 * Twenty given names and twenty surnames made four hundred people, and a
 * persona's address is its name: a run over 1 220 contacts could not give them
 * all a name or an address of their own, and 'Taylor' was on both lists.
 */
const FIRST_NAMES = (
  'Alex Jordan Morgan Casey Riley Quinn Avery Parker Reese Dakota Skyler Sage River Hayden ' +
  'Emery Finley Blake Charlie Drew Rowan Jamie Robin Kendall Logan Peyton Cameron Jesse Kai ' +
  'Arden Bailey Blair Brook Carson Corey Devon Eden Ellis Emerson Frankie Gray Harper Jules ' +
  'Jody Kerry Lane Leslie Linden Marley Micah Nico Noel Oakley Perry Quincy Reagan Remy Rory ' +
  'Sam Sasha Shawn Spencer Sutton Tatum Terry Toby Tracy Val Wren Wynn Adair Alden Ainsley ' +
  'Billie Briar Cass Dale Darcy Ellery Emory Fallon Glenn Hollis Ira Jaden Kit Lennon Lou ' +
  'Mackenzie Monroe Nova Palmer Presley Ridley Sawyer Scout Shay Sloane Tanner Teagan Winter'
).split(' ');

/**
 * Surnames a persona draws from: a hundred made-up ones, each a first part and
 * an ending, none of them a given name above.
 */
const LAST_NAMES = [
  'Ash',
  'Birch',
  'Brook',
  'Clay',
  'Fern',
  'Hazel',
  'Lark',
  'Marsh',
  'Oak',
  'Thorn',
].flatMap((first) =>
  ['bury', 'combe', 'dale', 'field', 'ford', 'gate', 'ridge', 'stone', 'ton', 'wood'].map(
    (ending) => `${first}${ending}`,
  ),
);

/** Both, as {@link nameKey} compares them. */
const DRAWN_NAMES: ReadonlySet<string> = new Set([...FIRST_NAMES, ...LAST_NAMES].map(nameKey));

/** Whether a word is a first or a last name a persona may be given. */
export const mayBeDrawn = (word: string): boolean => DRAWN_NAMES.has(nameKey(word));

const DRAWN_LAST_NAMES: ReadonlySet<string> = new Set(LAST_NAMES.map(nameKey));

/** Whether it is a last name one may be given, which no given name is. */
export const mayBeDrawnAsLast = (word: string): boolean => DRAWN_LAST_NAMES.has(nameKey(word));

/**
 * How many times a persona draws again when its name is one the registry
 * already gave. Past ten thousand records the names run out, and a name is
 * given twice rather than drawn for ever; its address then says how many
 * times it was given, and stays unlike every other.
 */
const MAX_REDRAWS = 32;

/** How many names there are: every given name with every surname. */
const NAME_COUNT = FIRST_NAMES.length * LAST_NAMES.length;

/** Where the name a pick gives sits among the {@link NAME_COUNT}, as the registry counts it. */
function nameIndexOf(hash: number): number {
  return (hash % FIRST_NAMES.length) * LAST_NAMES.length + ((hash >> 8) % LAST_NAMES.length);
}

/** The name that sits there. */
function nameAt(index: number): { firstName: string; lastName: string } {
  return {
    firstName: FIRST_NAMES[Math.floor(index / LAST_NAMES.length)],
    lastName: LAST_NAMES[index % LAST_NAMES.length],
  };
}

/** The names a record holds, which the persona drawn for it must not give back. */
export interface HeldNames {
  readonly firstName?: unknown;
  readonly lastName?: unknown;
  /** The name of a record that is someone, in one field. */
  readonly wholeName?: unknown;
}

/**
 * The names a record holds in the fields a persona fills: the platform's, or
 * those its rules say hold a part of its person's name.
 */
export function namesHeldBy(
  record: Readonly<Record<string, unknown>>,
  rules: ReadonlyArray<{ fieldApiName: string; namePart?: PersonNamePart }> = [],
): HeldNames {
  const held = (part: PersonNamePart, standard: string): unknown =>
    record[rules.find(({ namePart }) => namePart === part)?.fieldApiName ?? standard];
  return {
    firstName: held('firstName', 'FirstName'),
    lastName: held('lastName', 'LastName'),
    wholeName: held('wholeName', 'Name'),
  };
}

/** A name as two spellings of it compare: 'RILEY', ' Riley' and 'Rìley' are one name. */
function nameKey(name: unknown): string {
  return typeof name === 'string'
    ? name.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase()
    : '';
}

/** The name drawn of a list, or the next of the list that is none of those given. */
function drawnUnlike(list: readonly string[], drawn: string, ...held: readonly unknown[]): string {
  const taken = new Set(held.map(nameKey));
  let at = list.indexOf(drawn);
  while (taken.has(nameKey(list[at]))) at = (at + 1) % list.length;
  return list[at];
}

/** The names a persona gives a company. */
export const MADE_UP_COMPANIES: readonly string[] = [
  'Acme Corp',
  'Global Tech',
  'Sunrise Inc',
  'Horizon Ltd',
  'Evergreen Co',
  'Summit Group',
  'Atlas Partners',
  'Apex Solutions',
  'Nova Industries',
  'Pinnacle LLC',
];

/** The streets a persona lives in, after a number. */
const STREETS: readonly string[] = [
  'Main St',
  'Oak Ave',
  'Elm St',
  'Park Dr',
  'Cedar Ln',
  'Pine Rd',
  'Maple Way',
  'Lake Blvd',
];

/** A surname, a company or an address of a persona, among other words or alone. */
const MADE_UP_NAME = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${[...LAST_NAMES, ...MADE_UP_COMPANIES].join('|')}|` +
    `\\d{1,3} (?:${STREETS.join('|')}))(?![\\p{L}\\p{N}])`,
  'iu',
);

/**
 * Whether a text names someone, a company or an address as a persona does: a
 * given name alone, or a city, is as likely a real one.
 */
export function holdsMadeUpName(text: string): boolean {
  return MADE_UP_NAME.test(text);
}

/** Where each name of a list is, as {@link nameKey} compares them. */
const placesOf = (names: readonly string[]): ReadonlyMap<string, number> =>
  new Map(names.map((name, at) => [nameKey(name), at]));
const FIRST_NAMES_AT = placesOf(FIRST_NAMES);
const LAST_NAMES_AT = placesOf(LAST_NAMES);
const COMPANIES_AT = placesOf(MADE_UP_COMPANIES);

/** Where a first and a last name sit among the names a persona draws from; undefined for others. */
function nameIndexIn(firstName: string, lastName: string): number | undefined {
  const first = FIRST_NAMES_AT.get(nameKey(firstName));
  const last = LAST_NAMES_AT.get(nameKey(lastName));
  return first === undefined || last === undefined ? undefined : first * LAST_NAMES.length + last;
}

/** The name made up for whoever wrote in, and of a field no list has a value for. */
const MADE_UP_TOKEN = /^fake_[0-9a-f]{8}$/;

/**
 * Whether a name is one a run makes up: a first or a last name of its lists,
 * the two in one field, a company's, a token. Read in the copy of a record,
 * a name that is none of these may be someone's.
 */
export function isMadeUpName(name: unknown): name is string {
  if (typeof name !== 'string') return false;
  const key = nameKey(name);
  const [first, last, ...more] = name.trim().split(/\s+/);
  return (
    [FIRST_NAMES_AT, LAST_NAMES_AT, COMPANIES_AT].some((list) => list.has(key)) ||
    MADE_UP_TOKEN.test(name) ||
    (more.length === 0 && last !== undefined && nameIndexIn(first, last) !== undefined)
  );
}

/** Registry of deterministic fake personas for cross-object coherence. */
export class PersonaRegistry {
  private readonly personas = new Map<string, AnonymizedPersona>();

  /**
   * How many records each name was given to, by {@link nameIndexOf}: two
   * records of a run are not one person while names last, and two never share
   * an address. Counts rather than the names, so that they fit a checkpoint a
   * resume carries on from ({@link namesGiven}).
   */
  private readonly timesGiven = new Uint32Array(NAME_COUNT);

  /** The names given in a text to people whose own record comes later. */
  private readonly ahead = new NamesDrawnAhead(NAME_COUNT);

  /** HMAC key the persona picks are drawn with. See the constructor. */
  private readonly key: string;

  /**
   * The made-up address each one of the source was given, a person's own
   * among them, for the places that name them by it. Not kept from one run to
   * the one that resumes it: the addresses it is kept by are the source's.
   */
  readonly addresses: AddressBook;

  /** The fictional numbers given to those of the source, by the run that writes them ({@link SmartAnonymizer.keepsLayouts}). */
  numbers: FictionalNumbers;

  /**
   * @param key - HMAC key for choosing a record's persona. When omitted, a
   *   random per-instance key is generated: a record keeps its persona for the
   *   life of the registry, and gets another one in the next run. Pass the same
   *   key to get the same personas across runs.
   */
  constructor(key?: string) {
    this.key = key ?? randomBytes(32).toString('hex');
    this.addresses = new AddressBook(this.key);
    this.numbers = new FictionalNumbers(this.key);
  }

  private readonly cities = [
    'Springfield',
    'Riverside',
    'Fairview',
    'Greenville',
    'Franklin',
    'Clinton',
    'Madison',
    'Georgetown',
    'Arlington',
    'Salem',
  ];

  private readonly companies = MADE_UP_COMPANIES;

  /**
   * Get or create a persona for a source record ID.
   *
   * The pick is keyed: an unkeyed hash of the id gives every installation the
   * same persona for the same record, so a fake name can be traced back to its
   * record by anyone who can list candidate ids.
   *
   * A name the registry already gave is drawn again (`persona:<id>:<n>`), so
   * the records of one run are as many people as there are records, up to the
   * ten thousand names there are. The registry lives for one run: which record
   * draws again follows the order the run reads them in, and the same ordered
   * run gives the same people. The address carries a short token keyed on the
   * id, `first.last.ab12`, so it is very likely unlike those of another run; a
   * name given again once names run out says in its address how many times it
   * was given, `first.last2.cd34`, so the address is unlike every other one
   * the registry gave.
   *
   * A first or a last name the record holds is drawn again too: a source
   * anonymized before holds names of the same lists, and one record in a
   * hundred kept its first name, or its last one, through the next run.
   * @param sourceRecordId - The Salesforce record ID
   * @param held - The names the record holds, read the first time it is asked for.
   * @param ahead - Whether it is asked for a text that names the person, before
   *   their own record is masked: the record is given that name whenever it
   *   comes, once {@link forgetRecords} forgot the person or in a registry that
   *   carries on from this one.
   * @returns A coherent fake persona
   */
  getPersona(sourceRecordId: string, held: HeldNames = {}, ahead = false): AnonymizedPersona {
    const existing = this.personas.get(sourceRecordId);
    if (existing) {
      return existing;
    }

    const kept = this.ahead.of(sourceRecordId);
    const keyPast = kept ? undefined : this.ahead.keyPast(ahead, this.key);
    const hash = kept
      ? keyedSeed(this.key, `persona:${sourceRecordId}`)
      : this.drawnFor(sourceRecordId, held, keyPast);
    const name = kept?.name ?? nameIndexOf(hash);
    const before = kept?.before ?? this.timesGiven[name];
    // Drawn again with the name, or with another key in the run that resumes:
    // the account of a text had another company than the text gave it.
    const company = kept?.company ?? (hash >> 20) % this.companies.length;
    // Past those kept ahead, the record is counted as it comes, with the same name.
    const counted = !ahead || keyPast === undefined;
    if (!kept && counted) {
      this.timesGiven[name] = before + 1;
      if (ahead) this.ahead.keep(sourceRecordId, { name, before, company });
    }
    const persona = this.personaNamed(sourceRecordId, hash, { name, before, company });
    if (counted) this.personas.set(sourceRecordId, persona);
    return persona;
  }

  /** The person a pick makes of a record, under the name that sits at `name`, of the company at `company`. */
  private personaNamed(
    sourceRecordId: string,
    hash: number,
    { name, before, company }: { name: number; before: number; company: number },
  ): AnonymizedPersona {
    const { firstName, lastName } = nameAt(name);
    const city = this.cities[(hash >> 16) % this.cities.length];

    return {
      sourceRecordId,
      firstName,
      lastName,
      email: this.emailFor(firstName, lastName, before, sourceRecordId),
      phone: `+1-555-${String((hash % 900) + 100).padStart(3, '0')}-${String(((hash >> 4) % 9000) + 1000).padStart(4, '0')}`,
      address: `${(hash % 999) + 1} ${STREETS[(hash >> 12) % STREETS.length]}`,
      city,
      postalCode: String((hash % 90000) + 10000),
      company: this.companies[company % this.companies.length],
    };
  }

  /**
   * Give a record the first and the last name its copy already holds, read in
   * the org an earlier part of the run wrote it to: the record is that person
   * for the rest of the run, whatever this part would have drawn, and no one
   * else is given the name while names last. A name that is none of the lists,
   * or a record met already, changes nothing.
   */
  giveAgain(sourceRecordId: string, firstName: string, lastName: string): void {
    const name = nameIndexIn(firstName, lastName);
    if (name === undefined || this.personas.has(sourceRecordId)) return;
    const before = this.timesGiven[name]++;
    const hash = keyedSeed(this.key, `persona:${sourceRecordId}`);
    const company = (hash >> 20) % this.companies.length;
    this.personas.set(
      sourceRecordId,
      this.personaNamed(sourceRecordId, hash, { name, before, company }),
    );
  }

  /**
   * The pick a record's persona is made of: one whose name was given to no
   * one, while names last, and is none of its own.
   *
   * @param keyPast - Where the names drawn ahead have run out, the key every
   *   other is picked with, whatever was given before.
   */
  private drawnFor(sourceRecordId: string, held: HeldNames, keyPast: string | undefined): number {
    const key = keyPast ?? this.key;
    const heldFirst = nameKey(held.firstName);
    const heldLast = nameKey(held.lastName);
    const heldWhole = nameKey(held.wholeName);
    const isHeld = (pick: number): boolean => {
      const name = nameAt(nameIndexOf(pick));
      const first = nameKey(name.firstName);
      const last = nameKey(name.lastName);
      return first === heldFirst || last === heldLast || `${first} ${last}` === heldWhole;
    };
    const isTaken = (pick: number): boolean =>
      keyPast === undefined && this.timesGiven[nameIndexOf(pick)] > 0;
    let hash = keyedSeed(key, `persona:${sourceRecordId}`);
    /** The last draw that gives the record none of its own names back: what it takes once names run out. */
    let unlike = isHeld(hash) ? undefined : hash;
    for (let n = 1; n <= MAX_REDRAWS && (isTaken(hash) || unlike !== hash); n++) {
      hash = keyedSeed(key, `persona:${sourceRecordId}:${n}`);
      if (!isHeld(hash)) unlike = hash;
    }
    return unlike ?? hash;
  }

  /**
   * What a persona writes over a value: its own part, or, for a company or a
   * city that is the value itself, the next of its list. There are ten of
   * each, and one record in ten of a source anonymized before kept its own.
   *
   * @param held - The value it replaces.
   */
  valueOver(persona: AnonymizedPersona, part: PersonaPart, held: unknown): string {
    if (part === 'wholeName') return `${persona.firstName} ${persona.lastName}`;
    const drawn = persona[part];
    const list = part === 'company' ? this.companies : part === 'city' ? this.cities : undefined;
    return list === undefined ? drawn : drawnUnlike(list, drawn, held);
  }

  /**
   * A persona's address: its name and four hex digits keyed on the record id.
   * A name the registry gave before carries, after its surname, how many
   * records had it once this one has: no surname ends in a digit, so the
   * address is unlike every other one given, in this run and in a run that
   * carries on from it. It used to draw its token again while the address had
   * been given, which a resume, starting with none given, could not know.
   *
   * @param before - How many records had the name before this one.
   */
  private emailFor(
    firstName: string,
    lastName: string,
    before: number,
    sourceRecordId: string,
  ): string {
    const again = before > 0 ? String(before + 1) : '';
    const local = `${firstName.toLowerCase()}.${lastName.toLowerCase()}${again}`;
    const token = (keyedSeed(this.key, `email:${sourceRecordId}`) & 0xffff)
      .toString(16)
      .padStart(4, '0');
    return `${local}.${token}@example.com`;
  }

  /**
   * How many records each name was given to, compressed: all a registry that
   * carries on from this one needs to give no name, and no address, this one
   * gave ({@link continueFrom}), then the names given to people ahead of their
   * own record (`NamesDrawnAhead`). Counts and places in the list of names: no
   * record id, no key of the run, no value of any record.
   */
  namesGiven(): string {
    const counts = Buffer.alloc(NAME_COUNT * 4);
    this.timesGiven.forEach((times, name) => counts.writeUInt32LE(times, name * 4));
    return deflateRawSync(Buffer.concat([counts, this.ahead.written()])).toString('base64');
  }

  /**
   * Carry on from what another registry gave, as {@link namesGiven} wrote it:
   * a resume carries on from the run it resumes. A name given there is given
   * here only once names run out, with an address of its own, but to the
   * record it was drawn for ahead.
   *
   * @returns Whether it could: false, changing nothing, when `given` is not
   *   what {@link namesGiven} writes.
   */
  continueFrom(given: string): boolean {
    let counts: Buffer;
    try {
      counts = inflateRawSync(Buffer.from(given, 'base64'), {
        maxOutputLength: NAME_COUNT * 4 + this.ahead.bytesMost,
      });
    } catch {
      return false;
    }
    if (counts.length < NAME_COUNT * 4) return false;
    if (!this.ahead.takeFrom(counts.subarray(NAME_COUNT * 4))) return false;
    for (let name = 0; name < NAME_COUNT; name++) {
      this.timesGiven[name] += counts.readUInt32LE(name * 4);
    }
    return true;
  }

  /** Get count of registered personas. */
  get size(): number {
    return this.personas.size;
  }

  /** Clear all personas. */
  clear(): void {
    this.personas.clear();
    this.timesGiven.fill(0);
    this.ahead.clear();
    this.addresses.clear();
    this.numbers = new FictionalNumbers(this.key);
  }

  /**
   * Forget the people given to the records so far, and keep how many times
   * each name was given: a run in slices masks each record once, and kept one
   * person a record it masked, so its memory grew with every slice up to the
   * object's millions of rows. The records of the next slices are still given
   * names no record had, or the one a text already gave them.
   */
  forgetRecords(): void {
    this.personas.clear();
  }
}

/**
 * A written value held to the characters its field takes: a digest of 32 in a
 * field of 11, or a persona's street in one of 10, and the target refuses the
 * record as too long. An address is held to them whole (`withinField`).
 */
function fitted(value: unknown, fieldLength: number | undefined): unknown {
  return typeof value === 'string' ? withinField(value, fieldLength) : value;
}

/** The characters a made-up address ends up with, once a run has made it unreachable. */
const unreachableLength = (address: string): number =>
  address.length + (address.endsWith(UNREACHABLE_ENDING) ? 0 : UNREACHABLE_ENDING.length);

/** The rules of an object with those of its records' own email first: the others may hold it too. */
export function ownEmailFirst<R extends { objectApiName: string; fieldApiName: string }>(
  rules: readonly R[],
): R[] {
  const isOwn = ({ objectApiName, fieldApiName }: R): boolean =>
    personaPartOf(objectApiName, fieldApiName) === 'email';
  return [...rules.filter(isOwn), ...rules.filter((rule) => !isOwn(rule))];
}

/** A second given name for a persona, drawn by a record's token: never the first one again, nor the one held. */
function middleNameOf({ firstName }: AnonymizedPersona, token: string, held: string): string {
  const drawn = FIRST_NAMES[parseInt(token.slice(0, 8), 16) % FIRST_NAMES.length];
  return drawnUnlike(FIRST_NAMES, drawn, firstName, held);
}

/** A persona's first and last name in one field: another first one where the field holds both already. */
function wholeNameOf({ firstName, lastName }: AnonymizedPersona, held: string): string {
  const whole = `${firstName} ${lastName}`;
  return nameKey(whole) === nameKey(held)
    ? `${drawnUnlike(FIRST_NAMES, firstName, firstName)} ${lastName}`
    : whole;
}

/** A rule as the keeper of the values apart reads it: what its field takes. */
function onItsField(rule: AnonymizationRule): RuleOnItsField {
  return {
    objectApiName: rule.objectApiName,
    fieldApiName: rule.fieldApiName,
    method: 'fake',
    config: {},
    takes: {
      type: rule.fieldType?.toLowerCase() ?? 'string',
      ...(rule.fieldLength !== undefined ? { length: rule.fieldLength } : {}),
      unique: true,
      ...(rule.required === true ? { required: true as const } : {}),
    },
  };
}

/**
 * Applies anonymization rules to records using 10 methods.
 * Uses PersonaRegistry for cross-object coherent fake data.
 */
export class SmartAnonymizer {
  private readonly personaRegistry: PersonaRegistry;

  /** HMAC key for the `hash` method. See the constructor for the fallback. */
  private readonly hashSalt: string;

  /** Keeps apart the values of a field no two records may hold one of. */
  private readonly apart: ValuesApart;

  /** What the people of the run were given for their numbers. */
  private readonly numbers = new NumbersOfPeople();

  /**
   * Whether `fake` writes over each number one of its own, in its layout
   * (`FictionalNumbers`), as a run that anonymizes everything asks. Without
   * it, a phone takes the persona's, one for all those of a record.
   */
  keepsLayouts = false;

  /**
   * @param personaRegistry - Shared registry for cross-object coherent fakes.
   *   When omitted, one keyed with the salt is created, so the same salt gives
   *   the same personas. A registry passed in keeps its own key.
   * @param hashSalt - HMAC key for every method that derives its output from
   *   the value or the record id: `hash`, `shuffle`, `preserve_format` and the
   *   `fake` fallback. When omitted, a random per-instance key is generated:
   *   outputs stay consistent within a run (so foreign keys still join) but
   *   differ between runs. Pass an explicit salt when you need the same input to
   *   map to the same output across runs. There is deliberately no fixed
   *   default — a hardcoded key would make every installation's outputs
   *   interchangeable and reversible by lookup table.
   */
  constructor(personaRegistry?: PersonaRegistry, hashSalt?: string) {
    this.hashSalt = hashSalt ?? randomBytes(32).toString('hex');
    this.personaRegistry = personaRegistry ?? new PersonaRegistry(this.hashSalt);
    this.apart = new ValuesApart(this.hashSalt);
  }

  /** Get the persona registry for inspection/testing. */
  getPersonaRegistry(): PersonaRegistry {
    return this.personaRegistry;
  }

  /**
   * Anonymize a batch of records according to the rules.
   * @param records - Records to anonymize (mutated in place)
   * @param rules - Anonymization rules to apply (filtered for this object)
   * @param objectApiName - The object being anonymized
   * @returns The anonymized records
   */
  anonymize(
    records: Record<string, unknown>[],
    rules: AnonymizationRule[],
    objectApiName: ApiName,
  ): Record<string, unknown>[] {
    const objectRules = ownEmailFirst(rules.filter((r) => r.objectApiName === objectApiName));
    if (objectRules.length === 0) {
      return records;
    }

    const beside = objectRules.flatMap(({ nameOfAddress }) => nameOfAddress ?? []);
    for (const record of records) {
      const recordId = String(record['Id'] ?? record['id'] ?? '');
      // Read before a rule writes over one of them.
      const names = namesHeldBy(record, objectRules);
      const given = new Map(beside.map((field) => [field, record[field]]));
      for (const rule of objectRules) {
        const value = record[rule.fieldApiName];
        if (value === null || value === undefined) {
          continue;
        }
        // A picklist takes the schema's values and nothing else: a value any
        // method makes up is refused by a restricted one, with the record that
        // carries it, and no method can draw one of a set it does not read.
        // Emptied, the field says nothing of the person — a gender, a marital
        // status the detector names. A date and a number are emptied too, and
        // a checkbox — a disability declared — unticked, as it is never empty.
        // A mobile held as a number, in a run that anonymizes everything,
        // takes another made up.
        const written = takesNoText(rule.fieldType)
          ? rule.fieldType?.toLowerCase() === CHECKBOX_TYPE
            ? false
            : this.personalNumberOver(rule, value)
          : this.fittedApart(
              rule,
              value,
              this.senderOver(rule, String(value), given) ??
                (beside.length > 0 ? this.theirNumber(rule, value) : undefined) ??
                this.writtenOver(rule, String(value), recordId, names),
            );
        if (rule.method === 'fake') this.numbers.note(objectApiName, value, written);
        // An empty text is no value either: `truncate` keeps nothing.
        const empty = written === null || written === '';
        record[rule.fieldApiName] =
          empty && rule.required === true ? this.madeUp(rule, value, recordId) : written;
      }
    }

    return records;
  }

  /**
   * The number made up in place of a person's a field of numbers holds, for a
   * rule that says it does; empty for any other, and where the method empties
   * the field.
   */
  private personalNumberOver(rule: AnonymizationRule, held: unknown): number | null {
    const { personalNumber, method, unique } = rule;
    if (personalNumber === undefined || method === 'nullify') return null;
    const on = onItsField(rule);
    const takes = { ...on.takes, ...personalNumber };
    if (unique !== true) delete takes.unique;
    return this.apart.personalNumber({ ...on, takes }, held) ?? null;
  }

  /**
   * What `fake` writes over the name of whoever wrote in, where they gave
   * their address: the name of that address (`madeUpSender`), a first and a
   * last one for a rule that says its field's type, as any name of its run.
   */
  private senderOver(
    { method, nameOfAddress, objectApiName, fieldApiName, fieldType }: AnonymizationRule,
    value: string,
    given: ReadonlyMap<string, unknown>,
  ): string | undefined {
    if (method !== 'fake' || nameOfAddress === undefined) return undefined;
    const made = madeUpSender(given.get(nameOfAddress), this.personaRegistry.addresses);
    if (made === undefined) return undefined;
    return namePartOf(objectApiName, fieldApiName, fieldType) === 'whole'
      ? wholeNameOf(this.personaRegistry.getPersona(made, { wholeName: value }), value)
      : made;
  }

  /** The number whoever opened a case gave, as the record the run copied of them was given it. */
  private theirNumber(
    { method, unique, fieldApiName }: AnonymizationRule,
    held: unknown,
  ): string | undefined {
    if (method !== 'fake' || unique === true || !isNumberOfASender(fieldApiName)) return undefined;
    return this.numbers.of(held);
  }

  /**
   * A value within its field's length and, of a field the org holds unique,
   * no other record's: `[REDACTED]`, a mask's last four characters, a band of
   * years are one value for many, and a digest cut short may be. The first
   * record of a value takes it, each other one made up for it.
   */
  private fittedApart(rule: AnonymizationRule, held: unknown, written: unknown): unknown {
    return fitted(
      rule.unique === true ? this.apart.of(onItsField(rule), held, written) : written,
      rule.fieldLength,
    );
  }

  /**
   * What a field the org requires takes in place of nothing, which costs the
   * whole record: one value a record where the org holds it unique, as the
   * number made up for one is the same for all.
   */
  private madeUp(rule: AnonymizationRule, held: unknown, recordId: string): string | number | null {
    if (rule.unique === true) {
      const own = this.apart.madeUp(onItsField(rule), held);
      if (own !== undefined) return own;
    }
    const token = this.tokenOf(rule.fieldApiName, recordId);
    return madeUpWhereRequired(rule.fieldType ?? 'string', token, rule.fieldLength) ?? null;
  }

  /** A record's own hex digits for a field, keyed: they say nothing of its id. */
  private tokenOf(fieldApiName: string, recordId: string): string {
    return createHmac('sha256', this.hashSalt)
      .update(`fake:${fieldApiName}:${recordId}`)
      .digest('hex');
  }

  /**
   * The made-up address a text takes in place of one it holds: that of the
   * record it is of, when the run met it.
   *
   * @param drawn - What one met for the first time is given.
   */
  addressInText(address: string, drawn: string): string {
    return this.personaRegistry.addresses.of(address, drawn);
  }

  /**
   * What a field takes of a value: the rule's method over the whole of it, but
   * for a field that holds addresses, or several numbers, which takes one for
   * each it holds. A rule that does not say its field's type is a clone's,
   * whose addresses and numbers `ForgeAnonymizer` writes.
   *
   * Whatever the method, an address goes where one was: a digest or a mask in
   * an email field had the record refused, as a token had an email refused for
   * its recipients.
   */
  private writtenOver(
    rule: AnonymizationRule,
    value: string,
    recordId: string,
    names: HeldNames,
  ): unknown {
    const { fieldApiName, fieldType, fieldLength: maxLength, method } = rule;
    const holds = fieldType === undefined ? undefined : contactPointOf(fieldApiName, fieldType);
    const whole = (): unknown => this.applyMethod(rule, value, recordId, names);
    if (holds === undefined || method === 'nullify') return whole();
    if (fieldType?.toLowerCase() === 'email') {
      return this.addressOver(rule, value, recordId, names);
    }
    const inItsLayout = this.inItsLayout(rule, value, holds);
    if (inItsLayout !== undefined) return inItsLayout;
    // One the org holds unique takes a value of its record's, as any other.
    if (rule.unique === true || fieldType?.toLowerCase() === 'phone') return whole();
    if (holds === 'phone') {
      const numbers =
        method === 'fake'
          ? eachNumber(value, (number) => this.numberOver(number), { maxLength })
          : undefined;
      return numbers ?? whole();
    }
    if (!holdsRecipients(fieldApiName) && addressesOf(value).length === 0) return whole();
    const list = eachAddress(value, (one) => this.addressOver(rule, one, recordId, names), {
      maxLength,
      takes: unreachableLength,
    });
    return list === '' ? whole() : list;
  }

  /** The numbers made up over those of a field that holds some, each in the layout of its own. */
  private inItsLayout(
    { method, fieldType, fieldLength, unique }: AnonymizationRule,
    value: string,
    holds: 'email' | 'phone',
  ): string | undefined {
    if (!this.keepsLayouts || method !== 'fake' || holds !== 'phone') return undefined;
    const { numbers } = this.personaRegistry;
    return fieldType?.toLowerCase() === 'phone'
      ? numbers.over(value, fieldLength, unique)
      : numbers.overEach(value, fieldLength);
  }

  /** What takes the place of one address: the same wherever the run meets it (`AddressBook`). */
  private addressOver(
    rule: AnonymizationRule,
    address: string,
    recordId: string,
    names: HeldNames,
  ): string {
    const { addresses } = this.personaRegistry;
    const isOwn = personaPartOf(rule.objectApiName, rule.fieldApiName) === 'email';
    if (rule.method === 'fake' && !isOwn && rule.unique !== true) return addresses.of(address);
    const made = asAddress(String(this.applyMethod(rule, address, recordId, names)));
    if (made === '') return made;
    if (isOwn) return addresses.own(address, recordId, made);
    const given = addresses.of(address, made);
    return rule.unique === true ? made : given;
  }

  /** A number of the range kept for fiction, the same for the same digits. */
  private numberOver(number: string): string {
    const seed = keyedSeed(this.hashSalt, `phone:${digitsOf(number)}`);
    return `${FICTION_PHONE_PREFIX}${String(seed % 10_000).padStart(4, '0')}`;
  }

  /** Apply a single anonymization method to a value. */
  private applyMethod(
    rule: AnonymizationRule,
    value: string,
    recordId: string,
    names: HeldNames,
  ): unknown {
    switch (rule.method) {
      case 'fake':
        return this.applyFake(rule, value, recordId, names);
      case 'mask':
        return this.applyMask(value);
      case 'hash':
        return this.applyHash(value);
      case 'nullify':
        return null;
      case 'redact':
        return '[REDACTED]';
      case 'shuffle':
        return this.applyShuffle(value);
      case 'truncate':
        return this.applyTruncate();
      case 'preserve_format':
        return this.applyPreserveFormat(value);
      case 'age_band':
        return this.applyAgeBand(value);
      case 'generalize':
        return this.applyGeneralize(value, rule.fieldApiName);
      case 'constant':
        return '';
    }
  }

  /**
   * Fake: use PersonaRegistry, match field name to persona property, or the
   * part of the address, or of the person's name, the rule says the field is.
   * Falls back to a token if the field is not mapped — one its type takes:
   * under a domain no address is delivered to for an email field, in the
   * range kept for fiction for a phone field.
   *
   * A token alone is no address: run for real, a custom email field of a
   * contact took `fake_…` and the target refused the record
   * (`INVALID_EMAIL_ADDRESS`). A rule that does not say its field's type —
   * Forge's, which puts each address it writes under `.invalid` itself — gets
   * the token as it was.
   *
   * A field the persona has no value for but whose name says a part of a
   * person's name — a middle name, a `Prenom__c` — takes that part of the
   * persona's (`namePartOf`), or the next name where it holds that one
   * already: the token was read as a name, and written into the texts that
   * name the person. One the org holds unique keeps the token: the names are
   * a hundred, and a second record given one would be refused.
   *
   * A text field shorter than the token takes its digits alone, as many as it
   * holds: cut, `fake_` and the few digits left were soon one value for two
   * records.
   */
  private applyFake(
    rule: AnonymizationRule,
    value: string,
    recordId: string,
    names: HeldNames,
  ): string {
    const { objectApiName, fieldApiName, fieldType, fieldLength, unique } = rule;
    const persona = this.personaRegistry.getPersona(recordId, names);
    const part = rule.addressPart ?? rule.namePart ?? personaPartOf(objectApiName, fieldApiName);
    if (part) {
      return this.personaRegistry.valueOver(persona, part, value);
    }
    // Fallback: a fixed-width token keyed with the salt, so it cannot be
    // matched back to a record id by recomputing it.
    const token = this.tokenOf(fieldApiName, recordId);
    switch (unique === true ? undefined : namePartOf(objectApiName, fieldApiName, fieldType)) {
      case 'first':
        return drawnUnlike(FIRST_NAMES, persona.firstName, value);
      case 'middle':
        return middleNameOf(persona, token, value);
      case 'last':
        return drawnUnlike(LAST_NAMES, persona.lastName, value);
      case 'whole':
        return wholeNameOf(persona, value);
      default:
    }
    switch (fieldType?.toLowerCase()) {
      case 'email':
        return `fake_${token.slice(0, 8)}${NOWHERE}`;
      case 'phone':
        // ARCEP's range for fiction, +33 6 39 98 XX XX: it neither calls nor
        // is called, the range the rest of the product writes.
        return `${FICTION_PHONE_PREFIX}${String(parseInt(token.slice(0, 8), 16) % 10_000).padStart(4, '0')}`;
      default:
        return fieldLength !== undefined && fieldLength < FAKE_TOKEN_LENGTH
          ? token.slice(0, fieldLength)
          : `fake_${token.slice(0, 8)}`;
    }
  }

  /**
   * Mask: show last 4 characters, replace the rest with asterisks.
   * Short values (<=4 chars) are fully masked.
   */
  private applyMask(value: string): string {
    const chars = [...value];
    if (chars.length <= 4) {
      return '*'.repeat(chars.length);
    }
    return '*'.repeat(chars.length - 4) + chars.slice(-4).join('');
  }

  /**
   * Hash: keyed HMAC-SHA256 over the value, truncated to 32 hex chars.
   *
   * Keyed rather than a bare digest because the inputs are low-entropy PII —
   * an unkeyed hash of an email or a phone number is recovered by enumeration.
   * The same holds for every value invented from the original: a replacement
   * that is a public function of the original can be checked against a list
   * of candidates, so persona picks and format-preserving output are keyed too.
   */
  private applyHash(value: string): string {
    return createHmac('sha256', this.hashSalt).update(value).digest('hex').slice(0, 32);
  }

  /**
   * Shuffle: randomize character order, keyed by the instance salt.
   *
   * The seed is the salt rather than the value: a permutation derived from the
   * value alone is one anybody can recompute from the anonymized output and run
   * backwards.
   */
  private applyShuffle(value: string): string {
    return keyedShuffle(value, this.hashSalt);
  }

  /**
   * Truncate: keep the last N characters — and N is 0 here.
   *
   * The opening characters of a name, an email local part or a record id are
   * the identifying ones — halving "Alexander" leaves "Alex" standing — so a
   * kept prefix is not anonymization. A suffix discloses far less, but autopilot
   * rules carry no per-rule config, so there is no N to honour here and the safe
   * default applies: keep nothing.
   */
  private applyTruncate(): string {
    return '';
  }

  /**
   * Preserve format: replace characters with same-type characters.
   * Digits become random digits, letters become random letters.
   * Keeps separators (spaces, dashes, dots, etc.) intact.
   *
   * The sequence is seeded with the salt: seeded from the value alone, a phone
   * number or a national id is confirmed by running candidates through it.
   *
   * A letter or a digit of any script is replaced, by one from A to Z or 0 to
   * 9: read as those alone, a name in Cyrillic was written as it was. Drawn
   * again while it is the value, as one of a letter or two now and then is.
   */
  private applyPreserveFormat(value: string): string {
    let seed = keyedSeed(this.hashSalt, `preserve_format:${value}`);
    // An accent written as a mark of its own goes with the letter it is on.
    const read = [...value.replace(/(\p{L})\p{M}+/gu, '$1')];
    const draw = (): string =>
      read
        .map((ch) => {
          seed = (seed * 1664525 + 1013904223) & 0x7fffffff;
          if (/\p{N}/u.test(ch)) {
            return String(seed % 10);
          }
          if (/\p{Lu}/u.test(ch)) {
            return String.fromCharCode(65 + (seed % 26));
          }
          if (/\p{L}/u.test(ch)) {
            return String.fromCharCode(97 + (seed % 26));
          }
          return ch;
        })
        .join('');
    let drawn = draw();
    while (holdsLetterOrDigit(value) && readsAs(drawn, value)) drawn = draw();
    return drawn;
  }

  /**
   * Age band: parse a date and return a decade range like "1980-1989".
   * Falls back to "Unknown" if the date cannot be parsed.
   */
  private applyAgeBand(value: string): string {
    const date = new Date(value);
    if (isNaN(date.getTime())) {
      return 'Unknown';
    }
    const year = date.getFullYear();
    const decadeStart = Math.floor(year / 10) * 10;
    return `${decadeStart}-${decadeStart + 9}`;
  }

  /**
   * Generalize: reduce specificity of data.
   * - Email: keep only domain (user@domain -> ***@domain)
   * - Phone-like: keep country code, mask rest
   * - Location fields: return first word (city-level)
   * - Default: return first word or truncate
   */
  private applyGeneralize(value: string, fieldApiName: string): string {
    // Email pattern
    if (value.includes('@')) {
      const parts = value.split('@');
      return `***@${parts[parts.length - 1]}`;
    }

    // Phone-like: starts with + or contains mostly digits
    const digitCount = (value.match(/\p{Nd}/gu) ?? []).length;
    if (value.startsWith('+') || digitCount > value.length / 2) {
      return value.slice(0, Math.min(3, value.length)) + '-***';
    }

    // Location fields: return just first word
    const lowerField = fieldApiName.toLowerCase();
    if (
      lowerField.includes('street') ||
      lowerField.includes('address') ||
      lowerField.includes('city') ||
      lowerField.includes('state')
    ) {
      return wordsOf(value)[0] ?? value;
    }

    // Default: first word or truncated; one letter alone is the whole value.
    const words = wordsOf(value);
    if (words.length > 1) {
      return `${words[0]} ...`;
    }
    const chars = [...value];
    return chars.length < 2 ? '*' : chars.slice(0, Math.ceil(chars.length / 2)).join('');
  }
}

/**
 * Which part of a person's name a field holds, read for the method `fake`:
 * the names of a persona go in the fields the platform names and in those an
 * admin named after a person's. A token there — `fake_1a2b3c4d` as a middle
 * name — was then written into every one-line text that named the person.
 *
 * Pure: names in, a part out.
 */

import { halfOfAName } from '../../core/precheck/fieldsReadTogether.js';
import { apiNameWords } from '../../core/precheck/PIIDetector.js';
import { namesAParty, namesSomeoneWhole } from '../dataops/everyPersonalField.js';
import { WHICH_FIRST_NAME } from '../dataops/firstNameFields.js';

/** A part of a person's name, or the whole of it. */
export type NamePart = 'first' | 'middle' | 'last' | 'whole';

/** The types a name is written in. */
const TEXT_TYPES: ReadonlySet<string> = new Set(['string', 'textarea', 'encryptedstring']);

/*
 * The parts of a name, in the words of an API name: the languages the
 * detector reads a person's name in (`isPersonNameField`).
 */

const FIRST_NAME =
  /(?:\b(?:first|given) ?names?|prenoms?|prenomes?|vornamen?|(?:voor|roep)na(?:am|men)|\bprimer ?nombre|\bnombre ?de ?pila|\bprimeiro ?nome)\b/;

/** A second first name is what French, German, Spanish and Portuguese forms call a middle name. */
const MIDDLE_NAME =
  /\bmiddle ?names?\b|\b(?:second|deuxieme) ?prenoms?\b|\bzweiter ?vornamen?\b|\bsegundo ?(?:nombre|nome)\b|\bnome ?do ?meio\b/;

const LAST_NAME = new RegExp(
  '(?:\\b(?:last|maiden) ?names?|surnames?|nom ?de ?(?:famille|naissance)|nachnamen?|' +
    'apellidos?|sobrenomes?|(?:ultimo ?|\\b)nome(?: ?de ?familia)|\\bultimo ?nome|cognom[ei]|' +
    '(?:familien|geburts|zu)namen?|(?:achter|familie|geboorte)na(?:am|men))\\b',
);

/** "Name" alone beside a first or a last name says the other: "Nom Prénom", "Nombre y apellidos". */
const NAME_ALONE = /\b(?:name|nom|nombres?|nome|naam)\b/;

/**
 * What is made from a name, or finds a record by one, and is none: a code, a
 * key, an id, an initial, how a name sounds. A made-up name there, one of a
 * hundred, gave two records one key.
 */
const MADE_OF_A_NAME = /\b(?:codes?|keys?|cles?|ids?|initial(?:e?s|e)?|soundex)\b/;

/** Whose a name may be under one of those words: a key contact's is a name. */
const KEY_CONTACT = /\b(?:key|initial) (?=(?:contacts?|customers?|clients?|accounts?)\b)/g;

/** What says, after a part of a name, whose it is: "prénom du conjoint", "first name of the child". */
const LINKS: ReadonlySet<string> = new Set(
  'of for du de des d la l del do da der dem den van'.split(' '),
);

/** What else may follow a part of a name and leave it one: which it is, whose, how it is written. */
const MAY_FOLLOW: ReadonlySet<string> = new Set([
  ...WHICH_FIRST_NAME,
  ...(
    'official old new text txt primary secondary ' +
    'spouse conjoint conjointe customer client kunde klant contact applicant ' +
    'cliente contacto contato contatto conyuge conjuge coniuge paterno materno'
  ).split(' '),
]);

/**
 * Whether a field's words hold a part of a name and end on it, but for what
 * leaves it one: a "first name changed by" holds whoever changed it.
 */
function endsOn(part: RegExp, words: string): boolean {
  const found = part.exec(words);
  if (!found) return false;
  const after = words
    .slice(found.index + found[0].length)
    .split(' ')
    .filter((word) => word !== '');
  return (
    LINKS.has(after[0] ?? '') || after.every((word) => MAY_FOLLOW.has(word) || /^\d+$/.test(word))
  );
}

/** Whether a field's words hold a first and a last name, in either order. */
function holdsBoth(words: string): boolean {
  if (/\bfirst and last ?names?\b/.test(words)) return true;
  return [FIRST_NAME, LAST_NAME].some((part) => {
    if (!part.test(words)) return false;
    const rest = words.replace(part, ' ');
    return NAME_ALONE.test(rest) || (part === FIRST_NAME && LAST_NAME.test(rest));
  });
}

/**
 * The part of a person's name a field a rule covers holds, or `undefined`
 * where its name says none, or says something made of one: the field keeps a
 * token, distinct per record.
 *
 * A first name is read before a whole one, whoever it is of: an emergency
 * contact's first name took a first and a last one.
 *
 * "Nom" alone is a record's own name as often as a person's, and so are
 * "Nombre", "Nome", "Name" and "Naam": a rule on `Nom__c` says its label, the
 * org's classification or the `Prenom__c` beside it took it for one. It is
 * read then as the half of a name its language gives it ({@link halfOfAName}).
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
  const words = apiNameWords(fieldApiName).join(' ').replace(KEY_CONTACT, '');
  if (MADE_OF_A_NAME.test(words)) return undefined;
  if (holdsBoth(words)) return 'whole';
  if (endsOn(MIDDLE_NAME, words)) return 'middle';
  if (endsOn(FIRST_NAME, words)) return 'first';
  if (endsOn(LAST_NAME, words)) return 'last';
  // A first name with a word unknown after it may be a whole name, or none.
  if (FIRST_NAME.test(words)) return undefined;
  return namesSomeoneWhole(objectApiName, fieldApiName) || namesAParty(fieldApiName)
    ? 'whole'
    : halfOfAName(fieldApiName);
}

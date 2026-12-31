/**
 * Whether a field holds a first name, a middle name, or another first name of
 * the same person, by its API name: a person's name is looked for in a text
 * otherwise than their first name is, and drawn otherwise.
 *
 * Pure: an API name in, a yes or a no out. It imports nothing but what keeps an
 * answer, which imports nothing itself: the modules a text is read by reach
 * Autopilot's, which reads a list of it as it loads.
 */

import { onceOfEachName } from './readOnce.js';

/**
 * The words of a field's API name that say it holds a first name, as the
 * personal data detector reads a person's name: a first name, a given name, a
 * "prénom", a "Vorname", a "voornaam", a "nombre de pila" — `FirstName`,
 * `First_Name__c`, `CustomerFirstName__c`. A "nombre" or a "nome" by itself is
 * one of a field known for a person's, beside their last name.
 * Their plural's letter is taken with them only where it ends the word
 * ({@link pluralOf}): "Vornamen" took the N of `VornameName__c`, and the
 * field was read as a first name; what follows is read for a name.
 */
const FIRST_NAME_WORDS =
  /(first[\s_]?name|given[\s_]?name|prenome(?!\p{Ll})|pr[eé_]nom|vorname|(?:voor|roep)na(?:am|men)|primer[\s_]?nombre|nombre[\s_]?de[\s_]?pila|primeiro[\s_]?nome|^(?:nombres?|nome|mei)$)([sn]?)/giu;

/** The words of a field's API name that say it holds a middle name: `MiddleName`, `Middle_Name__c`. */
const MIDDLE_NAME_WORDS = /(middle[\s_]?name)(s?)/giu;

/**
 * Whether the letter after a word of a first name is its plural's — an S
 * after a first name, a given name or a prénom, an N after a Vorname —:
 * written in the word's case and ending it — `Prenoms`, `FirstNames`,
 * `Vornamen`, `PRENOMS` —, never the first letter of another word —
 * `VornameName__c`, `PrenomN__c` — nor a letter alone.
 *
 * @param word - The word of a first name, as written.
 * @param letter - The letter after it, if any.
 * @param after - What follows the letter.
 */
function pluralOf(word: string, letter: string, after: string): boolean {
  if (letter === '') return false;
  const expected = /^vorname$/i.test(word) ? 'n' : 's';
  if (letter.toLowerCase() !== expected) return false;
  const last = word.charAt(word.length - 1);
  const inItsCase =
    letter === letter.toLowerCase() ? last === last.toLowerCase() : word === word.toUpperCase();
  return inItsCase && !/^\p{Ll}/u.test(after);
}

/**
 * The words a field's API name may say beside those of a first name and
 * still hold one, in lower case: a role, an ordinal —
 * `Customer_First_Name__c`, `Kunde_Vorname__c`, `First_Applicant_First_Name__c`.
 * A letter alone is none: N says a nom or a Nachname, S a surname, and
 * `Prenom_N__c` kept a last name in the text. Any other word may say a name: a list of the words that do
 * is never whole, and "Patronyme", "LN" or "Alias" beside a prénom left a
 * last name of one word to the rule of a first name, which kept it in the
 * text. A number, a namespace and the suffix of a custom field say nothing.
 */
const NO_NAME_WORDS: ReadonlySet<string> = new Set([
  'customer',
  'client',
  'kunde',
  'klant',
  'conjoint',
  'contact',
  'applicant',
  'primary',
  'secondary',
  // An ordinal: what "first" said in "first name" is taken out with it.
  'first',
  'second',
]);

/**
 * The words that say which first name of the same person a field holds, in
 * lower case: `Preferred_First_Name__c`, `Prenom_d_usage__c`,
 * `Legal_First_Name__c`, `FirstNameLocal`. The person may be named by any of them.
 * One list for what a text is read by and for what a made-up name is drawn as
 * (`namePartOf`).
 */
export const WHICH_FIRST_NAME: ReadonlySet<string> = new Set([
  'preferred',
  'legal',
  'usual',
  'usuel',
  'usuels',
  'usage',
  'd',
  'given',
  'local',
  'informal',
]);

/**
 * Whether a field holds a first name, by its API name: one of the words of a
 * first name ({@link FIRST_NAME_WORDS}), and, those taken out with the
 * field's namespace and suffix, only words known to say no name
 * ({@link NO_NAME_WORDS}, {@link WHICH_FIRST_NAME}). In doubt, no: a value of such a field is looked
 * for alone in a short text, as in 1.90.0, and a first name of it that is a
 * common word takes "Dean of Students" for the record's again. Sync draws a
 * first name for a person's name in a field that is one, a last name for any
 * other (`syncTreatmentOf`), and reads more words so.
 *
 * @param apiName - The field's API name.
 * @param alsoNoName - Words that say no name either, in lower case. None is
 *   given to read a text: a first name of its field standing alone would stay
 *   in it.
 */
export function isFirstNameField(apiName: string, alsoNoName?: ReadonlySet<string>): boolean {
  return alsoNoName
    ? holdsOnly(apiName, FIRST_NAME_WORDS, alsoNoName)
    : holdsAFirstNameAlone(apiName);
}

const holdsAFirstNameAlone = onceOfEachName((apiName) => holdsOnly(apiName, FIRST_NAME_WORDS));

/**
 * Whether a field's API name says a first name at all, whatever stands beside
 * — whose it is, which one —: what a made-up value is drawn as. Never what a
 * text is read by ({@link isFirstNameField}), which any other word may turn
 * into a whole name.
 *
 * @param apiName - The field's API name.
 */
export function saysFirstName(apiName: string): boolean {
  return bareOf(apiName).search(FIRST_NAME_WORDS) >= 0;
}

/** Whether a first name field holds another first name of its person than their plain one ({@link WHICH_FIRST_NAME}). */
export function isOtherFirstNameField(apiName: string): boolean {
  return (
    isFirstNameField(apiName) &&
    wordsBeside(apiName, FIRST_NAME_WORDS)?.some((word) => WHICH_FIRST_NAME.has(word)) === true
  );
}

/** Whether a field holds a middle name and nothing else, by its API name: `MiddleName`, `Middle_Name__c`. */
export const isMiddleNameField = onceOfEachName((apiName) => holdsOnly(apiName, MIDDLE_NAME_WORDS));

/** Whether a field's API name says, by one of `words`, what it holds, and no other name beside ({@link NO_NAME_WORDS}). */
function holdsOnly(apiName: string, words: RegExp, alsoNoName?: ReadonlySet<string>): boolean {
  return (
    wordsBeside(apiName, words)?.every(
      (word) =>
        NO_NAME_WORDS.has(word) || WHICH_FIRST_NAME.has(word) || alsoNoName?.has(word) === true,
    ) === true
  );
}

/** An API name without its namespace and its suffix. */
function bareOf(apiName: string): string {
  return apiName.replace(/__(?:c|pc)$/i, '').replace(/^[A-Za-z0-9]+__/, '');
}

/** What a field's API name says beside one of `words`, word by word in lower case; undefined where it says none of them. */
function wordsBeside(apiName: string, words: RegExp): string[] | undefined {
  const bare = bareOf(apiName);
  const rest = bare.replace(words, (all: string, word: string, letter: string, at: number) =>
    pluralOf(word, letter, bare.slice(at + all.length)) ? ' ' : ` ${letter}`,
  );
  if (rest === bare) return undefined;
  return rest
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .split(/[^\p{L}]+/u)
    .filter((word) => word !== '')
    .map((word) => word.toLowerCase());
}

/** The words of a field's API name that say it holds a last name: `LastName`, `Nachname__c`, `Nom_c`. */
const LAST_NAME =
  /^(?:\w+?__)?(?:last_?name|sur_?name|family_?name|nachname|familienname|nom|achternaam|familienaam|naam|apellidos?|sobrenome|cognome|sei)(?:__p?c)?$/i;

/** Whether a field holds a last name and nothing else, by its API name. */
export function isLastNameField(apiName: string): boolean {
  return LAST_NAME.test(apiName);
}

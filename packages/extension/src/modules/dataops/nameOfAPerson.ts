/**
 * Whether a name one field holds whole is a person's, and which of its words
 * is their last name: "Jean Young-Durand" in the web name of a case, "Zoé
 * Bell" in the assistant of a contact. The texts of that record are about them
 * as they are about a contact it points at, and are read for each of the two
 * alone. "Microsoft Teams" and "Help Desk" are typed in the same field, and a
 * text about the message says them for what they are.
 *
 * A first name people bear says a person, and so does one that is no word a
 * sentence says: "Torvald Lindqvist", "Zyra Young". Beside an initial or a
 * short one, "J. Long", "Ed White", and beside a word, "Green Lindqvist", the
 * last name is looked for alone, and neither where both are words. What holds a word a service or a tool is
 * called by is no one: its name is still looked for whole, and after a
 * civility.
 *
 * Pure: folded words in, what they say out.
 */

import { isAParticle, isNoOnesName, readsAs } from './commonLastNames.js';
import { isAVerbToo, isBeforeAVerb } from './commonWordNames.js';
import { isAFirstName } from './firstNamesKnown.js';
import { isNoOneInJapanese } from './japaneseNames.js';
import { isAWordOfNobody } from './senderNames.js';

/**
 * What a name says of its person: `both` of its names, each to be looked for
 * alone; the two the other way round, `turned`, "LINDQVIST Marie"; or the
 * `last` one alone, beside an initial or a word.
 */
export type SaysAPerson = 'both' | 'turned' | 'last';

/** Whether people bear a word for a first name, one a sentence says as a verb among them: "Will", "Hope". */
const isBorne = (word: string): boolean =>
  isAFirstName(word) || isAVerbToo(word) || isBeforeAVerb(word);

/** First names of two letters, too short for a text to be read for them. */
const SHORT_FIRST_NAMES: ReadonlySet<string> = new Set('al bo cy di ed jo lu mo ty vi'.split(' '));

/** Whether a word is one no person is called by, a service, a tool or a company. */
const isNoOneBy = (word: string): boolean => isAWordOfNobody(word) || isNoOneInJapanese(word);

/** What a company, a place or a contact no one named is called by, beside words that are no one's: "Acme Industries". */
const NO_PERSON: ReadonlySet<string> = new Set(
  (
    'industries industrie industrial group groupe grupo gruppe gruppo holding holdings freres fils ' +
    'bros sons associates associes associados partners consulting conseil solutions systems systeme ' +
    'technologies technology logistics logistique transports trading international enterprises ' +
    'enterprise entreprise entreprises etablissements ets societe compagnie company corporation ' +
    'foundation fondation stiftung verein verband zentrum institut institute residence residences ' +
    'immeuble tower towers centre center plaza parc park zone site plant usine factory fabrik halle ' +
    'hall depot magasins stores studios labs caller visitor visiteur besucher applicant bewerber ' +
    'patient tenant locataire mieter'
  ).split(' '),
);

/**
 * Whether what a last name field holds, its first name empty, is a person's
 * whole name: "Edgar Quillon". A first name people bear says so, on either
 * side; or two words that say nothing else, "Zelmira Quorvath". "Le Goff" and
 * "Van der Berg" are a last name, and "Rose Garden" is a place as often.
 *
 * @param firsts - The words before the first space, folded.
 * @param lasts - Those after it.
 */
export function isSomeoneTypedWhole(firsts: readonly string[], lasts: readonly string[]): boolean {
  const words = [...firsts, ...lasts];
  if (isAParticle(firsts[0]!) || words.some((word) => NO_PERSON.has(word))) return false;
  if (saysAPerson(firsts, lasts) === undefined) return false;
  // Two words of a sentence, and none that joins them as "Jean de la Tour" has it.
  if (words.every((word) => !isAParticle(word) && readsAs(word) !== 'name')) return false;
  return firsts.some(isAFirstName) || isAFirstName(lasts.at(-1)!) || areNoWords(words);
}

/** Whether none of the words of a name is one a sentence says, a particle aside. */
const areNoWords = (words: readonly string[]): boolean =>
  words.every((word) => isAParticle(word) || readsAs(word) === 'name');

/**
 * Whom a name says, by its two parts as it is split; undefined for no one.
 *
 * @param firsts - The words of its first name, folded.
 * @param lasts - Those of its last name.
 */
export function saysAPerson(
  firsts: readonly string[],
  lasts: readonly string[],
): SaysAPerson | undefined {
  if (isNoOnesName(lasts) || [...firsts, ...lasts].some(isNoOneBy)) return undefined;
  if (firsts.some(isBorne)) return 'both';
  if (lasts.length === 1 && isAFirstName(lasts[0])) return 'turned';
  if (areNoWords(firsts)) return 'both';
  const isShort = firsts.every((word) => word.length === 1 || SHORT_FIRST_NAMES.has(word));
  return isShort || areNoWords(lasts) ? 'last' : undefined;
}

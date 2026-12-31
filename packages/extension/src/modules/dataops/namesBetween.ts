/**
 * What a text writes between the first and the last name of someone, and that
 * their record does not hold: a nickname in quotes or in brackets, `Robert
 * "Bob" Kesselring`, a middle name nobody recorded, "Robert John Kesselring",
 * more than one initial, a patronymic, "Владимир Иванович Зуев", a particle,
 * "Robert von Kesselring", and the first half of a last name of two, "Robert
 * Hahn-Kesselring".
 *
 * The two names of someone the run holds are there, in their order: what is
 * between them says who they are too, and goes with them. What joins two
 * people does not, "ROBERT AND KESSELRING", nor a word of a sentence, "Robert
 * called Kesselring". Where the names are words as well, "May" and "Price",
 * what stands between them is to be a name people have: "May Special Price" is
 * for someone to read again.
 *
 * Pure: the words of a text in, where the last name may start out.
 */

import { isAFirstName } from './firstNamesKnown.js';
import {
  isALabel,
  isAParticle,
  isAWordOfWork,
  isOfTheCalendar,
  readsAs,
} from './commonLastNames.js';
import { joinsAList } from './commonWordNames.js';
import type { WordsRead } from './labelledNames.js';

/** The words of a text, and what stands between two of them. */
export interface WordsBetween extends WordsRead {
  /** How a word is joined to the next one, as names are. */
  joinAfter: (at: number) => string | undefined;
  isCapital: (at: number) => boolean;
  isInitial: (at: number) => boolean;
}

/**
 * When what stands between two names says they are one person's: always;
 * where both are names, and no word of a sentence as well; or never, for
 * someone to read again.
 */
export type SaysOne = 'always' | 'of names' | 'never';

/** Where a last name may start past what stands before it. */
export interface LastNamePast {
  last: number;
  says: SaysOne;
}

/** The most parts there may be between the two, and the most words of a nickname. */
const PARTS = 3;
const WORDS_OF_A_NICKNAME = 3;

/** What opens a nickname right after a first name, and what closes it before the next word. */
const OPENS =
  /^[^\S\r\n]*(?:["\u201c-\u201e\u00ab\u2039([]|(?<=\s)['\u2018\u2019\u201a]{1,2})[^\S\r\n]*$/;
const CLOSES =
  /^[^\S\r\n]*(?:["\u201c-\u201f\u00bb\u203a)\]]|['\u2018\u2019]{1,2}(?=\s))[^\S\r\n]*$/;

/** The end of a patronymic, its accents off: "Иванович", "Ильич", "Кузьминична", "Ivanovna". */
const OF_A_FATHER =
  /^\p{L}{2,}(?:[оеи]вич|ьич|овна|евна|[иі]вна|инична)$|^(?:кузьм|фом|лук|никит|сав|фок)(?:ич|ична)$/u;
const OF_A_FATHER_IN_LATIN = /^[a-z]{2,}(?:[oe]v[iy]ch|yich|[oeiy]vna|inichna)$/;

/** Whether a word, folded, is the name of someone's father as Russian and Ukrainian add it to a first name. */
export const isAPatronymic = (word: string): boolean => OF_A_FATHER.test(word);

/** What a word between the two names says of them; undefined where no name goes on past it. */
function saysThere(read: WordsBetween, at: number): SaysOne | undefined {
  const word = read.words[at];
  if (word.length === 1) return read.isInitial(at) ? 'always' : undefined;
  if (joinsAList(word)) return undefined;
  if (isAPatronymic(word) || OF_A_FATHER_IN_LATIN.test(word)) return 'always';
  if (isAParticle(word)) return 'of names';
  const isAName = readsAs(word) === 'name';
  const isOfTheText = isAWordOfWork(word) || isALabel(word) || isOfTheCalendar(word);
  // The first half of a last name of two, a word as often: "Robert Hahn-Kesselring".
  const isAHalf = read.isCapital(at) && read.joinAfter(at) === 'hyphen';
  if (isAHalf && !isOfTheText && !isAFirstName(word)) return 'of names';
  // "robert john kesselring", in haste, and never "robert will kesselring".
  if (!read.isCapital(at)) return isAName && isAFirstName(word) ? 'of names' : undefined;
  if (isAFirstName(word)) return 'always';
  // "ROBERT CALLED KESSELRING": in capitals, any word of the sentence has one.
  const isWritten = /\p{Ll}/u.test(read.plain.slice(read.starts[at], read.ends[at]));
  return isAName && isWritten && !isOfTheText ? 'of names' : 'never';
}

const SAYS_LESS: readonly SaysOne[] = ['always', 'of names', 'never'];
const lessOf = (one: SaysOne, other: SaysOne): SaysOne =>
  SAYS_LESS[Math.max(SAYS_LESS.indexOf(one), SAYS_LESS.indexOf(other))];

/** Where a nickname that opens right after a word ends, the word past it; undefined for none. */
function pastANickname(read: WordsBetween, at: number): number | undefined {
  const { length } = read.words;
  const between = (word: number): string =>
    read.plain.slice(read.ends[word], read.starts[word + 1]);
  if (at + 2 >= length || !OPENS.test(between(at))) return undefined;
  for (let end = at + 1; end <= at + WORDS_OF_A_NICKNAME && end + 1 < length; end++) {
    if (CLOSES.test(between(end))) return end + 1;
    const join = read.joinAfter(end);
    if (join === undefined || join === 'comma') return undefined;
  }
  return undefined;
}

/**
 * Where the last name of someone may start, past what stands between it and
 * their first name; none where it is right after it.
 *
 * @param from - The word past their first name.
 */
export function lastNamesPast(read: WordsBetween, from: number): LastNamePast[] {
  const found: LastNamePast[] = [];
  const { length } = read.words;
  const isOnItsLine = (at: number): boolean =>
    read.joinAfter(at) === 'space' &&
    !/[\r\n]/.test(read.plain.slice(read.ends[at], read.starts[at + 1]));
  let at = from;
  let says: SaysOne = 'always';
  let isPast = isOnItsLine(from - 1);
  // "Marie Martin de Marie Dupont" is one name, then another: after a particle comes the last name.
  let isParticled = false;
  for (let part = 0; part < PARTS; part++) {
    const past = pastANickname(read, at - 1);
    if (past !== undefined) {
      says = lessOf(says, isAFirstName(read.words[at]) ? 'always' : 'of names');
      at = past;
    } else {
      if (!isPast) return found;
      for (let isJoined = true; isJoined; at++) {
        const there = at + 1 < length ? saysThere(read, at) : undefined;
        const isOne = there !== undefined && isAParticle(read.words[at]);
        if (there === undefined || (isParticled && !isOne)) return found;
        isParticled = isOne;
        says = lessOf(says, there);
        isJoined = read.joinAfter(at) === 'hyphen';
        // "Robert Hahn-Kesselring", and the first half of "Jean-Paul".
        if (isJoined && read.isCapital(at))
          found.push({ last: at + 1, says: lessOf(says, 'of names') });
      }
      if (!isOnItsLine(at - 1)) {
        // A nickname after a middle name: `Robert John "Bob" Kesselring`.
        isPast = false;
        continue;
      }
    }
    isPast = true;
    found.push({ last: at, says });
  }
  return found;
}

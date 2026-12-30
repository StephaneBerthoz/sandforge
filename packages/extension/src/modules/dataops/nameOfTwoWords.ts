/**
 * What a first and a last name say where they stand together in a text and are
 * two ordinary words as well: "the waters rose" names no Rose Waters, "the
 * summer rains are late" no Summer Rains.
 *
 * The pairs of `commonWordNames.ts` are words first: without their capitals
 * they are left, unless a word beside them says someone. Those here are
 * someone's name as often, and a text typed in haste writes it in lower case,
 * "Quote for rose waters": they are the name, unless what stands beside them
 * says the words:
 *
 * - what rose, last name first: after "the", "the waters rose"; or before what
 *   goes on after the verb, "When waters rose in May", in a text that writes
 *   its capitals. One without any gives a name none either: "waters rose" is
 *   the name there, but after "the";
 * - what someone does to a thing: "when rose waters the garden";
 * - what a thing is said with: "the summer rains are late", "bottles of rose
 *   waters".
 *
 * A word that says someone goes before all of these, "the rose waters file",
 * and so does what marks a last name put first, "WATERS rose", "waters, rose".
 *
 * Of a text about the person themselves nothing is asked here: the two words
 * are their name there, however they are written.
 *
 * Pure: a text and where the two words stand in it, a yes or a no out.
 */

import { isSaidOfSomeone, isSomeoneThere, isWhatSomeoneHas } from './besideAWordName.js';
import { isAWordOfAnotherLanguage } from './commonWordNames.js';
import { BESIDE_REACH, folded, isSomeone } from './firstNameAlone.js';

const setOf = (words: string): ReadonlySet<string> => new Set(words.trim().split(/\s+/));

/** Words, whatever their case, none within another, right before a name or right after it. */
const wordsBefore = (list: string): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{M}])(?:${list})\\s+$`, 'iu');
const wordsAfter = (list: string): string => `^\\s+(?:${list})(?![\\p{L}\\p{M}])`;

/** Last names that are a verb after a first name: "Rose waters the garden" names no Rose Waters. */
const ALSO_A_VERB_AFTER = setOf(`
  waters banks marks parks brooks fields stokes rains flowers powers mills hands means wells
  burns combs hooks staples stocks speaks works walls grounds sails rides boots keys`);

/** Flowers, then places and seasons, and what each is said with: "rose waters", "river banks". */
const FLOWER = setOf('rose lily daisy violet olive');
const OF_A_FLOWER = setOf('waters fields');
const PLACE = setOf(`
  crystal misty stormy sunny sandy ocean river forest rock stone clay cliff glen summer autumn`);
const OF_A_PLACE = setOf('waters rains fields walls grounds banks');

/** The one first name that says what a thing did, and the last names a sentence says it of with no "the". */
const ROSE = 'rose';
const WHAT_ROSE = setOf(`
  waters banks fields flowers powers mills hands walls grounds stocks sails keys marks rains`);

/** What stands before a thing, and before no full name. */
const THE = wordsBefore('the|these|those|its|their');

/** What ends "the waters rose", or goes on after it: "by 3 cm", "again". */
const AFTER_IT_ROSE = new RegExp(
  `^\\s*(?:$|[.,;:!?)\\]\u2013\u2014-])|${wordsAfter(
    'by|to|in|on|at|over|above|past|up|from|during|after|before|until|as|and|but|again|so|too|' +
      'higher|fast|quickly|slowly|rapidly|sharply|suddenly|steadily|slightly|overnight|' +
      'yesterday|today|last|this',
  )}`,
  'iu',
);

/** What ends "the summer rains", or goes on after it. */
const AFTER_A_THING = new RegExp(
  `^\\s*(?:$|[.,;:!?)])|${wordsAfter(
    'of|are|were|in|on|at|and|or|that|which|from|for|to|along|near|around|behind|during|after|before',
  )}`,
  'iu',
);

/** What a thing is measured or smelt in, and where a place or a season is: "after summer rains". */
const AMOUNT_OF = wordsBefore(
  '(?:bottles?|lit(?:re|er)s?|drops?|scents?|smells?|fragrances?|acres|miles|metres|meters)\\s+of',
);
const AROUND_A_PLACE = wordsBefore(
  'after|before|during|in|under|over|against|behind|near|along|between|through|into|across',
);

/** After what "rose waters the garden" says it: "told rose waters the date" and "said rose waters the manager" do not. */
const WHEN = wordsBefore('when|whenever|while|because|if');
const DONE_TO = new RegExp(wordsAfter('the|his|her|its|their|my|our|your|them|it|every|all'), 'iu');

/** Where a sentence starts, whose first word takes a capital from its place. */
const STARTS = /(?:^|[.!?:;\r\n\u2022-])\s*$/;

/** What a form or a list puts before someone, "Contact: rose waters", and whom a thing is for or from. */
const LABEL =
  /(?<![\p{L}\p{M}])(?:contact|client|customer|caller|name|nom|nombre|nome|from|to|cc|attn|attendees?|appelant|demandeur|interlocuteur)\s*:\s*$/iu;
const FOR = wordsBefore('for|to|from|by|about');

/** What goes on after a thing or a verb all the same: "according to Paul parks are closed". */
const GOES_ON = new RegExp(wordsAfter('are|were|the'), 'iu');

/** What one person is or does, and no "waters": "rose waters is on holiday". */
const IS_OR_HAS = new RegExp(wordsAfter('is|was|has|does|wants|needs|complained|agreed'), 'iu');

/** Alone on their line, as a signature is; or right before a phone number or an email address. */
const LINE_BEFORE = /(?:^|[\r\n])[^\S\r\n]*$/;
const LINE_AFTER = /^[^\S\r\n]*(?:$|[\r\n])/;
const REACHED_AT = /^[\s,:(<-]*(?:\+?\d(?:[\s.-]?\d){7,}|[^\s@<>(),]+@)/u;

/** "With" says how as often as whom: "a house with stone walls". */
const WITH = wordsBefore('with');

const WORD_BEFORE = /([\p{L}\p{M}]+)\s+$/u;
const WORD_AFTER = /^(?:['\u2019]s?)?\s+([\p{L}\p{M}]+)/u;

/** Two words of a text that are a first and a last name, in either order. */
export interface TwoWords {
  /** The text, its spaces and hyphens written as such (`withPlainSeparators`), and where the two stand in it. */
  text: string;
  start: number;
  end: number;
  /** The first name and the last one, each one word without its case nor its accents. */
  first: string;
  last: string;
  /** Whether the last name stands first. */
  isTurned: boolean;
  /** Whether the text writes capitals ({@link writesCapitals}), asked only where it tells. */
  hasCapitals: () => boolean;
}

/** Whether a text writes a word with its capital, "Vu", and no acronym nor "I" alone: it gives a name its own. */
export const writesCapitals = (text: string): boolean => /\p{Lu}\p{M}*\p{Ll}/u.test(text);

/** What stands on each side of the two words. */
const beside = ({ text, start, end }: TwoWords): [before: string, after: string] => [
  text.slice(Math.max(0, start - BESIDE_REACH), start),
  text.slice(end, end + BESIDE_REACH),
];

/** Whether a last name, so written, is a verb after a first name: "Paul parks". */
export function isAVerbAfter(last: string): boolean {
  return ALSO_A_VERB_AFTER.has(last);
}

/** Whether "the" stands before the two words, and says the first of them is a thing: "the rains may flood it". */
export function isAfterThe(two: TwoWords): boolean {
  return THE.test(beside(two)[0]);
}

/**
 * Whether what stands beside two such words says someone: they are called, met
 * or do something, "Vu avec rose waters", "Rose waters a appelé"; a label, a
 * phone number or "for" is beside them; or a word of a language that says
 * neither of the two.
 */
export function isSomeoneOfTwoWords(two: TwoWords): boolean {
  const { text, start, end } = two;
  const [before, after] = beside(two);
  if (isSomeoneThere(text, start, end) || isSaidOfSomeone(before)) return true;
  if (!WITH.test(before) && isSomeone(before, after)) return true;
  if (LABEL.test(before) || (FOR.test(before) && !GOES_ON.test(after))) return true;
  if (IS_OR_HAS.test(after) || REACHED_AT.test(after)) return true;
  if (LINE_BEFORE.test(before) && LINE_AFTER.test(after)) return true;
  const previous = folded(WORD_BEFORE.exec(before)?.[1] ?? '');
  const next = folded(WORD_AFTER.exec(after)?.[1] ?? '');
  return [previous, next].some((word) => isWhatSomeoneHas(word) || isAWordOfAnotherLanguage(word));
}

/** Whether the two say that something rose: "the waters rose", "When waters rose in May". */
function sayItRose(two: TwoWords, before: string, after: string): boolean {
  const { text, start, end, last } = two;
  const [what, rose] = text.slice(start, end).split(/\s+/);
  // "Waters, rose" and "WATERS rose" put a last name first.
  if (what.endsWith(',') || /^\p{Lu}{2,}$/u.test(what)) return false;
  // "The waters Rose crossed": someone else, by their first name.
  if (/^\p{Lu}/u.test(rose)) return WHAT_ROSE.has(last) && THE.test(before);
  if (!AFTER_IT_ROSE.test(after)) return false;
  if (THE.test(before)) return true;
  if (!WHAT_ROSE.has(last) || !two.hasCapitals()) return false;
  // A capital says a name, "Client Waters rose", but where a sentence starts.
  return !/^\p{Lu}/u.test(what) || (STARTS.test(before) && !after.startsWith(','));
}

/**
 * Whether two words that may be the name of someone the text is not about are
 * words of its sentence: see the module's comment.
 */
export function sayTheWords(two: TwoWords): boolean {
  const { text, start, end, first, last, isTurned } = two;
  if (isTurned && first !== ROSE) return false;
  const [before, after] = beside(two);
  if (isTurned) return sayItRose(two, before, after) && !isSomeoneOfTwoWords(two);
  if (/\p{Lu}/u.test(text.slice(start, end))) return false;
  const isDone = isAVerbAfter(last) && WHEN.test(before) && DONE_TO.test(after);
  const isOfAPlace = PLACE.has(first) && OF_A_PLACE.has(last);
  const isAThing =
    (isOfAPlace || (FLOWER.has(first) && OF_A_FLOWER.has(last))) &&
    (AMOUNT_OF.test(before) ||
      (THE.test(before) && AFTER_A_THING.test(after)) ||
      (isOfAPlace && AROUND_A_PLACE.test(before)));
  return (isDone || isAThing) && !isSomeoneOfTwoWords(two);
}

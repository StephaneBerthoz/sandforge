/**
 * What a first and a last name say where they stand together in a text and are
 * two ordinary words as well: "the waters rose" names no Rose Waters, "the
 * summer rains are late" no Summer Rains.
 *
 * The pairs of `commonWordNames.ts` are words first: without their capitals
 * they are left, unless a word beside them says someone. Those here are
 * someone's name as often, and a text typed in haste writes it in lower case,
 * "Quote for rose waters", "when rose waters the buyer called": they are the
 * name, unless what stands beside them can only say the words:
 *
 * - what rose, last name first: after "the", "the waters rose"; or, in a text
 *   that writes its capitals, where a sentence or its "when" opens and what
 *   goes on after the verb follows, "When waters rose in May". In a list, or
 *   after "customer", "waters rose" is someone typed last name first;
 * - what someone does to a thing, each verb with its own: "when rose waters
 *   the garden", and never "when rose waters the buyer called";
 * - what a thing is said with: "the summer rains are late", "bottles of rose
 *   waters". "Between" or "against" is said of two people as well.
 *
 * A word that says someone goes before all of these, "the rose waters file",
 * and so does what marks a last name put first, "WATERS rose", "waters, rose".
 *
 * With its capital to the first name alone, "Rose waters" says someone's verb
 * as often: it is the name where nothing the verb takes follows
 * ({@link isNamedWithOneCapital}).
 *
 * Of a text about the person themselves nothing is asked here: the two words
 * are their name there, however they are written.
 *
 * Pure: a text and where the two words stand in it, a yes or a no out.
 */

import { isSaidOfSomeone, isSomeoneThere, isWhatSomeoneHas } from './besideAWordName.js';
import { isAWordOfAnotherLanguage, isBeforeAVerb } from './commonWordNames.js';
import { BESIDE_REACH, folded, isSomeone } from './firstNameAlone.js';

const setOf = (words: string): ReadonlySet<string> => new Set(words.trim().split(/\s+/));

/** Words, whatever their case, none within another, right before a name or right after it. */
const wordsBefore = (list: string): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{M}])(?:${list})\\s+$`, 'iu');
const wordsAfter = (list: string): string => `^\\s+(?:${list})(?![\\p{L}\\p{M}])`;

/** The end of a sentence, of a line or of a part of it, right after a word. */
const ENDS = '^[^\\S\\r\\n]*(?:$|[\\r\\n]|[.,;:!?\u2026)\\]"\u201d\u00bb\u2013\u2014-])';

/** Last names that are a verb after a first name: "Rose waters the garden" names no Rose Waters. */
const ALSO_A_VERB_AFTER = setOf(`
  waters banks marks parks brooks fields stokes rains flowers powers mills hands means wells
  burns combs hooks staples stocks speaks works walls grounds sails rides boots keys`);

/** Of these, those that say nothing without what it is done to: "Rose waters, directrice" is no sentence. */
const WANTS_A_THING = setOf('waters fields brooks stokes combs hooks staples mills wells');

/** Those a call, a meeting or a parcel does itself: "The meeting with Marie works". */
const DONE_BY_A_THING = setOf('works speaks rides sails');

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

/** What goes on after someone and after no word: "the waters rose and Paul Roy", "from Acme". */
const SOMEONE_GOES_ON = /^(?:\s*,?\s+who(?:se|m)?(?!\p{L})|\s+(?:and|or|&|from|at)\s+\p{Lu})/u;

/** What stands before a thing, and before no full name. */
const THE = wordsBefore('the|these|those|its|their');

/** What someone is to whoever writes: "the buyer Rose waters", "rose waters, the owner". */
const ROLE =
  '(?:contact|client|cliente|customer|caller|colleague|manager|boss|buyer|seller|owner|lawyer|' +
  'director|agent|friend|partner|assistant|secretary|accountant|engineer|supplier|tenant|driver|' +
  'patient|employee|user|sister|brother|wife|husband|mother|father|daughter|son)';

/** What ends "the waters rose", or goes on after it: "by 3 cm", "again". */
const AFTER_IT_ROSE = new RegExp(
  `${ENDS}|${wordsAfter(
    'by|to|in|on|at|over|above|past|up|from|during|after|before|until|as|and|but|again|so|too|' +
      'higher|fast|quickly|slowly|rapidly|sharply|suddenly|steadily|slightly|overnight|' +
      'yesterday|today|last|this',
  )}`,
  'iu',
);

/** How, or how much, a thing rises, and what is said of no one: "by 3 cm", "above the quay". */
const HOW_IT_ROSE = new RegExp(
  wordsAfter(
    '(?:(?:by|to)\\s+)?\\d+(?:[.,]\\d+)?\\s*(?:[ckm]?m|ft|feet|foot|inch(?:es)?|met(?:er|re)s?|percent|' +
      'points)|(?:(?:by|to)\\s+)?\\d+(?:[.,]\\d+)?\\s*%|above\\s+(?:the|its|their)|' +
      '(?:higher|fast|quickly|slowly|rapidly|sharply|suddenly|steadily|slightly|overnight)' +
      // "Waters rose quickly agreed" is what someone did.
      '(?!\\s+(?!(?:and|in|to|by|above|after|before|during|until|over|as|last|this|the|its|again)(?!\\p{L}))\\p{L})',
  ),
  'iu',
);

/** Where a sentence starts, whose first word takes a capital from its place. */
const STARTS = /(?:^|[.!?\r\n])["\u201c\u00ab]?\s*$/;

/** What opens a part of a sentence that wants its verb; and what does, or stands before a thing: "before waters rose". */
const WHEN = wordsBefore('when|whenever|while|because|if|once|although|though');
const WHEN_OR_BEFORE = wordsBefore(
  'when|whenever|while|because|if|once|although|though|as|before|after|until|since',
);

/** What ends "when waters rose", or says when: "when waters rose, the buyer, called" is someone's. */
const AFTER_WHEN_IT_ROSE = new RegExp(
  '^[^\\S\\r\\n]*(?:$|[\\r\\n]|[.;!?\u2026)\\]"\u201d\u00bb])|' +
    `^,(?!\\s*(?:(?:the|our|their|his|her|my|your|an?)\\s+(?:\\p{L}+\\s+)?)?${ROLE}(?!\\p{L}))|` +
    wordsAfter(
      'again|in\\s+(?:the\\s+)?(?:\\d{4}|january|february|march|april|may|june|july|august|' +
        'september|october|november|december|spring|summer|autumn|winter|night)',
    ),
  'iu',
);

/** Whose someone is, between commas: "if waters rose, Acme, agrees". */
const OF_A_COMPANY = /^,\s*\p{Lu}[^\s,]*(?:\s+\p{Lu}[^\s,]*)*,/u;

/** What "the summer rains" is followed by, and no one: "are late", "of May". */
const AFTER_A_THING = new RegExp(
  `${ENDS}|${wordsAfter(
    'of|are|were|have|that|which|along|near|around|behind|during|after|before',
  )}`,
  'iu',
);

/** What a thing is measured or smelt in, and when a season is: "during summer rains". */
const AMOUNT_OF = wordsBefore(
  '(?:bottles?|lit(?:re|er)s?|drops?|scents?|smells?|fragrances?|acres|miles|metres|meters)\\s+of',
);
const DURING = wordsBefore('during|throughout');

/** What each verb is done to: of anything else, "when rose waters the buyer called", the two are a name. */
const DONE_TO: ReadonlyMap<string, RegExp> = new Map(
  Object.entries({
    waters:
      'gardens?|plants?|flowers?|lawns?|roses|trees?|hedges?|grass|vegetables|crops|seeds|beds?',
    parks: 'cars?|vans?|trucks?|lorry|bus|bikes?|vehicles?|trailers?',
    banks: 'cheques?|checks?|cash|money',
    marks: 'cases?|tickets?|orders?|invoices?|tasks?|pages?|exams?',
    fields: 'calls?|questions?|complaints?|requests?',
    stokes: 'fires?|boilers?',
    combs: 'hair|beard',
    staples: 'pages|papers?|documents?|receipts?',
    stocks: 'shelf|shelves|fridge|shop|store',
    rides: 'bikes?|horses?|bus|train',
    sails: 'boats?|yachts?',
    mills: 'grain|flour|wheat',
    boots: 'computers?|servers?|laptops?',
  }).map(([verb, things]) => [
    verb,
    new RegExp(
      '^\\s+(?:all\\s+)?(?:the|his|her|its|their|my|our|your)\\s+' +
        `(?:(?:front|back|office|indoor|outdoor|new|old)\\s+)?(?:${things})` +
        // "The garden manager called" is someone's sentence all the same.
        `(?:${ENDS.slice(1)}|\\s+(?:every|each|in|on|at|and|or|with|before|after|while|until|when|` +
        'again|twice|once|daily|today|for|as|we|she|he|they|it|you|i|the|by|near|behind|no)' +
        '(?![\\p{L}\\p{M}]))',
      'iu',
    ),
  ]),
);

/** What the rains may do, that no list of verbs has: beside "will" or "may", the others are read as verbs already. */
const WHAT_MAY = setOf('rains sails hooks staples combs');
const DAMAGES = new RegExp(
  wordsAfter('flood|damage|affect|destroy|spoil|soak|slow|swell|ruin|hit|tear|rust|come'),
  'iu',
);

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

/** After these a name is told or asked something, and "Rose waters" is whole: "told Rose waters the date". */
const TOLD = wordsBefore('told|tell|asked|ask|reminded|remind');

/**
 * What someone does or did, after a name that reads as a verb. "Paul fields
 * calls", "marks signed copies" and "marks a page" are the verb's: "a" is
 * French before a participle alone.
 */
const ACTS = new RegExp(
  wordsAfter(
    '(?:has|had)\\s+\\p{L}+|called|said|says|asked|told|wrote|writes|replied|wants|wanted|prefers|' +
      'agrees|insists|thinks|hopes|complains|' +
      "(?:(?:nous|vous|[mtln]['\\u2019])\\s*)?a\\s+(?:(?:bien|d[ée]j[àa]|pas|encore|toujours)\\s+)?" +
      '(?:\\p{L}*(?:é|e\\u0301)e?s?|r?appele|demande|confirme|envoye|signe|valide|eu|fait|vu|pris|' +
      'mis|re[çc]u|rendu|voulu|choisi|promis|transmis|ouvert|dit|[ée]crit|besoin|une|des|rendez|rdv)|' +
      'r?appelle|r?appellera|demande|r[ée]pond|veut|souhaite|pr[ée]f[èe]re|passera|' +
      'llam[óo]|dijo|pidi[óo]|quiere|ligou|disse|pediu|quer',
  ),
  'iu',
);

/** What no verb is followed by: "Rose waters will call", "Rose waters's file". */
const NO_VERB_BEFORE = new RegExp(
  `^['\\u2019]s(?!\\p{L})|${wordsAfter('will|can|cannot|could|would|should|must|might|did|had|have')}`,
  'iu',
);

/** So many of a thing: "2 Rose waters". */
const NUMBER_BEFORE = /\d\s+$/;

/** What the verb is done to, said before it: "the plants Rose waters", "what Paul marks". */
const SAID_BEFORE_IT = new RegExp(
  '(?<![\\p{L}\\p{M}])(?:that|which|what|whom|where|why|how(?:\\s+\\p{L}+)?|whatever|all|' +
    '(?:every|any|some|no)(?:thing|one)|' +
    '(?:the|this|that|these|those|an?|all|every|each|any|some|no|his|her|its|their|my|our|your)\\s+' +
    `(?!(?:${ROLE}|from|with|by|for|to|of|about|and|or|at|in|on)\\s)\\p{L}+)\\s+$`,
  'iu',
);

/** What ends a name, and no verb that wants a thing: a sign, the end of the line, "from Acme". */
const ENDS_A_NAME =
  /^(?:[^\S\r\n]*(?:$|[!?;:,()[\]"\u201d\u00bb\u2026/|\u2013\u2014]|\.(?![\p{L}\p{N}])|\s-|[\r\n]+\s*(?!\s|\p{Ll}))|\s+from[^\S\r\n]+(?!(?:an?|above|below|h(?:er|is))\s)\S)/u;

/** What goes on after a name, and after no verb that wants a thing: "on Monday", "about the invoice". */
const GOES_ON_AFTER_A_NAME = new RegExp(
  `${wordsAfter(
    'back|again|today|tomorrow|yesterday|tonight|now|soon|asap|about|regarding|concerning|re|on|at|' +
      'in|by|with|to|and|or|but|before|after|since|until|via|from|if|when|whether|who|whose|please|' +
      'last\\s+\\p{L}+|next\\s+\\p{L}+|this\\s+(?:morning|afternoon|evening|week|month|year)|' +
      'for(?!\\s+(?:me|us|you|him|her|them|everyone|all|both|it|now)(?!\\p{L}))',
  )}|^\\s+\\d{1,2}[/.:h-]\\d`,
  'iu',
);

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

/** What stands on each side of the two words, on their line before them. */
const beside = ({ text, start, end }: TwoWords): [before: string, after: string] => [
  text.slice(Math.max(0, start - BESIDE_REACH), start).replace(/^[^]*[\r\n]/, ''),
  text.slice(end, end + BESIDE_REACH),
];

/** The word before the two and the one after them, without their case nor their accents; empty for none. */
const nextTo = (before: string, after: string): [previous: string, next: string] => [
  folded(WORD_BEFORE.exec(before)?.[1] ?? ''),
  folded(WORD_AFTER.exec(after)?.[1] ?? ''),
];

/** Whether a last name, so written, is a verb after a first name: "Paul parks". */
export function isAVerbAfter(last: string): boolean {
  return ALSO_A_VERB_AFTER.has(last);
}

/** Whether the two say what a thing may do: "The rains may flood the site", and no "rains may" of May Rains. */
export function sayWhatAThingMayDo(two: TwoWords): boolean {
  if (!isBeforeAVerb(two.first) || !WHAT_MAY.has(two.last)) return false;
  const [before, after] = beside(two);
  return THE.test(before) && DAMAGES.test(after);
}

/**
 * Whether what stands beside two such words says someone: they are called, met
 * or do something, "Vu avec rose waters", "Rose waters a appelé"; a label, a
 * phone number or "for" is beside them; or a word of a language that says
 * neither of the two.
 */
export function isSomeoneOfTwoWords(two: TwoWords): boolean {
  const [before, after] = beside(two);
  if (isSomeoneThere(before + after, before.length, before.length)) return true;
  if (isSaidOfSomeone(before)) return true;
  if (!WITH.test(before) && isSomeone(before, after)) return true;
  if (LABEL.test(before) || (FOR.test(before) && !GOES_ON.test(after))) return true;
  if (IS_OR_HAS.test(after) || REACHED_AT.test(after)) return true;
  if (LINE_BEFORE.test(before) && LINE_AFTER.test(after)) return true;
  return nextTo(before, after).some(
    (word) => isWhatSomeoneHas(word) || isAWordOfAnotherLanguage(word),
  );
}

/** Whether the two say that something rose: "the waters rose", "When waters rose in May". */
function sayItRose(two: TwoWords, before: string, after: string): boolean {
  const { text, start, end, last } = two;
  const [what, rose] = text.slice(start, end).split(/\s+/);
  // "Waters, rose" and "WATERS rose" put a last name first.
  if (what.endsWith(',') || /^\p{Lu}{2,}$/u.test(what)) return false;
  // "The waters Rose crossed": someone else, by their first name.
  if (/^\p{Lu}/u.test(rose)) return WHAT_ROSE.has(last) && THE.test(before);
  if (THE.test(before)) return AFTER_IT_ROSE.test(after);
  if (!WHAT_ROSE.has(last) || !two.hasCapitals()) return false;
  const opens = STARTS.test(before);
  // A capital says a name, "Client Waters rose", but where a sentence starts.
  if (!opens && /^\p{Lu}/u.test(what)) return false;
  if (HOW_IT_ROSE.test(after)) return opens || WHEN_OR_BEFORE.test(before);
  return WHEN.test(before) && AFTER_WHEN_IT_ROSE.test(after) && !OF_A_COMPANY.test(after);
}

/**
 * Whether two words that may be the name of someone the text is not about are
 * words of its sentence: see the module's comment.
 */
export function sayTheWords(two: TwoWords): boolean {
  const { text, start, end, first, last, isTurned } = two;
  if (isTurned && first !== ROSE) return false;
  const [before, after] = beside(two);
  if (SOMEONE_GOES_ON.test(after)) return false;
  if (isTurned) return sayItRose(two, before, after) && !isSomeoneOfTwoWords(two);
  if (/\p{Lu}/u.test(text.slice(start, end))) return false;
  const isDone = WHEN.test(before) && DONE_TO.get(last)?.test(after) === true;
  const isOfAPlace = PLACE.has(first) && OF_A_PLACE.has(last);
  const isAThing =
    (isOfAPlace || (FLOWER.has(first) && OF_A_FLOWER.has(last))) &&
    (AMOUNT_OF.test(before) ||
      (THE.test(before) && AFTER_A_THING.test(after)) ||
      (last === 'rains' && DURING.test(before)));
  return (isDone || isAThing) && !isSomeoneOfTwoWords(two);
}

/**
 * Whether two words, the first alone with its capital and the last one a verb
 * as well, are someone's name, "Vu avec Rose waters", "Rose waters, directrice",
 * and not what someone else does, "Rose waters the garden".
 *
 * A word before them that says someone says it of the first name alone as
 * often: "The call from Paul marks the start". They are the name where what
 * follows is nothing the verb takes or goes on with; and where the verb wants
 * a thing and none is said, before it nor after it, nothing else has to say so.
 */
export function isNamedWithOneCapital(two: TwoWords): boolean {
  const [before, after] = beside(two);
  const [previous, next] = nextTo(before, after);
  if (TOLD.test(before) || ACTS.test(after) || REACHED_AT.test(after)) return true;
  if ([previous, next].some(isAWordOfAnotherLanguage)) return true;
  if (THE.test(before) && isWhatSomeoneHas(next)) return true;
  // "The plants Rose waters", "a bottle of Rose waters": the verb, or a thing with its capital.
  if ([SAID_BEFORE_IT, THE, AMOUNT_OF, NUMBER_BEFORE].some((said) => said.test(before))) {
    return false;
  }
  if (IS_OR_HAS.test(after) || NO_VERB_BEFORE.test(after)) return true;
  const isEnded = ENDS_A_NAME.test(after);
  // "Because Rose waters." may leave out what everyone knows she does.
  const isWhole = !WHEN_OR_BEFORE.test(before) || /^\s+from\s/.test(after);
  if (WANTS_A_THING.has(two.last) && isEnded && isWhole) return true;
  if (!isEnded && !GOES_ON_AFTER_A_NAME.test(after)) return false;
  // "The meeting with Marie works", "The parcel for Marie sails on Monday".
  if (DONE_BY_A_THING.has(two.last)) {
    return LABEL.test(before) || (LINE_BEFORE.test(before) && LINE_AFTER.test(after));
  }
  return isSomeoneOfTwoWords(two);
}

/**
 * Whether a first name that stands alone in a text names the person it is
 * looked for: "Rappeler Marie demain" kept the name of the contact the task
 * is about, whom only "Marie Dupont" named.
 *
 * It is asked of a first name of the text's own record, or of someone that
 * record points at: whoever else is named Marie, a text about her says
 * nothing of them. It names her where it is written with its capital, and is
 * none of these:
 * - a word any sentence, a title or a calendar writes with a capital, "Dean
 *   of Students", "Grant request", "Due in May" (`isAWordAlone`), but beside a
 *   word that says someone: "Call Dean tomorrow", "Dean called" name him, and
 *   "the Dean called", "Thanks. Will call back", "Call May 5" do not;
 * - a town, a region or a country, "Livraison à Nancy", but beside a word that
 *   says someone, "Rappeler Nancy", "Nancy called" (`isAPlaceToo`);
 * - the start or the end of a compound name, "Jean-Marie";
 * - a saint, and what is named after one, "Saint-Pierre", "San Diego";
 * - a street, a school or a square, "place Victor Hugo", "Victoria Street",
 *   or a brand known by two names, "Thomas Cook" (`isKnownByBoth`).
 *
 * Typed in haste, in lower case, it names her beside a word that says someone,
 * "rappeler marie demain", "marie a rappelé", unless it is a word of any
 * sentence as well, "call mark as done", "avec elle" (`isAWordInLowerCase`).
 *
 * Someone else of the same first name, "Marie Martin" on a task about Marie
 * Dupont, takes it: a capital after a first name says a last name no better
 * than a day, "Call Marie Monday", or any noun of German.
 *
 * A long text goes the other way: the record's own first name is replaced
 * there wherever it stands, unless what stands beside it says the word it also
 * is, in lower case, which no name is ("the rose garden", {@link saysTheWord}).
 *
 * Pure: a text and where the name stands in it, a yes or a no out.
 */

import {
  bothAreWords,
  isAPlaceToo,
  isAThingAsWell,
  isAVerbToo,
  isAWordAlone,
  isAWordInLowerCase,
  isBeforeAVerb,
  isKnownByBoth,
  maySayTheVerb,
  saysTheThing,
  staysAWord,
} from './commonWordNames.js';

const CAPITAL = /^\p{Lu}/u;

/** A word with its capital joined by a hyphen before, or after: a compound name's other half. */
const JOINED_BEFORE = /(?<![\p{L}\p{M}])\p{Lu}[\p{L}\p{M}]*-$/u;
const JOINED_AFTER = /^-\p{Lu}/u;

/** A saint's title, in the languages the texts are read in. */
const SAINT =
  /(?<![\p{L}\p{M}\p{N}])(?:saints?|saintes?|ste?|san|santa|santo|s[aã]o|sankt)[.\s-]+$/iu;

/** What makes a title of the word before it, whichever the word: "Dean of Students". */
const OF = /^\s+of\s/i;

/** Words, whatever their case, none within another. */
const words = (list: string, end: string): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{M}])(?:${list.trim().split(/\s+/).join('|')})${end}`, 'iu');

/** What a street is called by, before its name. */
const STREET_BEFORE = words(
  'rue avenue av boulevard bd bld blvd all[ée]es? impasse quai calle avenida viale corso rua',
  '\\.?\\s+$',
);

/** What is named after someone, by both their names: alone, "Place Marie on hold" is a verb. */
const NAMED_AFTER = words(
  'place square cours route chemin pont port parc gare stade lyc[ée]e coll[èe]ge [ée]cole ' +
    'h[ôo]pital clinique universit[ée] institut fondation via piazza plaza pra[çc]a',
  '\\s+$',
);
const CAPITAL_AFTER = /^\s+\p{Lu}/u;

/** What a street, an airport or a county is called by, after its name. */
const STREET_AFTER =
  /^\s+(?:street|avenue|ave|road|rd|boulevard|blvd|airport|university|county)(?![\p{L}\p{M}])/iu;

/** What stands before someone: a call, a message, a greeting, the end of a letter, a title. */
const SOMEONE_BEFORE = words(
  'call(?:ed|ing)? phoned? e?mail(?:ed)? contact(?:ed|er|é|ée)? ask(?:ed)? tell told remind(?:ed)? ' +
    'meet met with dear hi hello thanks thank regards sincerely mrs? ms miss ' +
    'r?appel(?:er|é|ée|ez) relanc(?:er|é|ée) pr[ée]venir remercier avec bonjour ch[èe]re? merci ' +
    'cordialement cdt mme mlle madame mademoiselle monsieur ' +
    'llamar hola con gracias saludos sra? se[ñn]ora? ligar com ol[áa] obrigad[oa] ' +
    'mit hallo liebe[r]? danke gr(?:ü|ue)(?:ß|ss)en? frau herrn? ciao grazie ' +
    '(?:appel|e?mail|message|courriel|call|note)\\s+(?:de|from|to)',
  '[,.!]?\\s+$',
);

/**
 * What stands before someone called or greeted: of the words above, those no
 * thing follows. "Avec prudence" and "con esperanza" say how, "rappeler
 * prudence" whom.
 */
const CALLED_BEFORE = words(
  'call(?:ed|ing)? phoned? ask(?:ed)? tell told remind(?:ed)? dear hi hello thanks mrs? ms miss ' +
    'r?appel(?:er|é|ée|ez) relanc(?:er|é|ée) pr[ée]venir remercier bonjour ch[èe]re? merci ' +
    'mme mlle madame mademoiselle monsieur llamar hola gracias se[ñn]ora? ligar ol[áa] obrigad[oa] ' +
    'hallo liebe[r]? danke frau herrn? ciao grazie',
  ',?\\s+$',
);

/** Of these, those no "will" follows but someone's: "thanks will do" and "the call will close" are no one's. */
const ASKED_BEFORE = words(
  'ask tell remind dear mrs? ms miss r?appel(?:er|ez) relancer pr[ée]venir remercier ' +
    'mme mlle madame mademoiselle monsieur llamar se[ñn]ora? ligar liebe[r]? frau herrn?',
  '\\s+$',
);

/** What someone does, right after their name: "Nancy called", "Florence nous a écrit". */
const SOMEONE_AFTER = new RegExp(
  "^\\s+(?:(?:(?:nous|vous|m['\u2019]|t['\u2019]|l['\u2019]|n['\u2019])\\s*)?a\\s+|has\\s+|had\\s+)?" +
    '(?:called|calls|said|says|asked|asks|told|wrote|writes|replied|replies|confirmed|approved|' +
    'signed|wants|wanted|r?appelée?|r?appelle|dit|demandée?|demande|répondu|répond|confirmée?|' +
    'confirme|écrit|signé|souhaite|veut|validé|refusé|llamó|dijo|pidió|ligou|disse|pediu)' +
    '(?![\\p{L}\\p{M}])',
  'iu',
);

/** Of these, what is said of a thing as often: "please mark price approved". */
const SAID_OF_A_THING = /^\s+(?:approved|confirmed|signed)(?![\p{L}\p{M}])/iu;

/** What no verb of English follows: "avec mark stone", "with mark stone" name him. */
const NO_VERB_AFTER = words('avec chez con com mit bei von para pour', '\\s+$');
const NO_VERB_AFTER_WITH = words('with', '\\s+$');

/** The word right before a name and the one right after it, an apostrophe or spaces between. */
const WORD_BEFORE = /(\p{L}[\p{L}\p{M}]*)(?:\s+|\s*['\u2019]\s?)$/u;
const WORD_AFTER = /^\s+(\p{L}[\p{L}\p{M}]*)/u;

/** A name in lower case joined by a hyphen: a part of another word, or of a compound name. */
const HYPHEN_BEFORE = /[\p{L}\p{N}]-$/u;
const HYPHEN_AFTER = /^-[\p{L}\p{N}]/u;

/** A number right after a word: a date, "Call May 5", a code, "with Case 00012345". */
const NUMBER_AFTER = /^\s*(?:n[°ºo]\.?\s*)?[#:.]?\s*\d/iu;

/** The end of a sentence or of a greeting before a word, and another word after it: "Thanks. Will call back". */
const APART_BEFORE = /[,.!]\s+$/;
const WORD_NEXT = /^\s+\p{L}/u;

/** How far before and after a name the words beside it are read. */
const BESIDE_REACH = 40;

/** A word without its case nor its accents, as the words it is looked up among are. */
const folded = (word: string): string =>
  word
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase();

/**
 * The word before a name, its case aside and its accents kept: "está" says
 * where she is, "esta" which one, and "él" is no "el".
 */
const wordBefore = (before: string): string =>
  (WORD_BEFORE.exec(before)?.[1] ?? '').normalize('NFC').toLowerCase();

/** Whether what stands before a name, or after it, says someone. */
const isSomeone = (before: string, after: string): boolean =>
  SOMEONE_BEFORE.test(before) || SOMEONE_AFTER.test(after);

/** Whether a first name typed in lower case names its person: beside a word that says someone, and no word itself. */
function namesThemInLowerCase(
  first: string,
  before: string,
  after: string,
  previous: string,
): boolean {
  if (HYPHEN_BEFORE.test(before) || HYPHEN_AFTER.test(after)) return false;
  if (isAWordInLowerCase(first) || NUMBER_AFTER.test(after)) return false;
  if (isAThingAsWell(first)) {
    if (saysTheThing(first, previous, folded(WORD_AFTER.exec(after)?.[1] ?? ''))) return false;
    return CALLED_BEFORE.test(before) || SOMEONE_AFTER.test(after);
  }
  return isSomeone(before, after);
}

/**
 * Whether what stands beside a first and a last name that are words of a
 * sentence, in lower case, says someone all the same: "rappeler rose petite",
 * "avec mark stone", "luz roja llamó". The "call" of "the call will close" is
 * no one's.
 *
 * @param text - The text, its spaces and hyphens written as such (`withPlainSeparators`).
 * @param first - The first name, one word without its case nor its accents.
 */
export function isSomeoneBeside(text: string, start: number, end: number, first: string): boolean {
  const before = text.slice(Math.max(0, start - BESIDE_REACH), start);
  const after = text.slice(end, end + BESIDE_REACH);
  if (SOMEONE_AFTER.test(after) && !SAID_OF_A_THING.test(after)) return true;
  if (isAVerbToo(first) && NO_VERB_AFTER.test(before)) return true;
  if (isBeforeAVerb(first)) return ASKED_BEFORE.test(before);
  if (isAVerbToo(first) && NO_VERB_AFTER_WITH.test(before)) return true;
  return CALLED_BEFORE.test(before) && !/,\s+$/.test(before);
}

/** Whether a subject stands before a word, whose verb it is then: "she drew", "we hope". */
export function hasItsSubject(text: string, start: number): boolean {
  return SUBJECT_BEFORE.test(text.slice(Math.max(0, start - BESIDE_REACH), start));
}

/**
 * Whether "will", "may" or "can" is the verb of what stands before it: "it
 * will", "this may", whatever follows; "the heater will power on", where what
 * follows is a verb.
 *
 * @param first - The first name it also is, without its case nor its accents.
 * @param after - The word after it, so written; empty for none.
 */
export function saysWillThere(text: string, start: number, first: string, after: string): boolean {
  const before = text.slice(Math.max(0, start - BESIDE_REACH), start);
  if (SUBJECT_BEFORE.test(before) || A_THING_AS_SUBJECT.test(before)) return true;
  return THE_THING_BEFORE.test(before) && maySayTheVerb(first, after);
}

/** "Hi there will here" greets someone, and so do "thank you will" and "see you will". */
const SUBJECT_BEFORE =
  /(?<![\p{L}\p{M}])(?:i|we|he|she|they|(?<!(?:thank|see|call|tell|ask|to|for|with|from)\s+)you|(?<!(?:hi|hello|hey)\s+)there|who|which)\s+$/iu;

/** Before an auxiliary alone: "is this mark?" and "is it will?" ask who it is. */
const A_THING_AS_SUBJECT =
  /(?<![\p{L}\p{M}])(?<!(?:is|was|isn['\u2019]t|wasn['\u2019]t)\s+)(?:it|this|that|these|those)\s+$/iu;

/** "The heater will", "our prices may"; "our contact will price" says who he is. */
const THE_THING_BEFORE = new RegExp(
  '(?<![\\p{L}\\p{M}])(?:the|a|an|our|your|his|her|its|their|my|each|every|this|that|these|those)\\s+' +
    '(?!(?:contact|client|customer|colleague|manager|boss|buyer|seller|agent|friend|partner|late|' +
    'new|real)\\s)\\p{L}+\\s+$',
  'iu',
);
/** Before "not" and "never" alone, "will never called back" is Will's. */
const VERB_AFTER = /^\s+(?:not\s+)?(?:be|have)(?![\p{L}\p{M}])/u;

/**
 * What each of these makes a thing with, "rose garden", "max power", "grace
 * period": no one's last name, what no one has nor does. "Rose sales manager",
 * "max weight 82 kg" and "max schedule" may speak of the person.
 */
const THING_AFTER: ReadonlyMap<string, RegExp> = new Map(
  Object.entries({
    rose: 'gardens?|petals?|bush(?:es)?',
    max: 'power|speed|length|width|capacity|voltage|load|value',
    grace: 'periods?',
    summer: 'seasons?|sale|collection|camp',
    mark: 'as\\s+(?:done|read|unread|paid|closed|resolved|completed?|sent|spam)',
  }).map(([first, things]) => [
    first,
    new RegExp(`^\\s+(?:${things})(?![\\p{L}\\p{M}\\p{N}])`, 'u'),
  ]),
);

/**
 * What goes on after "the rose" and says the thing: a sign that ends it, or
 * what it is or is of. "The rose file", "the rose we met" and "the max from
 * accounting" may be someone.
 */
const THE_THING_ENDS = /^\s*(?:$|[.;:!?)])|^\s+(?:of|is|was|are|were)(?![\p{L}\p{M}])/u;

/** Titles, which call and sign as someone does: "the dean called". No other word does, and "the rose called" is hers. */
const A_TITLE = /^(?:dean|guy|prince|duke|king|marshal|bishop|baron|major)$/;

/** "This" and "a", of French, Spanish, Italian and Portuguese, before a thing and its colour: "esta rosa roja". */
const WHICH_ONE = /^(?:une|cette|una|esta|esa|uma|essa|questa)$/;
const COLOUR =
  /^(?:blanche|rouge|jaune|noire|verte|bleue|blanca|roja|amarilla|negra|verde|azul|branca|vermelha|amarela|preta|roxa|bianca|rossa|gialla|nera)$/;

/** "Une pierre": a man's name after a feminine word is the stone. */
const A_STONE = /^(?:une|cette) pierre$/;

/**
 * Whether a first name in lower case is the word it also is, by what stands
 * beside it and says so whoever wrote the text: the other word of a thing,
 * "rose garden", the subject or the verb of an auxiliary, "she will call",
 * what a thing alone is said with, "the summer was", "esta rosa roja". An
 * article or a "this" is not enough: "llamó una rosa", "ein max hat
 * angerufen", "is this mark?" and "close the rose file" name someone, and
 * "esta rosa enferma" is "está" typed in haste. Nor is anything else: the
 * place of a word in its sentence, or the capitals of the others, tell
 * nothing of it.
 *
 * @param text - The text, its spaces and hyphens written as such (`withPlainSeparators`).
 */
export function saysTheWord(text: string, start: number, end: number): boolean {
  const name = text.slice(start, end);
  if (CAPITAL.test(name) || /[^\p{L}\p{M}]/u.test(name)) return false;
  const first = folded(name);
  if (!isAWordInLowerCase(first) && !isAThingAsWell(first)) return false;
  const before = text.slice(Math.max(0, start - BESIDE_REACH), start);
  const after = text.slice(end, end + BESIDE_REACH);
  if (HYPHEN_BEFORE.test(before) || HYPHEN_AFTER.test(after)) return false;
  const previous = wordBefore(before);
  if (previous === 'the') {
    if (THE_THING_ENDS.test(after)) return true;
    if (A_TITLE.test(first) && SOMEONE_AFTER.test(after)) return true;
  }
  if (isSomeone(before, after)) return false;
  if (isBeforeAVerb(first)) {
    const next = folded(WORD_AFTER.exec(after)?.[1] ?? '');
    return saysWillThere(text, start, first, next) || VERB_AFTER.test(after);
  }
  if (THING_AFTER.get(first)?.test(after)) return true;
  if (A_STONE.test(`${previous} ${first}`)) return true;
  const next = folded(WORD_AFTER.exec(after)?.[1] ?? '');
  return WHICH_ONE.test(previous) && COLOUR.test(next) && bothAreWords(first, next);
}

/**
 * Whether a first name names its person where it stands alone: see the
 * module's comment.
 *
 * @param text - The text, its spaces and hyphens written as such (`withPlainSeparators`).
 */
export function namesThemAlone(text: string, start: number, end: number): boolean {
  const name = text.slice(start, end);
  const before = text.slice(Math.max(0, start - BESIDE_REACH), start);
  const after = text.slice(end, end + BESIDE_REACH);
  if (SAINT.test(before) || OF.test(after)) return false;
  if (STREET_BEFORE.test(before) || STREET_AFTER.test(after)) return false;
  const first = folded(name);
  const previous = wordBefore(before);
  if (!CAPITAL.test(name)) return namesThemInLowerCase(first, before, after, previous);
  if (JOINED_BEFORE.test(before) || JOINED_AFTER.test(after)) return false;
  const next = folded(WORD_AFTER.exec(after)?.[1] ?? '');
  const isNext = CAPITAL_AFTER.test(after);
  if (isNext && (NAMED_AFTER.test(before) || isKnownByBoth(first, next))) return false;
  if (isAPlaceToo(first)) return isSomeone(before, after);
  if (!isAWordAlone(first, previous, next)) return true;
  // The word it also is, unless what stands beside it says someone.
  if (NUMBER_AFTER.test(after) || saysTheThing(first, previous, next)) return false;
  if (APART_BEFORE.test(before) && WORD_NEXT.test(after)) return SOMEONE_AFTER.test(after);
  return isSomeone(before, after);
}

/** Another word once its accents are read: "il est marié", "un rosé". */
const ANOTHER_WORD = /^(?:marié|rosé)$/iu;

/** "Elle se marie": the verb of any "marie". */
const A_VERB_OF_ONESELF = /(?<![\p{L}\p{M}])se\s+$/iu;

/** "To be frank", "20 miles": before a first name that is a word, what says the word. */
const THE_WORD_AFTER = /(?:(?<![\p{L}\p{M}])(?:be|most|more|very)\s+|\d\s*)$/iu;

/**
 * Whether a first name names its person again in a text that has just named
 * them: "Spoke with Rémi. Close the rémi file." As {@link namesThemAlone}
 * tells it, and in lower case wherever nothing says it is a word.
 *
 * @param text - The text, its spaces and hyphens written as such (`withPlainSeparators`).
 */
export function namesThemAgain(text: string, start: number, end: number): boolean {
  if (namesThemAlone(text, start, end)) return true;
  const name = text.slice(start, end);
  if (CAPITAL.test(name) || ANOTHER_WORD.test(name.normalize('NFC'))) return false;
  const before = text.slice(Math.max(0, start - BESIDE_REACH), start);
  const after = text.slice(end, end + BESIDE_REACH);
  if (HYPHEN_BEFORE.test(before) || HYPHEN_AFTER.test(after)) return false;
  if (SAINT.test(before) || STREET_BEFORE.test(before) || STREET_AFTER.test(after)) return false;
  if (A_VERB_OF_ONESELF.test(before)) return false;
  const first = folded(name);
  const aWord = isAWordInLowerCase(first) || isAThingAsWell(first);
  if (aWord && (NUMBER_AFTER.test(after) || THE_WORD_AFTER.test(before))) return false;
  const next = folded(WORD_AFTER.exec(after)?.[1] ?? '');
  return !staysAWord(first, wordBefore(before), next) && !saysTheWord(text, start, end);
}

/** What a capital says after a first name besides a last name: a day, "Call Marie Monday". */
const A_DAY =
  /^\s+(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:mon|diens|donners|frei|sams|sonn)tag|mittwoch)(?![\p{L}\p{M}])/iu;

/**
 * Whether a first name names again someone a text has named in full, on a
 * record that is not about them. As {@link namesThemAgain} tells it, but
 * before a word with its capital, which is the last name of another: "Marie
 * Dupont agrees. Marie Laforet lamp to send".
 *
 * @param text - The text, its spaces and hyphens written as such (`withPlainSeparators`).
 */
export function namesNoOther(text: string, start: number, end: number): boolean {
  const name = text.slice(start, end);
  const after = text.slice(end, end + BESIDE_REACH);
  // In a text in capitals, one more says nothing.
  const says = CAPITAL.test(name) && name !== name.toUpperCase();
  if (says && CAPITAL_AFTER.test(after) && !A_DAY.test(after)) return false;
  return namesThemAgain(text, start, end);
}

/**
 * Whether a first name may name its person where it stands alone, and may be
 * the word or the place it also is: "Livraison à Nancy", "Rose is late",
 * "saw rémi yesterday", "call hope tomorrow". What {@link namesThemAlone} leaves, for someone to
 * read; a street, a saint, "Dean of Students" and "Will call back" are no
 * one's, whoever reads them.
 *
 * @param text - The text, its spaces and hyphens written as such (`withPlainSeparators`).
 */
export function mayNameThem(text: string, start: number, end: number): boolean {
  if (namesThemAgain(text, start, end)) return true;
  const name = text.slice(start, end);
  const isCapital = CAPITAL.test(name);
  const before = text.slice(Math.max(0, start - BESIDE_REACH), start);
  const after = text.slice(end, end + BESIDE_REACH);
  if (SAINT.test(before) || OF.test(after)) return false;
  if (STREET_BEFORE.test(before) || STREET_AFTER.test(after)) return false;
  if (JOINED_BEFORE.test(before) || JOINED_AFTER.test(after)) return false;
  const first = folded(name);
  const next = folded(WORD_AFTER.exec(after)?.[1] ?? '');
  if (CAPITAL_AFTER.test(after) && (NAMED_AFTER.test(before) || isKnownByBoth(first, next))) {
    return false;
  }
  if (isCapital && isAPlaceToo(first)) return true;
  if (NUMBER_AFTER.test(after) || maySayTheVerb(first, next)) return false;
  if (saysTheThing(first, wordBefore(before), next)) return false;
  if (isCapital) return true;
  // In lower case, "call hope tomorrow": a word, but for what stands beside it.
  if (HYPHEN_BEFORE.test(before) || HYPHEN_AFTER.test(after)) return false;
  return isSomeone(before, after) && !ANOTHER_WORD.test(name.normalize('NFC'));
}

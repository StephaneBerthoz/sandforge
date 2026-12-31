/**
 * The people and the companies a run copies, by the name the source holds and
 * the one the run writes: what a copy in the mode `everything` reads its texts
 * for, besides what the record of the text holds itself.
 *
 * A text was compared with the values of its own record alone: "Spoke to
 * Marie Dupont" in a case comment reached the target with the real name of a
 * contact of the same run, whose own record was given another one.
 *
 * - A person is found by a first and a last name together, in either order,
 *   "Marie Dupont", "DUPONT Marie", "Dupont, Marie", whatever the case and the
 *   accents, a middle name of the record or an initial between them. Two words
 *   a sentence may say, "mark stone", are looked for with their capitals, but
 *   in a text about that person ({@link WordsOfText.reads}). Two that are a
 *   name as often, "rose waters", are left only where the sentence says the
 *   words, "the waters rose" (`nameOfTwoWords.ts`). Each part becomes what the
 *   run writes for it, what stands between them kept. A text that is their
 *   name and nothing else is theirs whatever stands between the two,
 *   "marie_dupont" or "DUPONT / Marie", and whatever words they are, "mark
 *   will": a neutral field, a contact typed as text.
 * - The first name alone of someone the text's record points at, or whom one
 *   of its fields names whole, where it names them and no other thing
 *   (`namesThemAlone`): "Rappeler Marie demain" on a task about Marie Dupont.
 *   The field names someone where the name is one people bear, or where the
 *   address given beside it bears it out: "Microsoft Teams" as the web name of
 *   a case is no one (`saysAPerson`). A title and a last name are someone,
 *   "Mme Dupont", and so is a name of one word in letters of Japan or China.
 * - The last name alone of the same people, "lindqvist a rappelé", and after
 *   a civility that of anyone the run copies, "vu avec Mme Lindqvist"
 *   (`LastNamesOfTheRun`). The initial of their first name goes with it, "J.
 *   Lindqvist", and so does the other half of a name a hyphen joins
 *   (`lastNameParts`). The first name of someone it does not hold beside it,
 *   "Tor Lindqvist", becomes the token (`firstNamesBeside`).
 * - Their two names each under its own label or in its own cell, "First name:
 *   Marie", then "Last name: Dupont", or "Marie;Dupont" (`labelledNames.ts`).
 * - Their two names run together, "ZelmirandeQuorvath", but for two words of a
 *   sentence and a name of three letters, and in a login their last name with
 *   an initial, "zquorvath" (`namesRunTogether.ts`).
 * - A name whoever wrote in gave, on a web form or as an email's sender, is
 *   someone's where the address they gave bears it out, and is looked for as
 *   any person's (`isNamedByTheirAddress`). Any other is looked for in the
 *   texts of the records about that message alone ({@link RunNames.addSender}):
 *   "Microsoft Teams" is a tool in any other. The run says how many
 *   ({@link RunNames.sendersApart}).
 * - A company is looked for only in the texts of the records tied to it: its
 *   own, those that point at it, and those that point at one of them, a
 *   comment on its case. "Orange" or "Total" is a word everywhere else. It is
 *   found by its whole name, or without its legal form where the rest says
 *   the company and nothing else (`shortNameOf`).
 *
 * What stays: a name alone of anyone else — "Rose", "Martin", "Paris" are
 * words —, a last name a sentence may say as well where its text says it as a
 * word, "Long call with the client" (`lastNameAlone`), a name written
 * otherwise than its record holds it, someone the run neither copies nor reads
 * because a record of its own points at them (`PeoplePointedAt`).
 *
 * A text is read word by word, each looked up among the words a name begins
 * with: its cost does not grow with the names. They are held in memory for the
 * time of the run, up to a bound the run says when it meets it
 * ({@link RunNames.past}), and never written, said nor logged.
 */

import {
  bothAreWords,
  goesOnAfterTheVerb,
  isAVerbToo,
  isAWordOfASentence,
  isBeforeAVerb,
  isFirstNameToo,
  isNoVerb,
  joinsAList,
  maySayTheVerb,
} from './commonWordNames.js';
import { civilityBefore, mayBeAnHonorific } from './civilities.js';
import { asATextNames } from './companyShortNames.js';
import { saysJoined, type SaysJoined } from './compoundWords.js';
import { isAWordToo } from './besideAWordName.js';
import { mayNameThem, namesNoOther, namesThemAgain } from './firstNameAgain.js';
import { isAParticle, isNoOnesName, readsAs } from './commonLastNames.js';
import { isSomeoneBeside, namesThemAlone, saysWillThere } from './firstNameAlone.js';
import {
  areEndedAlike,
  decliningIn,
  formsOf,
  isAttachedByAHyphen,
  isAWordInThisForm,
  isNamedAfterThem,
  isOfAFather,
  isOfPoland,
  itself,
  mayDecline,
  partsAttached,
  standTogether,
  type Declining,
  type FormOfAName,
} from './declinedNames.js';
import { firstNamesBeside } from './firstNameBeside.js';
import {
  givenNamesIn,
  hasNoCapitals,
  MAY_NAME_THEM,
  NAMES_NO_OTHER,
  NAMES_THEM,
  NAMES_THEM_AGAIN,
} from './firstNameNoCapital.js';
import { isAFirstName } from './firstNamesKnown.js';
import {
  beginningsOf,
  fullNamesInJapanese,
  isInJapanese,
  isInKorean,
  lastNamesInJapanese,
} from './japaneseNames.js';
import { namedApartIn, type NameApart, type NameThere } from './labelledNames.js';
import { otherLastNamesOf, spellingsOf } from './lastNamesInUse.js';
import { initialBeside, initialsOf, namesJoinedTo, type PartBeside } from './lastNameParts.js';
import { lettersTypedBy, plainLetters, withoutPoints } from './lettersFolded.js';
import {
  lastNameAgainAt,
  lastNameAloneAt,
  LastNamesOfTheRun,
  lookedUp,
  MAYBE,
  SURELY,
  type LastName,
  type LastNameFound,
  type LastNamesLooked,
  goesOnPast,
  saysThemCut,
} from './lastNamesOfTheRun.js';
import { byFirstWord, NamedSoFar, type ByFirstWord } from './namedSoFar.js';
import { isSomeoneTypedWhole, saysAPerson } from './nameOfAPerson.js';
import { isAPatronymic, lastNamesPast } from './namesBetween.js';
import { saysAThing, type SaysAThing } from './namesOfAThing.js';
import { nameCutIn, NamesByTheirStart, type HeldThere, type NameCut } from './namesCutShort.js';
import {
  areLookedForTogether,
  isAnInitialOf,
  loginWritten,
  namesOfALogin,
  writtenTogether,
} from './namesRunTogether.js';
import {
  isAVerbAfter,
  isNamedWithOneCapital,
  sayTheWords,
  sayWhatAThingMayDo,
  writesCapitals,
  type TwoWords,
} from './nameOfTwoWords.js';
import { isAWordOfNobody, isNamedByTheirAddress } from './senderNames.js';
import {
  isPlaceholder,
  joinedOnALine,
  withPlainSeparators,
  REDACTED_VALUE_TOKEN,
  type KnownValue,
  type LoginHeld,
  type NamedInText,
  type NameFound,
  type NamesAround,
} from './textRedaction.js';
import { PARTED } from './wordsParted.js';
import { mayBeATitleAfter, titleIn } from './titlesOfPeople.js';
import { firstNamesOfACouple, wholeNamesOfACouple } from './couplesFirstNames.js';

/** The most people a run keeps the names of, and the most companies: under 200 MB each. */
export const RUN_NAMES_MOST = 200_000;

/** A word of a name or of a text; or an apostrophe a rich text writes as an entity. */
const PIECE = /&(?:#39|#x27|#8217|apos|rsquo);|[\p{L}\p{M}\p{N}]+/gu;

/** The same in a text that holds no other letter than those of plain English, and what says it holds one. */
const PIECE_IN_PLAIN = /&(?:#39|#x27|#8217|apos|rsquo);|[A-Za-z0-9]+/g;
const OTHER_LETTER = /[\u0080-\uffff]/;

/** The same in lower case, of a text in plain English. */
const PLAIN_WORD = /[a-z0-9]+/g;

/** The same in a text of Japanese, whose letters stand against latin ones: "Lindqvist様" is a name and what it is called by. */
const JAPANESE = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々`;
const PIECE_IN_JAPANESE = new RegExp(
  `&(?:#39|#x27|#8217|apos|rsquo);|[${JAPANESE}]+|(?:(?![${JAPANESE}])[\\p{L}\\p{M}\\p{N}])+`,
  'gu',
);
const pieceOf = (text: string): RegExp => (isInJapanese(text) ? PIECE_IN_JAPANESE : PIECE);

/** And in one of Korean, where the rules someone wrote read a latin name as one word with what it is called by, "Lindqvist님". */
const PIECE_IN_ANY = new RegExp(
  PIECE_IN_JAPANESE.source.replaceAll(JAPANESE, String.raw`${JAPANESE}\p{Script=Hangul}`),
  'gu',
);

/** Where a number and a word stand with nothing between them, "12Robert"; and two words, by their capitals, "ClientRobert". */
const NUMBERED = String.raw`(?<=[\p{L}\p{M}])(?=\p{N})|(?<=\p{N})(?=\p{L})`;
const BY_CAPITALS = String.raw`(?<=\p{Ll}\p{M}*)(?=\p{Lu})|(?<=\p{Lu}\p{M}*)(?=\p{Lu}\p{M}*\p{Ll})`;
const A_NUMBER_BESIDE = new RegExp(NUMBERED, 'u');
const GLUED = new RegExp(`${NUMBERED}|${BY_CAPITALS}`, 'u');

/** Whether a text holds one of these places: read letter after letter, nothing behind each, most texts are told in no time. */
const HOLDS_GLUED =
  /[\p{L}\p{M}]\p{N}|\p{N}\p{L}|\p{Ll}\p{M}*\p{Lu}|\p{Lu}\p{M}*\p{Lu}\p{M}*\p{Ll}/u;

/** The fewest letters of a word another one follows so: "McDonald", "LeRoy" are one name. */
const GLUED_FEWEST = 3;

/** The most words a first name, and a last name, is looked for in: past it, a value is no name. */
const FIRST_WORDS = 4;
const LAST_WORDS = 6;

/** The bit of a word that is the two names of someone run together, past those of the lengths. */
const TOGETHER = 1 << (FIRST_WORDS + LAST_WORDS);

/** The most words of a middle name between the two. */
const MIDDLE_WORDS = 2;

/** What may stand between two names of a person: spaces, the end of a line; after an initial, its dot. */
const SPACED = /^(?:[^\S\r\n]+|[^\S\r\n]*\r?\n[^\S\r\n]*)$/;
const DOTTED = /^\.[^\S\r\n]*$/;

/** A hyphen or an apostrophe within a name: "Jean-Pierre", "O'Brien". */
const HYPHEN = /^-$/;
const APOSTROPHE = /^(?:['\u2019\u2018\u02bc\u00b4`]\s?|&(?:#39|#x27|#8217|apos|rsquo);)$/;

/** What may stand between the two names of a text that is nothing else: a sign and spaces, "Dupont / Marie". */
const IN_A_WHOLE_TEXT = /^[^\p{L}\p{N}]{1,3}$/u;

/** Between a last name and the first name after it: "Dupont, Marie". */
const COMMA = /^\s*,\s*$/;

/** A sign two words of one name may hold between them: "Dupont (Martin)", "Dupont/Martin". */
const SIGNED = /^[^\S\r\n]?[()/&"][^\S\r\n]?$/;

/**
 * The mark of a note between two names, against the first one, or after a tag
 * alone (`PARTED`): "Robert\u00b9 Kesselring", "Robert<sup>1</sup> Kesselring".
 */
const A_MARK = /^\p{N}{1,2}$/u;
/** Its length, of two digits some alphabets of mathematics write in two characters each. */
const MARK_MOST = 4;
const MARKED = /^(?: \|{4} )?(?=\p{N}{1,2}(?:[^\S\r\n]|,))/u;
const A_MARK_BEFORE = /^\p{N}{1,2}(?=[^\S\r\n]|,)/u;

/** How two words of a text are joined; undefined where no name runs over what is between them. */
type Join = 'space' | 'dot' | 'hyphen' | 'apostrophe' | 'sign' | 'comma' | undefined;

/** A word shortened before an apostrophe, in French: "d'Anne Martin" names Anne Martin, "O'Brien" is one name. */
const ELIDED = /^(?:[cdjlmnst]|(?:jus|lors|puis|quoi)?qu)$/;

/** What a name begins with before an apostrophe and a space, "O' Brien": after any other word, the two close a quote. */
const BEGINS_ONE = /^(?:o|dell|dall|sant)$/;

/**
 * What a first name field holds that is none: a title, or a service typed as
 * a contact — "Service Client", "Main Office" —, which every text may say.
 */
const NO_FIRST_NAME: ReadonlySet<string> = new Set(
  (
    'mr mrs ms miss mx dr mme mlle monsieur madame mademoiselle maitre docteur herr frau senor ' +
    'senora sr sra prof the le la les de du des new main general test demo info admin ' +
    'administration office team equipe service services support contact customer client clients ' +
    'kunde cliente user users sales vente ventes ventas vertrieb marketing commercial account ' +
    'accounts accounting billing compta comptabilite buchhaltung direction accueil reception ' +
    'standard technical technique human ressources resources purchasing achats company societe ' +
    'empresa firma non no unknown inconnu'
  ).split(' '),
);

/** What asks for a verb, before "mark green" with nothing after it. */
const ASKED_FOR: ReadonlySet<string> = new Set('please kindly to and then we i you'.split(' '));

/** Titles written before a first name in its field, "Dr Marie": no part of it. */
const TITLE = /^(?:mr|mrs|ms|miss|mx|dr|mme|mlle|monsieur|madame|herr|frau|prof)$/;

/** What the run writes for a person's name. */
export interface NameWritten {
  first: string | null;
  last: string | null;
}

/** A person of the run, as the source holds their name. */
export interface PersonOfTheRun {
  /** The id of their record in the source. */
  id: string;
  first: unknown;
  last: unknown;
  middle?: unknown;
  /** Whether the first name is another one of someone taken already, the one they prefer: they are counted once. */
  other?: true;
}

/** A person kept: what the run writes, and the next one who holds the same name. */
interface Kept {
  id: string;
  /** What the run writes; of a name held whole, `whole` alone. */
  first: string | null;
  last: string | null;
  whole?: string | null;
  /**
   * Whether it is held on the record of someone else, an assistant's name: a
   * record of their own, taken before or after, is who they are.
   */
  isNamedThere?: true;
  /** Whether a name says no one, "Microsoft Teams": neither of its words is looked for alone. */
  isNoOne?: true;
  /** What its two words say of a service, a role or a place, "Help Desk" (`namesOfAThing.ts`). */
  says?: SaysAThing;
  /** Their middle name, folded. */
  middle?: string;
  next?: Kept;
}

/** A first name looked for alone in the texts about its person, and what is written for it. */
interface Called extends NamedInText {
  /** Another first name of the same person. */
  next?: Called;
}

/** The people looked for, and the words their names begin with. */
interface Looked {
  /** The people, by the folded words of their first name and of their last name. */
  readonly people: Map<string, Kept>;
  /**
   * The words a first or a last name begins with, and of how many words the
   * names that begin so are: a bit per length, those of a first name first.
   * And the two names of each run together, "zelmirandequorvath", by a bit of
   * their own.
   */
  readonly begins: Map<string, number>;
  /** The words a name of several goes on with, "élie" of Jean-Élie: what tells one a tag cuts. */
  readonly goesOn: Set<string>;
  /** Those of them with a name of several words, by the words of the two names: the others are told by their letters. */
  readonly together: Map<string, Whole>;
  /** The names of several words as an address or a file writes them, "jean|levorlatin", each with what `people` has them by. */
  readonly inOneWord: Map<string, string>;
  /** The first letter of each last name written in those of Japan, China or Korea. */
  readonly letters: Set<string>;
  /** Those with another last name than the one held, "lucia|ferrandiz" (`lastNamesInUse.ts`), each with all those `people` has them by. */
  readonly inUse: Map<string, readonly string[]>;
  /** `people` and `inUse` by the start of either name, once a text its field cut asks for them. */
  byStart?: readonly [NamesByTheirStart, NamesByTheirStart];
}

/**
 * Whom a text is about, by the first fifteen characters of the ids: the
 * records its own points at, and itself, then the people those point at.
 */
interface About extends ReadonlySet<string> {
  /** The first of the two, where there are others: of two people of one name, the one it points at itself. */
  readonly near?: ReadonlySet<string>;
}

/** What begins the ids of the records that are someone, a contact, a lead or a user; and of those that may be, an account's and a custom object's. */
const SOMEONE = /^00[35Q]/;
const MAY_BE_SOMEONE = /^(?:00[135Q]|a)/;

/** A name one field holds whole, as its two names are looked for. */
interface Whole {
  firsts: readonly string[];
  lasts: readonly string[];
  /** What they say of a thing, where they are no one's. */
  says?: SaysAThing | undefined;
  /** The last name as it is written, where another may be read of it (`lastNamesInUse.ts`). */
  last?: string;
}

/** The name a sender gave, with what the run writes for it; of no record, its id is empty. */
interface Sender extends Whole {
  kept: Kept;
  /** Whether their address says the name is theirs. */
  theirs?: true;
}

/** What the texts about someone are read for alone, by a name held whole: their last name, and their first one. */
interface Alone {
  last: LastName;
  called?: Called;
}

/** How a name a field holds whole is taken: see {@link RunNames.addWhole}. */
interface HowHeldWhole {
  isAnyones?: boolean;
  isNamedThere?: boolean;
}

/** What the texts of a record are read for by a run, with which the names its own values hold may be looked for. */
export interface NamesOfARun extends NamesAround {
  /**
   * The same, and the names of others beside them, on one reading of each
   * text. Read apart, the second to read took "Quillfeather" alone where the
   * first had named her, "Bonjour Isaure Quillfeather": her first name stayed.
   *
   * @param own - Those, a name both hold being theirs.
   * @param id - The id they stand under, whom the texts are about.
   */
  readWith: (own: RunNames, id: string) => NamesAround;
}

/** What the texts of a record are read for: worked out once for all of them, and for all the parts of each. */
interface LookedAround {
  /** The records it points at, and itself, by the first fifteen characters of their ids. */
  readonly about: About;
  /** The names of others looked for beside the run's: {@link NamesOfARun.readWith}. */
  readonly own: RunNames | undefined;
  /** Whose names they are, first to last: of a name two of them hold, that of the first. */
  readonly held: readonly RunNames[];
  /** Whoever wrote in about it. */
  readonly wrote: Looked | undefined;
  /** The first names looked for alone, and the last names. */
  readonly called: ByFirstWord;
  readonly lasts: readonly LastName[];
  readonly looked: LastNamesLooked;
  /** Whether a word is of someone of Poland, whose texts without accents are told by their words; absent for no one. */
  readonly isAPoles: IsOfAName | undefined;
  /** Whom each text named so far, by the list its caller holds. */
  readonly named: WeakMap<NamedInText[], NamedSoFar>;
}

/** A name found at a word of a text: the word past its end, what takes its place. */
interface Match {
  end: number;
  replacement: string;
  /** Of a first name alone, its words, folded. */
  alone?: string;
  /** The first name found, alone or within a full name: whom the text named. */
  called?: NamedInText;
  /** The last name found, likewise. */
  last?: LastName;
  /** Of a last name alone, where it ends in the text: the "s" of a possession stays after it. */
  until?: number;
  /** Of two names run together, the words of the two ({@link NameFound.together}). */
  together?: string;
  /** Of two names a note stands between, its words, and each of the two as written. */
  around?: { from: number; to: number; first: string; last: string };
}

/** Whether a word, folded, is of a name looked for. */
type IsOfAName = (word: string) => boolean;

/** Whether no name was found yet between two places of a text. */
type IsFree = (start: number, end: number) => boolean;

/** What the words of a match are: someone's name, words of the sentence, or one of the two. */
type Reading = 'name' | 'doubt' | 'words';

/** What the records of an object are read for, by the fields that hold it. */
interface ReadOfAnObject {
  person?: object | undefined;
  whole: readonly string[];
  company?: string | undefined;
}

/** The most people of one name kept apart: past it, a text takes the name of one of them. */
const SAME_NAME_MOST = 50;

/** How a word is compared to another: {@link folded}, or as the rules someone wrote do. */
type Fold = (word: string) => string;

const foldedBy =
  (everyLetter: boolean): Fold =>
  (word) => {
    const lower = word.toLowerCase();
    if (/^[a-z0-9]*$/.test(lower)) return lower;
    const plain = plainLetters(
      lower.normalize('NFD').replace(/[\u0300-\u036f]+/g, ''),
      everyLetter,
    );
    return everyLetter ? withoutPoints(plain) : plain;
  };

/** A word without its case nor its accents, each letter as it is typed: "Yıldırım" is "yildirim". */
const folded = foldedBy(true);

/** The same but for the letters that hold no accent, "ı" being no "i". */
const foldedAsUsual = foldedBy(false);

/** Most names of a person: one word in plain English letters. */
const ONE_PLAIN_WORD = /^[A-Za-z0-9]+$/;

/** The words of a name, folded. */
function wordsOfName(name: string, fold: Fold = folded): string[] {
  if (ONE_PLAIN_WORD.test(name)) return [fold(name)];
  const pieces = name.match(pieceOf(name)) ?? [];
  return pieces.filter((piece) => !piece.startsWith('&')).map(fold);
}

/**
 * The words of a value a first name is looked for by, its title and a trailing
 * initial left out. "M." alone is none: "M. Martin" is any Mr Martin.
 */
function firstNameWords(value: string, fold?: Fold): string[] | undefined {
  const words = wordsOfName(value, fold);
  const isTitle = (word: string): boolean =>
    TITLE.test(word) || (fold === folded && isAnyTitle(word));
  while (words.length > 1 && isTitle(words[0])) words.shift();
  // "John Q." is John: an initial is read between the two names of any person.
  while (words.length > 1 && words[words.length - 1].length === 1) words.pop();
  if (words.length === 0 || words.length > FIRST_WORDS || words[0] === 'm') {
    return undefined;
  }
  return words.every((word) => NO_FIRST_NAME.has(word)) ? undefined : words;
}

/** The fewest letters of a first name looked for alone: "Al", "Jo" are the start of another word. */
const ALONE_FEWEST = 3;

/** Whether a first name, folded, is long enough for it: "美咲" and "רן" are whole ones. */
const isLongEnough = (name: string): boolean => name.length >= ALONE_FEWEST || hasNoCapitals(name);

/**
 * The words a value is looked for by as a first name alone, folded; undefined
 * for one no text is read for, an initial, "Info" or "Service Client".
 */
export function wordsOfAFirstName(value: unknown, fold?: Fold): string[] | undefined {
  if (typeof value !== 'string' || isPlaceholder(value)) return undefined;
  const words = firstNameWords(value, fold);
  return words && isLongEnough(words.join('')) ? words : undefined;
}

/** The words of a text or of a name as names are compared by, folded, one space between two. */
export const nameWordsOf = (text: string): string => wordsOfName(text).join(' ');

/** The words a value is looked for by as a last name, folded, one space between two; undefined for none. */
export function wordsOfALastName(value: unknown): string | undefined {
  if (typeof value !== 'string' || isPlaceholder(value)) return undefined;
  return lastNameWords(value)?.join(' ');
}

/** The last names of a value that holds a person's whole, likewise: each one a text may call them by. */
export function lastWordsOfAWhole(name: unknown): string[] {
  const read = wholeName(name);
  return [
    ...(read ? [read.lasts.join(' ')] : []),
    ...otherLastsOf(name, read).map(({ last }) => last),
  ];
}

/** The words of a value a last name is looked for by: one letter is an initial, "Plan B". */
function lastNameWords(value: string, fold?: Fold): string[] | undefined {
  const words = wordsOfName(value, fold);
  if (words.length === 0 || words.length > LAST_WORDS || /^[a-z]$/.test(words.join(' '))) {
    return undefined;
  }
  return words;
}

/** What a person is found by: their first name and their last name, as their folded words. */
function keyOf(firsts: readonly string[], lasts: readonly string[]): string {
  return `${firsts.join(' ')}|${lasts.join(' ')}`;
}

/** The first fifteen characters of a record id, by which either length of it is one. */
export function idKey(id: string): string {
  return id.length === 18 ? id.slice(0, 15) : id;
}

/** Whether a value may be a record's id: a lookup, read as any other value of the row. */
export function mayBeAnId(value: unknown): value is string {
  return typeof value === 'string' && (value.length === 18 || value.length === 15);
}

/** Whether a part of a name is a title, "M.", "Herr", "Sra.", and no first name as well, "Don". */
function isATitle(part: string): boolean {
  const word = wordsOfName(part).join(' ');
  return TITLE.test(word) || (civilityBefore(`${part} `) !== undefined && !isAFirstName(word));
}

/** The same of any title known, "Capt.", "Pani", "г-н" (`titlesOfPeople`). */
const isAnyTitle = (part: string): boolean =>
  isATitle(part) || (titleIn(part) !== undefined && !isAFirstName(wordsOfName(part).join(' ')));

/** A name whose last name comes first with no comma: "佐藤 健", "김 민수". */
const LAST_NAME_FIRST = /^[\p{Script=Han}\p{Script=Hangul}]/u;

/**
 * The two names of a value that holds a person's whole: split at its first
 * space, "Jean-Pierre Martin" is Jean-Pierre and Martin; or at its comma,
 * "Martin, Jean-Pierre". One word is no full name, nor a last name after its
 * title, "Mme Dupont" ({@link otherLastsOf}).
 */
function wholeName(name: unknown, fold?: Fold): Whole | undefined {
  const written = namesInAWhole(name, fold === folded ? isAnyTitle : isATitle);
  const firsts = written && firstNameWords(written.first, fold);
  const lasts = written && lastNameWords(written.last, fold);
  return firsts && lasts ? { firsts, lasts, last: written.last } : undefined;
}

/** The two names of such a value as it writes them, whatever words they are; undefined for one word, or a title and a name. */
export function namesInAWhole(
  name: unknown,
  isTitle: (part: string) => boolean = isATitle,
): { first: string; last: string } | undefined {
  if (typeof name !== 'string' || isPlaceholder(name)) return undefined;
  const parts = withPlainSeparators(name).trim().split(/\s+/);
  while (parts.length > 2 && isTitle(parts[0])) parts.shift();
  if (parts.length === 2 && parts.some(isTitle)) return undefined;
  const [last, first] = parts.join(' ').split(/\s*,\s*/);
  const rest = parts.slice(1).join(' ');
  if (first !== undefined) return first && last ? { first, last } : undefined;
  if (rest === '') return undefined;
  return LAST_NAME_FIRST.test(last)
    ? { first: rest, last: parts[0] }
    : { first: parts[0], last: rest };
}

/** The two names of someone whose last name field holds their whole name, "Edgar Quillon"; undefined for any other. */
function nameTypedAsALast(last: string, fold?: Fold): Whole | undefined {
  const read = wholeName(last, fold);
  return read && isSomeoneTypedWhole(read.firsts, read.lasts) ? read : undefined;
}

/** A name of two words or more that is a service's, a role's or a place's, by its first word and the others: "Help Desk". */
function thingTypedWhole(name: string, fold?: Fold): Whole | undefined {
  const [first, ...others] = wordsOfName(name, fold);
  if (others.length === 0 || others.length > LAST_WORDS) return undefined;
  if (saysAThing([first], others) !== 'thing') return undefined;
  return { firsts: [first], lasts: others, says: 'thing' };
}

/** Whether a last name is someone's whole name, or a service's, their first one being empty. */
export const isAWholeName = (first: unknown, last: unknown): last is string =>
  typeof last === 'string' &&
  (typeof first !== 'string' || first.trim() === '') &&
  (nameTypedAsALast(last) ?? thingTypedWhole(last)) !== undefined;

/** A last name whoever a value names is called by, besides that of the two names it holds. */
interface OtherLast {
  last: string;
  /** Whether a text says them by it after a civility alone. */
  titled?: true;
  /** Whether it is their whole name, in one word. */
  isWhole?: true;
}

/**
 * The other last names of whoever a value names:
 *
 * - after a title and with no first name, "Mme Dupont", "Herr Dr. Weber"; or
 *   by itself, where its first word says so, "Le Goff";
 * - what may be the last name of one written in one word, "佐藤健"
 *   (`beginningsOf`);
 * - the first of two names where it has two letters: "Li Wei" is Mr Li as
 *   often as Mr Wei, after a civility, and "li" a word everywhere else.
 */
function otherLastsOf(
  name: unknown,
  read: Whole | undefined,
  fold: Fold = folded,
): readonly OtherLast[] {
  if (typeof name !== 'string' || isPlaceholder(name)) return [];
  if (read) {
    const [first, ...more] = read.firsts;
    const isShort = more.length === 0 && /^[a-z]{2}$/.test(first) && !isAParticle(first);
    return isShort ? [{ last: first, titled: true }] : [];
  }
  const plain = withPlainSeparators(name).trim();
  const inOneWord = beginningsOf(plain);
  if (inOneWord.length > 0) {
    return inOneWord.map((last, at) => ({
      last: fold(last),
      // "王" alone is a king as well: before an honorific only.
      ...(last.length === 1 ? { titled: true } : {}),
      ...(at === 0 ? { isWhole: true } : {}),
    }));
  }
  const parts = plain.split(/[\s,]+/).filter((part) => part !== '');
  const { length } = parts;
  const isTitle = fold === folded ? isAnyTitle : isATitle;
  while (parts.length > 1 && isTitle(parts[0])) parts.shift();
  while (parts.length > 1 && isTitle(parts[parts.length - 1])) parts.pop();
  const words = lastNameWords(parts.join(' '), fold);
  if (!words || (parts.length === length && !(length > 1 && isAParticle(words[0])))) return [];
  return isNoOnesName(words) || words.some(isAWordOfNobody) ? [] : [{ last: words.join(' ') }];
}

/**
 * Whether the address a sender gave says the name is theirs, an umlaut spelled
 * in two letters among it: "Jörg Müller" at `joerg.mueller@acme.example`.
 */
function isTheirs(sender: Whole, name: string, address: unknown): boolean {
  if (isNamedByTheirAddress(sender.firsts, sender.lasts, address)) return true;
  const spelled = name.normalize('NFC').replace(/[äöü]/gi, (letter) => `${folded(letter)}e`);
  const read = spelled === name ? undefined : wholeName(spelled);
  return read !== undefined && isNamedByTheirAddress(read.firsts, read.lasts, address);
}

/** Whether a name held whole says no one: a tool, a service, a place. */
const isNoPerson = ({ firsts, lasts, says }: Whole): boolean =>
  says === 'thing' || saysAPerson(firsts, lasts) === undefined;

/** No letter of Japan, China or Korea comes before it, those a decomposed one is made of apart. */
const BEFORE_THOSE_LETTERS = 0x10ff;

const lookedForNoOne = (): Looked => ({
  people: new Map(),
  begins: new Map(),
  goesOn: new Set(),
  together: new Map(),
  inOneWord: new Map(),
  letters: new Set(),
  inUse: new Map(),
});

/**
 * Have a text read for the names that begin with the first word of each of
 * the two. Those of a thing are looked for as they are held, and never run
 * together: "Kundenservice" is a word.
 */
function beginWith(looked: Looked, { firsts, lasts, last: held, says }: Whole): void {
  const { begins, goesOn, together, inOneWord, inUse, letters } = looked;
  const add = (word: string, bit: number): void => {
    const bits = begins.get(word) ?? 0;
    if ((bits & bit) === 0) begins.set(word, bits | bit);
  };
  add(firsts[0], 1 << (firsts.length - 1));
  add(lasts[0], 1 << (FIRST_WORDS + lasts.length - 1));
  if (lasts[0].charCodeAt(0) > BEFORE_THOSE_LETTERS) letters.add(lasts[0].normalize('NFC')[0]);
  for (const words of [firsts, lasts]) {
    for (let at = 1; at < words.length; at++) goesOn.add(words[at]);
  }
  if (says === 'thing') return;
  for (const other of held === undefined ? [] : otherLastNamesOf(held, wordsOfName)) {
    if (other.length > LAST_WORDS) continue;
    const written = keyOf(firsts, other);
    const same = inUse.get(written) ?? [];
    const key = keyOf(firsts, lasts);
    if (same.length < SAME_NAME_MOST && !same.includes(key)) inUse.set(written, [...same, key]);
    add(other[0], 1 << (FIRST_WORDS + other.length - 1));
    for (let at = 1; at < other.length; at++) goesOn.add(other[at]);
  }
  const two = { first: firsts.join(''), last: lasts.join('') };
  if (!areLookedForTogether(two)) return;
  const isOfTwoWords = firsts.length === 1 && lasts.length === 1;
  for (const word of [two.first + two.last, two.last + two.first]) {
    add(word, TOGETHER);
    if (!isOfTwoWords) together.set(word, { firsts, lasts });
  }
  if (isOfTwoWords) return;
  const key = keyOf(firsts, lasts);
  for (const first of [firsts, [two.first]]) {
    for (const last of [lasts, [two.last]]) {
      const written = keyOf(first, last);
      if (written === key || inOneWord.has(written)) continue;
      inOneWord.set(written, key);
      add(first[0], 1 << (first.length - 1));
      add(last[0], 1 << (FIRST_WORDS + last.length - 1));
    }
  }
}

/** The names of a run: see the module's comment. */
export class RunNames {
  /** The people looked for in every text. */
  private readonly everywhere: Looked = lookedForNoOne();

  /** The first name of each person, by the id of their record. */
  private readonly called = new Map<string, Called>();

  /** The last name of each, by it and by the id of their record. */
  private readonly lasts = new LastNamesOfTheRun();

  /** The contacts typed for a service or a place, by their id, each with what `people` has them by. */
  private readonly things = new Map<string, { key: string; kept: Kept }>();

  /** The names senders gave, each as written: undefined for one the run writes as read. */
  private readonly senders = new Map<string, Sender | undefined>();

  /** The other last names of senders, by the name each gave ({@link otherLastsOf}). */
  private readonly sendersOthers = new Map<string, readonly LastName[]>();

  /** How many of them gave no first name, "Mme Dupont". */
  private sendersByLast = 0;

  /** The senders of the messages about a record, by its id. */
  private readonly wroteIn = new Map<string, Sender[]>();

  /** The companies, by the id of their record. */
  private readonly companies = new Map<string, KnownValue>();

  /** The companies the records read point at, by the id of each record. */
  private readonly ties = new Map<string, readonly KnownValue[]>();

  /** The people they point at, likewise, of those that are no one themselves. */
  private readonly tiedPeople = new Map<string, readonly string[]>();

  private kept = 0;

  /** The words of the names of those of Poland it holds, by either of the two. */
  private readonly poles = new Set<string>();

  /** How many times someone was taken, or looked for in more texts. */
  private taken = 0;

  /** Of these, the other first names of someone it holds. */
  private others = 0;

  /** What a bound left out: people or companies past it, or records whose companies are not kept. */
  readonly past: { people?: true; companies?: true } = {};

  /** How the names it holds and the words of a text are compared. */
  private readonly fold: Fold;

  /**
   * @param most - The most people it keeps, and the most companies.
   * @param everyLetter - Whether a letter that holds no accent is read as it
   *   is typed too, "Yildirim" for Yıldırım; the rules someone wrote do not.
   */
  constructor(
    readonly most: number = RUN_NAMES_MOST,
    private readonly everyLetter = true,
  ) {
    this.fold = everyLetter ? folded : foldedAsUsual;
  }

  /**
   * Note that an object holds more records than were read for their names:
   * records without one among them, it may have kept fewer than its bound.
   */
  leftOut({ person, whole, company }: ReadOfAnObject): void {
    if (person !== undefined || whole.length > 0) this.past.people = true;
    if (company !== undefined) this.past.companies = true;
  }

  /** How many people it holds. */
  get size(): number {
    return this.kept - this.others;
  }

  /** How many companies it holds. */
  get companiesHeld(): number {
    return this.companies.size;
  }

  /** How many more companies it takes. */
  get companiesRoom(): number {
    return Math.max(0, this.most - this.companies.size);
  }

  /** How many more people it takes. */
  get room(): number {
    return Math.max(0, this.most - this.kept);
  }

  /**
   * Take a person of the run, once.
   *
   * @param written - What the run writes for the names; asked only of a person
   *   taken. One the run writes as read is no one to look for.
   */
  addPerson(person: PersonOfTheRun, written: () => NameWritten): void {
    this.take(person, written);
    const { first } = person;
    if (!this.everyLetter || typeof first !== 'string') return;
    for (const one of firstNamesOfACouple(first)) {
      this.take({ ...person, first: one, other: true }, () => {
        const names = written();
        return names.first === first ? { ...names, first: one } : names;
      });
    }
  }

  /** Take each of the two people of a name that holds a couple's whole, "Odile & Marc Vasseur"; none by the rules someone wrote. */
  private eachOfACouple(
    name: unknown,
    written: () => string | null,
    take: (one: string, written: () => string | null) => void,
  ): void {
    if (!this.everyLetter || typeof name !== 'string') return;
    for (const one of wholeNamesOfACouple(name)) {
      take(one, () => {
        const whole = written();
        return whole === name ? one : whole;
      });
    }
  }

  /** A last name as others spell it, each by its words, a space between two; none by the rules someone wrote. */
  private spelled(last: string): string[] {
    if (!this.everyLetter) return [];
    const words = (name: string): string[] => wordsOfName(name, this.fold);
    return spellingsOf(withPlainSeparators(last), words).map((each) => each.join(' '));
  }

  private take(person: PersonOfTheRun, written: () => NameWritten): void {
    this.taken++;
    const { first, last } = person;
    if (typeof last !== 'string' || isPlaceholder(last)) return;
    const lasts = lastNameWords(last, this.fold);
    if (!lasts) return;
    const isHeld = typeof first === 'string' && !isPlaceholder(first);
    const firsts = isHeld ? firstNameWords(first, this.fold) : undefined;
    const thing = isHeld ? this.thingOf(`${first} ${last}`) : undefined;
    if (thing) {
      // "Service Client", whose first word is the first name of no one, stays in its own texts too.
      this.keepAThing(person.id, firsts ? thing : undefined, () => {
        const names = written();
        return names.first === first && names.last === last ? undefined : names;
      });
      return;
    }
    if (!firsts) {
      this.keepLastAlone(person.id, last, lasts, written);
      return;
    }
    const says = this.saysOf(firsts, lasts);
    this.keep(person.id, { firsts, lasts, last: withPlainSeparators(last), says }, () => {
      const names = written();
      if (names.first === first && names.last === last) return undefined;
      if (names.last !== last) {
        const initials = initialsAs(firsts[0], names.first, this.everyLetter);
        const spelled = this.spelled(last);
        this.lasts.add(idKey(person.id), lasts, names.last, { initials, spelled });
      }
      const words = wordsOfAFirstName(first, this.fold);
      if (words) {
        const next = this.called.get(idKey(person.id));
        this.called.set(idKey(person.id), {
          words,
          written: names.first,
          ...(next ? { next } : {}),
        });
      }
      if (person.other) this.others++;
      const middle =
        typeof person.middle === 'string'
          ? wordsOfName(person.middle, this.fold).join(' ')
          : undefined;
      return {
        id: person.id,
        ...names,
        ...(middle ? { middle } : {}),
        ...(says ? { says } : {}),
      };
    });
  }

  /** What a name is a service's, a role's or a place's by; undefined by the rules someone wrote, whose texts are read as they were. */
  private thingOf(name: string): Whole | undefined {
    return this.everyLetter ? thingTypedWhole(name, this.fold) : undefined;
  }

  /** What two names say that are a service's or a place's, likewise. */
  private saysOf(firsts: readonly string[], lasts: readonly string[]): SaysAThing | undefined {
    return this.everyLetter ? saysAThing(firsts, lasts) : undefined;
  }

  /**
   * Take a contact typed for a service, a role or a place: looked for by all
   * of its words, in the texts about that contact. "Desk" and "Order" alone
   * are said of anything there too.
   *
   * @param read - Its words; absent where no text is read for them.
   */
  private keepAThing(
    id: string,
    read: Whole | undefined,
    written: () => Partial<Kept> | undefined,
  ): void {
    const make = (): Kept | undefined => {
      const names = written();
      if (!names) return undefined;
      const kept: Kept = { id, first: null, last: null, ...names, isNoOne: true, says: 'thing' };
      this.things.set(idKey(id), { key: read ? keyOf(read.firsts, read.lasts) : '', kept });
      return kept;
    };
    if (read) this.keep(id, read, make);
    else if (this.kept >= this.most) this.past.people = true;
    else if (!this.things.has(idKey(id)) && make()) this.kept++;
  }

  /**
   * Take a person whose name one field holds whole — an assistant's, a
   * spouse's, the web name of a case —, once for each name. The texts of that
   * record are about them as well: each of their names is looked for alone there.
   *
   * @param isAnyones - Whether it is looked for whatever its words say, "Microsoft
   *   Teams": of the names whoever wrote in gave, each left elsewhere is said.
   * @param isNamedThere - Whether the record is someone else's, whose assistant
   *   they are: where the run takes a record of theirs, before this one or
   *   after it, they are written as it writes them there.
   */
  addWhole(
    id: string,
    name: unknown,
    written: () => string | null,
    { isAnyones = false, isNamedThere = false }: HowHeldWhole = {},
  ): void {
    this.eachOfACouple(name, written, (one, its) =>
      this.addWhole(id, one, its, { isAnyones, isNamedThere }),
    );
    this.taken++;
    const about = idKey(id);
    const read = isAnyones ? wholeName(name, this.fold) : this.wholeOf(name);
    for (const one of this.othersOf(name, read, written)) {
      this.lasts.addByField(about, one);
      if (!read && !one.titled) this.lasts.add(undefined, one.last.split(' '), one.written);
    }
    if (!read) return;
    const key = keyOf(read.firsts, read.lasts);
    const { everyLetter } = this;
    /** Who they are, once every record of the run is taken. */
    const theirs = (about?: ReadonlySet<string>): Alone | undefined => {
      const kept = person(this.everywhere, key, about ?? new Set());
      return kept && aloneOf(read, kept, { everyLetter });
    };
    const held = this.everywhere.people.get(key);
    if (!held || (held.isNamedThere && !isNamedThere)) {
      this.keep(id, read, () => {
        const whole = written();
        if (whole === name) return undefined;
        const titled = isNoPerson(read);
        const last = isNamedThere
          ? () => theirs()?.last.written ?? lastOfWhole(whole)
          : lastOfWhole(whole);
        this.lasts.add(undefined, read.lasts, last, { titled });
        const { says } = read;
        return {
          id,
          first: null,
          last: null,
          whole,
          ...(isNamedThere ? { isNamedThere } : {}),
          ...(titled ? { isNoOne: true } : {}),
          ...(says ? { says } : {}),
        };
      });
    }
    const alone = theirs(new Set([about]));
    if (!alone || alone.last.titled) return;
    const { last, called } = isNamedThere ? asWrittenThen(alone, theirs) : alone;
    this.lasts.addByField(about, last);
    if (called) this.callToo(about, called);
  }

  /**
   * The other last names of someone named whole, as the run writes them. One
   * with no two names, "Mme Dupont", counts as a person taken, whom any text
   * may name after a civility.
   */
  private othersOf(
    name: unknown,
    read: Whole | undefined,
    written: () => string | null,
  ): readonly LastName[] {
    const others = otherLastsOf(name, read, this.fold);
    if (others.length === 0) return [];
    if (this.kept >= this.most) {
      this.past.people = true;
      return [];
    }
    const whole = written();
    if (whole === name) return [];
    if (!read && !this.lasts.named(others[0].last)) this.kept++;
    return others.map(({ last, titled, isWhole }) => ({
      last,
      written: isWhole ? whole : lastOfWhole(whole),
      ...(titled ? { titled } : {}),
    }));
  }

  /** Look for one more first name in the texts about a record, after its own. */
  private callToo(id: string, called: Called): void {
    const words = called.words.join(' ');
    let last = this.called.get(id);
    if (!last) this.called.set(id, called);
    while (last !== undefined) {
      if (last.words.join(' ') === words) return;
      if (last.next === undefined) {
        last.next = called;
        return;
      }
      last = last.next;
    }
  }

  /**
   * Take a person known by their last name alone: a contact with no first
   * name, or with a service for one. Where it is their whole name, "Edgar
   * Quillon", any text is read for it.
   */
  private keepLastAlone(
    id: string,
    last: string,
    lasts: readonly string[],
    written: () => NameWritten,
  ): void {
    if (this.lasts.has(idKey(id))) return;
    if (this.kept >= this.most) {
      this.past.people = true;
      return;
    }
    const names = written();
    if (names.last === last) return;
    const thing = this.thingOf(last);
    if (thing) {
      this.keepAThing(id, thing, () => ({ whole: names.last ?? names.first }));
      return;
    }
    this.lasts.add(idKey(id), lasts, names.last, { spelled: this.spelled(last) });
    this.kept++;
    const whole = nameTypedAsALast(last, this.fold);
    if (whole) {
      this.lookFor(whole, { id, first: null, last: null, whole: names.last ?? names.first });
    }
  }

  /** The two names of a value held whole, with what they say of a thing. */
  private wholeOf(name: unknown): Whole | undefined {
    const read = wholeName(name, this.fold);
    return read && { ...read, says: this.saysOf(read.firsts, read.lasts) };
  }

  /** Look for someone in every text by their two names, after those who have the same. */
  private lookFor(read: Whole, kept: Kept): void {
    const { people } = this.everywhere;
    const key = keyOf(read.firsts, read.lasts);
    let last = people.get(key);
    if (last && last.id !== '' && !last.isNamedThere) {
      for (let same = 1; last.next !== undefined; same++) {
        if (same >= SAME_NAME_MOST) return;
        last = last.next;
      }
      last.next = kept;
    } else people.set(key, kept);
    beginWith(this.everywhere, read);
  }

  /**
   * Take the name whoever wrote in gave: for every text where the address
   * they gave says it is their own, and else for the texts of the records
   * about the message, and of those that point at one of them.
   *
   * @param about - The ids of these records, among any other values.
   * @param address - The address they gave beside it, as read; absent, none.
   */
  addSender(
    about: readonly unknown[],
    name: unknown,
    written: () => string | null,
    address?: unknown,
  ): void {
    this.eachOfACouple(name, written, (one, its) => this.addSender(about, one, its, address));
    this.taken++;
    const sender = this.senderOf(name, written);
    const others = this.othersOfASender(name, written);
    if (!sender && others.length === 0) return;
    if (sender && sender.says !== 'thing' && isTheirs(sender, String(name), address)) {
      sender.theirs = true;
      this.lookEverywhereFor(sender);
    }
    for (const id of about) {
      if (!mayBeAnId(id)) continue;
      for (const one of others) this.lasts.addByField(idKey(id), one);
      if (!sender) continue;
      const wrote = this.wroteIn.get(idKey(id));
      if (wrote) {
        if (!wrote.includes(sender)) wrote.push(sender);
      } else if (this.wroteIn.size < this.most) this.wroteIn.set(idKey(id), [sender]);
      else this.past.people = true;
    }
  }

  /** The other last names of a sender, each name read once. */
  private othersOfASender(name: unknown, written: () => string | null): readonly LastName[] {
    if (typeof name !== 'string') return [];
    const held = this.sendersOthers.get(name);
    if (held) return held;
    const read = wholeName(name, this.fold);
    const others = this.othersOf(name, read, written);
    if (!read && others.length > 0) this.sendersByLast++;
    if (this.sendersOthers.size < this.most) this.sendersOthers.set(name, others);
    return others;
  }

  /** A sender by the name they gave, each name kept once: every email of one holds it again. */
  private senderOf(name: unknown, written: () => string | null): Sender | undefined {
    const read = this.wholeOf(name);
    if (!read || typeof name !== 'string') return undefined;
    if (this.senders.has(name)) return this.senders.get(name);
    if (this.kept >= this.most) {
      this.past.people = true;
      return undefined;
    }
    const whole = written();
    const says = read.says ? { says: read.says } : {};
    const sender =
      whole === name
        ? undefined
        : { ...read, kept: { id: '', first: null, last: null, whole, ...says } };
    this.senders.set(name, sender);
    if (sender) this.kept++;
    return sender;
  }

  /** Look for a sender in every text, unless it holds someone of that name. */
  private lookEverywhereFor(sender: Sender): void {
    const key = keyOf(sender.firsts, sender.lasts);
    if (this.everywhere.people.has(key)) return;
    this.everywhere.people.set(key, { ...sender.kept });
    beginWith(this.everywhere, sender);
    this.lasts.add(undefined, sender.lasts, lastOfWhole(sender.kept.whole));
    this.lasts.takeLogin(aloneOf(sender, sender.kept, { isTheirsByIt: true }).last);
  }

  /** How many names senders gave are looked for in the texts about their own message alone. */
  get sendersApart(): number {
    let apart = this.sendersByLast;
    for (const sender of this.senders.values()) {
      if (sender && !this.everywhere.people.has(keyOf(sender.firsts, sender.lasts))) apart++;
    }
    return apart;
  }

  /**
   * What the texts about some records are read for.
   *
   * @param own - Other names they are read for too, before these.
   */
  private lookedAround(about: About, own?: RunNames): LookedAround {
    const held = own ? [own, this] : [this];
    const lasts = [...(own?.lastsAbout(about) ?? []), ...this.lastsAbout(about)];
    return {
      about,
      own,
      held,
      wrote: this.sendersOf(about),
      called: byFirstWord([...(own?.calledAbout(about) ?? []), ...this.calledAbout(about)]),
      lasts,
      looked: lookedUp(lasts),
      isAPoles: held.some(({ poles }) => poles.size > 0)
        ? (word) => held.some(({ poles }) => poles.has(word))
        : undefined,
      named: new WeakMap(),
    };
  }

  /** The senders of the messages about records, as they are looked for; undefined for none. */
  private sendersOf(about: About): Looked | undefined {
    let looked: Looked | undefined;
    if (this.wroteIn.size === 0) return looked;
    for (const id of about.near ?? about) {
      for (const sender of this.wroteIn.get(id) ?? []) {
        looked ??= lookedForNoOne();
        const key = keyOf(sender.firsts, sender.lasts);
        if (looked.people.has(key)) continue;
        looked.people.set(key, sender.kept);
        beginWith(looked, sender);
      }
    }
    return looked;
  }

  /**
   * The first names a text is read for alone: of the people its record is
   * about, itself among them, then of whoever wrote in about it, where their
   * address says the name is theirs or the name says a person ({@link aloneOf}).
   * A contact who wrote in themselves is both, and takes the first name of
   * their record.
   */
  private calledAbout(about: About): Called[] {
    const called: Called[] = [];
    for (const id of about) {
      for (let one = this.called.get(id); one !== undefined; one = one.next) called.push(one);
    }
    if (this.wroteIn.size === 0) return called;
    for (const id of about.near ?? about) {
      for (const sender of this.wroteIn.get(id) ?? []) {
        const alone = this.aloneOfASender(sender, about);
        if (alone.called) called.push(alone.called);
      }
    }
    return called;
  }

  /**
   * The last names a text is read for alone: of the people its record is
   * about, itself among them, then of whoever wrote in about it, after a
   * civility only where nothing says the name is a person's.
   */
  private lastsAbout(about: About): LastName[] {
    const looked: LastName[] = [];
    for (const id of about) {
      looked.push(...this.lasts.of(id));
    }
    if (this.wroteIn.size === 0) return looked;
    for (const id of about.near ?? about) {
      for (const sender of this.wroteIn.get(id) ?? []) {
        looked.push(this.aloneOfASender(sender, about).last);
      }
    }
    return looked;
  }

  /** What a sender is looked for by alone, as their full name is written: of a record of that name before the one they gave. */
  private aloneOfASender(sender: Sender, about: About): Alone {
    const { firsts, lasts, kept, theirs } = sender;
    return aloneOf(sender, person(this.everywhere, keyOf(firsts, lasts), about) ?? kept, {
      isTheirsByIt: theirs,
    });
  }

  private keep(id: string, read: Whole, make: () => Kept | undefined): void {
    const key = keyOf(read.firsts, read.lasts);
    let last = this.everywhere.people.get(key);
    // Someone the run holds a record of, before a sender who gave the same name, and before
    // the same person named on the record of another.
    if (last?.id === '' || last?.isNamedThere) last = undefined;
    let isPastTheSame = false;
    for (let same = 1; last !== undefined; same++) {
      if (last.id === id) return;
      isPastTheSame = same >= SAME_NAME_MOST;
      if (isPastTheSame || last.next === undefined) break;
      last = last.next;
    }
    // Known by their record alone: the texts about them are read for each name by itself.
    if (isPastTheSame && (this.lasts.has(idKey(id)) || this.things.has(idKey(id)))) return;
    if (this.kept >= this.most) {
      this.past.people = true;
      return;
    }
    const kept = make();
    if (!kept) return;
    this.kept++;
    if (isOfPoland(read.last ?? '', read.firsts[0])) {
      for (const word of [...read.firsts, ...read.lasts]) this.poles.add(word);
    }
    if (isPastTheSame) return;
    if (last) last.next = kept;
    else this.everywhere.people.set(key, kept);
    beginWith(this.everywhere, read);
  }

  /** Take a company of the run, once: looked for in the texts of the records tied to it alone. */
  addCompany(id: string, name: unknown, written: () => string | null): void {
    if (typeof name !== 'string' || name.trim() === '') return;
    const key = idKey(id);
    if (this.companies.has(key)) return;
    if (this.companies.size >= this.most) {
      this.past.companies = true;
      return;
    }
    const masked = written();
    if (masked === name) return;
    this.companies.set(key, { original: name, masked, ...asATextNames(name) });
  }

  /** Whether it holds nothing to look for. */
  get empty(): boolean {
    return this.kept === 0 && this.companies.size === 0;
  }

  /** Whether a record, by its key, is someone it holds. */
  private isSomeone(key: string): boolean {
    return (
      MAY_BE_SOMEONE.test(key) &&
      (this.called.has(key) || this.things.has(key) || this.lasts.of(key).length > 0)
    );
  }

  /**
   * Note the companies and the people a record points at, once taken, for
   * those that point at it: a comment names the account of its case, and is
   * about the contact the case is about. Whom someone points at, their manager
   * or the owner of their record, the texts about them are not.
   */
  tie(record: Readonly<Record<string, unknown>>): void {
    const id = record['Id'];
    if (typeof id !== 'string') return;
    this.tiePeople(idKey(id), record);
    if (this.companies.size === 0) return;
    let tied: KnownValue[] | undefined;
    for (const [field, value] of Object.entries(record)) {
      const company =
        field !== 'Id' && mayBeAnId(value) ? this.companies.get(idKey(value)) : undefined;
      if (company && !tied?.includes(company)) (tied ??= []).push(company);
    }
    if (!tied) return;
    if (this.ties.size < this.most) this.ties.set(idKey(id), tied);
    else this.past.companies = true;
  }

  private tiePeople(of: string, record: Readonly<Record<string, unknown>>): void {
    if (this.kept === 0 || SOMEONE.test(of) || this.isSomeone(of)) return;
    let tied: string[] | undefined;
    for (const [field, value] of Object.entries(record)) {
      if (field === 'Id' || !mayBeAnId(value)) continue;
      const key = idKey(value);
      if (key !== of && this.isSomeone(key) && !tied?.includes(key)) (tied ??= []).push(key);
    }
    if (!tied) return;
    if (this.tiedPeople.size < this.most) this.tiedPeople.set(of, tied);
    else this.past.people = true;
  }

  /** Whom the texts of a record are about: the records it points at and itself, then the people those point at. */
  aboutOf(record: Readonly<Record<string, unknown>>, ownId?: string): About {
    const near = pointedAtBy(record);
    if (ownId !== undefined) near.add(idKey(ownId));
    if (this.tiedPeople.size === 0) return near;
    const own = idKey(String(record['Id'] ?? ''));
    const through = [...near].flatMap((id) =>
      id === own ? [] : (this.tiedPeople.get(id) ?? []).filter((each) => !near.has(each)),
    );
    return through.length === 0 ? near : Object.assign(new Set([...near, ...through]), { near });
  }

  /**
   * What the texts of one record are read for: the people of the run, those
   * it is about first where two have one name, whoever wrote in about it, and
   * the companies it is tied to, itself among them.
   *
   * @param record - The record as the source holds it, its lookups by the
   *   source's ids.
   */
  around(record: Readonly<Record<string, unknown>>): NamesOfARun {
    return {
      ...this.readFor(record),
      readWith: (own, id) => this.readFor(record, own, id),
    };
  }

  /** {@link around}, and with `own` {@link NamesOfARun.readWith}. */
  private readFor(
    record: Readonly<Record<string, unknown>>,
    own?: RunNames,
    ownId?: string,
  ): NamesAround {
    const about = this.aboutOf(record, ownId);
    const direct = new Set<KnownValue>();
    const through = new Set<KnownValue>();
    for (const [field, value] of Object.entries(record)) {
      if (!mayBeAnId(value)) continue;
      const key = idKey(value);
      const company = this.companies.get(key);
      if (company) direct.add(company);
      if (field === 'Id') continue;
      for (const tied of this.ties.get(key) ?? []) through.add(tied);
    }
    // Worked out at the first text, and again once it holds other people.
    let looked: LookedAround | undefined;
    let takenThen = -1;
    const lookedNow = (): LookedAround => {
      if (!looked || takenThen !== this.taken) looked = this.lookedAround(about, own);
      takenThen = this.taken;
      return looked;
    };
    return {
      companies: [...new Set([...direct, ...through])],
      foundIn: (text, apart, named, ahead, behind, everyForm) => {
        if (this.kept === 0 && !own) return [];
        return this.read(text, apart, lookedNow(), named, ahead, behind, everyForm);
      },
      foundApart: (text, apart, named = []) => {
        if (this.kept === 0 && !own) return [];
        const around = lookedNow();
        const found: NameFound[] = [];
        this.takeApart(
          new WordsOfText(text, this.fold),
          around,
          apart,
          this.soFar(around, named),
          found,
        );
        return found;
      },
      lastBeginning: (words) => {
        if (this.kept === 0 && !own) return -1;
        const begin = this.lookedForIn(lookedNow()).map(({ begins }) => begins);
        // Words in plain English are read as they are, each a lookup away.
        const lower = words.toLowerCase();
        const isPlain = !/[\u0080-\uffff]/.test(lower);
        const pieces = isPlain ? lower.matchAll(PLAIN_WORD) : words.matchAll(pieceOf(words));
        let last = -1;
        const isOfAName = (word: string): boolean => begin.some((begins) => begins.has(word));
        const language = isPlain || !mayDecline(words) ? undefined : decliningIn(words, false);
        for (const { 0: word, index } of pieces) {
          const read = isPlain ? word : this.fold(word);
          if (
            isOfAName(read) ||
            (language !== undefined &&
              formsOf(read, language).some(({ name }) => isOfAName(name))) ||
            (!isPlain && partsAttached(word, this.fold, isOfAName) !== undefined)
          ) {
            last = index;
          }
        }
        return last;
      },
      isOfAName: (word) =>
        (this.kept > 0 || own !== undefined) && this.isOfANameFor(lookedNow())(this.fold(word)),
      loginOf: (login, isSaid) =>
        own?.loginOf(login, lookedNow(), isSaid) ?? this.loginOf(login, lookedNow(), isSaid),
      cutShort: (text) =>
        this.kept === 0 && !own ? undefined : this.cutShortIn(text, lookedNow()),
      isAName: (word) => {
        const read = this.fold(word);
        const isHeld = lookedNow().held.some(({ everywhere }) => everywhere.begins.has(read));
        return isHeld && readsAs(read) === 'name';
      },
    };
  }

  /** Whether a word, folded, is one of a name the texts of a record are read for. */
  private isOfANameFor(around: LookedAround): (word: string) => boolean {
    const looked = this.lookedForIn(around);
    return (word) => looked.some(({ begins, goesOn }) => begins.has(word) || goesOn.has(word));
  }

  /** Everyone the texts of a record are read for: the run's people, others beside them, whoever wrote in. */
  private lookedForIn({ held, wrote }: LookedAround): Looked[] {
    return [...held.map(({ everywhere }) => everywhere), ...(wrote ? [wrote] : [])];
  }

  /** The name the end of its field cut at the end of a text, "Robert Kess" (`namesCutShort.ts`). */
  private cutShortIn(text: string, around: LookedAround): NameCut | undefined {
    const { about, held, lasts, called } = around;
    const looked = this.lookedForIn(around);
    const isOfAName = this.isOfANameFor(around);
    const read = new WordsOfText(text, this.fold, '', [], '', true, isOfAName, around.isAPoles);
    const whole = (last: LastName, isAbout: boolean): HeldThere => ({
      replacement: last.written || REDACTED_VALUE_TOKEN,
      isAbout,
    });
    return nameCutIn(read, {
      namesAt: (at, which) => [
        ...looked.flatMap(({ begins }) => namesAt(begins, read, at, which)),
        ...read.formsAt(at).map(({ name }) => ({ name, end: at + 1 })),
      ],
      pastAt: (from) => lastNamesPast(read, from).filter(({ says }) => says !== 'never'),
      goingOn: (which, name, start, between) => {
        let first: HeldThere | undefined;
        for (const each of looked) {
          each.byStart ??= [new NamesByTheirStart(each.people), new NamesByTheirStart(each.inUse)];
          for (const [index, names] of each.byStart.entries()) {
            for (const other of names.startingWith(which, name, start)) {
              const key = which === 'first' ? `${name}|${other}` : `${other}|${name}`;
              const kept = (index === 0 ? person : personInUse)(each, key, about);
              if (!kept || kept.isNoOne) continue;
              const [one, two] =
                which === 'first' ? [kept.first, kept.last] : [kept.last, kept.first];
              const isAbout = kept.id === '' ? each === around.wrote : about.has(idKey(kept.id));
              const someone = { replacement: composed(one, between, two, kept), isAbout };
              if (isAbout) return someone;
              first ??= someone;
            }
          }
        }
        return first;
      },
      theirs: (which, start) => {
        if (which === 'last') {
          const last = lasts.find((each) => !each.titled && goesOnPast(each.last, start));
          return last && whole(last, true);
        }
        const first = [...called.values()]
          .flat()
          .find(({ words }) => words.join(' ') !== start && words.join(' ').startsWith(start));
        return first && { replacement: first.written || REDACTED_VALUE_TOKEN, isAbout: true };
      },
      titled: (at, start) => {
        const found = firstOf(held, (names) =>
          names.lasts.cutAfterACivility(read, at, start, lasts),
        );
        return found && whole(found.of, found.isAbout);
      },
      saysThem: (at) => saysThemCut(read, at),
    });
  }

  /**
   * What a login made of the names of someone it holds becomes, "zquorvath"
   * or "zelmirandequorvath", and whose it is; undefined for any other.
   *
   * @param login - Its letters, as the text writes them.
   * @param isSaid - As {@link NamesAround.loginOf} takes it.
   */
  private loginOf(
    login: string,
    { about, lasts }: LookedAround,
    isSaid = true,
  ): LoginHeld | undefined {
    const word = this.fold(login);
    if (((this.everywhere.begins.get(word) ?? 0) & TOGETHER) !== 0) {
      const both = togetherIn(this.everywhere, word, login, about);
      if (both) return both;
    }
    for (const name of isSaid ? namesOfALogin(word) : []) {
      // Of someone the text is about and no first name is held of, any initial may be theirs.
      const isTheirs = ({ last, initials = '', titled }: LastName): boolean =>
        !titled &&
        last.replaceAll(' ', '') === name.last &&
        (initials === '' || isAnInitialOf(name.initial, initials));
      const held = lasts.find(isTheirs) ?? this.lasts.ofALogin(name);
      if (!held) continue;
      const replacement = loginWritten(login, name, held.written, held.initials);
      return { replacement, last: held.last };
    }
    return undefined;
  }

  /**
   * The names of the people it holds in a text, first to last, none over
   * another, each with what takes its place: full ones, the first or the last
   * name alone of those the text's record is about, and the last name of
   * anyone after a civility.
   *
   * @param text - The text, or a part of one: any markup is its caller's.
   * @param apart - What no name is looked for in, start and end: an address, a link.
   * @param about - The records the text's record points at, and itself, by
   *   the first fifteen characters of their ids: of two people of one name,
   *   the one among them.
   * @param named - Whom the rest of the text names; those it names here are
   *   put among them.
   * @param ahead - What stands right before the text on its line, of a part of a rich text.
   * @param behind - What stands right after it, likewise.
   */
  foundIn(
    text: string,
    apart: ReadonlyArray<readonly [number, number]> = [],
    about: About = new Set(),
    named: NamedInText[] = [],
    ahead = '',
    behind = '',
  ): NameFound[] {
    if (this.kept === 0) return [];
    return this.read(text, apart, this.lookedAround(about), named, ahead, behind);
  }

  /** Whom a text has named so far, by the list its caller holds; of a text read once, none. */
  private soFar({ named: each, called }: LookedAround, named?: NamedInText[]): NamedSoFar {
    if (named === undefined) return new NamedSoFar([], called);
    const soFar = each.get(named) ?? new NamedSoFar(named, called);
    each.set(named, soFar);
    return soFar;
  }

  /** {@link foundIn}, of a record whose texts are read for `around`. */
  private read(
    text: string,
    apart: ReadonlyArray<readonly [number, number]>,
    around: LookedAround,
    named?: NamedInText[],
    ahead = '',
    behind = '',
    everyForm = true,
  ): NameFound[] {
    const found: NameFound[] = [];
    const read = new WordsOfText(
      text,
      this.fold,
      ahead,
      apart,
      behind,
      everyForm,
      this.isOfANameFor(around),
      around.isAPoles,
    );
    const declined = read.asDeclined();
    const { about, own, held, wrote, called, looked: lasts } = around;
    const soFar = this.soFar(around, named);
    /** The last name of someone past a note, whose words are read in between. */
    let pastTheNote: { at: number; end: number; found: NameFound } | undefined;
    const take = (at: number, match: Match | undefined, isFree: IsFree): number => {
      if (!match) return at;
      const start = read.starts[at];
      const end = match.until ?? read.ends[match.end - 1];
      const { around: note } = match;
      if (note) {
        const first = { start, end: read.ends[note.from - 1], replacement: note.first };
        const own = { start: read.starts[note.to], end, replacement: note.last };
        const isApart = [first, own].some((each) =>
          apart.some(([from, to]) => from < each.end && each.start < to),
        );
        if (isApart) return at;
        if (match.last) {
          soFar.add({ words: match.last.last.split(' '), written: match.last.written, last: true });
        }
        if (match.called) soFar.add(match.called);
        found.push(first);
        pastTheNote = { at: note.to, end: match.end, found: { ...own, beside: true } };
        return note.from - 1;
      }
      if (apart.some(([from, to]) => from < end && start < to)) return at;
      if (match.replacement === text.slice(start, end)) return at;
      const { alone, last, until } = match;
      if (last && !last.titled) {
        soFar.add({ words: last.last.split(' '), written: last.written, last: true });
      }
      if (match.called) soFar.add(match.called);
      if (until === undefined) {
        const whole: NameFound = {
          start,
          end,
          replacement: match.replacement,
          ...(alone ? { alone } : {}),
          ...(match.together ? { together: match.together } : {}),
        };
        found.push(...(read.aroundItsMark(whole, at, match.end) ?? [whole]));
        const again =
          this.lastOfAnother(read, match, held, about) ??
          this.saidAgain(read, at, match, held, about);
        if (again && !apart.some(([from, to]) => from < again.end && again.start < to)) {
          found.push(again);
          return read.pastOf(match.end, again.end) - 1;
        }
        const joined = alone ? undefined : read.joinedTo(at, match.end);
        if (!joined || apart.some(([from, to]) => from < joined.end && joined.start < to)) {
          return match.end - 1;
        }
        found.push({ ...joined, beside: true });
        return read.pastOf(match.end, joined.end) - 1;
      }
      const lastAlone = { start, end, replacement: match.replacement, last: last?.last ?? '' };
      const beside = partsBeside(read, start, end, last?.initials).filter(
        ({ start: from, end: to }) =>
          isFree(from, to) &&
          !apart.some(([a, b]) => a < to && from < b) &&
          !this.beginsAName(around, read, match.end, from, everyForm),
      );
      const all = [lastAlone, ...beside.map((part) => ({ ...part, beside: true as const }))];
      found.push(...all.sort((a, b) => a.start - b.start));
      return read.pastOf(match.end, all[all.length - 1].end) - 1;
    };
    const isFree: IsFree = (from) => (found.at(-1)?.end ?? 0) <= from;
    for (let at = 0; at < read.count; at++) {
      if (pastTheNote?.at === at) {
        found.push(pastTheNote.found);
        at = pastTheNote.end - 1;
        pastTheNote = undefined;
        continue;
      }
      // Someone the run holds a record of, before whoever gave the same name;
      // a full name, before a first or a last name alone; and after a
      // civility a last name, before a first one: "M. Martin".
      at = take(
        at,
        longestOf(held, (names) =>
          names.matchAt(names.everywhere, read, at, about, { everyForm }),
        ) ??
          (wrote && this.matchAt(wrote, read, at, about)) ??
          matchOf(firstOf(held, ({ lasts: of }) => of.afterACivility(read, at, lasts, SURELY))) ??
          (read.isUnsure(at)
            ? undefined
            : (read.calledAt(at, called, everyForm ? NAMES_THEM : namesThemAlone) ??
              (read.isStuck(at)
                ? undefined
                : matchOf(lastNameAloneAt(read, at, lasts, SURELY))))) ??
          (declined &&
            declinedAt(read, declined, at, SURELY, () => [
              matchOf(
                firstOf(held, ({ lasts: of }) => of.afterACivility(declined, at, lasts, SURELY)),
              ),
              declined.calledAt(at, called, NAMES_THEM) ??
                matchOf(lastNameAloneAt(declined, at, lasts, SURELY)),
            ])),
        isFree,
      );
    }
    if (everyForm) this.takeApart(read, around, apart, soFar, found);
    if (!soFar.isEmpty) this.takeAgain(read, declined, soFar, found, take);
    this.takeInJapanese(read.plain, around, found, everyForm, false, soFar);
    if (everyForm) this.takeGiven(read.plain, [called, soFar.others], found);
    // "marie_dupont" is both of her names, whichever of them stands alone in it.
    if (found.some(({ alone, last, beside }) => !alone && !last && !beside)) return found;
    const whole = own?.wholeText(read, text, about) ?? this.wholeText(read, text, about);
    if (!whole || whole.replacement === text.slice(whole.start, whole.end)) return found;
    return apart.some(([from, to]) => from < whole.end && whole.start < to) ? found : [whole];
  }

  /**
   * Whether the first name after a last name found alone is that of someone
   * held, whose last name follows it: "Mme Lindqvist Marie Dupont" names two
   * people, and taking "Marie" for the first one's left "Dupont".
   *
   * @param next - The word after the last name found alone.
   * @param start - Where the first name starts.
   */
  private beginsAName(
    { about, held }: LookedAround,
    read: WordsOfText,
    next: number,
    start: number,
    everyForm: boolean,
  ): boolean {
    const at = read.pastOf(next, start);
    return (
      read.starts[at] === start &&
      held.some((names) => names.matchAt(names.everywhere, read, at, about, { everyForm }))
    );
  }

  /**
   * The last name of someone else right after a full name that ends by the
   * first one of the two: in "Dupont, Marie Martin", or "Bonjour Dupont\nMarie
   * Martin", Marie may be of either, and one of the two last names stayed. None
   * where a name begins by it, as a list goes on: "Dupont, Marie Martin, Paul".
   */
  private lastOfAnother(
    read: WordsOfText,
    { end: at, last, called, alone }: Match,
    held: readonly RunNames[],
    about: About,
  ): NameFound | undefined {
    if (!last || !called || alone !== undefined || read.endsThere(at)) return undefined;
    const from = at - called.words.length;
    if (read.name(from, called.words.length) !== called.words.join(' ')) return undefined;
    const matchFrom = (start: number): Match | undefined =>
      longestOf(held, (names) => names.matchAt(names.everywhere, read, start, about));
    const theirs = matchFrom(from);
    if (!theirs?.last || theirs.end <= at) return undefined;
    const { last: name, written } = theirs.last;
    if (name === last.last) return undefined;
    const start = theirs.end - name.split(' ').length;
    if (start < at || read.name(start, theirs.end - start) !== name) return undefined;
    // "Dupont, Marie M. Martin": the title says who comes next.
    if (isATitle(read.plain.slice(read.starts[at], read.starts[start]).trim())) return undefined;
    if ((matchFrom(start)?.end ?? 0) > theirs.end) return undefined;
    return {
      start: read.starts[at],
      end: read.ends[theirs.end - 1],
      replacement: written || REDACTED_VALUE_TOKEN,
      last: name,
    };
  }

  /**
   * One of the two names of someone right after both of them, theirs or that
   * of someone who has it too: "Bonjour Waters\nPierre Waters", read
   * "WATERS Pierre", then "Waters", a word as often, which stayed beside a
   * made-up first name. None where another full name starts there, "Marie
   * Dupont\nMarie Martin", or may, "Pierre Martin\nMartin Fourcade"; nor a
   * first name a sentence goes on after, "Will Müller. Will you call"; nor a
   * last name that is a word, "Grace May\nMay 12", but after a name that
   * begins by it, where the line ends or another name goes on.
   *
   * @param from - Where the full name starts.
   */
  private saidAgain(
    read: WordsOfText,
    from: number,
    { end: at, last, called, alone }: Match,
    held: readonly RunNames[],
    about: About,
  ): NameFound | undefined {
    if (!last || alone !== undefined || read.joinAfter(at - 1) !== 'space') return undefined;
    if (!read.isCapital(at)) return undefined;
    const lasts = last.last.split(' ');
    const isLast = read.name(at, lasts.length) === last.last;
    const words = isLast ? lasts : (called?.words ?? []);
    const end = at + words.length;
    if (words.length === 0 || read.name(at, words.length) !== words.join(' ')) return undefined;
    if (read.joinAfter(end - 1) === 'hyphen') return undefined;
    const isWhole = (from: number): boolean =>
      firstOf(held, (names) => names.matchAt(names.everywhere, read, from, about)) !== undefined;
    const beginsByIt = read.name(from, lasts.length) === last.last;
    if (!read.endsThere(end)) {
      const isAName = isLast && lasts.some((word) => readsAs(word) === 'name');
      const isCapital = read.isCapital(end);
      // "WATERS Rose Waters Astrid": on one line, it is no first name of the next.
      const isTheirs = isLast && isCapital && beginsByIt && !read.endsThere(at);
      if (!isTheirs && !(isAName && (!isCapital || isWhole(end)))) return undefined;
    } else if (isLast && !beginsByIt) {
      // "Rose Long\nLong", of a list as often.
      if (lasts.every((word) => readsAs(word) !== 'name')) return undefined;
    }
    if (isWhole(at)) return undefined;
    const written = isLast ? last.written : called?.written;
    return {
      start: read.starts[at],
      end: read.ends[end - 1],
      replacement: written || REDACTED_VALUE_TOKEN,
      ...(isLast ? { last: last.last } : { alone: words.join(' ') }),
    };
  }

  /**
   * What a text holds that may be a name of the people it holds and is left
   * there, since the words say something else as well: "please mark stone",
   * "Rose waters the garden", a first name alone its text says nothing beside,
   * "Livraison à Nancy" on Nancy's own record, a last name that starts a
   * sentence as a word does, "Long call" on Mr Long's. For a verification,
   * which says them apart from the names it finds.
   *
   * @param record - The record it is of, as {@link around} takes it.
   * @param apart - As {@link foundIn} takes it.
   * @param everyForm - As {@link NamesAround.foundIn} takes it.
   */
  doubtsIn(
    text: string,
    record: Readonly<Record<string, unknown>> = {},
    apart: ReadonlyArray<readonly [number, number]> = [],
    everyForm = true,
  ): NameFound[] {
    if (this.kept === 0) return [];
    const around = this.lookedAround(this.aboutOf(record));
    const isOfAName = this.isOfANameFor(around);
    const { isAPoles } = around;
    const read = new WordsOfText(text, this.fold, '', apart, '', everyForm, isOfAName, isAPoles);
    const declined = read.asDeclined(true);
    const { about, wrote, called, looked: lasts } = around;
    const wide: NameFound[] = [];
    for (let at = 0; at < read.count; at++) {
      const match =
        this.matchAt(this.everywhere, read, at, about, { doubtful: true, everyForm }) ??
        (wrote && this.matchAt(wrote, read, at, about, { doubtful: true })) ??
        matchOf(this.lasts.afterACivility(read, at, lasts, MAYBE)) ??
        read.calledAt(at, called, everyForm ? MAY_NAME_THEM : mayNameThem) ??
        (read.isStuck(at) ? undefined : matchOf(lastNameAloneAt(read, at, lasts, MAYBE))) ??
        (declined &&
          declinedAt(read, declined, at, MAYBE, () => [
            matchOf(this.lasts.afterACivility(declined, at, lasts, MAYBE)),
            declined.calledAt(at, called, MAY_NAME_THEM) ??
              matchOf(lastNameAloneAt(declined, at, lasts, MAYBE)),
          ]));
      if (!match) continue;
      const { end, replacement, alone, last, until, together } = match;
      const start = read.starts[at];
      wide.push({
        start,
        end: until ?? read.ends[end - 1],
        replacement,
        ...(alone ? { alone } : {}),
        ...(until !== undefined && last ? { last: last.last } : {}),
        ...(together ? { together } : {}),
      });
      at = end - 1;
    }
    if (everyForm) {
      wide.push(...this.apartIn(read, around, true).flatMap(({ found }) => found));
      wide.push(...this.fullInJapanese(read.plain, about));
      this.takeInJapanese(read.plain, around, wide, true, true);
      this.takeGiven(read.plain, [called], wide, true);
    }
    if (wide.length === 0) return wide;
    const sure: ReadonlyArray<readonly [number, number]> = [
      ...this.read(text, apart, around, [], '', '', everyForm).map(
        ({ start, end }) => [start, end] as const,
      ),
      ...apart,
    ];
    return wide.filter(({ start, end }) => !sure.some(([from, to]) => from < end && start < to));
  }

  /**
   * The first and the last name of someone that a text writes each by itself,
   * under its label or in its cell (`labelledNames.ts`).
   *
   * @param doubtful - Whether those that may be someone else's are asked, and no other.
   */
  private apartIn(
    read: WordsOfText,
    around: LookedAround,
    doubtful = false,
  ): Array<{ first: NamedInText; last: LastName; found: NameFound[]; isLabelled?: true }> {
    const looked = this.lookedForIn(around);
    const pairs = namedApartIn(
      read,
      {
        firstsAt: (at) => looked.flatMap(({ begins }) => namesAt(begins, read, at, 'first')),
        lastsAt: (at) => looked.flatMap(({ begins }) => namesAt(begins, read, at, 'last')),
        whose: (first, last) => {
          for (const each of looked) {
            const key = `${first}|${last}`;
            const kept = person(each, key, around.about) ?? personInUse(each, key, around.about);
            if (kept) return kept;
          }
          return undefined;
        },
        isAbout: ({ id }) => id === '' || around.about.has(idKey(id)),
      },
      doubtful,
    );
    return pairs.flatMap(({ who, first, last, isSure, isLabelled }) => {
      const { whole, says } = who;
      // "Purchase;Order" are two columns, whoever is typed for it.
      if (says === 'thing' && !isLabelled && !around.about.has(idKey(who.id))) return [];
      if ((isSure && (isLabelled || !says)) === doubtful) return [];
      const names = [
        whole === undefined ? who.first : firstOfWhole(whole),
        whole === undefined ? who.last : lastOfWhole(whole),
      ] as const;
      const each = ({ at, end }: NameApart, written: string | null): NameFound => ({
        start: read.starts[at],
        end: read.ends[end - 1],
        replacement: written || REDACTED_VALUE_TOKEN,
      });
      return [
        {
          first: { words: first.name.split(' '), written: names[0] },
          last: { last: last.name, written: names[1] },
          found: [each(first, names[0]), each(last, names[1])],
          ...(isLabelled ? { isLabelled } : {}),
        },
      ];
    });
  }

  /** Those of {@link apartIn}, put among what was found already, and whom they name. */
  private takeApart(
    read: WordsOfText,
    around: LookedAround,
    apart: ReadonlyArray<readonly [number, number]>,
    soFar: NamedSoFar,
    found: NameFound[],
  ): void {
    const already = found.length;
    for (const { first, last, found: both, isLabelled } of this.apartIn(read, around)) {
      // In "Dupont; Marie Dupont", the first is of another name than the two after it.
      const isOfAnother = ({ start, end }: NameFound): boolean =>
        found.some(
          (other) =>
            other.start < end && start < other.end && !(other.start === start && other.end === end),
        );
      if (!isLabelled && both.some(isOfAnother)) continue;
      const free = both.filter(
        ({ start, end, replacement }) =>
          replacement !== read.plain.slice(start, end) &&
          !found.some((other) => other.start < end && start < other.end) &&
          !apart.some(([from, to]) => from < end && start < to),
      );
      if (free.length === 0) continue;
      found.push(...free);
      if (isLongEnough(first.words.join(''))) soFar.add(first);
      soFar.add({ words: last.last.split(' '), written: last.written, last: true });
    }
    if (found.length > already) found.sort((a, b) => a.start - b.start);
  }

  /**
   * The last names a text of Japanese, Chinese or Korean holds, whose words
   * nothing parts: "佐藤様から" (`lastNamesInJapanese`). Put among what was
   * found already.
   */
  private takeInJapanese(
    text: string,
    { about, held: ofWhom, lasts }: LookedAround,
    found: NameFound[],
    everyForm: boolean,
    doubtful = false,
    soFar?: NamedSoFar,
  ): void {
    if (!isInJapanese(text) && !(everyForm && isInKorean(text))) return;
    const held = [...found];
    const names = lastNamesInJapanese(text, {
      about: lasts.map((of) => ({ last: of.last.normalize('NFC'), of, titled: of.titled })),
      isGiven: (given, { last }) =>
        ofWhom.some(({ everywhere }) => everywhere.people.has(`${this.fold(given)}|${last}`)),
      held: (last) => firstOf(ofWhom, (each) => each.lasts.named(this.fold(last))),
      everyForm,
      doubtful,
    });
    for (const { start, end: past, of, given } of names) {
      const end = given?.[1] ?? past;
      if (held.some((other) => other.start < end && start < other.end)) continue;
      const first = given && this.fold(text.slice(...given));
      const whole =
        first &&
        firstOf(ofWhom, ({ everywhere }) => person(everywhere, `${first}|${of.last}`, about));
      if (whole) {
        if (first) soFar?.add({ words: [first], written: whole.first });
        const between = isInJapanese(whole.last ?? whole.whole ?? '') ? '' : ' ';
        found.push({
          start,
          end,
          replacement: composed(whole.last, between, whole.first, whole),
          // "王" alone is a king as well: no half of 王伟 is looked for.
          ...(given && past - start > 1
            ? { halves: [text.slice(start, past), text.slice(...given)] }
            : {}),
        });
        continue;
      }
      found.push({
        start,
        end: past,
        replacement: of.written || REDACTED_VALUE_TOKEN,
        last: of.last,
      });
      if (given) {
        const [from, to] = given;
        found.push({ start: from, end: to, replacement: REDACTED_VALUE_TOKEN, beside: true });
      }
    }
    if (found.length > held.length) found.sort((a, b) => a.start - b.start);
  }

  /**
   * The given names of those the text is about, or has named, that one of
   * Japanese, Chinese or Korean writes alone, "美咲さんから電話", put among what
   * was found already (`givenNamesIn`).
   *
   * @param called - Their first names, those of one list before the next.
   * @param doubtful - Whether those that may be another word are taken as well.
   */
  private takeGiven(
    text: string,
    called: readonly ByFirstWord[],
    found: NameFound[],
    doubtful = false,
  ): void {
    if (called.every(({ size }) => size === 0)) return;
    if (!isInJapanese(text) && !isInKorean(text)) return;
    const given = called.flatMap((names) =>
      [...names.values()].flat().flatMap((of) => {
        const [name = '', ...more] = of.words;
        return more.length > 0 ? [] : [{ name: name.normalize('NFC'), of }];
      }),
    );
    const held = [...found];
    for (const { start, end, of, isSure } of givenNamesIn(text, given)) {
      if (!isSure && !doubtful) continue;
      if (held.some((other) => other.start < end && start < other.end)) continue;
      const replacement = of.written || REDACTED_VALUE_TOKEN;
      if (replacement === text.slice(start, end)) continue;
      found.push({ start, end, replacement, alone: of.words.join(' ') });
    }
    if (found.length > held.length) found.sort((a, b) => a.start - b.start);
  }

  /**
   * The full names of anyone it holds that a text of these letters writes in
   * one, "请联系张小明": of whom the text is not about, they may be words of it.
   */
  private fullInJapanese(text: string, about: About): NameFound[] {
    if (!isInJapanese(text) && !isInKorean(text)) return [];
    const { people, letters } = this.everywhere;
    if (letters.size === 0) return [];
    const keyFor = (last: string, given: string): string =>
      `${this.fold(given)}|${this.fold(last)}`;
    return fullNamesInJapanese(
      text,
      (letter) => letters.has(letter),
      (last, given) => people.has(keyFor(last, given)),
    ).flatMap(({ start, middle, end }) => {
      const key = keyFor(text.slice(start, middle), text.slice(middle, end));
      const who = person(this.everywhere, key, about);
      return who ? [{ start, end, replacement: composed(who.last, ' ', who.first, who) }] : [];
    });
  }

  /**
   * The names of those a text has named, each alone, where it names them
   * again: a first name in lower case too, "Spoke with Rémi. Close the rémi
   * file.", and a last name that is no word, "Mme Lindqvist called. Lindqvist
   * will call back."
   *
   * @param found - What was found already, first to last; those are put among it.
   */
  private takeAgain(
    read: WordsOfText,
    declined: WordsOfText | undefined,
    { theirs, others, lasts }: NamedSoFar,
    found: NameFound[],
    take: (at: number, match: Match | undefined, isFree: IsFree) => number,
  ): void {
    const { everyForm } = read;
    const held = [...found];
    let next = 0;
    let past = 0;
    // Between the name found already before a word and the one after it.
    const isFree: IsFree = (from, to) =>
      from >= Math.max(past, held[next - 1]?.end ?? 0) &&
      (next >= held.length || to <= held[next].start);
    for (let at = 0; at < read.count; at++) {
      while (next < held.length && held[next].end <= read.starts[at]) next++;
      if (next < held.length && held[next].start < read.ends[at]) continue;
      at = take(
        at,
        read.calledAt(at, theirs, everyForm ? NAMES_THEM_AGAIN : namesThemAgain) ??
          read.calledAt(at, others, everyForm ? NAMES_NO_OTHER : namesNoOther) ??
          (read.isStuck(at) ? undefined : matchOf(lastNameAgainAt(read, at, lasts))) ??
          (declined &&
            declinedAt(read, declined, at, SURELY, () => [
              undefined,
              declined.calledAt(at, theirs, NAMES_THEM_AGAIN) ??
                declined.calledAt(at, others, NAMES_NO_OTHER) ??
                matchOf(lastNameAgainAt(declined, at, lasts)),
            ])),
        isFree,
      );
      if (found.length > held.length) past = found[found.length - 1].end;
    }
    if (found.length > held.length) found.sort((a, b) => a.start - b.start);
  }

  /**
   * The person a text names and says nothing else, their first and last name
   * in either order with any sign between: read as words of a sentence, "mark
   * will" is a verb and "marie_dupont" a code.
   */
  private wholeText(read: WordsOfText, text: string, about: About): NameFound | undefined {
    const { count, words, starts, ends } = read;
    if (count < 2 || count > FIRST_WORDS + LAST_WORDS) return undefined;
    const start = starts[0];
    const end = ends[count - 1];
    if (/[\p{L}\p{N}]/u.test(text.slice(0, start) + text.slice(end))) return undefined;
    const splits = this.splitsOfAName(words);
    if (splits.length === 0) return undefined;
    for (let at = 1; at < count; at++) {
      if (!IN_A_WHOLE_TEXT.test(text.slice(ends[at - 1], starts[at]))) return undefined;
    }
    for (const at of splits) {
      const [one, other] = [words.slice(0, at), words.slice(at)];
      const whose = (key: string): Kept | undefined =>
        this.thingAbout(key, about) ?? person(this.everywhere, key, about);
      const kept = whose(keyOf(one, other));
      const turned = kept ?? whose(keyOf(other, one));
      if (!turned) continue;
      // "Purchase order", the subject of anyone's case.
      const isTheirs = about.has(idKey(turned.id)) && read.areCapitals(0, count - 1);
      if (turned.says && !isTheirs) continue;
      const between = text.slice(ends[at - 1], starts[at]);
      const [before, after] = kept ? [kept.first, kept.last] : [turned.last, turned.first];
      return { start, end, replacement: composed(before, between, after, turned) };
    }
    return undefined;
  }

  /** Where some words may be parted in two names it holds, in either order, by the first word of each. */
  private splitsOfAName(words: readonly string[]): number[] {
    const { begins } = this.everywhere;
    const bits = begins.get(words[0]) ?? 0;
    if (bits === 0) return [];
    const isOf = (each: number, length: number, shift: number, most: number): boolean =>
      length <= most && (each & (1 << (shift + length - 1))) !== 0;
    const splits: number[] = [];
    for (let at = 1; at < words.length; at++) {
      const others = begins.get(words[at]) ?? 0;
      const length = words.length - at;
      const isInOrder =
        isOf(bits, at, 0, FIRST_WORDS) && isOf(others, length, FIRST_WORDS, LAST_WORDS);
      const isTurned =
        isOf(bits, at, FIRST_WORDS, LAST_WORDS) && isOf(others, length, 0, FIRST_WORDS);
      if (isInOrder || isTurned) splits.push(at);
    }
    return splits;
  }

  /**
   * The longest name that starts at the word `at`, the word past its end, and what replaces it.
   *
   * @param doubtful - Whether words that may be a name or not are taken for one.
   * @param everyForm - Whether a word may be the two names of someone.
   */
  private matchAt(
    looked: Looked,
    read: WordsOfText,
    at: number,
    about: About,
    { doubtful = false, everyForm = true }: { doubtful?: boolean; everyForm?: boolean } = {},
  ): Match | undefined {
    const bits = looked.begins.get(read.words[at]) ?? 0;
    if (bits === 0) return this.matchDeclined(looked, read, at, about, doubtful);
    // The end of a compound name is another name: "Anne-Marie Dupont" is no Marie Dupont.
    if (read.joinAfter(at - 1) === 'hyphen' || read.isCutBefore(at)) return undefined;
    let best: Match | undefined;
    // Whoever wrote in is looked for apart in the texts about their message.
    const isAbout = ({ id }: Kept): boolean =>
      looked !== this.everywhere || (id !== '' && about.has(idKey(id)));
    /** Who has the two, or is written so: by a last name of theirs that a sentence says as well, with their capitals. */
    const whose = (
      [first, firstAt]: readonly [string, number],
      [last, lastAt]: readonly [string, number],
      between?: string,
    ): Kept | undefined => {
      const key = `${first}|${last}`;
      const kept = this.thingAbout(key, about) ?? person(looked, key, about, between);
      if (kept || !read.everyForm || !looked.inUse.has(key)) return kept;
      const own = last.slice(last.lastIndexOf(' ') + 1);
      const ownAt = lastAt + last.split(' ').length - 1;
      const isSaid = doubtful || (read.isCapital(firstAt) && read.isCapital(ownAt));
      return isSaid || readsAs(own) === 'name'
        ? personInUse(looked, key, about, between)
        : undefined;
    };
    const isName = (first: number, length: number, from: number, end: number, kept: Kept) => {
      const reading =
        kept.says && read.everyForm
          ? read.readsTheThing(first, from, end, isAbout(kept), kept.says)
          : read.reads(first, length, from, end, isAbout(kept));
      return reading === 'name' || (doubtful && reading === 'doubt');
    };
    const take = (
      end: number,
      kept: Kept,
      [first, last]: readonly [first: string, last: string],
      replacement: () => string,
    ): void => {
      // "Will Müller-Dupont" may be the name he took, or that of another: the
      // rules someone wrote leave it, unless the text is about him. "Please
      // grant long-term access" is no one's.
      const joined = isAbout(kept) ? undefined : read.joinedTo(at, end);
      if (joined !== undefined) {
        const says = everyForm ? read.saysJoined(last, at, end, joined) : 'words';
        if (says === 'words' || (says === 'doubt' && !doubtful)) return;
      }
      if (best !== undefined && end <= best.end) return;
      best = { end, replacement: replacement() };
      // The first word of what an address does not say is someone's may be a tool's.
      if (looked !== this.everywhere || kept.isNoOne) return;
      const { whole } = kept;
      best.last = { last, written: whole === undefined ? kept.last : lastOfWhole(whole) };
      if (!isLongEnough(first)) return;
      const written = whole === undefined ? kept.first : firstOfWhole(whole);
      best.called = { words: first.split(' '), written };
    };
    for (let length = 1; length <= FIRST_WORDS; length++) {
      if ((bits & (1 << (length - 1))) === 0) continue;
      const first = read.name(at, length);
      if (first === undefined) continue;
      const from = at + length;
      for (let middle = 0; middle <= MIDDLE_WORDS; middle++) {
        const last = from + middle;
        const join = read.joinAfter(last - 1);
        // "Marie. Dupont" may end a sentence between two people; a
        // verification reads it as hers, and so does the run.
        if (join !== 'space' && !(join === 'dot' && middle === 0)) {
          if (join === 'hyphen') continue;
          break;
        }
        const between = middle === 0 ? undefined : read.words.slice(from, last).join(' ');
        if (between?.length === 1 && !read.isInitial(from)) continue;
        eachLast(looked, read, last, (name, end) => {
          const kept = whose([first, at], [name, last], between);
          if (!kept || !isName(at, length, at, end, kept)) return;
          take(end, kept, [first, name], () =>
            composed(kept.first, read.between(last - 1), kept.last, kept),
          );
        });
      }
    }
    eachLast(looked, read, at, (last, from) => {
      const join = read.joinAfter(from - 1);
      if (join !== 'space' && join !== 'comma') return;
      const firstBits = looked.begins.get(read.words[from]) ?? 0;
      for (let length = 1; length <= FIRST_WORDS; length++) {
        if ((firstBits & (1 << (length - 1))) === 0) continue;
        const first = read.name(from, length);
        const kept = first === undefined ? undefined : whose([first, from], [last, at]);
        if (!kept || !isName(from, length, at, from + length, kept)) continue;
        let end = from + length;
        const aList = join === 'comma' && isFirstNameToo(last) && read.goesOnAsAList(end);
        if (aList && !doubtful) continue;
        // Their middle name after it goes with it: "DUPONT Marie Anne".
        const middle = kept.middle?.split(' ') ?? [];
        if (
          middle.length > 0 &&
          read.joinAfter(end - 1) === 'space' &&
          middle.every((word, index) => read.words[end + index] === word)
        ) {
          end += middle.length;
        }
        // "Зуев Владимир Иванович", whose father nobody recorded.
        else if (
          read.everyForm &&
          read.joinAfter(end - 1) === 'space' &&
          isAPatronymic(read.words[end])
        ) {
          end++;
        }
        take(end, kept, [first ?? '', last], () =>
          composed(kept.last, read.between(from - 1), kept.first, kept),
        );
      }
    });
    if (best || !everyForm) return best;
    return (
      (read.everyForm ? this.matchPast(looked, read, at, about, doubtful) : undefined) ??
      this.matchDeclined(looked, read, at, about, doubtful) ??
      ((bits & TOGETHER) === 0 ? undefined : togetherAt(looked, read, at, about))
    );
  }

  /** The contact typed for a service of that name whom a text is about: many a run holds, one for each account. */
  private thingAbout(key: string, about: About): Kept | undefined {
    if (this.things.size === 0) return undefined;
    for (const id of about) {
      const thing = this.things.get(id);
      if (thing?.key === key) return thing.kept;
    }
    return undefined;
  }

  /**
   * The two names of someone with what their record does not hold between them,
   * `Robert "Bob" Kesselring`, "Robert John Kesselring" (`namesBetween.ts`):
   * all of it goes. None where the first word is that of someone else held,
   * "Marie Martin Dupont" beside a Marie Martin.
   *
   * @param doubtful - As {@link matchAt} takes it.
   */
  private matchPast(
    looked: Looked,
    read: WordsOfText,
    at: number,
    about: About,
    doubtful: boolean,
  ): Match | undefined {
    for (const { name: first, end: from } of namesAt(looked.begins, read, at, 'first')) {
      let best: Match | undefined;
      for (const { last, says, kept: note } of lastNamesPast(read, from)) {
        eachLast(looked, read, last, (name, end) => {
          const key = `${first}|${name}`;
          const kept = person(looked, key, about) ?? personInUse(looked, key, about);
          if (!kept || kept.isNoOne || (best !== undefined && end <= best.end)) return;
          const own = name.slice(name.lastIndexOf(' ') + 1);
          const areNames = !isAWordToo(first) && readsAs(own) === 'name';
          const areWritten = read.isCapital(at) && read.isCapital(end - 1);
          const isSure =
            says === 'always' ? areNames || areWritten : says === 'of names' && areNames;
          if (!isSure && !doubtful) return;
          best = { end, replacement: composed(kept.first, ' ', kept.last, kept) };
          const { whole } = kept;
          const written = whole === undefined ? kept.first : firstOfWhole(whole);
          best.last = { last: name, written: whole === undefined ? kept.last : lastOfWhole(whole) };
          if (note) {
            best.around = {
              ...note,
              first: written || REDACTED_VALUE_TOKEN,
              last: best.last.written || REDACTED_VALUE_TOKEN,
            };
          }
          if (!isLongEnough(first)) return;
          best.called = { words: first.split(' '), written };
        });
      }
      if (best) return best;
    }
    return undefined;
  }

  /**
   * The two names of someone in a language that ends each by its role in the
   * sentence, "Письмо от Владимира Зуева", in either order, their father's
   * name or an initial among them (`declinedNames.ts`). The two have the same
   * ending, or are for someone to read again.
   */
  private matchDeclined(
    looked: Looked,
    read: WordsOfText,
    at: number,
    about: About,
    doubtful: boolean,
  ): Match | undefined {
    const here = read.formsAt(at);
    if (here === NO_FORM || read.joinAfter(at - 1) === 'hyphen') return undefined;
    const isBetween = (word: number): boolean =>
      read.joinAfter(word) === 'space' &&
      (isOfAFather(read.words[word]) || (read.words[word].length === 1 && read.isInitial(word)));
    let last = at + 1;
    while (last < at + 3 && isBetween(last)) last++;
    const theirs = (
      first: FormOfAName,
      own: FormOfAName,
      end: number,
      isTurned: boolean,
    ): Match | undefined => {
      if (first.name === own.name || !read.areOfOne(first, own, doubtful)) return undefined;
      const kept = person(looked, `${first.name}|${own.name}`, about);
      if (!kept || kept.isNoOne) return undefined;
      const [one, other] = isTurned ? [kept.last, kept.first] : [kept.first, kept.last];
      return {
        end,
        replacement: composed(one, ' ', other, kept),
        ...namedBy(kept, first.name, own.name),
      };
    };
    for (const first of read.joinAfter(at) === 'space' ? here : []) {
      for (const { form, end } of lastsAt(read, last)) {
        const found = theirs(first, form, end, false);
        if (found) return found;
      }
    }
    for (const { form: own, end } of lastsAt(read, at)) {
      if (read.joinAfter(end - 1) !== 'space') continue;
      const isFathers = read.joinAfter(end) === 'space' && isOfAFather(read.words[end + 1]);
      for (const first of read.formsAt(end)) {
        const found = theirs(first, own, isFathers ? end + 2 : end + 1, true);
        if (found) return found;
      }
    }
    return undefined;
  }
}

/** The last names a word of a text may be a form of, one of two halves a hyphen joins among them, "Новак-Зуевой". */
function* lastsAt(read: WordsOfText, at: number): Generator<{ form: FormOfAName; end: number }> {
  const forms = read.formsAt(at);
  if (read.joinAfter(at) === 'hyphen') {
    for (const { name: one } of forms) {
      for (const { name: other, roles } of read.formsAt(at + 1)) {
        yield { form: { name: `${one} ${other}`, roles }, end: at + 2 };
      }
    }
  }
  for (const form of forms) yield { form, end: at + 1 };
}

/** The half of a match a full name read otherwise than written is said by: whose names a text goes on to say. */
function namedBy(kept: Kept, first: string, last: string): Pick<Match, 'called' | 'last'> {
  const { whole } = kept;
  return {
    last: { last, written: whole === undefined ? kept.last : lastOfWhole(whole) },
    ...(isLongEnough(first)
      ? {
          called: {
            words: first.split(' '),
            written: whole === undefined ? kept.first : firstOfWhole(whole),
          },
        }
      : {}),
  };
}

/**
 * A name alone that its language ends otherwise than its record holds it,
 * "Позвонить Владимиру", on the records about its person, or after a title.
 *
 * With its capital it is theirs, but for a form that is a word as well, "Веры"
 * a faith's, and for a street of that name; without one, someone reads it again.
 *
 * @param declined - The text with each such word as a name ({@link WordsOfText.asDeclined}).
 * @param accepts - Whether what may be a word is taken as well.
 * @param ask - What stands there after a title, then by itself.
 */
function declinedAt(
  read: WordsOfText,
  declined: WordsOfText,
  at: number,
  accepts: typeof SURELY,
  ask: () => readonly [titled: Match | undefined, alone: Match | undefined],
): Match | undefined {
  const word = read.words[at];
  if (declined.words[at] === word || read.isStuck(at)) return undefined;
  if (isNamedAfterThem(read.plain.slice(Math.max(0, read.starts[at] - 40), read.starts[at]))) {
    return undefined;
  }
  const [titled, alone] = ask();
  if (titled) return titled;
  const says = read.isCapital(at) && !isAWordInThisForm(word) ? 'person' : 'either';
  return accepts(says) ? alone : undefined;
}

/** What the first of those asked that has an answer gives. */
function firstOf<T>(
  held: readonly RunNames[],
  ask: (names: RunNames) => T | undefined,
): T | undefined {
  for (const names of held) {
    const found = ask(names);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The longest of the names each of them finds at a word, the first of two as long. */
function longestOf(
  held: readonly RunNames[],
  ask: (names: RunNames) => Match | undefined,
): Match | undefined {
  let best: Match | undefined;
  for (const names of held) {
    const found = ask(names);
    if (found && (!best || found.end > best.end)) best = found;
  }
  return best;
}

/** The two names of someone run together in a word, "ZelmirandeQuorvath", and what takes its place. */
function togetherAt(
  looked: Looked,
  read: WordsOfText,
  at: number,
  about: About,
): Match | undefined {
  const token = read.plain.slice(read.starts[at], read.ends[at]);
  const found = togetherIn(looked, read.words[at], token, about);
  return found && { end: at + 1, ...found };
}

/** What a word that runs together the two names of someone becomes, and whose they are. */
function togetherIn(
  looked: Looked,
  word: string,
  token: string,
  about: About,
): Pick<NameFound, 'replacement' | 'together'> | undefined {
  const { people, together } = looked;
  const own = together.get(word);
  const splits = own
    ? [[own.firsts, own.lasts] as const]
    : Array.from({ length: Math.max(0, word.length - 1) }, (_, before) => before + 1).flatMap(
        (split) => {
          const [one, other] = [[word.slice(0, split)], [word.slice(split)]] as const;
          return [[one, other] as const, [other, one] as const];
        },
      );
  for (const [firsts, lasts] of splits) {
    const key = keyOf(firsts, lasts);
    const two = { first: firsts.join(''), last: lasts.join('') };
    const kept =
      people.has(key) && areLookedForTogether(two) ? person(looked, key, about) : undefined;
    if (!kept) continue;
    const { whole } = kept;
    const names = [
      whole === undefined ? kept.first : firstOfWhole(whole),
      whole === undefined ? kept.last : lastOfWhole(whole),
    ];
    if (word !== two.first + two.last) names.reverse();
    return {
      replacement: writtenTogether(token, names[0], names[1]),
      together: `${firsts.join(' ')} ${lasts.join(' ')}`,
    };
  }
  return undefined;
}

/** The records a record points at, and itself, by the first fifteen characters of their ids. */
function pointedAtBy(record: Readonly<Record<string, unknown>>): Set<string> {
  return new Set(Object.values(record).filter(mayBeAnId).map(idKey));
}

/** Each last name of those looked for that starts at a word, with the word past its end. */
function eachLast(
  { begins }: Looked,
  read: WordsOfText,
  at: number,
  each: (last: string, end: number) => void,
): void {
  const bits = ((begins.get(read.words[at]) ?? 0) & (TOGETHER - 1)) >> FIRST_WORDS;
  for (let length = 1; bits >> (length - 1) !== 0; length++) {
    if ((bits & (1 << (length - 1))) === 0) continue;
    const last = read.name(at, length);
    if (last !== undefined) each(last, at + length);
  }
}

/** The names of one of the two kinds that may start at a word, the longest first. */
function namesAt(
  begins: Looked['begins'],
  read: WordsOfText,
  at: number,
  which: 'first' | 'last',
): NameThere[] {
  const bits = begins.get(read.words[at]) ?? 0;
  const shift = which === 'first' ? 0 : FIRST_WORDS;
  const names: NameThere[] = [];
  for (let length = which === 'first' ? FIRST_WORDS : LAST_WORDS; length > 0; length--) {
    if ((bits & (1 << (shift + length - 1))) === 0) continue;
    const name = read.name(at, length);
    if (name !== undefined) names.push({ name, end: at + length });
  }
  return names;
}

/**
 * The person a text names: of those of the name, one its record is about,
 * else the first. With words between the two names, one whose middle name
 * they are, or whoever it is where they are one initial.
 */
function person(
  { people, inOneWord }: Looked,
  key: string,
  about: About,
  between?: string,
): Kept | undefined {
  let first: Kept | undefined;
  let further: Kept | undefined;
  for (
    let kept = people.get(key) ?? people.get(inOneWord.get(key) ?? '');
    kept !== undefined;
    kept = kept.next
  ) {
    if (between !== undefined && between.length > 1 && kept.middle !== between) continue;
    const id = idKey(kept.id);
    if ((about.near ?? about).has(id)) return kept;
    if (about.has(id)) further ??= kept;
    first ??= kept;
  }
  return further ?? first;
}

/** The same, of whoever has the first name and is written with the last one beside it, "lucia|ferrandiz". */
function personInUse(
  looked: Looked,
  key: string,
  about: About,
  between?: string,
): Kept | undefined {
  let first: Kept | undefined;
  for (const held of looked.inUse.get(key) ?? []) {
    const kept = person(looked, held, about, between);
    if (kept && about.has(idKey(kept.id))) return kept;
    first ??= kept;
  }
  return first;
}

/**
 * The initial of a first name and the letter written for it, as many pairs as
 * there are letters it stands for: "Ł. Nowak" is Łukasz, looked for as "lukasz".
 */
function initialsAs(first: string, written: string | null, everyLetter: boolean): string {
  const [letter = ''] = first;
  const each = everyLetter ? lettersTypedBy(letter) : [letter];
  return each.map((one) => initialsOf(one, written)).join('');
}

/** What someone is looked for by alone, each name written as whoever they are then is given it. */
function asWrittenThen({ last, called }: Alone, then: () => Alone | undefined): Alone {
  return {
    last: {
      ...last,
      get written() {
        return (then()?.last ?? last).written;
      },
      get initials() {
        return (then()?.last ?? last).initials;
      },
    },
    ...(called && {
      called: {
        ...called,
        get written() {
          return (then()?.called ?? called).written;
        },
      },
    }),
  };
}

/** The first of the two names the run writes for one held whole; null where it writes none. */
function firstOfWhole(whole: string | null | undefined): string | null {
  const [last, first] = (whole ?? '').split(/\s*,\s*/);
  return (first ?? last).trim().split(/\s+/)[0] || null;
}

/** The last of the two, likewise. */
function lastOfWhole(whole: string | null | undefined): string | null {
  const [last, first] = (whole ?? '').trim().split(/\s*,\s*/);
  if (first !== undefined) return last || null;
  return last.split(/\s+/).slice(1).join(' ') || last || null;
}

/**
 * What someone named whole is looked for by alone, in the texts about them:
 * their last name, their first one too where the name says a person or their
 * address does, and their last name after a civility alone where neither says
 * it, "Microsoft Teams" (`saysAPerson`).
 *
 * @param isTheirsByIt - Whether the address given beside it says the name is theirs.
 * @param everyLetter - As {@link initialsAs} takes it.
 */
function aloneOf(
  { firsts, lasts, says: thing }: Whole,
  kept: Kept,
  {
    isTheirsByIt = false,
    everyLetter = true,
  }: { isTheirsByIt?: boolean; everyLetter?: boolean } = {},
): Alone {
  const says =
    thing === 'thing'
      ? undefined
      : (saysAPerson(firsts, lasts) ?? (isTheirsByIt ? 'both' : undefined));
  const { whole } = kept;
  const isTurned = says === 'turned';
  const [first, last] = isTurned ? [lasts, firsts] : [firsts, lasts];
  // Of someone's record, each of the two is written for the words it stands for.
  const names =
    whole === undefined ? [kept.first, kept.last] : [firstOfWhole(whole), lastOfWhole(whole)];
  if (isTurned && whole === undefined) names.reverse();
  const isLookedFor = says !== undefined && !isNoOnesName(last);
  // "fake_1" is no first name to take a letter from.
  const isOneWord = whole !== undefined && !/\s/.test((whole ?? '').trim());
  const initials = isLookedFor
    ? initialsAs(first[0], isOneWord ? null : names[0], everyLetter)
    : '';
  return {
    last: {
      last: last.join(' '),
      written: names[1],
      ...(isLookedFor ? {} : { titled: true }),
      ...(initials === '' ? {} : { initials }),
    },
    ...((says === 'last' && !isTheirsByIt) || says === undefined || !isLongEnough(first.join(''))
      ? {}
      : { called: { words: first, written: names[0] } }),
  };
}

/**
 * What stands beside a last name found alone and goes with it: the other name
 * a hyphen joins to it, and their initial, "J. Lindqvist-Berg", or the first
 * name of someone of their family, whom the run does not hold, "Tor Lindqvist".
 */
function partsBeside(
  { plain: text, everyForm }: WordsOfText,
  start: number,
  end: number,
  initials = '',
): PartBeside[] {
  const joined = namesJoinedTo(text, start, end);
  const from = Math.min(start, ...joined.map((part) => part.start));
  const to = Math.max(end, ...joined.map((part) => part.end));
  const initial = initialBeside(text, from, to, initials);
  const others = initial
    ? [initial]
    : firstNamesBeside(text, from, to, everyForm).map(([first, past]) => ({
        start: first,
        end: past,
        replacement: REDACTED_VALUE_TOKEN,
      }));
  // With a first name or its initial, both halves are surely someone's.
  return [...(others.length > 0 ? namesJoinedTo(text, start, end, true) : joined), ...others];
}

/** A last name found alone, as any match is. */
function matchOf(found: LastNameFound | undefined): Match | undefined {
  if (!found) return undefined;
  const { of, end, until } = found;
  return { end, until, last: of, replacement: of.written || REDACTED_VALUE_TOKEN };
}

/** Two names as the run writes them, what stood between them kept; the token where it writes neither. */
function composed(
  one: string | null,
  between: string,
  other: string | null,
  { whole }: Pick<Kept, 'whole'>,
): string {
  if (whole !== undefined) {
    // Written "Perrin, Victor" in its field, as the name was typed there.
    const isTurned = whole?.includes(',') && !between.includes(',');
    const plain = isTurned ? `${firstOfWhole(whole) ?? ''} ${lastOfWhole(whole) ?? ''}` : whole;
    return plain?.trim() || REDACTED_VALUE_TOKEN;
  }
  if (one && other && one !== other) return `${one}${between}${other}`;
  return one || other || REDACTED_VALUE_TOKEN;
}

/**
 * The words a piece of a text runs together, one of them of a name; itself
 * where it is one word: a name the run holds, "Studio54", or the first name
 * of someone else, "JeanPaul Martin".
 */
function wordsRunTogether(
  piece: string,
  fold: Fold,
  isOfAName: (word: string) => boolean,
): string[] {
  const parts = piece.split(GLUED);
  if (parts.length === 1 || isOfAName(fold(piece))) return [piece];
  // "RobertKesselring12" is both of his names, and a number.
  const apart = piece.split(A_NUMBER_BESIDE);
  if (apart.length > 1 && apart.map(fold).some(isOfAName)) return apart;
  const words = parts.map(fold);
  const isAStart = (word: string, next: string | undefined): boolean =>
    next !== undefined &&
    /^\p{L}/u.test(word) &&
    /^\p{L}/u.test(next) &&
    (word.length < GLUED_FEWEST || isAParticle(word) || isAFirstName(word));
  const isOne = words.some((word, at) => isAStart(word, words[at + 1]));
  return !isOne && words.some(isOfAName) ? parts : [piece];
}

/** A space, by its code. */
const SPACE = 32;

/** The forms of a word that is none of a name. */
const NO_FORM: readonly FormOfAName[] = [];

/** Whether a letter stands on each side of a place of a word, from its start. */
const isBetweenLetters = (text: string, start: number, at: number): boolean =>
  /^\p{L}/u.test(text.slice(at, at + 2)) && /\p{L}$/u.test(text.slice(start, at));

/** The words of a text, folded, where each stands and how two of them are joined. */
class WordsOfText {
  readonly words: string[] = [];
  readonly starts: number[] = [];
  readonly ends: number[] = [];
  readonly plain: string;

  /** The same on its line, which a tag of a rich text cuts: "<b>the waters rose</b> by 3 cm". */
  private readonly line: string;

  /** Where the text starts on its line. */
  private readonly onItsLine: number;

  /** The words an address or a link starts right after, or ends with: no name runs over its edge. */
  private edges?: Set<number>;

  /** The words another one stands against, "ClientRobert": none is a name alone. */
  private stuck?: Set<number>;

  /** Those a letter is joined to that begins a word as often, "הכהן": alone, none is surely a name. */
  private unsure?: Set<number>;

  /** Where the mark of a note stands right after a word, "1" of "Robert<sup>1</sup> Kesselring": none is a word. */
  private marks?: Map<number, readonly [start: number, end: number]>;

  /** The names each word may be a form of, of those looked for (`declinedNames.ts`). */
  private forms?: Map<number, readonly FormOfAName[]>;
  /** Whether no word nor letter of the text says its language: only what both halves of a name of Poland end alike by does. */
  private readonly saysNoLanguage: boolean = false;

  /**
   * @param fold - How its words are compared to those of a name.
   * @param ahead - What stands right before the text on its line, of a part of a rich text.
   * @param apart - What no name is looked for in, start and end: an address, a link.
   * @param behind - What stands right after the text on its line, likewise.
   * @param everyForm - Whether every form a name is written in is read: an
   *   apostrophe and a space close a quote or a plural, "'Invoice 45' Marie
   *   Dupont", which rules someone wrote read as within a name.
   * @param isOfAName - Whether a word, folded, is of a name looked for, by which words run together are told apart.
   * @param isAPoles - Whether a word is of someone of Poland: a text of Polish is told by its words too.
   */
  constructor(
    private readonly text: string,
    private readonly fold: Fold,
    readonly ahead = '',
    apart: ReadonlyArray<readonly [number, number]> = [],
    behind = '',
    readonly everyForm = true,
    isOfAName?: IsOfAName,
    isAPoles?: IsOfAName,
  ) {
    this.plain = withPlainSeparators(text);
    const upToItsEnd = joinedOnALine(ahead, this.plain);
    this.onItsLine = upToItsEnd.length - this.plain.length;
    this.line = joinedOnALine(upToItsEnd, behind);
    // Most texts hold no other letter, and run no two words together.
    const isPlain = !OTHER_LETTER.test(this.plain);
    const isKorean = !isPlain && everyForm && isInKorean(this.plain);
    const mayBeGlued = everyForm && isOfAName !== undefined && HOLDS_GLUED.test(this.plain);
    const hasEndings = !isPlain && everyForm && isOfAName !== undefined && mayDecline(this.plain);
    const pieces = isPlain ? PIECE_IN_PLAIN : isKorean ? PIECE_IN_ANY : pieceOf(this.plain);
    for (const { 0: piece, index } of this.plain.matchAll(pieces)) {
      if (piece.startsWith('&')) continue;
      let start = index;
      const attached =
        hasEndings && !isOfAName(fold(piece)) ? partsAttached(piece, fold, isOfAName) : undefined;
      if (attached) {
        const { prefix, name, isSure } = attached;
        if (!isSure) (this.unsure ??= new Set()).add(this.count + 1);
        this.words.push(fold(prefix), name);
        this.starts.push(start, start + prefix.length);
        this.ends.push(start + prefix.length, start + piece.length);
        continue;
      }
      const parts = mayBeGlued ? wordsRunTogether(piece, fold, isOfAName) : undefined;
      for (let nth = 0; nth < (parts?.length ?? 1); nth++) {
        const part = parts?.[nth] ?? piece;
        if (everyForm && isOfAName && this.isAMark(part, start, parts?.[nth - 1], isOfAName)) {
          (this.marks ??= new Map()).set(this.count - 1, [start, start + part.length]);
          start += part.length;
          continue;
        }
        if (start > index && isBetweenLetters(this.plain, index, start)) {
          (this.stuck ??= new Set()).add(this.count - 1).add(this.count);
        }
        this.words.push(fold(part));
        this.starts.push(start);
        start += part.length;
        this.ends.push(start);
      }
    }
    for (const [start, end] of apart) {
      (this.edges ??= new Set()).add(this.wordsBefore(start) - 1).add(this.wordsBefore(end) - 1);
    }
    if (!isOfAName || !(hasEndings || (everyForm && isAPoles))) return;
    const language = decliningIn(this.plain, isAPoles !== undefined);
    if (language !== undefined) this.readForms(language, isOfAName);
    else if (isAPoles) {
      this.saysNoLanguage = true;
      this.readForms('polish', (word) => isAPoles(word) && isOfAName(word));
    }
  }

  /** Whether a number run together with a name looked for is the mark of a note, which another name follows: no word of the text. */
  private isAMark(
    part: string,
    start: number,
    before: string | undefined,
    isOfAName: (word: string) => boolean,
  ): boolean {
    if (part.length > MARK_MOST || !A_MARK.test(part) || this.count === 0) return false;
    const isPartedByATag = this.plain.slice(this.ends[this.count - 1], start) === PARTED;
    const name = before === undefined ? this.words[this.count - 1] : this.fold(before);
    if ((before === undefined && !isPartedByATag) || !isOfAName(name)) return false;
    return /^(?:[^\S\r\n]|,)/u.test(this.plain.slice(start + part.length, start + part.length + 1));
  }

  /** What replaces two names a mark stands between, on either side of it; undefined where none does. */
  aroundItsMark(found: NameFound, at: number, end: number): NameFound[] | undefined {
    if (this.marks === undefined) return undefined;
    for (let word = at; word < end - 1; word++) {
      const mark = this.marks.get(word);
      if (mark === undefined) continue;
      const sign = this.plain.slice(...mark);
      const split = found.replacement.indexOf(sign + this.plain.charAt(mark[1]));
      if (split < 0) return undefined;
      const { replacement } = found;
      return [
        { ...found, end: this.ends[word], replacement: replacement.slice(0, split) },
        {
          start: mark[1],
          end: found.end,
          replacement: replacement.slice(split + sign.length),
          beside: true,
        },
      ];
    }
    return undefined;
  }

  /** Note the names each word may be a form of, itself among them. */
  private readForms(language: Declining, isOfAName: IsOfAName): void {
    for (const [at, word] of this.words.entries()) {
      if (this.saysNoLanguage && !this.isCapital(at)) continue;
      const forms = formsOf(word, language).filter(({ name }) => isOfAName(name));
      if (isOfAName(word)) forms.unshift(itself(word, language));
      if (forms.length > 0) (this.forms ??= new Map()).set(at, forms);
    }
  }

  /** The names a word may be a form of, itself among them, in a language that ends them. */
  formsAt(at: number): readonly FormOfAName[] {
    return this.forms?.get(at) ?? NO_FORM;
  }

  /** Whether two words side by side, or what may be them, are the two halves of one name. */
  areOfOne(first: FormOfAName, last: FormOfAName, doubtful: boolean): boolean {
    if (!this.saysNoLanguage) return doubtful || standTogether(first, last);
    return doubtful ? standTogether(first, last) : areEndedAlike(first, last);
  }

  /**
   * The same text, each word that is no name looked for as the one it may be a
   * form of; undefined where none is, or where nothing says its language.
   *
   * @param doubtful - Whether that is for someone to read again, which a word alone always is there.
   */
  asDeclined(doubtful = false): WordsOfText | undefined {
    if (this.forms === undefined || (this.saysNoLanguage && !doubtful)) return undefined;
    const words = [...this.words];
    let isOther = false;
    for (const [at, [form]] of this.forms) {
      if (form.name === words[at]) continue;
      words[at] = form.name;
      isOther = true;
    }
    return isOther ? (Object.create(this, { words: { value: words } }) as WordsOfText) : undefined;
  }

  /** Whether what is joined to a word leaves in doubt that it is a name. */
  isUnsure(at: number): boolean {
    return this.unsure !== undefined && this.unsure.has(at);
  }

  /** How many words of the text end at one of its places or before it. */
  private wordsBefore(place: number): number {
    let low = 0;
    let high = this.count;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.ends[middle] <= place) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  get count(): number {
    return this.words.length;
  }

  /** Whether another word stands against it, with nothing between the two. */
  isStuck(at: number): boolean {
    return this.stuck !== undefined && this.stuck.has(at);
  }

  /** What the text holds between a word and the next one, an initial's dot left out. */
  between(at: number): string {
    const between = this.text.slice(this.ends[at], this.starts[at + 1]).replace(MARKED, '');
    return this.words[at].length === 1 ? between.replace(DOTTED, ' ') : between;
  }

  /** How a word is joined to the next one: undefined before the first, after the last, and at the edge of an address. */
  joinAfter(at: number): Join {
    if (at < 0 || at + 1 >= this.count || this.edges?.has(at)) return undefined;
    const [end, next] = [this.ends[at], this.starts[at + 1]];
    // What parts most words of a text.
    if (next === end + 1 && this.plain.charCodeAt(end) === SPACE) return 'space';
    const written = this.plain.slice(end, next);
    const between = this.everyForm
      ? written.replace(MARKED, '').replace(A_MARK_BEFORE, '')
      : written;
    if (SPACED.test(between)) return 'space';
    // An initial's dot joins two names as a space does; another ends a word
    // shortened, "St. John", or a sentence.
    if (DOTTED.test(between)) return this.words[at].length === 1 ? 'space' : 'dot';
    // "ל-Marie": what is joined to her name is none.
    if (HYPHEN.test(between)) {
      return this.everyForm && isAttachedByAHyphen(this.words[at]) ? undefined : 'hyphen';
    }
    if (APOSTROPHE.test(between)) return 'apostrophe';
    if (SIGNED.test(between)) return 'sign';
    return COMMA.test(between) ? 'comma' : undefined;
  }

  /** The word past a place of the text, from the word `at`. */
  pastOf(at: number, end: number): number {
    let past = at;
    while (past < this.count && this.starts[past] < end) past++;
    return past;
  }

  /** The other half of a name a hyphen joins to the words from `at` to `end`: "Will Müller-Dupont". */
  joinedTo(at: number, end: number): PartBeside | undefined {
    if (this.joinAfter(end - 1) !== 'hyphen') return undefined;
    const past = this.ends[end - 1];
    return namesJoinedTo(this.plain, this.starts[at], past, true).find(
      ({ start }) => start === past,
    );
  }

  /** What the names of someone, the words from `at` to `end`, say before the word a hyphen joins to them (`compoundWords.ts`). */
  saysJoined(last: string, at: number, end: number, joined: PartBeside): SaysJoined {
    const word = (nth: number): string => this.plain.slice(this.starts[nth], this.ends[nth]);
    const [, first = ''] = this.plain.slice(joined.start, joined.end).split(/[-\s]/);
    return saysJoined(last, [word(at), word(end - 1)], first);
  }

  private capitals: boolean | undefined;

  private honorific: boolean | undefined;

  /** Whether one of the words may be an honorific, "Sato-san". */
  get hasAnHonorific(): boolean {
    return (this.honorific ??= this.words.some(
      (word) => mayBeAnHonorific(word) || (this.everyForm && mayBeATitleAfter(word)),
    ));
  }

  /** Whether a word is the end of one an apostrophe parts, "O'Brien", and not of "d'Anne" nor after "the clients' ". */
  isCutBefore(at: number): boolean {
    if (this.joinAfter(at - 1) !== 'apostrophe' || ELIDED.test(this.words[at - 1])) return false;
    const isApart = /\s/.test(this.plain.charAt(this.starts[at] - 1));
    return !(this.everyForm && isApart) || BEGINS_ONE.test(this.words[at - 1]);
  }

  /** The name of `length` words that starts at a word, its words joined as a name's are. */
  name(at: number, length: number): string | undefined {
    if (at + length > this.count) return undefined;
    if (length === 1) return this.words[at];
    for (let next = at; next < at + length - 1; next++) {
      const join = this.joinAfter(next);
      if (join === undefined || join === 'comma') return undefined;
    }
    return this.words.slice(at, at + length).join(' ');
  }

  /**
   * The longest first name that stands alone at a word, of those a text is read for so.
   *
   * @param namesThem - Whether it names its person where it stands.
   */
  calledAt(
    at: number,
    called: ByFirstWord,
    namesThem: (text: string, start: number, end: number) => boolean,
  ): Match | undefined {
    let best: Match | undefined;
    if (this.isStuck(at)) return best;
    for (const one of called.get(this.words[at]) ?? []) {
      const { words, written } = one;
      if (best && at + words.length <= best.end) continue;
      const alone = words.join(' ');
      if (!this.everyForm && alone.length < ALONE_FEWEST) continue;
      const end = at + words.length;
      if (this.name(at, words.length) !== alone) continue;
      // Copied as read, it is written as the text has it.
      if (written && this.fold(written).replace(/[\s'\u2019-]+/g, ' ') === alone) continue;
      // On its line, "Bonjour <b>Rose</b>,": a word as often, told by what stands beside it.
      const [from, to] = [this.starts[at], this.ends[end - 1]].map((each) => this.onItsLine + each);
      if (!namesThem(this.line, from, to)) continue;
      // "Владимир Иванович", as one is called there, says who his father is.
      const isOfHis = this.everyForm && this.joinAfter(end - 1) === 'space';
      const past = isOfHis && isAPatronymic(this.words[end]) ? end + 1 : end;
      best = { end: past, replacement: written || REDACTED_VALUE_TOKEN, alone, called: one };
    }
    return best;
  }

  /** Whether no word of the sentence goes on at a word, past the one before it. */
  endsThere(at: number): boolean {
    if (this.joinAfter(at - 1) !== 'space') return true;
    return /[\r\n]/.test(this.plain.slice(this.ends[at - 1], this.starts[at]));
  }

  /** Whether a word is written with a capital. */
  isCapital(at: number): boolean {
    return /^\p{Lu}/u.test(this.text.slice(this.starts[at], this.ends[at]));
  }

  /** Whether two words are each written with a capital, or are the number of a room. */
  areCapitals(one: number, other: number): boolean {
    return [one, other].every((at) => this.isCapital(at) || /^\p{N}/u.test(this.words[at]));
  }

  /**
   * Whether a list of first names goes on at a word: "Martin, Rose and Paul",
   * three people, and never "Martin, Rose and Durand, Paul", nor
   * "Martin, Rose and Paul Durand", whose names are whole.
   */
  goesOnAsAList(at: number): boolean {
    if (this.joinAfter(at - 1) !== 'space' || at + 1 >= this.count) return false;
    if (!joinsAList(this.words[at]) || this.joinAfter(at) !== 'space') return false;
    if (!this.isCapital(at + 1)) return false;
    const join = this.joinAfter(at + 1);
    return join !== 'comma' && !(join !== undefined && this.isCapital(at + 2));
  }

  /** Whether a word of one letter is an initial: "Marie J. Dupont", never "Marie a dit". */
  isInitial(at: number): boolean {
    return this.isCapital(at) || this.plain.charAt(this.ends[at]) === '.';
  }

  /**
   * Whether a verb goes on past the word `end`, "will best serve you", "mark
   * green the paid lines", and not "call will long tomorrow".
   */
  private goesOnAsAVerb(first: number, end: number): boolean {
    if (this.joinAfter(end - 1) === 'space' && !isNoVerb(this.words[end])) return true;
    return this.joinAfter(first - 1) === 'space' && ASKED_FOR.has(this.words[first - 1]);
  }

  /** Whether a word starts a sentence, or a line. */
  private startsASentence(at: number): boolean {
    return at === 0 || /[.!?:;\r\n\u2022-]\s*$/.test(this.plain.slice(0, this.starts[at]));
  }

  /**
   * What the words of a match say that say a service, a role or a place
   * ("Help Desk", "San Marino"): the name of whoever a contact is, with their
   * capitals and in the texts about that contact, and themselves anywhere
   * else. Two that are only words of a language, "White Fox", may be someone's
   * there too: a name beside what says someone, else to read again.
   *
   * @param its - As {@link reads} takes them, and what the two words say.
   */
  readsTheThing(first: number, from: number, end: number, its: boolean, says: SaysAThing): Reading {
    const other = first === from ? end - 1 : from;
    if (its && this.areCapitals(first, other)) return 'name';
    if (says === 'thing') return 'words';
    const { plain, starts, ends, words } = this;
    return isSomeoneBeside(plain, starts[from], ends[end - 1], words[first]) ? 'name' : 'doubt';
  }

  /**
   * What the words of a match say: someone's name; words of the sentence; or
   * either, which nothing beside them tells ("doubt").
   *
   * They are a name but for a first and a last name that a sentence may say as
   * words, "will price", "luz roja", which want a capital to each or a word
   * beside them that says someone. A first name that is a verb is one before
   * any other last name: "will müller", "hope de la tour". After it, "Müller
   * will call" has its capital and its verb. In a text about the person
   * themselves they are their name, however they are written.
   *
   * @param first - Where the first name starts, and of how many words it is.
   * @param from - Where the match starts, and the word past its end.
   * @param its - Whether the text's record is about the person.
   */
  reads(first: number, length: number, from: number, end: number, its: boolean): Reading {
    const { words, plain, starts, ends } = this;
    const name = words[first];
    const last = first === from ? first + length : from;
    if (length === 1 && /^[a-z]$/.test(name)) {
      return this.isInitial(first) || (its && !/[aeiouy]/.test(name)) ? 'name' : 'words';
    }
    const [capital, lastCapital] = [this.isCapital(first), this.isCapital(last)];
    const two = end - from === 2;
    const verb = two && isAVerbToo(name);
    const saysTheVerb =
      first === from &&
      verb &&
      maySayTheVerb(name, words[last]) &&
      (!goesOnAfterTheVerb(name, words[last]) || this.goesOnAsAVerb(first, end));
    // "She will price it", "this will long remain", "the price will go up":
    // nothing in doubt, whoever the text is about.
    if (length === 1 && !capital && !lastCapital && isBeforeAVerb(name)) {
      const isSaid =
        first === from
          ? saysWillThere(plain, starts[first], name, words[last])
          : this.joinAfter(first - 1) === 'space' &&
            this.joinAfter(first) === 'space' &&
            isAWordOfASentence(words[from]) &&
            maySayTheVerb(name, words[end]);
      if (isSaid) return 'words';
    }
    const both: TwoWords = {
      text: this.line,
      start: this.onItsLine + starts[from],
      end: this.onItsLine + ends[end - 1],
      first: name,
      last: words[last],
      isTurned: first !== from,
      hasCapitals: () => (this.capitals ??= writesCapitals(this.line)),
    };
    if (its) return 'name';
    if (capital && lastCapital) return 'name';
    if (capital && first === from && last === end - 1 && isAVerbAfter(words[last])) {
      return isNamedWithOneCapital(both) ? 'name' : 'doubt';
    }
    if (!two) return 'name';
    const beside = (): Reading =>
      isSomeoneBeside(plain, starts[from], ends[end - 1], name) ? 'name' : 'doubt';
    if (bothAreWords(name, words[last])) return beside();
    if (sayTheWords(both)) return 'doubt';
    if (!verb) return 'name';
    if (first === from) {
      // "May brown spots appear?", "Will price the renewal".
      const opens = capital && this.startsASentence(first) && isAWordOfASentence(words[last]);
      if (!opens && !saysTheVerb) return 'name';
      return lastCapital && isBeforeAVerb(name) ? 'name' : beside();
    }
    if (capital) return isAWordOfASentence(words[last]) ? beside() : 'name';
    // "Müller will call", "müller, will you call": the verb goes on after it.
    if (this.joinAfter(end - 1) === 'space' && maySayTheVerb(name, words[end])) return 'words';
    const isAThing = sayWhatAThingMayDo(both);
    return lastCapital || isAThing || isAWordOfASentence(words[last]) ? beside() : 'name';
  }
}

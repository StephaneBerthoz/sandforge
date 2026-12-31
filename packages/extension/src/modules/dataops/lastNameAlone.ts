/**
 * Whether a last name that stands alone in a text says its person: "Mme
 * Lindqvist signale un colis perdu" kept the name of the contact the case is
 * about, whose own record was given another one.
 *
 * After a civility it is someone's, whatever word it is, "M. Petit", and of
 * anyone the run copies (`civilities`). Without one it is read only in the
 * texts about its person:
 * - a name that is no word goes whatever its case, "lindqvist a rappelé",
 *   "facture_lindqvist.pdf", "Lindqvist's order", "Lindqvists Paket";
 * - one a sentence may say, "Petit", "Long", "Costa" (`commonLastNames`), goes
 *   with its capital, in a text all in capitals as well; in lower case it is
 *   the word, "a long call", but beside what someone does or is called with,
 *   "petit a rappelé", "rappeler petit demain";
 * - the first word of a sentence has its capital from its place: "Long call
 *   with the client" is no Mr Long's, and "Long called" is. What nothing
 *   beside it tells is left there, and said by a verification;
 * - a small word of a sentence, "Le", "Do", "An", wants its capital and no
 *   name after it.
 *
 * What stays in any text: a saint, a street, "12 rue Lindqvist", a brand,
 * "Thomas Cook", a page or a date, "Page 3", "May 5".
 *
 * Within a name it is the person's as well where the text is about them:
 * "Lindqvist-Berg" may be the name she took. In any other text it is another
 * name, and stays.
 *
 * Pure: a text and where the name stands in it, what it says there out.
 */

import type { SaysThere } from './besideAWordName.js';
import { civilityBefore, isHonorificAfter, type Civility } from './civilities.js';
import {
  isAGermanWord,
  isALabel,
  isAWordOfWork,
  isOfTheCalendar,
  readsAs,
  type ReadsAs,
} from './commonLastNames.js';
import { isAPlaceToo, isFirstNameToo, isKnownByBoth, isNoVerb } from './commonWordNames.js';
import {
  BESIDE_REACH,
  CAPITAL,
  folded,
  isASaintBefore,
  isCalledBefore,
  isOfAnotherName,
  isSomeoneAfter,
} from './firstNameAlone.js';
import { isAFirstName } from './firstNamesKnown.js';
import { isAStreetsTitle, isTitleAfter, titleBefore, type SaidByATitle } from './titlesOfPeople.js';
import { saysItself, type SaysItself } from './wordItself.js';

/** A last name where it stands in a text. */
export interface LastNameThere {
  /** The text, its spaces and hyphens written as such (`withPlainSeparators`). */
  text: string;
  start: number;
  end: number;
  /** Its words, without their case nor their accents, its particles among them. */
  words: readonly string[];
  /** Whether these are some of its words alone, "Tour" of "de la Tour". */
  part?: boolean;
  /** Whether the "s" of a possession stands right after it: "Longs" of Mr Long. */
  isOwned?: boolean;
  /** What stood right before the text, of a rich text cut at its tags: "Mme " before "<b>Petit</b>". */
  ahead?: string;
  /**
   * Whether the titles no text is read for by the rules someone wrote call it
   * too (`titlesOfPeople`), and what stands beside the word it also is tells
   * it, "Colour: White" (`wordItself`).
   */
  everyTitle?: boolean;
}

/** A word joined by a hyphen to a name, before it or after: a part of another one. */
const HYPHEN_BEFORE = /[\p{L}\p{N}]-$/u;
const HYPHEN_AFTER = /^-[\p{L}\p{N}]/u;

/** A name with its capital after another, on one line. */
const CAPITAL_AFTER = /^[^\S\r\n]+(\p{Lu}[\p{L}\p{M}]*)/u;

/** The word right before a name, after spaces. */
const WORD_BEFORE = /(\p{L}[\p{L}\p{M}]*)[^\S\r\n]+$/u;

/** The word right after it. */
const WORD_AFTER = /^[^\S\r\n]+(\p{L}[\p{L}\p{M}]*)/u;

/**
 * What starts a sentence or a line before a word: nothing, the end of another
 * one, a bullet, a label or a dash, "Objet : Petit colis". The dot of a word
 * shortened ends none: "tél. Petit".
 */
const OPENS =
  /(?:^|[!?…:;•*>\r\n]|(?<!(?<![\p{L}\p{M}])(?:\p{L}|t[ée]l|r[ée]f|cf|ext|att|attn|resp|dir|ing|st|ste|svp|env|adj))\.|(?<=^|\s)[-\u2013\u2014])[\s"'\u2018\u2019\u201c\u201d«»([*_-]*$/iu;

/** A label after which a person stands: "Contact : Petit", "Kunde: Klein". */
const LABEL_OF_SOMEONE = new RegExp(
  '(?<![\\p{L}\\p{M}])(?:contact|contacto|contato|client|cliente|customer|caller|callers?|name|nom|nombre|nome|nachname|' +
    'last\\s+name|kunde|kundin|kontakt|ansprechpartner|patiente?|demandeure?|demandeuse|interlocuteur|' +
    'interlocutrice|appelante?|signataire|destinataire|exp[ée]diteur|requester|requestor|recipient|' +
    'sender|assignee|attn|attention|from|to|de|para|von|an|solicitante|titulaire|titular|owner|buyer|' +
    'b[ée]n[ée]ficiaire|employ[ée]e?|user|utilisateur|utilisatrice)[^\\S\\r\\n]*:[^\\S\\r\\n]*$',
  'iu',
);

/** What someone does right after their name, besides what a first name is read for (`isSomeoneAfter`). */
const DOES = new RegExp(
  "^[^\\S\\r\\n]+(?:(?:nous|vous|m['\u2019]|t['\u2019]|l['\u2019]|n['\u2019]|se|s['\u2019]|me|te|le|la)[^\\S\\r\\n]*)?" +
    '(?:(?:has|had|will|a|avait|est|hat|ha|havia|had|did|does|is)[^\\S\\r\\n]+(?:(?:not|bien|d[ée]j[àa]|encore|again|also|gestern|heute|bereits)[^\\S\\r\\n]+)?)?' +
    '(?:signale|signal[ée]|r[ée]clame|r[ée]clam[ée]|indique|indiqu[ée]|pr[ée]cise|pr[ée]cis[ée]|attend|attendait|relance|relanc[ée]|' +
    'informe|inform[ée]|transmet|transmis|propose|souhaiterait|aimerait|voudrait|pr[ée]f[èe]re|refuse|accepte|accept[ée]|rappellera|' +
    'appellera|appelait|passera|pass[ée]e?|venue?|revenue?|partie?|joignable|injoignable|contact[ée]e?|re[çc]u|envoy[ée]|pay[ée]|' +
    'r[ée]pondra|r[ée]sili[ée]|command[ée]|calling|emailed|mailed|phoned|reports|reported|complains|complained|requests|requested|' +
    'explains|explained|mentioned|mentions|claims|claimed|agreed|agrees|declined|refused|prefers|preferred|insists|insisted|' +
    'left|came|paid|sent|bought|ordered|cancell?ed|rang|spoke|thinks|believes|call|' +
    'angerufen|geschrieben|gemeldet|gesagt|bestellt|gek[üu]ndigt|bezahlt|ruft|meldet|m[öo]chte|bittet|fragt|w[üu]nscht|schreibt|' +
    'sagt|braucht|wartet|wollte|' +
    'llamado|escrito|dicho|pedido|solicitado|confirmado|llama|escribe|dice|pide|solicita|quiere|indica|informa|reclama|espera|' +
    'confirma|avisa|escribi[óo]|solicit[óo]|confirm[óo]|quer|pede|diz|escreveu|telefonou|solicitou|confirmou|informou|avisou|' +
    'reclamou|chiamato|scritto|chiede|vuole)(?![\\p{L}\\p{M}])',
  'iu',
);

/** Of what someone does, what is done to a thing as often: "Price confirmed", "Order sent". */
const DONE_TO_A_THING =
  /^[^\S\r\n]+(?:(?:a|has|est|is|was|hat|ha)[^\S\r\n]+)?(?:approved|confirmed|signed|sent|paid|cancell?ed|ordered|refused|declined|requested|reported|valid[ée]e?|confirm[ée]e?|sign[ée]e?|refus[ée]e?|envoy[ée]e?|pay[ée]e?|re[çc]ue?|command[ée]e?|contact[ée]e?|pass[ée]e?|bestellt|bezahlt|confirmado|solicitado|pedido|left|call)(?![\p{L}\p{M}])/iu;

/** Whether someone does something right after their name: "called", "a rappelé"; and not what is done to a thing as often, "Price confirmed". */
export function doesSomething(after: string): boolean {
  return mayDoSomething(after) && !DONE_TO_A_THING.test(after);
}

/** The same, what is done to a thing as often among it: "White refused". */
export function mayDoSomething(after: string): boolean {
  return isSomeoneAfter(after) || DOES.test(after);
}

/** A number right after a word, or right before it: "Page 3", "Case #0012", "May 5", "75008 Paris". */
const NUMBER_AFTER = /^[^\S\r\n]*(?:n[°ºo]\.?[^\S\r\n]*)?[#:.]?[^\S\r\n]*\d/iu;
const NUMBER_BEFORE = /\d(?:er|st|nd|rd|th|\.)?[^\S\r\n]+(?:de[^\S\r\n]+)?$/iu;

/**
 * A phone number right after a word, "Petit 06 12 34 56 78", "Long +44 20 7946
 * 0958": nine digits or more, or eight in groups that are no date nor two years.
 */
const PHONE_AFTER =
  /^[^\S\r\n]*[:,(-]?[^\S\r\n]*\(?(?:\+[^\S\r\n]?\d(?:[ .()/-]{0,2}\d){7}|\d(?:[ .()/-]{0,2}\d){8}|(?!20\d\d[ .-]20)\d{4}[ .-]\d{4}(?!\d)|\d{2}(?:[ .-]\d{2}){3}(?!\d))/u;

/** A day or an hour right after whom one calls: "Rappeler Petit 12/03", "Bonjour Petit, 14h30". */
const WHEN_AFTER =
  /^[^\S\r\n]*[:,(-]?[^\S\r\n]*(?:\d{1,2}(?:[/.-]\d{1,2}){1,2}(?:[/.-]?\d{2,4})?|\d{4}(?:-\d{2}){2}|\d{1,2}[^\S\r\n]?(?:h(?:\d{2})?|:\d{2}|[ap]\.?m))(?![\p{L}\p{N}])/iu;

/** What stands before a month, a day or a season: "in May", "depuis Mars", "im Mai". */
const BEFORE_A_DATE =
  /(?<![\p{L}\p{M}])(?:in|by|since|until|till|before|after|during|early|mid|late|next|last|this|every|on|en|depuis|fin|d[ée]but|mi|avant|apr[èe]s|courant|d[èe]s|le|ce|cet|cette|chaque|im|am|seit|bis|ab|vor|nach|n[äa]chste[nr]?|letzte[nr]?|desde|hasta|em|at[ée])[^\S\r\n]+$/iu;

/** The "'s" of a possession. */
const POSSESSED = /^['\u2019]s(?![\p{L}\p{M}])/iu;

/** What ends a name that stands apart on its line: nothing, a sign between two parts. */
const ENDS_ITS_PART = /^[^\S\r\n]*(?:$|[\r\n]|[-\u2013\u2014|/;,)\]][\s]|[.!?]?\s*$)/u;

/** A file, or a call to someone: what a last name in lower case is said with, "dossier petit", "call young". */
const NEAR_SOMEONE =
  /(?<![\p{L}\p{M}])(?:dossier|colis|client|cliente|contact|contrat|commande|facture|devis|rdv|famille|chez|avec|file|account|family|with|to|from|mit|von|bei|f[üu]r|akte|kunde|familie|con|de|para|familia|com|do|da)[^\S\r\n]+$/iu;

/** Whether what stands around a name has no capital, or nothing else: neither case tells anything there. */
const hasNoCapital = ({ before, after }: Beside): boolean => !/\p{Lu}/u.test(before + after);
const hasNoLowerCase = ({ before, after }: Beside): boolean =>
  !/\p{Ll}/u.test(before + after) && /\p{Lu}/u.test(before + after);

/** How a last name reads: as a word where each of its words is one, a particle beside another aside. */
export function lastNameReadsAs(words: readonly string[]): ReadsAs {
  if (words.length === 1) return readsAs(words[0]);
  return words.some((word) => readsAs(word) === 'name') ? 'name' : 'word';
}

/** What stands beside a name, on both sides. */
interface Beside {
  before: string;
  after: string;
}

/** What stands beside a name in its text, what came right before a part of a rich text among it. */
function besideOf({ text, start, end, ahead = '' }: LastNameThere): Beside {
  const near = text.slice(Math.max(0, start - BESIDE_REACH), start);
  return {
    before: start < BESIDE_REACH ? (ahead + near).slice(-BESIDE_REACH) : near,
    after: text.slice(end, end + BESIDE_REACH),
  };
}

/** Whether a word has its capital, one after a particle: "de la Tour" as "De La Tour". */
function hasItsCapital(name: string, words: readonly string[]): boolean {
  if (words.length === 1) return CAPITAL.test(name);
  const written = name.match(/[\p{L}\p{M}]+/gu) ?? [];
  return CAPITAL.test(written[written.length - 1] ?? '');
}

/** Whether a word starts a sentence, or what stands for one. */
export function opensASentence(before: string): boolean {
  return OPENS.test(before);
}

/** What a last name a sentence may say as well says where it stands with its capital, or in a text about its person. */
function wordSays(there: LastNameThere, beside: Beside, itself: SaysItself): SaysThere {
  const { text, start, end, words } = there;
  const { before, after } = beside;
  const name = text.slice(start, end);
  const last = words[words.length - 1];
  const place = isAPlaceToo(last);
  if (PHONE_AFTER.test(after) && hasItsCapital(name, words)) return 'person';
  if (words.length === 1) {
    const isCalled = WHEN_AFTER.test(after) && isCalledBefore(before) && !isOfTheCalendar(last);
    if (isCalled && hasItsCapital(name, words)) return 'person';
    if (NUMBER_AFTER.test(after)) return 'word';
    if (isOfTheCalendar(last) && (NUMBER_BEFORE.test(before) || BEFORE_A_DATE.test(before))) {
      return 'word';
    }
    if (place && /\d{4,}[^\S\r\n]+$/.test(before)) return 'word';
  }
  if (LABEL_OF_SOMEONE.test(before)) return 'person';
  const acts = isSomeoneAfter(after) || DOES.test(after);
  if (acts && !DONE_TO_A_THING.test(after)) return 'person';
  const next = folded(WORD_AFTER.exec(after)?.[1] ?? '');
  const called = isCalledBefore(before) && !/,\s+$/.test(before);
  // "Rappeler petit demain", "call young.": nothing else is called there.
  if (called && (next === '' || isNoVerb(next))) return 'person';
  if (!hasItsCapital(name, words)) {
    if (acts || called || NEAR_SOMEONE.test(before) || hasNoCapital(beside)) return 'either';
    return 'word';
  }
  // "Tour" with its capital says a tower as soon as "de la Tour".
  if (there.part || itself === 'either') return 'either';
  if (!opensASentence(before)) return 'person';
  // Alone on its line, or between two signs, "Relance - Petit - 12/03"; or theirs, "Young's order".
  return ENDS_ITS_PART.test(after) || POSSESSED.test(after) ? 'person' : 'either';
}

/** What a small word of a sentence says: someone, with its capital in the middle of one, no name after it. */
function smallWordSays({ text, start, end }: LastNameThere, beside: Beside): SaysThere {
  const { before, after } = beside;
  if (!CAPITAL.test(text.slice(start, end)) || hasNoLowerCase(beside)) return 'word';
  if (PHONE_AFTER.test(after)) return 'person';
  if (CAPITAL_AFTER.test(after) || NUMBER_AFTER.test(after)) return 'word';
  if (LABEL_OF_SOMEONE.test(before)) return 'person';
  const acts = isSomeoneAfter(after) || DOES.test(after);
  if (opensASentence(before)) return acts || ENDS_ITS_PART.test(after) ? 'person' : 'word';
  return 'person';
}

/** Whether a last name after a civility is the start of another one: "Mme Le Goff", "M. Martin Dubois", "Mme Petit-Jean". */
function goesOnAsAnotherName(words: readonly string[], after: string): boolean {
  if (HYPHEN_AFTER.test(after)) return true;
  const next = CAPITAL_AFTER.exec(after)?.[1];
  if (next === undefined || words.length > 1) return false;
  if (!isFirstNameToo(words[0]) && readsAs(words[0]) !== 'small') return false;
  const word = folded(next);
  return readsAs(word) === 'name' && !isAWordOfWork(word) && !isALabel(word);
}

/** The dot of a civility cut short, "Sr. " or "D.ª ". */
const DOTTED = /(?:\.[ªa]?|ª)[^\S\r\n]*$/u;

/** A word with its capital right before a name, a first name joined by a hyphen among them. */
const NAME_BEFORE =
  /(?<![\p{L}\p{M}\p{N}'\u2019-])(\p{Lu}[\p{L}\p{M}]*)(?:-\p{Lu}[\p{L}\p{M}]*)?[^\S\r\n]+$/u;

/** The civility before a first name and a last one: "vu avec M. Tor Lindqvist". */
function civilityBeforeAFirstName(before: string, capital: boolean): Civility | undefined {
  const first = capital ? NAME_BEFORE.exec(before) : null;
  if (!first || !isAFirstName(folded(first[1]))) return undefined;
  return civilityBefore(before.slice(0, first.index)) === 'sure' ? 'sure' : undefined;
}

/** The title before a last name, or before a first name and it: "Capt. Tor Lindqvist". */
function titleOf(
  { text, start, end, words }: LastNameThere,
  { before, after }: Beside,
  capital: boolean,
): SaidByATitle | undefined {
  const name = text.slice(start, end);
  const title = titleBefore(before, name, after);
  if (title !== undefined || !capital) {
    // "The general manager", a service typed as a last name.
    const isAThing = title === 'weak' && words.some((word) => isAWordOfWork(word));
    return isAThing ? undefined : title;
  }
  const first = NAME_BEFORE.exec(before);
  if (!first || !isAFirstName(folded(first[1]))) return undefined;
  const says = titleBefore(before.slice(0, first.index), first[1], after);
  return says === 'sure' || says === 'written' ? 'sure' : undefined;
}

/**
 * What a last name says after a civility: a person of that name, whoever it
 * is; undefined where no civility stands there.
 *
 * @param its - Whether the text is about the person who has it.
 */
export function saysAfterACivility(there: LastNameThere, its: boolean): SaysThere | undefined {
  const { text, start, end, words } = there;
  const beside = besideOf(there);
  const { before, after } = beside;
  if (isHonorificAfter(after) || (there.everyTitle && isTitleAfter(after))) return 'person';
  const reads = lastNameReadsAs(words);
  const capital = hasItsCapital(text.slice(start, end), words);
  const civility =
    civilityBefore(before) ??
    civilityBeforeAFirstName(before, capital) ??
    (there.everyTitle ? titleOf(there, beside, capital) : undefined);
  if (civility === undefined) return undefined;
  if (reads === 'small' && !capital) return undefined;
  if (its && (capital || reads === 'name')) {
    return reads === 'small' && goesOnAsAnotherName(words, after) ? undefined : 'person';
  }
  if (goesOnAsAnotherName(words, after)) return undefined;
  // "12 rue du Docteur Roux", on the case of someone else: the street is no one's.
  if (there.everyTitle && isAStreetsTitle(before)) return undefined;
  if (civility === 'unsure') return capital || reads === 'name' ? 'either' : undefined;
  if (civility === 'sure' || reads === 'name') return 'person';
  if (capital) return civility === 'written' ? 'person' : 'either';
  // "Sr. boucher" typed in haste, and "Miss long delays" a verb.
  if (civility !== 'written' || !DOTTED.test(before)) return undefined;
  return its ? 'person' : 'either';
}

/**
 * What a last name says where no civility calls it, in a text about its
 * person: see the module's comment.
 */
export function saysInTheirText(there: LastNameThere): SaysThere {
  const { text, start, end, words } = there;
  const beside = besideOf(there);
  const reads = lastNameReadsAs(words);
  if (isAPartOfNoOnes(there, beside)) return 'word';
  if (reads === 'name') return 'person';
  const isCapital = CAPITAL.test(text.slice(start, end));
  const itself = there.everyTitle && isCapital ? itselfThere(there) : undefined;
  if (itself === 'word') return 'word';
  if (HYPHEN_BEFORE.test(beside.before) || HYPHEN_AFTER.test(beside.after)) {
    return hasItsCapital(text.slice(start, end), words) ? 'either' : 'word';
  }
  if (there.isOwned && !isAGermanWord(words[words.length - 1])) {
    // "Prices" and "Petits" are more of a thing: a German noun alone takes the "s" of its person.
    return hasItsCapital(text.slice(start, end), words) ? 'either' : 'word';
  }
  return reads === 'small' ? smallWordSays(there, beside) : wordSays(there, beside, itself);
}

/** What a last name of one word says of the word it also is. */
function itselfThere({ text, start, end, words, isOwned }: LastNameThere): SaysItself {
  if (words.length > 1 || isOwned) return undefined;
  const after = text.slice(end, end + BESIDE_REACH);
  const mayAct = mayDoSomething(after);
  const acts = mayAct && doesSomething(after);
  return saysItself({ text, start, end, word: words[0], acts, mayAct });
}

/**
 * Whether a last name, with its capital or without, is the word it also is and
 * no one, in a text of its person's own record, where it is replaced else
 * wherever it stands: "Colour: White", "Sent: Monday, May 4", "list price".
 *
 * @param text - The text, its spaces and hyphens written as such (`withPlainSeparators`).
 */
export function saysTheWordItself(text: string, start: number, end: number): boolean {
  const name = text.slice(start, end);
  const words = (name.match(/[\p{L}\p{M}]+/gu) ?? []).map(folded);
  if (words.length !== 1 || lastNameReadsAs(words) === 'name') return false;
  const there: LastNameThere = { text, start, end, words, everyTitle: true };
  // "I saw you", on the record of Mr You.
  const isSmall = lastNameReadsAs(words) === 'small' && !CAPITAL.test(name);
  const itself = isSmall ? 'word' : itselfThere(there);
  if (itself === undefined || saysAfterACivility(there, true) === 'person') return false;
  return itself === 'word' || saysInTheirText(there) !== 'person';
}

/** An article or a "this" before a thing, of the languages that put none before a last name, in lower case. */
const ARTICLE_BEFORE =
  /(?<![\p{L}\p{M}])(?:the|an?|this|le|la|les|une?|des|du|aux?|ces?|cet|cette|el|los|las|una|unos|unas|al|del|este|esta|os?|as|uma|do|da|dos|das|il|lo|gli)[^\S\r\n]+$/iu;

/** What one calls by whose it is, in English: "the long file" may be Mr Long's, and "a long call" is not. */
const THE = /(?<![\p{L}\p{M}])the[^\S\r\n]+$/iu;
const A = /(?<![\p{L}\p{M}])an?[^\S\r\n]+$/iu;
const THEIR_THING =
  /^[^\S\r\n]+(?:accounts?|appointments?|calls?|cases?|contracts?|deals?|emails?|files?|folders?|invoices?|meetings?|messages?|orders?|parcels?|quotes?|requests?|tickets?|visits?)(?![\p{L}\p{M}])/iu;

/**
 * Whether a last name in lower case is the word it also is and no one, in a
 * text of its person's own record, where it is replaced else wherever it
 * stands: after its article, "le marchand de fleurs", "a long call"; or, of
 * one with a particle, before the rest of another name, "la tour Eiffel".
 *
 * @param text - The text, its spaces and hyphens written as such (`withPlainSeparators`).
 */
export function saysTheirWord(text: string, start: number, end: number): boolean {
  const name = text.slice(start, end);
  if (/\p{Lu}/u.test(name)) return false;
  const words = (name.match(/[\p{L}\p{M}]+/gu) ?? []).map(folded);
  if (words.length === 0 || lastNameReadsAs(words) === 'name' || name.includes('-')) return false;
  const { before, after } = besideOf({ text, start, end, words });
  const says = saysInTheirText({ text, start, end, words });
  // No one is "a long" of English, whatever comes after.
  if (says === 'either' && words.length === 1) return A.test(before);
  if (says !== 'word') return false;
  if (words.length > 1) return CAPITAL_AFTER.test(after);
  return ARTICLE_BEFORE.test(before) && !(THE.test(before) && THEIR_THING.test(after));
}

/** Whether a last name is a part of what is no one's: a saint, a street, a brand known by its two names. */
function isAPartOfNoOnes(there: LastNameThere, { before, after }: Beside): boolean {
  const { text, start, end, words } = there;
  const previous = folded(WORD_BEFORE.exec(before)?.[1] ?? '');
  if (words.length === 1 && isKnownByBoth(previous, words[0])) return true;
  if (isASaintBefore(before)) return true;
  // Joined to another by a hyphen, it may be the name they took: "Lindqvist-Berg".
  if (HYPHEN_BEFORE.test(before) || HYPHEN_AFTER.test(after)) return false;
  return isOfAnotherName(text, start, end);
}

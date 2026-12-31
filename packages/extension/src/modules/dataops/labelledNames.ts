/**
 * The first and the last name of someone that a text writes each by itself:
 * under its own label, "First Name: Robert\nLast Name: Kesselring", as a web
 * form sends them to a case with no contact; or each in its own cell,
 * "'Robert', 'Kesselring'", "Robert;Kesselring", "**Robert** **Kesselring**".
 * A name was read by its two words side by side, and neither of these was one.
 *
 * - A label says which of the two follows it, in the languages the texts are
 *   read in, whatever writes it: the key of a JSON, "firstName", an API name,
 *   `First_Name__c`, a column, an element or an attribute of an XML. One that
 *   says something else as well, "First", "Nom", needs a sign after it. Both
 *   labels stand in the text, a few lines from each other at most, in either
 *   order.
 * - Two cells side by side are someone's where their last name is no word of
 *   a sentence nor a first name as well, "Paul;Martin", or where the text says
 *   above that these are first and last names, "prenom,nom". Two that tags
 *   alone part, "<td>Robert</td><td>Kesselring</td>", want it said above.
 *
 * Pure: words, where they stand and the names they may begin, whom they are
 * out.
 */

import { bothAreWords, isFirstNameToo } from './commonWordNames.js';
import { isAParticle, readsAs } from './commonLastNames.js';
import type { PageTag } from './pageTags.js';

/** Which of the two names a label says. */
type Says = 'first' | 'last';

const setOf = (words: string): readonly string[] => words.trim().split(/\s+/);

/** Labels that say nothing else, in one word, without their case nor their accents. */
const FIRST = setOf(`
  firstname fname givenname givennames forename forenames prenom prenoms vorname vornamen rufname
  voornaam voornamen fornavn fornamn etunimi imie jmeno nombredepila primernombre primeironome
`);
const LAST = setOf(`
  lastname lname surname surnames familyname nachname nachnamen familienname zuname apellido
  apellidos primerapellido cognome sobrenome apelido ultimonome achternaam efternavn etternavn
  efternamn sukunimi nazwisko prijmeni nomdefamille \u0444\u0430\u043c\u0438\u043b\u0438\u044f
  \u03b5\u03c0\u03c9\u03bd\u03c5\u03bc\u03bf \u03b5\u03c0\u03b9\u03b8\u03b5\u03c4\u03bf
  \u82d7\u5b57 \u59d3\u6c0f
`);

/** Those that say something else as often, or a whole name: a sign goes after them. */
const FIRST_OR_ELSE = setOf(`
  first given nombre nombres nome \u0438\u043c\u044f \u03bf\u03bd\u03bf\u03bc\u03b1 \u540d
  \u540d\u524d \uc774\ub984
`);
const LAST_OR_ELSE = setOf('last family nom name \u59d3 \uc131');

/** What a label says, and whether it wants its sign. */
interface Label {
  says: Says;
  wantsASign: boolean;
  /** The words it is one with alone: "nom de famille", "ultimo nome". */
  rest?: readonly string[];
}

const labelsOf = (words: readonly string[], says: Says, wantsASign: boolean) =>
  words.map((word): [string, Label] => [word, { says, wantsASign }]);

const LABELS: ReadonlyMap<string, Label> = new Map([
  ...labelsOf(FIRST, 'first', false),
  ...labelsOf(LAST, 'last', false),
  ...labelsOf(FIRST_OR_ELSE, 'first', true),
  ...labelsOf(LAST_OR_ELSE, 'last', true),
  ['ultimo', { says: 'last', wantsASign: false, rest: ['nome'] }],
  ['primeiro', { says: 'first', wantsASign: false, rest: ['nome'] }],
  ['primer', { says: 'first', wantsASign: false, rest: ['nombre'] }],
]);

/** One that a name of a field ends with: "contactFirstName", "SuppliedLastname". */
const ENDS_WITH_ONE = /(?:(first|given|fore)|(?:last|family|sur))name$/;

/** What makes one that needs no sign of the words before it: "first name", "nom de famille". */
const NAME = /^names?$/;
const OF_THE_FAMILY = ['de', 'famille'];

/** What a label ends with: the end of an API name, a plural in brackets, what an attribute or a key says its value by. */
const AFTER_A_LABEL = /^(?:c|r|s|value|val|content|answer)$/;

/** What stands for a tag that says nothing, a character for each of its own. */
const TAG = '\ue000';

/** What parts a label from its value: no letter, few signs; a tag counts for one, and so do its spaces. */
const FEW_SIGNS = 8;
const A_SIGN = /[:=>|;\t\n\ue000\uff1a\uff1d]|,$/;

/** How far one of the two may be from the other, in characters. */
const REACH = 400;

/** How many labels of the other kind are asked on each side of one. */
const NEAREST = 3;

/** The words of a text, folded, and where each stands. */
export interface WordsRead {
  readonly words: readonly string[];
  readonly plain: string;
  readonly starts: readonly number[];
  readonly ends: readonly number[];
}

/** A name that may stand at a word: its words, folded, and the word past its end. */
export interface NameThere {
  name: string;
  end: number;
}

/** The names looked for. */
export interface NamesLookedFor<P> {
  /** The first names that may start at a word, and the last names. */
  firstsAt: (at: number) => readonly NameThere[];
  lastsAt: (at: number) => readonly NameThere[];
  /** Who has the two; undefined for no one. */
  whose: (first: string, last: string) => P | undefined;
  /** Whether the text is about them: their names say no word there. */
  isAbout: (who: P) => boolean;
}

/** One of the two names, where it stands by its words. */
export interface NameApart extends NameThere {
  at: number;
}

/** Someone whose two names a text writes apart. */
export interface NamedApart<P> {
  who: P;
  first: NameApart;
  last: NameApart;
  /** Whether nothing else is said there: "Paul;Martin" may be two people. */
  isSure: boolean;
  /** Whether a label says each of the two: beside one another in their cells, either may be of another name. */
  isLabelled?: true;
}

/** A label of a text, and the word its value starts at. */
interface LabelThere extends Label {
  value: number;
}

const gapAfter = ({ plain, starts, ends }: WordsRead, at: number): string =>
  plain.slice(ends[at], starts[at + 1]);

/** Whether the words from `at` are some others. */
function goesOnAs(words: readonly string[], at: number, rest: readonly string[]): boolean {
  return rest.every((each, next) => words[at + next] === each);
}

/** The label a word begins, by what it says and its last word. */
function labelAt(words: readonly string[], at: number): (Label & { end: number }) | undefined {
  const word = words[at]!;
  const label = LABELS.get(word);
  if (!label) {
    const ends = word.length > 8 && word.endsWith('name') ? ENDS_WITH_ONE.exec(word) : null;
    return ends ? { says: ends[1] ? 'first' : 'last', wantsASign: false, end: at } : undefined;
  }
  const { says, wantsASign, rest } = label;
  if (rest) {
    const isWhole = goesOnAs(words, at + 1, rest);
    return isWhole ? { says, wantsASign, end: at + rest.length } : undefined;
  }
  if (word === 'nom' && goesOnAs(words, at + 1, OF_THE_FAMILY)) {
    return { says, wantsASign: false, end: at + OF_THE_FAMILY.length };
  }
  // "Last name", and never "Name name".
  const isWhole = wantsASign && word !== 'name' && NAME.test(words[at + 1] ?? '');
  return isWhole ? { says, wantsASign: false, end: at + 1 } : { says, wantsASign, end: at };
}

/** Which of the two names an answer of a link's question is, by what it is named: "contact[firstName]", "last_name". */
export function saysOneOfTheTwo(answer: string): 'first' | 'last' | undefined {
  const words = answer
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
  while (words.length > 1 && AFTER_A_LABEL.test(words.at(-1)!)) words.pop();
  for (let at = 0; at < words.length; at++) {
    const label = labelAt(words, at);
    if (label?.end === words.length - 1) return label.says;
  }
  return undefined;
}

/** The labels of a text with the value of each, first to last. */
function labelsIn(read: WordsRead): LabelThere[] {
  const { words } = read;
  const found: LabelThere[] = [];
  for (let at = 0; at < words.length; at++) {
    const label = labelAt(words, at);
    if (!label) continue;
    let { end } = label;
    let gap = '';
    while (end + 1 < words.length && AFTER_A_LABEL.test(words[end + 1]!))
      gap += gapAfter(read, end++);
    if (end + 1 >= words.length) break;
    gap += gapAfter(read, end);
    at = end;
    if (label.wantsASign && !A_SIGN.test(gap)) continue;
    if (gap.length > FEW_SIGNS && gap.replace(/\ue000+|\s+/g, ' ').length > FEW_SIGNS) continue;
    found.push({ says: label.says, wantsASign: label.wantsASign, value: end + 1 });
  }
  return found;
}

/** What closes a value and what opens one: quotes, brackets, the marks of a message. */
const CLOSES = String.raw`["'\u2019\u201d\u00bb*_~\u0060\])}\\]{0,3}`;
const OPENS = String.raw`["'\u2018\u201c\u00ab*_~\u0060[({\\]{0,3}`;

/**
 * What stands between two cells: a semicolon or a bar, a comma with no space
 * after it, a comma or nothing between two quotes, the marks that make each
 * of two words bold, tags alone. "Robert, Kesselring" is a list.
 */
const A_CELL = new RegExp(
  '^(?:' +
    [
      String.raw`${CLOSES}\s*[;|]\s*${OPENS}`,
      `${CLOSES},${OPENS}`,
      String.raw`\\?["'\u2019\u201d\u00bb][\])}]?\s*,?\s*[[({]?\\?["'\u2018\u201c\u00ab]`,
      String.raw`(?=\s*[*_~\u0060])[*_~\u0060]{0,3}[^\S\r\n]+[*_~\u0060]{0,3}`,
      String.raw`\s*\ue000[\ue000\s]*`,
    ].join('|') +
    ')$',
  'u',
);

/** The marks of a message and the space between two words. */
const ONLY_MARKS = /^[*_~\u0060]*[^\S\r\n]+[*_~\u0060]*$/;

/** The space, and the end of a sentence or a comma before one: what follows most words of a text. */
const [SPACE, COMMA, DOT] = [32, 44, 46];

/** Whether another cell begins right after a word. */
function isACellAfter(read: WordsRead, at: number): boolean {
  const { plain, starts, ends } = read;
  const end = ends[at]!;
  const next = plain.charCodeAt(end);
  if (next === SPACE && starts[at + 1] === end + 1) return false;
  if ((next === COMMA || next === DOT) && plain.charCodeAt(end + 1) === SPACE) return false;
  return A_CELL.test(plain.slice(end, starts[at + 1]));
}

/** Whether the last word of a name says someone and nothing else. */
function isALastName(name: string): boolean {
  const words = name.split(' ').filter((word) => !isAParticle(word));
  return words.some((word) => readsAs(word) === 'name' && !isFirstNameToo(word));
}

/** Whether two words of a text are each written with a capital. */
const haveCapitals = ({ plain, starts }: WordsRead, one: number, other: number): boolean =>
  [one, other].every((at) => /\p{Lu}/u.test(plain.charAt(starts[at]!)));

/** The two of the labels found, and whom they say. */
function underLabels<P>(
  labels: readonly LabelThere[],
  read: WordsRead,
  names: NamesLookedFor<P>,
): NamedApart<P>[] {
  const { starts } = read;
  const found: NamedApart<P>[] = [];
  const taken = new Set<LabelThere>();
  const pairOf = (one: LabelThere, other: LabelThere): NamedApart<P> | undefined => {
    for (const first of names.firstsAt(one.value)) {
      for (const last of names.lastsAt(other.value)) {
        const who = names.whose(first.name, last.name);
        if (who === undefined) continue;
        // "First: rose, last: garden", of a list, and "First: Rose, Last: Garden" of someone.
        const saysTheWords =
          one.wantsASign &&
          other.wantsASign &&
          bothAreWords(first.name, last.name) &&
          !haveCapitals(read, one.value, other.value);
        return {
          who,
          first: { ...first, at: one.value },
          last: { ...last, at: other.value },
          isSure: !saysTheWords || names.isAbout(who),
          isLabelled: true,
        };
      }
    }
    return undefined;
  };
  const lasts = labels.filter(({ says }) => says === 'last');
  let next = 0;
  for (const label of labels) {
    if (label.says !== 'first') continue;
    while (next < lasts.length && lasts[next]!.value < label.value) next++;
    const near = [
      ...lasts.slice(next, next + NEAREST),
      ...lasts.slice(Math.max(0, next - NEAREST), next).reverse(),
    ].filter(
      (other) =>
        !taken.has(other) && Math.abs(starts[other.value]! - starts[label.value]!) <= REACH,
    );
    for (const other of near) {
      // Typed in the other's place as well: "First: Kesselring, Last: Robert".
      const pair = pairOf(label, other) ?? pairOf(other, label);
      if (!pair) continue;
      taken.add(other);
      found.push(pair);
      break;
    }
  }
  return found;
}

/**
 * Those whose two names a text writes apart, by the words of each: see the
 * module's comment.
 */
export function namedApartIn<P>(read: WordsRead, names: NamesLookedFor<P>): NamedApart<P>[] {
  const labels = labelsIn(read);
  const saysBoth = (['first', 'last'] as const).every((kind) =>
    labels.some(({ says }) => says === kind),
  );
  const found = saysBoth ? underLabels(labels, read, names) : [];
  const { words } = read;
  for (let at = 0; at + 1 < words.length; at++) {
    if (!isACellAfter(read, at)) continue;
    const pair = besideACell(read, at, names);
    if (pair) found.push({ ...pair, isSure: pair.isSure || saysBoth });
  }
  return found;
}

/** The most words of a name before what parts two cells. */
const MOST_WORDS = 6;

/** The one whose two names end and begin on the two sides of what parts two cells, after the word `end`. */
function besideACell<P>(
  read: WordsRead,
  end: number,
  names: NamesLookedFor<P>,
): NamedApart<P> | undefined {
  const next = end + 1;
  const [firsts, lasts] = [names.firstsAt(next), names.lastsAt(next)];
  if (firsts.length === 0 && lasts.length === 0) return undefined;
  for (let at = end; at >= Math.max(0, end - MOST_WORDS + 1); at--) {
    for (const isTurned of [false, true]) {
      for (const before of isTurned ? names.lastsAt(at) : names.firstsAt(at)) {
        if (before.end !== next) continue;
        for (const after of isTurned ? firsts : lasts) {
          const [one, other] = [
            { ...before, at },
            { ...after, at: next },
          ];
          const [first, last] = isTurned ? [other, one] : [one, other];
          const who = names.whose(first.name, last.name);
          if (who === undefined) continue;
          const gap = gapAfter(read, end);
          const isSure =
            !gap.includes(TAG) &&
            (isALastName(last.name) ||
              names.isAbout(who) ||
              // Made bold one by one, two words side by side say what they do without it.
              (ONLY_MARKS.test(gap) && haveCapitals(read, at, next)));
          return { who, first, last, isSure };
        }
      }
    }
  }
  return undefined;
}

/** What each kind of label holds, however a page writes it: "pr&eacute;nom", `First_Name__c`. */
const HOLDS_FIRST =
  /first|fname|given|forename|pr(?:e|\u00e9|e\u0301|&#?\w+;)nom|vorname|rufname|nombre|nome|voorna|forna|etunimi|imi(?:e|\u0119|&)|jm(?:e|\u00e9|&#?\w+;)no|\u0438\u043c\u044f|\u03cc?\u03bd\u03bf\u03bc\u03b1|\u540d|\uc774\ub984/i;
const HOLDS_LAST =
  /last|lname|family|surn|nom|name|apelli|apelido|achterna|efter|nazwisko|p(?:r|\u0159)[i\u00ed]jmen|sukunimi|\u0444\u0430\u043c\u0438\u043b|\u03b5\u03c0|\u59d3|\u82d7|\uc131/i;

/** Whether a page may write someone's two names apart: it holds a label of each kind. */
export const mayNameApart = (page: string): boolean =>
  HOLDS_FIRST.test(page) && HOLDS_LAST.test(page);

/** The words by which a tag may say a label, "FirstName", `data-last`, `name="prenom"`. */
const SAYS_A_LABEL =
  /name|nom|first|last|given|family|apellido|imie|jmeno|voornaam|prijmeni|nazwisko/i;

/**
 * A rich text with a sign for each character of a tag that names no label, so
 * that each word of it stands where it did: what is under a label, or in the
 * next cell, is read over the tags between them.
 */
export function withTagsAsSigns(text: string, tags: readonly PageTag[]): string {
  let read = '';
  let at = 0;
  for (const { index, found } of tags) {
    read += text.slice(at, index) + (SAYS_A_LABEL.test(found) ? found : TAG.repeat(found.length));
    at = index + found.length;
  }
  return read + text.slice(at);
}

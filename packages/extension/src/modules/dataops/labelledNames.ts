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
 *   order. "Name" is one of a whole name as often, and the first one of
 *   someone where another label says their last one: `{"name", "surname"}`.
 * - Between a label and its sign stands whose name it is, "Prénom du client :",
 *   or how a form asks for it, "Last Name (required):".
 * - Under any other two, "Client: Robert\nOwner: Kesselring", a language whose
 *   labels are not known among them, the two are for someone to read again.
 * - Two cells side by side are someone's where their last name is no word of
 *   a sentence nor a first name as well, "Paul;Martin", or where the text says
 *   above that these are first and last names, "prenom,nom". Two that tags
 *   alone part, "<td>Robert</td><td>Kesselring</td>", want it said above.
 * - Under a row that heads its columns by the two, "First name;City;Last name",
 *   each row of as many cells is read by their rank (`cellsOfATable.ts`). In a
 *   row nothing heads, two names with others between them are for someone to
 *   read again.
 *
 * Pure: words, where they stand and the names they may begin, whom they are
 * out.
 */

import { bothAreWords, isFirstNameToo } from './commonWordNames.js';
import {
  asSigns,
  cellsOf,
  mayHoldRows,
  rowsOf,
  signsOf,
  TAG_SIGNS,
  type Stretch,
} from './cellsOfATable.js';
import { isAParticle, readsAs } from './commonLastNames.js';
import type { PageTag } from './pageTags.js';

/** Which of the two names a label says. */
type Says = 'first' | 'last';

const setOf = (words: string): readonly string[] => words.trim().split(/\s+/);

/** Labels that say nothing else, in one word, without their case nor their accents. */
const FIRST = setOf(`
  firstname fname givenname givennames forename forenames prenom prenoms vorname vornamen rufname
  voornaam voornamen fornavn fornamn etunimi imie jmeno nombredepila primernombre primeironome
  prenume
`);
const LAST = setOf(`
  lastname lname surname surnames familyname nachname nachnamen familienname zuname apellido
  apellidos primerapellido cognome sobrenome apelido ultimonome achternaam efternavn etternavn
  efternamn sukunimi nazwisko prijmeni nomdefamille soyad soyadi soyisim \u0444\u0430\u043c\u0438\u043b\u0438\u044f
  \u03b5\u03c0\u03c9\u03bd\u03c5\u03bc\u03bf \u03b5\u03c0\u03b9\u03b8\u03b5\u03c4\u03bf
  \u82d7\u5b57 \u59d3\u6c0f
`);

/** Those that say something else as often, or a whole name: a sign goes after them. */
const FIRST_OR_ELSE = setOf(`
  first given nombre nombres nome ad adi isim \u0438\u043c\u044f \u03bf\u03bd\u03bf\u03bc\u03b1 \u540d
  \u540d\u524d \uc774\ub984
`);
const LAST_OR_ELSE = setOf('last family nom name naam navn namn nume \u59d3 \uc131');

/** Of these, the ones of any name of someone: which of the two, the label of the other says. */
const OF_ANY_NAME = new Set(setOf('name nom nombre nombres nome naam navn namn nume ad adi isim'));

/** And those that say the rank of anything, "the last step of the plan: May", unless a name comes after them. */
const OF_A_RANK = new Set(setOf('first given last family'));

/** What a label says, and whether it wants its sign. */
interface Label {
  says: Says;
  wantsASign: boolean;
  /** The words it is one with alone: "nom de famille", "ultimo nome". */
  rest?: readonly string[];
  /** Whether it is one of any name, "name", "nom", which may be the other of the two. */
  isAnyName?: true;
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

/** What stands for the tags that say nothing. */
const A_TAG = new RegExp(`[${TAG_SIGNS}]`);

/** What parts a label from its value: no letter, few signs; a tag counts for one, and so do its spaces. */
const FEW_SIGNS = 8;
const A_SIGN = /[:=>|;\t\n\ue000-\ue003\uff1a\uff1d]|,$/;

/** The most words that say whose name it is, or how it is asked: "of the applicant", "du client (obligatoire)". */
const WORDS_OF_A_COMPLEMENT = 6;

/** What joins two of them, what opens a bracket among them, and the sign after them. */
const JOINS = /^(?:[^\S\r\n]{1,2}|['\u2019/-])$/;
const OPENS_A_BRACKET = /^[^\S\r\n]*[([][^\p{L}\r\n]*$/u;
const ENDS_A_LABEL = /^[^\S\r\n]*\*?[^\S\r\n]*[:=|;\t\r\n\ue000-\ue003\uff1a\uff1d]/;

/** The sign of any label, before what it says. */
const AFTER_ANY_LABEL =
  /[:=\uff1a\uff1d]["'\s\u2018\u201c\u00ab*_~\u0060[({\\\ue000-\ue003]{0,80}(?=\p{L})/gu;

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

/** One of its words, and what stands between it and the value it says. */
interface ValueThere {
  value: number;
  gap: string;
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
  if (isWhole) return { says, wantsASign: false, end: at + 1 };
  return { says, wantsASign, end: at, ...(OF_ANY_NAME.has(word) ? { isAnyName: true } : {}) };
}

/**
 * The value of a label past what it says besides, "Prénom du client : Marie",
 * "Last Name (required): Dupont"; undefined where no sign comes on its line.
 *
 * @param end - Its last word.
 */
function pastItsComplement(
  read: WordsRead,
  end: number,
  { wantsASign }: Label,
): ValueThere | undefined {
  const { words } = read;
  // "The last step of the plan: May" is no label, and "Last (required): Dupont" is one.
  const isARank = OF_A_RANK.has(words[end]!);
  let isInBrackets = false;
  for (let at = end; at < end + WORDS_OF_A_COMPLEMENT && at + 1 < words.length; at++) {
    let gap = gapAfter(read, at);
    if (isInBrackets) {
      const closes = gap.search(/[)\]]/);
      if (closes === -1 && /[\r\n]/.test(gap)) return undefined;
      if (closes === -1) continue;
      isInBrackets = false;
      gap = gap.slice(closes + 1);
      if (!wantsASign && gap.length <= FEW_SIGNS) return { value: at + 1, gap };
    }
    if (at > end && ENDS_A_LABEL.test(gap)) return { value: at + 1, gap };
    if (OPENS_A_BRACKET.test(gap)) isInBrackets = true;
    else if ((isARank && at === end) || !JOINS.test(gap)) return undefined;
  }
  return undefined;
}

/** Which of the two names an answer says, and whether it may be the other: "name" beside "surname". */
export type SaysOneOfTheTwo = Pick<Label, 'says' | 'isAnyName'>;

/** Which of the two names an answer of a link's question is, by what it is named: "contact[firstName]", "last_name". */
export function saysOneOfTheTwo(answer: string): SaysOneOfTheTwo | undefined {
  const words = answer
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
  while (words.length > 1 && AFTER_A_LABEL.test(words.at(-1)!)) words.pop();
  for (let at = 0; at < words.length; at++) {
    const label = labelAt(words, at);
    if (label?.end === words.length - 1) return label;
  }
  return undefined;
}

/** What stands between two words, a sign for each run of tags and of spaces, and for the rule under the heading of a table. */
const withFewSigns = (gap: string): string =>
  gap.replace(/[\ue000-\ue003]+|[-|+:\s]{5,}|\s+/g, ' ');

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
    const { says, wantsASign, isAnyName } = label;
    const add = (value: number): void => {
      found.push({ says, wantsASign, value, ...(isAnyName ? { isAnyName } : {}) });
    };
    const isFew = gap.length <= FEW_SIGNS || withFewSigns(gap).length <= FEW_SIGNS;
    if (isFew && (!wantsASign || A_SIGN.test(gap))) add(end + 1);
    const past = pastItsComplement(read, end, label);
    if (past && withFewSigns(past.gap).length <= FEW_SIGNS) add(past.value);
  }
  return found.sort((one, other) => one.value - other.value);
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
      String.raw`\s*[${TAG_SIGNS}][${TAG_SIGNS}\s]*`,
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

/** Whether some labels say each of the two names, one of any name being the one no other says. */
function sayBoth(labels: readonly LabelThere[]): boolean {
  const isAlone = labels.every(({ says }) => says === labels[0]?.says);
  if (!isAlone) return true;
  return labels.some(({ isAnyName }) => isAnyName) && !labels.every(({ isAnyName }) => isAnyName);
}

/**
 * The two names of someone after the signs of two labels that say neither,
 * their last name being no word nor a first name as well.
 */
function underAnyLabels<P>(read: WordsRead, names: NamesLookedFor<P>): NamedApart<P>[] {
  const { plain, starts } = read;
  const firsts: NameApart[] = [];
  const lasts: NameApart[] = [];
  let at = 0;
  for (const { 0: sign, index } of plain.matchAll(AFTER_ANY_LABEL)) {
    while (at < starts.length && starts[at]! < index + sign.length) at++;
    if (starts[at] !== index + sign.length) continue;
    firsts.push(...names.firstsAt(at).map((name) => ({ ...name, at })));
    const own = names.lastsAt(at).filter(({ name }) => isALastName(name));
    lasts.push(...own.map((name) => ({ ...name, at })));
  }
  const found: NamedApart<P>[] = [];
  let next = 0;
  for (const first of firsts) {
    while (next < lasts.length && lasts[next]!.at < first.at) next++;
    for (const last of lasts.slice(Math.max(0, next - NEAREST), next + NEAREST)) {
      if (Math.abs(starts[last.at]! - starts[first.at]!) > REACH || last.at === first.at) continue;
      const who = names.whose(first.name, last.name);
      if (who !== undefined) found.push({ who, first, last, isSure: false });
    }
  }
  return found;
}

/** Whoever has the two names after two labels, the first one's a first name. */
function pairOf<P>(
  one: LabelThere,
  other: LabelThere,
  read: WordsRead,
  names: NamesLookedFor<P>,
): NamedApart<P> | undefined {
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
}

/** The two of the labels found, and whom they say. */
function underLabels<P>(
  labels: readonly LabelThere[],
  read: WordsRead,
  names: NamesLookedFor<P>,
): NamedApart<P>[] {
  const { starts } = read;
  const found: NamedApart<P>[] = [];
  const taken = new Set<LabelThere>();
  /** The first of each pair by the nearest of the others that says the rest of their name. */
  const pairUp = (ones: readonly LabelThere[], others: readonly LabelThere[]): void => {
    let next = 0;
    for (const label of ones) {
      if (taken.has(label)) continue;
      while (next < others.length && others[next]!.value < label.value) next++;
      const near = [
        ...others.slice(next, next + NEAREST),
        ...others.slice(Math.max(0, next - NEAREST), next).reverse(),
      ].filter(
        (other) =>
          !taken.has(other) && Math.abs(starts[other.value]! - starts[label.value]!) <= REACH,
      );
      for (const other of near) {
        // Typed in the other's place as well: "First: Kesselring, Last: Robert".
        const pair = pairOf(label, other, read, names) ?? pairOf(other, label, read, names);
        if (!pair) continue;
        taken.add(label).add(other);
        found.push(pair);
        break;
      }
    }
  };
  const saying = (kind: Says): LabelThere[] => labels.filter(({ says }) => says === kind);
  pairUp(saying('first'), saying('last'));
  // "Name: Robert, Surname: Kesselring": of any name, it is the one the other label does not say.
  for (const kind of ['last', 'first'] as const) {
    const alike = saying(kind);
    const ofAny = alike.filter(({ isAnyName }) => isAnyName);
    if (ofAny.length === 0 || ofAny.length === alike.length) continue;
    pairUp(
      ofAny,
      alike.filter(({ isAnyName }) => !isAnyName),
    );
  }
  return found;
}

/**
 * Those whose two names a text writes apart, by the words of each: see the
 * module's comment.
 *
 * @param doubtful - Whether those under labels that say neither name are asked too, none of them sure.
 */
export function namedApartIn<P>(
  read: WordsRead,
  names: NamesLookedFor<P>,
  doubtful = false,
): NamedApart<P>[] {
  const labels = labelsIn(read);
  const saysBoth = sayBoth(labels);
  const found = saysBoth ? underLabels(labels, read, names) : [];
  if (doubtful) found.push(...underAnyLabels(read, names));
  if ((saysBoth || doubtful) && mayHoldRows(read.plain)) {
    found.push(...inRows(read, names, saysBoth, doubtful));
  }
  const { words } = read;
  for (let at = 0; at + 1 < words.length; at++) {
    if (!isACellAfter(read, at)) continue;
    const pair = besideACell(read, at, names);
    if (pair) found.push({ ...pair, isSure: pair.isSure || saysBoth });
  }
  return found;
}

/** The columns of a table that hold the two names, by the row above that says so. */
interface Heading {
  /** What parts its cells, and how many it has. */
  sign: string;
  count: number;
  pairs: ReadonlyArray<readonly [first: LabelAt, last: LabelAt]>;
}

/** A label that heads a column, by its rank. */
interface LabelAt extends Label {
  column: number;
}

/** The most columns of a kind that one heading holds. */
const MOST_COLUMNS = 4;

/** The first word at a place of the text or past it. */
function wordFrom({ starts }: WordsRead, place: number): number {
  let low = 0;
  let high = starts.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (starts[middle]! < place) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Which of the two names the cell of a heading says, by its words: "Prénom du client", and no "Company name". */
function headingOf(words: readonly string[], from: number, to: number): Label | undefined {
  if (to - from > WORDS_OF_A_COMPLEMENT) return undefined;
  for (let at = from; at < to; at++) {
    const label = labelAt(words, at);
    if (!label || label.end >= to) continue;
    const isWhole = at === from && label.end === to - 1;
    if (isWhole || !(OF_A_RANK.has(words[label.end]!) || (label.isAnyName && at > from))) {
      return label;
    }
  }
  return undefined;
}

/** The columns a row heads by the two names; undefined where it says neither or one alone. */
function headingIn(read: WordsRead, row: Stretch): Heading | undefined {
  for (const sign of signsOf(read.plain, row)) {
    const cells = cellsOf(read.plain, row, sign);
    if (cells.length < 2) continue;
    const labels = cells.flatMap(([start, end], column): LabelAt[] => {
      const label = headingOf(read.words, wordFrom(read, start), wordFrom(read, end));
      return label ? [{ ...label, column }] : [];
    });
    const those = (kind: Says): LabelAt[] =>
      labels.filter(({ says, isAnyName }) => says === kind || isAnyName).slice(0, MOST_COLUMNS);
    const pairs = those('first').flatMap((first) =>
      those('last').flatMap((last) =>
        first.column === last.column ||
        (first.says === last.says && first.isAnyName === last.isAnyName)
          ? []
          : [[first, last] as const],
      ),
    );
    if (pairs.length > 0) return { sign, count: cells.length, pairs };
  }
  return undefined;
}

/**
 * Those whose two names stand in one row of a table: under the row that heads
 * their columns; and with others between them, in one nothing heads, for
 * someone to read again.
 */
function inRows<P>(
  read: WordsRead,
  names: NamesLookedFor<P>,
  mayBeHeaded: boolean,
  doubtful: boolean,
): NamedApart<P>[] {
  const { plain } = read;
  const found: NamedApart<P>[] = [];
  let heading: Heading | undefined;
  for (const row of rowsOf(plain)) {
    const cells = heading ? cellsOf(plain, row, heading.sign) : [];
    if (heading && cells.length === heading.count) {
      const there = (label: LabelAt): LabelThere => ({
        ...label,
        value: wordFrom(read, cells[label.column]![0]),
      });
      const isHeld = ([, end]: Stretch, value: number): boolean => read.starts[value]! < end;
      for (const [first, last] of heading.pairs) {
        const [one, other] = [there(first), there(last)];
        if (!isHeld(cells[first.column]!, one.value)) continue;
        if (!isHeld(cells[last.column]!, other.value)) continue;
        const pair = pairOf(one, other, read, names) ?? pairOf(other, one, read, names);
        if (pair) found.push(pair);
      }
    }
    if (mayBeHeaded && mayNameApart(plain.slice(...row))) heading = headingIn(read, row) ?? heading;
    if (doubtful) found.push(...acrossCells(read, row, names));
  }
  return found;
}

/** Those whose two names stand in a row of three cells or more, no word nor a first name for a last one. */
function acrossCells<P>(read: WordsRead, row: Stretch, names: NamesLookedFor<P>): NamedApart<P>[] {
  const { plain } = read;
  const found: NamedApart<P>[] = [];
  for (const sign of signsOf(plain, row)) {
    const cells = cellsOf(plain, row, sign);
    if (cells.length < 3) continue;
    let firsts: NameApart[] = [];
    let lasts: NameApart[] = [];
    for (const [start, end] of cells) {
      // "Robert came, then, said Paul, Kesselring left" is a sentence.
      const isOfASentence = sign === ',' && /^\s+[\p{L}\p{N}]/u.test(plain.slice(start, end));
      if (isOfASentence) [firsts, lasts] = [[], []];
      const [from, to] = [wordFrom(read, start), wordFrom(read, end)];
      const those = (at: (word: number) => readonly NameThere[]): NameApart[] =>
        [...new Set([from, to - 1])].flatMap((word) =>
          word < from
            ? []
            : at(word)
                .filter((name) => name.end <= to)
                .map((name) => ({ ...name, at: word })),
        );
      const [ones, others] = [
        those(names.firstsAt),
        those(names.lastsAt).filter(({ name }) => isALastName(name)),
      ];
      const pairs = [
        ...ones.flatMap((first) => lasts.map((last) => ({ first, last }))),
        ...others.flatMap((last) => firsts.map((first) => ({ first, last }))),
      ];
      for (const { first, last } of pairs) {
        const who = names.whose(first.name, last.name);
        if (who !== undefined) found.push({ who, first, last, isSure: false });
      }
      firsts = [...firsts, ...ones].slice(-NEAREST);
      lasts = [...lasts, ...others].slice(-NEAREST);
    }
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
            !A_TAG.test(gap) &&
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
  /first|fname|given|forename|pr(?:e|\u00e9|e\u0301|&#?\w+;)nom|vorname|rufname|nombre|nome|prenume|adi\b|ad\u0131|voorna|forna|etunimi|imi(?:e|\u0119|&)|jm(?:e|\u00e9|&#?\w+;)no|\u0438\u043c\u044f|\u03cc?\u03bd\u03bf\u03bc\u03b1|\u540d|\uc774\ub984/i;
const HOLDS_LAST =
  /last|lname|family|surn|nom|name|apelli|apelido|achterna|efter|nazwisko|p(?:r|\u0159)[i\u00ed]jmen|sukunimi|\u0444\u0430\u043c\u0438\u043b|\u03b5\u03c0|\u59d3|\u82d7|\uc131/i;

const HOLDS_NOTHING_ELSE =
  /(?:last|family|sur).?name|lname|nom de famille|apelli|apelido|cognom|sobrenom|nachnam|achterna|efter|etter|nazwisko|p(?:r|\u0159)[i\u00ed]jmen|sukunimi|soyad|soyis|\u0444\u0430\u043c\u0438\u043b/i;

/** Whether a page may write someone's two names apart: it holds a label of each kind, "name" being one where another says the last name. */
export const mayNameApart = (page: string): boolean =>
  HOLDS_LAST.test(page) && (HOLDS_FIRST.test(page) || HOLDS_NOTHING_ELSE.test(page));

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
    read += text.slice(at, index) + asSigns(found, SAYS_A_LABEL.test(found));
    at = index + found.length;
  }
  return read + text.slice(at);
}

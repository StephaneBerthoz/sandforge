/**
 * The numbers a text names, right after the word that says what they are:
 * "SSN 219456789", "NIR 1850578006084", "NINO QQ123456C".
 *
 * Alone, nine digits are an order as often as a social security number, and
 * stay; a word before them says whose they are. Each word is read with the
 * shapes the numbers it names are written in, and with no other: "SSN 2027" is
 * a year, "national insurance certificate" no number at all.
 *
 * A word that says one stands before it in a sentence, as a label, in the cell
 * or on the line before, or in the name of a key: `"customerSsn":"219456789"`.
 *
 * Pure: a text in, where its numbers stand out. What replaces them and what
 * looks for those left read them here.
 */

import { apiNameWords } from '../../core/precheck/PIIDetector.js';

/** A number a text names, and what it is: a social security number. */
export interface NamedNumber {
  start: number;
  end: number;
  kind: 'ssn';
}

/** Letters written with no space between two words, "番号は", which no word is known to end or start by. */
const RUN_ON = String.raw`\p{sc=Han}\p{sc=Hira}\p{sc=Kana}\p{sc=Hang}ー`;

/** Between two groups of a number: a space, a dot, a slash, a dash, or nothing. */
const S = String.raw`[ ./\u2013\u2014-]?`;

/** Words that name a number, and how it is written after them. */
interface NumbersOf {
  kind: NamedNumber['kind'];
  words: readonly string[];
  /** Each a pattern, letters in either case. */
  shapes: readonly string[];
}

/** Nine digits by three, two and four, as the United States write one. */
const THREE_TWO_FOUR = String.raw`\d{3}${S}\d{2}${S}\d{4}`;
/** By three: Canada. */
const THREE_BY_THREE = String.raw`\d{3}${S}\d{3}${S}\d{3}`;
/** The French one: sex, year, month, department, town, order, and its key. */
const NIR = String.raw`[1-478]${S}\d{2}${S}\d{2}${S}(?:\d{2}|2[ab])${S}\d{3}${S}\d{3}(?:${S}\d{2})?`;
const SWISS = String.raw`756${S}\d{4}${S}\d{4}${S}\d{2}`;
const BELGIAN = String.raw`\d{2}${S}\d{2}${S}\d{2}${S}\d{3}${S}\d{2}`;
const FOUR_BY_FOUR = String.raw`\d{4}${S}\d{4}${S}\d{4}`;

/** The numbers read, by the words that name them in the languages they are written in. */
const NUMBERS: readonly NumbersOf[] = [
  // Social security: the United States, France, Germany, Austria, Switzerland,
  // Spain, Mexico, Portugal, Brazil, Belgium, Canada, the United Kingdom, Japan.
  {
    kind: 'ssn',
    words: ['ssns?', 'ss#', String.raw`social security`, String.raw`soc\.? sec\.?`, 'itin'],
    shapes: [THREE_TWO_FOUR],
  },
  {
    kind: 'ssn',
    words: ['nir', 's[eé]curit[eé] sociale', 's[eé]cu', String.raw`(?:n[°ºo]\.?|num[eé]ro) ?ss`],
    shapes: [NIR],
  },
  {
    kind: 'ssn',
    words: [
      'sozialversicherung(?:s-?(?:nummer|nr))?',
      'sv-?(?:nummer|nr)',
      'svnr',
      'rentenversicherungs?-?(?:nummer|nr)',
      'rvnr',
    ],
    shapes: [String.raw`\d{2}${S}\d{6}${S}[a-z]${S}\d{3}`, String.raw`\d{4}${S}\d{6}`, SWISS],
  },
  { kind: 'ssn', words: ['ahv(?:-?(?:nummer|nr))?', 'avs', 'navs(?:13)?'], shapes: [SWISS] },
  {
    kind: 'ssn',
    words: ['seguridad social', 'nuss', 'nss'],
    shapes: [String.raw`\d{2}${S}\d{7,8}${S}\d{2}`, String.raw`\d{11}`],
  },
  {
    kind: 'ssn',
    words: ['seguran[çc]a social', 'pis', 'pasep', 'niss'],
    shapes: [String.raw`\d{3}${S}\d{5}${S}\d{2}${S}\d`, BELGIAN],
  },
  {
    kind: 'ssn',
    words: ['insz', 'rijksregister(?:nummer|nr)?', 'registre national', 'num[eé]ro national'],
    shapes: [BELGIAN],
  },
  {
    kind: 'ssn',
    words: ['sin', 'nas', 'social insurance', 'assurance sociale'],
    shapes: [THREE_BY_THREE],
  },
  {
    kind: 'ssn',
    words: ['nino', 'ni', 'national insurance'],
    shapes: [String.raw`[a-z]{2} ?\d{2} ?\d{2} ?\d{2} ?[a-d]`],
  },
  {
    kind: 'ssn',
    words: ['マイナンバー', '個人番号', '基礎年金番号', '社会保険番号'],
    shapes: [FOUR_BY_FOUR, String.raw`\d{4}-?\d{6}`],
  },
];

/**
 * Words that say another thing in a sentence, "sin 123 456 789 unidades", "test
 * run 12.345.678-9": read where they are written in capitals alone.
 */
const IN_CAPITALS_ALONE: ReadonlySet<string> = new Set(['nas', 'ni', 'nir', 'pis', 'sin']);

/** Every one of those words, each group of them the numbers it names. */
const WORDS = new RegExp(
  String.raw`(?<![\p{L}\p{N}](?![${RUN_ON}]))(?:${NUMBERS.map(({ words }) => `(${words.join('|')})`).join('|')})` +
    String.raw`(?!(?![${RUN_ON}])\p{L})`,
  'giu',
);

/** A look at whether a text may hold one: its digits, which most of the parts of a page have none of. */
const DIGITS = /\d(?:[^\n]{0,4}\d){3}/;

/** What stands between such a word and its number: signs, the end of a line or of a cell, "number", "n°", "is", an article, "(US)". */
const BETWEEN = new RegExp(
  String.raw`[\s|]+|["'\u2018\u2019\u201c\u201d\u00ab\u00bb.:=#(){}[\]*_>\u2013\u2014\uff1a-]|` +
    String.raw`(?:number|no|n[°ºo]|nr|num|num[eé]ro|n[uú]mero|nummer|numer|番号|号码|is|est|ist|es|é|è|the|le|la|il|o|die|der|us|usa|uk)(?!\p{L})|は`,
  'iuy',
);

/** The most of those between the two. */
const MOST_BETWEEN = 12;

/** Where a number ends: not within a word, nor before more of its digits. */
const ENDS = String.raw`(?!(?![${RUN_ON}])[\p{L}\p{N}]|[.,/\u2013-]\d)`;

const SHAPES: ReadonlyArray<readonly RegExp[]> = NUMBERS.map(({ shapes }) =>
  shapes.map((shape) => new RegExp(`(?:${shape})${ENDS}`, 'iuy')),
);

/** A US number between the dashes a word processor makes of its hyphens, as told by its groups as between those. */
const BETWEEN_LONG_DASHES =
  /(?<![\p{L}\p{N}.\u2013\u2014-])\d{3}[\u2013\u2014]\d{2}[\u2013\u2014]\d{4}(?![\p{L}\p{N}]|[.\u2013\u2014-]\d)/gu;

/** Where the number that stands right after a word starts and ends, in one of its shapes; undefined where none does. */
function numberAfter(text: string, wordEnd: number, group: number): [number, number] | undefined {
  let at = wordEnd;
  for (let between = 0; between <= MOST_BETWEEN; between++) {
    for (const shape of SHAPES[group]) {
      shape.lastIndex = at;
      const found = shape.exec(text);
      if (found) return [at, at + found[0].length];
    }
    BETWEEN.lastIndex = at;
    const next = BETWEEN.exec(text)?.[0].length ?? 0;
    if (next === 0) return undefined;
    at += next;
  }
  return undefined;
}

/** Of some numbers, those that start first and are the longest, in order, none over another. */
function noneOverAnother(numbers: NamedNumber[]): NamedNumber[] {
  let at = 0;
  return numbers
    .sort((a, b) => a.start - b.start || b.end - a.end)
    .filter(({ start, end }) => {
      if (start < at) return false;
      at = end;
      return true;
    });
}

/** A key whose name is several words run together, before its value: `"customerSsn":"`, `customer_ssn=`, `<Customer_SSN__c>`. */
const A_KEY =
  /(?<![\p{L}\p{N}_-])(\p{L}[\p{L}\p{N}]*(?:[_-]+[\p{L}\p{N}]+)*)["']?\s?[:=>]\s?["']?(?=[a-z\d])/giu;
const RUN_TOGETHER = /[_-]|\p{Ll}\p{Lu}/u;

/** How far a value is read after the name of its key. */
const VALUE_REACH = 60;

/**
 * What a text says right after the names of its keys, each as a label in words
 * of its own: "customer ssn: 219456789", and where the value starts in the text.
 */
export function* labelledIn(text: string): Generator<{ said: string; from: number; at: number }> {
  if (!/[:=>]/.test(text)) return;
  for (const { 0: key, 1: name, index } of text.matchAll(A_KEY)) {
    if (!RUN_TOGETHER.test(name)) continue;
    const at = index + key.length;
    const label = `${apiNameWords(name).join(' ')}: `;
    yield { said: label + text.slice(at, at + VALUE_REACH), from: label.length, at };
  }
}

/**
 * The numbers a text names (see the module's comment), in the order they
 * stand, none over another.
 *
 * @param text - Its spaces and hyphens written as such (`withPlainSeparators`).
 * @param before - What stands before it: the label, or the cell, that names a
 *   number it starts with.
 */
export function namedNumbersIn(text: string, before: () => string = () => ''): NamedNumber[] {
  if (!DIGITS.test(text)) return [];
  const ahead = before();
  const read = ahead + text;
  const found: NamedNumber[] = [];
  const add = (start: number, end: number, kind: NamedNumber['kind']): void => {
    if (start >= ahead.length) {
      found.push({ start: start - ahead.length, end: end - ahead.length, kind });
    }
  };
  const readWords = (said: string, isAKey: boolean, taken: typeof add): void => {
    for (const word of said.matchAll(WORDS)) {
      const group = word.findIndex((each, at) => at > 0 && each !== undefined) - 1;
      const written = word[0];
      const isAWord = !isAKey && written !== written.toUpperCase();
      if (isAWord && IN_CAPITALS_ALONE.has(written.toLowerCase())) continue;
      const number = numberAfter(said, word.index + written.length, group);
      if (number) taken(...number, NUMBERS[group].kind);
    }
  };
  readWords(read, false, add);
  for (const { said, from, at } of labelledIn(text)) {
    readWords(said, true, (start, end, kind) => {
      if (start === from) add(ahead.length + at, ahead.length + at + end - start, kind);
    });
  }
  if (/[\u2013\u2014]/.test(text)) {
    for (const { 0: ssn, index } of text.matchAll(BETWEEN_LONG_DASHES)) {
      found.push({ start: index, end: index + ssn.length, kind: 'ssn' });
    }
  }
  return noneOverAnother(found);
}

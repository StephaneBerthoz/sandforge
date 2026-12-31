/**
 * The numbers a text names, right after the word that says what they are:
 * "SSN 219456789", "DNI 12345678Z", "Passport No: 12AB34567".
 *
 * Alone, nine digits are an order as often as a social security number, and
 * stay; a word before them says whose they are. Each word is read with the
 * shapes the numbers it names are written in, and with no other: "NIF
 * B12345678" is a company's, "Passport 2027" a year, "national insurance
 * certificate" no number at all.
 *
 * A word that says one stands before it in a sentence, as a label, in the cell
 * or on the line before, or in the name of a key: `"customerSsn":"219456789"`.
 *
 * Pure: a text in, where its numbers stand out. What replaces them and what
 * looks for those left read them here.
 */

import { apiNameWords } from '../../core/precheck/PIIDetector.js';
import { isCounted } from './amountsInText.js';
import { dateAt } from './datesInText.js';
import { matchesIn } from './textReading.js';

/** A number a text names, and what it is: a social security number, or another that says who someone is. */
export interface NamedNumber {
  start: number;
  end: number;
  kind: 'ssn' | 'identity';
}

/** Letters written with no space between two words, "番号は", which no word is known to end or start by. */
const RUN_ON = String.raw`\p{sc=Han}\p{sc=Hira}\p{sc=Kana}\p{sc=Hang}ー`;

/** Between two groups of a number: a space, a dot, a slash, a dash, or nothing. */
const S = String.raw`[ ./\u2013\u2014-]?`;

/** A number of a passport, of a card or of a licence: letters and digits, whose form changes with the country and the year. */
const OF_A_DOCUMENT = 'document';

/** Words that name a number, and how it is written after them. */
interface NumbersOf {
  kind: NamedNumber['kind'];
  words: readonly string[];
  /** Each a pattern, letters in either case, or {@link OF_A_DOCUMENT}. */
  shapes: readonly string[];
}

/** Nine digits by three, two and four, as the United States write one. */
const THREE_TWO_FOUR = String.raw`\d{3}${S}\d{2}${S}\d{4}`;
/** By three: Canada, the Netherlands, Portugal, Australia. */
const THREE_BY_THREE = String.raw`\d{3}${S}\d{3}${S}\d{3}`;
/** Eleven digits by three, a check of two at the end: Brazil. */
const ELEVEN_AND_TWO = String.raw`\d{3}${S}\d{3}${S}\d{3}${S}\d{2}`;
/** The digits of an identity card in South America, thousands parted or not, and what checks them. */
const THOUSANDS_CHECKED = String.raw`\d{1,2}\.?\d{3}\.?\d{3}(?:-?[\dkx])?`;
/** Spain's, for its people: eight digits and a letter, or X, Y, Z, seven digits and a letter. A company's starts with another. */
const OF_SPAIN = [
  String.raw`\d{2}\.?\d{3}\.?\d{3}[ .-]?[a-z]`,
  String.raw`[xyzklm][ .-]?\d{7}[ .-]?[a-z]`,
];
/** The French one: sex, year, month, department, town, order, and its key. */
const NIR = String.raw`[1-478]${S}\d{2}${S}\d{2}${S}(?:\d{2}|2[ab])${S}\d{3}${S}\d{3}(?:${S}\d{2})?`;
const SWISS = String.raw`756${S}\d{4}${S}\d{4}${S}\d{2}`;
const BELGIAN = String.raw`\d{2}${S}\d{2}${S}\d{2}${S}\d{3}${S}\d{2}`;
const SIX_AND_FOUR = String.raw`(?:19|20)?\d{6}[ +-]?\d{4}`;
const FOUR_BY_FOUR = String.raw`\d{4}${S}\d{4}${S}\d{4}`;

/**
 * Italy's tax code and Mexico's population key: letters and digits in an order
 * no other number has, read with no word before them.
 */
const TAX_CODE = String.raw`[a-z]{3} ?[a-z]{3} ?\d{2}[a-ehlmprst]\d{2} ?[a-z]\d{3}[a-z]`;
const POPULATION_KEY = String.raw`[a-z][aeioux][a-z]{2}\d{2}(?:0[1-9]|1[0-2])\d{2}[hm][a-z]{2}[b-df-hj-np-tv-z]{3}[a-z\d]\d`;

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
  // The register of a country's people, and its taxes.
  {
    kind: 'identity',
    words: ['dni', String.raw`d\.n\.i\.?`],
    shapes: [...OF_SPAIN, THOUSANDS_CHECKED],
  },
  {
    kind: 'identity',
    words: ['nif', String.raw`n\.i\.f\.?`, 'nie', String.raw`n\.i\.e\.?`, 'contribuinte'],
    // Portugal's of a company starts with a 5, a 6, an 8 or a 9.
    shapes: [...OF_SPAIN, String.raw`[1-3]\d{2} ?\d{3} ?\d{3}`],
  },
  { kind: 'identity', words: ['curp'], shapes: [POPULATION_KEY] },
  // A company's has three letters.
  { kind: 'identity', words: ['rfc'], shapes: [String.raw`[a-zñ&]{4}-?\d{6}-?[a-z\d]{3}`] },
  {
    kind: 'identity',
    words: ['rut'],
    // A company's starts at fifty millions.
    shapes: [String.raw`[1-4]?\d\.?\d{3}\.?\d{3}-?[\dk]`, String.raw`[1-4]?\d\.\d{3}\.\d{3}`],
  },
  // "NIGHTLY RUN 20261231": the digit that checks one, after its dash, says it is no run of a machine.
  {
    kind: 'identity',
    words: ['run'],
    shapes: [String.raw`[1-4]?\d\.?\d{3}\.?\d{3}-[\dk]`],
  },
  { kind: 'identity', words: ['cui[lt]'], shapes: [String.raw`2[0-7]-?\d{8}-?\d`] },
  { kind: 'identity', words: ['cpf'], shapes: [ELEVEN_AND_TWO] },
  { kind: 'identity', words: ['rg'], shapes: [THOUSANDS_CHECKED] },
  {
    kind: 'identity',
    words: ['codice fiscale', String.raw`cod\.? ?fisc\.?`, 'cf', String.raw`c\.f\.?`],
    shapes: [TAX_CODE],
  },
  {
    kind: 'identity',
    words: ['bsn', 'burgerservice-?(?:nummer|nr)', 'sofi-?(?:nummer|nr)'],
    shapes: [THREE_BY_THREE, String.raw`\d{4}[ .]\d{2}[ .]\d{3}`, String.raw`\d{8}`],
  },
  { kind: 'identity', words: ['pesel'], shapes: [String.raw`\d{11}`] },
  {
    kind: 'identity',
    words: ['cpr(?:-?(?:nummer|nr))?', 'personnummer', 'f[øo]dselsnummer'],
    shapes: [SIX_AND_FOUR, String.raw`\d{6} ?\d{5}`],
  },
  {
    kind: 'identity',
    words: ['hetu', 'henkil[öo]tunnus'],
    shapes: [String.raw`\d{6}[-+a-fu-y]\d{3}[\da-y]`],
  },
  { kind: 'identity', words: ['ppsn?'], shapes: [String.raw`\d{7}[a-w][a-iw]?`] },
  { kind: 'identity', words: ['nhs'], shapes: [String.raw`\d{3}[ -]?\d{3}[ -]?\d{4}`] },
  { kind: 'identity', words: ['aadhaa?r'], shapes: [FOUR_BY_FOUR] },
  { kind: 'identity', words: ['pan'], shapes: [String.raw`[a-z]{5}\d{4}[a-z]`] },
  { kind: 'identity', words: ['tfn', 'tax file'], shapes: [THREE_BY_THREE, String.raw`\d{8}`] },
  {
    kind: 'identity',
    words: ['steuer-?id(?:entifikations-?(?:nummer|nr))?', 'steuer-?idnr', 'idnr', 'tin'],
    shapes: [String.raw`\d{2} ?\d{3} ?\d{3} ?\d{3}`, THREE_TWO_FOUR],
  },
  {
    kind: 'identity',
    words: ['steuer-?(?:nummer|nr)'],
    shapes: [String.raw`\d{2,3}[ /]\d{3,4}[ /]\d{4,5}`, String.raw`\d{10,13}`],
  },
  {
    kind: 'identity',
    words: ['num[eé]ro fiscal', String.raw`n[°ºo]\.? fiscal`, 'spi'],
    shapes: [String.raw`[0-3]\d(?: ?\d{2} ?\d{3} ?\d{3} ?\d{3})`],
  },
  {
    kind: 'identity',
    words: ['주민등록번호', '身份证(?:号码?)?', '身分證(?:字號)?'],
    shapes: [String.raw`\d{6}-?\d{7}`, String.raw`\d{17}[\dx]`, String.raw`[a-z][12]\d{8}`],
  },
  // What someone shows: a passport, an identity card, a residence permit, a driving licence.
  {
    kind: 'identity',
    words: [
      'pass(?:e?ports?|aportes?|aporto|aporti|-?(?:nummer|nr))',
      'pasaportes?',
      'reisep[aä]ss(?:e|es)?(?:-?(?:nummer|nr))?',
      'paspoort(?:nummer|nr)?',
      'paszport(?:u)?',
      'パスポート(?:番号)?',
      '旅券(?:番号)?',
      '护照(?:号码?)?',
      '여권(?:번호)?',
      'паспорт',
    ],
    shapes: [OF_A_DOCUMENT],
  },
  {
    kind: 'identity',
    words: [
      'personal-?ausweis(?:-?(?:nummer|nr))?',
      'ausweis-?(?:nummer|nr)',
      'cni',
      String.raw`carte (?:nationale )?d['’]identit[eé]`,
      String.raw`(?:carta|documento) d['’]identit[aà]`,
      '(?:national )?(?:identity|id) card',
      'national id(?:entity)?',
      'identity(?= (?:no|number|n[°ºo])(?!\\p{L}))',
      'identiteitskaart(?:nummer)?',
      'dow[oó]d(?: osobisty)?',
      'cart[aã]o de cidad[aã]o',
      'bilhete de identidade',
      'documento de identidad',
      'n[uú]mero de identidad',
      'c[eé]dula(?: de (?:identidad|ciudadan[ií]a))?',
      'tarjeta de identidad',
      'titre de s[eé]jour',
      'carte de s[eé]jour',
      'residence permit',
      'aufenthaltstitel',
      '在留カード(?:番号)?',
    ],
    shapes: [THOUSANDS_CHECKED, OF_A_DOCUMENT],
  },
  {
    kind: 'identity',
    words: [
      String.raw`driv(?:er|ing)['’]?s? licen[cs]es?`,
      'permis de conduire',
      'f[uü]hrerschein(?:-?(?:nummer|nr))?',
      '(?:permiso|carnet|carn[eé]|licencia) de (?:conducir|manejo)',
      'carta de condu[cç][aã]o',
      'cnh',
      'patente di guida',
      'rijbewijs(?:nummer)?',
      'prawo jazdy',
      '運転免許証?(?:番号)?',
      '免許証番号',
    ],
    shapes: [OF_A_DOCUMENT],
  },
];

/**
 * Words that say another thing in a sentence, "sin 123 456 789 unidades", "test
 * run 12.345.678-9": read where they are written in capitals alone.
 */
const IN_CAPITALS_ALONE: ReadonlySet<string> = new Set(
  'cf cni nas ni nie nir pan pis rg run rut sin spi tin'.split(' '),
);

/** Every one of those words, each group of them the numbers it names. */
const WORDS = new RegExp(
  String.raw`(?<![\p{L}\p{N}](?![${RUN_ON}]))(?:${NUMBERS.map(({ words }) => `(${words.join('|')})`).join('|')})` +
    String.raw`(?!(?![${RUN_ON}])\p{L})`,
  'giu',
);

/** A look at whether a text may hold one: its digits, which most of the parts of a page have none of. */
const DIGITS = /\d(?:[^\n]{0,4}\d){2}/;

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

const ENDS_THERE = new RegExp(ENDS, 'uy');

const SHAPES: ReadonlyArray<readonly RegExp[]> = NUMBERS.map(({ shapes }) =>
  shapes
    .filter((shape) => shape !== OF_A_DOCUMENT)
    .map((shape) => new RegExp(`(?:${shape})${ENDS}`, 'iuy')),
);
const IS_A_DOCUMENT: readonly boolean[] = NUMBERS.map(({ shapes }) =>
  shapes.includes(OF_A_DOCUMENT),
);

/** A US number between the dashes a word processor makes of its hyphens, as told by its groups as between those. */
const BETWEEN_LONG_DASHES =
  /(?<![\p{L}\p{N}.\u2013\u2014-])\d{3}[\u2013\u2014]\d{2}[\u2013\u2014]\d{4}(?![\p{L}\p{N}]|[.\u2013\u2014-]\d)/gu;

/** The two that no other number is written as, which no word need name. */
const PROVES_ITSELF = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:${TAX_CODE}|${POPULATION_KEY})(?![\p{L}\p{N}])`,
  'giu',
);

/** A word of letters and digits, as a document's number is made of one or several. */
const DOCUMENT_WORD = /[a-z\d]+/iy;
/** The letters that may stand a space before its digits. */
const BEFORE_ITS_DIGITS = /^[A-Z]{1,3}$/;
/** One of the groups an account and a card are written in. */
const BY_FOUR = /^(?=\D*\d)[A-Z\d]{4}$/;
/** The least and the most digits of such a number, and the most characters it has. */
const DOCUMENT_LEAST_DIGITS = 5;
const DOCUMENT_MOST_DIGITS = 16;
const DOCUMENT_LONGEST = 18;
/** The least of one with no letter: "80331 M\u00fcnchen" and "10 000 EUR" are none. */
const DIGITS_ALONE_LEAST = 6;
/** One of a few digits among its letters, in capitals: Germany's, "C4VK5JR7T". */
const AMONG_ITS_LETTERS = /^(?=(?:[A-Z]*\d){3})(?=.*\d[A-Z])[A-Z\d]{8,12}$/;
/** A day written in eight digits, whichever of its parts comes first: when a passport ends, and not its number. */
const A_DAY =
  /^(?:(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])|(?:(?:0[1-9]|[12]\d|3[01])(?:0[1-9]|1[0-2])|(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))(?:19|20)\d{2})$/;

/**
 * Whether digits past a space are more of a number of digits alone: a group of
 * three, "123 456 789", the four a phone's layout ends on, or all the rest of
 * it, "12 345678". "75011 2 rue Neuve" is a postcode, "12 0151 23456789" a
 * count and a phone.
 */
const goesOnWith = (group: string, digitsBefore: number): boolean =>
  /^(?:\d{3}|[1-9]\d{5,})$/.test(group) || (digitsBefore > 4 && /^\d{4}$/.test(group));

/**
 * Where the number of a document that starts at `at` ends: a word of letters
 * and digits, and the words after it until it holds enough digits, "AB
 * 123456", all of those by three, "123 456 789", or as long as a dash joins them, "D123-4567-8901".
 */
function endOfADocument(text: string, at: number): number | undefined {
  let end = at;
  let digits = 0;
  let written = '';
  for (;;) {
    DOCUMENT_WORD.lastIndex = end === at ? at : end + 1;
    const word = DOCUMENT_WORD.exec(text)?.[0];
    if (word === undefined || (end > at && !/\d/.test(word))) break;
    const isAlone = /^\d*$/.test(written);
    const isPastASpace = end > at && text.charAt(end) === ' ';
    if (isPastASpace && isAlone && !goesOnWith(word, written.length)) break;
    end = DOCUMENT_WORD.lastIndex;
    digits += word.replace(/\D/g, '').length;
    written += word;
    // "AB 123456", and not "expires 2027 1231".
    if (digits === 0 && !BEFORE_ITS_DIGITS.test(word)) return undefined;
    // "RIB DE89 3704 0044": the groups of an account or of a card.
    if (
      isPastASpace &&
      BY_FOUR.test(word) &&
      BY_FOUR.test(text.slice(end + 1, end + 6).trimEnd())
    ) {
      return undefined;
    }
    const sign = text.charAt(end);
    const isByThree = isAlone && /^\d{1,3}$/.test(word) && /^ \d{3}/.test(text.slice(end, end + 4));
    const least = /^\d+$/.test(written) ? DIGITS_ALONE_LEAST : DOCUMENT_LEAST_DIGITS;
    if (sign !== '-' && !(sign === ' ' && (digits < least || isByThree))) break;
    if (!/[a-z\d]/i.test(text.charAt(end + 1))) break;
  }
  const least = /^\d+$/.test(written) ? DIGITS_ALONE_LEAST : DOCUMENT_LEAST_DIGITS;
  if (digits < least && !AMONG_ITS_LETTERS.test(written)) return undefined;
  if (digits > DOCUMENT_MOST_DIGITS || written.length > DOCUMENT_LONGEST) return undefined;
  ENDS_THERE.lastIndex = end;
  return ENDS_THERE.test(text) ? end : undefined;
}

/** Digits with nothing but the signs between their groups. */
const DIGITS_ALONE = /^\d[\d ./\u2013\u2014-]*$/;
/** Papers in the plural, which a count follows, "Passports: 12500 issued", and the digits from which it is a number. */
const SEVERAL_PAPERS = /(?:ports|portes|porti|p[a\u00e4]sse|licen[cs]es)$/i;
const NO_COUNT = 8;
/** What counts in round figures. */
const ROUND = /0{4}$/;
/** How far after a number what it counts is looked for. */
const COUNTED_REACH = 24;

/**
 * Whether digits alone after a word that names a number of someone are a day,
 * years, an amount or a count: "RUN 20261231", "Passport 2026-2036", "driving
 * licence 10 000 EUR", "My Passport 1000000 KB".
 */
function isAnotherFigure(text: string, start: number, end: number, word: string): boolean {
  const written = text.slice(start, end);
  if (!DIGITS_ALONE.test(written)) return false;
  const digits = written.replace(/\D/g, '');
  if (A_DAY.test(digits)) return true;
  if (digits.length < NO_COUNT && SEVERAL_PAPERS.test(word)) return true;
  const isLong = digits.length > NO_COUNT;
  if (!isLong && dateAt(text, start, { isFirst: true, isAfterADay: false }) === end) return true;
  if (!isLong && ROUND.test(digits)) return true;
  return isCounted('', text.slice(end, end + COUNTED_REACH), digits.length >= NO_COUNT);
}

/** Where the number that stands right after a word starts and ends, in one of its shapes; undefined where none does. */
function numberAfter(
  text: string,
  wordStart: number,
  wordEnd: number,
  group: number,
): [number, number] | undefined {
  const isAPaper = NUMBERS[group].kind === 'identity';
  const isRead = (start: number, end: number): boolean =>
    !isAPaper || !isAnotherFigure(text, start, end, text.slice(wordStart, wordEnd));
  let at = wordEnd;
  for (let between = 0; between <= MOST_BETWEEN; between++) {
    for (const shape of SHAPES[group]) {
      shape.lastIndex = at;
      const found = shape.exec(text);
      if (found && isRead(at, at + found[0].length)) return [at, at + found[0].length];
    }
    const end = IS_A_DOCUMENT[group] ? endOfADocument(text, at) : undefined;
    if (end !== undefined && isRead(at, end)) return [at, end];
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

/** Whether a text may hold a name of several words run together: most hold none, "14:30" or a tag of a page. */
const MAY_HOLD_ONE = /\p{L}\p{N}*[_-]|\p{Ll}\p{Lu}/u;

/** How far a value is read after the name of its key. */
const VALUE_REACH = 60;

/**
 * What a text says right after the names of its keys, each as a label in words
 * of its own: "customer ssn: 219456789", and where the value starts in the text.
 */
export function* labelledIn(text: string): Generator<{ said: string; from: number; at: number }> {
  if (!/[:=>]/.test(text) || !MAY_HOLD_ONE.test(text)) return;
  for (const { 0: key, 1: name, index } of matchesIn(text, A_KEY)) {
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
    for (const word of matchesIn(said, WORDS)) {
      const group = word.findIndex((each, at) => at > 0 && each !== undefined) - 1;
      const written = word[0];
      const isAWord = !isAKey && written !== written.toUpperCase();
      if (isAWord && IN_CAPITALS_ALONE.has(written.toLowerCase())) continue;
      const number = numberAfter(said, word.index, word.index + written.length, group);
      if (number) taken(...number, NUMBERS[group].kind);
    }
  };
  readWords(read, false, add);
  for (const { said, from, at } of labelledIn(text)) {
    readWords(said, true, (start, end, kind) => {
      if (start === from) add(ahead.length + at, ahead.length + at + end - start, kind);
    });
  }
  for (const { 0: code, index } of matchesIn(text, PROVES_ITSELF)) {
    found.push({ start: index, end: index + code.length, kind: 'identity' });
  }
  if (/[\u2013\u2014]/.test(text)) {
    for (const { 0: ssn, index } of text.matchAll(BETWEEN_LONG_DASHES)) {
      found.push({ start: index, end: index + ssn.length, kind: 'ssn' });
    }
  }
  return noneOverAnother(found);
}

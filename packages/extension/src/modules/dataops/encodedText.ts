/**
 * What a text says in another form than its letters: an address escaped in a
 * link, `?email=zq%40acme.example`, a name a rich text spells with an entity,
 * `Z&eacute;lie`, the escapes of a payload pasted in it, `Hello,\nRobert`
 * (`escapedStrings.ts`), the encoded words of an email's headers (`encodedWords.ts`)
 * and a parameter of theirs in several parts (`headerParts.ts`),
 * what quoted-printable writes of a letter (`mimeBodies.ts`), a digit of
 * another script than 0 to 9 (`digitsRead`). Every engine
 * that takes the personal data out of a text reads it here, and so does what
 * verifies one: read otherwise by one of them, a real address went through.
 *
 * What is changed in a text is written in the form what it replaces had; the
 * rest keeps every byte.
 *
 * Within a link, a space, a quote or a bracket an escape writes is read as a
 * sign that ends no link ({@link SPACE_IN_A_LINK}): its digits are its own,
 * and its words are not those of the sentence around it.
 *
 * Pure: a text in, what it reads out.
 */

import { plainDigits } from '@sandforge/shared';

import { charsetOf, windows1252 } from './charsets.js';
import { encodedWordsRead } from './encodedWords.js';
import { stringEscapesRead } from './escapedStrings.js';
import { headerPartsRead } from './headerParts.js';
import { quotedLettersRead } from './mimeBodies.js';
import {
  digitsRead,
  PiecesRead,
  readThrough,
  type Change,
  type Piece,
  type Reading,
} from './textReading.js';
import { linksOf } from './webAddresses.js';

/** A sign no text has, in place of a space a link holds. */
export const SPACE_IN_A_LINK = '\u0001';

/** Another, in place of a quote or a bracket. */
const SIGN_IN_A_LINK = '\u0002';

/** The accent an entity names after its letter: `&eacute;`, `&Ccedil;`. */
const ACCENTS: Readonly<Record<string, string>> = {
  acute: '\u0301',
  grave: '\u0300',
  circ: '\u0302',
  uml: '\u0308',
  tilde: '\u0303',
  cedil: '\u0327',
  ring: '\u030a',
  caron: '\u030c',
  ogon: '\u0328',
  breve: '\u0306',
  macr: '\u0304',
  dot: '\u0307',
  dblac: '\u030b',
};

/**
 * The other entities a name, an address or a number is written with. A
 * currency's stays, which its amount is read by. An apostrophe is read as a
 * curved one, which ends no link.
 */
const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: '\u2019',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201c',
  rdquo: '\u201d',
  laquo: '\u00ab',
  raquo: '\u00bb',
  commat: '@',
  period: '.',
  comma: ',',
  colon: ':',
  semi: ';',
  lowbar: '_',
  plus: '+',
  num: '#',
  sol: '/',
  bsol: '\\',
  lpar: '(',
  rpar: ')',
  lsqb: '[',
  lbrack: '[',
  rsqb: ']',
  rbrack: ']',
  hyphen: '\u2010',
  dash: '\u2010',
  ndash: '\u2013',
  mdash: '\u2014',
  middot: '\u00b7',
  nbsp: '\u00a0',
  ensp: '\u2002',
  emsp: '\u2003',
  thinsp: '\u2009',
  numsp: '\u2007',
  puncsp: '\u2008',
  hairsp: '\u200a',
  shy: '\u00ad',
  zwnj: '\u200c',
  zwj: '\u200d',
  zerowidthspace: '\u200b',
  nobreak: '\u2060',
  szlig: '\u00df',
  aelig: '\u00e6',
  oelig: '\u0153',
  oslash: '\u00f8',
  ostrok: '\u00f8',
  lstrok: '\u0142',
  dstrok: '\u0111',
  eth: '\u00f0',
  thorn: '\u00fe',
  imath: '\u0131',
  inodot: '\u0131',
  micro: '\u00b5',
  ordf: '\u00aa',
  ordm: '\u00ba',
  // A page shows each of these as a space.
  tab: ' ',
  newline: ' ',
  emsp13: '\u2004',
  emsp14: '\u2005',
  thickspace: '\u2005',
  thinspace: '\u2009',
  hairspace: '\u200a',
  verythinspace: '\u200a',
  nonbreakingspace: '\u00a0',
  mediumspace: '\u205f',
  lrm: '\u200e',
  rlm: '\u200f',
  // The signs that stand between two words, or beside one.
  excl: '!',
  quest: '?',
  iexcl: '\u00a1',
  iquest: '\u00bf',
  ast: '*',
  midast: '*',
  equals: '=',
  percnt: '%',
  permil: '\u2030',
  verbar: '|',
  vert: '|',
  vbar: '|',
  brvbar: '\u00a6',
  lcub: '{',
  lbrace: '{',
  rcub: '}',
  rbrace: '}',
  hat: '^',
  grave: '`',
  acute: '\u00b4',
  uml: '\u00a8',
  cedil: '\u00b8',
  macr: '\u00af',
  circ: '\u02c6',
  tilde: '\u02dc',
  prime: '\u2032',
  sbquo: '\u201a',
  bdquo: '\u201e',
  lsaquo: '\u2039',
  rsaquo: '\u203a',
  rsquor: '\u2019',
  horbar: '\u2015',
  minus: '\u2212',
  oline: '\u203e',
  frasl: '\u2044',
  bull: '\u2022',
  bullet: '\u2022',
  centerdot: '\u00b7',
  periodcentered: '\u00b7',
  sdot: '\u22c5',
  hellip: '\u2026',
  mldr: '\u2026',
  dagger: '\u2020',
  sect: '\u00a7',
  para: '\u00b6',
  copy: '\u00a9',
  reg: '\u00ae',
  trade: '\u2122',
  deg: '\u00b0',
  plusmn: '\u00b1',
  times: '\u00d7',
  divide: '\u00f7',
  not: '\u00ac',
  frac12: '\u00bd',
  frac14: '\u00bc',
  frac34: '\u00be',
  sup1: '\u00b9',
  sup2: '\u00b2',
  sup3: '\u00b3',
  larr: '\u2190',
  uarr: '\u2191',
  rarr: '\u2192',
  darr: '\u2193',
  harr: '\u2194',
  loz: '\u25ca',
  check: '\u2713',
  star: '\u2606',
  starf: '\u2605',
  phone: '\u260e',
};

const ENTITY = /&(?:#(\d{1,7});?|#x([\da-f]{1,6});?|([a-z]{2,16}\d{0,2});)/gi;
const AN_ENTITY = /&(?:#\d|#x[\da-f]|[a-z]{2,16}\d{0,2};)/i;

/** The character an entity gives the code of. */
function ofCode(code: number): string | undefined {
  // A tab and the end of a line, which a page shows as a space.
  if (code === 0x09 || code === 0x0a || code === 0x0d) return ' ';
  if (code < 0x20 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return undefined;
  if (code === 0x27) return ENTITIES.apos;
  return code < 0x100 ? windows1252(code) : String.fromCodePoint(code);
}

/** The character an entity names; undefined for one that is none, or that no name is written with. */
function ofName(name: string): string | undefined {
  const lower = name.toLowerCase();
  if (Object.hasOwn(ENTITIES, lower)) {
    const char = ENTITIES[lower];
    return /^\p{Lu}/u.test(name) && /\p{Ll}/u.test(char) ? char.toUpperCase() : char;
  }
  const accent = lower.slice(1);
  if (!Object.hasOwn(ACCENTS, accent)) return undefined;
  const letter = (name.charAt(0) + ACCENTS[accent]).normalize('NFC');
  return letter.length === 1 ? letter : undefined;
}

/** What the text of a page writes as an entity. */
const IN_A_PAGE: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
};

/** Each entity of a text, and the character it stands for: a letter, a space, a sign, or a digit from 0 to 9. */
export function entitiesOf(text: string): Piece[] {
  if (!text.includes('&')) return [];
  const pieces: Piece[] = [];
  for (const { 0: entity, 1: decimal, 2: hex, 3: name, index } of text.matchAll(ENTITY)) {
    const reads =
      name !== undefined
        ? ofName(name)
        : ofCode(decimal !== undefined ? parseInt(decimal, 10) : parseInt(hex, 16));
    if (reads === undefined) continue;
    pieces.push({ start: index, end: index + entity.length, reads: plainDigits(reads) });
  }
  return pieces;
}

/** What replaces a stretch of the text of a page: its signs as entities where that stretch wrote one. */
export const asThePageWrites = (replacement: string, stretch: string): string =>
  AN_ENTITY.test(stretch) ? replacement.replace(/[&<>"]/g, (sign) => IN_A_PAGE[sign]) : replacement;

/** A text with its entities read; undefined where it holds none. */
function entitiesRead(text: string): Reading | undefined {
  const pieces = entitiesOf(text);
  return pieces.length === 0 ? undefined : new PiecesRead(text, pieces, asThePageWrites);
}

const ESCAPES = /(?:%[\da-f]{2})+/gi;
const AN_ESCAPE = /%[\da-f]{2}/i;

/** An address or a number to write to or to call: `mailto:`, whose words are those of a sentence. */
const TO_WRITE_TO = /\b(?:mailto|tel|sms|sip|callto|skype|whatsapp):[^\s<>"']+/gi;

/** What an escape writes in a sentence without being one: "20%06 12" holds a phone, "10%30" no zero. */
// oxlint-disable-next-line no-control-regex
const NO_ESCAPE_OF_A_SENTENCE = /^[\u0000-\u001fA-Za-z0-9]$/;

/** What an escape writes in a link, but where it would end it. */
const readInALink = (char: string): string => {
  if (char === "'") return ENTITIES.apos;
  if (/\s/.test(char)) return SPACE_IN_A_LINK;
  return /[<>"]/.test(char) ? SIGN_IN_A_LINK : char;
};

interface EscapedCharacter {
  char: string;
  bytes: number;
  isUtf8: boolean;
}

/** The characters bytes write: in UTF-8, and in Windows-1252 for a byte that is none of it. */
function charactersOf(bytes: Uint8Array): EscapedCharacter[] {
  const utf8 = charsetOf('utf-8');
  const read: EscapedCharacter[] = [];
  for (let at = 0; at < bytes.length; at += read[read.length - 1].bytes) {
    const lead = bytes[at];
    const count = lead < 0x80 ? 1 : lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : 2;
    const own = bytes.subarray(at, at + count);
    const char = own.length === count ? utf8?.text(own) : undefined;
    read.push(
      char === undefined
        ? { char: windows1252(lead), bytes: 1, isUtf8: false }
        : { char, bytes: count, isUtf8: true },
    );
  }
  return read;
}

/** Where a sign a link may not hold as it is goes, by its code, until it is escaped: letters no font has. */
const MARKED = 0xe000;
const UNSAFE = /[\s<>"'%#?&/\\]/g;
// oxlint-disable-next-line no-control-regex
const MARKS = /[\u0001\u0002\ue000-\ue07f]/g;

/**
 * What takes the place of something in a link: what would end the link, or
 * say something else in it, marked for {@link encodedRead} to write escaped.
 */
export const inALink = (replacement: string): string =>
  replacement.replace(UNSAFE, (sign) =>
    String.fromCharCode(MARKED + (/\s/.test(sign) ? 0x20 : sign.charCodeAt(0))),
  );

const escaped = (char: string): string => {
  if (char === SPACE_IN_A_LINK) return '%20';
  if (char === SIGN_IN_A_LINK) return '%22';
  const code = char.charCodeAt(0);
  const sign = code >= MARKED && code < MARKED + 0x80 ? String.fromCharCode(code - MARKED) : char;
  return Array.from(
    Buffer.from(sign, 'utf8'),
    (byte) => `%${byte.toString(16).toUpperCase().padStart(2, '0')}`,
  ).join('');
};

/** What an escaped stretch writes escaped: any sign but those of a word, and any letter with an accent. */
const TO_ESCAPE = /[^\w.~+-]/gu;

/** Whether places given one after another are in one of some stretches in order. */
function within(stretches: ReadonlyArray<readonly [number, number]>): (at: number) => boolean {
  let next = 0;
  return (at) => {
    while (next < stretches.length && stretches[next][1] <= at) next++;
    return next < stretches.length && stretches[next][0] <= at;
  };
}

/** A text with its escapes read, those of a link and those of a sentence; undefined where it holds none. */
function escapesRead(text: string): Reading | undefined {
  if (!text.includes('%') || !AN_ESCAPE.test(text)) return undefined;
  const isInALink = within(linksOf(text));
  const isToWriteTo = within(
    Array.from(text.matchAll(TO_WRITE_TO), ({ 0: all, index }) => [index, index + all.length]),
  );
  const pieces: Piece[] = [];
  for (const { 0: run, index } of text.matchAll(ESCAPES)) {
    const [ofALink, every] = [isInALink(index), isToWriteTo(index)];
    let start = index;
    for (const { char, bytes, isUtf8 } of charactersOf(
      Buffer.from(run.replaceAll('%', ''), 'hex'),
    )) {
      const end = start + 3 * bytes;
      if (ofALink) pieces.push({ start, end, reads: readInALink(char) });
      else if (every || (isUtf8 && !NO_ESCAPE_OF_A_SENTENCE.test(char))) {
        pieces.push({ start, end, reads: char });
      }
      start = end;
    }
  }
  if (pieces.length === 0) return undefined;
  return new PiecesRead(text, pieces, (replacement, stretch) => {
    if (!AN_ESCAPE.test(stretch)) return replacement;
    const all = replacement.replace(TO_ESCAPE, escaped);
    return /%2b/i.test(stretch) ? all.replaceAll('+', '%2B') : all;
  });
}

/** What replaces an encoded word that cannot be read: it says that something stood there, and nothing of it. */
export const UNREADABLE_WORD = '[REDACTED]';

/**
 * One after another, each of what the one before it reads. A page a page
 * quotes writes its entities over, `&amp;eacute;`, and a link a link holds its
 * escapes, `%2540`; a payload within a payload, `\\n`.
 */
const READINGS: ReadonlyArray<(text: string) => Reading | undefined> = [
  stringEscapesRead,
  entitiesRead,
  entitiesRead,
  stringEscapesRead,
  headerPartsRead,
  (text) => encodedWordsRead(text, UNREADABLE_WORD),
  quotedLettersRead,
  escapesRead,
  escapesRead,
  escapesRead,
  digitsRead,
];

/** What a text with none of the signs those are written by may still hold. */
const DIGITS_ALONE: typeof READINGS = [digitsRead];

/** A text as every other form it holds reads, and its changes as they are written. */
export interface EncodedRead {
  text: string;
  /** The changes of what it reads as changes of what is written, first to last. */
  back: (changes: readonly Change[]) => Change[];
}

/** Changes with what stands in a link escaped, as a link writes it ({@link inALink}). */
const written = (changes: readonly Change[]): Change[] =>
  changes.map((change) => ({
    ...change,
    replacement: change.replacement.replace(MARKS, escaped),
  }));

/**
 * A text with what it writes in another form read: itself, where it writes
 * nothing so.
 */
export function encodedRead(text: string): EncodedRead {
  const mayHoldOne = ['=', '%', '&', '\\'].some((sign) => text.includes(sign));
  const reading = readThrough(text, mayHoldOne ? READINGS : DIGITS_ALONE);
  if (!reading) return { text, back: written };
  return { text: reading.text, back: (changes) => written(reading.back(changes)) };
}

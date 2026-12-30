/**
 * The bodies a raw email writes encoded, kept whole in a text: a message
 * pasted in a description, or stored as it was received. What stands after
 * `Content-Transfer-Encoding: base64`, or `quoted-printable`, up to the next
 * part of the message, is read as the text it is, and a change of it is
 * written in the encoding it had: a quoted-printable body keeps every byte
 * around the change, a base64 one is encoded again whole.
 *
 * A base64 body that is no text, an image or a PDF, is left as it is, and so
 * is base64 that no such header announces, and a body in a charset that is
 * not read. A body pasted once it was decoded, its headers with it, is read as
 * it is written: "Quorvath" alone on its line is a name, and no file. Outside a message, what quoted-printable writes of an accented
 * letter, "Z=C3=A9lie", and of an address, "zq=40acme.example", is read where
 * it stands ({@link quotedLettersRead}).
 *
 * Pure: a text in, what it reads out.
 */

import { charsetOf, type Charset } from './charsets.js';
import {
  changed,
  digitsRead,
  PiecesRead,
  readThrough,
  type Piece,
  type Reading,
} from './textReading.js';
import { linksOf } from './webAddresses.js';

/** A part of a text, read by itself: the one that holds a body's text, or what stands between two. */
export interface PartOfAMessage {
  /** Where it starts in the text, and what is written there. */
  start: number;
  written: string;
  /** What it reads; undefined where it reads as written. */
  reading?: Reading;
  /** Whether nothing is looked for in it: a file. */
  isAFile?: true;
}

/** What says that a body is encoded, and how. */
const ENCODING = /^content-transfer-encoding:[ \t]*(base64|quoted-printable)\b/gim;

/** A header of a message, or the rest of one on its next line. */
const HEADER = /^(?:[A-Za-z][A-Za-z0-9-]*:|[ \t]+\S)/;

/** The most characters of headers read before the one that gives the encoding. */
const HEADERS_REACH = 4_000;

const CHARSET = /^content-type:(?:[^\r\n]|\r?\n[ \t])*?;\s*charset\s*=\s*"?([\w.:+-]+)/im;
const TYPE = /^content-type:\s*([\w-]+)\//im;

/** A line of base64. */
const BASE_64_LINE = /^[A-Za-z0-9+/]+={0,2}[ \t]*$/;

/** A line that is one word as people write it, though base64 has all its letters. */
const A_WORD = /^(?:[A-Za-z]?[a-z]+|[A-Z]+)[ \t]*$/;

/** The start of a body whose lines are full, as no word is long: a file's, or a long text's. */
const A_FULL_LINE = /^\S{40}/;

/** The most bytes of a character that a text cut at its field's length ends within. */
const CUT_BYTES = 3;

/** Signs no text has: a file's. */
// oxlint-disable-next-line no-control-regex
const NO_TEXT = /[\u0000-\u0008\u000e-\u001a\u001c-\u001f]/;

/** A line of a text: where it starts, where it ends, and where the next one starts. */
interface Line {
  start: number;
  end: number;
  next: number;
}

function lineAt(text: string, start: number): Line {
  const broken = text.indexOf('\n', start);
  if (broken === -1) return { start, end: text.length, next: text.length };
  const end = broken > start && text.charAt(broken - 1) === '\r' ? broken - 1 : broken;
  return { start, end, next: broken + 1 };
}

/** Where the headers around one of them start, and where the body after them does; undefined where none follows. */
function headersAround(text: string, at: number): { from: number; body: number } | undefined {
  const before = text.slice(Math.max(0, at - HEADERS_REACH), at);
  let from = at;
  for (const line of before.split('\n').slice(0, -1).reverse()) {
    if (!HEADER.test(line)) break;
    from -= line.length + 1;
  }
  let line = lineAt(text, lineAt(text, at).next);
  while (line.start < text.length && HEADER.test(text.slice(line.start, line.end))) {
    line = lineAt(text, line.next);
  }
  while (line.start < text.length && text.slice(line.start, line.end).trim() === '') {
    line = lineAt(text, line.next);
  }
  return line.start < text.length ? { from, body: line.start } : undefined;
}

/** Where the part a body starts ends: at the next line that begins as the one before its headers does, or that the message says. */
function endOfPart(text: string, headers: number, body: number): number {
  const boundaries = [...text.slice(0, body).matchAll(/\bboundary\s*=\s*"?([^"\s;]+)/gi)].map(
    ([, boundary]) => `--${boundary}`,
  );
  const before = text.slice(0, headers).trimEnd();
  const last = before.slice(before.lastIndexOf('\n') + 1).trim();
  if (/^--\S/.test(last)) boundaries.push(last);
  const ends = boundaries
    .map((boundary) => text.indexOf(`\n${boundary}`, body - 1))
    .filter((end) => end !== -1);
  const end = Math.max(body, Math.min(text.length, ...ends));
  return text.charAt(end - 1) === '\r' ? end - 1 : end;
}

/** A character of a charset that has none for one: without its accent, or a question mark. */
function writtenIn(charset: Charset, text: string): Buffer {
  const whole = charset.write(text);
  if (whole) return whole;
  return Buffer.concat(
    [...text].map(
      (char) =>
        charset.write(char) ??
        charset.write(char.normalize('NFD').replace(/\p{M}+/gu, '')) ??
        Buffer.from('?'),
    ),
  );
}

const escapedByte = (byte: number): string =>
  `=${byte.toString(16).toUpperCase().padStart(2, '0')}`;

/** What replaces a stretch of a quoted-printable body: its letters without an accent as they are. */
const inQuotedPrintable =
  (charset: Charset) =>
  (replacement: string): string =>
    Array.from(writtenIn(charset, replacement), (byte) =>
      byte === 0x3d || byte > 0x7e ? escapedByte(byte) : String.fromCharCode(byte),
    ).join('');

/** Bytes written one after another, `=C3=A9`, a line cut between two of them among it. */
const ESCAPED_BYTES = /(?:=[\da-f]{2}(?:=[ \t]*\r?\n(?==[\da-f]{2}))?)+|=[ \t]*\r?\n/gi;

/** The pieces a run of escaped bytes reads as, a character each; undefined where they are no text. */
function piecesOf(run: string, at: number, charset: Charset): Piece[] | undefined {
  const bytes = [...run.matchAll(/=([\da-f]{2})/gi)];
  const read = charset.characters(Uint8Array.from(bytes, ([, hex]) => parseInt(hex, 16)));
  if (!read) return undefined;
  let byte = 0;
  return read.map(({ char, bytes: count }) => {
    const start = at + bytes[byte].index;
    byte += count;
    return { start, end: at + bytes[byte - 1].index + 3, reads: char };
  });
}

/** A quoted-printable body as it reads. */
function quotedPrintableRead(body: string, charset: Charset): Reading {
  const pieces = [...body.matchAll(ESCAPED_BYTES)].flatMap(({ 0: run, index }): Piece[] => {
    if (!/^=[\da-f]{2}/i.test(run)) return [{ start: index, end: index + run.length, reads: '' }];
    return piecesOf(run, index, charset) ?? piecesOf(run, index, LETTERS) ?? [];
  });
  return new PiecesRead(body, pieces, inQuotedPrintable(charset));
}

/** Bytes that are no text of the charset they are said to be in, as mail programs send them. */
const LETTERS: Charset = charsetOf('windows-1252') ?? {
  text: () => undefined,
  characters: () => undefined,
  write: () => undefined,
};

/** A base64 body, and what its headers say of it. */
interface Base64Body {
  body: string;
  charset: Charset;
  /** Whether they say it is a text. */
  isText: boolean;
  /** Whether the text it stands in ends with it, cut at its field's length now and then. */
  isCut: boolean;
  /** Where they name its charset, counted from its start; undefined where they name none. */
  named: { start: number; end: number } | undefined;
}

/** A base64 body as it reads; undefined for a file. */
function base64Read({ body, charset, isText, isCut, named }: Base64Body): Reading | undefined {
  const plain = body.replace(/\s+/g, '');
  const isFull = A_FULL_LINE.test(body);
  // A few letters on lines of their own are words, "Dossier45" then "Quorvath".
  if (!isFull && body.split('\n').some((line) => A_WORD.test(line.trimEnd()))) return undefined;
  if (!isCut && plain.replace(/=+$/, '').length % 4 === 1) return undefined;
  const bytes = Buffer.from(plain, 'base64');
  let text = charset.text(bytes);
  for (let cut = 1; isCut && text === undefined && cut <= CUT_BYTES; cut++) {
    text = charset.text(bytes.subarray(0, bytes.length - cut));
  }
  if (text === undefined && isText && (isFull || plain.endsWith('='))) text = LETTERS.text(bytes);
  if (text === undefined || text === '' || NO_TEXT.test(text)) return undefined;
  const read = text;
  const line = /\s/.exec(body)?.index ?? body.length;
  const newline = body.includes('\r\n') ? '\r\n' : '\n';
  return {
    text: read,
    back: (changes) => {
      if (changes.length === 0) return [];
      const written = changed(read, changes);
      const own = charset.write(written);
      // A name its charset has no letter for: the body goes in UTF-8, and its header says so.
      const inUtf8 = own === undefined && named !== undefined;
      const encoded = (
        own ?? (inUtf8 ? Buffer.from(written, 'utf8') : writtenIn(charset, written))
      ).toString('base64');
      const lines = encoded.match(new RegExp(`.{1,${line}}`, 'g')) ?? [];
      return [
        ...(inUtf8 ? [{ ...named, replacement: 'utf-8' }] : []),
        { start: 0, end: body.length, replacement: lines.join(newline) },
      ];
    },
  };
}

/** Where the lines of base64 that start a part end: before a word, where the last of them may be. */
function endOfBase64(text: string, body: number, end: number): number {
  let past = body;
  const full = lineAt(text, body).end - body;
  let isLast = true;
  for (let line = lineAt(text, body); line.start < end; line = lineAt(text, line.next)) {
    const written = text.slice(line.start, line.end);
    if (!BASE_64_LINE.test(written) || (isLast && A_WORD.test(written))) break;
    past = line.end;
    isLast = written.length < full;
    if (written.includes('=')) break;
  }
  return past;
}

/** The body one of the headers that say an encoding announces; undefined where none follows. */
function bodyAfter(text: string, at: number, isBase64: boolean): PartOfAMessage | undefined {
  const around = headersAround(text, at);
  if (!around) return undefined;
  const { from, body: start } = around;
  const headers = text.slice(from, start);
  const end = isBase64
    ? endOfBase64(text, start, endOfPart(text, from, start))
    : endOfPart(text, from, start);
  if (end <= start) return undefined;
  const written = text.slice(start, end);
  const said = CHARSET.exec(headers);
  const label = said?.[1];
  const charset = charsetOf(label ?? 'utf-8');
  if (!isBase64)
    return { start, written, reading: quotedPrintableRead(written, charset ?? LETTERS) };
  const type = TYPE.exec(headers)?.[1].toLowerCase();
  const labelled = said && label ? from + said.index + said[0].length - start : undefined;
  const reading =
    charset &&
    base64Read({
      body: written,
      charset,
      isText: type === 'text',
      isCut: end >= text.trimEnd().length,
      named:
        labelled === undefined || label === undefined
          ? undefined
          : { start: labelled - label.length, end: labelled },
    });
  if (reading) return { start, written, reading };
  const isAFile =
    A_FULL_LINE.test(written) ||
    written.trimEnd().endsWith('=') ||
    (type !== undefined && type !== 'text');
  return isAFile ? { start, written, isAFile } : undefined;
}

/** A part of a message with the digits of any script read by their value. */
function inPlainDigits(part: PartOfAMessage): PartOfAMessage {
  if (part.isAFile) return part;
  const reading = readThrough(part.written, [() => part.reading, digitsRead]);
  return reading ? { ...part, reading } : part;
}

/**
 * A text by its parts, in order: the bodies a raw message in it writes
 * encoded, and what stands between them. One part for a text that holds none.
 * Each is read with its digits written 0 to 9 ({@link digitsRead}): cut by a
 * tag of a rich text, a number is told by the digits on either side.
 */
export function partsOfAMessage(text: string): PartOfAMessage[] {
  const parts: PartOfAMessage[] = [];
  let at = 0;
  // The word alone first: one search of a text costs less than its headers read.
  const mayHoldOne = /transfer-/i.test(text);
  for (const { 1: way, index } of mayHoldOne ? text.matchAll(ENCODING) : []) {
    if (index < at) continue;
    const body = bodyAfter(text, index, way.toLowerCase() === 'base64');
    if (!body) continue;
    parts.push({ start: at, written: text.slice(at, body.start) }, body);
    at = body.start + body.written.length;
  }
  return [...parts, { start: at, written: text.slice(at) }].map(inPlainDigits);
}

/** A letter with an accent of two bytes or more, as quoted-printable writes it. */
const IN_UTF_8 = String.raw`(?:=[c-fC-F][\da-fA-F](?:=[89abAB][\da-fA-F]){1,3})+`;

/** One of a byte, between two letters or at the end of a word: "name=Dean" writes none. */
const IN_ONE_BYTE = String.raw`(?<=\p{L})=(?:[C-F][\dA-F](?=\p{Ll})|[EF]\d(?![\p{L}\p{N}]))`;

/** The `@` of an address. */
const AT_SIGN = String.raw`(?<=[\p{L}\p{N}_+-])=40(?=[\p{L}\p{N}-]+\.[\p{L}\p{N}.-]*\p{L}{2})`;

const QUOTED_LETTERS = new RegExp(`${IN_UTF_8}|${IN_ONE_BYTE}|${AT_SIGN}`, 'gu');

/**
 * A text with what quoted-printable writes of its letters read, though no
 * header says it is so written; undefined where it holds none.
 */
export function quotedLettersRead(text: string): Reading | undefined {
  if (!text.includes('=')) return undefined;
  const utf8 = charsetOf('utf-8') ?? LETTERS;
  let links: Array<[number, number]> | undefined;
  // "?zoom=40maps.example.com" is a question and its answer.
  const isInALink = (at: number): boolean =>
    (links ??= linksOf(text)).some(([start, end]) => at >= start && at < end);
  const pieces = [...text.matchAll(QUOTED_LETTERS)].flatMap(({ 0: run, index }) =>
    run === '=40' && isInALink(index)
      ? []
      : (piecesOf(run, index, utf8) ?? piecesOf(run, index, LETTERS) ?? []),
  );
  if (pieces.length === 0) return undefined;
  const encoded = inQuotedPrintable(utf8);
  return new PiecesRead(text, pieces, (replacement, stretch) =>
    /=[\da-f]{2}/i.test(stretch) ? encoded(replacement) : replacement,
  );
}

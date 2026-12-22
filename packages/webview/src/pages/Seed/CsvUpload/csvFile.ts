/**
 * A CSV file as the import reads it: its columns and its rows, or why none of
 * it is kept. What the parser says went wrong is read here: dropped, a stray
 * quotation mark read all the rows after it as one value, and a separator left
 * unquoted moved a row's cells one column over, with no word of either.
 */

import Papa from 'papaparse';
import { CSV_IMPORT_MAX_ROWS } from '@sandforge/shared';

/** The text of a file, and how sure its reading is. */
export interface DecodedCsv {
  text: string;
  /**
   * Of a file read as Windows-1252, a word whose accent tells whether that
   * was right: nothing in the file names its encoding.
   */
  windows1252Sample?: string;
}

/** What stands between two words of a CSV. */
const WORD_WITH_ACCENT = /[^\s",;|]*\P{ASCII}[^\s",;|]*/u;

/** The first word of a text that holds a character past ASCII, cut short when it is long. */
function accentedWord(text: string): string {
  const at = text.search(/\P{ASCII}/u);
  return WORD_WITH_ACCENT.exec(text.slice(Math.max(0, at - 30), at + 30))?.[0] ?? '';
}

/**
 * Read the bytes of a file as text: UTF-8, UTF-16 under its mark, or
 * Windows-1252, which Excel gives a plain CSV in Western Europe — read as
 * UTF-8, each of its accents went into the org as a replacement character.
 * Undefined for bytes that are none of them.
 */
export function decodeCsv(bytes: Uint8Array): DecodedCsv | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(bytes) };
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder('utf-16be').decode(bytes) };
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    const text = new TextDecoder('windows-1252').decode(bytes);
    // Five bytes have no character in Windows-1252 and come out as controls:
    // a file that holds one is in another encoding, or no text at all.
    return /[\u0080-\u009f]/.test(text)
      ? undefined
      : { text, windows1252Sample: accentedWord(text) };
  }
}

/** Rows of the file, named by the line each starts on: the first {@link LINES_NAMED}. */
export interface NamedRows {
  count: number;
  lines: number[];
}

/** What a file holds. */
export interface CsvFileRows {
  headers: string[];
  rows: Record<string, string>[];
  /** The rows with fewer cells than the header, when there are any: the missing ones are empty. */
  shortRows?: NamedRows;
}

/** Why none of a file is kept. */
export type CsvFileRefusal =
  | { refused: 'tooManyRows' }
  | { refused: 'quotes'; line: number }
  | { refused: 'tooManyCells'; rows: NamedRows };

/** The lines a message names, at most. */
const LINES_NAMED = 5;

const LINE_BREAK = /\r\n|\r|\n/g;

/** The line breaks a text holds. */
function lineBreaksIn(text: string): number {
  return text.match(LINE_BREAK)?.length ?? 0;
}

/**
 * The rows at `indexes`, counted as the parser counts them — the header and
 * the blank lines aside —, named by their lines: both, and the line breaks
 * inside a value, move a row away from its index.
 */
function namedRows(text: string, delimiter: string, indexes: readonly number[]): NamedRows {
  const wanted = new Set(indexes.slice(0, LINES_NAMED));
  const lines: number[] = [];
  let line = 1;
  let index = -1;
  for (const cells of Papa.parse<string[]>(text, { delimiter }).data) {
    const blank = cells.length === 1 && cells[0] === '';
    if (!blank && wanted.has(index++)) lines.push(line);
    line += 1 + cells.reduce((breaks, cell) => breaks + lineBreaksIn(cell), 0);
  }
  return { count: indexes.length, lines };
}

/** The rows of a CSV under its header, the first `most` lines of it alone, or all with 0. */
function rowsUnderHeader(text: string, most: number): Papa.ParseResult<Record<string, string>> {
  return Papa.parse(text, {
    header: true,
    dynamicTyping: false,
    skipEmptyLines: true,
    preview: most,
  });
}

/**
 * Read the text of a CSV file whose first row names its columns. A file of
 * more rows than one import takes is read one row past them and no further.
 */
export function parseCsv(text: string): CsvFileRows | CsvFileRefusal {
  let parsed = rowsUnderHeader(text, CSV_IMPORT_MAX_ROWS + 1);
  // Blank lines count towards what is read, and are no rows: a file they alone
  // cut short is read whole.
  if (parsed.meta.truncated && parsed.data.length <= CSV_IMPORT_MAX_ROWS) {
    parsed = rowsUnderHeader(text, 0);
  }
  const { data, errors, meta } = parsed;
  if (data.length > CSV_IMPORT_MAX_ROWS) return { refused: 'tooManyRows' };

  const quotes = errors.find((error) => error.type === 'Quotes');
  if (quotes) {
    return { refused: 'quotes', line: 1 + lineBreaksIn(text.slice(0, quotes.index ?? 0)) };
  }
  const rowsOf = (code: string): number[] =>
    errors.flatMap((error) => (error.code === code && error.row !== undefined ? [error.row] : []));
  const long = rowsOf('TooManyFields');
  if (long.length > 0) {
    return { refused: 'tooManyCells', rows: namedRows(text, meta.delimiter, long) };
  }
  const short = rowsOf('TooFewFields');
  return {
    headers: meta.fields ?? [],
    rows: data,
    ...(short.length > 0 ? { shortRows: namedRows(text, meta.delimiter, short) } : {}),
  };
}

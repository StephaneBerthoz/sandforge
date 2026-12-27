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
  /**
   * The line the columns were named by, when blank rows stand above it: where
   * the names are missing, that line is the first record. Absent when it is
   * the first line, or the one under the line that names the separator.
   */
  headerLine?: number;
  rows: Record<string, string>[];
  /** The rows with fewer cells than the header, when there are any: the missing ones are empty. */
  shortRows?: NamedRows;
  /**
   * The rows that hold nothing, left out, with a record under them: the
   * records are counted without them, and those after one stand lower in the
   * file than their number says. Absent when there is none.
   */
  blankRows?: NamedRows;
}

/** Why none of a file is kept. */
export type CsvFileRefusal =
  | { refused: 'empty' }
  /** A header, and no row under it. */
  | { refused: 'noRows' }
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

/** A text as the parser splits it: from the line of the file it starts on, by its separator. */
interface SplitText {
  text: string;
  firstLine: number;
  delimiter: string;
}

/**
 * The line each row starts on, and whether the row holds nothing: Excel
 * writes a row emptied of its values as separators alone.
 */
function* linedRows({ text, firstLine, delimiter }: SplitText): Generator<{
  line: number;
  blank: boolean;
}> {
  let line = firstLine;
  for (const cells of Papa.parse<string[]>(text, { delimiter }).data) {
    yield { line, blank: cells.every((cell) => cell.trim() === '') };
    line += 1 + cells.reduce((breaks, cell) => breaks + lineBreaksIn(cell), 0);
  }
}

/**
 * The rows at `indexes`, counted as the parser counts them — the header and
 * the blank rows aside —, named by their lines: both, and the line breaks
 * inside a value, move a row away from its index.
 */
function namedRows(split: SplitText, indexes: readonly number[]): NamedRows {
  const wanted = new Set(indexes.slice(0, LINES_NAMED));
  const lines: number[] = [];
  let index = -1;
  for (const { line, blank } of linedRows(split)) {
    if (!blank && wanted.has(index++)) lines.push(line);
  }
  return { count: indexes.length, lines };
}

/** The blank rows between the header and the last of `records` records, or undefined for none. */
function blankRowsIn(split: SplitText, records: number): NamedRows | undefined {
  // No more lines than rows: none is blank, and the file is not read again.
  if (lineBreaksIn(split.text.trimEnd()) <= records) return undefined;
  const found: NamedRows = { count: 0, lines: [] };
  let toCome = records + 1;
  for (const { line, blank } of linedRows(split)) {
    if (!blank) toCome--;
    else if (toCome > 0) {
      found.count++;
      if (found.lines.length < LINES_NAMED) found.lines.push(line);
    }
  }
  return found.count > 0 ? found : undefined;
}

/**
 * The first line of a file that tells Excel its separator, and is no row of
 * it: `sep=;`, in any case, between quotation marks or not. A letter or a
 * digit separates nothing: a column alone may be named so.
 */
const SEPARATOR_LINE = /^\uFEFF?("?)sep=([^\p{L}\p{N}"\r\n])\1(?:\r\n|\r|\n|$)/iu;

/** What stands between the cells of a row, in the files taken for a CSV. */
const SEPARATORS = [',', ';', '\t', '|'];

/**
 * How much of a text the blank rows above its header take: the parser would
 * name the columns after the first of them.
 *
 * @param delimiter - The separator the file names, which may be none of {@link SEPARATORS}.
 */
function aboveHeader(text: string, delimiter = ''): number {
  const separators = SEPARATORS.join('') + delimiter.replace(/[\\\]^-]/, '\\$&');
  // One row at a time: over them all, a file of blank rows overflowed the
  // engine's stack. A cell with nothing in it may stand between quotation marks.
  const blankRow = new RegExp(
    `(?:(?![\\r\\n])[\\s${separators}]|"\\s*")*(?:\\r\\n|\\r|\\n|$)`,
    'uy',
  );
  let above = 0;
  while (above < text.length && blankRow.test(text)) above = blankRow.lastIndex;
  return above;
}

/**
 * The separator that parts the header a text starts with into columns, when
 * the parser read it as `header` alone, or undefined for one column. The
 * parser goes by the first rows, and a short one among them hides the
 * separator of a file of two columns, which was then read as one.
 */
function separatorIn(header: string, text: string): string | undefined {
  let found: { separator: string; cells: number } | undefined;
  for (const separator of SEPARATORS.filter((each) => header.includes(each))) {
    const { data } = Papa.parse<string[]>(text, { delimiter: separator, preview: 1 });
    const cells = data[0]?.length ?? 0;
    if (cells > (found?.cells ?? 1)) found = { separator, cells };
  }
  return found?.separator;
}

/**
 * The rows of a CSV under its header, the first `most` lines of it alone, or
 * all with 0, its separator told by the parser unless `delimiter` names it.
 */
function rowsUnderHeader(
  text: string,
  most: number,
  delimiter?: string,
): Papa.ParseResult<Record<string, string>> {
  return Papa.parse(text, {
    header: true,
    dynamicTyping: false,
    // A row of separators alone is as empty as a line with nothing on it.
    skipEmptyLines: 'greedy',
    preview: most,
    ...(delimiter !== undefined ? { delimiter } : {}),
  });
}

/**
 * Read the text of a CSV file whose first row that is not blank names its
 * columns, after the line that names its separator when it has one. A file of
 * more rows than one import takes is read one line past them, and whole when
 * blank lines alone take it there.
 */
export function parseCsv(file: string): CsvFileRows | CsvFileRefusal {
  const separatorLine = SEPARATOR_LINE.exec(file);
  const start = separatorLine?.[0].length ?? 0;
  let delimiter = separatorLine?.[2];
  const above = aboveHeader(file.slice(start), delimiter);
  const text = file.slice(start + above);
  const firstLine = 1 + lineBreaksIn(file.slice(0, start + above));
  let parsed = rowsUnderHeader(text, CSV_IMPORT_MAX_ROWS + 1, delimiter);
  const [only, ...others] = parsed.meta.fields ?? [];
  if (delimiter === undefined && only !== undefined && others.length === 0) {
    delimiter = separatorIn(only, text);
    if (delimiter !== undefined) parsed = rowsUnderHeader(text, CSV_IMPORT_MAX_ROWS + 1, delimiter);
  }
  // Blank lines count towards what is read, and are no rows: a file they alone
  // cut short is read whole.
  if (parsed.meta.truncated && parsed.data.length <= CSV_IMPORT_MAX_ROWS) {
    parsed = rowsUnderHeader(text, 0, delimiter);
  }
  const { data, errors, meta } = parsed;
  if (data.length > CSV_IMPORT_MAX_ROWS) return { refused: 'tooManyRows' };

  const quotes = errors.find((error) => error.type === 'Quotes');
  if (quotes) {
    return { refused: 'quotes', line: firstLine + lineBreaksIn(text.slice(0, quotes.index ?? 0)) };
  }
  const headers = meta.fields ?? [];
  if (headers.every((header) => header.trim() === '')) return { refused: 'empty' };
  if (data.length === 0) return { refused: 'noRows' };
  const rowsOf = (code: string): number[] =>
    errors.flatMap((error) => (error.code === code && error.row !== undefined ? [error.row] : []));
  const split: SplitText = { text, firstLine, delimiter: meta.delimiter };
  const long = rowsOf('TooManyFields');
  if (long.length > 0) return { refused: 'tooManyCells', rows: namedRows(split, long) };
  const short = rowsOf('TooFewFields');
  const blankRows = blankRowsIn(split, data.length);
  return {
    headers,
    ...(above > 0 ? { headerLine: firstLine } : {}),
    rows: data,
    ...(short.length > 0 ? { shortRows: namedRows(split, short) } : {}),
    ...(blankRows ? { blankRows } : {}),
  };
}

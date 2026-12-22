/**
 * A CSV file as the import reads it: its columns and its rows, or why none of
 * it is kept. What the parser says went wrong is read here: dropped, a stray
 * quotation mark read all the rows after it as one value, and a separator left
 * unquoted moved a row's cells one column over, with no word of either.
 */

import Papa from 'papaparse';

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
  { refused: 'quotes'; line: number } | { refused: 'tooManyCells'; rows: NamedRows };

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

/** Read the text of a CSV file whose first row names its columns. */
export function parseCsv(text: string): CsvFileRows | CsvFileRefusal {
  const { data, errors, meta } = Papa.parse<Record<string, string>>(text, {
    header: true,
    dynamicTyping: false,
    skipEmptyLines: true,
  });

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

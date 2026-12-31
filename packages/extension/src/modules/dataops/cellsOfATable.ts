/**
 * The rows of a table a text holds, cell by cell: the lines of a CSV or of a
 * table typed with bars, and the rows of a page's own. What a column holds is
 * read by its rank, so that a cell of another column between two of them, or
 * an empty one, parts nothing.
 *
 * A page is read with a sign for each character of its tags: those that open
 * a cell, a row or a line are told from the others by the first of theirs.
 *
 * Pure: a text in, where its rows and their cells stand out.
 */

/** What stands for a tag, a character for each of its own. */
const TAG = '\ue000';

/** The first character of a tag that opens a cell, that opens or ends a row, and that ends a line. */
const CELL = '\ue001';
const ROW = '\ue002';
const LINE = '\ue003';

/** Any of them, in a class of a pattern. */
export const TAG_SIGNS = String.raw`\ue000-\ue003`;

const OPENS_A_CELL = /^<t[dh][\s>]/i;
const OF_A_ROW = /^<\/?(?:tr|table)[\s/>]/i;
const ENDS_A_LINE = /^<\/?(?:br|p|div|li|h[1-6])[\s/>]/i;

/**
 * A tag as signs, a character for each of its own; one that names a label is
 * kept as it is, but for the bracket it opens by where it is a cell or a row.
 */
export function asSigns(tag: string, isKept: boolean): string {
  const isACell = OPENS_A_CELL.test(tag);
  const sign = isACell ? CELL : OF_A_ROW.test(tag) ? ROW : undefined;
  if (isKept) return sign === undefined ? tag : sign + tag.slice(1);
  return (sign ?? (ENDS_A_LINE.test(tag) ? LINE : TAG)) + TAG.repeat(tag.length - 1);
}

/** Where a row or a cell starts and ends in the text. */
export type Stretch = readonly [start: number, end: number];

/** What parts the cells of a line, the ones no sentence holds first. */
const PARTS_CELLS = ['\t', ';', '|', ','] as const;

/** What stands before what a cell of a page holds: the rest of its own tag, and those within it. */
const BEFORE_A_CELL = /(?:[\ue000\ue003\s]|<[^<>]*>)*/y;

/** The most cells of a row: past it, no table someone typed. */
const MOST_CELLS = 200;

/** Whether a text may hold a row of three cells: it costs one look at one that has none. */
export const mayHoldRows = (plain: string): boolean => /[\t;|,\ue001]/.test(plain);

/** The rows of a text, first to last: those of the tables of a page, and the lines of all the rest. */
export function* rowsOf(plain: string): Generator<Stretch> {
  const isAPage = plain.includes(CELL);
  const ends = isAPage ? /\ue002|$/g : /[\r\n\ue002\ue003]|$/g;
  let start = 0;
  for (const { index } of plain.matchAll(ends)) {
    const row = plain.slice(start, index);
    if (!isAPage || row.includes(CELL)) yield [start, index];
    else {
      let from = start;
      for (const { index: end } of row.matchAll(/[\r\n\ue003]|$/g)) {
        yield [from, start + end];
        from = start + end + 1;
      }
    }
    start = index + 1;
  }
}

/** What may part the cells of a row: its own tags, or the signs the line holds. */
export function signsOf(plain: string, [start, end]: Stretch): readonly string[] {
  const row = plain.slice(start, end);
  return row.includes(CELL) ? [CELL] : PARTS_CELLS.filter((sign) => row.includes(sign));
}

/** The cells of a row, by what parts them; none for more than a table has. */
export function cellsOf(plain: string, [start, end]: Stretch, sign: string): readonly Stretch[] {
  const cells: Stretch[] = [];
  let from = start;
  if (sign === CELL) {
    for (let at = plain.indexOf(CELL, start); at !== -1 && at < end;) {
      const next = plain.indexOf(CELL, at + 1);
      const to = next === -1 || next > end ? end : next;
      // A tag kept as it is, `<td data-label="First name">`, ends at its bracket.
      const isKept = /[^\ue000-\ue003]/.test(plain.charAt(at + 1));
      BEFORE_A_CELL.lastIndex = isKept ? plain.indexOf('>', at) + 1 : at + 1;
      BEFORE_A_CELL.test(plain);
      cells.push([Math.min(to, BEFORE_A_CELL.lastIndex), to]);
      if (cells.length > MOST_CELLS) return [];
      at = to === next ? next : -1;
    }
    return cells;
  }
  let isQuoted = false;
  let isBlank = true;
  for (let at = start; at < end; at++) {
    const each = plain.charAt(at);
    // What stands between quotes may hold the sign: "Lyon, France".
    if (each === '"' && (isQuoted || isBlank)) isQuoted = !isQuoted;
    else if (each === sign && !isQuoted) {
      cells.push([from, at]);
      if (cells.length > MOST_CELLS) return [];
      from = at + 1;
      isBlank = true;
      continue;
    }
    if (each !== ' ') isBlank = false;
  }
  cells.push([from, end]);
  return cells;
}

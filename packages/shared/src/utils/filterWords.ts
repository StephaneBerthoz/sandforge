/**
 * A SOQL filter, or a statement that holds one, as a line that is not run
 * again quotes it: its fields, its operators and its structure as they are,
 * and `…` in the place of each value it compares with.
 *
 * A filter often names a person: `LastName = 'Quorvath'`, an email address, a
 * date of birth. Whoever typed it needs it whole where the run is taken up or
 * done again: the configuration, the run's own file, the line to type. A log,
 * a report that is sent, a history and a prompt say what was filtered on
 * without saying whom.
 *
 * Kept as they are, since they name no one: `null`, `TRUE` and `FALSE`, the
 * date words (`TODAY`, `LAST_N_DAYS:30`), the number of a LIMIT or an OFFSET,
 * and the date a stamp of the platform's own is compared with (`CreatedDate
 * >= 2025-01-01T00:00:00Z`).
 */

/** What stands where a value of a filter was; between its quotes for a quoted one. */
export const FILTER_VALUE = '…';

/** The dates the platform sets, when a record was made or changed: of nobody's life. */
const STAMPS: ReadonlySet<string> = new Set(['createddate', 'lastmodifieddate', 'systemmodstamp']);

/** A value that is a word and names no one. */
const CONSTANT = /^(?:null|true|false|today|yesterday|tomorrow|(?:last|this|next)_\w+(?::\d+)?)$/i;

/** Where another part of a statement begins, after a condition: never the rest of a value (`All Saints`). */
const NEXT_PART =
  /^(?:where|from|having|(?:group|order)\s+by|(?:limit|offset)\s+\d+|for\s+(?:view|reference|update)|with\s+(?:security_enforced|user_mode|system_mode|data)|all\s+rows|using\s+scope)\b/i;

/** The words that join two conditions, or turn one round. */
const JOIN = /^(?:and|or|not)$/i;

/** What follows a join: another condition, never the rest of a value (`Smith and Sons`). */
const A_CONDITION =
  /^\s*(?:\(|not\b|[\w.]+\s*(?:\(|[=<>!]|(?:like|in|not|includes|excludes)\b)|$)/i;

/** What follows the field of a condition, or the name of a function. */
const COMPARED = /^\s*(?:\(|[=<>!]|(?:like|in|not|includes|excludes)\b)/i;

/** The operators written as words that take a list. */
const TAKES_A_LIST = /^(?:in|includes|excludes)$/i;

/** One piece of a statement: a quoted value, a number or a date, a word, an operator, a space, or a character. */
const PIECES =
  /'(?:[^'\\]|\\[^])*'?|"[^"]*"?|[‘’“”][^‘’“”]*[‘’“”]?|[+-]?\d(?:[\w.:+-]*\w)?|[\p{L}_](?:[\p{L}\p{M}\p{N}_.$]*[\p{L}\p{M}\p{N}_])?(?::\d+)?|[=<>!]+|\s+|[^]/gu;

/** The quotes a value may stand between; SOQL knows the first alone, and refuses the others. */
const QUOTE = /^['"‘’“”]/;

/** A piece of the statement: kept as it is, a value, or what parts two values of a list. */
interface Piece {
  text: string;
  from: number;
  to: number;
  is: 'kept' | 'value' | 'between';
}

/** A parenthesis left open: what it holds, and the part of the statement it stands in. */
interface Opened {
  holds: 'conditions' | 'values' | 'arguments';
  condition: boolean;
}

/**
 * Each piece of a statement, told a value or not. A value is what stands
 * between quotes, a number or a date, and any other word that stands where a
 * value is expected or goes on after one: a filter the org refuses for a
 * quote it lacks (`LastName = Quorvath`) or holds too many of (`'O'Quorvath'`)
 * names the same person, and so does one that is a name alone.
 *
 * @param condition - Whether the text begins in a condition, not in the
 *   fields a statement reads.
 */
function piecesOf(text: string, condition: boolean): Piece[] {
  const pieces: Piece[] = [];
  const opened: Opened[] = [];
  /** `value` where one is expected, `after` past one, `field` anywhere else. */
  let at: 'field' | 'value' | 'after' = 'field';
  let inCondition = condition;
  let field = '';
  let before = '';

  for (const { 0: piece, index } of text.matchAll(PIECES)) {
    const to = index + piece.length;
    const say = (is: Piece['is']): void => {
      pieces.push({ text: piece, from: index, to, is });
    };
    if (/^\s/.test(piece)) {
      say('between');
      continue;
    }
    const follows = text.slice(to);
    const isWord = /^[\p{L}_]/u.test(piece);
    if (QUOTE.test(piece)) {
      say('value');
      at = 'after';
    } else if (/^[+-]?\d/.test(piece)) {
      const stamp = STAMPS.has(field) && /^\d{4}-\d{2}-\d{2}/.test(piece);
      const bound = /^(?:limit|offset)$/.test(before);
      say(stamp || bound || (!inCondition && at === 'field') ? 'kept' : 'value');
      at = 'after';
    } else if (isWord && NEXT_PART.test(text.slice(index))) {
      say('kept');
      inCondition = /^where$/i.test(piece);
      at = 'field';
    } else if (isWord && /^select$/i.test(piece) && at !== 'after') {
      say('kept');
      inCondition = false;
      at = 'field';
    } else if (isWord && JOIN.test(piece) && (at === 'field' || A_CONDITION.test(follows))) {
      say('kept');
      at = 'field';
    } else if (isWord && at === 'field') {
      const operator = /^like$/i.test(piece) || TAKES_A_LIST.test(piece);
      const argument = opened.at(-1)?.holds === 'arguments';
      const kept = !inCondition || operator || argument || COMPARED.test(follows);
      say(kept ? 'kept' : 'value');
      if (/^like$/i.test(piece)) at = 'value';
      else if (!operator) field = piece.split('.').at(-1)?.toLowerCase() ?? '';
    } else if (isWord && at === 'value' && CONSTANT.test(piece)) {
      say('kept');
      at = 'after';
    } else if (/^[=<>!]/.test(piece)) {
      say('kept');
      at = 'value';
    } else if (piece === '(') {
      say('kept');
      const list = TAKES_A_LIST.test(before);
      const call = !list && /^[\p{L}_]/u.test(before) && !JOIN.test(before);
      opened.push({
        holds: list ? 'values' : call ? 'arguments' : 'conditions',
        condition: inCondition,
      });
      at = list ? 'value' : 'field';
    } else if (piece === ')') {
      say('kept');
      inCondition = opened.pop()?.condition ?? inCondition;
      at = 'field';
    } else if (piece === ',' && at !== 'field') {
      say('between');
      at = opened.at(-1)?.holds === 'values' ? 'value' : 'after';
    } else if (at === 'field') {
      say('kept');
    } else {
      say('value');
      at = 'after';
    }
    before = piece.toLowerCase();
  }
  return pieces;
}

/** A statement in words: what is written, each value hidden, and where a character of it went. */
interface InWords {
  text: string;
  /** The values that were hidden, as they were written, without their quotes. */
  hidden: string[];
  /** Where in `text` the character of the statement at `offset` stands. */
  placeOf(offset: number): number;
}

function inWords(statement: string, condition: boolean): InWords {
  const pieces = piecesOf(statement, condition);
  const written: Array<{ text: string; from: number; to: number; is: Piece['is'] }> = [];
  const hidden: string[] = [];
  for (const piece of pieces) {
    if (piece.is !== 'value') {
      written.push({ ...piece });
      continue;
    }
    let at = written.length - 1;
    while (written[at]?.is === 'between') at--;
    const last = written[at];
    const open = QUOTE.exec(piece.text)?.[0] ?? '';
    const bare = open === '' ? piece.text : piece.text.replace(/^.|['"‘’“”]$/gu, '');
    if (bare.trim() !== '') hidden.push(bare);
    // The values of a list, and the words of one value, are said once.
    if (last?.is === 'value') {
      written.length = at + 1;
      last.to = piece.to;
      continue;
    }
    const closed =
      open !== '' && piece.text.length > 1 ? (QUOTE.exec(piece.text.at(-1) ?? '')?.[0] ?? '') : '';
    written.push({ ...piece, text: `${open}${FILTER_VALUE}${closed}` });
  }
  return {
    text: written.map(({ text }) => text).join(''),
    hidden,
    placeOf(offset) {
      let place = 0;
      for (const { text, from, to, is } of written) {
        if (offset < to) return place + (is === 'value' ? 0 : Math.max(0, offset - from));
        place += text.length;
      }
      return place + Math.max(0, offset - statement.length);
    },
  };
}

/**
 * A filter, or a statement that holds one, with each value it compares with
 * hidden: `LastName = 'Quorvath' AND Age__c > 40` is said `LastName = '…' AND
 * Age__c > …`, and the values of a list once, `Name IN ('…')`.
 *
 * @param soql - The condition or the statement, as it was typed.
 */
export function filterInWords(soql: string): string {
  return inWords(soql, !/^\s*select\b/i.test(soql)).text;
}

/**
 * What follows a line to type that quotes a filter in words, so that it is
 * typed with its values: nothing when the filter compares with none.
 *
 * @param soql - The filter the line quotes, as it was typed.
 */
export function valuesToType(soql: string): string {
  return filterInWords(soql) === soql
    ? ''
    : `, with its own values in the place of ${FILTER_VALUE}`;
}

/** An operator, a comma or a parenthesis: a quote that follows one opens a value. */
const OPENS_A_VALUE = /(?:[=<>(,]|\blike)\s*$/i;

/** What stands after a value: a quote before it closes one. */
const GOES_ON = /^\s*(?:[),]|(?:and|or|limit|offset|order|group|having|for|with|all)\b|$)/i;

/**
 * The part of a statement an org quotes, which may begin inside a value: up
 * to the quote that closes it, all of it is that value.
 */
function excerptInWords(excerpt: string): InWords {
  const quote = excerpt.indexOf("'");
  const beforeIt = excerpt.slice(0, quote);
  const closes =
    quote >= 0 &&
    !/(?:[=<>(]|\blike)\s*$/i.test(beforeIt) &&
    (!OPENS_A_VALUE.test(beforeIt) || GOES_ON.test(excerpt.slice(quote + 1))) &&
    (beforeIt.trim() !== '' || GOES_ON.test(excerpt.slice(quote + 1)));
  if (!closes) return inWords(excerpt, false);
  const rest = inWords(excerpt.slice(quote + 1), true);
  const stand = `${FILTER_VALUE}'`;
  return {
    text: stand + rest.text,
    hidden: [...(beforeIt.trim() === '' ? [] : [beforeIt]), ...rest.hidden],
    placeOf: (offset) => (offset <= quote ? 0 : stand.length + rest.placeOf(offset - quote - 1)),
  };
}

/** The place a query's refusal gives, after the part of the query it quotes and the caret under it. */
const REFUSED_AT = /\^(\s*ERROR at Row:\d+:Column:\d+)/;

/** Where the spaces that end `text` begin: the indent of a caret. */
function indentFrom(text: string): number {
  let from = text.length;
  while (from > 0 && (text[from - 1] === ' ' || text[from - 1] === '\t')) from--;
  return from;
}

/** A status code as it opens a message. */
const STATUS_CODE = /[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+:\s/g;

/** The statement a network error quotes in the address that did not answer. */
const QUERY_OF_AN_ADDRESS = /([?&]q=)[^\s&]+/g;

/** What a refusal quotes of a value by itself, without the query around it. */
const QUOTED_ALONE: ReadonlyArray<readonly [RegExp, string]> = [
  [/(invalid ID field: )[^\n;)]+/gi, `$1${FILTER_VALUE}`],
  [/(For input string: ")[^"]*(")/g, `$1${FILTER_VALUE}$2`],
];

/** A word the language of a query has: what a refusal calls unexpected, and names no one. */
const OF_THE_LANGUAGE =
  /^(?:<EOF>|[^\p{L}\p{N}]*|select|from|where|and|or|not|like|in|includes|excludes|order|group|by|asc|desc|nulls|first|last|limit|offset|having|for|with|using|scope|all|rows|null|true|false)$/iu;

/** The word a refusal says it did not expect. */
const UNEXPECTED = /(unexpected token: )('?)([^\s';)]+)\2/gi;

/** The text a query's refusal ends on, with each value hidden in the query it quoted hidden there too. */
function withoutThose(text: string, hidden: readonly string[]): string {
  return [...hidden]
    .sort((a, b) => b.length - a.length)
    .reduce(
      (said, value) =>
        said
          .replaceAll(`'${value}'`, `'${FILTER_VALUE}'`)
          .replaceAll(`"${value}"`, `"${FILTER_VALUE}"`)
          .replaceAll(`: ${value}`, `: ${FILTER_VALUE}`),
      text,
    );
}

/**
 * A message with the values of the query it quotes hidden. The org quotes the
 * part of a query it refuses, the filter in it as it was typed, over a caret
 * and `ERROR at Row:1:Column:34`; and a request that did not reach it is
 * named by its address, which holds the whole query.
 *
 * @param message - What the org, or the network, answered.
 */
export function withoutFilterValues(message: string): string {
  let text = message.replace(QUERY_OF_AN_ADDRESS, `$1${FILTER_VALUE}`);
  const place = REFUSED_AT.exec(text);
  let shown = '';
  if (place) {
    const [, tail] = place;
    const query = indentFrom(text.slice(0, place.index));
    const indent = text.slice(query, place.index);
    const code = [...text.slice(0, query).matchAll(STATUS_CODE)].at(-1);
    const from = code ? code.index + code[0].length : 0;
    const quoted = text.slice(from, query);
    const line = quoted.lastIndexOf('\n', quoted.length - 2) + 1;
    const said = excerptInWords(quoted);
    shown = said.text;
    // Under the query, on a line of its own: the caret moves with the word it points at.
    const under = quoted.endsWith('\n');
    const caret = under
      ? ' '.repeat(Math.max(0, said.placeOf(line + indent.length) - said.placeOf(line)))
      : indent;
    text =
      `${text.slice(0, from)}${said.text}${caret}^${tail}` +
      withoutThose(text.slice(place.index + place[0].length), said.hidden);
  }
  for (const [shape, standIn] of QUOTED_ALONE) text = text.replace(shape, standIn);
  return text.replace(UNEXPECTED, (all: string, words: string, quote: string, token: string) =>
    OF_THE_LANGUAGE.test(token) || (shown !== '' && shown.includes(token))
      ? all
      : `${words}${quote}${FILTER_VALUE}${quote}`,
  );
}

/** What a refusal of the API says of a query it quotes, whole or a value of it alone. */
const QUOTES_A_QUERY = /ERROR at Row:\d|unexpected token: |For input string: |invalid ID field: /i;

/**
 * The body of a refusal as the API writes it, `[{ message, errorCode }]`, the
 * values of the query each message quotes hidden ({@link withoutFilterValues}).
 * Any other body comes back as it is.
 */
export function refusalWithoutFilterValues(body: string): string {
  if (!QUOTES_A_QUERY.test(body)) return body;
  let said: unknown;
  try {
    said = JSON.parse(body);
  } catch {
    return body;
  }
  const told = (error: unknown): unknown => {
    const message = (error as { message?: unknown } | null | undefined)?.message;
    return typeof message === 'string'
      ? { ...(error as object), message: withoutFilterValues(message) }
      : error;
  };
  return JSON.stringify(Array.isArray(said) ? said.map(told) : told(said));
}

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

/**
 * A value that is a word and names no one: null, true, false, and the date
 * words SOQL has. Any other word that begins as one of these may be a name.
 */
const CONSTANT = new RegExp(
  '^(?:null|true|false|today|yesterday|tomorrow|(?:last|next)_90_days|' +
    '(?:last|this|next)_(?:week|month|(?:fiscal_)?(?:quarter|year))|' +
    '(?:(?:last|next)_n_UNITS|n_UNITS_ago):\\d+)$'.replaceAll(
      'UNITS',
      '(?:days|weeks|months|(?:fiscal_)?(?:quarters|years))',
    ),
  'i',
);

/** Where another part of a statement begins, after a condition: never the rest of a value (`All Saints`). */
const NEXT_PART =
  /^(?:where|from|having|(?:group|order)\s+by|(?:limit|offset)\s+\d+|for\s+(?:view|reference|update)|with\s+(?:security_enforced|user_mode|system_mode|data)|all\s+rows|using\s+scope)\b/i;

/** What the condition of a statement never goes on with: past a value, the rest of it (`Quorvath from Lyon`). */
const BEFORE_A_CONDITION = /^(?:from|using)$/i;

/** The words that join two conditions, or turn one round. */
const JOIN = /^(?:and|or|not)$/i;

/** What follows a join: another condition, never the rest of a value (`Smith and Sons`). */
const A_CONDITION =
  /^\s*(?:\(|not\b|[\w.]+\s*(?:\(|[=<>]|!=|(?:like|in|not|includes|excludes)\b)|$)/i;

/** What follows the field of a condition. */
const COMPARED = /^\s*(?:[=<>]|!=|(?:like|in|not|includes|excludes)\b)/i;

/** A function a condition calls; any other word before a parenthesis may be a name (`Quorvath (Ilse)`). */
const CALLS =
  /^(?:distance|geolocation|tolabel|format|convert(?:currency|timezone)|count(?:_distinct)?|sum|avg|min|max|grouping|(?:calendar|fiscal)_(?:month|quarter|year)|day_(?:in_(?:month|week|year)|only)|hour_in_day|week_in_(?:month|year))\s*\($/i;

/** The operators written as words that take a list. */
const TAKES_A_LIST = /^(?:in|includes|excludes)$/i;

/**
 * One piece of a statement: a quoted value, a number or a date, a word, an
 * operator, a space, or a character. A quote nothing closes, one too many in
 * `'O'Quorvath'`, stops at the end of its line: what comes after it there is
 * no part of the value.
 */
const PIECES =
  /'(?:[^'\\]|\\[^])*'|'(?:[^'\\\n]|\\[^\n])*|"[^"]*"|"[^"\n]*|[‘’“”][^‘’“”]*[‘’“”]|[‘’“”][^‘’“”\n]*|[+-]?\d(?:[\w.:+-]*\w)?|[\p{L}_](?:[\p{L}\p{M}\p{N}_.$]*[\p{L}\p{M}\p{N}_])?(?::\d+)?|[=<>!]+|\s+|[^]/gu;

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
  /** How deep in the parentheses that go on after a value, all of them part of it: `Quorvath (Ilse)`. */
  let goesOn = 0;

  for (const { 0: piece, index } of text.matchAll(PIECES)) {
    const to = index + piece.length;
    const say = (is: Piece['is']): void => {
      pieces.push({ text: piece, from: index, to, is });
    };
    if (/^\s/.test(piece)) {
      say('between');
      continue;
    }
    if (goesOn > 0 || (piece === '(' && at !== 'field')) {
      say('value');
      if (piece === '(') goesOn++;
      else if (piece === ')') goesOn--;
      at = 'after';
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
    } else if (
      isWord &&
      NEXT_PART.test(text.slice(index)) &&
      !(inCondition && at === 'after' && BEFORE_A_CONDITION.test(piece))
    ) {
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
      const call = /^\s*\(/.exec(follows)?.[0];
      const kept =
        !inCondition ||
        operator ||
        argument ||
        (call === undefined ? COMPARED.test(follows) : CALLS.test(piece + call));
      say(kept ? 'kept' : 'value');
      if (/^like$/i.test(piece)) at = 'value';
      else if (!kept && call !== undefined) at = 'after';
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
    if (/[\p{L}\p{N}]/u.test(bare)) hidden.push(bare);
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

/**
 * What a refusal says it did not expect: a word, or all that stands between
 * its quotes. One a letter or a digit follows is within, as in `'O'Quorvath'`.
 */
const UNEXPECTED =
  /(unexpected token: )(?:(['"])((?:(?!\2)[^\n]|\2(?=[\p{L}\p{N}]))*)(\2?)|([^\s'";)]+))/giu;

/** What comes before the name of an object, or of a field, in a refusal: the word quoted after it is no value. */
const NAMES_THE_SCHEMA = /\b(?:no such (?:column|relation)|on entity|sobject type) $/i;

/**
 * The text a query's refusal ends on, with each value hidden in the query it
 * quoted hidden there too, but where the refusal names an object or a field:
 * a value may be the same word.
 */
function withoutThose(text: string, hidden: readonly string[]): string {
  return [...hidden]
    .sort((a, b) => b.length - a.length)
    .reduce(
      (said, value) =>
        said
          .replaceAll(`'${value}'`, (quoted, at: number, whole: string) =>
            NAMES_THE_SCHEMA.test(whole.slice(Math.max(0, at - 20), at))
              ? quoted
              : `'${FILTER_VALUE}'`,
          )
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
  return text.replace(
    UNEXPECTED,
    (all: string, words: string, open = '', between = '', close = '', word = '') => {
      const token = open === '' ? word : between;
      return OF_THE_LANGUAGE.test(token) || (shown !== '' && shown.includes(token))
        ? all
        : `${words}${open}${FILTER_VALUE}${close}`;
    },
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

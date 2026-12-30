/**
 * The SOQL the memory org of the tests reads (`MemoryRemovalOrg`): one
 * object, its columns, those of the record a lookup names among them
 * (`Account.LastModifiedDate`), or `COUNT()`, a WHERE clause of comparisons
 * under AND, OR and parentheses, `ORDER BY` and `LIMIT`. Anything else throws, so a
 * statement it cannot read never passes for one that selects nothing.
 *
 * It compares as the org does where a checkpoint depends on it:
 *
 * - an id against an id by its first fifteen characters, as the org takes
 *   either length;
 * - a date-time literal to the second: the org drops a literal's
 *   milliseconds (`< …:04.500Z` counts what `< …:04Z` counts) and honours
 *   its offset, so `SystemModstamp < T` and `>= T` split the recycle bin
 *   exactly, as they did on a scratch org's 5,446 deleted records;
 * - `YESTERDAY`, the one relative date it reads, is the start of that day;
 * - `!=` keeps the rows whose field is empty, `<` and `>` never do;
 * - `INCLUDES` keeps the rows whose multi-select picklist holds one of the
 *   values named, whatever else it holds;
 * - ascending order puts empty values first, descending last.
 *
 * And it refuses, as the org does, a date alone compared to a field every
 * object types as a date-time — `CreatedDate`, `LastModifiedDate`,
 * `SystemModstamp` —: a scratch org answered `CreatedDate >= 2026-11-13` and
 * `LastModifiedDate >= 2026-11-13` with `INVALID_FIELD`, in the words kept
 * here.
 *
 * And an integer past 2,147,483,647 written bare, in the words the same org
 * answered `W75_Legacy_Num__c IN (900000000001, …)` with
 * ({@link refuseBareIntegers}).
 *
 * A statement names its fields clause by clause (`filters`, `orderBy`), for
 * a fake org to ask of the real org's describes (`realDescribes.ts`, through
 * {@link namedIn}) whether the org would read it at all.
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

import type { RealRead } from './realDescribes.js';

/** A row as the memory org holds it, field by field. */
export type SoqlRow = Readonly<Record<string, unknown>>;

/** A statement the memory org reads. */
export interface SoqlStatement {
  /** The object it reads from. */
  readonly object: string;
  /** The columns it names, or `null` for `SELECT COUNT()`. */
  readonly columns: readonly string[] | null;
  /** Whether a row is selected. */
  readonly where: (row: SoqlRow) => boolean;
  /** The fields its WHERE clause compares, in the order it names them. */
  readonly filters: readonly string[];
  /** The fields its rows are ordered by, the first deciding first. */
  readonly orderBy: ReadonlyArray<{ readonly field: string; readonly descending: boolean }>;
  /** The most rows it answers. */
  readonly limit?: number;
}

/** A literal of a WHERE clause, typed as the org reads it. */
type Literal =
  | { kind: 'null' }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'number'; value: number }
  | { kind: 'dateTime'; ms: number }
  | { kind: 'date'; value: string }
  | { kind: 'string'; value: string };

/** One record id or the other length of it: what the org reads as an id. */
const ID_SHAPE = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60_000;
const NUMBER = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const IDENTIFIER = /^[A-Za-z_]\w*$/;
/** A column, of the row itself or of a record up to five lookups above it, as the org allows. */
const COLUMN = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*){0,5}$/;

/** The fields every object's describe types `datetime`, lower-cased: a date alone is no value of theirs. */
const DATE_TIME_FIELDS: ReadonlySet<string> = new Set([
  'createddate',
  'lastmodifieddate',
  'systemmodstamp',
]);

/** An error as jsforce throws the org's: its code on `errorCode` and `name`, the org's words as the message. */
function refusedByTheOrg(errorCode: string, message: string): Error {
  return Object.assign(new Error(message), { name: errorCode, errorCode });
}

/** A quoted text, a word, a date, or a number as a statement writes one. */
const LITERALS =
  /'(?:[^'\\]|\\.)*'|[A-Za-z_][\w.]*|\d{4}-\d{2}-\d{2}(?:T[\d:.]+)?|-?\d+(\.\d+)?([eE][+-]?\d+)?/g;

/** How much of a statement the org shows before the literal it refuses, and after its start. */
const SHOWN_BEFORE = 36;
const SHOWN_AFTER = 40;

/**
 * Refuse `soql` as an org does when it names an integer past 2^31 - 1 with
 * neither a point nor an exponent, the org's words on their four lines. For a
 * fake org that does not read its statements through {@link parseSoql}.
 */
export function refuseBareIntegers(soql: string): void {
  for (const { 0: token, 1: point, 2: exponent, index } of soql.matchAll(LITERALS)) {
    if (point !== undefined || exponent !== undefined || !/^-?\d+$/.test(token)) continue;
    if (Math.abs(Number(token)) <= 2_147_483_647) continue;
    const from = Math.max(0, index - SHOWN_BEFORE);
    throw refusedByTheOrg(
      'MALFORMED_QUERY',
      `\n${soql.slice(from, index + SHOWN_AFTER)}\n${' '.repeat(index - from)}^\n` +
        `ERROR at Row:1:Column:${index + 1}\nFor input string: "${token}"`,
    );
  }
}
const TOKENS =
  /'(?:[^'\\]|\\.)*'|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})|\d{4}-\d{2}-\d{2}|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|!=|<>|<=|>=|[=<>(),]|[A-Za-z_][\w.]*|\S/g;

/** A row's value as a date-time, in ms, or NaN when it is none. */
function dateTimeOf(value: unknown): number {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)
    ? Date.parse(value)
    : Number.NaN;
}

/**
 * How a row's value stands to a literal: below, equal, above, or not
 * comparable (an empty value, or one of another kind).
 */
function standing(value: unknown, literal: Exclude<Literal, { kind: 'null' }>): number {
  if (value === null || value === undefined) return Number.NaN;
  switch (literal.kind) {
    case 'boolean':
      return value === literal.value || String(value) === String(literal.value) ? 0 : Number.NaN;
    case 'number': {
      const held = Number(value);
      return Number.isFinite(held) ? Math.sign(held - literal.value) : Number.NaN;
    }
    case 'dateTime': {
      const held = dateTimeOf(value);
      return Number.isFinite(held) ? Math.sign(held - literal.ms) : Number.NaN;
    }
    case 'date': {
      const held = String(value).slice(0, 10);
      return held < literal.value ? -1 : held > literal.value ? 1 : 0;
    }
    case 'string': {
      const text = String(value);
      const [held, wanted] =
        ID_SHAPE.test(text) && ID_SHAPE.test(literal.value)
          ? [text.slice(0, 15), literal.value.slice(0, 15)]
          : [text, literal.value];
      return held < wanted ? -1 : held > wanted ? 1 : 0;
    }
  }
}

/** Whether a row's `value` passes `operator` against `literal`. */
function passes(value: unknown, operator: string, literal: Literal): boolean {
  if (literal.kind === 'null') {
    const empty = value === null || value === undefined;
    return operator === '=' ? empty : !empty;
  }
  const at = standing(value, literal);
  switch (operator) {
    case '=':
      return at === 0;
    case '!=':
      return at !== 0;
    case '<':
      return at < 0;
    case '<=':
      return at <= 0;
    case '>':
      return at > 0;
    case '>=':
      return at >= 0;
    default:
      throw new Error(`Unsupported operator ${operator}`);
  }
}

/** A text as `=` compares it: an id by its first fifteen characters. */
function comparedText(text: string): string {
  return ID_SHAPE.test(text) ? text.slice(0, 15) : text;
}

/**
 * Whether a value is one of `values`, as `IN` reads it. A list of texts —
 * the 200 ids of a read by id, run over every row of a large object — is
 * looked up, not compared one by one.
 */
function amongOf(values: readonly Literal[]): (value: unknown) => boolean {
  if (values.every((value) => value.kind === 'string')) {
    const texts = new Set(values.map((value) => comparedText((value as { value: string }).value)));
    return (value) =>
      value !== null && value !== undefined && texts.has(comparedText(String(value)));
  }
  return (value) => values.some((literal) => passes(value, '=', literal));
}

/** How two values of an ORDER BY field stand, empty values first. */
function ordering(a: unknown, b: unknown): number {
  const emptyA = a === null || a === undefined;
  const emptyB = b === null || b === undefined;
  if (emptyA || emptyB) return emptyA === emptyB ? 0 : emptyA ? -1 : 1;
  const [dateA, dateB] = [dateTimeOf(a), dateTimeOf(b)];
  if (Number.isFinite(dateA) && Number.isFinite(dateB)) return Math.sign(dateA - dateB);
  if (typeof a === 'number' && typeof b === 'number') return Math.sign(a - b);
  const [textA, textB] = [String(a), String(b)];
  return textA < textB ? -1 : textA > textB ? 1 : 0;
}

/**
 * Read `soql` as the memory org does: see the module's comment.
 *
 * @throws Error when the statement is not one this reader understands.
 */
export function parseSoql(soql: string): SoqlStatement {
  refuseBareIntegers(soql);
  const tokens = soql.match(TOKENS) ?? [];
  let at = 0;
  const peek = (): string | undefined => tokens[at];
  const keyword = (word: string): boolean => peek()?.toUpperCase() === word;
  const take = (): string => {
    const token = tokens[at++];
    if (token === undefined) throw new Error(`Statement ends too early: ${soql}`);
    return token;
  };
  const expect = (wanted: string): void => {
    const token = take();
    if (token.toUpperCase() !== wanted) {
      throw new Error(`Expected ${wanted}, found ${token}: ${soql}`);
    }
  };
  const named = (shape: RegExp): string => {
    const token = take();
    if (!shape.test(token)) {
      throw new Error(`Not a field the fake org reads: ${token}: ${soql}`);
    }
    return token;
  };
  const identifier = (): string => named(IDENTIFIER);
  const literal = (): Literal => {
    const token = take();
    const word = token.toLowerCase();
    if (word === 'null') return { kind: 'null' };
    if (word === 'true' || word === 'false') return { kind: 'boolean', value: word === 'true' };
    if (token.startsWith("'")) {
      return { kind: 'string', value: token.slice(1, -1).replace(/\\(.)/g, '$1') };
    }
    // The org drops the milliseconds of a date-time literal and honours its offset.
    if (DATE_TIME.test(token))
      return { kind: 'dateTime', ms: Math.floor(Date.parse(token) / 1000) * 1000 };
    if (DATE.test(token)) return { kind: 'date', value: token };
    // The start of the day before, of an org whose session is in UTC.
    if (word === 'yesterday') {
      return { kind: 'dateTime', ms: (Math.floor(Date.now() / DAY_MS) - 1) * DAY_MS };
    }
    if (NUMBER.test(token)) return { kind: 'number', value: Number(token) };
    throw new Error(`Not a value the fake org reads: ${token}: ${soql}`);
  };

  type RowTest = (row: SoqlRow) => boolean;
  const filters: string[] = [];
  const term = (): RowTest => {
    if (peek() === '(') {
      take();
      const inner = anyOf();
      expect(')');
      return inner;
    }
    const field = identifier();
    filters.push(field);
    let operator = take().toUpperCase();
    if (operator === 'NOT') {
      expect('IN');
      operator = 'NOT IN';
    }
    if (operator === 'IN' || operator === 'NOT IN' || operator === 'INCLUDES') {
      expect('(');
      const values: Literal[] = [literal()];
      while (peek() === ',') {
        take();
        values.push(literal());
      }
      expect(')');
      const among = amongOf(values);
      // A multi-select picklist holds its values one after the other.
      if (operator === 'INCLUDES') {
        return (row) =>
          String(row[field] ?? '')
            .split(';')
            .some((each) => each !== '' && among(each));
      }
      return operator === 'IN' ? (row) => among(row[field]) : (row) => !among(row[field]);
    }
    if (!['=', '!=', '<>', '<', '<=', '>', '>='].includes(operator)) {
      throw new Error(`Unsupported operator ${operator}: ${soql}`);
    }
    const compared = literal();
    if (compared.kind === 'date' && DATE_TIME_FIELDS.has(field.toLowerCase())) {
      throw refusedByTheOrg(
        'INVALID_FIELD',
        `value of filter criterion for field '${field}' must be of type dateTime and should ` +
          'not be enclosed in quotes',
      );
    }
    const normalised = operator === '<>' ? '!=' : operator;
    if (
      (compared.kind === 'null' || compared.kind === 'boolean') &&
      !['=', '!='].includes(normalised)
    ) {
      throw new Error(`The org compares ${compared.kind} with = and != only: ${soql}`);
    }
    return (row) => passes(row[field], normalised, compared);
  };
  const allOf = (): RowTest => {
    const tests = [term()];
    while (keyword('AND')) {
      take();
      tests.push(term());
    }
    return (row) => tests.every((test) => test(row));
  };
  const anyOf = (): RowTest => {
    const tests = [allOf()];
    while (keyword('OR')) {
      take();
      tests.push(allOf());
    }
    return (row) => tests.some((test) => test(row));
  };

  expect('SELECT');
  let columns: string[] | null;
  if (keyword('COUNT')) {
    take();
    expect('(');
    expect(')');
    columns = null;
  } else {
    columns = [named(COLUMN)];
    while (peek() === ',') {
      take();
      columns.push(named(COLUMN));
    }
  }
  expect('FROM');
  const object = identifier();
  let where: RowTest = () => true;
  if (keyword('WHERE')) {
    take();
    where = anyOf();
  }
  const orderBy: Array<{ field: string; descending: boolean }> = [];
  if (keyword('ORDER')) {
    take();
    expect('BY');
    do {
      if (peek() === ',') take();
      const field = identifier();
      let descending = false;
      if (keyword('ASC') || keyword('DESC')) descending = take().toUpperCase() === 'DESC';
      orderBy.push({ field, descending });
    } while (peek() === ',');
  }
  let limit: number | undefined;
  if (keyword('LIMIT')) {
    take();
    const count = take();
    if (!/^\d+$/.test(count)) throw new Error(`Not a limit: ${count}: ${soql}`);
    limit = Number(count);
  }
  if (at !== tokens.length) throw new Error(`Unread tail from ${tokens[at]}: ${soql}`);
  return { object, columns, where, filters, orderBy, ...(limit === undefined ? {} : { limit }) };
}

/** What `statement` names, clause by clause, as the real org's describes judge a read. */
export function namedIn(statement: SoqlStatement): RealRead {
  return {
    object: statement.object,
    select: statement.columns ?? [],
    where: statement.filters,
    orderBy: statement.orderBy.map(({ field }) => field),
  };
}

/**
 * The rows of `rows` that `statement` selects, in its order, up to its limit:
 * the rows themselves, for the caller to take the columns it names from.
 */
export function selectFrom<T extends SoqlRow>(rows: readonly T[], statement: SoqlStatement): T[] {
  const selected = rows.filter((row) => statement.where(row));
  if (statement.orderBy.length > 0) {
    selected.sort((a, b) => {
      for (const { field, descending } of statement.orderBy) {
        const order = ordering(a[field], b[field]);
        if (order !== 0) return descending ? -order : order;
      }
      return 0;
    });
  }
  return statement.limit === undefined ? selected : selected.slice(0, statement.limit);
}

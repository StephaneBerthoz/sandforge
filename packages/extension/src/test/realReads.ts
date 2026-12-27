/**
 * The fields a SOQL statement names, clause by clause, for a fake org to ask
 * of the real org's describes (`realDescribes.ts`) whether the org would read
 * it at all: for the fake orgs that read the few statements they need by
 * their own patterns, and that no parser of a whole statement serves
 * (`memorySoql.ts` is one, and names its own).
 *
 * It names; it never selects. A clause it does not know names nothing, and a
 * text that is no statement is refused by the fake org that reads it, in its
 * own words.
 *
 * - An aggregate or a date function names the field inside it, in the clause
 *   it stands in: `COUNT(Id)`, `CALENDAR_YEAR(CreatedDate)`. `COUNT()` and
 *   `FIELDS(ALL)` name none.
 * - A semi-join, `Id IN (SELECT …)`, is a read of its own, after the one it
 *   stands in. The children read in a SELECT list are left out: a
 *   relationship names them, not an object.
 * - A path (`Parent.Name`) is named as it is written; the catalogue judges none.
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

import {
  asTheOrg,
  readRefusal,
  type AskedBy,
  type RealDescribesOptions,
  type RealRead,
} from './realDescribes.js';

const TOKENS =
  /'(?:[^'\\]|\\.)*'|\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:\d{2}))?|-?\d+(?:\.\d+)?|!=|<>|<=|>=|[=<>(),]|[A-Za-z_][\w.]*(?::\d+)?|\S/g;
const IDENTIFIER = /^[A-Za-z_][\w.]*$/;
const COMPARISONS: ReadonlySet<string> = new Set([
  '=',
  '!=',
  '<>',
  '<',
  '>',
  '<=',
  '>=',
  'LIKE',
  'IN',
  'NOT',
  'INCLUDES',
  'EXCLUDES',
]);
/** What ends a WHERE clause, a grouping or an order, at its own depth. */
const NEXT_CLAUSE: ReadonlySet<string> = new Set([
  'WHERE',
  'WITH',
  'GROUP',
  'HAVING',
  'ORDER',
  'LIMIT',
  'OFFSET',
  'FOR',
  'ALL',
]);

/** A statement's tokens, and where its reader is. */
interface Reader {
  readonly tokens: readonly string[];
  at: number;
}

const word = (reader: Reader, ahead = 0): string =>
  (reader.tokens[reader.at + ahead] ?? '').toUpperCase();

/** Pass the parenthesis the reader stands on, and all it holds. */
function pastParenthesis(reader: Reader): string[] {
  const from = reader.at;
  let depth = 0;
  do {
    if (word(reader) === '(') depth++;
    if (word(reader) === ')') depth--;
    reader.at++;
  } while (depth > 0 && reader.at < reader.tokens.length);
  return reader.tokens.slice(from + 1, reader.at - 1);
}

/** The field the reader stands on: its name, or the one inside a function; none for a function of none. */
function fieldAt(reader: Reader): string | undefined {
  const name = reader.tokens[reader.at++];
  if (word(reader) !== '(') return name;
  const inside = pastParenthesis(reader);
  return name.toUpperCase() === 'FIELDS' ? undefined : inside.find((one) => IDENTIFIER.test(one));
}

/** The fields of a list — a SELECT's, a grouping's, an order's — up to a word that ends it. */
function listed(reader: Reader, ends: (upper: string) => boolean): string[] {
  const fields: string[] = [];
  let first = true;
  while (reader.at < reader.tokens.length && word(reader) !== ')' && !ends(word(reader))) {
    if (word(reader) === ',') {
      first = true;
      reader.at++;
    } else if (word(reader) === '(') {
      pastParenthesis(reader);
      first = false;
    } else if (first && IDENTIFIER.test(reader.tokens[reader.at])) {
      const field = fieldAt(reader);
      if (field !== undefined) fields.push(field);
      first = false;
    } else {
      // An alias, or an order's direction.
      reader.at++;
    }
  }
  return fields;
}

/** The fields a WHERE clause compares, and the reads of its semi-joins into `inners`. */
function compared(reader: Reader, inners: RealRead[]): string[] {
  const fields: string[] = [];
  let depth = 0;
  while (reader.at < reader.tokens.length) {
    const here = word(reader);
    if (here === ')' && depth === 0) break;
    if (depth === 0 && NEXT_CLAUSE.has(here)) break;
    if (here === '(' || here === ')') {
      depth += here === '(' ? 1 : -1;
      reader.at++;
    } else if (IDENTIFIER.test(here) && !['AND', 'OR', 'NOT'].includes(here)) {
      const field = fieldAt(reader);
      if (!COMPARISONS.has(word(reader))) continue;
      if (field !== undefined) fields.push(field);
      reader.at += word(reader) === 'NOT' ? 2 : 1;
      if (word(reader) !== '(') reader.at++;
      else if (word(reader, 1) === 'SELECT') {
        reader.at++;
        inners.push(...statementAt(reader));
        reader.at++;
      } else pastParenthesis(reader);
    } else reader.at++;
  }
  return fields;
}

/** The statement the reader stands on, then the semi-joins it holds. */
function statementAt(reader: Reader): RealRead[] {
  if (word(reader) !== 'SELECT') return [];
  reader.at++;
  const select = listed(reader, (upper) => upper === 'FROM');
  reader.at++;
  const object = reader.tokens[reader.at++] ?? '';
  if (!IDENTIFIER.test(object)) return [];
  const read = {
    object,
    select,
    where: [] as string[],
    orderBy: [] as string[],
    groupBy: [] as string[],
  };
  const inners: RealRead[] = [];
  while (reader.at < reader.tokens.length && word(reader) !== ')') {
    const clause = word(reader);
    reader.at++;
    if (clause === 'WHERE') read.where.push(...compared(reader, inners));
    // It compares what it groups or counts, named already.
    else if (clause === 'HAVING') compared(reader, inners);
    else if (clause === 'GROUP' || clause === 'ORDER') {
      reader.at++;
      const fields = listed(reader, (upper) => NEXT_CLAUSE.has(upper));
      (clause === 'GROUP' ? read.groupBy : read.orderBy).push(...fields);
    }
  }
  return [read, ...inners];
}

/**
 * What a statement names, clause by clause: the statement itself, then each
 * semi-join it holds. None for a text that is no statement.
 */
export function readsNamedIn(soql: string): RealRead[] {
  return statementAt({ tokens: soql.match(TOKENS) ?? [], at: 0 });
}

/**
 * The org's refusal of a statement, as a fake org answers it in `options`'
 * mode (`asTheOrg`): the error to throw, for the statement or a semi-join it
 * holds, or nothing.
 */
export function readAsTheOrg(
  soql: string,
  options: RealDescribesOptions,
  asked: AskedBy,
): Error | undefined {
  for (const read of readsNamedIn(soql)) {
    const refused = asTheOrg(readRefusal(read, options.functions), options, asked);
    if (refused) return refused;
  }
  return undefined;
}

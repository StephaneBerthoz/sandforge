/**
 * A source org in miniature for scoped-read tests: rows per object, and the
 * rows a scoped statement selects from them.
 *
 * Asserting on the text of a scoped query says what was asked, not what came
 * back. A row the scope leaves out shows up here as a record missing from the
 * clone, which is how it showed up in a real one: a contact created by a
 * second user was dropped by a filter on `CreatedById` that no test had read
 * as a filter.
 *
 * It reads what the scoped reads write, and only that: `Field IN ('a', …)`,
 * `Field NOT IN ('a', …)`, `Field NOT IN (SELECT Id FROM Object)`,
 * `Field = 'a'` and `Field != 'a'` terms — or a bare literal,
 * `IsStandard = true` —, `Field >= 2026-11-01T10:00:00Z`, under AND, OR and
 * parentheses, then an optional `LIMIT`. Anything else throws, so
 * a statement it cannot read never passes for one that selects nothing. One
 * it reads that the real org's describes refuse (`realDescribes.ts`) — a
 * column the object does not have, one it will not filter by — is refused in
 * the org's words, unless the reader is told to survey.
 *
 * `IN ()` and `NOT IN ()` are refused, as the org refuses them.
 *
 * An integer past 2,147,483,647 written bare is refused as the org refuses it
 * (`refuseBareIntegers`).
 *
 * Lives under `src/test/` with no `.test.ts` suffix: a helper, not a suite.
 */

import { refuseBareIntegers } from './memorySoql.js';
import type { RealDescribesOptions } from './realDescribes.js';
import { readAsTheOrg } from './realReads.js';

/** A row of the fake org, field by field. */
export type FakeRow = Record<string, string | number | boolean | null>;

/** Whether a row matches. */
type RowTest = (row: FakeRow) => boolean;

/**
 * The rows of `tables` that `soql` selects, in table order, up to its LIMIT.
 * Each row comes back whole, as a copy.
 *
 * @param describes - What it does with what the real org's describes refuse: refuses it when absent.
 * @throws Error when the statement is not one this reader understands, or one the org refuses.
 */
export function selectRows(
  tables: Readonly<Record<string, readonly FakeRow[]>>,
  soql: string,
  describes: RealDescribesOptions = {},
): FakeRow[] {
  refuseBareIntegers(soql);
  const statement = /^SELECT .+? FROM (\w+) WHERE (.+?)(?: LIMIT (\d+))?$/.exec(soql);
  if (!statement) throw new Error(`Not a statement the fake org reads: ${soql}`);
  const [, object, where, limit] = statement;
  const tokens =
    where.match(/'(?:[^'\\]|\\.)*'|>=|!=|[(),=]|\d{4}-\d\d-\d\dT[\d:.]+Z|-?\d+(?:\.\d+)?|\w+/g) ??
    [];
  let at = 0;

  const take = (): string => {
    const token = tokens[at++];
    if (token === undefined) throw new Error(`Statement ends too early: ${soql}`);
    return token;
  };
  const expect = (wanted: string): void => {
    const token = take();
    if (token !== wanted) throw new Error(`Expected ${wanted}, found ${token}: ${soql}`);
  };
  const literal = (token: string): string =>
    token.startsWith("'")
      ? token.slice(1, -1).replace(/\\(.)/g, '$1')
      : /^-?\d+\.\d+$/.test(token)
        ? String(Number(token))
        : token;

  /** The ids of `SELECT Id FROM Object`, its WHERE in parentheses if it has one. */
  const idsSelected = (): string[] => {
    expect('Id');
    expect('FROM');
    const of = tables[take()] ?? [];
    if (tokens[at] !== 'WHERE') return of.map((row) => String(row['Id']));
    take();
    return of.filter(term()).map((row) => String(row['Id']));
  };

  const term = (): RowTest => {
    if (tokens[at] === '(') {
      take();
      const inner = anyOf();
      expect(')');
      return inner;
    }
    const field = take();
    let operator = take();
    const negated = operator === 'NOT';
    if (negated) operator = take();
    const values: string[] = [];
    if (operator === 'IN') {
      expect('(');
      for (let token = take(); token !== ')'; token = take()) {
        if (token === 'SELECT') values.push(...idsSelected());
        else if (token !== ',') values.push(literal(token));
      }
      // As the org does: a list of ids that came out empty never passes for a condition.
      if (tokens[at - 2] === '(')
        throw new Error(`MALFORMED_QUERY: unexpected token: ')': ${soql}`);
    } else if (operator === '>=' && !negated) {
      const since = Date.parse(literal(take()));
      if (Number.isNaN(since)) throw new Error(`Not a date after >=: ${soql}`);
      return (row) => Date.parse(String(row[field])) >= since;
    } else if (operator === '!=' && !negated) {
      const unwanted = literal(take());
      return (row) => String(row[field] ?? null) !== unwanted;
    } else if (operator === '=' && !negated) {
      values.push(literal(take()));
    } else {
      throw new Error(`Unsupported operator ${operator}: ${soql}`);
    }
    return (row) => values.includes(String(row[field])) !== negated;
  };
  const allOf = (): RowTest => {
    const tests = [term()];
    while (tokens[at] === 'AND') {
      take();
      tests.push(term());
    }
    return (row) => tests.every((test) => test(row));
  };
  const anyOf = (): RowTest => {
    const tests = [allOf()];
    while (tokens[at] === 'OR') {
      take();
      tests.push(allOf());
    }
    return (row) => tests.some((test) => test(row));
  };

  const matches = anyOf();
  if (at !== tokens.length) throw new Error(`Unread tail from ${tokens[at]}: ${soql}`);
  const refused = readAsTheOrg(soql, describes, { fake: 'soql' });
  if (refused) throw refused;
  const rows = (tables[object] ?? []).filter(matches).map((row) => ({ ...row }));
  return limit === undefined ? rows : rows.slice(0, Number(limit));
}

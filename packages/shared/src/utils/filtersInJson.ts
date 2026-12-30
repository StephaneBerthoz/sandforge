/**
 * An answer or a report with the filters a run was held to in words: each
 * field and operator of them, and none of the values they compare with, which
 * name people as often as not (`filterWords.ts`). What `--json` prints is kept
 * by a job, attached to a ticket, read by an assistant, and an exported history
 * is sent; the filter stays whole where the run is taken up again, in the store
 * kept on this machine.
 *
 * Under `resume` it stays whole here too: that is the line which carries a
 * stopped masking on, and it is refused under any other filter.
 */

import { filterInWords } from './filterWords.js';

/** Whether `value` is an object JSON writes by its keys. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The keys a condition is kept under. */
const CONDITION_KEYS: ReadonlySet<string> = new Set(['where', 'whereClause']);

/** The keys a statement is kept under, among other things a `query` may be. */
const STATEMENT_KEYS: ReadonlySet<string> = new Set(['query', 'soqlQuery']);

/** The keys the conditions of several objects are kept under, by object. */
const BY_OBJECT_KEYS: ReadonlySet<string> = new Set([
  'wheres',
  'rootWhere',
  'objectSoqlFilters',
  'objectFilters',
]);

/** A statement, where a key holds one. */
const STATEMENT = /^\s*select\b/i;

/** A word alone is no condition: `where` also says in which part of a flow a test stands (`decision`). */
const WORD = /^\w+$/;

/** What a key holds, in words when it is a filter. */
function heldInWords(key: string, held: unknown): unknown {
  if (typeof held === 'string') {
    const isFilter =
      (CONDITION_KEYS.has(key) && !WORD.test(held)) ||
      (STATEMENT_KEYS.has(key) && STATEMENT.test(held));
    return isFilter ? filterInWords(held) : held;
  }
  if (BY_OBJECT_KEYS.has(key) && isObject(held)) {
    return Object.fromEntries(
      Object.entries(held).map(([object, filter]) => [
        object,
        typeof filter === 'string' ? filterInWords(filter) : filter,
      ]),
    );
  }
  return filtersInJson(held);
}

/**
 * `value` as it is written out: each condition, each statement and each
 * object's own filter it holds, at any depth, in words.
 */
export function filtersInJson<T>(value: T): T;
export function filtersInJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((each: unknown) => filtersInJson(each));
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, held]): [string, unknown] => [
      key,
      key === 'resume' ? held : heldInWords(key, held),
    ]),
  );
}

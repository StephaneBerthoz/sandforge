/**
 * Whether the target already holds a record with an address or a phone number
 * a row it refused was sent with.
 *
 * A trigger that refuses a duplicate says so in words of its own, with a
 * validation rule's code: `A contact with this email already exists`. Sent
 * again under another form of the address, which that trigger has not met,
 * the row went in: a second run into the same target wrote a second copy of
 * each person the first had copied, and counted them as successes. Asked
 * first whether it holds the value, the target tells such a refusal from that
 * of a format.
 */

import { assertSoqlIdentifier, sanitizeSoqlValue } from '../../../core/common/soqlValidator.js';
import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import { MAX_STATEMENT_URI_CHARS, uriLength } from '../../../core/common/wideRead.js';
import type { FieldOfARefusal, RefusalReads } from './refusalReads.js';

/** A value of a refused row, as the target is asked for a record that holds it. */
export interface ValueAsked {
  readonly field: string;
  readonly value: string;
  /** What tells the record the row itself writes over, which holds its own values. */
  readonly own?: { readonly field: string; readonly value: string };
}

/** The record that holds a value; or that the target could not say. */
export type ValueHeld = { readonly field: string; readonly id: string } | 'unread';

/** The org's words for a field no query filters on. */
const NOT_FILTERED = /can ?not be filtered/i;

/** The characters a text takes in a query's address, each quote as `%27`. */
function wireLength(text: string): number {
  return uriLength(text) + 2 * (text.match(/'/g)?.length ?? 0);
}

/** A text between the quotes of a statement, its line ends escaped. */
function literalOf(value: string): string {
  return `'${sanitizeSoqlValue(value).replace(/\r/g, '\\r').replace(/\n/g, '\\n')}'`;
}

/** The names of `fields`, each once whatever its case. */
function eachOnce(fields: readonly string[]): string[] {
  return [...new Map(fields.map((field) => [field.toLowerCase(), field])).values()];
}

/** The fields a statement on `asked` selects beside the id. */
function columnsOf(asked: readonly ValueAsked[]): string[] {
  return eachOnce(asked.flatMap(({ field, own }) => (own ? [field, own.field] : [field]))).filter(
    (field) => field.toLowerCase() !== 'id',
  );
}

function statementOf(object: string, asked: readonly ValueAsked[]): string {
  const where = eachOnce(asked.map(({ field }) => field)).map((field) => {
    const values = asked.filter((one) => one.field.toLowerCase() === field.toLowerCase());
    const literals = new Set(values.map(({ value }) => literalOf(value)));
    return `${assertSoqlIdentifier(field)} IN (${[...literals].join(', ')})`;
  });
  const columns = ['Id', ...columnsOf(asked).map(assertSoqlIdentifier)];
  return `SELECT ${columns.join(', ')} FROM ${object} WHERE ${where.join(' OR ')}`;
}

/** `asked` in the parts one statement each can carry. */
function inStatements(asked: readonly ValueAsked[]): ValueAsked[][] {
  const parts: ValueAsked[][] = [];
  let named = new Set<string>();
  let length = MAX_STATEMENT_URI_CHARS;
  for (const one of asked) {
    const value = wireLength(`${literalOf(one.value)}, `);
    const clause = wireLength(` OR ${one.field} IN (), ${one.field}, ${one.own?.field ?? ''}`);
    let cost = value + (named.has(one.field) ? 0 : clause);
    if (length + cost > MAX_STATEMENT_URI_CHARS) {
      parts.push([]);
      named = new Set();
      length = wireLength('SELECT Id FROM  WHERE ') + 80;
      cost = value + clause;
    }
    named.add(one.field);
    length += cost;
    parts[parts.length - 1].push(one);
  }
  return parts;
}

/** What the target holds of the values asked, as its last answer said. */
export class ValuesHeld {
  /** By object, field, value and own record; `null` when no record holds it. */
  private readonly answers = new Map<string, ValueHeld | null>();

  /**
   * @param records - Reads the target's records; absent, no value is known.
   * @param describe - The object's fields by their names in lower case, when
   *   the target describes it.
   */
  constructor(
    private readonly records: RefusalReads['records'],
    private readonly describe: (
      objectApiName: string,
    ) => Promise<ReadonlyMap<string, FieldOfARefusal> | undefined>,
  ) {}

  /**
   * Ask the target for the records that hold `asked`: again at each call, for
   * the run writes between two. A field no query filters on is not asked, and
   * holds nothing; a read that fails leaves its values unread. Never throws.
   */
  async ask(objectApiName: string, asked: readonly ValueAsked[]): Promise<void> {
    if (asked.length === 0) return;
    const values = new Map(asked.map((one) => [keyOf(objectApiName, one), one]));
    const described = await this.describe(objectApiName);
    const may = [...values].flatMap(([key, one]) => {
      if (described?.get(one.field.toLowerCase())?.filterable !== false) return [one];
      this.answers.set(key, null);
      return [];
    });
    await Promise.all(inStatements(may).map((part) => this.answer(objectApiName, part)));
  }

  /** The record that holds a value asked, or why it is not known; nothing when none does. */
  of(objectApiName: string, asked: ValueAsked): ValueHeld | undefined {
    const answer = this.answers.get(keyOf(objectApiName, asked));
    return answer === undefined ? 'unread' : (answer ?? undefined);
  }

  private async answer(objectApiName: string, part: readonly ValueAsked[]): Promise<void> {
    const settle = (one: ValueAsked, answer: ValueHeld | null): void =>
      void this.answers.set(keyOf(objectApiName, one), answer);
    try {
      if (!this.records) throw new Error('nothing reads the records of the target here');
      const rows = await this.records(statementOf(assertSoqlIdentifier(objectApiName), part));
      const holders = holdersIn(rows, eachOnce(part.map(({ field }) => field)));
      for (const one of part) {
        const { field, value, own } = one;
        const holder = holders
          .get(`${field} ${value}`.toLowerCase())
          ?.find((row) => !own || !isOwn(row, own));
        settle(one, holder ? { field, id: String(holder.get('id')) } : null);
      }
    } catch (err) {
      const notFiltered = NOT_FILTERED.test(extractErrorMessage(err));
      const fields = eachOnce(part.map(({ field }) => field.toLowerCase()));
      if (!notFiltered || fields.length === 1) {
        for (const one of part) settle(one, notFiltered ? null : 'unread');
        return;
      }
      // One field no query filters on has the whole statement refused.
      await Promise.all(
        fields.map((name) =>
          this.answer(
            objectApiName,
            part.filter(({ field }) => field.toLowerCase() === name),
          ),
        ),
      );
    }
  }
}

/** A record of the target, its values by their fields' names in lower case. */
type Holder = ReadonlyMap<string, unknown>;

/** The records of `rows` by field and value, as a query compares them: whatever their case. */
function holdersIn(
  rows: ReadonlyArray<Record<string, unknown>>,
  fields: readonly string[],
): Map<string, Holder[]> {
  const holders = new Map<string, Holder[]>();
  for (const row of rows) {
    const holder: Holder = new Map(
      Object.entries(row).map(([name, value]) => [name.toLowerCase(), value]),
    );
    for (const field of fields) {
      const key = `${field} ${String(holder.get(field.toLowerCase()))}`.toLowerCase();
      const known = holders.get(key);
      if (known) known.push(holder);
      else holders.set(key, [holder]);
    }
  }
  return holders;
}

/** Whether a record is the one the row itself writes over. */
function isOwn(holder: Holder, { field, value }: NonNullable<ValueAsked['own']>): boolean {
  const held = holder.get(field.toLowerCase());
  if (held === null || held === undefined) return false;
  // An id is the same record's on fifteen characters or eighteen.
  if (field.toLowerCase() === 'id') return String(held).slice(0, 15) === value.slice(0, 15);
  return String(held).toLowerCase() === value.toLowerCase();
}

function keyOf(objectApiName: string, { field, value, own }: ValueAsked): string {
  return JSON.stringify([
    objectApiName.toLowerCase(),
    field.toLowerCase(),
    value.toLowerCase(),
    own?.value ?? null,
  ]);
}

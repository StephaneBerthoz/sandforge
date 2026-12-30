/**
 * The statements a run asks its target of the records it wrote, as a rehearsal
 * answers them itself: a list of fields of one object, under conditions that
 * all hold.
 */

/** A condition of a {@link PlainStatement}: one of some values, or a date and later. */
export type PlainCondition =
  | { readonly field: string; readonly oneOf: ReadonlySet<string> }
  | { readonly field: string; readonly since: number };

/** A `SELECT` of fields of one object, its conditions joined by `AND`. */
export interface PlainStatement {
  readonly objectApiName: string;
  readonly fields: readonly string[];
  readonly conditions: readonly PlainCondition[];
}

const RECORD_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** A value as two of a field compare: an id by the first fifteen characters both its lengths share. */
export function comparedAs(value: unknown): string {
  const text = String(value ?? null);
  return RECORD_ID.test(text) ? text.slice(0, 15) : text;
}

const STATEMENT = /^SELECT (\w+(?:, ?\w+)*) FROM (\w+) WHERE (.+)$/;
const TEXT = String.raw`'(?:[^'\\]|\\.)*'`;
const LIST = String.raw`\(\s*${TEXT}(?:\s*,\s*${TEXT})*\s*\)`;
const CONDITION = new RegExp(
  String.raw`(\w+) (?:IN (${LIST})|= (${TEXT}|true|false|null)|>= (\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:?\d\d)))(?: AND |$)`,
  'y',
);

const textsOf = (list: string): string[] =>
  (list.match(new RegExp(TEXT, 'g')) ?? []).map((text) =>
    text.slice(1, -1).replace(/\\(.)/g, '$1'),
  );

/** What a statement asks for; undefined for one of any other shape than a {@link PlainStatement}. */
export function plainStatementOf(soql: string): PlainStatement | undefined {
  const asked = STATEMENT.exec(soql);
  if (!asked) return undefined;
  const [, fields, objectApiName, where] = asked;
  const conditions: PlainCondition[] = [];
  CONDITION.lastIndex = 0;
  while (CONDITION.lastIndex < where.length) {
    const read = CONDITION.exec(where);
    if (!read) return undefined;
    const [, field, list, one, date] = read;
    if (date !== undefined) conditions.push({ field, since: Date.parse(date) });
    else {
      const values =
        list !== undefined ? textsOf(list) : one.startsWith("'") ? textsOf(one) : [one];
      conditions.push({ field, oneOf: new Set(values.map(comparedAs)) });
    }
  }
  return { objectApiName, fields: fields.split(/, ?/), conditions };
}

/** Whether a record meets a condition. */
export function meets(
  record: Readonly<Record<string, unknown>>,
  condition: PlainCondition,
): boolean {
  const value = record[condition.field];
  return 'since' in condition
    ? Date.parse(String(value)) >= condition.since
    : condition.oneOf.has(comparedAs(value));
}

const LISTS = new RegExp(LIST, 'g');

/**
 * `soql` without the values of its lists `left` is true of: what the target is
 * asked in its place, which holds nothing under them. Undefined when a list is
 * left with none: no record of the target answers it.
 */
export function withoutListed(soql: string, left: (value: string) => boolean): string | undefined {
  let emptied = false;
  const asked = soql.replace(LISTS, (list) => {
    const values = list.match(new RegExp(TEXT, 'g')) ?? [];
    const kept = values.filter((value) => !left(value.slice(1, -1)));
    if (kept.length === values.length) return list;
    emptied ||= kept.length === 0;
    return `(${kept.join(', ')})`;
  });
  return emptied ? undefined : asked;
}

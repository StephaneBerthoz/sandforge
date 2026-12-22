/**
 * What a delta run does not follow in an object's filter. It reads the records
 * whose own `SystemModstamp` moved since its watermark, and a record can come
 * under a filter while its stamp stays where it was: its account's type
 * changed, a date in the filter came, a formula turned true. No delta run read
 * it then, however many followed, and each said success.
 *
 * Told from the filter's words and, for formulas, from the source's describe.
 * A run cannot read such a record short of reading the object whole, so what
 * is told here is said: before the run, and on its results.
 */

/** A field of the source's describe, as far as a formula is told from it. */
export interface FilterField {
  name: string;
  calculated?: boolean;
  /** The formula's text, which a roll-up summary has none of and some users are not told. */
  calculatedFormula?: string | null;
}

const PERIOD = 'DAY|WEEK|MONTH|QUARTER|YEAR|FISCAL_QUARTER|FISCAL_YEAR';

/** SOQL's date literals, whose value moves with the day the query runs. */
const RELATIVE_DATE = new RegExp(
  `\\b(?:YESTERDAY|TODAY|TOMORROW|(?:LAST|THIS|NEXT)_(?:${PERIOD})|(?:LAST|NEXT)_90_DAYS|` +
    `(?:LAST|NEXT)_N_(?:${PERIOD})S:\\d+|N_(?:${PERIOD})S_AGO:\\d+)\\b`,
  'gi',
);

/**
 * A record's own system date from a moving point on: it is under such a
 * condition as it is created or changed, which moves its stamp, and only ever
 * leaves it.
 */
const STAMPED_SINCE = new RegExp(
  `\\b(?:CreatedDate|LastModifiedDate|SystemModstamp)\\s*(?:=|>=?)\\s*(?:${RELATIVE_DATE.source})`,
  'gi',
);

const PATH = /\b[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+/g;
const SUBSELECT = /\(\s*SELECT\b(?:[^()]|\([^()]*\))*\)/gi;
/** What reads beyond the record or the day in a formula: another record, the user, the clock. */
const FORMULA_READS_BEYOND = /[A-Za-z_$]\w*\.[A-Za-z_$]|\b(?:TODAY|NOW|TIMENOW)\s*\(/i;

/** `text` with its quoted values emptied: a value is no field. */
function withoutValues(text: string): string {
  return text.replace(/'(?:\\.|[^'\\])*'/g, "''");
}

/**
 * What `where` reads that can change while the record does not, as written,
 * each once: a field of a parent record, the object of a semi-join, a date
 * relative to today, and the fields of `fields` that are formulas over any of
 * those. Empty for a filter a delta run follows, and for none.
 *
 * A record type is left out: another one is an edit of the record.
 */
export function filterNotFollowed(
  objectApiName: string,
  where: string | undefined,
  fields: readonly FilterField[] = [],
): string[] {
  if (!where?.trim()) return [];
  let left = withoutValues(where);
  const told = new Map<string, string>();
  const tell = (name: string): void => {
    if (!told.has(name.toLowerCase())) told.set(name.toLowerCase(), name);
  };

  left = left.replace(SUBSELECT, (select) => {
    const from = /\bFROM\s+(\w+)/i.exec(select);
    if (from) tell(from[1]);
    return '()';
  });
  // The object's own name before a field of its own is no parent.
  const own = new RegExp(`\\b${objectApiName}\\.(?=[A-Za-z_])`, 'gi');
  left = left.replace(own, '');
  left = left.replace(PATH, (path) => {
    if (!/(?:^|\.)RecordType\./i.test(path)) tell(path);
    return ' ';
  });
  if (!/\bNOT\b/i.test(left)) left = left.replace(STAMPED_SINCE, ' ');
  left = left.replace(RELATIVE_DATE, (literal) => {
    tell(literal.toUpperCase());
    return ' ';
  });

  const named = new Set((left.match(/\b[A-Za-z_]\w*\b/g) ?? []).map((word) => word.toLowerCase()));
  const byName = new Map(fields.map((field) => [field.name.toLowerCase(), field]));
  for (const name of named) {
    const field = byName.get(name);
    if (field && readsBeyondTheRecord(field, byName, new Set())) tell(field.name);
  }
  return [...told.values()];
}

/**
 * Whether a formula's value can change while its record does not, through the
 * formulas it reads too. One whose text the describe does not give may.
 */
function readsBeyondTheRecord(
  field: FilterField,
  byName: ReadonlyMap<string, FilterField>,
  seen: Set<string>,
): boolean {
  if (field.calculated !== true || seen.has(field.name)) return false;
  seen.add(field.name);
  const text = field.calculatedFormula;
  if (typeof text !== 'string') return true;
  const formula = text.replace(/"(?:\\.|[^"\\])*"/g, '""');
  if (FORMULA_READS_BEYOND.test(formula)) return true;
  return (formula.match(/\b[A-Za-z_]\w*\b/g) ?? []).some((word) => {
    const read = byName.get(word.toLowerCase());
    return read !== undefined && readsBeyondTheRecord(read, byName, seen);
  });
}

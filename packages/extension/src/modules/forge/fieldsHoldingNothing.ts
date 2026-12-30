import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';

/**
 * Which of the personal fields a list names hold nothing: what the list names
 * last (`personalFieldsFirst`), after those someone reads something in. Told
 * from the records themselves, and never what they hold.
 */

/** The most records of an object looked at: one page, whatever its texts hold. */
export const RECORDS_LOOKED_AT = 50;

/** Whether a value read is no value: an unticked checkbox says none either. */
function isNothing(value: unknown): boolean {
  return value === null || value === undefined || value === '' || value === false;
}

/** One query of an org, for its rows. */
export type FieldsQuery = (
  soql: string,
) => Promise<{ records: ReadonlyArray<Readonly<Record<string, unknown>>> }>;

/**
 * Of `fields`, those the first records of `ids` hold nothing in: one request,
 * none without a record or a field to look at. Undefined when nothing was
 * read: no record is named, or the org refused the query.
 */
export async function fieldsEmptyIn(
  query: FieldsQuery,
  objectApiName: string,
  fields: readonly string[],
  ids: readonly string[],
): Promise<string[] | undefined> {
  const looked = ids.filter((id) => /^[a-zA-Z0-9]{15,18}$/.test(id)).slice(0, RECORDS_LOOKED_AT);
  if (looked.length === 0 || fields.length === 0) return undefined;
  try {
    const { records } = await query(
      `SELECT ${fields.map(assertSoqlIdentifier).join(', ')} FROM ` +
        `${assertSoqlIdentifier(objectApiName)} WHERE Id IN ` +
        `(${looked.map((id) => `'${id}'`).join(',')})`,
    );
    if (records.length === 0) return undefined;
    return fields.filter((field) => records.every((record) => isNothing(record[field])));
  } catch {
    // Only the order of a list hangs from it: it goes by the names alone.
    return undefined;
  }
}

/**
 * The same of the rows a run reads on its way, no request sent: each field is
 * looked for until a row holds something in it.
 */
export class FieldsSeenEmpty {
  private readonly waiting = new Map<string, Set<string>>();
  private readonly seen = new Set<string>();

  /** @param fields - The fields to look for, by object. */
  constructor(fields: Readonly<Record<string, readonly string[]>>) {
    for (const [object, names] of Object.entries(fields)) this.waiting.set(object, new Set(names));
  }

  /** Look in the rows of `objectApiName`, as the source gave them. */
  see(objectApiName: string, rows: ReadonlyArray<Readonly<Record<string, unknown>>>): void {
    const waiting = this.waiting.get(objectApiName);
    if (waiting === undefined || rows.length === 0) return;
    this.seen.add(objectApiName);
    if (waiting.size === 0) return;
    for (const row of rows) {
      for (const field of waiting) if (!isNothing(row[field])) waiting.delete(field);
    }
  }

  /** By object it saw a row of, the fields no row held anything in; none of an object with none. */
  empty(): Record<string, string[]> {
    return Object.fromEntries(
      [...this.waiting]
        .filter(([object, fields]) => this.seen.has(object) && fields.size > 0)
        .map(([object, fields]) => [object, [...fields]]),
    );
  }
}

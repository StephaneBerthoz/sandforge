/**
 * The fields an upsert empties, where its record is not in the org yet.
 *
 * Through REST, a field sent with no value leaves it empty, in a record the
 * upsert creates as in one it finds. The SOAP API names such a field apart
 * (`fieldsToNull`), and takes there, of an upsert, the fields a user may edit
 * and that may be empty: `Opportunity.ContactId`, set as an opportunity is
 * created and never after, is refused so (`REQUIRED_FIELD_MISSING`) while the
 * org requires nothing of it, and with it every opportunity without a primary
 * contact. Left out, the field is empty in the record created, unless the org
 * gives it a value of its own: a record type, an owner, a currency, a
 * checkbox.
 *
 * So the rows that empty such a field are looked for in the org by their key,
 * once: those it holds name it, since emptying it is what the row asks; those
 * it does not are sent without it. Any other field is named empty in both,
 * and stays empty in a record created, even where the org has a default for
 * it, as through REST.
 */

import type { Connection } from 'jsforce';

import { sanitizeSoqlValue, soqlNumber } from '../common/soqlValidator.js';
import type { SoapField, SoapFields } from './soapValues.js';
import { empties } from './soapValues.js';

type Row = Readonly<Record<string, unknown>>;

/** What every record is given by the org, whatever its describe says of a value left empty. */
const GIVEN_BY_THE_ORG: ReadonlySet<string> = new Set([
  'recordtypeid',
  'ownerid',
  'currencyisocode',
]);

/** Whether a record cannot be created with `field` named empty. */
function neverEmptyAtCreation(field: string, described?: SoapField): boolean {
  return (
    GIVEN_BY_THE_ORG.has(field.toLowerCase()) ||
    described?.updateable === false ||
    described?.nillable === false ||
    described?.type === 'boolean'
  );
}

/** The fields `row` empties that a record cannot be created with. */
export function emptiedInVain(row: Row, fields?: SoapFields): string[] {
  return Object.keys(row).filter(
    (field) => empties(row[field]) && neverEmptyAtCreation(field, fields?.get(field.toLowerCase())),
  );
}

/** `row` without `fields`. */
export function without(row: Row, fields: Iterable<string>): Record<string, unknown> {
  const left = new Set(fields);
  return Object.fromEntries(Object.entries(row).filter(([field]) => !left.has(field)));
}

/** The most characters the statement may take in the address of its request, below what an org reads. */
const STATEMENT_MAX = 12_000;

/** A key as a statement compares it: a number for a field that holds one. */
function literalOf(key: unknown, described?: SoapField): string | undefined {
  const numeric = ['double', 'int', 'long', 'currency', 'percent'].includes(described?.type ?? '');
  if (typeof key === 'number' || numeric) return soqlNumber(String(key));
  return typeof key === 'string' ? `'${sanitizeSoqlValue(key)}'` : undefined;
}

/**
 * Whether the org holds a record under each of the keys of `rows`, asked in
 * one statement; undefined where it cannot be known: the org would not say,
 * or the keys are too long for one.
 */
export async function heldByKey(
  conn: Pick<Connection, 'query'>,
  objectApiName: string,
  keyField: string,
  rows: readonly Row[],
  fields?: SoapFields,
): Promise<boolean[] | undefined> {
  const described = fields?.get(keyField.toLowerCase());
  // A text key finds its record in any case, unless the field tells them apart.
  const asCompared = (key: unknown): string =>
    literalOf(
      typeof key === 'string' && !described?.caseSensitive ? key.toLowerCase() : key,
      described,
    ) ?? '';
  const literals = new Set(rows.map((row) => literalOf(row[keyField], described) ?? ''));
  const soql = `SELECT ${keyField} FROM ${objectApiName} WHERE ${keyField} IN (${[...literals].join(', ')})`;
  if (literals.has('') || encodeURIComponent(soql).length > STATEMENT_MAX) return undefined;
  try {
    const { records, done } = await conn.query<Record<string, unknown>>(soql);
    if (done === false) return undefined;
    const held = new Set(
      records.map((record) => {
        // Named by the org as it writes the field, in whatever case it was asked.
        const named = Object.keys(record).find((f) => f.toLowerCase() === keyField.toLowerCase());
        return asCompared(named === undefined ? undefined : record[named]);
      }),
    );
    return rows.map((row) => held.has(asCompared(row[keyField])));
  } catch {
    return undefined;
  }
}

/**
 * The rows of one call of an upsert, and whether the org holds a record under
 * the key of each: asked once a row, and of the rows it matters for alone.
 */
export class RowsHeld {
  private readonly known = new Map<number, boolean | undefined>();

  constructor(
    private readonly conn: Pick<Connection, 'query'>,
    private readonly objectApiName: string,
    private readonly rows: readonly Row[],
    private readonly by: { externalIdField?: string; fields?: SoapFields },
  ) {}

  /** For each of `places`, whether its record is held; undefined where the org would not say. */
  async at(places: readonly number[]): Promise<ReadonlyMap<number, boolean | undefined>> {
    const { externalIdField, fields } = this.by;
    const asked = places.filter((at) => !this.known.has(at));
    if (asked.length > 0 && externalIdField !== undefined) {
      const rows = asked.map((at) => this.rows[at]);
      const held = await heldByKey(this.conn, this.objectApiName, externalIdField, rows, fields);
      asked.forEach((at, k) => this.known.set(at, held?.[k]));
    }
    return new Map(places.map((at) => [at, this.known.get(at)]));
  }

  /**
   * The fields the call is to leave out of a row, by its place: those it
   * empties that a record cannot be created with, where the org holds none.
   */
  async emptiedInVain(): Promise<ReadonlyMap<number, string[]>> {
    const { externalIdField, fields } = this.by;
    // An update, or an upsert by Id, creates no record.
    if (externalIdField === undefined || externalIdField === 'Id') return new Map();
    const vain = new Map(
      this.rows.flatMap((row, at) => {
        const emptied = emptiedInVain(row, fields);
        return emptied.length > 0 ? [[at, emptied] as const] : [];
      }),
    );
    for (const [at, held] of await this.at([...vain.keys()])) {
      if (held !== false) vain.delete(at);
    }
    return vain;
  }
}

/** What a refusal says of a row, as REST words it. */
interface Refusal {
  statusCode: string;
  message: string;
  fields: string[];
}

/** The refusals that are of what the record is about, not of a field named empty: a rule, or a match. */
const OF_THE_RECORD = /^(?:FIELD_CUSTOM_VALIDATION_EXCEPTION|CANNOT_INSERT_UPDATE_|DUPLICATE)/;

/** The fields `row` empties that a refusal of it names: beside it, or between brackets in its words. */
export function refusedEmpty(row: Row, errors: readonly Refusal[]): string[] {
  const named = new Set(
    errors
      .filter(({ statusCode }) => !OF_THE_RECORD.test(statusCode))
      .flatMap(({ fields, message }) =>
        fields.length > 0 ? fields : (/\[([\w, ]+)\]/.exec(message)?.[1].split(/,\s*/) ?? []),
      )
      .map((field) => field.toLowerCase()),
  );
  return Object.keys(row).filter((field) => empties(row[field]) && named.has(field.toLowerCase()));
}

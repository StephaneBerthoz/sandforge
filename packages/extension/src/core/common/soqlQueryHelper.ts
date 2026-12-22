/**
 * SOQL query helpers with FIELDS() fallback and queryMore pagination.
 *
 * Provides resilient query execution for Salesforce orgs that may not
 * support the `FIELDS(ALL)` / `FIELDS(STANDARD)` syntax, and automatic
 * pagination via `queryMore` for result sets exceeding a single page.
 */
import type { Connection, QueryResult } from 'jsforce';
import { readColumnsApart } from './wideRead.js';

/** The part of a connection a read goes through, its pages followed. */
export type PagedReads = Pick<Connection, 'query' | 'queryMore'>;

/** Default maximum number of records returned by queryAll before stopping pagination. */
const DEFAULT_MAX_RECORDS = 50_000;

/**
 * A read the org holds more rows of than its bound: `queryAll` stops there
 * rather than hand back the first rows as though they were all of them.
 *
 * It used to answer the first 50,000 rows and nothing else, and whoever read
 * them went on with part of the object as though it were all of it: a Frozen
 * extraction kept the first rows of an object, and a seed clone's read of the
 * relations its events hold left those past the cut to be sent again. A read
 * that may stop short on purpose is `queryAllBounded`, which says it did.
 *
 * A caller that catches a failed read to go on without it lets this one
 * through: the Seed clone's lookup of the relations the target holds, and the
 * Frozen health check, which would call a dossier lame and drop it, while a
 * selection refuses it on its budget (`CoverageMatrixSelector`).
 *
 * The message names the object and the bound, and never a value of the
 * statement: a `WHERE` can hold what the org holds.
 */
export class ReadCutShortError extends Error {
  readonly code = 'READ_CUT_SHORT';

  /**
   * @param objectApiName - The object the statement reads, when it names one.
   * @param bound - The most rows the read takes.
   */
  constructor(
    readonly objectApiName: string | undefined,
    readonly bound: number,
  ) {
    const what = objectApiName === undefined ? 'The read' : `The read of ${objectApiName}`;
    super(
      `READ_CUT_SHORT: ${what} reached its bound of ${bound.toLocaleString('en-US')} rows ` +
        'with more left in the org, and stopped rather than go on with part of them. ' +
        'Filter what it reads, or split it into smaller reads.',
    );
    this.name = 'ReadCutShortError';
  }
}

/** The object a statement reads: the `FROM` of the statement itself, not of a sub-query. */
function objectReadBy(soql: string): string | undefined {
  let outer = soql;
  let before: string;
  do {
    before = outer;
    outer = outer.replace(/\([^()]*\)/g, '');
  } while (outer !== before);
  return /\bFROM\s+([A-Za-z]\w*)/i.exec(outer)?.[1];
}

/**
 * Execute a SOQL query and automatically paginate through all results
 * using `queryMore` when the response indicates more records are available.
 *
 * @param conn - The jsforce Connection to query against.
 * @param soql - The SOQL query string.
 * @param maxRecords - The most rows the read takes (default: 50000).
 * @param signal - Once aborted, no further page is asked for: the read
 *   rejects with the signal's reason.
 * @returns Every record across all pages.
 * @throws {ReadCutShortError} When the org holds more rows than `maxRecords`:
 *   the read stops there rather than answer part of them. A read that may
 *   stop short on purpose is {@link queryAllBounded}.
 */
export async function queryAll<T extends Record<string, unknown>>(
  conn: PagedReads,
  soql: string,
  maxRecords: number = DEFAULT_MAX_RECORDS,
  signal?: AbortSignal,
): Promise<T[]> {
  const { records, moreLeft } = await walkPages<T>(conn, soql, maxRecords, signal);
  if (moreLeft) throw new ReadCutShortError(objectReadBy(soql), maxRecords);
  return records;
}

/** Rows read from the org, and whether a bound cut the read short. */
export interface BoundedRecords<T> {
  records: T[];
  truncated: boolean;
}

/**
 * The pages of a statement, followed until the org has none left or the rows
 * reach `maxRecords`, and whether the org held rows past them: a page still
 * waiting, or a last page that carried the read past the bound.
 */
async function walkPages<T extends Record<string, unknown>>(
  conn: PagedReads,
  soql: string,
  maxRecords: number,
  signal: AbortSignal | undefined,
): Promise<{ records: T[]; moreLeft: boolean }> {
  signal?.throwIfAborted();
  let result: QueryResult<T> = await conn.query<T>(soql);
  const records: T[] = [...result.records];

  while (!result.done && result.nextRecordsUrl && records.length < maxRecords) {
    signal?.throwIfAborted();
    result = await conn.queryMore<T>(result.nextRecordsUrl);
    records.push(...result.records);
  }

  // More pages were waiting when the walk stopped.
  const stoppedEarly = !result.done && Boolean(result.nextRecordsUrl);
  return { records, moreLeft: stoppedEarly || records.length > maxRecords };
}

/**
 * The same read, saying whether a bound cut it short: the read for a caller
 * that may stop short on purpose, a list the panel says is cut.
 *
 * An array alone does not tell a complete read from one that stopped at the
 * cap — or at a `LIMIT` the caller itself put in the statement, which is how
 * DataOps took a backup of the first two thousand rows of an object and
 * called it done. For a backup that is the worst of the failures available:
 * it is the thing a user relies on before doing something destructive, and a
 * partial one looks exactly like a complete one.
 *
 * `truncated` is true when the page walk stopped with more to come, or when
 * the rows reached the cap exactly — the statement's own `LIMIT` lands there,
 * and a read that stopped precisely on a bound is not one anybody should
 * assume is complete.
 */
export async function queryAllBounded<T extends Record<string, unknown>>(
  conn: PagedReads,
  soql: string,
  maxRecords: number = DEFAULT_MAX_RECORDS,
  signal?: AbortSignal,
): Promise<BoundedRecords<T>> {
  const { records, moreLeft } = await walkPages<T>(conn, soql, maxRecords, signal);

  if (records.length > maxRecords) {
    return { records: records.slice(0, maxRecords), truncated: true };
  }

  return { records, truncated: moreLeft || records.length === maxRecords };
}

/**
 * Build a fallback field list by calling `describe()` on the given object.
 *
 * When `FIELDS(ALL)` is requested, returns all queryable fields.
 * When `FIELDS(STANDARD)` is requested, returns only non-custom fields.
 *
 * @param conn - The jsforce Connection used for the describe call.
 * @param objectApiName - The SObject API name to describe.
 * @param mode - Whether to get all fields or only standard ones.
 * @returns A comma-separated field list string.
 */
async function buildFallbackFieldList(
  conn: Connection,
  objectApiName: string,
  mode: 'ALL' | 'STANDARD',
): Promise<string> {
  const desc = await conn.describe(objectApiName);
  const fields = (desc.fields as Array<{ name: string; custom?: boolean }>)
    .filter((f) => mode === 'ALL' || !f.custom)
    .map((f) => f.name);
  return fields.join(', ');
}

/** The largest LIMIT Salesforce accepts on a `FIELDS(ALL)` query. */
const FIELDS_ALL_MAX_LIMIT = 200;

/**
 * Error codes an org answers a FIELDS() query with when it will not run it.
 *
 * jsforce carries the code in `errorCode` (and `name`), not in the message:
 * the message is the platform's prose, such as "The SOQL FIELDS function must
 * have a LIMIT of at most 200", which names neither the code nor the query.
 * Matching on the message alone let that refusal through as a failure.
 */
const FIELDS_REFUSAL_CODES: ReadonlySet<string> = new Set(['MALFORMED_QUERY', 'INVALID_FIELD']);

/** Whether an error is the org refusing the FIELDS() form of the query. */
function isFieldsRefusal(err: unknown): boolean {
  const errorCode =
    typeof err === 'object' && err !== null && 'errorCode' in err ? err.errorCode : undefined;
  if (typeof errorCode === 'string' && FIELDS_REFUSAL_CODES.has(errorCode)) return true;
  const message = err instanceof Error ? err.message : String(err);
  return (
    message.includes('FIELDS(') ||
    message.includes('INVALID_FIELD') ||
    message.includes('MALFORMED_QUERY') ||
    message.includes('not supported')
  );
}

/**
 * Whether the query asks `FIELDS(ALL)` for more rows than the platform allows:
 * a LIMIT above 200, or no LIMIT at all. Such a query is refused every time.
 */
function exceedsFieldsAllLimit(soql: string): boolean {
  if (!soql.includes('FIELDS(ALL)')) return false;
  const limit = /\bLIMIT\s+(\d+)/i.exec(soql);
  return limit === null || Number(limit[1]) > FIELDS_ALL_MAX_LIMIT;
}

/** The query with FIELDS(ALL) or FIELDS(STANDARD) replaced by the described field list. */
async function describedQuery(
  conn: Connection,
  objectApiName: string,
  soql: string,
): Promise<string> {
  const mode: 'ALL' | 'STANDARD' = soql.includes('FIELDS(ALL)') ? 'ALL' : 'STANDARD';
  const fieldList = await buildFallbackFieldList(conn, objectApiName, mode);
  return soql.replace(/FIELDS\(ALL\)/g, fieldList).replace(/FIELDS\(STANDARD\)/g, fieldList);
}

/**
 * Execute a SOQL query that uses `FIELDS(ALL)` or `FIELDS(STANDARD)`.
 *
 * A `FIELDS(ALL)` query above the platform's 200-row bound is not sent: it
 * would be refused, so the explicit field list obtained via `describe()` is
 * used straight away, with the query's own LIMIT. Any other query is tried as
 * written, and retried with the field list if the org refuses its FIELDS()
 * form. A field list too long for one query URL is read in column groups
 * (`readColumnsApart`), the query's rows with every field: sent whole, an
 * object of hundreds of fields was refused with a 414 or a 431, and a read with a
 * LIMIT was cut to the 200 rows `FIELDS(ALL)` allows without a word. All
 * results are automatically paginated via `queryMore`.
 *
 * @param conn - The jsforce Connection to query against.
 * @param objectApiName - The sanitized SObject API name used in the query.
 * @param soql - The original SOQL string containing FIELDS(ALL) or FIELDS(STANDARD).
 * @returns All matching records.
 */
export async function queryWithFieldsFallback<T extends Record<string, unknown>>(
  conn: Connection,
  objectApiName: string,
  soql: string,
): Promise<T[]> {
  return (await queryWithFieldsFallbackBounded<T>(conn, objectApiName, soql)).records;
}

/** What a FIELDS() read returned, and the row bound of the statement that returned it. */
export interface FieldsReadResult<T> {
  records: T[];
  /** The LIMIT the statement sent carried; `undefined` when it had none. */
  limit: number | undefined;
}

/** The last LIMIT of a statement, or `undefined` when it has none. */
function limitOf(statement: string): number | undefined {
  const last = [...statement.matchAll(/\bLIMIT\s+(\d+)/gi)].at(-1);
  return last ? Number(last[1]) : undefined;
}

/**
 * {@link queryWithFieldsFallback}, saying which LIMIT the statement it sent
 * carried: the one it was asked, now that a field list too long for one
 * query is read in column groups rather than at the 200 rows `FIELDS(ALL)`
 * allows.
 */
export async function queryWithFieldsFallbackBounded<T extends Record<string, unknown>>(
  conn: Connection,
  objectApiName: string,
  soql: string,
): Promise<FieldsReadResult<T>> {
  const read = async (statement: string): Promise<FieldsReadResult<T>> => ({
    records: await readColumnsApart<T>(statement, (part) => queryAll<T>(conn, part)),
    limit: limitOf(statement),
  });
  if (exceedsFieldsAllLimit(soql)) {
    return read(await describedQuery(conn, objectApiName, soql));
  }
  try {
    return await read(soql);
  } catch (err: unknown) {
    if (!isFieldsRefusal(err)) {
      throw err;
    }
    return await read(await describedQuery(conn, objectApiName, soql));
  }
}

/**
 * A target whose trigger runs a query per record, once for the whole call,
 * as a trap org's did: a call of more than `above` rows passes the 100
 * queries a transaction allows, and the org rolls the whole call back, every
 * row refused for the limit and none written; a call of `above` or fewer is
 * written whole.
 *
 * - a REST call is refused so row by row, `CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY`
 *   with the trigger's `System.LimitException` in its message;
 * - a Bulk API 2.0 job hands the trigger its rows 200 at a time, and each
 *   chunk of more than `above` has every row in the job's failed results
 *   with the same words in `sf__Error`.
 *
 * A chunk is judged at the REST call's threshold, stricter than Salesforce:
 * a job runs its trigger under the asynchronous limits, 200 queries, and a
 * trigger of one query per row wrote a job of 250 rows whole where a REST
 * call of 200 was refused. A real org refuses the chunk as this one does
 * only for a trigger of two queries per row, which passes on 50.
 *
 * Every call is kept: the REST calls by their size, the jobs by theirs, and
 * every record written with the row it came from, so a row written twice
 * shows. Ids are made in order, unique to the org.
 *
 * A row its trigger lets through is asked of the real org's describes
 * (`realDescribes.ts`), whether the org would take its fields; unless told
 * otherwise, what it would refuse is counted and written all the same.
 *
 * Lives under `src/test/` with no `.test.ts` suffix: a helper, not a suite.
 */

import { writeAsTheOrg, type RealDescribesOptions } from './realDescribes.js';

/** A row the org was sent, as its cells. */
export type SentRow = Record<string, unknown>;

/** What the org answers each row of a REST call its trigger refused for the limit. */
export const LIMIT_REFUSAL = {
  statusCode: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
  message: 'Ledger_Trigger: System.LimitException: Too many SOQL queries: 101',
  fields: [] as string[],
};

/** The same refusal, as a Bulk API job writes it in `sf__Error`. */
export const JOB_LIMIT_REFUSAL = `${LIMIT_REFUSAL.statusCode}:${LIMIT_REFUSAL.message}:--`;

/** The records a Bulk API job hands a trigger at a time. */
const JOB_CHUNK = 200;

/** Who asks the real describes, as their survey names it. */
const ASKED_BY = { fake: 'limitTrigger' };

/** What the org refuses one row for, as a REST call names it. */
type RowRefusal = ReturnType<typeof writeAsTheOrg>;

/** What {@link limitTriggerOrg} answers to. */
export interface LimitTriggerOrg {
  /** The connection a writer is given: `sobject(name)` and `bulk2`. */
  connection: {
    sobject: (objectApiName: string) => {
      create: (rows: SentRow[]) => Promise<unknown[]>;
      upsert: (rows: SentRow[], externalIdField: string) => Promise<unknown[]>;
      update: (rows: SentRow[]) => Promise<unknown[]>;
      destroy: (ids: string[]) => Promise<unknown[]>;
    };
    bulk2: { createJob: (options: { operation: string; object: string }) => unknown };
  };
  /** The size of each REST call, in order. */
  rest: number[];
  /** The rows of each Bulk API job, in order. */
  jobs: number[];
  /** Each record written, with the row it came from. */
  written: Array<{ id: string; row: SentRow }>;
}

/** The rows of a Bulk API CSV upload, by its header's columns: quoted fields with no comma or quote in them. */
function rowsOfCsv(csv: string): Array<Record<string, string>> {
  const [header = '', ...lines] = csv.trim().split('\n');
  const columns = header.split(',').map((cell) => cell.replace(/^"|"$/g, ''));
  return lines.map((line) => {
    const cells = line.split(',').map((cell) => cell.replace(/^"|"$/g, ''));
    return Object.fromEntries(columns.map((column, i) => [column, cells[i] ?? '']));
  });
}

/**
 * The org.
 *
 * @param options.above - The most rows a call takes before its trigger passes the limit: 50 when absent.
 * @param options.describes - What it does with a field the real org would refuse: counted when absent.
 */
export function limitTriggerOrg(
  options: { above?: number; describes?: RealDescribesOptions } = {},
): LimitTriggerOrg {
  const above = options.above ?? 50;
  const describes = options.describes ?? {};
  const rest: number[] = [];
  const jobs: number[] = [];
  const written: LimitTriggerOrg['written'] = [];
  let made = 0;
  const save = (row: SentRow): string => {
    const id =
      typeof row['Id'] === 'string' ? row['Id'] : `001${String(++made).padStart(12, '0')}AAA`;
    written.push({ id, row });
    return id;
  };
  const restCall = async (
    rows: SentRow[],
    refusedFor: (row: SentRow) => RowRefusal = () => undefined,
  ): Promise<unknown[]> => {
    rest.push(rows.length);
    if (rows.length > above) return rows.map(() => ({ success: false, errors: [LIMIT_REFUSAL] }));
    return rows.map((row) => {
      const refusal = refusedFor(row);
      if (refusal) return { success: false, errors: [refusal] };
      return { success: true, id: save(row), created: true, errors: [] };
    });
  };
  return {
    rest,
    jobs,
    written,
    connection: {
      sobject: (name) => ({
        create: (rows) =>
          restCall(rows, (row) => writeAsTheOrg(name, 'create', row, describes, ASKED_BY)),
        upsert: (rows) =>
          restCall(rows, (row) => writeAsTheOrg(name, 'create', row, describes, ASKED_BY)),
        update: (rows) =>
          restCall(rows, (row) => writeAsTheOrg(name, 'update', row, describes, ASKED_BY)),
        destroy: (ids) => restCall(ids.map((Id) => ({ Id }))),
      }),
      bulk2: {
        createJob: ({ operation, object }) => {
          const refusedFor = (cells: SentRow): RowRefusal =>
            operation === 'delete' || operation === 'hardDelete'
              ? undefined
              : writeAsTheOrg(
                  object,
                  operation === 'update' ? 'update' : 'create',
                  cells,
                  describes,
                  ASKED_BY,
                );
          const id = `750${String(jobs.length + 1).padStart(12, '0')}AAA`;
          let uploaded: Array<Record<string, string>> = [];
          const answer = {
            successfulResults: [] as Array<Record<string, string>>,
            failedResults: [] as Array<Record<string, string>>,
            unprocessedRecords: [] as Array<Record<string, string>>,
          };
          return {
            id,
            open: async () => {},
            uploadData: async (csv: string) => {
              uploaded = rowsOfCsv(csv);
              jobs.push(uploaded.length);
            },
            close: async () => {
              for (let at = 0; at < uploaded.length; at += JOB_CHUNK) {
                const chunk = uploaded.slice(at, at + JOB_CHUNK);
                for (const cells of chunk) {
                  const refusal = chunk.length > above ? undefined : refusedFor(cells);
                  if (chunk.length > above) {
                    answer.failedResults.push({
                      sf__Id: '',
                      sf__Error: JOB_LIMIT_REFUSAL,
                      ...cells,
                    });
                  } else if (refusal) {
                    answer.failedResults.push({
                      sf__Id: '',
                      sf__Error: `${refusal.statusCode}:${refusal.message}:${refusal.fields.join(',')}--`,
                      ...cells,
                    });
                  } else {
                    answer.successfulResults.push({
                      sf__Id: save(cells),
                      sf__Created: 'true',
                      ...cells,
                    });
                  }
                }
              }
            },
            abort: async () => {},
            check: async () => ({
              id,
              state: 'JobComplete',
              numberRecordsProcessed: uploaded.length,
            }),
            getAllResults: async () => answer,
          };
        },
      },
    },
  };
}

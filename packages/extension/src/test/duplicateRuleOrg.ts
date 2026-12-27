/**
 * A target whose duplicate rule matches every row named "Twin …" (its
 * `Name`, or a contact's or a lead's `LastName`), as a Developer Edition's
 * standard rules matched the twins of its records:
 *
 * - a Bulk API 2.0 job, which carries no header, has each such row refused,
 *   `DUPLICATES_DETECTED:<the rule's message>:--`, and saves the others;
 * - a REST call saves it when it carries `Sforce-Duplicate-Rule-Header:
 *   allowSave=true` and the rule only alerts; a rule that blocks refuses it
 *   all the same, and so does any call without the header;
 * - what the refusal says depends on the call. One of several records — an
 *   array, which goes to sObject Collections, one row long or two hundred —
 *   says the code and the message, whatever the header: neither the rule, nor
 *   the record it matched, nor the fields it compared. A record created on
 *   its own is refused whole, thrown as jsforce throws it, and its error names
 *   the record (`twinOf`) and the matching rule, with the fields that rule
 *   compared when the header says `includeRecordDetails=true` — and the
 *   record's values, as a real one does, that no writer may keep.
 *
 * Every call is kept: the jobs with the rows each was sent, the REST calls
 * with theirs and their headers. Ids are made in order, unique to the org.
 *
 * What it lets through it asks of the real org's describes (`realDescribes.ts`),
 * and refuses as the org does unless told to survey: a field the
 * object does not have, one no user may write so.
 *
 * Lives under `src/test/` with no `.test.ts` suffix: a helper, not a suite.
 */

import { writeAsTheOrg, type RealDescribesOptions } from './realDescribes.js';

/** Who asks the real describes, as their survey names it. */
const ASKED_BY = { fake: 'duplicateRule' };

/** A row the org was sent, as its cells. */
export type SentRow = Record<string, unknown>;

/** jsforce's `create`: records in one call, or one on its own. */
interface Create {
  (rows: SentRow[], options?: { headers?: Record<string, string> }): Promise<unknown[]>;
  (row: SentRow, options?: { headers?: Record<string, string> }): Promise<unknown>;
}

/** What {@link duplicateRuleOrg} answers to. */
export interface DuplicateRuleOrg {
  /** The connection a writer is given: `sobject(name)` and `bulk2`. */
  connection: {
    sobject: (objectApiName: string) => {
      create: Create;
      upsert: (
        rows: SentRow[],
        externalIdField: string,
        options?: { headers?: Record<string, string> },
      ) => Promise<unknown[]>;
      update: (
        rows: SentRow[],
        options?: { headers?: Record<string, string> },
      ) => Promise<unknown[]>;
    };
    bulk2: { createJob: (options: { operation: string; object: string }) => unknown };
  };
  /** The Bulk API jobs, in order: their object and the rows uploaded. */
  jobs: Array<{ object: string; rows: SentRow[] }>;
  /** The REST calls, in order: their object, rows and headers, and whether the row went on its own. */
  rest: Array<{
    object: string;
    rows: SentRow[];
    headers: Record<string, string> | undefined;
    alone?: true;
  }>;
}

/** The rule's message, as the org words it. */
export const DUPLICATE_RULE_MESSAGE = 'Another record already has this name.';

/** Whether a row is one the rule matches. */
function isTwin(row: SentRow): boolean {
  const name = row['Name'] ?? row['LastName'];
  return typeof name === 'string' && name.startsWith('Twin');
}

/** The pairs a `Sforce-Duplicate-Rule-Header` holds, as Salesforce reads them: `name=value; …`. */
function headerPairs(headers: Record<string, string> | undefined): string[] {
  return (headers?.['Sforce-Duplicate-Rule-Header'] ?? '').split(';').map((pair) => pair.trim());
}

/** The rows of a Bulk API CSV upload, by its header's columns: quoted fields with no comma or quote in them. */
function rowsOfCsv(csv: string): SentRow[] {
  const [header = '', ...lines] = csv.trim().split('\n');
  const columns = header.split(',').map((cell) => cell.replace(/^"|"$/g, ''));
  return lines.map((line) => {
    const cells = line.split(',').map((cell) => cell.replace(/^"|"$/g, ''));
    return Object.fromEntries(columns.map((column, i) => [column, cells[i] ?? '']));
  });
}

/** The matching rule the org's duplicate rule uses, by DeveloperName. */
export const MATCHING_RULE = 'Twin_Name_Match';

/**
 * The org.
 *
 * @param options.blocks - Whether the rule blocks, refusing a twin over REST whatever the header.
 * @param options.twinOf - The id of the record the org holds that the rule matches each twin to,
 *   or those of several: named to a record created on its own alone.
 * @param options.matchesItsOwn - In place of `twinOf`: the org starts empty, and the rule matches
 *   a twin to the record of the same name a call before took, the first of them going in.
 * @param options.compares - The fields its matching rule compares; its name field by default.
 * @param options.differs - Of those, the ones the record it matches holds another value of:
 *   `Different` in the answer, the others `Same`.
 * @param options.describes - What it does with a field the real org would refuse: refuses it when absent.
 */
export function duplicateRuleOrg(
  options: {
    blocks?: boolean;
    twinOf?: string | readonly string[];
    matchesItsOwn?: boolean;
    compares?: readonly string[];
    differs?: readonly string[];
    describes?: RealDescribesOptions;
  } = {},
): DuplicateRuleOrg {
  const jobs: DuplicateRuleOrg['jobs'] = [];
  const rest: DuplicateRuleOrg['rest'] = [];
  let made = 0;
  const newId = (): string => `001${String(++made).padStart(12, '0')}AAA`;
  /** The twins it took, by name, with `matchesItsOwn`. */
  const held = new Map<unknown, string>();
  const nameOf = (row: SentRow): unknown => row['Name'] ?? row['LastName'];
  /** The records the rule matches `row` to, when the org names any. */
  const twinsOf = (row: SentRow): readonly string[] => {
    const own = held.get(nameOf(row));
    if (options.matchesItsOwn === true) return own === undefined ? [] : [own];
    const { twinOf = [] } = options;
    return typeof twinOf === 'string' ? [twinOf] : twinOf;
  };
  const refused = (row: SentRow, headers: Record<string, string> | undefined): boolean =>
    isTwin(row) &&
    (options.matchesItsOwn !== true || twinsOf(row).length > 0) &&
    (options.blocks === true || !headerPairs(headers).includes('allowSave=true'));
  /** What the rule matched, as the answer to a record created on its own says it. */
  const matched = (object: string, row: SentRow, details: boolean) => ({
    allowSave: false,
    duplicateRule: 'Twin_Rule',
    duplicateRuleEntityType: object,
    matchResults: [
      {
        entityType: object,
        rule: MATCHING_RULE,
        matchRecords: twinsOf(row).map((Id) => ({
          fieldDiffs: details
            ? (options.compares ?? ['Name' in row ? 'Name' : 'LastName']).map((name) => ({
                name,
                difference: options.differs?.includes(name) ? 'Different' : 'Same',
              }))
            : [],
          record: {
            attributes: { type: object },
            Id,
            ...(details ? { Name: 'Twin of another person' } : {}),
          },
        })),
      },
    ],
  });
  /** What the real org's describes refuse of a row its rule lets through. */
  const realWriteRefusal = (object: string, kind: 'create' | 'update', row: SentRow) =>
    writeAsTheOrg(object, kind, row, options.describes ?? {}, ASKED_BY);
  const saved = (row: SentRow) => ({
    success: true,
    id: typeof row['Id'] === 'string' ? row['Id'] : newId(),
    created: true,
  });
  const restCall =
    (object: string, unwritable: (row: SentRow) => ReturnType<typeof writeAsTheOrg>) =>
    async (rows: SentRow[], headers: Record<string, string> | undefined): Promise<unknown[]> => {
      rest.push({ object, rows, headers });
      const answers = rows.map((row) => {
        if (refused(row, headers)) {
          return {
            success: false as const,
            errors: [
              { statusCode: 'DUPLICATES_DETECTED', message: DUPLICATE_RULE_MESSAGE, fields: [] },
            ],
          };
        }
        const refusal = unwritable(row);
        return refusal ? { success: false as const, errors: [refusal] } : saved(row);
      });
      // Seen by the calls after this one.
      answers.forEach((answer, i) => {
        if ('id' in answer && !held.has(nameOf(rows[i]))) held.set(nameOf(rows[i]), answer.id);
      });
      return answers;
    };
  /** A record created on its own (`POST /sobjects/<object>`): refused, the call throws. */
  const createdAlone = async (
    object: string,
    row: SentRow,
    headers: Record<string, string> | undefined,
  ): Promise<unknown> => {
    rest.push({ object, rows: [row], headers, alone: true });
    if (!refused(row, headers)) {
      const refusal = realWriteRefusal(object, 'create', row);
      if (!refusal) return { id: newId(), success: true, errors: [] };
      const { statusCode: errorCode, message, fields } = refusal;
      const said = { name: errorCode, errorCode, data: { errorCode, message, fields } };
      throw Object.assign(new Error(message), said);
    }
    const details = headerPairs(headers).includes('includeRecordDetails=true');
    const data = {
      // Spelled so in the answer to a record created on its own.
      ...(twinsOf(row).length > 0 ? { duplicateResut: matched(object, row, details) } : {}),
      errorCode: 'DUPLICATES_DETECTED',
      message: DUPLICATE_RULE_MESSAGE,
    };
    throw Object.assign(new Error(data.message), {
      name: data.errorCode,
      errorCode: data.errorCode,
      data,
    });
  };
  return {
    jobs,
    rest,
    connection: {
      sobject: (object) => ({
        create: (sent: SentRow | SentRow[], call?: Parameters<Create>[1]) =>
          Array.isArray(sent)
            ? restCall(object, (row) => realWriteRefusal(object, 'create', row))(
                sent,
                call?.headers,
              )
            : (createdAlone(object, sent, call?.headers) as Promise<unknown[]>),
        upsert: (rows, _key, call) =>
          restCall(object, (row) => realWriteRefusal(object, 'create', row))(rows, call?.headers),
        update: (rows, call) =>
          restCall(object, (row) => realWriteRefusal(object, 'update', row))(rows, call?.headers),
      }),
      bulk2: {
        createJob: ({ operation, object }) => {
          const job = { object, rows: [] as SentRow[] };
          jobs.push(job);
          return {
            id: `750${String(jobs.length).padStart(12, '0')}AAA`,
            open: async () => {},
            uploadData: async (csv: string) => {
              job.rows = rowsOfCsv(csv);
            },
            close: async () => {},
            abort: async () => {},
            check: async () => ({ state: 'JobComplete', numberRecordsProcessed: job.rows.length }),
            getAllResults: async () =>
              job.rows.map((row) => {
                if (isTwin(row)) {
                  const said = `DUPLICATES_DETECTED:${DUPLICATE_RULE_MESSAGE}:--`;
                  return { success: false, errors: [said] };
                }
                const refusal = realWriteRefusal(
                  object,
                  operation === 'update' ? 'update' : 'create',
                  row,
                );
                if (!refusal) return { success: true, id: newId() };
                const { statusCode, message, fields } = refusal;
                return {
                  success: false,
                  errors: [`${statusCode}:${message}:${fields.join(',')}--`],
                };
              }),
          };
        },
      },
    },
  };
}

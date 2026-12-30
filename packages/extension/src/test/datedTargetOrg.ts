/**
 * A target which dates what is written to it as an org does, and lets a
 * colleague work in it while a run writes: that of `keptTargetOrg`, or any
 * fake one of a clone (`workedIn`).
 *
 * It dates each write to its second and names who made it, answers those
 * columns with every row, and refuses alone, of an update held to a date, the
 * records modified later (`If-Unmodified-Since`), as the org answered it live.
 *
 * Lives under `src/test/` with no `.test.ts` suffix: a helper, not a suite.
 */
import { monotonicNow } from '../core/common/monotonic.js';
import { CHANGED_SINCE_REFUSAL, type WriteCondition } from '../core/common/updateUnlessChanged.js';
import type {
  ForgeExecutorDeps,
  InsertResult,
  UpdateResult,
} from '../modules/forge/ForgeExecutor.js';
import { keptTargetOrg } from './keptTargetOrg.js';

/** The user the run writes as, and the one who works in the target meanwhile. */
export const RUN_USER = '005000000000001AAA';
export const COLLEAGUE = '005000000000002AAA';

/** What the org keeps of who wrote a record, and when. */
interface Stamps {
  CreatedDate: string;
  CreatedById: string;
  LastModifiedDate: string;
  LastModifiedById: string;
}

type Row = Record<string, unknown>;

/** What someone does while the run goes on; each is called whenever it comes to that point. */
export interface Meanwhile {
  /** Once the target took an insert. */
  inserted?: (objectApiName: string, ids: readonly string[]) => void;
  /** Once the target answered a read of its records, before the run hears of it. */
  read?: (soql: string) => void;
  /** As an update reaches the target, before it takes it. */
  updating?: (objectApiName: string, rows: readonly Row[]) => void;
}

const BEGAN = Date.parse('2026-12-30T10:00:00.000Z');
const toTheSecond = (at: number): string =>
  new Date(Math.floor(at / 1000) * 1000).toISOString().replace('Z', '+0000');

/** A fake target of a clone, whose source is `src`. */
export interface WorkedInOrg {
  readonly deps: ForgeExecutorDeps;
  /** Its records of an object, as it holds them. */
  readonly rowsOf: (objectApiName: string) => Row[];
}

/** `keptTargetOrg`, a colleague working in it: see the module's comment. */
export function datedTargetOrg(kept: Parameters<typeof keptTargetOrg>, meanwhile: Meanwhile = {}) {
  return workedIn(keptTargetOrg(...kept), meanwhile);
}

/**
 * `org`, a colleague working in it. A record it made without being asked, as a
 * platform does, is the run's, made when the org says or as the run began.
 */
export function workedIn<O extends WorkedInOrg>(org: O, meanwhile: Meanwhile = {}) {
  const origin = monotonicNow();
  const now = (): number => BEGAN + (monotonicNow() - origin);
  const stamps = new Map<string, Stamps>();
  /** The dates each update was held to, by object; undefined for one held to none. */
  const heldTo: Array<{ objectApiName: string; since: number | undefined }> = [];

  const made = (id: string, by: string): void => {
    const at = toTheSecond(now());
    stamps.set(id, {
      CreatedDate: at,
      CreatedById: by,
      LastModifiedDate: at,
      LastModifiedById: by,
    });
  };
  /** Who wrote a record, and when: as `row` says, of one the org made itself. */
  const stampsOf = (id: string, row: Readonly<Row> = {}): Stamps => {
    const { CreatedDate: at = toTheSecond(BEGAN), CreatedById: by = RUN_USER } =
      row as Partial<Stamps>;
    return (
      stamps.get(id) ?? {
        CreatedDate: at,
        CreatedById: by,
        LastModifiedDate: at,
        LastModifiedById: by,
      }
    );
  };
  const rowOf = (objectApiName: string, id: string): Row => {
    const row = org.rowsOf(objectApiName).find((one) => one['Id'] === id);
    if (!row) throw new Error(`No ${objectApiName} ${id} in the target`);
    return row;
  };
  const modified = (objectApiName: string, id: string, by: string): void => {
    stamps.set(id, {
      ...stampsOf(id, rowOf(objectApiName, id)),
      LastModifiedDate: toTheSecond(now()),
      LastModifiedById: by,
    });
  };
  const { queryRecords, queryPages, insertRecords, updateRecords, upsertRecords } = org.deps;
  /** An upsert: over the record that holds the key, or one more. */
  const upsert: NonNullable<typeof upsertRecords> = async (at, objectApiName, key, rows) => {
    const answers: InsertResult[] = [];
    for (const row of rows) {
      const held = org.rowsOf(objectApiName).find((one) => one[key] === row[key]);
      if (held) Object.assign(held, row);
      const [answer] = held
        ? [{ id: String(held['Id']), success: true, errors: [] }]
        : await insertRecords(at, objectApiName, [row]);
      answers.push({ ...answer, created: held === undefined });
    }
    return answers;
  };
  const datedRows = (rows: readonly Row[]): Row[] =>
    rows.map((row) => ({ ...row, ...stampsOf(String(row['Id']), row) }));

  return {
    ...org,
    heldTo,
    meanwhile,
    rowOf,
    stampsOf: (id: string) => stamps.get(id),
    /** Someone writes `values` to a record of the target: the colleague, unless said. */
    edit(objectApiName: string, id: string, values: Row, by = COLLEAGUE): void {
      Object.assign(rowOf(objectApiName, id), values);
      modified(objectApiName, id, by);
    },
    deps: {
      ...org.deps,
      orgTime: async (): Promise<string> => new Date(now()).toISOString(),
      runningUser: async (): Promise<string> => RUN_USER,
      queryRecords: async (at: string, soql: string): Promise<Row[]> => {
        const rows = await queryRecords(at, soql);
        if (at === 'src') return rows;
        const dated = datedRows(rows);
        meanwhile.read?.(soql);
        return dated;
      },
      ...(queryPages
        ? {
            queryPages: async function* (at: string, soql: string) {
              for await (const rows of queryPages(at, soql)) {
                const dated = at === 'src' ? [...rows] : datedRows(rows);
                if (at !== 'src') meanwhile.read?.(soql);
                yield dated;
              }
            },
          }
        : {}),
      insertRecords: async (
        at: string,
        objectApiName: string,
        rows: Row[],
      ): Promise<InsertResult[]> => {
        const answers = await insertRecords(at, objectApiName, rows);
        const ids = answers.filter(({ success }) => success).map(({ id }) => id);
        for (const id of ids) made(id, RUN_USER);
        meanwhile.inserted?.(objectApiName, ids);
        return answers;
      },
      upsertRecords: async (
        ...[at, objectApiName, key, rows]: Parameters<typeof upsert>
      ): Promise<InsertResult[]> => {
        const answers = await (upsertRecords ?? upsert)(at, objectApiName, key, rows);
        for (const { id, success, created } of answers) {
          if (!success) continue;
          if (created === false) modified(objectApiName, id, RUN_USER);
          else made(id, RUN_USER);
        }
        return answers;
      },
      updateRecords: async (
        at: string,
        objectApiName: string,
        rows: Row[],
        condition?: WriteCondition,
      ): Promise<UpdateResult[]> => {
        meanwhile.updating?.(objectApiName, rows);
        heldTo.push({ objectApiName, since: condition?.unmodifiedSince });
        const tooLate = (row: Row): boolean => {
          const id = String(row['Id']);
          const held = org.rowsOf(objectApiName).find((one) => one['Id'] === id);
          return (
            condition !== undefined &&
            Date.parse(stampsOf(id, held).LastModifiedDate) > condition.unmodifiedSince
          );
        };
        const taken = rows.filter((row) => !tooLate(row));
        const answers =
          taken.length > 0 ? ((await updateRecords?.(at, objectApiName, taken)) ?? []) : [];
        const byRow = new Map(taken.map((row, i) => [row, answers[i]] as const));
        return rows.map((row) => {
          const answer = byRow.get(row);
          if (answer?.success) modified(objectApiName, answer.id, RUN_USER);
          const { statusCode, message } = CHANGED_SINCE_REFUSAL;
          return (
            answer ?? {
              id: String(row['Id']),
              success: false,
              errors: [`${statusCode}: ${message}`],
              errorDetails: [{ statusCode, message, fields: [] }],
            }
          );
        });
      },
    },
  };
}

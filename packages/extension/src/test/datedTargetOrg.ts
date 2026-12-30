/**
 * The target of `keptTargetOrg`, which dates what is written to it as an org
 * does, and lets a colleague work in it while a run writes.
 *
 * It dates each write to its second and names who made it, answers those
 * columns with every row, and refuses alone, of an update held to a date, the
 * records modified later (`If-Unmodified-Since`), as the org answered it live.
 *
 * Lives under `src/test/` with no `.test.ts` suffix: a helper, not a suite.
 */
import { monotonicNow } from '../core/common/monotonic.js';
import { CHANGED_SINCE_REFUSAL, type WriteCondition } from '../core/common/updateUnlessChanged.js';
import type { InsertResult, UpdateResult } from '../modules/forge/ForgeExecutor.js';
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

/** See the module's comment. */
export function datedTargetOrg(kept: Parameters<typeof keptTargetOrg>, meanwhile: Meanwhile = {}) {
  const org = keptTargetOrg(...kept);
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
  const modified = (id: string, by: string): void => {
    const of = stamps.get(id);
    if (!of) return made(id, by);
    stamps.set(id, { ...of, LastModifiedDate: toTheSecond(now()), LastModifiedById: by });
  };
  const rowOf = (objectApiName: string, id: string): Row => {
    const row = org.rowsOf(objectApiName).find((one) => one['Id'] === id);
    if (!row) throw new Error(`No ${objectApiName} ${id} in the target`);
    return row;
  };

  return {
    ...org,
    heldTo,
    meanwhile,
    rowOf,
    stampsOf: (id: string) => stamps.get(id),
    /** Someone writes `values` to a record of the target: the colleague, unless said. */
    edit(objectApiName: string, id: string, values: Row, by = COLLEAGUE): void {
      Object.assign(rowOf(objectApiName, id), values);
      modified(id, by);
    },
    deps: {
      ...org.deps,
      orgTime: async (): Promise<string> => new Date(now()).toISOString(),
      runningUser: async (): Promise<string> => RUN_USER,
      queryRecords: async (at: string, soql: string): Promise<Row[]> => {
        const rows = await org.deps.queryRecords(at, soql);
        if (at === 'src') return rows;
        const dated = rows.map((row) => ({ ...row, ...stamps.get(String(row['Id'])) }));
        meanwhile.read?.(soql);
        return dated;
      },
      insertRecords: async (
        at: string,
        objectApiName: string,
        rows: Row[],
      ): Promise<InsertResult[]> => {
        const answers = await org.deps.insertRecords(at, objectApiName, rows);
        const ids = answers.filter(({ success }) => success).map(({ id }) => id);
        for (const id of ids) made(id, RUN_USER);
        meanwhile.inserted?.(objectApiName, ids);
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
        const tooLate = (row: Row): boolean =>
          condition !== undefined &&
          Date.parse(stamps.get(String(row['Id']))?.LastModifiedDate ?? '') >
            condition.unmodifiedSince;
        const taken = rows.filter((row) => !tooLate(row));
        const answers =
          taken.length > 0 ? await org.deps.updateRecords(at, objectApiName, taken) : [];
        const byRow = new Map(taken.map((row, i) => [row, answers[i]] as const));
        return rows.map((row) => {
          const answer = byRow.get(row);
          if (answer?.success) modified(answer.id, RUN_USER);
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

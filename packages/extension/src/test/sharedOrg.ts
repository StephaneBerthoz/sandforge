/**
 * An org whose records were made by a run at eight, and where a colleague
 * types while the run writes the rest. It dates each write to its second,
 * names who made it, and refuses alone the record modified after the date an
 * update is held to. What it lets through it asks of the real org's describes
 * (`realDescribes.ts`), and refuses as the org does unless told to survey.
 *
 * Lives under `src/test/` with no `.test.ts` suffix: a helper, not a suite.
 */
import { vi } from 'vitest';
import { OrgToFill, type RowToFill } from '../core/common/fillWhereLeft.js';
import { monotonicNow } from '../core/common/monotonic.js';
import { OrgClock } from '../core/common/orgClock.js';
import { CHANGED_SINCE_REFUSAL, type WriteCondition } from '../core/common/updateUnlessChanged.js';
import { writeAsTheOrg } from './realDescribes.js';
import { readAsTheOrg } from './realReads.js';

/** Who asks the real describes, as their survey names it. */
const ASKED_BY = { fake: 'shared' };

export const RUN = '005000000000001AAA';
export const COLLEAGUE = '005000000000002AAA';
export const EIGHT = Date.parse('2026-10-14T08:00:00.000Z');
export const NINE = Date.parse('2026-10-14T09:00:00.400Z');
export const dated = (at: number): string =>
  new Date(Math.floor(at / 1_000) * 1_000).toISOString().replace('Z', '+0000');
export const idOf = (n: number): string => `00300000000${String(n).padStart(4, '0')}AAA`;
export const manager = (n: number): string => `003MANAGER0${String(n).padStart(4, '0')}AAA`;

export class SharedOrg {
  readonly records = new Map<string, Record<string, unknown>>();
  readonly sent: RowToFill[] = [];
  readonly conditions: Array<WriteCondition | undefined> = [];
  readonly asked: string[] = [];
  /** Run once the records were read, before the run hears of it. */
  afterRead: (() => void) | undefined;
  /** The columns its objects do not have. */
  lacks: string[] = [];
  refuses: unknown;
  private readonly began = monotonicNow();

  /** @param objectApiName - What its records are of. */
  constructor(
    count: number,
    readonly objectApiName = 'Contact',
  ) {
    for (let n = 1; n <= count; n++) {
      this.records.set(idOf(n), {
        Id: idOf(n),
        ReportsToId: null,
        CreatedDate: dated(EIGHT),
        CreatedById: RUN,
        LastModifiedDate: dated(EIGHT),
        LastModifiedById: RUN,
      });
    }
  }

  now(): number {
    return NINE + (monotonicNow() - this.began);
  }

  edit(id: string, values: Record<string, unknown>, by = COLLEAGUE): void {
    Object.assign(this.records.get(id) ?? {}, values, {
      LastModifiedDate: dated(this.now()),
      LastModifiedById: by,
    });
  }

  readonly user = vi.fn(async (): Promise<string | undefined> => RUN);
  readonly query = async (soql: string): Promise<Record<string, unknown>[]> => {
    this.asked.push(soql);
    if (this.refuses) throw this.refuses;
    const lacking = this.lacks.find((column) => soql.includes(column));
    if (lacking) {
      throw Object.assign(new Error(`No such column '${lacking}' on entity 'Contact'.`), {
        errorCode: 'INVALID_FIELD',
      });
    }
    const refused = readAsTheOrg(soql, {}, ASKED_BY);
    if (refused) throw refused;
    const rows = [...this.records.values()]
      .filter(({ Id }) => soql.includes(`'${String(Id)}'`))
      .map((row) =>
        Object.fromEntries(Object.entries(row).filter(([field]) => soql.includes(field))),
      );
    this.afterRead?.();
    return rows;
  };
  readonly clock = new OrgClock({ serverTime: async () => new Date(this.now()).toISOString() });
  readonly org = new OrgToFill(this.query, this.clock, this.user);

  /** The update of one call, which it takes but for the records changed since the date it is held to. */
  readonly send = async (rows: readonly RowToFill[], condition: WriteCondition | undefined) => {
    this.conditions.push(condition);
    return rows.map((row) => {
      const refusal = writeAsTheOrg(this.objectApiName, 'update', row, {}, ASKED_BY);
      if (refusal) {
        return { success: false, errors: [`${refusal.statusCode}: ${refusal.message}`] };
      }
      const record = this.records.get(String(row['Id']));
      const since = condition?.unmodifiedSince ?? Infinity;
      if (Date.parse(String(record?.['LastModifiedDate'])) > since) {
        const { statusCode, message } = CHANGED_SINCE_REFUSAL;
        return { success: false, errors: [`${statusCode}: ${message}`] };
      }
      this.sent.push({ ...row });
      this.edit(String(row['Id']), row, RUN);
      return { success: true, errors: [] };
    });
  };
}

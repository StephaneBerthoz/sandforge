/**
 * What the org that refused a row is asked about the refusal
 * (`refusingRules.ts`): its validation rules, the fields of the object as it
 * describes them, and the records it holds.
 */

import type { Connection } from 'jsforce';
import { queryAll } from '../../../core/common/soqlQueryHelper.js';
import type { ForgeExecutorDeps } from '../ForgeExecutor.js';

/** A query of the org, answered with every row it selects. */
export type RowsQuery = (soql: string) => Promise<ReadonlyArray<Record<string, unknown>>>;

/** A field as the org describes it, for what a refusal is read by. */
export interface FieldOfARefusal {
  readonly name: string;
  /** A formula or a roll-up: the org works its value out of other fields. */
  readonly calculated?: boolean;
  /** Whether a query can filter on it; absent when the describe does not say. */
  readonly filterable?: boolean;
}

/** The reads of the org that refused; one left out answers nothing. */
export interface RefusalReads {
  /** Its Tooling API: the validation rules of an object, and the formula of one. */
  readonly tooling?: RowsQuery;
  /** Its records. Rejects rather than answer part of the rows. */
  readonly records?: RowsQuery;
  readonly describe?: (objectApiName: string) => Promise<readonly FieldOfARefusal[]>;
}

/** The reads a refusal asks of the org `conn` is open on. */
export function refusalReadsOf(
  conn: Pick<Connection, 'query' | 'queryMore' | 'tooling' | 'describe'>,
): RefusalReads {
  return {
    tooling: async (soql) => (await conn.tooling.query<Record<string, unknown>>(soql)).records,
    records: (soql) => queryAll<Record<string, unknown>>(conn, soql),
    describe: async (objectApiName) => (await conn.describe(objectApiName)).fields,
  };
}

/** The same, of an org a Forge run reads through its own functions. */
export function refusalReadsIn(
  deps: Partial<Pick<ForgeExecutorDeps, 'queryTooling' | 'queryRecords' | 'describeFields'>>,
  orgId: string,
): RefusalReads {
  const { queryTooling, queryRecords, describeFields } = deps;
  return {
    ...(queryTooling ? { tooling: (soql) => queryTooling(orgId, soql) } : {}),
    ...(queryRecords
      ? {
          records: async (soql) => {
            let cut = false;
            const rows = await queryRecords(orgId, soql, () => (cut = true));
            if (cut) throw new Error('The read was cut short');
            return rows;
          },
        }
      : {}),
    ...(describeFields
      ? { describe: (objectApiName) => describeFields(orgId, objectApiName) }
      : {}),
  };
}

/**
 * What the org that refused a row is asked about the refusal
 * (`refusingRules.ts`): its validation rules, the fields of the object as it
 * describes them, and the records it holds; and, of a value one of its lists
 * refused in a field it requires (`requiredLists.ts`), what the record's type
 * takes there.
 */

import type { Connection } from 'jsforce';
import { queryAll } from '../../../core/common/soqlQueryHelper.js';
import {
  parseRecordTypeInfos,
  type RecordTypeAvailability,
} from '../../../core/metadata/recordTypeAvailability.js';
import {
  readRecordTypePicklists,
  type RecordTypePicklists,
} from '../../../core/metadata/recordTypePicklists.js';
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
  /** The values of a picklist: those in use, or each with whether it is. */
  readonly picklistValues?: ReadonlyArray<
    string | { readonly value: string; readonly active?: boolean }
  > | null;
  /** The field whose value decides which of them a record may hold. */
  readonly controllerName?: string | null;
}

/** The reads of the org that refused; one left out answers nothing. */
export interface RefusalReads {
  /** Its Tooling API: the validation rules of an object, and the formula of one. */
  readonly tooling?: RowsQuery;
  /** Its records. Rejects rather than answer part of the rows. */
  readonly records?: RowsQuery;
  readonly describe?: (objectApiName: string) => Promise<readonly FieldOfARefusal[]>;
  /**
   * What a record type takes of each picklist of an object; without one, the
   * type the org gives a record of the user the run writes as that names none.
   */
  readonly recordTypePicklists?: (
    objectApiName: string,
    recordTypeId: string | undefined,
  ) => Promise<RecordTypePicklists>;
}

/** The type the org gives a record that names none, of the user its describe answers. */
export function defaultTypeOf(types: readonly RecordTypeAvailability[]): string {
  const given =
    types.find(({ defaultRecordTypeMapping }) => defaultRecordTypeMapping) ??
    types.find(({ master }) => master);
  if (!given) throw new Error('The describe of the object names no record type');
  return given.recordTypeId;
}

/** The reads a refusal asks of the org `conn` is open on. */
export function refusalReadsOf(
  conn: Pick<Connection, 'query' | 'queryMore' | 'tooling' | 'describe'> &
    Partial<Pick<Connection, 'request' | 'version'>>,
): RefusalReads {
  const { version } = conn;
  return {
    tooling: async (soql) => (await conn.tooling.query<Record<string, unknown>>(soql)).records,
    records: (soql) => queryAll<Record<string, unknown>>(conn, soql),
    describe: async (objectApiName) => (await conn.describe(objectApiName)).fields,
    ...(conn.request && version !== undefined
      ? {
          recordTypePicklists: async (objectApiName, recordTypeId) =>
            readRecordTypePicklists(
              { version, request: async (url) => conn.request!(url) },
              objectApiName,
              recordTypeId ??
                defaultTypeOf(
                  parseRecordTypeInfos((await conn.describe(objectApiName)).recordTypeInfos),
                ),
            ),
        }
      : {}),
  };
}

/** The same, of an org a Forge run reads through its own functions. */
export function refusalReadsIn(
  deps: Partial<
    Pick<
      ForgeExecutorDeps,
      'queryTooling' | 'queryRecords' | 'describeFields' | 'describeObject' | 'recordTypePicklists'
    >
  >,
  orgId: string,
): RefusalReads {
  const { queryTooling, queryRecords, describeFields, describeObject, recordTypePicklists } = deps;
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
    ...(recordTypePicklists
      ? {
          recordTypePicklists: async (objectApiName, recordTypeId) =>
            recordTypePicklists(
              orgId,
              objectApiName,
              recordTypeId ??
                defaultTypeOf((await describeObject?.(orgId, objectApiName))?.recordTypes ?? []),
            ),
        }
      : {}),
  };
}

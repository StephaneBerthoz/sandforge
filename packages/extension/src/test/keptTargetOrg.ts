/**
 * A source org read from rows, and a target that keeps what it is sent: a row
 * created is there to be read back, updated or refused by the next run.
 *
 * What a retry leaves out shows in what the target holds at the end, not in
 * what it was sent: a lookup never filled in sends nothing, and an order never
 * activated neither.
 *
 * It answers the reads a run makes of the target by id, and of the statuses
 * of an order or a contract; any other read of the target finds nothing. What
 * it lets through it asks the catalogue of the real describes about
 * (`realDescribes.ts`), once its own refusals are passed.
 *
 * Lives under `src/test/` with no `.test.ts` suffix: a helper, not a suite.
 */
import type { ForgeGraph, ForgeGraphEdge, ForgeGraphNode } from '@sandforge/shared';

import type {
  FieldInfo,
  ForgeExecutorDeps,
  InsertResult,
  UpdateResult,
} from '../modules/forge/ForgeExecutor.js';
import { selectRows, type FakeRow } from './fakeSoql.js';
import { namedIn, parseSoql } from './memorySoql.js';
import {
  asTheOrg,
  readRefusal,
  writeAsTheOrg,
  type RealDescribesOptions,
} from './realDescribes.js';

/** The id field every object has. */
export const idField: FieldInfo = {
  name: 'Id',
  queryable: true,
  createable: false,
  isReference: false,
};

/** A text field a run reads and writes. */
export function textField(name: string, more: Partial<FieldInfo> = {}): FieldInfo {
  return { name, queryable: true, createable: true, isReference: false, nillable: true, ...more };
}

/** A lookup a run reads and writes, which may be left empty unless told otherwise. */
export function lookupField(
  name: string,
  target: string,
  more: Partial<FieldInfo> = {},
): FieldInfo {
  return textField(name, { isReference: true, referenceTo: [target], ...more });
}

/** A node of a clone's graph. */
export function graphNode(objectApiName: string, level = 0): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 2,
    fieldCount: 3,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 2,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
  };
}

/** A relation of a clone's graph, from the parent to the child that names it. */
export function graphEdge(parent: string, child: string, required = false): ForgeGraphEdge {
  return {
    sourceObject: parent,
    targetObject: child,
    relationshipName: parent,
    type: 'lookup',
    required,
  };
}

/** A clone's graph. */
export function graphOf(nodes: ForgeGraphNode[], edges: ForgeGraphEdge[]): ForgeGraph {
  return { nodes, edges, totalRecords: 4, estimatedSizeMB: 0, estimatedDurationSeconds: 0 };
}

/** Why the target refuses a row, or nothing when it takes it. A thrown call is the test's own. */
export interface TargetRules {
  /** Of a row sent to be created. */
  insert?: (objectApiName: string, row: Record<string, unknown>) => string | undefined;
  /** Of a row sent to be updated, with what the target holds of it. */
  update?: (
    objectApiName: string,
    row: Record<string, unknown>,
    held: Readonly<Record<string, unknown>>,
  ) => string | undefined;
}

/** A write the target was sent. */
export interface SentCall {
  op: 'insert' | 'update';
  objectApiName: string;
  rows: Record<string, unknown>[];
}

const PREFIXES: Readonly<Record<string, string>> = {
  Account: '001',
  Contact: '003',
  Contract: '800',
  Order: '801',
  OrderItem: '802',
};

/** Who asks the catalogue, as the survey names it. */
const ASKED_BY = { fake: 'kept' };

/** The statuses the target gives an order and a contract. */
const STATUSES = [
  { ApiName: 'Draft', StatusCode: 'Draft' },
  { ApiName: 'Activated', StatusCode: 'Activated' },
  { ApiName: 'Shipped', StatusCode: 'Activated' },
];

/**
 * Such a pair of orgs, `src` and `tgt`.
 *
 * @param fields - The fields each object has, in both.
 * @param tables - The rows the source holds, per object.
 * @param rules - What the target refuses; changed between two runs, it lifts a refusal.
 * @param describes - What the target does with what a real one would refuse.
 */
export function keptTargetOrg(
  fields: Readonly<Record<string, FieldInfo[]>>,
  tables: Readonly<Record<string, FakeRow[]>>,
  rules: TargetRules = {},
  describes: RealDescribesOptions = {},
) {
  const target: Record<string, Record<string, unknown>[]> = {};
  const sent: SentCall[] = [];
  /** The statements asked of the target. */
  const asked: string[] = [];
  let created = 0;

  const rowsOf = (objectApiName: string): Record<string, unknown>[] =>
    (target[objectApiName] ??= []);
  /** What a real target refuses of a row the rules let through, when told to refuse. */
  const realRefusal = (
    objectApiName: string,
    kind: 'create' | 'update',
    row: Record<string, unknown>,
  ): string | undefined => {
    const refusal = writeAsTheOrg(objectApiName, kind, row, describes, ASKED_BY);
    return refusal && `${refusal.statusCode}: ${refusal.message}`;
  };
  const note = (op: SentCall['op'], objectApiName: string, rows: Record<string, unknown>[]) =>
    sent.push({ op, objectApiName, rows: rows.map((row) => ({ ...row })) });

  const deps = {
    describeFields: async (_org: string, objectApiName: string): Promise<FieldInfo[]> =>
      fields[objectApiName] ?? [idField],
    queryRecords: async (org: string, soql: string): Promise<Record<string, unknown>[]> => {
      if (org === 'src') {
        // A run of whole tables names no row: every one of the object's, in one page.
        const whole = /^SELECT .+ FROM (\w+)(?: ORDER BY Id)?$/.exec(soql)?.[1];
        return whole
          ? (tables[whole] ?? []).map((row) => ({ ...row }))
          : selectRows(tables, soql.replace(/ ORDER BY Id$/, ''));
      }
      asked.push(soql);
      if (/ FROM (Order|Contract)Status\b/.test(soql)) return STATUSES.map((row) => ({ ...row }));
      if (!/ WHERE Id IN \(/.test(soql)) return [];
      const refusal = asTheOrg(
        readRefusal(namedIn(parseSoql(soql)), describes.functions),
        describes,
        ASKED_BY,
      );
      if (refusal) throw refusal;
      return selectRows(target as Record<string, FakeRow[]>, soql);
    },
    insertRecords: async (
      _org: string,
      objectApiName: string,
      rows: Record<string, unknown>[],
    ): Promise<InsertResult[]> => {
      note('insert', objectApiName, rows);
      return rows.map((row) => {
        const refused =
          rules.insert?.(objectApiName, row) ?? realRefusal(objectApiName, 'create', row);
        if (refused !== undefined) return { id: '', success: false, errors: [refused] };
        const id = `${PREFIXES[objectApiName] ?? 'a00'}TGT${String(++created).padStart(9, '0')}AAA`;
        rowsOf(objectApiName).push({ Id: id, ...row });
        return { id, success: true, errors: [] };
      });
    },
    updateRecords: async (
      _org: string,
      objectApiName: string,
      rows: Record<string, unknown>[],
    ): Promise<UpdateResult[]> => {
      note('update', objectApiName, rows);
      return rows.map((row) => {
        const id = String(row['Id']);
        const held = rowsOf(objectApiName).find((one) => one['Id'] === id);
        const refused = held
          ? (rules.update?.(objectApiName, row, held) ?? realRefusal(objectApiName, 'update', row))
          : 'ENTITY_IS_DELETED: gone';
        if (!held || refused !== undefined) {
          return { id, success: false, errors: [refused ?? ''] };
        }
        Object.assign(held, row);
        return { id, success: true, errors: [] };
      });
    },
  } satisfies ForgeExecutorDeps;

  return { deps, rules, sent, asked, rowsOf };
}

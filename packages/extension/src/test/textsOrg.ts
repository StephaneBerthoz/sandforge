/**
 * An org held in memory for the tests of what is written in texts: each
 * object with its fields, its records and what hangs from it, answered by the
 * statements that read records by a lookup or by Id, page by page, and
 * written over by an update. A field no describe lists is refused, as an org
 * refuses it, and so is what the real org's describes refuse of a read or of
 * a write (`realDescribes.ts`).
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

import type { OrgSession } from '../modules/dataops/RecordRemoval.js';
import { parseSoql, selectFrom } from './memorySoql.js';
import { writeAsTheOrg } from './realDescribes.js';
import { readAsTheOrg } from './realReads.js';

/** How the refusals of the real org's describes name this org. */
const ASKED_BY = { fake: 'texts' };

type Row = Record<string, unknown>;

interface TextsField {
  name: string;
  type: string;
  [more: string]: unknown;
}

/** One object of the org. */
export interface TextsObject {
  fields: readonly TextsField[];
  rows: readonly Row[];
  updateable?: boolean;
  deletable?: boolean;
  /** Whether the list of the org's objects says people work with it. */
  worked?: boolean;
  /** The lookups that point at it. */
  children?: ReadonlyArray<{ childSObject: string; field: string; cascadeDelete?: boolean }>;
}

/** A text field the user may write, unless `more` says otherwise. */
export const textField = (name: string, type = 'textarea', more: Row = {}): TextsField => ({
  name,
  label: name,
  type,
  updateable: true,
  createable: true,
  nillable: true,
  ...more,
});

/** An Id field, or a lookup, no one writes over. */
export const lookupField = (name: string): TextsField =>
  textField(name, name === 'Id' ? 'id' : 'reference', { updateable: false });

/**
 * The org of `objects`. `refuses` is asked what it says of a row an update
 * sends it, nothing for one it takes; `most` holds the rows one answer gives.
 */
export function textsOrg(
  objects: Readonly<Record<string, TextsObject>>,
  {
    refuses = () => undefined,
    most = 2_000,
  }: { refuses?: (objectApiName: string, row: Row) => string | undefined; most?: number } = {},
) {
  const rows = new Map<string, Row[]>(
    Object.entries(objects).map(([name, object]) => [
      name,
      object.rows.map((r) => ({ IsDeleted: false, ...r })),
    ]),
  );
  const statements: string[] = [];
  const updates: Array<{ objectApiName: string; rows: Row[] }> = [];
  const deleted: Array<{ objectApiName: string; ids: string[] }> = [];
  const session: OrgSession = {
    describe: async (name) => {
      const object = objects[name];
      if (!object) throw new Error(`INVALID_TYPE: sObject type '${name}' is not supported.`);
      return {
        name,
        label: name,
        queryable: true,
        updateable: object.updateable ?? true,
        deletable: object.deletable ?? true,
        fields: object.fields.map((field) => ({ label: field.name, ...field })),
        childRelationships: (object.children ?? []).map((child) => ({
          cascadeDelete: false,
          ...child,
        })),
      };
    },
    describeGlobal: async () => ({
      sobjects: Object.entries(objects).map(([name, { worked = true }]) => ({
        name,
        label: name,
        queryable: true,
        createable: worked,
        layoutable: worked,
      })),
    }),
    query: async (soql) => {
      statements.push(soql);
      const statement = parseSoql(soql);
      const { object: name, columns } = statement;
      const object = objects[name];
      if (!object) throw new Error(`INVALID_TYPE: sObject type '${name}' is not supported.`);
      const known = new Set(object.fields.map((field) => field.name));
      const named = [
        ...(columns ?? []),
        ...statement.filters,
        ...statement.orderBy.map(({ field }) => field),
      ].filter((field) => field !== 'IsDeleted');
      const missing = named.find((field) => !known.has(field));
      if (missing) throw new Error(`INVALID_FIELD: No such column '${missing}' on '${name}'.`);
      const refused = readAsTheOrg(soql, {}, ASKED_BY);
      if (refused) throw refused;
      const found = selectFrom(rows.get(name) ?? [], statement);
      return {
        totalSize: found.length,
        records: (columns ? found.slice(0, most) : []).map((row) =>
          Object.fromEntries((columns ?? []).map((column) => [column, row[column] ?? null])),
        ),
      };
    },
    update: async (objectApiName, sent) => {
      updates.push({ objectApiName, rows: sent.map((row) => ({ ...row })) });
      return sent.map((row) => {
        const refused = writeAsTheOrg(objectApiName, 'update', row, {}, ASKED_BY);
        if (refused) return { success: false, errors: [refused] };
        const why = refuses(objectApiName, row);
        if (why !== undefined) {
          return { success: false, errors: [{ statusCode: 'UNKNOWN_EXCEPTION', message: why }] };
        }
        const held = rows.get(objectApiName)?.find(({ Id }) => Id === row.Id);
        if (held) Object.assign(held, row);
        return { success: true, id: row.Id };
      });
    },
    destroy: async (objectApiName, ids) => {
      deleted.push({ objectApiName, ids: [...ids] });
      const left = (rows.get(objectApiName) ?? []).filter(({ Id }) => !ids.includes(String(Id)));
      rows.set(objectApiName, left);
      return ids.map((id) => ({ success: true, id }));
    },
  };
  return {
    ...session,
    /** The records as the org holds them now. */
    rowsOf: (name: string): Row[] => rows.get(name) ?? [],
    statements,
    updates,
    deleted,
  };
}

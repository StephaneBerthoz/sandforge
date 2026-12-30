/**
 * An org in memory a verification reads a run back from: rows by object,
 * answered to the statements it sends as the real org's describes let them be
 * read (`readAsTheOrg`), feed items counted by type among them.
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

import type { VerifiedOrg } from '../modules/forge/RunVerifier.js';
import { parseSoql, selectFrom, type SoqlRow } from './memorySoql.js';
import { readAsTheOrg } from './realReads.js';

/** A field as a describe answers it. */
export interface ReadBackField {
  readonly name: string;
  readonly type: string;
  readonly createable?: boolean;
  readonly updateable?: boolean;
  readonly referenceTo?: readonly string[];
}

/** A lookup a write may set. */
export const lookup = (name: string, ...referenceTo: string[]): ReadBackField => ({
  name,
  type: 'reference',
  createable: true,
  updateable: true,
  referenceTo,
});

/** What the org holds, and what it answers besides. */
export interface ReadBackOrgHolds {
  /** The rows of each object; a row with `IsDeleted` is in the recycle bin. */
  readonly tables: Readonly<Record<string, readonly SoqlRow[]>>;
  /** The lookups of each object its describe answers. */
  readonly lookups?: Readonly<Record<string, readonly ReadBackField[]>>;
  /** Statements the org refuses, each in its words. */
  readonly refuses?: (soql: string) => string | undefined;
}

const GROUPED = /^SELECT (\w+), COUNT\(Id\) (\w+) FROM (\w+) WHERE (.+) GROUP BY (\w+)$/;

/** The org, and the statements it was sent. */
export function readBackOrg(holds: ReadBackOrgHolds): VerifiedOrg & { asked: string[] } {
  const asked: string[] = [];
  const answer = (soql: string, all: boolean): { totalSize: number; records: SoqlRow[] } => {
    asked.push(soql);
    const words = holds.refuses?.(soql);
    if (words !== undefined) throw new Error(words);
    const refused = readAsTheOrg(soql, {}, { fake: 'soql' });
    if (refused) throw refused;
    const grouped = GROUPED.exec(soql);
    const statement = parseSoql(
      grouped ? `SELECT Id FROM ${grouped[3]} WHERE ${grouped[4]}` : soql,
    );
    const rows = holds.tables[statement.object];
    if (!rows)
      throw new Error(`INVALID_TYPE: sObject type '${statement.object}' is not supported.`);
    const selected = selectFrom(
      rows
        .map((row) => ({ IsDeleted: false, ...row }) as SoqlRow)
        .filter((row) => all || row['IsDeleted'] !== true),
      statement,
    );
    if (grouped) {
      const [, field, alias] = grouped;
      const counts = new Map<unknown, number>();
      for (const row of selected) counts.set(row[field], (counts.get(row[field]) ?? 0) + 1);
      const records = [...counts].map(([value, count]) => ({ [field]: value, [alias]: count }));
      return { totalSize: records.length, records };
    }
    if (statement.columns === null) return { totalSize: selected.length, records: [] };
    const records = selected.map((row) => {
      const picked: Record<string, unknown> = {};
      for (const column of statement.columns ?? []) {
        const [parent, field] = column.split('.');
        if (field === undefined) picked[column] = row[column] ?? null;
        else {
          const held = (picked[parent] ??= {}) as Record<string, unknown>;
          held[field] = (row[parent] as SoqlRow | undefined)?.[field] ?? null;
        }
      }
      return picked;
    });
    return { totalSize: records.length, records };
  };
  return {
    asked,
    query: (soql) => Promise.resolve().then(() => answer(soql, false)),
    queryAll: (soql) => Promise.resolve().then(() => answer(soql, true)),
    describe: (name) =>
      Promise.resolve({
        name,
        label: name,
        fields: [
          { name: 'Id', label: 'Id', type: 'id' },
          { name: 'CreatedById', label: 'Created By ID', type: 'reference', referenceTo: ['User'] },
          ...(holds.lookups?.[name] ?? []).map((field) => ({ label: field.name, ...field })),
        ],
      }),
  };
}

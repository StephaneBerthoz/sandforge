/**
 * The target record each dataset record matches on its identity keys: what a
 * reload, or a load that links by keys, reuses instead of writing again.
 */

import { assertSoqlIdentifier, sanitizeSoqlValue } from '../../core/common/soqlValidator.js';

/** What {@link findByKeys} reads of the target. */
export interface KeyedLookupReads {
  query(soql: string): Promise<Array<Record<string, unknown>>>;
}

/** A record as the lookup asks about it: its referenceId and the values it writes. */
export interface KeyedRecord {
  referenceId: string;
  fields: Record<string, unknown>;
}

/** Records one statement names at most. */
const CLAUSES_PER_STATEMENT = 100;

/** Quote a scalar dataset value for SOQL. */
function literalOf(value: unknown): string {
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  return `'${sanitizeSoqlValue(String(value))}'`;
}

/** A tuple of key values as one string. */
function tupleOf(values: readonly unknown[]): string {
  return JSON.stringify(values.map((v) => (v === undefined ? null : v)));
}

/** Whether a field of a record holds no value. */
function leftEmpty(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}

/**
 * The target record each of `records` matches on every one of `keyFields`,
 * by referenceId; a record leaving a key field empty is not looked up.
 *
 * Each target record goes to one dataset record at most, and never to one
 * when `mapping` gives it to a record already: two records of the dataset
 * under one key — two accounts of the same name — take two records of the
 * target, the one an earlier load wrote for each first (`earlier`), then in
 * referenceId and Id order; those the target holds fewer of go in. Matched
 * on one, the second account was purged, both their contacts went under the
 * first, and the one kept was no longer named as the load's.
 */
export async function findByKeys(
  reads: KeyedLookupReads,
  objectApiName: string,
  keyFields: readonly string[],
  records: readonly KeyedRecord[],
  mapping: ReadonlyMap<string, string>,
  earlier: ReadonlyMap<string, string> = new Map(),
): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const keyed = records.filter((r) => keyFields.every((f) => !leftEmpty(r.fields[f])));
  if (keyed.length === 0) return found;
  const select =
    `SELECT ${['Id', ...keyFields].map(assertSoqlIdentifier).join(', ')} ` +
    `FROM ${assertSoqlIdentifier(objectApiName)} WHERE `;
  const taken = new Set([...mapping.values()].map((id) => id.slice(0, 15)));
  const rowsByTuple = new Map<string, string[]>();
  for (let i = 0; i < keyed.length; i += CLAUSES_PER_STATEMENT) {
    const where = keyed
      .slice(i, i + CLAUSES_PER_STATEMENT)
      .map(
        (r) =>
          `(${keyFields.map((f) => `${assertSoqlIdentifier(f)} = ${literalOf(r.fields[f])}`).join(' AND ')})`,
      )
      .join(' OR ');
    for (const row of await reads.query(`${select}${where}`)) {
      if (typeof row.Id !== 'string' || taken.has(row.Id.slice(0, 15))) continue;
      const tuple = tupleOf(keyFields.map((f) => row[f]));
      rowsByTuple.set(tuple, [...(rowsByTuple.get(tuple) ?? []), row.Id]);
    }
  }
  const recordsByTuple = new Map<string, KeyedRecord[]>();
  for (const record of keyed) {
    const tuple = tupleOf(keyFields.map((f) => record.fields[f]));
    recordsByTuple.set(tuple, [...(recordsByTuple.get(tuple) ?? []), record]);
  }
  for (const [tuple, sharing] of recordsByTuple) {
    const rows = [...new Set(rowsByTuple.get(tuple) ?? [])].sort();
    const left = [...sharing].sort((a, b) => (a.referenceId < b.referenceId ? -1 : 1));
    // The record an earlier load wrote for a record of the dataset goes back to it.
    for (const record of [...left]) {
      const was = earlier.get(record.referenceId)?.slice(0, 15);
      const at = was === undefined ? -1 : rows.findIndex((id) => id.slice(0, 15) === was);
      if (at < 0) continue;
      found.set(record.referenceId, rows[at]);
      rows.splice(at, 1);
      left.splice(left.indexOf(record), 1);
    }
    left.forEach((record, i) => {
      if (i < rows.length) found.set(record.referenceId, rows[i]);
    });
  }
  return found;
}

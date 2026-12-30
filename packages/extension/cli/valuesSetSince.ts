/**
 * The lines of a run's result about what someone set in its records while it
 * went on: values the run was to write once the records were in, and left.
 */
import type { ForgeLookupsOwed } from '@sandforge/shared';
import { recordsOwing } from '../src/modules/forge/stages/lookupsOwed.js';

/** A field, and how many records it is of, the first named. */
export const fieldOnRecords = (field: ForgeLookupsOwed): string =>
  `${field.objectApiName}.${field.field} on ${String(field.count)} record(s): ${recordsOwing(field)}`;

/** A line a field someone set since: it stays as that person set it. */
export function valuesSetSinceLines(values: readonly ForgeLookupsOwed[] = []): string[] {
  return values.map(
    (field) =>
      `set to another value since the run wrote the record, and left as it is: ${fieldOnRecords(field)}`,
  );
}

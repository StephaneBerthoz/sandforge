/**
 * The lookups a clone of Seed stopped before its end leaves its second pass
 * to fill, by field, for its results to name. They counted them without
 * saying which they were.
 */

import type { CloneSecondPass } from '@sandforge/shared';

/** The lookups of `owed` by object and field, with how many records lack each; absent when none. */
export function leftEmptyByField(
  owed: ReadonlyArray<{ objectApiName: string; fieldName: string }>,
): Pick<CloneSecondPass, 'leftEmpty'> {
  const byField = new Map<string, { objectApiName: string; field: string; records: number }>();
  for (const { objectApiName, fieldName: field } of owed) {
    const known = byField.get(`${objectApiName}.${field}`);
    if (known) known.records++;
    else byField.set(`${objectApiName}.${field}`, { objectApiName, field, records: 1 });
  }
  return byField.size > 0 ? { leftEmpty: [...byField.values()] } : {};
}

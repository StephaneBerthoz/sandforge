/**
 * The picklist values a load did not write as its dataset holds them, a line
 * per field: its report lists them record by record, and the person who reads
 * it asks which field, how many records, and what stands there now.
 */

import type {
  FrozenPicklistAdjustment,
  FrozenPicklistValuesRewritten,
} from '../types/frozen.types.js';

/**
 * Count `adjustments` by field, by what refused the value and by what was
 * written instead, in the order each was first met. No value of the dataset is
 * in the answer: one may be a person's.
 */
export function picklistValuesRewritten(
  adjustments: readonly FrozenPicklistAdjustment[],
): FrozenPicklistValuesRewritten[] {
  const lines = new Map<string, FrozenPicklistValuesRewritten>();
  for (const { objectApiName, field, scope, rule } of adjustments) {
    const replacedWith = rule.action === 'replace' ? rule.value : undefined;
    const key = JSON.stringify([objectApiName, field, scope, replacedWith]);
    const line = lines.get(key);
    if (line) line.records += 1;
    else
      lines.set(key, {
        objectApiName,
        field,
        scope,
        records: 1,
        ...(replacedWith !== undefined ? { replacedWith } : {}),
      });
  }
  return [...lines.values()];
}

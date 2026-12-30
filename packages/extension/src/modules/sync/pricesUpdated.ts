/**
 * The target's record each price a write is to update, by its id.
 *
 * It tells what the row does not: an update names no product, which the
 * target takes only as a price is created, and a change event names the
 * fields that changed alone. The amount of a price that uses the standard
 * one hangs on both (`core/common/standardPriceAmounts.ts`).
 */

import { PRICEBOOK_ENTRY_OBJECT, type SyncObjectConfig } from '@sandforge/shared';
import type { SoqlQuery } from '../../core/common/platformRecords.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { stoodUnder } from './createOnlyKept.js';
import { keyPartOf } from './syncMatchKeys.js';
import { keyBatches } from './SyncSimulation.js';
import type { TargetWriteFields } from './targetWriteFields.js';

type Row = Readonly<Record<string, unknown>>;

/**
 * Finds the record of each price it is given: the one of its `Id`, or, of an
 * upsert on an External ID, the one that holds its key. One the target holds
 * none under, or two, is told nothing of.
 *
 * @param target - What the target takes of its prices; a key it says no type of finds none.
 * @param query - Asks the target; absent, a key finds none.
 * @param found - The record a simulation found of a price matched on fields,
 *   which the run writes by its `Id`.
 */
export function pricesUpdatedBy(
  config: Pick<SyncObjectConfig, 'operation' | 'externalIdField'>,
  target: Pick<TargetWriteFields, 'fields'> | null | undefined,
  query: SoqlQuery | undefined,
  found?: ReadonlyMap<object, string>,
): (prices: readonly Row[]) => Promise<ReadonlyMap<object, string>> {
  return async (prices) => {
    const ids = new Map<object, string>();
    const byKey = new Map<string, { literal: string; prices: Row[] }>();
    const field = config.operation === 'upsert' ? config.externalIdField : undefined;
    const key = target && field && field !== 'Id' ? stoodUnder(target, field) : undefined;
    for (const price of prices) {
      const id = price['Id'] ?? found?.get(price);
      if (typeof id === 'string') ids.set(price, id);
      const part = key && !ids.has(price) ? keyPartOf(key.kind, price[key.name]) : null;
      if (part === null) continue;
      const same = byKey.get(part.compared);
      if (same) same.prices.push(price);
      else byKey.set(part.compared, { literal: part.literal, prices: [price] });
    }
    if (!key || !query) return ids;
    const name = assertSoqlIdentifier(key.name);
    const held = new Map<string, string | undefined>();
    for (const batch of keyBatches([...byKey.values()].map(({ literal }) => literal))) {
      const rows = await query(
        `SELECT Id, ${name} FROM ${PRICEBOOK_ENTRY_OBJECT} WHERE ${name} IN (${batch.join(', ')})`,
      );
      for (const row of rows) {
        const compared = keyPartOf(key.kind, row[key.name])?.compared;
        if (compared === undefined || typeof row['Id'] !== 'string') continue;
        held.set(compared, held.has(compared) ? undefined : row['Id']);
      }
    }
    for (const [compared, { prices: updates }] of byKey) {
      const id = held.get(compared);
      if (id !== undefined) for (const price of updates) ids.set(price, id);
    }
    return ids;
  };
}

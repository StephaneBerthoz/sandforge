import { PricesOfTheRun } from '../../core/common/orderLineListPrices.js';
import type { LoadCreatedRecords } from './types.js';

/**
 * The keys of the records a load created, per object, in the order it wrote
 * them: what removing the load takes. A record it linked or reused is never
 * among them.
 */
export class CreatedKeys {
  private readonly byObject = new Map<string, string[]>();
  /** Objects whose records the load sent audit dates for: see `readWrittenBetween`. */
  private readonly auditDated = new Set<string>();
  /** The prices among them, which its orders' lines take their list price by. */
  readonly prices = new PricesOfTheRun();

  /**
   * Note a record the load created.
   *
   * @param auditDates - Whether its insert carried a creation or modification
   *   date: the target then dates the record by that one, not by the load.
   */
  add(objectApiName: string, key: string, auditDates = false): void {
    const keys = this.byObject.get(objectApiName) ?? [];
    keys.push(key);
    this.byObject.set(objectApiName, keys);
    if (auditDates) this.auditDated.add(objectApiName);
  }

  /** The keys of the object's records the load created. */
  keysOf(objectApiName: string): readonly string[] {
    return this.byObject.get(objectApiName) ?? [];
  }

  /** Tells the records of the object the load created by their ids in the target, as `mapping` has them. */
  createdIn(objectApiName: string, mapping: ReadonlyMap<string, string>): (id: string) => boolean {
    const ids = new Set(this.keysOf(objectApiName).map((key) => mapping.get(key)));
    return (id) => ids.has(id);
  }

  /** Whether the load sent audit dates for some record of the object. */
  sentAuditDates(objectApiName: string): boolean {
    return this.auditDated.has(objectApiName);
  }

  /**
   * As the mapping keeps them: the ones `carried` from the loads before this
   * one — records they created that this load reuses — then the ones this
   * load wrote, one entry per object.
   */
  list(carried: readonly LoadCreatedRecords[] = []): LoadCreatedRecords[] {
    const merged = new Map<string, string[]>();
    const append = (objectApiName: string, keys: readonly string[]): void => {
      merged.set(objectApiName, [...(merged.get(objectApiName) ?? []), ...keys]);
    };
    for (const { objectApiName, referenceIds } of carried) append(objectApiName, referenceIds);
    for (const [objectApiName, keys] of this.byObject) append(objectApiName, keys);
    return [...merged].map(([objectApiName, referenceIds]) => ({ objectApiName, referenceIds }));
  }
}

/**
 * Of the copies of a clone that hold their source's own value in a picklist
 * the target requires, those the run left so.
 *
 * Such a picklist is not emptied: every record of a record type takes one
 * value of the target's list (`stages/requiredPicklists.ts`), which some of
 * them held already in the source. One copy alone says nothing of which it
 * is; all of them do, once read. Taken one by one, each value kept passed for
 * the run's, and a clone whose every copy kept its own was verified clean.
 */

import { isFilledValue } from '../dataops/personalDataFields.js';
import { sameValue } from '../dataops/restoreDiff.js';

/** The copies that hold one value where the run writes one for all. */
interface Holding {
  copies: number;
  /** Those whose source held another. */
  changed: number;
  /** Those whose source held it too, the first of them by id. */
  kept: number;
  keptIds: string[];
}

/** The copies of a field left with their source's value: how many, and the first of them. */
export interface PicklistLeft {
  records: number;
  ids: string[];
}

export class RequiredPicklistsKept {
  /** By field and by what its value depends on, the copies by the value they hold. */
  private readonly held = new Map<string, Map<string, Map<string, Holding>>>();

  /** @param idsShown - The most copies of one value named by their id. */
  constructor(private readonly idsShown: number) {}

  /**
   * Note what a copy holds in a required picklist.
   *
   * @param among - What the run's value depends on: the record's type, and
   *   the value of the field that controls this one.
   * @param read - The source's value.
   * @param now - The copy's.
   */
  take(field: string, among: readonly unknown[], id: string, read: unknown, now: unknown): void {
    if (!isFilledValue(now)) return;
    const groups = this.held.get(field) ?? new Map<string, Map<string, Holding>>();
    this.held.set(field, groups);
    const key = JSON.stringify(among.map((value) => value ?? null));
    const values = groups.get(key) ?? new Map<string, Holding>();
    groups.set(key, values);
    const holding = values.get(String(now)) ?? { copies: 0, changed: 0, kept: 0, keptIds: [] };
    values.set(String(now), holding);
    holding.copies += 1;
    if (sameValue(read, now)) {
      holding.kept += 1;
      if (holding.keptIds.length < this.idsShown) holding.keptIds.push(id);
    } else if (isFilledValue(read)) {
      holding.changed += 1;
    }
  }

  /** The copies of `field` the run left with their source's value, once every copy is noted. */
  leftIn(field: string): PicklistLeft {
    const left: PicklistLeft = { records: 0, ids: [] };
    for (const values of this.held.get(field)?.values() ?? []) {
      const written = writtenAmong(values);
      for (const [value, { kept, keptIds }] of values) {
        if (value === written) continue;
        left.records += kept;
        left.ids.push(...keptIds.slice(0, this.idsShown - left.ids.length));
      }
    }
    return left;
  }
}

/**
 * The one value the run wrote on copies that hold `values`: the most common,
 * as someone may have changed a few since, and of two as common the one more
 * copies took in place of their source's. None when they keep several and no
 * copy holds another than its source's: the run wrote on none of them.
 */
function writtenAmong(values: ReadonlyMap<string, Holding>): string | undefined {
  const all = [...values];
  if (all.length > 1 && all.every(([, { changed }]) => changed === 0)) return undefined;
  all.sort(([, a], [, b]) => b.copies - a.copies || b.changed - a.changed);
  return all[0]?.[0];
}

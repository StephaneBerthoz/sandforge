/**
 * When the rows of one write were saved, and which records each hangs from:
 * what tells a date the org gave a record for a row under it from the date of
 * an edit made by hand while the write was going.
 *
 * Both are dated by the user the run writes as, and the org says no more of
 * either. But it dates a record for a row in the save of that row: a date no
 * row under the record was saved at is an edit, whoever's. The rows are told
 * apart by record, as those of a job of ten minutes were saved all along it.
 *
 * Records by the first fifteen characters of their ids, and dates.
 */

import { keyOf } from './changedAtResume.js';
import { SAME_SAVE_MS } from './sweepTies.js';

export class WriteSaves {
  /** The records each one hangs from, by key. */
  private readonly above = new Map<string, Set<string>>();
  /** When each row of the write was saved, in milliseconds. */
  private readonly saves = new Map<string, number[]>();
  /** When the rows under each record were saved, told from the two above. */
  private under: Map<string, Set<number>> | undefined;

  /** `id` hangs from the record `from`, or did before the write. */
  hangs(id: string, from: string): void {
    this.under = undefined;
    this.above.set(keyOf(id), (this.above.get(keyOf(id)) ?? new Set()).add(keyOf(from)));
  }

  /** The write saved its row `id` at `at`, a date of the org; what is no date is left out. */
  saved(id: string, at: unknown): void {
    const ms = typeof at === 'string' ? Date.parse(at) : Number.NaN;
    if (!Number.isFinite(ms)) return;
    this.under = undefined;
    this.saves.set(keyOf(id), [...(this.saves.get(keyOf(id)) ?? []), ms]);
  }

  /** Whether the org dated the record `id` at `at` for a row under it, saved within {@link SAME_SAVE_MS} of it. */
  explain(id: string, at: string): boolean {
    const dated = Date.parse(at);
    this.under ??= this.savesUnder();
    for (const saved of this.under.get(keyOf(id)) ?? []) {
      if (Math.abs(dated - saved) <= SAME_SAVE_MS) return true;
    }
    return false;
  }

  private savesUnder(): Map<string, Set<number>> {
    const under = new Map<string, Set<number>>();
    for (const [row, saves] of this.saves) {
      const reached = new Set([row]);
      for (const below of reached) {
        for (const from of this.above.get(below) ?? []) {
          if (reached.has(from)) continue;
          reached.add(from);
          const dates = under.get(from) ?? new Set();
          for (const at of saves) dates.add(at);
          under.set(from, dates);
        }
      }
    }
    return under;
  }
}

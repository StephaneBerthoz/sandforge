import type { SyncRestoreOutcome } from '../sync/SyncRunRestore.js';

import { RecordKeySet } from './spooledRunRecords.js';

/**
 * Of the records a pass gave back but for a value the org refused, which
 * value each is without, and the org's words for it. The reasons kept of an
 * object are of all its records: read for one of them, the first was said of
 * every other, which was then named refused on a field the org had taken.
 */

/** What a rewind says of a value of its checkpoint the org refused. */
export const CHECKPOINT_VALUE_NOT_TAKEN = "the checkpoint's value is no longer taken";

/**
 * Different words kept of one object: the org may name in them the record or
 * the value it refused, and each makes a line of the result. Past them, a
 * record is said in those of the first refused on the same fields.
 */
export const WORDS_KEPT = 20;

/** What is kept of one object's records. */
interface OfAnObject {
  /** Each record, its flags the place of its words among {@link words}, plus one. */
  readonly records: RecordKeySet;
  readonly words: string[];
  /** The place of the first words said of each set of fields. */
  readonly firstOf: Map<string, number>;
  /** Each refusal by itself, as the reasons of the object say it. */
  readonly lines: Set<string>;
}

export class RefusedValues {
  private readonly objects = new Map<string, OfAnObject>();

  /**
   * @param worded - Puts the words of a restore, which speak of a run, in
   *   those of what gives the records back.
   */
  constructor(private readonly worded: (words: string) => string) {}

  /** Keep what a restore says of the records it left without a value (`SyncRestoreOutcome.without`). */
  add(objectApiName: string, without: SyncRestoreOutcome['without']): void {
    for (const [id, { fields, words: refusals }] of without ?? []) {
      let kept = this.objects.get(objectApiName);
      if (!kept) {
        kept = { records: new RecordKeySet(), words: [], firstOf: new Map(), lines: new Set() };
        this.objects.set(objectApiName, kept);
      }
      if (kept.records.has(id)) continue;
      const lines = refusals.map(this.worded);
      const words = lines.join('; ');
      const key = [...fields].sort().join();
      let place = kept.words.indexOf(words);
      if (place < 0) {
        const first = kept.firstOf.get(key);
        if (first !== undefined && kept.words.length >= WORDS_KEPT) place = first;
        else {
          place = kept.words.push(words) - 1;
          for (const line of lines) kept.lines.add(line);
        }
      }
      if (!kept.firstOf.has(key)) kept.firstOf.set(key, place);
      kept.records.add(id, place + 1);
    }
  }

  /** The org's words for the values `id`'s record is without; nothing for one given back whole, or not at all. */
  wordsOf(objectApiName: string, id: string): string | undefined {
    const kept = this.objects.get(objectApiName);
    return kept?.words[kept.records.flagsOf(id) - 1];
  }

  /**
   * Of `reasons`, those said of an object as a whole, the ones that may be of
   * a record the org refused whole: all of them when none is left.
   */
  ofWholeRecords(objectApiName: string, reasons: readonly string[]): readonly string[] {
    const lines = this.objects.get(objectApiName)?.lines;
    const others = lines ? reasons.filter((reason) => !lines.has(reason)) : reasons;
    return others.length > 0 ? others : reasons;
  }
}

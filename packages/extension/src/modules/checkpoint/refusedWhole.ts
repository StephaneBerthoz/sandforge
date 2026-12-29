/**
 * Of the records a pass left because the org refused them whole — their
 * values, their delete, their undelete, or making them again —, what it said
 * of each. The reasons kept of an object are of all its records: read for one
 * of them, the first was said of every other, and a person went to correct on
 * a record what the org had refused another for.
 */

import { WORDS_KEPT } from './refusedValues.js';
import { RecordKeySet } from './spooledRunRecords.js';

/** The code the org gives a refusal, where its words hold one. */
const CODE = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+(?=:)/;

/** What is kept of one object's records, of one kind of write. */
interface OfAnObject {
  /** Each record, its flags the place of its words among {@link words}, plus one. */
  readonly records: RecordKeySet;
  readonly words: string[];
  /** The place of the first words said under each code. */
  readonly firstOf: Map<string, number>;
}

export class RefusedWhole<Write extends string> {
  private readonly objects = new Map<string, OfAnObject>();

  /** @param worded - Puts the words of a removal, which speak of a run, in those of what reads them. */
  constructor(private readonly worded: (words: string) => string) {}

  private at(write: Write, objectApiName: string): string {
    return `${write} ${objectApiName}`;
  }

  /**
   * Keep why the org refused `id`'s record this `write`, the first words said
   * of it standing. Past {@link WORDS_KEPT} different ones of an object, which
   * the org writes when its words name the record, a record is said in the
   * first said under the same code.
   */
  add(write: Write, objectApiName: string, id: string, reason: string): void {
    const at = this.at(write, objectApiName);
    let kept = this.objects.get(at);
    if (!kept) {
      kept = { records: new RecordKeySet(), words: [], firstOf: new Map() };
      this.objects.set(at, kept);
    }
    if (kept.records.has(id)) return;
    const words = this.worded(reason);
    const code = CODE.exec(words)?.[0] ?? '';
    let place = kept.words.indexOf(words);
    if (place < 0) {
      const first = kept.firstOf.get(code);
      place =
        first !== undefined && kept.words.length >= WORDS_KEPT ? first : kept.words.push(words) - 1;
    }
    if (!kept.firstOf.has(code)) kept.firstOf.set(code, place);
    kept.records.add(id, place + 1);
  }

  /** What the org said of `id`'s record; nothing for one it did not refuse this write whole. */
  wordsOf(write: Write, objectApiName: string, id: string): string | undefined {
    const kept = this.objects.get(this.at(write, objectApiName));
    return kept?.words[kept.records.flagsOf(id) - 1];
  }
}

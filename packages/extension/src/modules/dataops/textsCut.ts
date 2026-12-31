/**
 * The texts a run cut to the length their field takes once the personal data
 * they held was replaced: a made-up address or a token can be longer than what
 * it stands for, the field another org has for it shorter than the one it was
 * read from, and an org refuses a record one of whose texts is too long. What
 * stood at the end of the text went, a sentence, an amount, and nothing said so.
 *
 * Counted by object and field as the rows are read, for a clone, a Sync, an
 * Autopilot run, a replay, a masking in place, an erasure and a frozen
 * dataset. Counts and names of fields: no text.
 */

import type { FrozenValuesNotKept, TextsCut } from '@sandforge/shared';

/** The texts of a run that lost their end, counted as its rows are read. */
export class TextsCutShort {
  private readonly cut = new Map<string, Map<string, number>>();

  /**
   * What notes the texts of an object that lost their end, by the field.
   *
   * @param rename - Source to target field names: a text is counted under its source name.
   */
  of(
    objectApiName: string,
    rename: Readonly<Record<string, string>> = {},
  ): (field: string) => void {
    const sourceOf = new Map(Object.entries(rename).map(([source, target]) => [target, source]));
    return (field) => {
      const cut = this.cut.get(objectApiName) ?? new Map<string, number>();
      this.cut.set(objectApiName, cut);
      const name = sourceOf.get(field) ?? field;
      cut.set(name, (cut.get(name) ?? 0) + 1);
    };
  }

  /** What the run's result says of them: nothing when none was cut. */
  report(): { textsCut?: TextsCut } {
    if (this.cut.size === 0) return {};
    return {
      textsCut: Object.fromEntries(
        [...this.cut].map(([objectApiName, fields]) => [
          objectApiName,
          Object.fromEntries([...fields].sort(([a], [b]) => a.localeCompare(b))),
        ]),
      ),
    };
  }
}

/** What the manifest of a frozen dataset says of them, by `Object.Field`: nothing when none was cut. */
export function textsCutCoverage(cut: TextsCutShort): { textsCut?: FrozenValuesNotKept[] } {
  const { textsCut } = cut.report();
  if (!textsCut) return {};
  return {
    textsCut: Object.entries(textsCut).flatMap(([object, fields]) =>
      Object.entries(fields).map(([field, values]) => ({ field: `${object}.${field}`, values })),
    ),
  };
}

/** Each field as a line names it: `Object.Field (n record(s))`. */
export const textsCutNamed = (textsCut: TextsCut | undefined): string[] =>
  Object.entries(textsCut ?? {}).flatMap(([object, fields]) =>
    Object.entries(fields).map(([field, records]) => `${object}.${field} (${records} record(s))`),
  );

/**
 * The line of a run's results that names the texts it cut, with the records of
 * each, and why.
 *
 * @param ahead - A dry run, a preview or a plan says what it would write.
 */
export function textsCutLines(textsCut: TextsCut | undefined, ahead: boolean): string[] {
  const named = textsCutNamed(textsCut);
  if (named.length === 0) return [];
  return [
    `text ${ahead ? 'that would be cut' : 'cut'} to the length of its field, its end left out: ` +
      `${named.join(', ')}: an org refuses a longer one, and a made-up address or number can be ` +
      'longer than the one it replaces; --json counts them under textsCut',
  ];
}

/**
 * The texts cut of the records a masking or an erasure is writing back, kept
 * until the org has answered for each: one it refuses keeps its text whole.
 */
export class TextsCutOfRecords {
  private readonly of = new Map<string, Set<string>>();

  /** Forget those of a record read again. */
  reading(id: string): void {
    this.of.delete(id);
  }

  note(id: string, field: string): void {
    const fields = this.of.get(id) ?? new Set<string>();
    this.of.set(id, fields.add(field));
  }

  /** Those of a record the org has answered for, which are then forgotten. */
  answered(id: string): string[] {
    const fields = [...(this.of.get(id) ?? [])];
    this.of.delete(id);
    return fields;
  }
}

/** Of an object a masking wrote, the texts cut in the records the org took, by field. */
export interface CutTally {
  textsCut?: Record<string, number>;
}

/** Count those of an update the org has answered, the records it took alone. */
export function noteTextsCut(
  tally: CutTally,
  cut: TextsCutOfRecords,
  sent: ReadonlyArray<Readonly<Record<string, unknown>>>,
  answers: ReadonlyArray<{ success: boolean }>,
): void {
  answers.forEach(({ success }, at) => {
    for (const field of cut.answered(String(sent[at]?.Id))) {
      if (!success) continue;
      const counts = (tally.textsCut ??= {});
      counts[field] = (counts[field] ?? 0) + 1;
    }
  });
}

/** Of a masking, the texts it cut to the length of their field, in one sentence. */
export function textsCutSentence(
  tallies: ReadonlyArray<CutTally & { objectApiName: string }>,
): string {
  const named = textsCutNamed(
    Object.fromEntries(
      tallies.map(({ objectApiName, textsCut = {} }) => [objectApiName, textsCut]),
    ),
  );
  return named.length === 0
    ? ''
    : ` Cut to the length of their field, their end left out: ${named.join(', ')}. An org refuses ` +
        'a longer text, and a made-up address or number can be longer than the one it replaces.';
}

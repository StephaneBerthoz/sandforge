/**
 * What a run in the mode `everything` reads the texts of a record for of the
 * record itself: the values its other fields held, each with what the run
 * wrote there, and the one-line texts read for them (`redactShortText`).
 *
 * One reading for every run that anonymizes a record field by field, a Forge
 * clone and an Autopilot run: which values a text of one line is read for, and
 * which it is not, is decided here alone.
 */

import type { ForgeAnonymizationCategory } from '@sandforge/shared';

import { composedNameOf } from './composedName.js';
import { redactShortText } from './shortTextRedaction.js';
import { numberAsTyped } from './madeUpNumbers.js';
import type { KnownValue, NamesAround, RedactionOptions } from './textRedaction.js';

/** The categories whose values a short text is read for: what the run writes a value over. */
const SHORT_TEXT_KNOWN: ReadonlySet<ForgeAnonymizationCategory> = new Set([
  'name',
  'email',
  'phone',
]);

/** A record as read and as it is written, and the fields the run anonymized of it. */
export interface MaskedRow<F extends { name: string }> {
  original: Readonly<Record<string, unknown>>;
  written: Readonly<Record<string, unknown>>;
  /** The fields anonymized, under the names the row holds them by. */
  fields: readonly F[];
  /** Of these and of the row's other fields, the texts redacted: no value of theirs is looked for. */
  texts: ReadonlySet<string>;
  /** The fields the run empties: an address held there is looked for as one. */
  emptied: ReadonlySet<string>;
  /** What the source holds for a field a stage before wrote over, beside what the row holds. */
  asRead?: (field: string) => readonly unknown[];
  /** What the run writes a field as. */
  categoryOf: (field: F) => ForgeAnonymizationCategory;
}

/** The values of a record its texts are read for. */
export interface ValuesOfTheRow {
  /** Every one a field anonymized held: what a long text is read for. */
  known: KnownValue[];
  /** Of these, those of the fields the run empties, its website among them. */
  addresses: KnownValue[];
  /** The names, the emails and the phones: what a text of one line is read for. */
  knownToShort: KnownValue[];
}

/** The values of a record its texts are read for, with what the run wrote in their place. */
export function valuesOfTheRow<F extends { name: string }>(row: MaskedRow<F>): ValuesOfTheRow {
  const { original, written, fields, texts, emptied, asRead, categoryOf } = row;
  // Every value a field had, the row's own included: what the source holds
  // for it may be empty where a mapping filled it from another field.
  const knownOf = (of: readonly F[]): KnownValue[] =>
    [...new Set(of.map((field) => field.name))]
      .filter((name) => !texts.has(name))
      .flatMap((name) => {
        // A person account's name, which the org composes, is on no row the run writes.
        const now = written[name] ?? composedNameOf(name, written, fields);
        const values = new Set([...(asRead?.(name) ?? []), original[name]]);
        return [...values]
          .map((held) => (typeof now === 'number' ? numberAsTyped(held) : held))
          .filter((held): held is string => typeof held === 'string' && held.trim() !== '')
          .map((held) => ({
            original: held,
            masked: typeof now === 'string' || typeof now === 'number' ? String(now) : null,
            // Its field said: a short text looks for a first name otherwise.
            field: name,
          }));
      });
  const known = knownOf(fields);
  return {
    known,
    // Its website emptied, a text that gives the address gave the record back.
    addresses: known.filter(({ field }) => field !== undefined && emptied.has(field)),
    // A short text is read for the name, the email and the phone the run
    // wrote over, and for no part of the address: the city "Nice" took
    // "Nice to meet you" for the record's, and a code a word of any text.
    knownToShort: knownOf(fields.filter((field) => SHORT_TEXT_KNOWN.has(categoryOf(field)))),
  };
}

/** A text of one line, with the most characters its field takes. */
export interface ShortText {
  name: string;
  length?: number;
}

/**
 * Redact the texts of one line a record holds where they stand, in `written`.
 * One it does not hold stays out of it: a run writes no field the row lacks.
 *
 * @param values - What the record holds of its own ({@link valuesOfTheRow}).
 * @param names - The names of the run's other records (`NamesOfTheRun`).
 * @param digest - What the replacements are drawn with, keyed.
 * @param addressOf - The address the run gave one the record does not hold.
 * @param numberOf - The number it gave one the record does not hold.
 * @param lostItsEnd - Told of a text cut to its field's length, by its name.
 */
export function redactShortTexts(
  texts: readonly ShortText[],
  original: Readonly<Record<string, unknown>>,
  written: Record<string, unknown>,
  {
    values: { knownToShort: known, addresses },
    names,
    digest,
    addressOf,
    numberOf,
    lostItsEnd,
  }: {
    values: Pick<ValuesOfTheRow, 'knownToShort' | 'addresses'>;
    names: NamesAround | undefined;
    lostItsEnd?: ((field: string) => void) | undefined;
  } & Pick<RedactionOptions, 'digest' | 'addressOf' | 'numberOf'>,
): void {
  for (const { name, length } of texts) {
    const held = original[name];
    if (typeof held !== 'string') continue;
    written[name] = redactShortText(held, {
      known,
      addresses,
      names,
      digest,
      addressOf,
      numberOf,
      length,
      field: name,
      lostItsEnd: lostItsEnd && (() => lostItsEnd(name)),
    });
  }
}

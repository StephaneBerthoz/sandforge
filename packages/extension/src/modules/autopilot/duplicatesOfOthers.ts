/**
 * The records of an Autopilot run the target refused as duplicates of a
 * record that is another person's.
 *
 * A record refused on a value the target holds unique is linked to the record
 * the refusal names, and its children go under it: right when that value is
 * the source's own. A number or a name the run made up is held by chance, and
 * so may be a phone number of the range kept for fiction the source held
 * already, which another run gave to someone else: the first links nothing,
 * the second only the record that carries the row's name, as in a clone
 * (`fictionalNumberLink.ts`).
 */

import {
  existingRecordOf,
  saveErrorDetail,
  type SaveOutcome,
} from '../../core/common/existingRecordMatch.js';
import type { SoqlQuery } from '../../core/common/platformRecords.js';
import {
  NamesHeld,
  fictionalNumberNote,
  fictionalNumbersNamed,
  type RowOfANumber,
} from '../forge/fictionalNumberLink.js';
import { isFictionalNumber } from '../forge/stages/ContactPointNeutralizer.js';
import {
  contactPointsDrawn,
  notLinkedNote,
  refusedOnAValueWritten,
} from '../forge/uniquePersonalFields.js';

type Row = Record<string, unknown>;

/** What the run wrote over a row: the fields it made a value of its own in, and what each held. */
type WrittenOver = ReadonlyMap<string, unknown>;

/** A write of rows the target answered. */
export interface AnsweredWrite {
  objectApiName: string;
  /** The rows as read, anonymized in place, by which {@link DuplicatesOfOthers} knows them. */
  rows: readonly Row[];
  /** The rows as sent, each with its source `Id`, and the answer of each. */
  payload: readonly Row[];
  outcomes: readonly SaveOutcome[];
  keyPrefix: string | null | undefined;
  /** Asks the target; absent, no name is read and such a row is not linked. */
  query: SoqlQuery | undefined;
}

export class DuplicatesOfOthers {
  private readonly writtenOver = new WeakMap<Row, WrittenOver>();

  /**
   * Keep what `rows` hold before the run writes over them in place.
   *
   * @returns Notes what it wrote, once it has.
   */
  before(rows: readonly Row[]): () => void {
    const read = rows.map((row) => ({ ...row }));
    return () =>
      rows.forEach((row, at) => {
        const own = contactPointsDrawn(read[at], row);
        if (own.size === 0) return;
        this.writtenOver.set(row, new Map([...own].map((field) => [field, read[at][field]])));
      });
  }

  /**
   * The refused rows that are not linked to the record their refusal names, by
   * their place in `payload`, each with its refusal saying why and what has it
   * written. A request for the rows of a call refused on a number kept for
   * fiction their source held, none when there is none.
   */
  async among(write: AnsweredWrite): Promise<Map<number, SaveOutcome>> {
    const { objectApiName, payload, outcomes, keyPrefix, query } = write;
    const refused = new Map<number, SaveOutcome>();
    const numbers: Array<{ at: number; id: string; fields: string[]; row: RowOfANumber }> = [];
    const rowOf = new Map(write.rows.map((row) => [row['Id'], row]));
    payload.forEach((sent, at) => {
      const outcome = outcomes[at];
      if (!outcome || outcome.success) return;
      const existing = existingRecordOf(outcome, keyPrefix);
      if (existing.kind !== 'linked') return;
      const over: WrittenOver =
        this.writtenOver.get(rowOf.get(sent['Id']) ?? sent) ?? new Map<string, unknown>();
      const own = new Set(over.keys());
      const read = { ...sent, ...Object.fromEntries(over) };
      const made = refusedOnAValueWritten(outcome.errors, sent, read, own);
      if (made !== undefined) {
        refused.set(at, withNote(outcome, madeUpNote(made, sent[made])));
        return;
      }
      const row: RowOfANumber = { payload: sent, read };
      const fields = fictionalNumbersNamed({ errors: outcome.errors, own }, row);
      if (fields) numbers.push({ at, id: existing.id, fields, row });
    });
    if (numbers.length === 0) return refused;
    const names = new NamesHeld(query);
    await names.read(objectApiName, numbers);
    for (const { at, id, fields, row } of numbers) {
      const verdict = names.verdict(id, row);
      if (verdict === 'same') continue;
      const note =
        `${fictionalNumberNote(fields, verdict)} To have it written, give it another number in ` +
        `the source, or ${notUnique(fields.join(', '))}.`;
      refused.set(at, withNote(outcomes[at], note));
    }
    return refused;
  }
}

/** What has a row refused on a unique value written whatever it holds. */
const notUnique = (fields: string): string =>
  `make ${fields} not unique in the target while the run writes`;

/** Why a row refused on a value the run made up is not linked, and what has it written. */
function madeUpNote(field: string, value: unknown): string {
  const contactPoint =
    typeof value === 'string' && (value.includes('@') || isFictionalNumber(value));
  return contactPoint
    ? `${notLinkedNote(field, 'contact-point')} To have its own value decide, keep the emails and ` +
        'phone numbers as they are (untick Neutralize emails and phone numbers, or ' +
        `--keep-contact-points); to have it written, ${notUnique(field)}.`
    : `${notLinkedNote(field)} To have it written, ${notUnique(field)}.`;
}

/** A refusal with a sentence after its first message, wherever that one is read. */
function withNote(outcome: SaveOutcome, note: string): SaveOutcome {
  const [first = '', ...rest] = outcome.errors;
  const [detail = saveErrorDetail(first), ...others] = outcome.errorDetails ?? [];
  return {
    ...outcome,
    errors: [`${first} ${note}`, ...rest],
    errorDetails: [{ ...detail, message: `${detail.message} ${note}` }, ...others],
  };
}

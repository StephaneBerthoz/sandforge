/**
 * The texts a Sync run that anonymizes leaves out of what it writes: those
 * that may say the name of someone the source did not give it.
 *
 * A run reads its texts for the names of its other records. Where the source
 * refused some of them, a text went in as the source holds it, the real name
 * included, over the made-up one an earlier run had written there, or into a
 * record that held none yet. Such a text is now left out. A record the target
 * holds keeps the text it has; one the run creates goes in without it, and
 * with a token that says nothing where the target requires the field.
 *
 * Only a text that may say one of these names is left out: a code, a single
 * word where the names missing are those of people, or a text on a record
 * whose own people and company are known, goes in as ever.
 *
 * Pure: it reads rows, and neither org.
 */

import type { ConflictRecord, SyncObjectConfig } from '@sandforge/shared';
import { REDACTED_VALUE_TOKEN } from '../dataops/textRedaction.js';

type Row = Record<string, unknown>;

/** The names a record's texts lack: those of people alone, or of a company as well. */
export type NamesLacking = 'people' | 'companies';

/** What stands between two words a name may run over. */
const BETWEEN_WORDS = /[\s.,/()&"]+/;

/**
 * Whether a text may say a name of that kind: a person is found by a first
 * and a last name together, two words, or by the first name alone within a
 * sentence. A single word is a tier or a code more often than a first name,
 * and stays; a company's name may be one.
 */
function maySayAName(text: string, lacking: NamesLacking): boolean {
  let words = 0;
  for (const word of text.split(BETWEEN_WORDS)) {
    if (/\p{L}/u.test(word) && ++words >= (lacking === 'people' ? 2 : 1)) return true;
  }
  return false;
}

/**
 * The texts of a row that may say a name its texts lack, by the row's keys.
 *
 * @param row - The row before its texts are redacted.
 * @param texts - The fields read as texts, in lower case.
 */
export function textsThatMaySayAName(
  row: Readonly<Row>,
  texts: ReadonlySet<string>,
  lacking: NamesLacking,
): ReadonlySet<string> {
  return new Set(
    Object.entries(row).flatMap(([field, value]) =>
      typeof value === 'string' && texts.has(field.toLowerCase()) && maySayAName(value, lacking)
        ? [field]
        : [],
    ),
  );
}

/** A field as the target describes it, as far as a record without it goes. */
interface MayBeRequired {
  name: string;
  nillable?: boolean;
  defaultedOnCreate?: boolean;
  length?: number;
}

/** The texts a record must hold to be created, each with what stands in for one left out. */
export function requiredTextsOf(fields: readonly MayBeRequired[]): ReadonlyMap<string, string> {
  return new Map(
    fields
      .filter((field) => field.nillable === false && field.defaultedOnCreate !== true)
      .map(({ name, length }) => [
        name.toLowerCase(),
        length !== undefined && length > 0
          ? REDACTED_VALUE_TOKEN.slice(0, length)
          : REDACTED_VALUE_TOKEN,
      ]),
  );
}

/** What {@link leaveTextsOut} reads. */
export interface TextsToLeaveOut {
  objectConfig: Pick<SyncObjectConfig, 'addOnFields'>;
  /** The rows as the run would write them. */
  records: readonly Row[];
  /** Of each row, the texts that may say a name not read ({@link textsThatMaySayAName}). */
  unsure: ReadonlyArray<ReadonlySet<string> | undefined>;
  /** What differs between a row and the target's record, on a run that compared the two. */
  conflicts?: readonly ConflictRecord[];
  /** The field a conflict names its record by. */
  keyField: string;
  /**
   * Whether the target holds the record of a row: `undefined` where the run
   * cannot tell before it writes, and the text is then left out alone.
   */
  held: (at: number) => boolean | undefined;
  /** The texts a new record must hold ({@link requiredTextsOf}). */
  required: ReadonlyMap<string, string>;
}

/** The rows and the conflicts without these texts, and what was left out. */
export interface TextsLeftOut {
  records: Row[];
  conflicts: ConflictRecord[];
  /** The texts left out, one each. */
  left: number;
  /** Per row the run could not tell of, what it takes if it is created. */
  ifCreated: ReadonlyMap<number, Row>;
}

/** The values of a row or of a side of a conflict, without some of its fields. */
const without = (values: Readonly<Row>, left: ReadonlySet<string>): Row =>
  Object.fromEntries(Object.entries(values).filter(([field]) => !left.has(field)));

/**
 * Take out of the rows the texts that may say a name not read: see the
 * module's comment. Of a record a bidirectional run compared with the
 * target's, those that differ alone, out of the conflict as well: the others
 * are the target's own. A value an add-on wrote is the configuration's, and
 * stays.
 */
export function leaveTextsOut({
  objectConfig,
  records,
  unsure,
  conflicts,
  keyField,
  held,
  required,
}: TextsToLeaveOut): TextsLeftOut {
  const written = new Set(
    objectConfig.addOnFields
      .filter((addOn) => addOn.overwriteExisting)
      .map((addOn) => addOn.fieldApiName.toLowerCase()),
  );
  const conflictOf = new Map(conflicts?.map((conflict) => [conflict.recordId, conflict]));
  const settled = new Map<string, ReadonlySet<string>>();
  const ifCreated = new Map<number, Row>();
  let left = 0;
  const kept = records.map((record, at) => {
    const conflict = conflictOf.get(String(record[keyField] ?? ''));
    const isHeld = conflict !== undefined || held(at);
    const out = new Set(
      [...(unsure[at] ?? [])].filter((field) => {
        const value = record[field];
        if (typeof value !== 'string' || value === '' || written.has(field.toLowerCase())) {
          return false;
        }
        return !conflicts || isHeld !== true || conflict?.conflictFields.includes(field) === true;
      }),
    );
    if (out.size === 0) return record;
    left += out.size;
    if (conflict) settled.set(conflict.recordId, out);
    const row = without(record, out);
    if (isHeld === true) return row;
    const standIns: Row = {};
    for (const field of out) {
      const token = required.get(field.toLowerCase());
      if (token !== undefined) standIns[field] = token;
    }
    if (Object.keys(standIns).length === 0) return row;
    if (isHeld === false) return { ...row, ...standIns };
    ifCreated.set(at, standIns);
    return row;
  });
  return {
    records: kept,
    conflicts: (conflicts ?? []).flatMap((conflict) => {
      const out = settled.get(conflict.recordId);
      if (!out) return [conflict];
      const conflictFields = conflict.conflictFields.filter((field) => !out.has(field));
      return conflictFields.length === 0
        ? []
        : [
            {
              ...conflict,
              conflictFields,
              sourceValues: without(conflict.sourceValues, out),
              targetValues: without(conflict.targetValues, out),
            },
          ];
    }),
    left,
    ifCreated,
  };
}

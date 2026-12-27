/**
 * The value a row takes in a picklist the target requires, where the run's
 * anonymization empties it: a gender, a marital status, a country code.
 *
 * Emptied, the target refused the whole record for it
 * (`REQUIRED_FIELD_MISSING`). No value can be made up — a restricted picklist
 * takes those of its list alone — and one drawn from the value read would say
 * something of it. Every row of a record type takes the same one instead: the
 * default its record type sets, or the first value it allows, as a value the
 * record type does not keep is replaced (`RecordTypePicklists.ts`).
 */

import type { AnonymizedWrite } from '../anonymizedAsWritten.js';
import type { FieldInfo } from '../ForgeExecutor.js';
import { recordTypeValuesOf, type RecordTypeValues } from './RecordTypePicklists.js';

/**
 * The value a row takes in a required picklist, or nothing where no list is
 * known of it.
 *
 * @param row - The row's place among those anonymized together.
 * @param field - The picklist, by the name it is written under.
 * @param written - The row as it is written, its anonymized picklists empty
 *   until each is given its value.
 */
export type RequiredChoice = (
  row: number,
  field: string,
  written: Readonly<Record<string, unknown>>,
) => string | undefined;

/** How a page of rows takes its required picklists: see {@link requiredChoices}. */
export function requiredChoicesOf(
  write: Pick<AnonymizedWrite, 'targetFields' | 'shown' | 'recordTypes'>,
  inSource: readonly FieldInfo[],
  sources: ReadonlyArray<Readonly<Record<string, unknown>>>,
): RequiredChoice {
  return requiredChoices(write.targetFields ?? write.shown ?? inSource, sources, write.recordTypes);
}

/**
 * How the rows of an object take their required picklists.
 *
 * @param described - The object's fields in the target, or in the source
 *   where the target was not described.
 * @param sources - Each row's record as the source holds it, for its record type.
 * @param recordTypes - What the record type of each row allows, by the
 *   source's `RecordTypeId`, when it was read.
 */
export function requiredChoices(
  described: readonly FieldInfo[],
  sources: ReadonlyArray<Readonly<Record<string, unknown>>>,
  recordTypes?: ReadonlyMap<string, RecordTypeValues>,
): RequiredChoice {
  const byName = new Map(described.map((field) => [field.name, field]));
  const choose = (
    row: number,
    name: string,
    written: Readonly<Record<string, unknown>>,
    dependents: ReadonlySet<string>,
  ): string | undefined => {
    const field = byName.get(name);
    if (!field) return undefined;
    const allowed =
      field.restrictedPicklist === true
        ? recordTypeValuesOf(recordTypes, sources[row]?.['RecordTypeId'])?.picklists.get(name)
        : undefined;
    const values = allowed?.values ?? field.picklistValues ?? [];
    const { controllerName } = field;
    let controlling = controllerName ? written[controllerName] : undefined;
    // Emptied as well and required as well, its controlling field takes a
    // value of its own, now or in a moment: the same one, asked twice.
    if (
      controllerName &&
      controlling === null &&
      byName.get(controllerName)?.nillable === false &&
      !dependents.has(controllerName)
    ) {
      controlling = choose(row, controllerName, written, new Set([...dependents, name]));
    }
    const byControlling =
      typeof controlling === 'string' || typeof controlling === 'boolean'
        ? allowed?.allowedByControllingValue?.get(String(controlling))
        : undefined;
    const takes = byControlling ? values.filter((value) => byControlling.has(value)) : values;
    const byDefault = allowed?.defaultValue;
    return typeof byDefault === 'string' && takes.includes(byDefault) ? byDefault : takes[0];
  };
  return (row, field, written) => choose(row, field, written, new Set());
}

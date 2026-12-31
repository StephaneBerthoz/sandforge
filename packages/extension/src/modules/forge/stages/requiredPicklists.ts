/**
 * The value a row takes in a picklist the target requires, where the run's
 * anonymization empties it: a gender, a marital status, a country code.
 *
 * Emptied, the target refused the whole record for it
 * (`REQUIRED_FIELD_MISSING`). No value can be made up — a restricted picklist
 * takes those of its list alone — and one drawn from the value read would say
 * something of it. Every row of a record type takes the same one instead: the
 * default its record type sets, or the first value it allows, as a value the
 * record type does not keep is replaced (`RecordTypePicklists.ts`). The run's
 * results name each field so given, with the value and how many records.
 */

import type { AnonymizedWrite } from '../anonymizedAsWritten.js';
import type { FieldInfo } from '../ForgeExecutor.js';
import {
  recordTypeValuesOf,
  type PicklistChange,
  type RecordTypeValues,
} from './RecordTypePicklists.js';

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

/** What rows were given in the required picklists the anonymization emptied, by the place of each. */
export class GivenInEmptied extends Map<number, PicklistChange[]> {
  /**
   * Each row's picklists not written as they were read ({@link changesOnceAnonymized}),
   * kept on the row in place of what was changed of it before it was anonymized.
   *
   * @param rows - The rows, in the order they were anonymized in.
   * @param anonymized - The fields the run writes itself, by the names it writes them under.
   */
  *keptOn(
    rows: ReadonlyArray<{ picklistChanges?: PicklistChange[] }>,
    anonymized: ReadonlySet<string>,
  ): Generator<PicklistChange[]> {
    for (const [place, row] of rows.entries()) {
      const { picklistChanges = [] } = row;
      row.picklistChanges = changesOnceAnonymized(picklistChanges, anonymized, this.get(place));
      yield row.picklistChanges;
    }
  }
}

/**
 * How a page of rows takes its required picklists: see {@link requiredChoices}.
 * What each is given is kept in `write.given`, for the run's results.
 */
export function requiredChoicesOf(
  write: Pick<AnonymizedWrite, 'targetFields' | 'shown' | 'recordTypes' | 'given'>,
  inSource: readonly FieldInfo[],
  sources: ReadonlyArray<Readonly<Record<string, unknown>>>,
): RequiredChoice {
  return requiredChoices(
    write.targetFields ?? write.shown ?? inSource,
    sources,
    write.recordTypes,
    write.given,
  );
}

/**
 * The picklists a row is not written with as they were read, once the run
 * anonymized it: what was changed of those it leaves alone, and what it gave in
 * those it emptied. Of one it empties, a value the target does not take is said
 * nowhere: no row sent held it nor what stood in its place, and a results page
 * or a simulation's gap would name what the run is to keep from the target.
 *
 * @param changes - What was changed of the row before it was anonymized.
 * @param anonymized - The fields the run writes itself, by the names it writes them under.
 * @param given - What the row was given in the picklists emptied ({@link GivenInEmptied}).
 */
export function changesOnceAnonymized(
  changes: readonly PicklistChange[],
  anonymized: ReadonlySet<string>,
  given: readonly PicklistChange[] = [],
): PicklistChange[] {
  return [...changes.filter(({ field }) => !anonymized.has(field)), ...given];
}

/**
 * How the rows of an object take their required picklists.
 *
 * @param described - The object's fields in the target, or in the source
 *   where the target was not described.
 * @param sources - Each row's record as the source holds it, for its record type.
 * @param recordTypes - What the record type of each row allows, by the
 *   source's `RecordTypeId`, when it was read.
 * @param given - Filled with what each row is given, as it is asked.
 */
export function requiredChoices(
  described: readonly FieldInfo[],
  sources: ReadonlyArray<Readonly<Record<string, unknown>>>,
  recordTypes?: ReadonlyMap<string, RecordTypeValues>,
  given?: GivenInEmptied,
): RequiredChoice {
  const byName = new Map(described.map((field) => [field.name, field]));
  const choose = (
    row: number,
    name: string,
    written: Readonly<Record<string, unknown>>,
    dependents: ReadonlySet<string>,
  ): PicklistChange | undefined => {
    const field = byName.get(name);
    if (!field) return undefined;
    const typed =
      field.restrictedPicklist === true
        ? recordTypeValuesOf(recordTypes, sources[row]?.['RecordTypeId'])
        : undefined;
    const allowed = typed?.picklists.get(name);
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
      controlling = choose(
        row,
        controllerName,
        written,
        new Set([...dependents, name]),
      )?.replacedBy;
    }
    const byControlling =
      typeof controlling === 'string' || typeof controlling === 'boolean'
        ? allowed?.allowedByControllingValue?.get(String(controlling))
        : undefined;
    const takes = byControlling ? values.filter((value) => byControlling.has(value)) : values;
    const byDefault = allowed?.defaultValue;
    const isDefault = typeof byDefault === 'string' && takes.includes(byDefault);
    const replacedBy = isDefault ? byDefault : takes[0];
    if (replacedBy === undefined) return undefined;
    return {
      field: name,
      reason: 'anonymized',
      values: [],
      replacedBy,
      replacement: isDefault ? 'default' : 'first',
      ...(allowed && typed ? { recordType: typed.recordType } : {}),
    };
  };
  return (row, field, written) => {
    const change = choose(row, field, written, new Set());
    if (change && given) given.set(row, [...(given.get(row) ?? []), change]);
    return change?.replacedBy;
  };
}

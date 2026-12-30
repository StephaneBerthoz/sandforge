/**
 * What a field's describe says of the values it takes, past its type and its
 * length: how many digits a number holds, whether a value has to be unique,
 * whether the field is computed, whether a lookup filter checks it, and, for a
 * dependent picklist, which controlling values allow each of its values. And
 * the label of a checkbox, which alone may say that it is about a person.
 *
 * A simulation reads these to find, row by row, what the target would refuse
 * before anything is written (`stages/SimulationGaps.ts`). Projected from the
 * describe the run already holds — the extension's and the command line's
 * alike — never read for themselves.
 */

import { isNumberType, type NumberRoom } from '@sandforge/shared';

/** The part of a describe's field these are read from, as jsforce gives it. */
export interface DescribedFieldBounds {
  name: string;
  label?: string | null;
  type?: string;
  precision?: number | null;
  scale?: number | null;
  digits?: number | null;
  unique?: boolean | null;
  caseSensitive?: boolean | null;
  calculated?: boolean | null;
  filteredLookupInfo?: unknown;
  compoundFieldName?: string | null;
  controllerName?: string | null;
  picklistValues?: ReadonlyArray<{
    value?: unknown;
    active?: unknown;
    validFor?: unknown;
  } | null> | null;
}

/** What {@link fieldBoundsOf} reads of a field; each absent when the describe says nothing of it. */
export interface FieldBounds {
  /** A number's digits in all, decimals included. */
  precision?: number;
  /** A number's decimals. */
  scale?: number;
  /** An integer's digits. */
  digits?: number;
  /** The target refuses a value another of its records holds. */
  unique?: true;
  /**
   * Of a unique field, whether the target tells values apart by case, as its
   * describe says: `ABC` and `abc` are two values of a field that does, one
   * value of a field that does not, which refuses the second as a duplicate.
   * Absent when the describe does not say. See {@link uniqueValueKey}.
   */
  caseSensitive?: boolean;
  /** A formula or a roll-up: no write sets it. */
  calculated?: true;
  /** A lookup filter checks the record it names. */
  filteredLookup?: true;
  /**
   * The compound the field is a part of, `BillingAddress` of `BillingCity`:
   * what the mode `everything` tells the part of an address by.
   */
  compoundFieldName?: string;
  /** A checkbox's label, which may say something of a person where its name does not. */
  label?: string;
  /**
   * For a dependent picklist, per active value, the describe's `validFor`:
   * base64 bits, bit n read left to right standing for the controlling
   * field's n-th value (`controllingValues`), or for a checkbox `false` then
   * `true`.
   */
  validFor?: Record<string, string>;
  /**
   * For a picklist another field depends on, every value in the describe's
   * order, the inactive ones too: what the bits of its dependents' `validFor`
   * stand for.
   */
  controllingValues?: string[];
}

/** The fields of a describe other fields depend on: their values are what `validFor` indexes. */
export function controllersOf(
  fields: ReadonlyArray<Pick<DescribedFieldBounds, 'controllerName'>>,
): Set<string> {
  const controllers = new Set<string>();
  for (const field of fields) if (field.controllerName) controllers.add(field.controllerName);
  return controllers;
}

/**
 * The label of a checkbox, and of no other field: kept with what says a field
 * personal, as a flag named `Flag_3__c` may be labelled "Declared disability"
 * (`personalCheckboxes`).
 */
export function checkboxLabelOf(field: { type?: string; label?: string | null }): {
  label?: string;
} {
  return field.type?.toLowerCase() === 'boolean' && field.label ? { label: field.label } : {};
}

/** A count the describe gives, when it gives a positive one. */
function positive(value: number | null | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * The digits a field of numbers takes, and of no other field: kept with what
 * says a field personal, as `Mobile__c` is a phone number where it takes
 * enough of them and no decimals (`personalNumberOf`), and with what says how
 * long a number made up in its place may be.
 */
export function numberRoomOf(field: {
  type?: string;
  precision?: number | null;
  scale?: number | null;
  digits?: number | null;
}): NumberRoom {
  if (!isNumberType(field.type ?? '')) return {};
  const precision = positive(field.precision);
  const digits = positive(field.digits);
  return {
    ...(precision !== undefined ? { precision, ...scaleOf(field.scale) } : {}),
    ...(digits !== undefined ? { digits } : {}),
  };
}

/** The decimals a describe gives, when it gives them. */
function scaleOf(scale: number | null | undefined): { scale?: number } {
  return typeof scale === 'number' && scale >= 0 ? { scale } : {};
}

/**
 * The bounds of one field of a describe.
 *
 * @param controllers - The fields of the same describe others depend on
 *   (`controllersOf`): only theirs keep every value.
 */
export function fieldBoundsOf(
  field: DescribedFieldBounds,
  controllers: ReadonlySet<string>,
): FieldBounds {
  const precision = positive(field.precision);
  const digits = positive(field.digits);
  const entries = (field.picklistValues ?? []).filter(
    (p): p is { value: string; active?: unknown; validFor?: unknown } =>
      p !== null && typeof p.value === 'string',
  );
  const validFor: Record<string, string> = {};
  if (field.controllerName) {
    for (const entry of entries) {
      if (entry.active === false || typeof entry.validFor !== 'string') continue;
      validFor[entry.value] = entry.validFor;
    }
  }
  return {
    ...(precision !== undefined ? { precision, ...scaleOf(field.scale) } : {}),
    ...(digits !== undefined ? { digits } : {}),
    ...(field.unique === true ? { unique: true as const } : {}),
    ...(field.unique === true && typeof field.caseSensitive === 'boolean'
      ? { caseSensitive: field.caseSensitive }
      : {}),
    ...(field.calculated === true ? { calculated: true as const } : {}),
    ...(field.filteredLookupInfo ? { filteredLookup: true as const } : {}),
    ...(field.compoundFieldName ? { compoundFieldName: field.compoundFieldName } : {}),
    ...checkboxLabelOf(field),
    ...(Object.keys(validFor).length > 0 ? { validFor } : {}),
    ...(controllers.has(field.name) && entries.length > 0
      ? { controllingValues: entries.map((entry) => entry.value) }
      : {}),
  };
}

/**
 * A value of a unique field as the target compares it, for the simulation
 * and the write gate to tell alike which rows hold a value the target holds:
 * in lower case where the describe says the field ignores case, as written
 * where it says the field tells case apart, and as written where it says
 * neither — the more careful, a row then counted to be written, never fewer
 * than the run writes. The simulation compared in lower case and the gate as
 * written: of a value held in another case, a dry run said 1 linked under a
 * gate that counted it written.
 */
export function uniqueValueKey(field: Pick<FieldBounds, 'caseSensitive'>, value: string): string {
  return field.caseSensitive === false ? value.toLowerCase() : value;
}

/**
 * Whether a dependent value's `validFor` allows the controlling value at
 * `index`: bit `index`, read left to right, of the decoded bytes.
 */
export function allowsControllingValue(validFor: string, index: number): boolean {
  if (index < 0) return false;
  const bytes = Buffer.from(validFor, 'base64');
  const byte = bytes[index >> 3];
  return byte !== undefined && (byte & (0x80 >> (index % 8))) !== 0;
}

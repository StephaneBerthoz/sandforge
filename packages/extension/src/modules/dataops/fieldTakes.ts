/**
 * What a describe says of a field that decides which values go in it: its
 * type, its room, and whether two records may hold the same one. A masking
 * tells it to each of its rules, so that what a rule writes is a value the org
 * takes (`valuesApart.ts`).
 */

import type { DataOpsAnonymizationRule } from '@sandforge/shared';

import type { PersonNamePart } from './personNameParts.js';

/** What a describe says of a field that decides which values go in it. */
export interface FieldTakes {
  /** The field's Salesforce type, in lower case. */
  type?: string;
  /** The most characters a text field takes. */
  length?: number;
  /** The most digits a number takes before its decimals. */
  digits?: number;
  /** The org refuses a value another record holds. */
  unique?: true;
  /** Records are matched on it, though two may hold one value. */
  externalId?: true;
  /** The org refuses the record without a value. */
  required?: true;
}

/** A rule, and what the field it writes takes, as the run read it from the describe. */
export interface RuleOnItsField extends DataOpsAnonymizationRule {
  takes?: FieldTakes;
  /** What `fake` writes there of the person made up for a record that is someone (`personNamePartsOf`). */
  namePart?: PersonNamePart;
}

/** A field as a describe gives it, as far as its values are concerned. */
export interface DescribedValues {
  type?: string;
  length?: number;
  digits?: number;
  precision?: number;
  scale?: number;
  unique?: boolean;
  externalId?: boolean;
  nillable?: boolean;
}

const NUMBER_TYPES: ReadonlySet<string> = new Set(['int', 'long', 'double', 'currency', 'percent']);

/** Types whose value is text a masking can make up. */
const TEXT_TYPES: ReadonlySet<string> = new Set([
  'string',
  'textarea',
  'email',
  'phone',
  'url',
  'encryptedstring',
]);

/** Whether a field of the type holds a text a masking can make up. */
export function holdsText(type = 'string'): boolean {
  return TEXT_TYPES.has(type.toLowerCase());
}

/** Whether a field of the type holds a number. */
export function holdsNumber(type: string | undefined): boolean {
  return NUMBER_TYPES.has(type?.toLowerCase() ?? '');
}

/** What a rule is told of its field: nothing of a field the describe says nothing of. */
export function takesOf(field: DescribedValues): { takes?: FieldTakes } {
  const type = field.type?.toLowerCase();
  const digits =
    field.digits !== undefined && field.digits > 0
      ? field.digits
      : field.precision !== undefined && field.precision > 0
        ? field.precision - (field.scale ?? 0)
        : undefined;
  const takes: FieldTakes = {
    ...(type !== undefined ? { type } : {}),
    ...(field.length !== undefined && field.length > 0 ? { length: field.length } : {}),
    ...(holdsNumber(type) && digits !== undefined && digits > 0 ? { digits } : {}),
    ...(field.unique === true ? { unique: true as const } : {}),
    ...(field.externalId === true ? { externalId: true as const } : {}),
    ...(field.nillable === false ? { required: true as const } : {}),
  };
  return Object.keys(takes).length > 0 ? { takes } : {};
}

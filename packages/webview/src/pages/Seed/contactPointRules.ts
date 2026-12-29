import type {
  MutedAutomationAlsoLifted,
  SeedContactPointFields,
  SeedContactPointRule,
} from '@sandforge/shared';
import { contactPointOf } from '@sandforge/shared';
import { contactPointFieldsSet, typesOf, type ContactPointsObject } from './templateContactPoints';

/** An object a run writes, and what it writes of it. */
export interface WrittenObject {
  objectApiName: string;
  /** The fields its records are given, by API name. */
  fields: readonly string[];
  /** Those of them that hold an email or a phone number; absent, told by their names. */
  points?: readonly string[];
  /** Those of them written as the template holds them, reachable or not. */
  kept?: readonly string[];
}

/** Salesforce tells no field apart from another by its case. */
const key = (name: string): string => name.toLowerCase();

const hasValue = (value: unknown): boolean => value !== undefined && value !== '';

/**
 * What a run of `objects` writes, from their rules and rows.
 *
 * @param keep - Whether the emails and phone numbers the template sets itself
 *   are written as it holds them.
 * @param described - The fields the org says hold one, once it is read.
 */
export function writtenBy(
  objects: readonly ContactPointsObject[],
  keep: boolean,
  described: readonly SeedContactPointFields[] = [],
): WrittenObject[] {
  return objects.map((object) => {
    const { objectApiName, fieldRules, rows } = object;
    // Told of each entry by itself: an object given twice may set a field in one, and draw it in the other.
    const kept = keep ? contactPointFieldsSet([object], described) : [];
    const ruleTypes = new Map(fieldRules.map((rule) => [rule.fieldApiName, rule.fieldType]));
    const typeOf = typesOf(objectApiName, described);
    const fields = [
      ...new Set([
        // A fixed value with none in it leaves the field empty.
        ...fieldRules
          .filter(({ ruleType, config }) => ruleType !== 'static' || hasValue(config.staticValue))
          .map((rule) => rule.fieldApiName),
        ...(rows ?? []).flatMap((row) => Object.keys(row.values)),
      ]),
    ];
    return {
      objectApiName,
      fields,
      points: fields.filter((field) => contactPointOf(field, typeOf(field, ruleTypes.get(field)))),
      kept: kept.map((field) => field.slice(objectApiName.length + 1)),
    };
  });
}

/** Whether a run writes an email or a phone number other than one it keeps as its template holds it. */
export function writesContactPoints(written: readonly WrittenObject[]): boolean {
  return written.some(({ fields, points, kept = [] }) =>
    (points ?? fields.filter((field) => contactPointOf(field, 'string'))).some(
      (field) => !kept.includes(field),
    ),
  );
}

/**
 * The rules of the org that may refuse an email or a phone number the run
 * writes unreachable, each with the fields it reads that the run does write
 * so: one its template fills, or one the org requires, which the run fills by
 * itself. A rule that reads a field left empty, or kept as the template holds
 * it, is not one the run meets for the form it writes.
 *
 * @param lifted - What the run's mute lifts beside what it silences: a rule
 *   among it refuses nothing.
 */
export function rulesMet(
  rules: readonly SeedContactPointRule[],
  written: readonly WrittenObject[],
  lifted: readonly MutedAutomationAlsoLifted[] = [],
): SeedContactPointRule[] {
  // Each entry of an object by itself: a field one of them keeps, another may draw.
  const entries = written.map((object) => ({
    objectKey: key(object.objectApiName),
    fields: new Set(object.fields.map(key)),
    kept: new Set((object.kept ?? []).map(key)),
  }));
  const byTheMute = (rule: SeedContactPointRule): boolean =>
    lifted.some(
      ({ kind, name, objectApiName }) =>
        kind === 'validationRule' &&
        name === rule.name &&
        key(objectApiName) === key(rule.objectApiName),
    );
  return rules.flatMap((rule) => {
    if (byTheMute(rule)) return [];
    const ofObject = entries.filter(({ objectKey }) => objectKey === key(rule.objectApiName));
    const required = new Set((rule.required ?? []).map(key));
    const reads = rule.reads.filter((field) =>
      ofObject.some(
        ({ fields, kept }) =>
          !kept.has(key(field)) && (fields.has(key(field)) || required.has(key(field))),
      ),
    );
    return reads.length > 0 ? [{ ...rule, reads }] : [];
  });
}

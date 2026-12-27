import type { SeedContactPointRule } from '@sandforge/shared';
import { contactPointFieldsSet, type ContactPointsObject } from './templateContactPoints';

/** An object a run writes, and what it writes of it. */
export interface WrittenObject {
  objectApiName: string;
  /** The fields its records are given, by API name. */
  fields: readonly string[];
  /** Those of them written as the template holds them, reachable or not. */
  kept?: readonly string[];
}

/** Salesforce tells no field apart from another by its case. */
const key = (name: string): string => name.toLowerCase();

/** A field a name says holds an email or a phone number: a run's own fields carry no type here. */
const POINT_NAME = /e-?mail|phone|mobile|fax/i;

const hasValue = (value: unknown): boolean => value !== undefined && value !== '';

/**
 * What a run of `objects` writes, from their rules and rows.
 *
 * @param keep - Whether the emails and phone numbers the template sets itself
 *   are written as it holds them.
 */
export function writtenBy(objects: readonly ContactPointsObject[], keep: boolean): WrittenObject[] {
  const kept = keep ? contactPointFieldsSet(objects) : [];
  return objects.map(({ objectApiName, fieldRules, rows }) => ({
    objectApiName,
    fields: [
      ...new Set([
        // A fixed value with none in it leaves the field empty.
        ...fieldRules
          .filter(({ ruleType, config }) => ruleType !== 'static' || hasValue(config.staticValue))
          .map((rule) => rule.fieldApiName),
        ...(rows ?? []).flatMap((row) => Object.keys(row.values)),
      ]),
    ],
    kept: kept
      .filter((field) => field.startsWith(`${objectApiName}.`))
      .map((field) => field.slice(objectApiName.length + 1)),
  }));
}

/** Whether a run writes a field whose name says it holds an email or a phone number. */
export function writesContactPoints(written: readonly WrittenObject[]): boolean {
  return written.some(({ fields, kept = [] }) =>
    fields.some((field) => POINT_NAME.test(field) && !kept.includes(field)),
  );
}

/**
 * The rules of the org that may refuse an email or a phone number the run
 * writes unreachable, each with the fields it reads that the run does write
 * so: one its template fills, or one the org requires, which the run fills by
 * itself. A rule that reads a field left empty, or kept as the template holds
 * it, is not one the run meets for the form it writes.
 */
export function rulesMet(
  rules: readonly SeedContactPointRule[],
  written: readonly WrittenObject[],
): SeedContactPointRule[] {
  const objects = new Map(written.map((object) => [key(object.objectApiName), object]));
  return rules.flatMap((rule) => {
    const object = objects.get(key(rule.objectApiName));
    if (!object) return [];
    const fields = new Set(object.fields.map(key));
    const kept = new Set((object.kept ?? []).map(key));
    const required = new Set((rule.required ?? []).map(key));
    const reads = rule.reads.filter(
      (field) => !kept.has(key(field)) && (fields.has(key(field)) || required.has(key(field))),
    );
    return reads.length > 0 ? [{ ...rule, reads }] : [];
  });
}

/**
 * What the target holds unique, told to the rules a run anonymizes by.
 *
 * A rule is drawn from the source's describe. A field the target alone holds
 * unique — a key its administrator set there — was written as one that repeats:
 * the target refused every record after the first of a value.
 */

import type { ApiName, AutopilotAnonymizationRule } from '@sandforge/shared';

/** A field of the target, as far as its values may repeat. */
interface TargetField {
  readonly name: string;
  readonly unique?: boolean;
}

/**
 * The rules of `objectApiName`, those over a field the target holds unique
 * said so. As given when the target cannot be described, or holds none.
 *
 * @param fieldsOf - The target's fields of an object, from its describe.
 */
export async function onTheTargetsUniqueFields(
  rules: AutopilotAnonymizationRule[],
  objectApiName: ApiName,
  fieldsOf?: (objectApiName: string) => Promise<readonly TargetField[]>,
): Promise<AutopilotAnonymizationRule[]> {
  const mine = rules.filter((rule) => rule.objectApiName === objectApiName);
  if (!fieldsOf || mine.length === 0) return mine;
  const fields = await fieldsOf(objectApiName).catch((): readonly TargetField[] => []);
  const unique = new Set(fields.filter((field) => field.unique).map((field) => field.name));
  return mine.map((rule) =>
    unique.has(rule.fieldApiName) ? { ...rule, unique: true as const } : rule,
  );
}

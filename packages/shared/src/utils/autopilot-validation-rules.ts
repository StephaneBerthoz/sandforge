/**
 * Which rule of an Autopilot plan's list of the target's validation rules
 * refused a record, by the words the target refused it with: the command
 * line's summary and the panel's node detail name it the same way.
 */

import type {
  AutopilotPlanValidationRules,
  AutopilotRefusal,
  AutopilotValidationRule,
} from '../types/autopilot.types.js';

/** The status code the target refuses a record a validation rule holds against with. */
export const VALIDATION_REFUSAL = 'FIELD_CUSTOM_VALIDATION_EXCEPTION';

/**
 * The rule of the plan's list a refusal of the target names, by the words it
 * refused with: the one rule of the object that says them. None for another
 * status code, or when no rule of the object says them, or more than one
 * does: which refused is then not known.
 */
export function ruleOfRefusal(
  list: AutopilotPlanValidationRules,
  objectApiName: string,
  refusal: Pick<AutopilotRefusal, 'statusCode' | 'message'>,
): AutopilotValidationRule | undefined {
  if (refusal.statusCode !== VALIDATION_REFUSAL) return undefined;
  const words = refusal.message.trim();
  const saying = list.rules.filter(
    (rule) =>
      rule.objectApiName.toLowerCase() === objectApiName.toLowerCase() &&
      rule.message.trim() === words,
  );
  return saying.length === 1 ? saying[0] : undefined;
}

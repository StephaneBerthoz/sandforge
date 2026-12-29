/**
 * What an Autopilot run did with the emails and phone numbers it wrote, for
 * the panel's results and the command's summary: neutralized, as the executor
 * reports it, or kept as the run was asked.
 *
 * The box that keeps them and the framework are two choices, and a framework
 * replaces an email and a phone by its own rules: a run that kept them under
 * GDPR was said to have written them as the source holds them.
 *
 * Pure: a result and the plan's rules in, a report out.
 */

import type { AutopilotAnonymizationRule, ForgeContactPointsReport } from '@sandforge/shared';
import { contactPointOf } from '../../core/precheck/PIIDetector.js';
import type { ExecutionResult } from './AutopilotExecutor.js';

/** What the report reads of a run's result. */
export type RunContactPoints = Pick<
  ExecutionResult,
  'contactPoints' | 'totalSuccess' | 'mayHaveWritten' | 'objectOutcomes'
>;

/**
 * The report of a run's emails and phone numbers, `undefined` for one that
 * kept them and wrote no record.
 *
 * Of a run that kept them, it names each email or phone field a rule replaced
 * on an object the run wrote, or may have: a call that broke once sent. It
 * says nothing of the other fields but that they were kept: an address may
 * stand in a field no name gives to one.
 *
 * @param result - What the run came to; it holds the executor's report when it neutralized them.
 * @param rules - The rules of the plan's framework.
 */
export function contactPointsOfRun(
  result: RunContactPoints,
  rules: readonly AutopilotAnonymizationRule[],
): ForgeContactPointsReport | undefined {
  if (result.contactPoints) return result.contactPoints;
  if (result.totalSuccess === 0 && result.mayHaveWritten !== true) return undefined;
  const wrote = (objectApiName: string): boolean => {
    const outcome = result.objectOutcomes?.[objectApiName];
    return outcome !== undefined && (outcome.written > 0 || outcome.mayHaveWritten === true);
  };
  const replaced = rules
    .filter(
      ({ objectApiName, fieldApiName, fieldType }) =>
        wrote(objectApiName) && contactPointOf(fieldApiName, fieldType ?? '') !== undefined,
    )
    .map(({ objectApiName, fieldApiName }) => ({ objectApiName, field: fieldApiName }));
  return {
    neutralized: false,
    fields: [],
    values: 0,
    ...(replaced.length > 0 ? { replacedByFramework: replaced } : {}),
  };
}

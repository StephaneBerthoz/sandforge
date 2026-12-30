/**
 * What an Autopilot run left out, as its last lines on stderr say it
 * (`partialRun.ts`), and the lines of its refusals, which its summary prints
 * too: under `--json` a run the target refused an email of ended on 0 with
 * nothing on stderr, and without it on a page of counts.
 */

import { refusalAdviceLines } from '@sandforge/shared';
import type { AutopilotPlanValidationRules, AutopilotRefusal } from '@sandforge/shared';
import { directRelationsFell, directRelationsLines } from '../src/core/common/directRelations.js';
import { linkedWithoutNote } from '../src/core/common/platformRecords.js';
import type { ExecutionResult, ObjectOutcome } from '../src/modules/autopilot/AutopilotExecutor.js';
import { refusedByRuleLine } from '../src/modules/autopilot/autopilotValidationRules.js';
import { namesInTextsLines } from '../src/modules/dataops/namesInTexts.js';
import type { LeftOutOfTheRun } from './partialRun.js';

/**
 * Why the target refused, by code and fields with a count, what each asks to
 * do about it, and the rule of the plan's list a refusal by one is of.
 *
 * @param rules - The plan's list of the target's validation rules; absent when not read.
 * @param objectApiName - The object of the records refused; absent for an update after the waves.
 */
export function autopilotRefusalLines(
  refusals: readonly AutopilotRefusal[],
  rules?: AutopilotPlanValidationRules,
  objectApiName?: string,
): string[] {
  return refusals.flatMap((refusal) => {
    const fields = refusal.fields.length > 0 ? ` [${refusal.fields.join(', ')}]` : '';
    const byRule =
      objectApiName !== undefined ? refusedByRuleLine(rules, objectApiName, refusal) : undefined;
    return [
      `      ${refusal.statusCode}${fields} x${refusal.count}: ${refusal.message}`,
      ...(byRule !== undefined ? [`        ${byRule}`] : []),
      ...refusalAdviceLines([refusal.message]).map((line) => `        ${line}`),
    ];
  });
}

/**
 * How an object whose read or call threw failed, and on what: part way once
 * some of its records were counted, whole otherwise. Under it, that the org
 * may hold those of a call no answer came for.
 */
export function cutShortLines(
  outcome: Pick<ObjectOutcome, 'written' | 'linked' | 'failed' | 'unanswered' | 'threw'>,
): string[] {
  const { written, linked, failed, unanswered = 0, threw } = outcome;
  return [
    ...(threw !== undefined
      ? [`      FAILED${written + linked + failed > 0 ? ' part way' : ''}: ${threw}`]
      : []),
    ...(unanswered > 0
      ? [
          `      of the refused, ${unanswered} in a call no answer came for: the target may hold them`,
        ]
      : []),
  ];
}

/** What of its records a run of whole objects did not leave in the target as the source holds them. */
export function leftOutOfTheAutopilot(
  result: Pick<
    ExecutionResult,
    | 'fatalError'
    | 'stoppedObjects'
    | 'failedObjects'
    | 'nodeErrors'
    | 'objectOutcomes'
    | 'lookups'
    | 'statuses'
    | 'namesInTexts'
  >,
  rules?: AutopilotPlanValidationRules,
): LeftOutOfTheRun[] {
  const left: LeftOutOfTheRun[] = [];
  /** Something is missing, of records the target holds or of none it can name. */
  const missing = (objectApiName: string, lines: string[]): void => {
    left.push({ objectApiName, count: 0, lines });
  };
  if (result.fatalError !== undefined) {
    const unreached = result.stoppedObjects ?? [];
    missing('', [
      `  the run died with: ${result.fatalError}`,
      ...(unreached.length > 0 ? [`  not written, or not whole: ${unreached.join(', ')}`] : []),
    ]);
  }
  for (const [name, outcome] of Object.entries(result.objectOutcomes ?? {})) {
    if (outcome.failed > 0 || outcome.threw !== undefined) {
      left.push({
        objectApiName: name,
        count: outcome.failed,
        lines: [
          `  ${name}: ${outcome.written} written, ${outcome.failed} refused` +
            (outcome.notSent ? `, ${outcome.notSent} not sent` : ''),
          ...autopilotRefusalLines(outcome.refusals, rules, name),
          ...cutShortLines(outcome),
        ],
      });
    }
    // Linked to what the platform makes, and refused what the source holds of it.
    if (directRelationsFell(outcome.directRelations)) {
      const said = directRelationsLines(outcome.directRelations).map((line) => `      ${line}`);
      missing(name, [`  ${name}:`, ...said]);
    }
    const without = linkedWithoutNote(outcome.linkedWithout);
    if (without !== undefined) missing(name, [`  ${name}: ${without}`]);
  }
  for (const name of result.failedObjects) {
    if (result.objectOutcomes?.[name]) continue;
    missing(name, [`  ${name}: failed, ${result.nodeErrors?.[name] ?? '(no message)'}`]);
  }
  for (const [name, lookups] of Object.entries(result.lookups ?? {})) {
    if (lookups.refusals.length === 0) continue;
    missing(name, [
      `  ${name}: ${lookups.leftEmpty ?? 0} written, with a lookup left empty`,
      ...autopilotRefusalLines(lookups.refusals),
    ]);
  }
  for (const [name, statuses] of Object.entries(result.statuses ?? {})) {
    if (statuses.refusals.length === 0) continue;
    missing(name, [
      `  ${name}: ${statuses.leftDraft ?? 0} written, a draft whose status was refused`,
      ...autopilotRefusalLines(statuses.refusals),
    ]);
  }
  if ((result.namesInTexts?.unread ?? []).length > 0) {
    missing('', namesInTextsLines(result.namesInTexts, false));
  }
  return left;
}

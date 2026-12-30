/**
 * What an Autopilot run stopped before its end says after its last line: the
 * lookups the records it wrote are left without, and the way on. It said how
 * many records lack one, and that `--json` names what it created: neither
 * which lookup, nor that nothing takes the run up.
 */

import type { ExecutionResult } from '../src/modules/autopilot/AutopilotExecutor.js';

/** The lookups a stop left empty in a run's records, as `Object.Field on n record(s)`. */
export function autopilotLookupsLeft(result: Pick<ExecutionResult, 'objectOutcomes'>): string[] {
  return Object.entries(result.objectOutcomes ?? {}).flatMap(([objectApiName, outcome]) =>
    (outcome.lookupsLeftByField ?? []).map(
      ({ field, records }) => `${objectApiName}.${field} on ${records} record(s)`,
    ),
  );
}

/** The lines a stopped run says above the one that deletes what it created, its last. */
export function autopilotWayOnLines(
  result: Pick<ExecutionResult, 'objectOutcomes' | 'totalSuccess'>,
): string[] {
  const left = autopilotLookupsLeft(result);
  return [
    ...(left.length > 0 ? [`still to set: ${left.join(', ')}`] : []),
    ...(result.totalSuccess > 0
      ? [
          'a stopped run is not taken up: run again, it copies the ' +
            `${result.totalSuccess} record(s) it created a second time, unless they are deleted ` +
            'first',
        ]
      : []),
  ];
}

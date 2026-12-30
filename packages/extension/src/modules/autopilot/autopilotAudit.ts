/**
 * What an Autopilot run's entry in the audit trail says of it per object, from
 * the command line: as the panel's, it counts what the target refused, what
 * no answer came for and what a stop or an error kept from being sent beside
 * what the run created.
 */

import type { AuditObjectCounts } from '@sandforge/shared';

import { emptyCounts } from '../audit/auditTrail.js';
import type { ObjectOutcome } from './AutopilotExecutor.js';

/**
 * Each object the run created, was refused or never sent a record of.
 *
 * @param created - The ids it created, by object, in the order it wrote them.
 * @param outcomes - What became of each object's records.
 */
export function autopilotAuditObjects(
  created: ReadonlyMap<string, readonly string[]>,
  outcomes: Readonly<Record<string, Pick<ObjectOutcome, 'failed' | 'notSent' | 'unanswered'>>> = {},
): AuditObjectCounts[] {
  const names = new Set([
    ...created.keys(),
    ...Object.keys(outcomes).filter(
      (name) => outcomes[name].failed + (outcomes[name].notSent ?? 0) > 0,
    ),
  ]);
  return [...names].map((name) => {
    const { failed = 0, notSent = 0, unanswered = 0 } = outcomes[name] ?? {};
    return {
      ...emptyCounts(name),
      created: created.get(name)?.length ?? 0,
      failed,
      ...(notSent > 0 ? { notSent } : {}),
      ...(unanswered > 0 ? { mayHaveBeenWritten: unanswered } : {}),
    };
  });
}

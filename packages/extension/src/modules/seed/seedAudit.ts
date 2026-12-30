/**
 * What a seed's entry in the audit trail says of it per object, the same from
 * the panel (`SeedOpsHandler`) and from the command line (`sandforge seed`).
 */

import type { AuditObjectCounts, SeedExecutionResult } from '@sandforge/shared';

import { emptyCounts } from '../audit/auditTrail.js';

/**
 * What a seed did per object: the records it created, those the org refused,
 * and those a stop kept from being sent, of the object it cut and of each it
 * never reached. Without them, a seed stopped 26 records in read as one of 26.
 */
export function seedAuditObjects(
  result: Pick<SeedExecutionResult, 'objectResults' | 'notSent'>,
): AuditObjectCounts[] {
  const notSent = new Map(
    (result.notSent ?? []).map(({ objectApiName, recordCount }) => [objectApiName, recordCount]),
  );
  const objects = result.objectResults.map(({ objectApiName, recordsCreated, recordsFailed }) => {
    const left = notSent.get(objectApiName);
    // A template may give an object twice: counted once, with its first result.
    notSent.delete(objectApiName);
    return {
      ...emptyCounts(objectApiName),
      created: recordsCreated,
      failed: recordsFailed,
      ...(left ? { notSent: left } : {}),
    };
  });
  const neverReached = [...notSent].map(([objectApiName, records]) => ({
    ...emptyCounts(objectApiName),
    notSent: records,
  }));
  return [...objects, ...neverReached];
}

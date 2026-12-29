/**
 * What the output channel says of a clone that ended, apart from its handler:
 * read from the result alone.
 */

import type { ForgeExecutionError, ForgeExecutionResult } from '@sandforge/shared';

/**
 * What a finished run came to, for the output channel: its status, its counts,
 * how long it took, and the objects it lost rows of or could not read. Counts
 * and object names only, as the audit trail keeps them: never a record.
 */
export function runLogMeta(
  result: Pick<
    ForgeExecutionResult,
    | 'status'
    | 'duration'
    | 'idRemapCount'
    | 'createdCount'
    | 'linkedExistingCount'
    | 'updatedCount'
    | 'errors'
    | 'failedReads'
  >,
): Record<string, unknown> {
  const objectErrors = (result.errors ?? []).filter((e) => !e.objectApiName.startsWith('__'));
  const withFailures = [
    ...new Set(
      objectErrors.filter((e) => e.failedCount > 0 || e.skipped).map((e) => e.objectApiName),
    ),
  ];
  return {
    status: result.status,
    created: result.createdCount ?? result.idRemapCount - (result.linkedExistingCount ?? 0),
    linked: result.linkedExistingCount ?? 0,
    updated: result.updatedCount ?? 0,
    failed: objectErrors.reduce((sum, e) => sum + e.failedCount, 0),
    durationMs: result.duration,
    ...(withFailures.length > 0
      ? { objectsWithFailures: withFailures.slice(0, 20), why: failureCodes(objectErrors) }
      : {}),
    ...(result.failedReads?.length ? { failedReads: result.failedReads } : {}),
  };
}

/**
 * Per object that lost rows, why: the status codes the target answered with —
 * the `CODE` of each `CODE: message` sample — or, when its reports carry none,
 * the stage that lost them (`scope`: held back before the write). Run for real,
 * a run's line named five objects with failures and nothing of why, and the
 * reasons were in the history alone. Codes only: a message can quote a
 * record's values, and the log keeps none.
 */
function failureCodes(errors: readonly ForgeExecutionError[]): Record<string, string[]> {
  const byObject = new Map<string, Set<string>>();
  for (const error of errors) {
    if (error.failedCount === 0 && !error.skipped) continue;
    const codes = byObject.get(error.objectApiName) ?? new Set<string>();
    byObject.set(error.objectApiName, codes);
    const found = error.samples
      .flatMap((sample) => sample.messages)
      .map((message) => /^([A-Z][A-Z0-9_]+):/.exec(message)?.[1])
      .filter((code): code is string => code !== undefined);
    if (found.length === 0) codes.add(error.stage);
    for (const code of found) codes.add(code);
  }
  return Object.fromEntries(
    [...byObject]
      .slice(0, 20)
      .map(([objectApiName, codes]) => [objectApiName, [...codes].slice(0, 5)]),
  );
}

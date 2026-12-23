/**
 * Of the records both orgs hold with other values, those a run settles: the
 * ones that differ on a field the write sends. A simulation counts them
 * before the run, and the run counts them of the records it wrote, by the
 * same rule.
 */

import type {
  ConflictRecord,
  SyncConflictStrategy,
  SyncConflictsSettled,
  SyncObjectResult,
} from '@sandforge/shared';

/** Most fields named as differing on an object's conflicts. */
const MAX_CONFLICT_FIELDS = 10;

/** Fields no write carries, whatever a comparison finds on them. */
const NEVER_WRITTEN: ReadonlySet<string> = new Set(['attributes', 'Id']);

/** What {@link conflictsOnWritten} reads. */
export interface ConflictsInput {
  /** The records both orgs hold with other values, as the run detects them. */
  readonly conflicts: readonly ConflictRecord[];
  /** The records, as they were before the strategy settled anything. */
  readonly unsettled: readonly Record<string, unknown>[];
  /** The field the conflicts were matched on. */
  readonly matchField: string;
  /**
   * The fields the target lets a write carry, from its describe, or `null`
   * when it could not say — the write then sends every field it was given.
   */
  readonly writable: ReadonlySet<string> | null;
}

/** The conflicts of an object that a write of it settles. */
export interface ConflictsOnWritten {
  /** Each of them, by its key, with the fields it differs on that the write sends. */
  readonly byKey: ReadonlyMap<string, readonly string[]>;
  /** The fields they differ on, the most frequent first, ten at most. */
  readonly fields: string[];
}

/**
 * The fields a conflict differs on that the run would write: the source
 * record carries them and the target takes them. A comparison of every field
 * read finds the audit fields and the target's own record id different on
 * every record; none of them is written, so none of them is a conflict
 * anybody has to settle.
 */
function writtenFields(
  conflict: ConflictRecord,
  sent: Record<string, unknown> | undefined,
  matchField: string,
  writable: ReadonlySet<string> | null,
): string[] {
  if (!sent) return [];
  return conflict.conflictFields.filter(
    (field) =>
      field !== matchField &&
      !NEVER_WRITTEN.has(field) &&
      field in sent &&
      (writable === null || writable.has(field)),
  );
}

/** Of the conflicts found on an object, those of the records written on the fields written. */
export function conflictsOnWritten(input: ConflictsInput): ConflictsOnWritten {
  const byKey = new Map<string, readonly string[]>();
  if (input.conflicts.length === 0) return { byKey, fields: [] };
  const sentByKey = new Map<string, Record<string, unknown>>();
  for (const record of input.unsettled) {
    const key = String(record[input.matchField] ?? '');
    if (key) sentByKey.set(key, record);
  }
  const frequency = new Map<string, number>();
  for (const conflict of input.conflicts) {
    const fields = writtenFields(
      conflict,
      sentByKey.get(conflict.recordId),
      input.matchField,
      input.writable,
    );
    if (fields.length === 0) continue;
    byKey.set(conflict.recordId, fields);
    for (const field of fields) frequency.set(field, (frequency.get(field) ?? 0) + 1);
  }
  return {
    byKey,
    fields: [...frequency]
      .sort(([a, na], [b, nb]) => nb - na || a.localeCompare(b))
      .slice(0, MAX_CONFLICT_FIELDS)
      .map(([field]) => field),
  };
}

/**
 * What a run settled on an object: the records it wrote that held other
 * values in the target, those of them left a value of the target's, and the
 * fields they differ on. `undefined` when none did.
 *
 * @param written - The records the target took, as the strategy settled them.
 */
export function conflictsSettledBy(
  strategy: SyncConflictStrategy,
  input: ConflictsInput & { readonly written: readonly Record<string, unknown>[] },
): SyncConflictsSettled | undefined {
  if (input.conflicts.length === 0) return undefined;
  const settledByKey = new Map(
    input.written.map((record) => [String(record[input.matchField] ?? ''), record]),
  );
  const { byKey, fields } = conflictsOnWritten({
    ...input,
    unsettled: input.unsettled.filter((record) =>
      settledByKey.has(String(record[input.matchField] ?? '')),
    ),
  });
  if (byKey.size === 0) return undefined;
  let kept = 0;
  for (const [key, differing] of byKey) {
    const settled = settledByKey.get(key);
    // A field settled on the target's value is left out of the row sent.
    if (settled && differing.some((field) => !(field in settled))) kept++;
  }
  return { records: byKey.size, kept, fields, strategy };
}

/** An object's result with what the run settled on its records, counted and said. */
export function withConflictsSettled(
  result: SyncObjectResult,
  settled: SyncConflictsSettled | undefined,
): SyncObjectResult {
  if (!settled) return result;
  return { ...result, conflictCount: settled.records, conflictsSettled: settled };
}

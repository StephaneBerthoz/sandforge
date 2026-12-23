import type { ConflictRecord, SyncConflictStrategy } from '@sandforge/shared';
import { overtakenByOwnWrite, type OwnWrite } from './ownWrites.js';

/** How a conflict was settled. */
export interface ResolvedRecord {
  recordId: string;
  /**
   * The fields settled on the target's value, which the write leaves out: the
   * record the target holds keeps them as they are. Their values were copied
   * into the row, and what a run does to a source's record on its way — its
   * emails and phone numbers made fictional, its amounts converted — it did
   * to the values the target was to keep. The other fields of the conflict go
   * as the source holds them.
   */
  leftToTarget: string[];
  strategy: SyncConflictStrategy;
}

/**
 * Detects and resolves conflicts between source and target records, by one of
 * the four strategies a run acts on: source wins, target wins, newest wins
 * and merge.
 *
 * There is no manual strategy here. A run has no screen on which a person
 * decides before it writes, and this resolver answered `manual` with the
 * source values: every conflict a "manual" run met was written as source wins.
 * The per-field resolver that went with it had no caller. A strategy outside
 * the four is refused rather than answered with anything.
 */
export class ConflictResolver {
  /**
   * Resolve a list of conflicts using the specified strategy: for each, the
   * fields the target keeps.
   *
   * @param ownWrites - The last writes the configuration made of the object
   *   in this target, which newest wins never takes for a target's edit.
   * @throws {Error} For a strategy that is not one of the four.
   */
  resolve(
    conflicts: ConflictRecord[],
    strategy: SyncConflictStrategy,
    ownWrites: readonly OwnWrite[] = [],
  ): ResolvedRecord[] {
    return conflicts.map((conflict) => resolveConflict(conflict, strategy, ownWrites));
  }

  /**
   * Detect conflicts between source and target records by matching on a field.
   * A conflict exists when the same record (matched by matchField) has
   * differing values in source and target. A key matches as written, then
   * whatever its case, as the platform matches a text External ID: a target
   * record under `k1` was no match of the source's `K1`, which the upsert
   * then wrote over it.
   *
   * @param caseSensitive - Whether the target tells keys apart by their case:
   *   `k1` is then another record, and the upsert of `K1` creates its own.
   */
  detectConflicts(
    source: Record<string, unknown>[],
    target: Record<string, unknown>[],
    matchField: string,
    caseSensitive = false,
  ): ConflictRecord[] {
    const asWritten = new Set(source.map((record) => String(record[matchField] ?? '')));
    const targetMap = new Map<string, Record<string, unknown>>();
    const inAnyCase = new Map<string, Record<string, unknown>>();
    for (const record of target) {
      const key = String(record[matchField] ?? '');
      if (key) {
        targetMap.set(key, record);
        if (!caseSensitive && !asWritten.has(key)) inAnyCase.set(key.toLowerCase(), record);
      }
    }

    const conflicts: ConflictRecord[] = [];

    for (const sourceRecord of source) {
      const key = String(sourceRecord[matchField] ?? '');
      if (!key) {
        continue;
      }

      const targetRecord = targetMap.get(key) ?? inAnyCase.get(key.toLowerCase());
      if (!targetRecord) {
        continue;
      }

      const conflictFields = findConflictFields(sourceRecord, targetRecord, matchField);
      if (conflictFields.length > 0) {
        conflicts.push({
          objectApiName: '',
          recordId: key,
          sourceValues: extractValues(sourceRecord, conflictFields),
          // With who last changed the target's record, whether or not it
          // differs: newest wins asks (`overtakenByOwnWrite`).
          targetValues: extractValues(
            targetRecord,
            'LastModifiedById' in targetRecord
              ? [...conflictFields, 'LastModifiedById']
              : conflictFields,
          ),
          conflictFields,
        });
      }
    }

    return conflicts;
  }
}

/**
 * Resolve a single conflict using the specified strategy.
 */
function resolveConflict(
  conflict: ConflictRecord,
  strategy: SyncConflictStrategy,
  ownWrites: readonly OwnWrite[],
): ResolvedRecord {
  const effectiveStrategy = conflict.resolution ?? strategy;

  switch (effectiveStrategy) {
    case 'source_wins':
      return settled(conflict, effectiveStrategy, () => false);

    case 'target_wins':
      return settled(conflict, effectiveStrategy, () => true);

    case 'newest_wins': {
      const targetWins = targetIsNewer(conflict, ownWrites);
      return settled(conflict, effectiveStrategy, () => targetWins);
    }

    case 'merge':
      // The source's values, and the target's where the source has none.
      return settled(conflict, effectiveStrategy, (field) => {
        const value = conflict.sourceValues[field];
        return value === null || value === undefined;
      });

    default:
      // Reached only by a value from outside the types — a stored config
      // round-tripping through JSON. Answered with any side's values, it would
      // write them under a name that promised something else.
      throw new Error(
        `A sync run settles a conflict by source wins, target wins, newest wins or merge, ` +
          `not by "${String(effectiveStrategy)}": nothing was written for ${conflict.recordId}.`,
      );
  }
}

/**
 * `conflict` settled field by field. The record's own id is never left out:
 * the two orgs' differ, it is not written, and what names the source's record
 * goes by it.
 */
function settled(
  conflict: ConflictRecord,
  strategy: SyncConflictStrategy,
  toTarget: (field: string) => boolean,
): ResolvedRecord {
  return {
    recordId: conflict.recordId,
    leftToTarget: conflict.conflictFields.filter((field) => field !== 'Id' && toTarget(field)),
    strategy,
  };
}

/**
 * Whether the target's side has the newest LastModifiedDate. The source's
 * wins when a date is unavailable, or when they are equal — or when the
 * target's is a write of this configuration's own, made after it had read
 * the source and before the source's edit reached it.
 */
function targetIsNewer(conflict: ConflictRecord, ownWrites: readonly OwnWrite[]): boolean {
  const { sourceValues, targetValues } = conflict;
  const sourceDate = parseDate(sourceValues.LastModifiedDate);
  const targetDate = parseDate(targetValues.LastModifiedDate);
  if (sourceDate === null || targetDate === null || targetDate <= sourceDate) return false;
  return !overtakenByOwnWrite(
    { modifiedAt: sourceValues.LastModifiedDate },
    { modifiedAt: targetValues.LastModifiedDate, modifiedBy: targetValues.LastModifiedById },
    ownWrites,
  );
}

/**
 * Parse a value as a Date, returning null if invalid.
 */
function parseDate(value: unknown): Date | null {
  if (!value) {
    return null;
  }
  const date = new Date(String(value));
  return isNaN(date.getTime()) ? null : date;
}

/**
 * Find fields that differ between source and target records.
 * Excludes the match field itself.
 */
function findConflictFields(
  source: Record<string, unknown>,
  target: Record<string, unknown>,
  matchField: string,
): string[] {
  const allFields = new Set([...Object.keys(source), ...Object.keys(target)]);
  const conflicts: string[] = [];

  for (const field of allFields) {
    if (field === matchField) {
      continue;
    }

    const sourceVal = source[field];
    const targetVal = target[field];

    if (!valuesEqual(sourceVal, targetVal)) {
      conflicts.push(field);
    }
  }

  return conflicts;
}

/**
 * Check if two values are equal using JSON serialization for deep comparison.
 */
function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (a === null || a === undefined) {
    return b === null || b === undefined;
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Extract a subset of fields from a record.
 */
function extractValues(record: Record<string, unknown>, fields: string[]): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const field of fields) {
    result[field] = record[field];
  }
  return result;
}

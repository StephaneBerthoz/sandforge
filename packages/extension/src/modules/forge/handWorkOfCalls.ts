/**
 * What a sweep names hand work, told apart from what the run itself may have
 * written there: a run cut during a call, or whose call broke once it was
 * out, knows no id of what the call wrote, and nothing ties a lead or an
 * account of it to the run. Said to be made by hand, the call's own records
 * were taken for someone's work, and left in the org for it.
 */

import type { ForgeSweepHandWork, ForgeSweepHandWorkRecord } from '@sandforge/shared';

/** The rows of one object the run sent that no answer came for. */
export interface UnansweredRows {
  objectApiName: string;
  rows: number;
}

/**
 * What a sweep of a clone is told of the rows whose answer never came
 * (`ForgeExecutionResult.mayHaveBeenWritten`): the objects to look at, which
 * none of its records names, and how many of each. Nothing for a clone every
 * row of which was answered.
 */
export function unansweredOf(
  lost: ReadonlyArray<{ objectApiName: string; sourceIds: readonly string[] }> | undefined,
): { calledObjects?: string[]; unansweredRows?: UnansweredRows[] } {
  if (!lost || lost.length === 0) return {};
  return {
    calledObjects: lost.map(({ objectApiName }) => objectApiName),
    unansweredRows: lost.map(({ objectApiName, sourceIds }) => ({
      objectApiName,
      rows: sourceIds.length,
    })),
  };
}

/**
 * The hand work found of an object, which records it is, and how much of it
 * the run's unanswered calls can have made. Counted alone, the person told to
 * look at them had no way to find them.
 */
export function handWorkFound(
  objectApiName: string,
  found: ReadonlyArray<ForgeSweepHandWorkRecord>,
  unanswered: readonly UnansweredRows[] = [],
): ForgeSweepHandWork {
  const count = found.length;
  const rows = unanswered
    .filter((one) => one.objectApiName.toLowerCase() === objectApiName.toLowerCase())
    .reduce((sum, one) => sum + one.rows, 0);
  return {
    objectApiName,
    count,
    ...(rows > 0 ? { ofCalls: Math.min(rows, count) } : {}),
    // A record without a name is named by its Id: said once.
    records: found.map(({ id, name }) => ({
      id,
      ...(name !== undefined && name !== id ? { name } : {}),
    })),
  };
}

/** Hand work as it is counted, the records it is left to the list that was read of the org. */
export function handWorkCounted(found: readonly ForgeSweepHandWork[]): ForgeSweepHandWork[] {
  return found.map(({ objectApiName, count, ofCalls }) => ({
    objectApiName,
    count,
    ...(ofCalls !== undefined ? { ofCalls } : {}),
  }));
}

/** Whether the run may have written any of it itself, in a call no answer came for. */
export function mayBeOfCalls(counts: readonly ForgeSweepHandWork[]): boolean {
  return counts.some((count) => (count.ofCalls ?? 0) > 0);
}

/** Hand work per object, as a sentence names it: with the most of each the run may have written. */
export function handWorkCounts(counts: readonly ForgeSweepHandWork[]): string {
  return counts
    .map(
      ({ objectApiName, count, ofCalls }) =>
        `${objectApiName}: ${count}` +
        (ofCalls === undefined ? '' : ` (at most ${ofCalls} of them the run's own)`),
    )
    .join(', ');
}

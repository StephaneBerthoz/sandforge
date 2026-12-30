/**
 * What a sweep names hand work, or the automation's, told apart from what the
 * run itself may have written there: a run cut during a call, or whose call
 * broke once it was out, knows no id of what the call wrote. Nothing ties a
 * lead or an account of it to the run: said to be made by hand, the call's own
 * records were taken for someone's work, and left in the org for it. An event
 * of it hangs from a contact of the run: it was said made by the target's
 * automation, which made none.
 */

import type {
  ForgeSweepFound,
  ForgeSweepHandWork,
  ForgeSweepHandWorkRecord,
} from '@sandforge/shared';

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
  return toldOfUnanswered(
    (lost ?? []).map(({ objectApiName, sourceIds }) => ({ objectApiName, rows: sourceIds.length })),
  );
}

/** What a sweep is told of the rows no answer came for: {@link unansweredOf}, of any module's run. */
export function toldOfUnanswered(rows: readonly UnansweredRows[]): {
  calledObjects?: string[];
  unansweredRows?: UnansweredRows[];
} {
  if (rows.length === 0) return {};
  return {
    calledObjects: [...new Set(rows.map(({ objectApiName }) => objectApiName))],
    unansweredRows: rows.map(({ objectApiName, rows: sent }) => ({ objectApiName, rows: sent })),
  };
}

/**
 * Of `count` records found of an object, the most the run's unanswered calls
 * can have made (`ofCalls`): nothing where every row it sent was answered.
 *
 * @param told - How many records of the object, none of `count`, were told to
 *   be the calls' own (`callRowsRecognized.ts`): that many fewer of these can be.
 */
export function ofCallsPart(
  objectApiName: string,
  count: number,
  unanswered: readonly UnansweredRows[] = [],
  told = 0,
): { ofCalls?: number } {
  const rows = unanswered
    .filter((one) => one.objectApiName.toLowerCase() === objectApiName.toLowerCase())
    .reduce((sum, one) => sum + one.rows, 0);
  return rows > 0 ? { ofCalls: Math.min(Math.max(0, rows - told), count) } : {};
}

/**
 * Of an object's records a sweep found, the most the run wrote itself in calls
 * no answer came for: those told by the values it sent, and what may be of the
 * others.
 */
export function mostOfCalls({
  classes,
  ofCalls = 0,
}: Pick<ForgeSweepFound, 'classes' | 'ofCalls'>): number {
  return (classes?.ofCall ?? 0) + ofCalls;
}

/**
 * The hand work found of an object, which records it is, and how much of it
 * the run's unanswered calls can have made. Counted alone, the person told to
 * look at them had no way to find them. One that holds the values of a row a
 * call sent, with nothing to say who wrote them, is marked (`alike`).
 *
 * @param told - How many records of the object were told to be the calls'
 *   own (`callRowsRecognized.ts`): that many fewer of these can be.
 */
export function handWorkFound(
  objectApiName: string,
  found: ReadonlyArray<ForgeSweepHandWorkRecord>,
  unanswered: readonly UnansweredRows[] = [],
  told = 0,
): ForgeSweepHandWork {
  return {
    objectApiName,
    count: found.length,
    // None, once a record was told for every row sent: these are someone's.
    ...ofCallsPart(objectApiName, found.length, unanswered, told),
    // A record without a name is named by its Id: said once. Those that hold
    // a row's values come first: the ones the person has most to look at.
    records: [...found.filter(({ alike }) => alike), ...found.filter(({ alike }) => !alike)].map(
      ({ id, name, alike }) => ({
        id,
        ...(name !== undefined && name !== id ? { name } : {}),
        ...(alike ? { alike } : {}),
      }),
    ),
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
        (!ofCalls ? '' : ` (at most ${ofCalls} of them the run's own)`),
    )
    .join(', ');
}

/**
 * What an Autopilot run says, as it ends, of its calls whose answer never came
 * back once they were out: the target may hold their records, which no count
 * of the run holds and no line of its file names. Nothing was said of them on
 * the command line, whose summary named no file when nothing else was created.
 */

import { commandOf, typedWord } from './invocation.js';

/**
 * The line that says it, and the command that finds those records: none of a
 * run each call of which was answered.
 *
 * @param outcomes - What the run made of each object (`ExecutionResult.objectOutcomes`).
 * @param file - The run's file, which keeps the prints of the rows of those calls.
 * @param target - The target, as the command line named it.
 */
export function lostCallLines(
  outcomes: Readonly<Record<string, { mayHaveWritten?: true }>> | undefined,
  file: string,
  target: string,
): string[] {
  const objects = Object.entries(outcomes ?? {}).flatMap(([objectApiName, { mayHaveWritten }]) =>
    mayHaveWritten ? [objectApiName] : [],
  );
  if (objects.length === 0) return [];
  return [
    `a call that created records of ${objects.join(', ')} broke once it was out, its answer ` +
      `never back: ${target} may hold records of it that no count of the run holds. From ten ` +
      `minutes after the call, ${commandOf('sync')} --remove ${typedWord(file)} --target ` +
      `${typedWord(target)} --sweep-list lists those it knows by the values the call sent, and ` +
      '--sweep in its place deletes them with the rest of the run',
  ];
}

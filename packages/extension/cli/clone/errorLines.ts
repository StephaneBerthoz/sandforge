/**
 * What a clone's summary says of the objects it had records refused of.
 */

import { refusalAdviceLines, type ForgeExecutionError } from '@sandforge/shared';

/**
 * The lines of a run's refusals, object by object: where it was refused and
 * how many records, each sample it kept, and what to do about a refusal whose
 * own words say something else than what happened.
 */
export function cloneErrorLines(errors: readonly ForgeExecutionError[]): string[] {
  if (errors.length === 0) return [];
  const lines = ['', `errors (${errors.length} object(s)):`];
  for (const e of errors) {
    lines.push(`  [${e.stage}] ${e.objectApiName}  ${e.failedCount}/${e.attemptedCount}`);
    // Every sample the run kept, as the results panel shows them: grouped
    // by reason, a product clone's held-back products came in three groups,
    // and the command printed two.
    for (const s of e.samples) {
      lines.push(`    ${s.recordSummary}`);
      for (const m of s.messages) lines.push(`      └ ${m}`);
    }
    const met = e.samples.flatMap((s) => s.messages);
    lines.push(...refusalAdviceLines(met).map((line) => `    ${line}`));
  }
  return lines;
}

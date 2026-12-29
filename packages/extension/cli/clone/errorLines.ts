/**
 * What a clone's summary says of the objects it had records refused of.
 */

import { refusalAdviceLines, type ForgeExecutionError } from '@sandforge/shared';

/**
 * The rows the earlier parts of a run taken up lost, object by object, with
 * the codes the target refused them with, and where to read why. Said apart
 * from the errors: this part counts none of them.
 */
function refusedEarlierLines(errors: readonly ForgeExecutionError[]): string[] {
  const lines = errors.flatMap(({ objectApiName, refusedEarlier }) =>
    refusedEarlier
      ? [
          `  ${objectApiName}  ${refusedEarlier.rows} record(s)` +
            (refusedEarlier.codes.length > 0 ? ` — ${refusedEarlier.codes.join(', ')}` : ''),
        ]
      : [],
  );
  if (lines.length === 0) return [];
  return [
    '',
    `refused or held back by an earlier part of this run, not sent again (${lines.length} object(s)):`,
    ...lines,
    '  This part counts none of them. Why is in the summary the earlier part ended on.',
  ];
}

/**
 * The lines of a run's refusals, object by object: where it was refused and
 * how many records, each sample it kept, and what to do about a refusal whose
 * own words say something else than what happened.
 */
export function cloneErrorLines(reports: readonly ForgeExecutionError[]): string[] {
  const lines = refusedEarlierLines(reports);
  const errors = reports.filter((report) => !report.refusedEarlier);
  if (errors.length === 0) return lines;
  lines.push('', `errors (${errors.length} object(s)):`);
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

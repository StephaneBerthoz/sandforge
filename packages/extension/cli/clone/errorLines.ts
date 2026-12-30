/**
 * What a clone's summary says of the objects it had records refused of.
 */

import { refusalAdviceLines, type ForgeExecutionError } from '@sandforge/shared';
import { SECOND_PASS } from '../../src/modules/forge/runResult.js';
import type { RunStatus } from '../exitCodes.js';
import { sayPartialRun, type LeftOutOfTheRun } from '../partialRun.js';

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

/**
 * What the last lines of a partial clone say of its refusals: per object, how
 * many records and the target's words, without the values that name a record.
 * Records written whose lookup or status the target would not take are in the
 * org: said, and counted among no refused ones. Reference data matched by
 * name is nothing the clone was to write. The rows an earlier part of the run
 * lost are counted: they may be all that makes this part end partial.
 */
export function leftOutOfTheClone(errors: readonly ForgeExecutionError[]): LeftOutOfTheRun[] {
  return errors
    .filter(
      (e) =>
        e.referenceData !== true &&
        (e.failedCount > 0 || e.skipped === true || e.refusedEarlier !== undefined),
    )
    .map((e) => {
      if (e.refusedEarlier) {
        const { rows, codes } = e.refusedEarlier;
        const why = 'why is in the summary that part ended on';
        return {
          objectApiName: e.objectApiName,
          count: rows,
          lines: [
            `  ${e.objectApiName}: ${rows} refused or held back by an earlier part of this run, not sent again`,
            `      ${codes.length > 0 ? `${codes.join(', ')}: ` : ''}${why}`,
          ],
        };
      }
      const secondPass = e.objectApiName === SECOND_PASS;
      const met = [...new Set(e.samples.flatMap((sample) => sample.messages))];
      const what = secondPass
        ? `lookups set once every record is in: ${e.failedCount} left empty`
        : e.leftDraft === true
          ? `${e.objectApiName}: ${e.failedCount} written, without their status`
          : e.failedCount === 0
            ? `${e.objectApiName}: left out whole, its records not counted`
            : `${e.objectApiName}: ${e.failedCount} not written`;
      return {
        objectApiName: e.objectApiName,
        count: secondPass || e.leftDraft === true ? 0 : e.failedCount,
        lines: [
          `  ${what}`,
          ...[...met, ...refusalAdviceLines(met)].map((line) => `      ${line}`),
        ],
      };
    });
}

/** Say last, on stderr, what a clone that went to its end left out, why, and the code it ends on. */
export function sayPartialClone(
  errors: readonly ForgeExecutionError[],
  status: RunStatus,
  exit: number,
): void {
  sayPartialRun({ status, exit, leftOut: leftOutOfTheClone(errors) });
}

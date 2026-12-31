/**
 * What a clone's summary says of the objects it had records refused of.
 */

import {
  FORGE_STEP_REPORTS,
  forgeReportName,
  idsNamed,
  isForgeStepReport,
  parentsNotCopiedBy,
  refusalAdviceLines,
  type ForgeExecutionError,
} from '@sandforge/shared';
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

/** Whether a report of the run is of records its source no longer holds. */
export function someGoneFromSource(errors: readonly ForgeExecutionError[]): boolean {
  return errors.some(({ goneFromSource }) => goneFromSource !== undefined);
}

/**
 * The records the source no longer holds of a run that goes on from another:
 * those the clone starts from, and those it was still to write. Said apart
 * from the errors: nothing of them was tried.
 */
function goneFromSourceLines(errors: readonly ForgeExecutionError[]): string[] {
  const lines = errors.flatMap(({ objectApiName, goneFromSource }) => {
    if (!goneFromSource) return [];
    const { rows, ids, startedFrom = [] } = goneFromSource;
    return [
      ...(startedFrom.length > 0
        ? [`  ${objectApiName}  the clone starts from ${idsNamed(startedFrom)}`]
        : []),
      ...(rows > 0 ? [`  ${objectApiName}  ${rows} record(s): ${idsNamed(ids, rows)}`] : []),
    ];
  });
  if (lines.length === 0) return [];
  const objects = errors.filter(({ goneFromSource }) => goneFromSource).length;
  return [
    '',
    `gone from the source org since the run it takes up, not copied (${objects} object(s)):`,
    ...lines,
    '  Nor is what was deleted with a record the clone starts from.',
  ];
}

/** A report of the run's refusals as `--json` gives it, a step of the run named in words beside its key. */
export function cloneErrorJson(e: ForgeExecutionError) {
  return {
    objectApiName: e.objectApiName,
    ...(isForgeStepReport(e) ? { name: forgeReportName(e) } : {}),
    stage: e.stage,
    failedCount: e.failedCount,
    attemptedCount: e.attemptedCount,
    samples: e.samples,
    // What tells the rows of a report apart, as the audit trail tells them:
    // reference data unmatched by name, counted neither written nor failed,
    // and an object skipped whole, whose count may be none for want of a
    // read. Left out, a CI job read either as the rows the run held back.
    ...(e.referenceData === true ? { referenceData: true } : {}),
    ...(e.skipped === true ? { skipped: true } : {}),
    // Written, and counted so: left drafts, short of their source's status.
    ...(e.leftDraft === true ? { leftDraft: true } : {}),
    ...(e.perhapsDraft !== undefined ? { perhapsDraft: e.perhapsDraft } : {}),
    // The lookups the run still owes, by the records that lack them.
    ...(e.lookupsOwed ? { lookupsOwed: e.lookupsOwed } : {}),
    // Lost by an earlier part of a run taken up, and counted by this one in nothing.
    ...(e.refusedEarlier ? { refusedEarlier: e.refusedEarlier } : {}),
    // Deleted in the source before a run that goes on from another copied them.
    ...(e.goneFromSource ? { goneFromSource: e.goneFromSource } : {}),
    ...(e.lookupsSetSince ? { lookupsSetSince: e.lookupsSetSince } : {}),
    ...(e.valuesSetSince ? { valuesSetSince: e.valuesSetSince } : {}),
    ...(e.parentsNotCopied ? { parentsNotCopied: e.parentsNotCopied } : {}),
    // The records no call carried to the target, and the code of why.
    ...(e.notSent !== undefined ? { notSent: e.notSent } : {}),
    ...(e.code !== undefined ? { code: e.code } : {}),
  };
}

/** What the count of the records failed says of those never sent among them, or nothing. */
export function neverSentWords(errors: readonly ForgeExecutionError[]): string {
  const notSent = errors.reduce((sum, report) => sum + (report.notSent ?? 0), 0);
  return notSent > 0 ? ` (${notSent} of them never sent to the target)` : '';
}

/**
 * The lines of a run's refusals, object by object: where it was refused and
 * how many records, each sample it kept, and what to do about a refusal whose
 * own words say something else than what happened.
 */
export function cloneErrorLines(reports: readonly ForgeExecutionError[]): string[] {
  const lines = [...refusedEarlierLines(reports), ...goneFromSourceLines(reports)];
  const errors = reports.filter((report) => !report.refusedEarlier && !report.goneFromSource);
  if (errors.length === 0) return lines;
  lines.push('', `errors (${errors.length} object(s)):`);
  for (const e of errors) {
    lines.push(
      `  [${e.stage}] ${forgeReportName(e)}  ${e.failedCount}/${e.attemptedCount}${neverSentWords([e])}`,
    );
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
 * lost are counted: they may be all that makes this part end partial. The
 * parents brought along for a record are counted under the objects they are of.
 * Those gone from the source are said, and refused by nobody: counted in none.
 */
export function leftOutOfTheClone(errors: readonly ForgeExecutionError[]): LeftOutOfTheRun[] {
  return errors
    .filter(
      (e) =>
        e.referenceData !== true &&
        (e.failedCount > 0 ||
          e.skipped === true ||
          e.refusedEarlier !== undefined ||
          e.goneFromSource !== undefined),
    )
    .flatMap((e): LeftOutOfTheRun[] => {
      if (e.goneFromSource) {
        const { rows, startedFrom = [] } = e.goneFromSource;
        return [
          {
            objectApiName: e.objectApiName,
            count: 0,
            lines: [
              ...(startedFrom.length > 0
                ? [
                    `  ${e.objectApiName}: ${idsNamed(startedFrom)}, which the clone starts from, ` +
                      'is gone from the source org',
                  ]
                : []),
              ...(rows > 0
                ? [`  ${e.objectApiName}: ${rows} gone from the source org before they were copied`]
                : []),
            ],
          },
        ];
      }
      if (e.refusedEarlier) {
        const { rows, codes } = e.refusedEarlier;
        const why = 'why is in the summary that part ended on';
        return [
          {
            objectApiName: e.objectApiName,
            count: rows,
            lines: [
              `  ${e.objectApiName}: ${rows} refused or held back by an earlier part of this run, not sent again`,
              `      ${codes.length > 0 ? `${codes.join(', ')}: ` : ''}${why}`,
            ],
          },
        ];
      }
      const secondPass = e.objectApiName === SECOND_PASS;
      const met = [...new Set(e.samples.flatMap((sample) => sample.messages))];
      const what = secondPass
        ? `lookups set once every record is in: ${e.failedCount} left empty`
        : e.leftDraft === true
          ? `${e.objectApiName}: ${e.failedCount} written, without their status`
          : e.failedCount === 0
            ? `${forgeReportName(e)}: left out whole, its records not counted`
            : `${forgeReportName(e)}: ${e.failedCount} not written${neverSentWords([e])}`;
      const lines = [
        `  ${what}`,
        ...[...met, ...refusalAdviceLines(met)].map((line) => `      ${line}`),
      ];
      const parents =
        e.objectApiName === FORGE_STEP_REPORTS.orphanParents ? parentsNotCopiedBy(e) : [];
      if (parents.length > 0) {
        // The lines once, on the first: each object only adds to the counts.
        return parents.map(({ objectApiName, count }, at) => ({
          objectApiName,
          count,
          lines: at === 0 ? lines : [],
        }));
      }
      const count = secondPass || e.leftDraft === true ? 0 : e.failedCount;
      return [{ objectApiName: forgeReportName(e), count, lines }];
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

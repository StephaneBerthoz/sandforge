/**
 * What the reports of a clone are called where a person reads them.
 *
 * A report is filed under the object it concerns, and the three that concern
 * a step of the run rather than an object under a key of their own, which
 * scripts read. Printed as it is, the key read as an object nobody had ever
 * heard of.
 */

import type { ForgeExecutionError } from '../types/forge.types.js';

/** The keys of the reports filed under a step of the run, no object's. */
export const FORGE_STEP_REPORTS = {
  /** The lookups, links and statuses set once every record is in. */
  secondPass: '__pass2__',
  /** The parents brought along for records that cannot be written without them. */
  orphanParents: '__expandOrphanParents__',
  /** The files of the run's records, as a whole. */
  files: '__files__',
} as const;

/** Whether a report is filed under a step of the run rather than under an object. */
export function isForgeStepReport({ objectApiName }: { objectApiName: string }): boolean {
  return objectApiName.startsWith('__') && objectApiName.endsWith('__');
}

/** One object of the parents a run could not bring along, and how many of them. */
export type ForgeParentsNotCopied = NonNullable<ForgeExecutionError['parentsNotCopied']>[number];

/**
 * The parents a report says could not be brought along, by object: as the run
 * counted them, or, of a run of a version that did not, from its samples,
 * which name three of them at most.
 */
export function parentsNotCopiedBy(
  report: Pick<ForgeExecutionError, 'parentsNotCopied' | 'samples' | 'failedCount'>,
): ForgeParentsNotCopied[] {
  if (report.parentsNotCopied !== undefined) return report.parentsNotCopied;
  const named = report.samples.flatMap(
    ({ recordSummary }) => /^(\w+)\/\w+$/.exec(recordSummary)?.[1] ?? [],
  );
  const objects = [...new Set(named)];
  // Every parent it lost is of the one object named, or how many of each is not known.
  const only = objects.length === 1 && named.length === report.failedCount;
  return objects.map((objectApiName) => ({
    objectApiName,
    count: only ? report.failedCount : named.filter((name) => name === objectApiName).length,
  }));
}

/** `Contact`, `Contact and Account`, `Contact, Account and 2 more`. */
function objectsNamed(objects: readonly string[]): string {
  if (objects.length < 3) return objects.join(' and ');
  return objects.length === 3
    ? `${objects[0]}, ${objects[1]} and ${objects[2]}`
    : `${objects[0]}, ${objects[1]} and ${objects.length - 2} more`;
}

/** The parents of `objects`, as a line names them: `Contact, brought along as a missing parent`. */
export function broughtAlongWords(objects: readonly string[], count: number): string {
  if (objects.length === 0) return 'Records brought along as missing parents';
  return (
    `${objectsNamed(objects)}, brought along as ` +
    (count === 1 ? 'a missing parent' : 'missing parents')
  );
}

/**
 * What a report is called where a person reads it, in English: the object it
 * is of, or the step of the run it is of, in words.
 */
export function forgeReportName(
  report: Pick<ForgeExecutionError, 'objectApiName' | 'samples' | 'failedCount'> &
    Pick<Partial<ForgeExecutionError>, 'parentsNotCopied'>,
): string {
  if (!isForgeStepReport(report)) return report.objectApiName;
  switch (report.objectApiName) {
    case FORGE_STEP_REPORTS.secondPass:
      return 'Lookups set once every record is in';
    case FORGE_STEP_REPORTS.orphanParents:
      return broughtAlongWords(
        parentsNotCopiedBy(report).map(({ objectApiName }) => objectApiName),
        report.failedCount,
      );
    case FORGE_STEP_REPORTS.files:
      return "The files of the run's records";
    default:
      return 'A step of the run';
  }
}

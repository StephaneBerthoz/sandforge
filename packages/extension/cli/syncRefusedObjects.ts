/**
 * What `sandforge sync --json` says on stderr of the records a run left out:
 * the counts and the refusals of each object that has some, as the command
 * prints them without `--json`. The summary alone held them, and a log that
 * keeps stderr showed a run that ended without a word of the records missing.
 */

import type { SyncObjectResult } from '@sandforge/shared';

/** The lines of one object, which the command words for both modes. */
export interface ObjectLines {
  counts: (result: SyncObjectResult) => string;
  errors: (errors: readonly string[]) => string[];
}

/** Of `objects`, those with a refusal: a line of counts each, then why. */
export function refusedObjectLines(
  objects: readonly SyncObjectResult[],
  words: ObjectLines,
): string[] {
  return objects.flatMap((object) =>
    object.errors.length > 0
      ? [`  ${words.counts(object)}`, ...words.errors(object.errors).map((line) => `      ${line}`)]
      : [],
  );
}

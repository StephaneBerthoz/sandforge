/**
 * What a run says of the reference data (business hours, operating hours) it
 * links to no row of the target: the name looked for, what it does to the
 * records that point at it, and what links them.
 */
import type { ExecutionErrorSample } from '../ForgeExecutor.js';
import type { UnmatchedReferenceData } from '../ReferenceDataMapper.js';

/** The rows of reference data its report details one by one; the others are named in one more line. */
const REFERENCE_DATA_DETAILED = 3;

/** Why a row is linked to none of the target's, and what links it. */
function messageOf(
  objectApiName: string,
  { matchValue, sameName }: Omit<UnmatchedReferenceData, 'sourceId'>,
): string {
  if (matchValue === null) {
    return (
      `This ${objectApiName} has no name to find it by in the target org: the records ` +
      'that point at it are not linked to one.'
    );
  }
  if (sameName !== undefined) {
    return (
      `${sameName} ${objectApiName} of the target org are named "${matchValue}", and nothing says ` +
      'which one this is: the records that point at it are not linked to one. In the target’s ' +
      'Setup, keep that name on the one they go to and rename the others, then run again.'
    );
  }
  return (
    `No ${objectApiName} of the target org is named "${matchValue}": the records that ` +
    `point at it are not linked to one. Create a ${objectApiName} of that name in the ` +
    'target’s Setup, or rename one of the target’s to it, then run again.'
  );
}

/** `"A"`, `"A" or "B"`, `"A", "B" or "C"`. */
function listed(names: readonly string[]): string {
  return names.length < 2
    ? names.join('')
    : `${names.slice(0, -1).join(', ')} or ${names.at(-1) ?? ''}`;
}

/**
 * What the report of reference data linked to nothing says of each row: the
 * name it was looked for by, that the records pointing at it are not linked
 * to one, and what links them — a record of that name made in the target's
 * Setup, where business hours and operating hours are set up, one of the
 * target's renamed to it, or, where several hold the name, the others
 * renamed. Past the rows it details, the other names in one line.
 *
 * Each said "Reference-data row not found on target org" alone, three at
 * most: neither the name the target lacked nor what to make there.
 */
export function referenceDataUnmatchedSamples(
  objectApiName: string,
  unmatched: readonly UnmatchedReferenceData[],
): ExecutionErrorSample[] {
  const samples = unmatched.slice(0, REFERENCE_DATA_DETAILED).map((row): ExecutionErrorSample => ({
    recordSummary: `Id=${row.sourceId} matchValue=${row.matchValue ?? 'null'}`,
    messages: [messageOf(objectApiName, row)],
  }));
  const rest = unmatched.slice(REFERENCE_DATA_DETAILED);
  if (rest.length === 0) return samples;
  const absent = rest.filter((row) => row.sameName === undefined);
  const several = rest.filter((row) => row.sameName !== undefined);
  return [
    ...samples,
    {
      recordSummary: `${rest.length} more`,
      messages: [
        ...(absent.length > 0
          ? [
              `No ${objectApiName} of the target org is named ${listed(
                absent.map(({ matchValue }) =>
                  matchValue === null ? 'no name' : `"${matchValue}"`,
                ),
              )} either.`,
            ]
          : []),
        ...(several.length > 0
          ? [
              `Several ${objectApiName} of the target org are named ${listed(
                several.map(({ matchValue }) => `"${matchValue ?? ''}"`),
              )} too.`,
            ]
          : []),
      ],
    },
  ];
}

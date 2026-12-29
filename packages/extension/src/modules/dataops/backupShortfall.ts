import type { BackupObjectHeld, RestoreShortObject } from '@sandforge/shared';

/**
 * The objects a backup holds short of what the org held, or of what it lists:
 * a restore puts back that part alone, and says it. None of a backup that
 * holds every row of every object.
 *
 * @param objects - The backup's objects, as its metadata records them.
 * @param read - Per object, the rows a restore read of it; fewer than the
 *   metadata records is said too, whatever the reason.
 */
export function shortObjectsOf(
  objects: readonly BackupObjectHeld[],
  read?: ReadonlyMap<string, number>,
): RestoreShortObject[] {
  return objects.flatMap((o): RestoreShortObject[] => {
    const { objectApiName, recordCount, orgCount, stoppedAt } = o;
    const rows = read?.get(objectApiName);
    if (rows !== undefined && rows < recordCount) {
      return [{ objectApiName, held: rows, of: recordCount, why: 'not_found' }];
    }
    if (!o.truncated) return [];
    return [
      {
        objectApiName,
        held: recordCount,
        ...(orgCount !== undefined ? { of: orgCount } : {}),
        ...(stoppedAt ? { why: stoppedAt } : {}),
      },
    ];
  });
}

/** What stopped a backup, as the log says it after the counts. */
const STOPPED = { cap: ' (stopped at the cap)', failure: ' (the read failed)' } as const;

/** Each of them for the log: `Contact 5000 of 12345 (stopped at the cap)`. */
export function shortfallSentence(short: readonly RestoreShortObject[]): string {
  return short
    .map(({ objectApiName, held, of, why }) => {
      if (why === 'not_found') {
        return `${objectApiName} ${held} of the ${of} it listed (not found on disk)`;
      }
      if (why === 'not_reached') return `${objectApiName} none (the backup stopped before it)`;
      const counted = of !== undefined ? ` of ${of}` : '';
      return `${objectApiName} ${held}${counted}${why === undefined ? '' : STOPPED[why]}`;
    })
    .join(', ');
}
